"""Temporarily suspend one node belonging to a designated simulation launch.

Never finds nodes by name outside the saved launch process tree. SIGCONT in
finally prevents cleanup from leaving a stopped descendant behind.
"""
import argparse
import json
import os
from pathlib import Path
import signal
import time

import rclpy
from rclpy.node import Node
from rclpy.parameter import Parameter

from .dynamic_test_suite import process_table


def find_owned_node(owner, executable):
    table = process_table()
    owned = {owner}
    while True:
        children = {pid for pid, (parent, _) in table.items() if parent in owned}
        if children <= owned:
            break
        owned |= children
    matches = []
    for pid in owned - {owner}:
        try:
            argv = Path(f'/proc/{pid}/cmdline').read_bytes().split(b'\0')
            if any(Path(os.fsdecode(arg)).name == executable for arg in argv[:3]):
                matches.append((pid, table[pid][1]))
        except OSError:
            continue
    if len(matches) != 1:
        raise RuntimeError(f'expected one owned {executable}, found {len(matches)}')
    return matches[0]


def signal_if_same(pid, start_tick, sig):
    current = process_table()
    if pid not in current or current[pid][1] != start_tick:
        return False
    os.kill(pid, sig)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--owner-pid', type=int, required=True)
    parser.add_argument('--node', choices=('pointcloud_self_filter', 'dbscan_cluster_node'), required=True)
    parser.add_argument('--trial', required=True)
    parser.add_argument('--after-target', type=float, default=1.)
    parser.add_argument('--hold', type=float, default=2.)
    parser.add_argument('--wall-budget', type=float, default=240.)
    args = parser.parse_args()
    if args.after_target < 0 or args.hold <= 0 or args.wall_budget <= 0:
        parser.error('invalid time budget')
    trial = Path(args.trial)
    rclpy.init()
    node = Node('dynamic_fault_driver', parameter_overrides=[Parameter('use_sim_time', value=True)])
    report = dict(node=args.node, events=[], completion='wall_budget')
    stopped = None
    began = None
    deadline = time.monotonic() + args.wall_budget
    try:
        while rclpy.ok() and time.monotonic() < deadline:
            rclpy.spin_once(node, timeout_sec=.05)
            now = node.get_clock().now().nanoseconds * 1e-9
            if began is None:
                log = trial/'driver.log'
                if not log.exists():
                    continue
                events = [json.loads(line) for line in log.read_text().splitlines() if line.startswith('{')]
                started = next((e['ros_time'] for e in events if e['kind'] == 'target_started'), None)
                if started is None or now < started + args.after_target:
                    continue
                stopped = find_owned_node(args.owner_pid, args.node)
                if not signal_if_same(*stopped, signal.SIGSTOP):
                    raise RuntimeError('owned node exited before fault injection')
                began = now
                report['events'].append(dict(kind='suspended', ros_time=now, pid=stopped[0]))
                print(json.dumps(report['events'][-1]), flush=True)
            elif now >= began + args.hold:
                if not signal_if_same(*stopped, signal.SIGCONT):
                    raise RuntimeError('owned node exited during suspension')
                stopped = None
                report['events'].append(dict(kind='resumed', ros_time=now))
                report['completion'] = 'resumed'
                break
    finally:
        if stopped is not None:
            signal_if_same(*stopped, signal.SIGCONT)
        (trial/'fault.json').write_text(json.dumps(report, indent=2))
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
