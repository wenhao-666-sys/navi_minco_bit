#!/usr/bin/python3
"""Local ROS input panel: publishes official messages, never simulates referee rules."""

import argparse
import copy
import hmac
import json
import math
import queue
import re
import secrets
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)
import studio_backend

import qyg_interfaces.msg as interfaces
import rclpy
from rclpy.clock import Clock, ClockType
from rclpy.executors import SingleThreadedExecutor
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from rm_interfaces.msg import GimbalCmd
from std_msgs.msg import String


# 14 个裁判输入；视觉测试另走独立话题，不开放任意控制话题。
VISION_TOPIC = '/qyg/input/vision_target'
MESSAGES = {
    'GameStatus': ('0x0001', '比赛状态', 'game_status', 1.0),
    'GameResult': ('0x0002', '比赛结果', 'game_result', 0.0),
    'GameRobotHp': ('0x0003', '队伍血量与局势', 'game_robot_hp', 3.0),
    'FieldEvent': ('0x0101', '场地事件', 'field_event', 1.0),
    'RefereeWarning': ('0x0104', '裁判警告', 'referee_warning', 1.0),
    'RobotStatus': ('0x0201', '本机性能状态', 'robot_status', 10.0),
    'PowerHeatData': ('0x0202', '缓冲能量与热量', 'power_heat_data', 10.0),
    'RobotPosition': ('0x0203', '官方本机位置', 'robot_position', 1.0),
    'RobotBuff': ('0x0204', '本机增益', 'robot_buff', 3.0),
    'RobotHurt': ('0x0206', '伤害事件', 'robot_hurt', 0.0),
    'ShootData': ('0x0207', '实际射击事件', 'shoot_data', 0.0),
    'ProjectileAllowance': ('0x0208', '发弹量与金币', 'projectile_allowance', 10.0),
    'RfidStatus': ('0x0209', '本机 RFID', 'rfid_status', 3.0),
    'GroundRobotPosition': ('0x020B', '己方机器人位置', 'ground_robot_position', 1.0),
}


def validate_values(fields, values):
    if not isinstance(values, dict) or set(values) != set(fields):
        raise ValueError('必须完整填写所选消息的字段，且不能加入其他字段')
    result = {}
    for name, kind in fields.items():
        value = values[name]
        if kind == 'boolean':
            if type(value) is not bool:
                raise ValueError(name + ' 必须是布尔值')
        elif kind in ('float', 'double'):
            if type(value) not in (int, float, str):
                raise ValueError(name + ' 必须是数值')
            value = float(value)
            if not math.isfinite(value) or (kind == 'float' and abs(value) > 3.4028234663852886e38):
                raise ValueError(name + ' 超出浮点数范围')
        else:
            match = re.fullmatch(r'(u?)int(8|16|32|64)', kind)
            if not match:
                raise ValueError('当前面板不支持字段类型 ' + kind)
            if type(value) is bool or not re.fullmatch(r'-?[0-9]+', str(value)):
                raise ValueError(name + ' 必须是整数')
            value = int(value)
            unsigned, bits = bool(match[1]), int(match[2])
            minimum = 0 if unsigned else -(2 ** (bits - 1))
            maximum = 2 ** bits - 1 if unsigned else 2 ** (bits - 1) - 1
            if not minimum <= value <= maximum:
                raise ValueError(name + ' 超出 ' + kind + ' 范围')
        result[name] = value
    return result


class TestPanel(Node):
    def __init__(self, input_source='web', vision_topic=VISION_TOPIC, profile='center'):
        super().__init__('qyg_test_web')
        if input_source not in ('web', 'referee') or profile not in ('center', 'pvp'):
            raise ValueError('输入来源或任务类型无效')
        self.settings = dict(input_source=input_source, vision_topic=vision_topic, profile=profile)
        self.lock = threading.RLock()
        self.jobs = queue.Queue()
        self.schema = {}
        self.groups = {}
        self.publishers_by_message = {}
        self.feedback = None
        self.feedback_at = None
        self.events = []
        self.browser_seen = time.monotonic()
        for name, (command, label, suffix, rate) in MESSAGES.items():
            cls = getattr(interfaces, name)
            message = cls()
            fields = message.get_fields_and_field_types()
            values = {field: getattr(message, field) for field in fields}
            if name == 'GameStatus':
                values.update(game_type=4, game_progress=1, stage_remain_time=300)
            topic = ('/qyg/input/' if input_source == 'web' else '/qyg/referee/') + suffix
            self.schema[name] = dict(command=command, label=label, topic=topic,
                                     fields=fields, default_rate=rate,
                                     constants={k: getattr(cls, k) for k in dir(cls)
                                                if k.isupper() and type(getattr(cls, k)) is int})
            self.groups[name] = dict(values=values, enabled=False, rate_hz=rate or 1.0,
                                     countdown=False, updated_at=time.monotonic(),
                                     next_at=0.0, last_sent=None)
            if input_source == 'web':
                self.publishers_by_message[name] = self.create_publisher(cls, topic, 10)
        self.vision = dict(enabled=False, reference_valid=False, next_at=0.0, last_sent=None)
        self.vision_pub = (self.create_publisher(GimbalCmd, VISION_TOPIC, qos_profile_sensor_data)
                           if vision_topic == VISION_TOPIC else None)
        self.create_subscription(String, '/qyg/decision/status', self.receive_feedback, 10)
        # 100 Hz 调度覆盖面板最高 50 Hz；各消息仍按自己的截止时刻发布。
        self.create_timer(0.01, self.tick, clock=Clock(clock_type=ClockType.STEADY_TIME))

    def event(self, text):
        self.events.insert(0, dict(time=time.strftime('%H:%M:%S'), text=text))
        del self.events[40:]

    def receive_feedback(self, message):
        try:
            value = json.loads(message.data)
            if (not isinstance(value, dict) or value.get('schema_version') != 1 or
                    not isinstance(value.get('task'), str) or not isinstance(value.get('reason'), str)):
                return
            with self.lock:
                previous = self.feedback or {}
                if (previous.get('task'), previous.get('navigation_state'), previous.get('reason')) != (
                        value.get('task'), value.get('navigation_state'), value.get('reason')):
                    self.event('决策：' + value['task'] + ' · ' + value['reason'])
                self.feedback = value
                self.feedback_at = time.monotonic()
        except (ValueError, TypeError):
            return

    def capabilities(self, now):
        feedback = self.feedback or {}
        fresh = self.feedback_at is not None and 0 <= now - self.feedback_at <= 2.0
        actual_source = feedback.get('input_source') if fresh else None
        actual_vision = feedback.get('vision_topic') if fresh else None
        return dict(
            referee_publish=self.settings['input_source'] == 'web' and actual_source in (None, 'web'),
            vision_publish=self.settings['vision_topic'] == VISION_TOPIC and
                actual_vision in (None, VISION_TOPIC),
            source_mismatch=actual_source is not None and actual_source != self.settings['input_source'],
            vision_mismatch=actual_vision is not None and actual_vision != self.settings['vision_topic'],
        )

    def send(self, name, now):
        if not self.capabilities(now)['referee_publish']:
            raise ValueError('真实裁判输入为只读，或页面来源与决策不一致；未发送模拟消息')
        group = self.groups[name]
        values = dict(group['values'])
        if name == 'GameStatus' and group['countdown']:
            values['stage_remain_time'] = max(
                0, values['stage_remain_time'] - int(now - group['updated_at']))
        message = getattr(interfaces, name)()
        for field, value in values.items():
            setattr(message, field, value)
        self.publishers_by_message[name].publish(message)
        group['last_sent'] = now

    def apply(self, body):
        if not isinstance(body, dict):
            raise ValueError('请求必须是 JSON 对象')
        if body.get('operation') == 'stop_all':
            for group in self.groups.values():
                group['enabled'] = False
            self.vision['enabled'] = False
            self.event('已停止全部周期测试数据；决策将按输入超时规则处理')
            return
        if body.get('operation') == 'vision':
            state = body.get('state')
            if state not in ('valid', 'invalid', 'stop'):
                raise ValueError('视觉状态必须为 valid、invalid 或 stop')
            if state != 'stop' and not self.capabilities(time.monotonic())['vision_publish']:
                raise ValueError('决策未选择Web视觉测试话题，不能发送模拟视觉')
            self.vision['enabled'] = state != 'stop'
            if state != 'stop':
                now = time.monotonic()
                self.vision.update(reference_valid=state == 'valid', next_at=now + 0.05)
                self.send_vision(now)
            self.event('视觉测试：' + {'valid': '目标参考有效', 'invalid': '目标参考无效',
                                      'stop': '停止发送'}[state])
            return
        name = body.get('message')
        if name not in self.groups:
            raise ValueError('未知消息类型')
        group = self.groups[name]
        operation = body.get('operation')
        if operation == 'stop':
            group['enabled'] = False
            self.event('停止发送 ' + name)
            return
        if operation not in ('once', 'start'):
            raise ValueError('未知发送操作')
        if not self.capabilities(time.monotonic())['referee_publish']:
            raise ValueError('真实裁判输入为只读，或页面来源与决策不一致；未发送模拟消息')
        values = validate_values(self.schema[name]['fields'], body.get('values'))
        if type(body.get('rate_hz', 1.0)) not in (int, float):
            raise ValueError('频率必须是数值')
        rate = float(body.get('rate_hz', 1.0))
        if not math.isfinite(rate) or not 0.2 <= rate <= 50:
            raise ValueError('频率范围为 0.2-50 Hz')
        countdown = body.get('countdown', False)
        if type(countdown) is not bool:
            raise ValueError('倒计时开关必须是布尔值')
        if operation == 'start' and MESSAGES[name][3] == 0:
            raise ValueError('该类型是事件消息，请使用发送一次')
        now = time.monotonic()
        group.update(values=values, rate_hz=rate, countdown=name == 'GameStatus' and countdown,
                     updated_at=now, next_at=now + 1.0 / rate,
                     enabled=operation == 'start')
        self.send(name, now)
        self.event(('周期发送 ' if operation == 'start' else '发送一次 ') + name)

    def send_vision(self, now):
        if not self.capabilities(now)['vision_publish'] or self.vision_pub is None:
            raise ValueError('当前视觉输入为只读，未发送模拟视觉')
        message = GimbalCmd()
        message.header.stamp = self.get_clock().now().to_msg()
        message.reference_valid = self.vision['reference_valid']
        # 其他控制字段保持默认值，仅发布到隔离测试话题。
        self.vision_pub.publish(message)
        self.vision['last_sent'] = now

    def tick(self):
        with self.lock:
            for _ in range(16):
                try:
                    body, done, result, deadline = self.jobs.get_nowait()
                except queue.Empty:
                    break
                try:
                    if time.monotonic() > deadline:
                        raise ValueError('请求已过期，未执行')
                    self.apply(body)
                    result['ok'] = True
                except (ValueError, TypeError, OverflowError) as error:
                    result.update(ok=False, error=str(error))
                finally:
                    done.set()
            now = time.monotonic()
            capabilities = self.capabilities(now)
            if not capabilities['referee_publish']:
                if any(group['enabled'] for group in self.groups.values()):
                    self.event('模拟裁判发布已锁定：请核对启动来源和决策反馈')
                for group in self.groups.values():
                    group['enabled'] = False
            if not capabilities['vision_publish']:
                if self.vision['enabled']:
                    self.event('决策未选择Web视觉测试，已停止模拟视觉')
                self.vision['enabled'] = False
            if now - self.browser_seen > 3.0:
                if any(g['enabled'] for g in self.groups.values()) or self.vision['enabled']:
                    self.event('页面已失联超过 3 秒，停止周期测试数据')
                for group in self.groups.values():
                    group['enabled'] = False
                self.vision['enabled'] = False
            for name, group in self.groups.items():
                if group['enabled'] and now >= group['next_at']:
                    self.send(name, now)
                    period = 1.0 / group['rate_hz']
                    # 沿原时间表推进，跳过错过的周期，不集中补发旧数据。
                    group['next_at'] += (int((now - group['next_at']) / period) + 1) * period
            if self.vision['enabled'] and now >= self.vision['next_at']:
                self.send_vision(now)
                self.vision['next_at'] += (int((now - self.vision['next_at']) / 0.05) + 1) * 0.05

    def snapshot(self):
        with self.lock:
            now = time.monotonic()
            self.browser_seen = now
            groups = {}
            for name, group in self.groups.items():
                value = copy.deepcopy(group)
                value.update(observed=False, source_age_sec=None, source_fresh=False)
                if self.settings['input_source'] == 'referee':
                    # Display only data actually observed by the decision node.
                    keys = {'GameStatus': ('game_status', 'game_received', 'game_age_sec', 'game_timeout_sec'),
                            'RobotStatus': ('robot_status', 'robot_received', 'robot_age_sec', 'robot_timeout_sec')}
                    value['values'] = {field: None for field in self.schema[name]['fields']}
                    if name in keys and self.feedback:
                        data_key, received_key, age_key, timeout_key = keys[name]
                        observed = self.feedback.get(data_key)
                        if self.feedback.get(received_key) and isinstance(observed, dict):
                            value['observed'] = True
                            value['values'] = {field: observed.get(field) for field in self.schema[name]['fields']}
                            age = self.feedback.get(age_key)
                            if isinstance(age, (int, float)) and math.isfinite(age) and self.feedback_at is not None:
                                value['source_age_sec'] = age + now - self.feedback_at
                                timeout = self.feedback.get(timeout_key, 3.0 if name == 'GameStatus' else 1.0)
                                value['source_fresh'] = (type(timeout) in (int, float) and
                                                         math.isfinite(timeout) and timeout > 0 and
                                                         0 <= value['source_age_sec'] <= timeout and
                                                         now - self.feedback_at <= 2.0)
                value['last_sent_age_sec'] = None if value['last_sent'] is None else now - value['last_sent']
                # uint64 通过十进制字符串传给 JS，避免超过 2^53 后丢精度。
                for field, kind in self.schema[name]['fields'].items():
                    if kind in ('uint64', 'int64') and value['values'][field] is not None:
                        value['values'][field] = str(value['values'][field])
                groups[name] = value
            vision = dict(enabled=self.vision['enabled'], reference_valid=self.vision['reference_valid'],
                          topic=VISION_TOPIC, rate_hz=20,
                          last_sent_age_sec=None if self.vision['last_sent'] is None else now - self.vision['last_sent'])
            return dict(groups=groups, vision=vision, feedback=copy.deepcopy(self.feedback),
                        mode=dict(self.settings, **self.capabilities(now)),
                        feedback_age_sec=None if self.feedback_at is None else now - self.feedback_at,
                        events=list(self.events), ros_ok=rclpy.ok())


STATIC_ROUTES = {
    '/': ('index.html', 'text/html'),
    '/app.js': ('app.js', 'text/javascript'),
    '/style.css': ('style.css', 'text/css'),
    '/bt_studio.css': ('bt_studio.css', 'text/css'),
    '/bt_studio_model.js': ('bt_studio_model.js', 'text/javascript'),
    '/bt_studio_xml.js': ('bt_studio_xml.js', 'text/javascript'),
    '/bt_studio_validator.js': ('bt_studio_validator.js', 'text/javascript'),
    '/bt_studio.js': ('bt_studio.js', 'text/javascript'),
    **studio_backend.ROUND2_STATIC_ROUTES,
}

# 固定映射包内已验证 XML 模板，不接受任意路径参数，且仅提供只读访问。
EDITOR_TEMPLATES = {
    '/api/editor/templates/center': ('center', 'center.xml'),
    '/api/editor/templates/pvp': ('pvp', 'pvp.xml'),
}


def resolve_package_subdir(subdir, fallback_base=None):
    source_dir = Path(__file__).resolve().parents[1] / subdir
    if source_dir.is_dir():
        return source_dir
    if fallback_base is not None:
        candidate = Path(fallback_base) / subdir
        if candidate.is_dir():
            return candidate
    try:
        from ament_index_python.packages import get_package_share_directory
        share_dir = Path(get_package_share_directory('qyg_bt')) / subdir
        if share_dir.is_dir():
            return share_dir
    except Exception:
        pass
    return source_dir


def handler_for(panel, assets, token, tree_dir=None, config_dir=None, tool_override=None):
    resolved_tree_dir = Path(tree_dir) if tree_dir is not None else resolve_package_subdir('tree', Path(assets).parent)
    resolved_config_dir = Path(config_dir) if config_dir is not None else resolve_package_subdir('config', Path(assets).parent)
    package_root = resolved_tree_dir.parent

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reply(self, status, value, content_type='application/json; charset=utf-8'):
            data = value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == '/api/schema':
                self.reply(200, dict(messages=panel.schema, token=token,
                                     settings=panel.settings,
                                     ros_domain_id=panel.context.get_domain_id()))
            elif path == '/api/state':
                self.reply(200, panel.snapshot())
            elif path in EDITOR_TEMPLATES:
                template_id, filename = EDITOR_TEMPLATES[path]
                xml_path = resolved_tree_dir / filename
                if not xml_path.is_file():
                    self.reply(404, dict(error='未找到内置模板文件 ' + filename))
                    return
                self.reply(200, dict(id=template_id, filename=filename,
                                     xml=xml_path.read_text(encoding='utf-8')))
            elif path in studio_backend.EDITOR_CONFIG_ROUTES:
                cfg_id, filename = studio_backend.EDITOR_CONFIG_ROUTES[path]
                cfg_path = resolved_config_dir / filename
                if not cfg_path.is_file():
                    self.reply(404, dict(error='未找到内置配置文件 ' + filename))
                    return
                self.reply(200, dict(id=cfg_id, filename=filename,
                                     yaml=cfg_path.read_text(encoding='utf-8')))
            elif path in studio_backend.EDITOR_CSV_ROUTES:
                csv_id, filename = studio_backend.EDITOR_CSV_ROUTES[path]
                csv_path = resolved_config_dir / filename
                if not csv_path.is_file():
                    self.reply(404, dict(error='未找到内置巡逻 CSV 文件 ' + filename))
                    return
                self.reply(200, dict(id=csv_id, filename=filename,
                                     csv=csv_path.read_text(encoding='utf-8')))
            elif path == '/api/editor/node-model':
                self.reply(200, studio_backend.get_node_model_payload(
                    package_root, tool_override=tool_override))
            elif path in STATIC_ROUTES:
                name, kind = STATIC_ROUTES[path]
                file_path = assets / name
                if not file_path.is_file():
                    self.reply(404, dict(error='未找到静态资源 ' + name))
                    return
                self.reply(200, file_path.read_bytes(), kind + '; charset=utf-8')
            else:
                self.reply(404, dict(error='Not found'))

        def do_POST(self):
            path = urlsplit(self.path).path
            if path not in ('/api/publish', '/api/editor/verify-cpp'):
                self.reply(404, dict(error='Not found'))
                return
            if not hmac.compare_digest(self.headers.get('X-QYG-Token', ''), token):
                self.reply(403, dict(error='页面令牌无效，请刷新页面'))
                return
            if path == '/api/editor/verify-cpp':
                try:
                    length = int(self.headers.get('Content-Length', '0'))
                    if not 0 < length <= studio_backend.MAX_PAYLOAD_BYTES * 2:
                        raise ValueError('请求长度无效')
                    body = json.loads(self.rfile.read(length))
                    if not isinstance(body, dict):
                        raise ValueError('请求必须是 JSON 对象')
                    res = studio_backend.verify_xml_with_cpp_tool(
                        body.get('xml', ''),
                        csv_text=body.get('csv'),
                        map_frame=body.get('map_frame', 'map'),
                        package_root=package_root,
                        tool_override=tool_override,
                    )
                    self.reply(200, res)
                except (ValueError, TypeError) as error:
                    self.reply(400, dict(ok=False, cpp_verified=False, error=str(error)))
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 65536:
                    raise ValueError('请求长度无效')
                body = json.loads(self.rfile.read(length))
                done, result = threading.Event(), {}
                panel.jobs.put((body, done, result, time.monotonic() + 2.5))
                if not done.wait(3):
                    self.reply(504, dict(error='ROS 接口响应超时，请查看状态后再操作'))
                    return
                self.reply(200 if result.get('ok') else 400, result)
            except (ValueError, TypeError) as error:
                self.reply(400, dict(error=str(error)))
    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=2351)
    parser.add_argument('--input-source', choices=['web', 'referee'], default='web')
    parser.add_argument('--vision-topic', default=VISION_TOPIC)
    parser.add_argument('--profile', choices=['center', 'pvp'], default='center')
    args, ros_args = parser.parse_known_args()
    assets = resolve_package_subdir('web')
    tree_dir = resolve_package_subdir('tree')
    config_dir = resolve_package_subdir('config')
    rclpy.init(args=ros_args)
    panel = TestPanel(args.input_source, args.vision_topic, args.profile)
    executor = SingleThreadedExecutor()
    executor.add_node(panel)
    server = ThreadingHTTPServer(
        (args.host, args.port),
        handler_for(panel, assets, secrets.token_urlsafe(24), tree_dir=tree_dir, config_dir=config_dir),
    )
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    stop = threading.Event()
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    print(f'QYG ROS test panel: http://{args.host}:{server.server_port}', flush=True)
    try:
        while rclpy.ok() and not stop.is_set():
            executor.spin_once(timeout_sec=0.05)
    finally:
        server.shutdown()
        server.server_close()
        executor.remove_node(panel)
        panel.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
