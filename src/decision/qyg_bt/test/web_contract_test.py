#!/usr/bin/python3
"""Exercise an already-running panel in an isolated ROS_DOMAIN_ID; no Nav2 or hardware."""
import argparse
import json
import time
import urllib.error
import urllib.request

import qyg_interfaces.msg as interfaces
import rclpy
from std_msgs.msg import String


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', required=True)
    args = parser.parse_args()
    base = args.url.rstrip('/')

    def get(path):
        with urllib.request.urlopen(base + path, timeout=4) as response:
            return json.load(response)

    configuration = get('/api/schema')
    schema, token = configuration['messages'], configuration['token']
    assert len(schema) == 14
    assert sum(len(item['fields']) for item in schema.values()) == 64
    for path in ('/', '/app.js', '/style.css'):
        with urllib.request.urlopen(base + path, timeout=4) as response:
            assert response.status == 200 and len(response.read()) > 100

    def post(body, expected=200, authenticated=True):
        headers = {'Content-Type': 'application/json'}
        if authenticated:
            headers['X-QYG-Token'] = token
        request = urllib.request.Request(base + '/api/publish', json.dumps(body).encode(), headers)
        try:
            with urllib.request.urlopen(request, timeout=4) as response:
                code, data = response.status, json.load(response)
        except urllib.error.HTTPError as error:
            code, data = error.code, json.load(error)
        assert code == expected, (body, code, data)
        return data

    rclpy.init(args=[])
    node = rclpy.create_node('qyg_web_contract_probe')
    if node.context.get_domain_id() == 0 or configuration.get('ros_domain_id') != node.context.get_domain_id():
        node.destroy_node()
        rclpy.shutdown()
        raise SystemExit('测试必须使用非零的独立 ROS_DOMAIN_ID，且与测试 Web 后端相同')
    received, subscriptions = {}, []
    for name, spec in schema.items():
        received[name] = []
        subscriptions.append(node.create_subscription(
            getattr(interfaces, name), spec['topic'],
            lambda msg, name=name: received[name].append(msg), 100))

    def spin_until(condition, timeout=4, heartbeat=True):
        deadline = time.monotonic() + timeout
        next_heartbeat = 0
        while time.monotonic() < deadline:
            rclpy.spin_once(node, timeout_sec=0.05)
            if heartbeat and time.monotonic() >= next_heartbeat:
                get('/api/state')
                next_heartbeat = time.monotonic() + 0.5
            if condition():
                return
        raise AssertionError('Timed out waiting for ROS/HTTP contract')

    try:
        spin_until(lambda: all(node.count_publishers(s['topic']) for s in schema.values()), timeout=8)
        time.sleep(0.3)
        values_by_name = {}
        for name, spec in schema.items():
            values = {field: (True if kind == 'boolean' else 1.25 if kind in ('float', 'double')
                             else '18446744073709551615' if kind == 'uint64'
                             else -7 if kind.startswith('int') else 7)
                      for field, kind in spec['fields'].items()}
            if name == 'GameStatus':
                values.update(game_type=4, game_progress=4, stage_remain_time=300,
                              sync_time_stamp='18446744073709551615')
            if name == 'RobotStatus':
                values.update(robot_id=7, robot_level=1, current_hp=80, maximum_hp=400,
                              chassis_power_enabled=True, gimbal_power_enabled=True,
                              shooter_power_enabled=True)
            if name == 'GameResult':
                values.update(winner=2)
            if name == 'RefereeWarning':
                values.update(level=2, offending_robot_id=7, count=1)
            if name == 'RobotHurt':
                values.update(armor_id=1, hp_deduction_reason=0,
                              hit_sequence=12, hit_position_x=-20, hit_position_y=30)
            if name == 'ShootData':
                values.update(bullet_type=1, shooter_number=1, launching_frequency=10, initial_speed=25.0)
            if name == 'FieldEvent':
                values.update(event_data_2=1 << 26)
            if name == 'RfidStatus':
                values.update(rfid_status=1 << 13)
            values_by_name[name] = values
            post(dict(operation='once', message=name, values=values))
            spin_until(lambda name=name: bool(received[name]))
            actual = received[name][-1]
            for field, value in values.items():
                assert getattr(actual, field) == (int(value) if isinstance(value, str) else value), (name, field)
        print('PASS: all 14 message types published and received with exact field values')
        snapshot = get('/api/state')
        assert snapshot['groups']['GameStatus']['values']['sync_time_stamp'] == '18446744073709551615'

        invalid = dict(values_by_name['RobotStatus'], current_hp=65536)
        post(dict(operation='once', message='RobotStatus', values=invalid), expected=400)
        invalid = dict(values_by_name['GameStatus'], game_type=True)
        post(dict(operation='once', message='GameStatus', values=invalid), expected=400)
        post(dict(operation='once', message='GameStatus', values={}), expected=400)
        post(dict(operation='start', message='ShootData', values=values_by_name['ShootData']), expected=400)
        post(dict(operation='stop_all'), expected=403, authenticated=False)
        print('PASS: integer bounds, bool/int distinction, complete fields, event mode and POST token')

        get('/api/state')
        countdown = dict(values_by_name['GameStatus'], stage_remain_time=3, sync_time_stamp='0')
        post(dict(operation='start', message='GameStatus', values=countdown, rate_hz=10, countdown=True))
        spin_until(lambda: any(m.stage_remain_time == 2 for m in received['GameStatus']), timeout=3)
        post(dict(operation='stop', message='GameStatus'))
        assert not get('/api/state')['groups']['GameStatus']['enabled']
        print('PASS: periodic GameStatus countdown and explicit stop')

        feedback_pub = node.create_publisher(String, '/qyg/decision/status', 10)
        spin_until(lambda: feedback_pub.get_subscription_count() > 0)
        feedback = String()
        feedback.data = json.dumps(dict(schema_version=1, task='WAITING_GOAL', reason='隔离测试反馈通道'))
        feedback_pub.publish(feedback)
        spin_until(lambda: get('/api/state')['feedback'] is not None)
        assert get('/api/state')['feedback']['reason'] == '隔离测试反馈通道'
        print('PASS: feedback comes from ROS status subscription; C++ decision not exercised')

        get('/api/state')
        post(dict(operation='start', message='GameStatus', values=countdown, rate_hz=1))
        deadline = time.monotonic() + 3.5
        while time.monotonic() < deadline:
            rclpy.spin_once(node, timeout_sec=0.05)
        assert not get('/api/state')['groups']['GameStatus']['enabled']
        print('PASS: browser heartbeat expiry stops periodic input')
    finally:
        post(dict(operation='stop_all'))
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
