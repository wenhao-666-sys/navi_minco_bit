#!/usr/bin/env python3
"""Repeatable simulation-only trial driver; never supplies perception data."""
import argparse
import json
from pathlib import Path
import time

import rclpy
from rclpy.action import ActionClient
from rclpy.node import Node
from rclpy.parameter import Parameter
from nav2_msgs.action import NavigateToPose
from std_srvs.srv import SetBool, Trigger


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    parser.add_argument('--navigate', action='store_true')
    parser.add_argument('--goal-x', type=float, default=9.8)
    parser.add_argument('--goal-y', type=float, default=7.3)
    parser.add_argument('--warmup', type=float, default=10.0, help='ROS seconds before navigation/target start')
    parser.add_argument('--duration', type=float, default=20.0, help='ROS seconds after target start')
    parser.add_argument('--wall-budget', type=float, default=240.0)
    args, ros_args = parser.parse_known_args()
    if min(args.warmup, args.duration, args.wall_budget) <= 0:
        parser.error('time budgets must be positive')
    output = Path(args.output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    rclpy.init(args=ros_args)
    node = Node('dynamic_trial_driver', parameter_overrides=[Parameter('use_sim_time', value=True)])
    running = node.create_client(SetBool, '/dynamic_test/set_running')
    freeze = node.create_client(Trigger, '/dynamic_test/freeze_reference')
    nav = ActionClient(node, NavigateToPose, '/navigate_to_pose')
    report = dict(navigation_requested=args.navigate, goal=[args.goal_x, args.goal_y], events=[],
                  navigation_status=None, completion='wall_budget')
    def now():
        return node.get_clock().now().nanoseconds * 1e-9
    def event(kind, **values):
        row = dict(kind=kind, ros_time=now(), **values)
        report['events'].append(row)
        print(json.dumps(row), flush=True)
    deadline = time.monotonic() + args.wall_budget
    goal_future = goal_handle = result_future = freeze_future = None
    started = completed = None
    frozen = False
    try:
        while rclpy.ok() and time.monotonic() < deadline:
            rclpy.spin_once(node, timeout_sec=.05)
            t = now()
            if t < args.warmup or not running.service_is_ready():
                continue
            if args.navigate:
                if goal_future is None:
                    if not nav.server_is_ready():
                        continue
                    goal = NavigateToPose.Goal()
                    goal.pose.header.frame_id = 'map'
                    goal.pose.header.stamp = node.get_clock().now().to_msg()
                    goal.pose.pose.position.x, goal.pose.pose.position.y = args.goal_x, args.goal_y
                    goal.pose.pose.orientation.w = 1.0
                    goal_future = nav.send_goal_async(goal)
                    event('goal_sent')
                if goal_handle is None:
                    if not goal_future.done():
                        continue
                    goal_handle = goal_future.result()
                    if not goal_handle.accepted:
                        report['completion'] = 'goal_rejected'
                        break
                    result_future = goal_handle.get_result_async()
                    event('goal_accepted')
                if not frozen and result_future.done():
                    # A blocked baseline can finish/abort before any reference
                    # exists. Preserve its actual action status; do not wait
                    # until the wall budget or start a target without a route.
                    report['navigation_status'] = result_future.result().status
                    report['completion'] = 'navigation_result_before_target'
                    event('navigation_result', status=report['navigation_status'], before_target=True)
                    break
                if not frozen:
                    if not freeze.service_is_ready():
                        continue
                    if freeze_future is None:
                        freeze_future = freeze.call_async(Trigger.Request())
                    if not freeze_future.done():
                        continue
                    frozen = freeze_future.result().success
                    freeze_future = None
                    if not frozen:
                        continue
                    event('reference_frozen')
            if started is None:
                future = running.call_async(SetBool.Request(data=True))
                rclpy.spin_until_future_complete(node, future, timeout_sec=3)
                if not future.done() or not future.result().success:
                    report['completion'] = 'target_start_failed'
                    break
                started = now()
                event('target_started')
            if result_future is not None and result_future.done() and completed is None:
                report['navigation_status'] = result_future.result().status
                completed = t
                event('navigation_result', status=report['navigation_status'])
            if (completed is not None and t - completed >= 2) or t - started >= args.duration:
                report['completion'] = 'navigation_result' if completed is not None else 'ros_duration'
                break
    except KeyboardInterrupt:
        report['completion'] = 'interrupted'
    finally:
        if goal_handle is not None and report['navigation_status'] is None:
            future = goal_handle.cancel_goal_async()
            rclpy.spin_until_future_complete(node, future, timeout_sec=2)
            event('goal_cancel_requested')
        if running.service_is_ready():
            future = running.call_async(SetBool.Request(data=False))
            rclpy.spin_until_future_complete(node, future, timeout_sec=2)
            event('target_stop_requested')
        (output / 'driver.json').write_text(json.dumps(report, indent=2))
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
