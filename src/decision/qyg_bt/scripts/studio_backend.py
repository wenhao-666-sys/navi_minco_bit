"""Modular Round-2 backend helpers for QYG Decision Studio (zero ROS dependency)."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

MAX_PAYLOAD_BYTES = 256 * 1024

ROUND2_STATIC_ROUTES = {
    '/bt_studio_params.js': ('bt_studio_params.js', 'text/javascript'),
    '/bt_studio_csv.js': ('bt_studio_csv.js', 'text/javascript'),
    '/bt_studio_project.js': ('bt_studio_project.js', 'text/javascript'),
}

# 固定只读映射包内默认 YAML/CSV，不接受任意路径参数。
EDITOR_CONFIG_ROUTES = {
    '/api/editor/configs/center': ('center', 'center.yaml'),
    '/api/editor/configs/pvp': ('pvp', 'pvp.yaml'),
}

EDITOR_CSV_ROUTES = {
    '/api/editor/csv/pvp': ('pvp', 'pvp_waypoints.csv'),
}


def find_qyg_bt_tool(package_root=None):
    candidates = []
    here = Path(__file__).resolve().parent
    candidates.append(here / 'qyg_bt_tool')
    if package_root is not None:
        pkg = Path(package_root).resolve()
        if len(pkg.parents) >= 3:
            candidates.append(pkg.parents[2] / 'install' / 'qyg_bt' / 'lib' / 'qyg_bt' / 'qyg_bt_tool')
    try:
        from ament_index_python.packages import get_package_prefix
        candidates.append(Path(get_package_prefix('qyg_bt')) / 'lib' / 'qyg_bt' / 'qyg_bt_tool')
    except Exception:
        pass
    which_path = shutil.which('qyg_bt_tool')
    if which_path:
        candidates.append(Path(which_path))
    for path in candidates:
        if path.is_file() and os.access(str(path), os.X_OK):
            return path
    return None


def _normalize_short_type(raw_type):
    if 'PoseStamped' in raw_type:
        return 'PoseStamped'
    if raw_type == 'bool':
        return 'bool'
    if raw_type in ('double', 'float'):
        return 'double'
    if 'string' in raw_type:
        return 'string'
    if raw_type in ('int', 'int32_t', 'int64_t', 'uint32_t'):
        return 'int'
    return raw_type or 'any'


def extract_cpp_source_manifest(package_root):
    """Fallback static inspection from C++ sources when qyg_bt_tool is not compiled yet.

    Explicitly marked verified_binary=False; never claims compiled C++ factory verification.
    """
    pkg = Path(package_root)
    src_dir = pkg / 'src'
    nodes = {
        'ReactiveSequence': {'id': 'ReactiveSequence', 'node_type': 'Control', 'builtin': True, 'ports': []},
        'ReactiveFallback': {'id': 'ReactiveFallback', 'node_type': 'Control', 'builtin': True, 'ports': []},
        'Fallback': {'id': 'Fallback', 'node_type': 'Control', 'builtin': True, 'ports': []},
    }
    class_files = {
        'HasValidTarget': ('Condition', src_dir / 'condition' / 'has_valid_target.cpp'),
        'VisionPauseRequired': ('Condition', src_dir / 'condition' / 'vision_pause_required.cpp'),
        'PauseNavigationForVision': ('Action', src_dir / 'action' / 'pause_navigation_for_vision.cpp'),
        'RobotHealthReady': ('Condition', src_dir / 'condition' / 'robot_health_ready.cpp'),
        'NeedsSupply': ('Condition', src_dir / 'condition' / 'needs_supply.cpp'),
        'GameReady': ('Condition', src_dir / 'condition' / 'game_ready.cpp'),
        'NavigateToGoal': ('Action', src_dir / 'action' / 'navigate_to_goal.cpp'),
        'PatrolPoints': ('Decorator', src_dir / 'decorator' / 'patrol_points.cpp'),
    }

    port_pattern = re.compile(
        r'BT::(InputPort|OutputPort|BidirectionalPort)<\s*([^>]+?)\s*>\s*\(\s*"([^"]+)"'
        r'(?:\s*,\s*([^,)"][^,)]*?)\s*,\s*"([^"]*)"|\s*,\s*"([^"]*)")?\s*\)'
    )

    for reg_id, (node_type, cpp_path) in class_files.items():
        ports = []
        if cpp_path.is_file():
            text = cpp_path.read_text(encoding='utf-8')
            for match in port_pattern.finditer(text):
                kind, raw_type, pname, def_val, desc_with_def, desc_only = match.groups()
                direction = 'in' if kind == 'InputPort' else ('out' if kind == 'OutputPort' else 'inout')
                clean_def = ''
                if def_val is not None:
                    clean_def = def_val.strip().strip('"')
                ports.append({
                    'name': pname,
                    'direction': direction,
                    'cpp_type': raw_type.strip(),
                    'type': _normalize_short_type(raw_type.strip()),
                    'default_value': clean_def,
                    'has_default': bool(clean_def),
                    'description': (desc_with_def if desc_with_def is not None else (desc_only or '')),
                })
        ports.sort(key=lambda item: item['name'])
        nodes[reg_id] = {
            'id': reg_id,
            'node_type': node_type,
            'builtin': False,
            'ports': ports,
        }

    # NavigateCenter 兼容别名（对应 node_registry.cpp 的默认端口覆写）
    nav_ports = [dict(p) for p in nodes['NavigateToGoal']['ports']]
    overrides = {'goal': '{center_goal}', 'goal_configured': '{center_goal_configured}', 'task': 'center'}
    for port in nav_ports:
        if port['name'] in overrides:
            port['default_value'] = overrides[port['name']]
            port['has_default'] = True
    nodes['NavigateCenter'] = {
        'id': 'NavigateCenter',
        'node_type': 'Action',
        'builtin': False,
        'ports': nav_ports,
    }

    canonical = json.dumps(nodes, sort_keys=True, ensure_ascii=False)
    manifest_hash = hashlib.sha256(canonical.encode('utf-8')).hexdigest()[:16]
    return {
        'schema_version': 1,
        'source': 'cpp_source_unbuilt',
        'bt_cpp_version': '3.8.7 (unbuilt source)',
        'manifest_hash': manifest_hash,
        'nodes': nodes,
    }


def get_node_model_payload(package_root, tool_override=None):
    tool = Path(tool_override) if tool_override else find_qyg_bt_tool(package_root)
    if tool is not None and tool.is_file() and os.access(str(tool), os.X_OK):
        try:
            proc = subprocess.run(
                [str(tool), '--export-model-json'],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                manifest = json.loads(proc.stdout)
                return {
                    'ok': True,
                    'source': 'cpp_factory',
                    'verified_binary': True,
                    'build_required': False,
                    'manifest': manifest,
                }
            return {
                'ok': False,
                'source': 'cpp_factory_error',
                'verified_binary': False,
                'build_required': False,
                'error': (proc.stderr or proc.stdout or 'qyg_bt_tool 返回非零状态').strip()[:300],
                'manifest': extract_cpp_source_manifest(package_root),
            }
        except Exception as err:
            return {
                'ok': False,
                'source': 'cpp_factory_error',
                'verified_binary': False,
                'build_required': False,
                'error': '执行 qyg_bt_tool 失败：' + str(err),
                'manifest': extract_cpp_source_manifest(package_root),
            }

    return {
        'ok': True,
        'source': 'cpp_source_unbuilt',
        'verified_binary': False,
        'build_required': True,
        'message': '本机尚未编译 qyg_bt_tool，当前展示从 C++ 源码静态提取的参考模型（尚未经编译后的 C++ 工厂实时同步）。',
        'manifest': extract_cpp_source_manifest(package_root),
    }


def verify_xml_with_cpp_tool(xml_text, csv_text=None, map_frame='map', package_root=None, tool_override=None):
    def make_fail(
        level,
        errors,
        tool_available,
        xml_factory_ok=False,
        csv_checked=False,
        csv_ok=True,
        csv_errors=None,
        ticked='unknown',
        returncode=None,
    ):
        out = {
            'ok': False,
            'xml_factory_ok': xml_factory_ok,
            'cpp_verified': xml_factory_ok,
            'tool_available': tool_available,
            'verification_level': level,
            # 绝不伪造 ticked=False：仅保留子进程实际返回的布尔值，无法确定时保持 'unknown'。
            'ticked': ticked,
            'csv_checked': csv_checked,
            'csv_ok': csv_ok,
            'errors': list(errors),
            'csv_errors': list(csv_errors or []),
            'warnings': [],
        }
        if returncode is not None:
            out['returncode'] = returncode
        return out

    if not isinstance(xml_text, str) or not xml_text.strip():
        return make_fail('failed', ['XML 内容为空'], False, ticked='unknown')
    if len(xml_text.encode('utf-8')) > MAX_PAYLOAD_BYTES:
        return make_fail('failed', ['XML 体积超过 256 KB 上限'], False, ticked='unknown')
    if csv_text is not None and (not isinstance(csv_text, str) or len(csv_text.encode('utf-8')) > MAX_PAYLOAD_BYTES):
        return make_fail('failed', ['CSV 体积超过上限或格式无效'], False, ticked='unknown')
    frame = str(map_frame or 'map').strip()
    if not frame or not re.fullmatch(r'[A-Za-z0-9_./-]+', frame):
        return make_fail('failed', ['map_frame 坐标系名称无效'], False, ticked='unknown')

    tool = Path(tool_override) if tool_override else find_qyg_bt_tool(package_root)
    if tool is None or not tool.is_file() or not os.access(str(tool), os.X_OK):
        return make_fail(
            'tool_unbuilt',
            [
                '本机尚未编译 qyg_bt_tool 可执行文件，无法执行真实 C++ BehaviorTree.CPP v3 工厂加载验证；'
                '请先构建 qyg_bt 包后再验证（当前仅为前端静态校验）。'
            ],
            False,
            ticked='unknown',
        )

    csv_supplied = csv_text is not None and bool(csv_text.strip())
    with tempfile.TemporaryDirectory(prefix='qyg_bt_verify_') as tmp_dir:
        cmd = [str(tool), '--verify-xml', '-']
        if csv_supplied:
            csv_file = Path(tmp_dir) / 'patrol.csv'
            csv_file.write_text(csv_text, encoding='utf-8')
            cmd.extend(['--csv', str(csv_file), '--map-frame', frame])
        try:
            proc = subprocess.run(
                cmd,
                input=xml_text,
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            # 信号异常终止（returncode < 0）：拒绝保留任何工厂成功状态，ticked 记为 unknown。
            if proc.returncode < 0:
                detail = (proc.stderr or '').strip()[:240]
                return make_fail(
                    'failed',
                    [
                        f'qyg_bt_tool 被信号异常终止（signal={-proc.returncode}，exit={proc.returncode}），拒绝保留工厂验证成功状态'
                        + (f'：{detail}' if detail else '')
                    ],
                    True,
                    xml_factory_ok=False,
                    ticked='unknown',
                    returncode=proc.returncode,
                )

            if not proc.stdout.strip():
                detail = (proc.stderr or '').strip()[:240]
                return make_fail(
                    'failed',
                    [f'qyg_bt_tool 未返回 JSON 结果（exit={proc.returncode}）' + (f'：{detail}' if detail else '')],
                    True,
                    ticked='unknown',
                    returncode=proc.returncode,
                )
            try:
                payload = json.loads(proc.stdout)
            except Exception as parse_err:
                return make_fail(
                    'failed',
                    [f'qyg_bt_tool 返回非合法 JSON（exit={proc.returncode}）：{parse_err}'],
                    True,
                    ticked='unknown',
                    returncode=proc.returncode,
                )

            if not isinstance(payload, dict):
                return make_fail(
                    'failed',
                    ['qyg_bt_tool 返回结构不是 JSON 对象'],
                    True,
                    ticked='unknown',
                    returncode=proc.returncode,
                )

            # 保留子进程实际返回的 ticked（若存在且为布尔），无法确定时保持 'unknown'，绝不伪造 false。
            observed_ticked = payload['ticked'] if ('ticked' in payload and type(payload['ticked']) is bool) else 'unknown'

            # 严格检查核心布尔字段类型（禁止 truthy 整数/字符串）
            for key in ('ok', 'cpp_verified', 'ticked'):
                if key not in payload or type(payload[key]) is not bool:
                    return make_fail(
                        'failed',
                        [f'qyg_bt_tool 输出缺少或包含非布尔字段：{key}'],
                        True,
                        ticked=observed_ticked,
                        returncode=proc.returncode,
                    )

            if payload['ticked'] is not False:
                return make_fail(
                    'failed',
                    ['安全检查失败：qyg_bt_tool 实际返回 ticked=true（异常触发 tick），结果已拒绝并保留原始 ticked 证据'],
                    True,
                    xml_factory_ok=False,
                    ticked=payload['ticked'],
                    returncode=proc.returncode,
                )

            xml_factory_ok = payload.get('xml_factory_ok', payload['cpp_verified'])
            if type(xml_factory_ok) is not bool:
                return make_fail(
                    'failed',
                    ['qyg_bt_tool 输出字段 xml_factory_ok 必须为布尔类型'],
                    True,
                    ticked=observed_ticked,
                    returncode=proc.returncode,
                )

            csv_checked = payload.get('csv_checked', False)
            csv_ok = payload.get('csv_ok', True)
            if type(csv_checked) is not bool or type(csv_ok) is not bool:
                return make_fail(
                    'failed',
                    ['qyg_bt_tool 输出字段 csv_checked/csv_ok 必须为布尔类型'],
                    True,
                    ticked=observed_ticked,
                    returncode=proc.returncode,
                )

            errors = payload.get('errors', [])
            csv_errors = payload.get('csv_errors', [])
            warnings = payload.get('warnings', [])
            if not isinstance(errors, list) or not isinstance(csv_errors, list) or not isinstance(warnings, list):
                return make_fail(
                    'failed',
                    ['qyg_bt_tool 输出 errors/csv_errors/warnings 必须为数组'],
                    True,
                    ticked=observed_ticked,
                    returncode=proc.returncode,
                )

            # 严格检查退出码与返回字段一致性，拒绝任何相互矛盾的结果
            contradictions = []
            if proc.returncode != 0 and payload['ok'] is True:
                contradictions.append(f'子进程退出码非零 ({proc.returncode})，但 ok=true')
            if proc.returncode == 0 and payload['ok'] is False:
                contradictions.append('子进程退出码为 0，但 ok=false')
            if payload['ok'] is True and (errors or csv_errors):
                contradictions.append('返回 ok=true，但存在非空错误列表')
            if xml_factory_ok is True and len(errors) > 0:
                contradictions.append('存在非空 XML 错误列表，但 xml_factory_ok=true')
            if payload['ok'] is True and (not xml_factory_ok or (csv_checked and not csv_ok)):
                contradictions.append('返回 ok=true，但 xml_factory_ok 或 csv_ok 为 false')
            if payload['cpp_verified'] != xml_factory_ok:
                contradictions.append('返回字段 cpp_verified 与 xml_factory_ok 不一致')
            if csv_supplied and not csv_checked:
                contradictions.append('已提供 CSV 校验输入，但子进程未报告 csv_checked=true')
            if contradictions:
                return make_fail(
                    'failed',
                    ['qyg_bt_tool 返回结果存在矛盾：' + '；'.join(contradictions)],
                    True,
                    xml_factory_ok=False,
                    ticked=observed_ticked,
                    returncode=proc.returncode,
                )

            # 仅正常协议约定的“CSV 单独失败”（returncode > 0、无 XML 错误、xml_factory_ok=true、csv_checked=true、csv_ok=false、有 csv_errors）
            # 才允许保留真实的 XML 工厂创建成功状态；其余非零退出一律拒绝保留。
            is_clean_csv_only_fail = (
                proc.returncode > 0
                and xml_factory_ok is True
                and len(errors) == 0
                and csv_checked is True
                and csv_ok is False
                and len(csv_errors) > 0
            )
            if proc.returncode != 0:
                if not is_clean_csv_only_fail:
                    xml_factory_ok = False
                if not errors and not csv_errors:
                    errors = [f'qyg_bt_tool 验证失败（退出码 {proc.returncode}）']

            result = dict(payload)
            result['returncode'] = proc.returncode
            result['tool_available'] = True
            result['ticked'] = observed_ticked
            result['ok'] = bool(proc.returncode == 0 and payload['ok'] and xml_factory_ok and (not csv_checked or csv_ok))
            result['xml_factory_ok'] = xml_factory_ok
            result['cpp_verified'] = xml_factory_ok
            result['csv_checked'] = csv_checked
            result['csv_ok'] = csv_ok
            result['errors'] = errors
            result['csv_errors'] = csv_errors
            result['warnings'] = warnings
            if result['ok']:
                result['verification_level'] = 'cpp_factory_verified'
            elif is_clean_csv_only_fail:
                result['verification_level'] = 'csv_failed'
            else:
                result['verification_level'] = 'failed'
            return result
        except subprocess.TimeoutExpired:
            return make_fail('failed', ['qyg_bt_tool 离线验证超时（5 秒）'], True, ticked='unknown')
        except Exception as err:
            return make_fail('failed', ['调用 qyg_bt_tool 失败：' + str(err)], True, ticked='unknown')
