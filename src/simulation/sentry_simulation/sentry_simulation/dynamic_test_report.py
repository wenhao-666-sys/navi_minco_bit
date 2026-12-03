"""Read saved trial evidence without joining a ROS graph or changing bags."""
import argparse
from collections import Counter
import csv
import json
import math
from pathlib import Path

import yaml


def percentile(values, fraction):
    values = sorted(v for v in values if math.isfinite(v))
    return values[max(0, math.ceil(fraction * len(values)) - 1)] if values else None


def analyze_fault(path):
    fault_path = path/'fault.json'
    if not fault_path.exists():
        return None
    fault = json.loads(fault_path.read_text())
    events = fault['events']
    start = next((e['ros_time'] for e in events if e['kind'] == 'suspended'), None)
    end = next((e['ros_time'] for e in events if e['kind'] == 'resumed'), None)
    if start is None or end is None:
        return dict(completion=fault['completion'], measured=False)
    robot, commands = [], []
    with (path/'events.jsonl').open() as stream:
        for line in stream:
            row = json.loads(line)
            if row['kind'] == 'robot' and start-.1 <= row['sensor_time'] < end:
                robot.append(row)
            elif row['kind'] == 'cmd_vel_mpc' and start <= row['receipt_ros'] < end:
                commands.append(row)
    robot.sort(key=lambda r: r['sensor_time'])
    before = [r for r in robot if r['sensor_time'] <= start]
    origin = before[-1] if before else None
    after = [r for r in robot if r['sensor_time'] >= start]
    stop = next((r for i, r in enumerate(after) if r['sensor_time'] <= end-.3 and
                 all(math.hypot(*v['velocity'][:2]) < .05 for v in after[i:])), None)
    zeros = [r['receipt_ros'] for r in commands if math.hypot(*r['velocity'][:2]) < .01]
    return dict(completion=fault['completion'], measured=bool(origin and after),
                node=fault['node'], suspended_ros=start, resumed_ros=end,
                initial_speed_mps=math.hypot(*origin['velocity'][:2]) if origin else None,
                first_zero_delay_sec=min(zeros)-start if zeros else None,
                settled_stop_delay_sec=stop['sensor_time']-start if stop else None,
                max_displacement_during_hold_m=max(math.dist(origin['position'], r['position'])
                    for r in after) if origin and after else None,
                nonzero_commands_after_point6_sec=sum(math.hypot(*r['velocity'][:2]) >= .01
                    for r in commands if r['receipt_ros'] >= start+.6))


def analyze_filter(path, evaluation):
    csv_path = path/'filter.csv'
    if not csv_path.exists():
        return None
    with csv_path.open() as stream:
        rows = list(csv.DictReader(stream))
    events = Counter(row['event'] for row in rows)
    published = [r for r in rows if r['event'] == 'published']
    waits = [float(r['queue_wait_wall_ms']) for r in published]
    compute = [float(r['filter_ms']) for r in published]
    with (path/'map.csv').open() as stream:
        map_rows = list(csv.DictReader(stream))
    counts = {key: float(map_rows[-1][key]) for key in ('cloud_callback_count', 'valid_cloud_count',
        'dropped_cloud_empty_count', 'dropped_cloud_no_odom_count', 'dropped_cloud_odom_timeout_count')
        if map_rows and key in map_rows[-1]}
    return dict(events=dict(events), received_terminal_balance=events['received'] - sum(
        events[k] for k in ('published', 'overwritten', 'expired', 'invalid')),
        queue_wait_wall_ms={str(q): percentile(waits, q) for q in (.5, .95, .99)},
        filter_compute_ms={str(q): percentile(compute, q) for q in (.5, .95, .99)},
        evaluation_topic_counts=evaluation['counts'],
        mapper_final_counts=counts,
        caveat='Publisher return, evaluator receipt and mapper receipt are distinct events; '
               'Transport and callback scheduling may lose different messages; endpoint stop times differ slightly.')


def load_trial(path):
    path = Path(path).resolve()
    config = yaml.safe_load((path / 'run.yaml').read_text())
    driver = json.loads((path / 'driver.json').read_text())
    evaluation = json.loads((path / 'evaluation.json').read_text())
    started = next((e['ros_time'] for e in driver['events'] if e['kind'] == 'target_started'), None)
    result = next((e for e in driver['events'] if e['kind'] == 'navigation_result'), None)
    times = {k: t - started for k, t in evaluation['first_event_times'].items()
             if started is not None and t is not None}
    # t_track is receipt of the first measured track, not a timer prediction.
    if started is not None:
        with (path / 'events.jsonl').open() as stream:
            for line in stream:
                row = json.loads(line)
                if row['kind'] == 'track' and row['receipt_ros'] >= started and 'track' not in times:
                    times['track'] = row['receipt_ros'] - started
                if row['kind'] == 'opt_path' and row.get('route'):
                    for trigger in ('current_mask', 'prediction_field'):
                        key = 'replan_after_' + trigger
                        trigger_time = evaluation['first_event_times'].get(trigger)
                        if trigger_time is not None and row['sensor_time'] >= trigger_time and key not in times:
                            times[key] = row['sensor_time'] - started
    speed = config['speed']
    limit = max(.15, .2 * speed)
    measured = evaluation.get('qualified_constant_speed_mae')
    gap = evaluation.get('min_planar_shape_clearance_m')
    contacts = evaluation.get('geometric_contact_episodes')
    arrived = driver.get('navigation_status') == 4
    safe_arrival = arrived and contacts == 0 and gap is not None and gap >= 0
    return dict(path=str(path), scenario=config['scenario'], variant=config['variant'],
                seed=config['seed'], target_speed=speed, arrived=arrived,
                navigation_requested=driver['navigation_requested'],
                conditions={key: config[key] for key in ('environment', 'real_time_factor',
                    'target_distance', 'target_x', 'target_y')} |
                    dict(cloud_reliable=config.get('cloud_reliable', False),
                         prediction_horizon=config.get('prediction_horizon', .5),
                         prediction_soft_only=config.get('prediction_soft_only', False),
                         drive_profile=config.get('drive_profile', 'baseline')),
                safe_arrival=safe_arrival, geometric_contact_episodes=contacts,
                fault=analyze_fault(path),
                filter=analyze_filter(path, evaluation),
                min_shape_clearance_m=gap, path_length_m=evaluation.get('robot_path_length_m'),
                arrival_sec_after_target=(result['ros_time'] - started
                    if result and started is not None else None), event_sec_after_target=times,
                confirmation_delay=evaluation.get('confirmation_delay'),
                id_switches=evaluation.get('id_switches'),
                qualified_speed_mae=measured, speed_mae_limit=limit,
                speed_window_result=('UNMEASURED' if measured is None else
                                     'PASS' if measured <= limit else 'FAIL'))


def compare(trials, replan_period=.05):
    groups = {}
    for row in trials:
        key = (row['scenario'], row['seed'], row['target_speed'],
               json.dumps(row.get('conditions', {}), sort_keys=True))
        group = groups.setdefault(key, {})
        if row['variant'] in group:
            raise ValueError(f'duplicate trial for {key}, {row["variant"]}')
        group[row['variant']] = row
    pairs = []
    for (scenario, seed, speed, conditions), group in sorted(groups.items()):
        current, predicted = group.get('current'), group.get('prediction')
        delta = motion_delta = lead = None
        attributable = False
        if current and predicted:
            ct, pt = current['event_sec_after_target'], predicted['event_sec_after_target']
            if 'curve' in ct and 'curve' in pt:
                delta = ct['curve'] - pt['curve']
                attributable = ('prediction_field' in pt and pt['prediction_field'] <= pt['curve'])
                if 'reference_conflict' in pt:
                    lead = pt['reference_conflict'] - pt['curve']
            if 'motion' in ct and 'motion' in pt:
                motion_delta = ct['motion'] - pt['motion']
        qualified = bool(current and predicted and current['safe_arrival'] and
                         predicted['safe_arrival'] and attributable and
                         delta is not None and delta >= replan_period)
        pairs.append(dict(scenario=scenario, seed=seed, target_speed=speed,
                          conditions=json.loads(conditions),
                          variants_present=sorted(group), curve_advance_sec=delta,
                          motion_advance_sec=motion_delta, conflict_lead_sec=lead,
                          prediction_present_before_curve=attributable,
                          early_benefit_qualified=qualified))
    return pairs


def summarize_csv(path, time_column, start, end, columns):
    if not path.exists():
        return None
    values = {name: [] for name in columns}
    count = 0
    with path.open() as stream:
        for row in csv.DictReader(stream):
            stamp = float(row[time_column])
            if stamp < start or stamp > end:
                continue
            count += 1
            for name in columns:
                value = row.get(name)
                if value is not None and math.isfinite(float(value)):
                    values[name].append(float(value))
    return dict(rows=count, sufficient_200_frames=count >= 200,
                metrics={name: dict(samples=len(items), p50=percentile(items, .50),
                    p95=percentile(items, .95), p99=percentile(items, .99))
                         for name, items in values.items()})


def markdown(report):
    def f(value):
        return '—' if value is None else f'{value:.3f}'
    def label(row):
        qos = 'R' if row.get('conditions', {}).get('cloud_reliable', False) else 'BE'
        return f'{row["scenario"]}/{row["seed"]}/{row["target_speed"]}/{qos}'
    lines = ['# 冻结版本动态障碍对照结果', '',
             '时间为相对目标启动的 ROS 秒；净空使用物理底盘及四轮与目标的平面外形。',
             '三版本共用实验校准，original 表示关闭新动态层，并非恢复原仓库全部默认参数。', '',
             '用例列为场景/seed/目标速度(m/s)/QoS，BE=best-effort，R=reliable。', '',
             '| 用例 | 版本 | 到达 | 几何接触 | 最小净空 m | 路长 m | 到达 s | 首次曲线 s | 首次运动 s |',
             '|---|---|---|---|---|---|---|---|---|']
    for row in report['trials']:
        t = row['event_sec_after_target']
        arrival = str(row['arrived']) if row['navigation_requested'] else '未请求导航'
        lines.append(f'| {label(row)} | {row["variant"]} | '
                     f'{arrival} | {row["geometric_contact_episodes"]} | '
                     f'{f(row["min_shape_clearance_m"])} | {f(row["path_length_m"])} | '
                     f'{f(row["arrival_sec_after_target"])} | {f(t.get("curve"))} | {f(t.get("motion"))} |')
    lines += ['', '正提前量表示预测版更早；首次曲线若早于预测入场，不能归因为速度预测。', '',
              '| 场景/seed | 曲线提前 s | 物理运动提前 s | 冲突前曲线提前 s | 预测先于曲线 | 有效收益 ≥.05s |',
              '|---|---|---|---|---|---|']
    for row in report['pairs']:
        lines.append(f'| {label(row)} | {f(row["curve_advance_sec"])} | '
                     f'{f(row["motion_advance_sec"])} | {f(row["conflict_lead_sec"])} | '
                     f'{row["prediction_present_before_curve"]} | {row["early_benefit_qualified"]} |')
    if any(row.get('filter') for row in report['trials']):
        lines += ['', '过滤器自身与 mapper 接收计数分开；各端关闭时刻略有差异，不能将比值视为逐包严格丢失率。', '',
                  '| 用例/版本 | 过滤器收到/发布/超时 | Mapper回调/有效 | Mapper消息年龄p95(ms ROS) | 整段ID切换 | 合格窗口速度MAE |',
                  '|---|---|---|---|---|---|']
        for row in report['trials']:
            filtering = row.get('filter')
            if not filtering:
                continue
            events, counts = filtering['events'], filtering['mapper_final_counts']
            age = row['map_performance']['metrics']['cloud_queue_delay_ms']['p95']
            lines.append(f'| {label(row)}/{row["variant"]} | '
                f'{events.get("received",0)}/{events.get("published",0)}/{events.get("expired",0)} | '
                f'{f(counts.get("cloud_callback_count"))}/{f(counts.get("valid_cloud_count"))} | '
                f'{f(age)} | {sum(row["id_switches"].values())} | {f(row["qualified_speed_mae"])} |')
    lines += ['', '有效速度窗口阈值依任务要求为 max(.15 m/s, 真值速度×20%)；缺失窗口不记作通过。',
              '本报告只汇总已保存证据，不代替遮挡、ID 连续性、停车包络或完整场景验收。', '',
              '证据目录：', '']
    lines += [f'- `{row["path"]}`' for row in report['trials']]
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--roots', nargs='+', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--window-start', type=float, default=12.)
    parser.add_argument('--window-end', type=float, default=16.)
    args = parser.parse_args()
    if args.window_end <= args.window_start:
        parser.error('window-end must exceed window-start')
    trials = []
    for root in args.roots:
        for path in sorted(Path(root).glob('*_seed*')):
            if not path.is_dir():
                continue
            row = load_trial(path)  # Missing evidence is an error, not a success.
            row['performance_window_ros'] = [args.window_start, args.window_end]
            row['map_performance'] = summarize_csv(path/'map.csv', 'stamp_ros', args.window_start,
                args.window_end, ['dynamic_extract_time_ms', 'dynamic_fusion_time_ms',
                    'geometry_field_time_ms', 'total_update_time_ms', 'field_time_ms',
                    'cloud_queue_delay_ms', 'odom_age_ms'])
            row['tracker_performance'] = summarize_csv(path/'tracker.csv', 'observation_ros',
                args.window_start, args.window_end, ['cluster_ms', 'tracking_ms', 'publish_age_ms'])
            trials.append(row)
    trials.sort(key=lambda r: (r['scenario'], r['seed'], r['variant']))
    report = dict(trials=trials, pairs=compare(trials), caveats=[
        'Curve attribution is necessary, not causal proof: scheduling and partial visibility also differ.',
        'No claim of 200-frame performance acceptance for windows containing fewer than 200 updates.',
        'Geometric contacts are measured shape overlaps, not Gazebo contact-sensor messages.'])
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.with_suffix('.json').write_text(json.dumps(report, indent=2))
    output.with_suffix('.md').write_text(markdown(report))
    print(f'{len(trials)} trials, {sum(p["early_benefit_qualified"] for p in report["pairs"])} '
          f'qualified early-benefit pairs; report: {output.with_suffix(".md")}')


if __name__ == '__main__':
    main()
