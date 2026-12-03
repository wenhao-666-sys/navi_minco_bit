#!/usr/bin/env python3
"""Sequential isolated Gazebo trials, with evidence and owned-process cleanup.

Run after sourcing ROS and this workspace. This tool never builds code, changes
Git, opens a serial device, or sends a navigation goal outside its trial domain.
"""
import argparse
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import time


def process_table():
    rows = {}
    for path in Path('/proc').glob('[0-9]*/stat'):
        try:
            fields = path.read_text().rpartition(')')[2].split()
            rows[int(path.parent.name)] = (int(fields[1]), fields[19])
        except (OSError, ValueError, IndexError):
            pass
    return rows


def stop_owned(process):
    if process is None:
        return
    table = process_table()
    owned = {process.pid}
    while True:
        children = {pid for pid, (parent, _) in table.items() if parent in owned}
        if children <= owned:
            break
        owned |= children
    if process.poll() is None:
        process.send_signal(signal.SIGINT)
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            pass
    # Some Gazebo children survive launch shutdown. Verify the saved start tick
    # so a recycled PID or another user's simulation can never be signalled.
    for sig in (signal.SIGTERM, signal.SIGKILL):
        current = process_table()
        for pid in owned:
            if pid in current and pid in table and current[pid][1] == table[pid][1]:
                try:
                    os.kill(pid, sig)
                except ProcessLookupError:
                    pass
        if sig == signal.SIGTERM:
            time.sleep(.5)
    process.wait(timeout=3)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    parser.add_argument('--variants', nargs='+', choices=('original', 'current', 'prediction'),
                        default=['original', 'current', 'prediction'])
    parser.add_argument('--seeds', nargs='+', type=int, default=[0, 1, 2])
    parser.add_argument('--domain-base', type=int, default=100)
    parser.add_argument('--scenario', choices=('static', 'single', 'crossing', 'head_on', 'stop_go', 'blocked'), default='single')
    parser.add_argument('--speed', type=float, default=1.2)
    parser.add_argument('--distance', type=float, default=4.0)
    parser.add_argument('--target-x', type=float, default=6.0)
    parser.add_argument('--target-y', type=float, default=5.3)
    parser.add_argument('--duration', type=float, default=28)
    parser.add_argument('--warmup', type=float, default=10)
    parser.add_argument('--wall-budget', type=float, default=240)
    parser.add_argument('--real-time-factor', type=float, default=.25)
    parser.add_argument('--drive-profile', choices=('baseline', 'responsive'), default='baseline')
    parser.add_argument('--self-filter-timeout', type=float, default=1.0)
    parser.add_argument('--cloud-reliable', action='store_true', help='Opt-in paired filtered-cloud transport trial')
    parser.add_argument('--prediction-horizon', type=float, default=.5, help='Dedicated swept prediction horizon, seconds [0,1]')
    parser.add_argument('--prediction-soft-only', action='store_true', help='Use current geometry for hard checks; swept field for optimization')
    parser.add_argument('--no-navigate', action='store_true')
    parser.add_argument('--rviz', action='store_true')
    parser.add_argument('--bag', action='store_true', help='Record trial inputs, fields, control and truth')
    parser.add_argument('--fault', choices=('cloud', 'tracker'), help='Suspend one owned node after target start')
    parser.add_argument('--fault-after', type=float, default=1.)
    parser.add_argument('--fault-hold', type=float, default=2.)
    args = parser.parse_args()
    if not math.isfinite(args.prediction_horizon) or not 0. <= args.prediction_horizon <= 1.:
        parser.error('prediction-horizon must be in [0,1] seconds')
    if args.domain_base < 1 or args.domain_base + len(args.seeds)*len(args.variants) > 232:
        parser.error('choose isolated ROS domains in [1,231]')
    output = Path(args.output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    reports = []
    try:
        for seed in args.seeds:
            for variant in args.variants:
                run = output / f'{args.scenario}_{variant}_seed{seed}'
                if run.exists():
                    raise FileExistsError(f'refusing to overwrite evidence: {run}')
                run.mkdir()
                env = os.environ.copy()
                domain = args.domain_base + len(reports)
                env.update(ROS_DOMAIN_ID=str(domain), ROS_LOCALHOST_ONLY='1',
                           IGN_PARTITION=f'sentry_dynamic_suite_{domain}')
                launch = ['ros2', 'launch', 'sentry_simulation', 'dynamic_obstacles.launch.py',
                    'environment:=flat_arena', f'scenario:={args.scenario}', f'variant:={variant}',
                    f'seed:={seed}', f'target_speed:={args.speed}', f'target_distance:={args.distance}',
                    f'target_x:={args.target_x}', f'target_y:={args.target_y}',
                    f'real_time_factor:={args.real_time_factor}', 'headless:=true',
                    f'drive_profile:={args.drive_profile}',
                    f'rviz:={str(args.rviz).lower()}', f'self_filter_tf_timeout:={args.self_filter_timeout}',
                    f'cloud_reliable:={str(args.cloud_reliable).lower()}',
                    f'prediction_horizon:={args.prediction_horizon}',
                    f'prediction_soft_only:={str(args.prediction_soft_only).lower()}',
                    f'output_dir:={run}']
                evaluate = [sys.executable, '-m', 'sentry_simulation.dynamic_evaluation',
                            '--output', str(run), '--wall-duration', str(args.wall_budget+10)]
                drive = [sys.executable, '-m', 'sentry_simulation.dynamic_test_run', '--output', str(run),
                         '--warmup', str(args.warmup), '--duration', str(args.duration),
                         '--wall-budget', str(args.wall_budget)]
                if not args.no_navigate:
                    drive.append('--navigate')
                (run/'commands.json').write_text(json.dumps(dict(domain=domain,
                    partition=env['IGN_PARTITION'], launch=launch, evaluate=evaluate, drive=drive), indent=2))
                processes = []
                streams = []
                try:
                    if args.bag:
                        stream = (run/'bag.log').open('w')
                        streams.append(stream)
                        topics = ['/clock', '/tf', '/tf_static', '/cloud_registered_full', '/cloud_registered_filtered',
                            '/perception/dynamic_points', '/perception/dynamic_obstacles', '/perception/dynamic_obstacles_vis',
                            '/perception/dynamic_current_mask', '/perception/dynamic_prediction_mask',
                            '/perception/current_field', '/rog_map/field', '/rog_map/map_bound', '/opt_path',
                            '/mpc_predict_path', '/cmd_vel_mpc', '/sim/cmd_vel', '/sim/ground_truth/odom',
                            '/sim/dynamic_truth/target0', '/sim/dynamic_truth/target1']
                        command = ['ros2', 'bag', 'record', '-o', str(run/'bag'), *topics]
                        (run/'bag_command.json').write_text(json.dumps(command, indent=2))
                        processes.append(subprocess.Popen(command, env=env, stdout=stream,
                                                          stderr=subprocess.STDOUT, start_new_session=True))
                    for command, name in ((launch, 'launch'), (evaluate, 'evaluate'), (drive, 'driver')):
                        stream = (run/f'{name}.log').open('w')
                        streams.append(stream)
                        processes.append(subprocess.Popen(command, env=env, stdout=stream,
                                                          stderr=subprocess.STDOUT, start_new_session=True))
                        if name == 'launch':
                            launch_pid = processes[-1].pid
                    driver_process = processes[-1]
                    if args.fault:
                        fault = [sys.executable, '-m', 'sentry_simulation.dynamic_test_fault',
                            '--owner-pid', str(launch_pid), '--trial', str(run),
                            '--node', 'pointcloud_self_filter' if args.fault == 'cloud' else 'dbscan_cluster_node',
                            '--after-target', str(args.fault_after), '--hold', str(args.fault_hold),
                            '--wall-budget', str(args.wall_budget)]
                        (run/'fault_command.json').write_text(json.dumps(fault, indent=2))
                        stream = (run/'fault.log').open('w')
                        streams.append(stream)
                        processes.append(subprocess.Popen(fault, env=env, stdout=stream,
                            stderr=subprocess.STDOUT, start_new_session=True))
                    print(f'RUN {run.name} domain={domain}', flush=True)
                    driver_process.wait(timeout=args.wall_budget+15)
                    time.sleep(2)
                finally:
                    for process in reversed(processes):
                        stop_owned(process)
                    for stream in streams:
                        stream.close()
                row = dict(run=run.name, domain=domain)
                for name in ('driver', 'evaluation'):
                    path = run/f'{name}.json'
                    row[name] = json.loads(path.read_text()) if path.exists() else None
                reports.append(row)
                (output/'suite.json').write_text(json.dumps(reports, indent=2))
                print(f'DONE {run.name}: status={row["driver"] and row["driver"].get("navigation_status")}, '
                      f'contacts={row["evaluation"] and row["evaluation"].get("geometric_contact_episodes")}', flush=True)
    except KeyboardInterrupt:
        print('Interrupted; owned trial processes stopped.', flush=True)
    finally:
        (output/'suite.json').write_text(json.dumps(reports, indent=2))


if __name__ == '__main__':
    main()
