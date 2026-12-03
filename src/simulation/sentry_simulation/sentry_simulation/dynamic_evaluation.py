#!/usr/bin/env python3
"""Read-only experiment recorder. Ground truth is consumed exclusively here.

All event times use ROS time; compute costs belong to the per-module steady
clock CSVs. Reference-route and deviation criteria are frozen before target
start. Missing evidence is emitted as null, never reported as a zero error.
"""
import argparse
from bisect import bisect_left
from collections import Counter, defaultdict, deque
import json
import math
from pathlib import Path
import statistics
import time

import numpy as np

import rclpy
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from rclpy.time import Time
from geometry_msgs.msg import Twist
from nav_msgs.msg import Odometry, OccupancyGrid, Path as RosPath
from sensor_msgs.msg import PointCloud2
from std_srvs.srv import Trigger
from ros_interfaces.msg import DynamicObstacleArray, MpcPositionCommand
from tf2_ros import Buffer, TransformListener, TransformException


def stamp(message):
    return message.header.stamp.sec + message.header.stamp.nanosec * 1e-9


def percentile(values, fraction):
    values = sorted(values)
    return values[min(len(values) - 1, math.ceil(fraction * len(values)) - 1)] if values else None


def point_route_distance(point, route, clip_end=False):
    if len(route) < 2:
        return None
    best = float('inf')
    beyond_end = False
    for index, (a, b) in enumerate(zip(route, route[1:])):
        dx, dy = b[0] - a[0], b[1] - a[1]
        d2 = dx * dx + dy * dy
        projection = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / d2 if d2 else 0.0
        u = max(0.0, min(1.0, projection))
        distance = math.hypot(point[0] - a[0] - u * dx, point[1] - a[1] - u * dy)
        if distance < best:
            best = distance
            beyond_end = index == len(route)-2 and projection > 1.0
    # MINCO freezes a local horizon, not necessarily the complete global route.
    # Travelling beyond its endpoint is no evidence of lateral avoidance.
    return None if clip_end and beyond_end else best


def rotate(q, vector):
    # Unit-quaternion vector rotation; velocity receives no translation.
    x, y, z = vector
    tx, ty, tz = 2 * (q.y * z - q.z * y), 2 * (q.z * x - q.x * z), 2 * (q.x * y - q.y * x)
    return (x + q.w * tx + q.y * tz - q.z * ty,
            y + q.w * ty + q.z * tx - q.x * tz,
            z + q.w * tz + q.x * ty - q.y * tx)


def match_observations(observations, truth):
    """Offline one-to-one matching per sensor stamp, never fed to perception.

    Multiple visible fragments of one object must not inflate ID-switch counts
    by each being independently assigned to the same truth object in one frame.
    """
    histories = {}
    for target, history in truth.items():
        rows, segment, previous = [], None, None
        for t, x, y, vx, vy in history:
            if previous is None or math.hypot(vx-previous[0], vy-previous[1]) > .05:
                segment = t
            rows.append((t, x, y, vx, vy, segment))
            previous = (vx, vy)
        histories[target] = ([r[0] for r in rows], rows)
    groups = defaultdict(list)
    for row in observations:
        groups[round(row['time']*1e9)].append(row)
    matched = []
    for _, rows in sorted(groups.items()):
        pairs = []
        t = rows[0]['time']
        for target, (times, history) in histories.items():
            k = bisect_left(times, t)
            indices = [i for i in (k-1, k) if 0 <= i < len(history)]
            if not indices:
                continue
            actual = min((history[i] for i in indices), key=lambda r: abs(r[0]-t))
            if abs(actual[0]-t) > .12:
                continue
            x, y = actual[1]+actual[3]*(t-actual[0]), actual[2]+actual[4]*(t-actual[0])
            for i, row in enumerate(rows):
                distance = math.hypot(row['position'][0]-x, row['position'][1]-y)
                if distance <= .8:
                    pairs.append((distance, i, target, actual))
        used_rows, used_targets = set(), set()
        for _, i, target, actual in sorted(pairs):
            if i in used_rows or target in used_targets:
                continue
            used_rows.add(i)
            used_targets.add(target)
            row = rows[i]
            vx, vy = row['velocity']
            error = [vx-actual[3], vy-actual[4], math.hypot(vx,vy)-math.hypot(actual[3],actual[4])]
            matched.append(dict(row, target=target, error=error, segment=actual[5]))
    return matched


def planar_clearance(robot, yaw, target):
    """Signed XY clearance of SDF .4m chassis + four .076m wheel spheres.

    Target is the axis-aligned .6m test box. All shapes overlap in height in
    this flat arena. Rectangle overlap uses SAT; positive distance is exact.
    """
    c, s = math.cos(yaw), math.sin(yaw)
    def point(x, y):
        return [robot[0] + c*x - s*y, robot[1] + s*x + c*y]
    a = [point(x, y) for x, y in ((-.2, -.2), (.2, -.2), (.2, .2), (-.2, .2))]
    b = [[target[0]+x, target[1]+y] for x, y in ((-.3, -.3), (.3, -.3), (.3, .3), (-.3, .3))]
    overlaps = []
    for axis in ((1, 0), (0, 1), (c, s), (-s, c)):
        pa = [p[0]*axis[0]+p[1]*axis[1] for p in a]
        pb = [p[0]*axis[0]+p[1]*axis[1] for p in b]
        overlaps.append(min(max(pa)-min(pb), max(pb)-min(pa)))
    if min(overlaps) >= 0:
        distance = -min(overlaps)
    else:
        distance = min([point_route_distance(p, b+[b[0]]) for p in a] +
                       [point_route_distance(p, a+[a[0]]) for p in b])
    for x in (-.22, .22):
        for y in (-.22, .22):
            p = point(x, y)
            dx, dy = abs(p[0]-target[0])-.3, abs(p[1]-target[1])-.3
            signed = math.hypot(max(dx, 0), max(dy, 0)) + min(max(dx, dy), 0) - .076
            distance = min(distance, signed)
    return distance


class Evaluation(Node):
    def __init__(self, output):
        super().__init__('dynamic_evaluation', parameter_overrides=[rclpy.parameter.Parameter('use_sim_time', value=True)])
        self.output = Path(output).expanduser().resolve()
        self.output.mkdir(parents=True, exist_ok=True)
        self.events = (self.output / 'events.jsonl').open('w', buffering=1)
        self.counts = Counter()
        self.truth = defaultdict(lambda: deque(maxlen=2000))
        self.track_seen = set()
        self.association = {}
        self.switches = Counter()
        self.errors = []
        self.observations = []
        self.started = {}
        self.first_dynamic = {}
        self.reference = None
        self.reference_time = None
        self.latest_opt = None
        self.reference_offset = [0., 0.]
        self.reference_yaw = 0.
        self.last_robot_yaw = 0.
        self.first = {}
        self.latest_confirmed = None
        self.field_samples = {}
        self.last_mask_record = {}
        self.buffer = Buffer()
        self.listener = TransformListener(self.buffer, self)
        self.create_service(Trigger, '/dynamic_test/freeze_reference', self.freeze)
        for topic in ('/cloud_registered_full', '/cloud_registered_filtered', '/perception/dynamic_points'):
            self.create_subscription(PointCloud2, topic, lambda m, t=topic: self.cloud(t, m), qos_profile_sensor_data)
        for topic in ('/rog_map/field', '/perception/current_field'):
            self.create_subscription(PointCloud2, topic, lambda m, t=topic: self.field(t, m), qos_profile_sensor_data)
        for i in range(2):
            self.create_subscription(Odometry, f'/sim/dynamic_truth/target{i}', lambda m, i=i: self.target(i, m), qos_profile_sensor_data)
        self.create_subscription(Odometry, '/sim/ground_truth/odom', self.robot, qos_profile_sensor_data)
        self.create_subscription(DynamicObstacleArray, '/perception/dynamic_obstacles', self.tracks, 1)
        self.create_subscription(MpcPositionCommand, '/opt_path', self.opt, 1)
        self.create_subscription(RosPath, '/mpc_predict_path', self.accepted, 1)
        self.create_subscription(Twist, '/cmd_vel_mpc', self.command, 1)
        for topic in ('/perception/dynamic_current_mask', '/perception/dynamic_prediction_mask'):
            self.create_subscription(OccupancyGrid, topic, lambda m, t=topic: self.mask(t, m), qos_profile_sensor_data)
        self.pending = deque(maxlen=100)
        self.last_robot = None
        self.travel = 0.0
        self.min_circle_clearance = None
        self.min_shape_clearance = None
        self.in_contact = False
        self.contact_episodes = 0
        self.constant_errors = []
        self.segment_start = {}
        self.segment_velocity = {}
        self.create_timer(.1, self.retry)

    def record(self, kind, sensor_time=None, **values):
        self.counts[kind] += 1
        self.events.write(json.dumps(dict(kind=kind, receipt_ros=self.get_clock().now().nanoseconds * 1e-9,
                                          sensor_time=sensor_time, **values), allow_nan=False) + '\n')

    def cloud(self, topic, message):
        size = message.width * message.height
        self.record(topic, stamp(message), points=size, frame=message.header.frame_id)
        if topic == '/perception/dynamic_points' and size and 'candidate' not in self.first:
            self.first['candidate'] = stamp(message)

    def target(self, target_id, message):
        p, v = message.pose.pose.position, message.twist.twist.linear
        t = stamp(message)
        self.started.setdefault(target_id, t)
        self.truth[target_id].append((t, p.x, p.y, v.x, v.y))
        old = self.segment_velocity.get(target_id)
        if old is None or math.hypot(v.x-old[0], v.y-old[1]) > .05:
            self.segment_start[target_id] = t
        self.segment_velocity[target_id] = (v.x, v.y)
        self.record('truth', t, target=target_id, position=[p.x, p.y, p.z], velocity=[v.x, v.y])

    def robot(self, message):
        p = message.pose.pose.position
        t = stamp(message)
        if self.last_robot:
            self.travel += math.hypot(p.x - self.last_robot[0], p.y - self.last_robot[1])
        self.last_robot = [p.x, p.y]
        # Enclosing circle for chassis AND four wheels: sqrt(.22²+.22²)+.076.
        # Conservative clearance lower bound, not an exact collision counter.
        radius = math.hypot(.22, .22) + .076
        clearance = None
        shape_clearance = None
        q = message.pose.pose.orientation
        yaw = math.atan2(2*(q.w*q.z+q.x*q.y), 1-2*(q.y*q.y+q.z*q.z))
        self.last_robot_yaw = yaw
        for history in self.truth.values():
            if not history or abs(t - history[-1][0]) > .12:
                continue
            tt, x, y, vx, vy = history[-1]
            x, y = x + vx*(t-tt), y + vy*(t-tt)
            distance = math.hypot(max(abs(p.x - x) - .3, 0), max(abs(p.y - y) - .3, 0)) - radius
            clearance = min(clearance, distance) if clearance is not None else distance
            exact = planar_clearance([p.x, p.y], yaw, [x, y])
            shape_clearance = min(shape_clearance, exact) if shape_clearance is not None else exact
        if clearance is not None:
            self.min_circle_clearance = min(self.min_circle_clearance, clearance) if self.min_circle_clearance is not None else clearance
        if shape_clearance is not None:
            self.min_shape_clearance = min(self.min_shape_clearance, shape_clearance) if self.min_shape_clearance is not None else shape_clearance
        contact = shape_clearance is not None and shape_clearance <= 0
        self.contact_episodes += int(contact and not self.in_contact)
        self.in_contact = contact
        deviation = point_route_distance([p.x, p.y], self.reference, clip_end=True) if self.reference else None
        if self.reference and self.started and deviation is not None and deviation >= .20:
            self.first.setdefault('motion', t)
        self.record('robot', t, position=[p.x, p.y], velocity=[message.twist.twist.linear.x, message.twist.twist.linear.y],
                    yaw=yaw, reference_deviation=deviation, enclosing_circle_clearance_lower_bound=clearance,
                    planar_shape_clearance=shape_clearance)

    def tracks(self, message):
        for obj in message.obstacles:
            if obj.dynamic_confirmed:
                self.latest_confirmed = (message.header, obj)
            obs = obj.observation_stamp.sec + obj.observation_stamp.nanosec * 1e-9
            if obj.predicted or (obj.id, obs) in self.track_seen:
                continue
            self.track_seen.add((obj.id, obs))
            self.pending.append((message.header, obj, obs))
        self.retry()

    def field(self, topic, message):
        if not self.latest_confirmed or not message.width:
            return
        header, obj = self.latest_confirmed
        obs = obj.observation_stamp.sec + obj.observation_stamp.nanosec * 1e-9
        t = stamp(message)
        state_time = header.stamp.sec + header.stamp.nanosec * 1e-9
        speed = math.hypot(obj.velocity.x, obj.velocity.y)
        if header.frame_id != message.header.frame_id or not 0 <= t - obs < .8 or speed < .25:
            return
        fields = {f.name: f for f in message.fields}
        if not all(k in fields and fields[k].datatype == 7 for k in ('x', 'y', 'intensity')):
            return
        dtype = np.dtype(dict(names=['x', 'y', 'intensity'], formats=['<f4'] * 3,
                              offsets=[fields[k].offset for k in ('x', 'y', 'intensity')], itemsize=message.point_step))
        points = np.ndarray((message.height, message.width), dtype=dtype, buffer=message.data,
                            strides=(message.row_step, message.point_step)).reshape(-1)
        center = [obj.centroid.x + obj.velocity.x * (t - state_time), obj.centroid.y + obj.velocity.y * (t - state_time)]
        offset = .5 * max(obj.size.x, obj.size.y) + .25
        samples = []
        for sign in (1, -1):
            x = center[0] + sign * offset * obj.velocity.x / speed
            y = center[1] + sign * offset * obj.velocity.y / speed
            index = int(np.argmin((points['x'] - x) ** 2 + (points['y'] - y) ** 2))
            samples.append(float(points['intensity'][index]))
        signature = (obs, state_time, offset, *center)
        self.field_samples[topic] = (t, obj.id, samples, signature)
        self.record('field_samples', t, topic=topic, id=obj.id, front=samples[0], back=samples[1], offset=offset)
        a, b = self.field_samples.get('/rog_map/field'), self.field_samples.get('/perception/current_field')
        if (a and b and a[1] == b[1] and abs(a[0] - b[0]) < 1e-6 and
                all(abs(x-y) < 1e-6 for x,y in zip(a[3], b[3])) and
                a[2][0] < 0 and a[2][0] < b[2][0] - .05):
            self.first.setdefault('prediction_field', max(a[0], b[0]))

    def retry(self):
        remaining = deque(maxlen=100)
        now = self.get_clock().now().nanoseconds * 1e-9
        for header, obj, obs in self.pending:
            try:
                tf = self.buffer.lookup_transform('map', header.frame_id, Time.from_msg(header.stamp)).transform
            except TransformException:
                if now - obs < 1.0:
                    remaining.append((header, obj, obs))
                else:
                    self.record('evaluation_tf_missing', obs, id=obj.id)
                continue
            position = rotate(tf.rotation, [obj.centroid.x, obj.centroid.y, obj.centroid.z])
            position = [position[0] + tf.translation.x, position[1] + tf.translation.y]
            velocity = rotate(tf.rotation, [obj.velocity.x, obj.velocity.y, 0])[:2]
            candidates = []
            for target_id, history in self.truth.items():
                if not history:
                    continue
                truth = min(history, key=lambda row: abs(row[0] - obs))
                if abs(truth[0] - obs) <= .12:
                    # Interpolate with local constant velocity across <=120 ms.
                    x, y = truth[1] + truth[3] * (obs - truth[0]), truth[2] + truth[4] * (obs - truth[0])
                    candidates.append((math.hypot(position[0] - x, position[1] - y), target_id, truth))
            match = min(candidates, default=None)
            if match is None and now - obs < .3:
                remaining.append((header, obj, obs))
                continue
            target_id = match[1] if match and match[0] <= .8 else None
            error = None
            if target_id is not None:
                truth = match[2]
                if obs - self.started[target_id] >= 2.0:
                    error = [velocity[0] - truth[3], velocity[1] - truth[4], math.hypot(*velocity) - math.hypot(truth[3], truth[4])]
            self.observations.append(dict(time=obs, id=obj.id, dynamic=obj.dynamic_confirmed,
                                          position=position, velocity=velocity))
            q = obj.orientation
            yaw = math.atan2(2*(q.w*q.z+q.x*q.y), 1-2*(q.y*q.y+q.z*q.z))
            axis = rotate(tf.rotation, [math.cos(yaw), math.sin(yaw), 0])
            self.record('track', obs, id=obj.id, dynamic=obj.dynamic_confirmed, position_map=position,
                        velocity_map=velocity, target=target_id, velocity_error=error,
                        orientation_map_yaw=math.atan2(axis[1], axis[0]),
                        size=[obj.size.x, obj.size.y, obj.size.z])
        self.pending = remaining

    def transform_route(self, header, points):
        try:
            tf = self.buffer.lookup_transform('map', header.frame_id, Time.from_msg(header.stamp)).transform
        except TransformException:
            return None
        route = []
        for p in points:
            v = rotate(tf.rotation, [p.x, p.y, p.z])
            route.append([v[0] + tf.translation.x, v[1] + tf.translation.y])
        return route

    def opt(self, message):
        route = self.transform_route(message.header, [c.position for c in message.cmds]) if message.cmds else []
        if route:
            self.latest_opt = (stamp(message), route)
        self.record('opt_path', stamp(message), route=route)
        if self.started and route:
            self.first.setdefault('replan', stamp(message))

    def freeze(self, _, response):
        if not self.latest_opt or self.started or self.last_robot is None:
            response.success = False
            response.message = 'Need a valid opt_path before targets start'
            return response
        self.reference_time, route = self.latest_opt
        self.reference_yaw = self.last_robot_yaw
        # Existing real-robot base_link calibration differs from the SDF chassis
        # centre. Freeze a single evaluation-only translation BEFORE target start.
        # Apply it to both planned routes; no truth enters planning/control.
        self.reference_offset = [self.last_robot[i] - route[0][i] for i in range(2)]
        self.reference = [[p[i]+self.reference_offset[i] for i in range(2)] for p in route]
        self.record('frozen_reference', self.reference_time, route=self.reference,
                    deviation_threshold_m=.20, accepted_lookahead_m=2.0,
                    navigation_to_chassis_offset=self.reference_offset,
                    sample_period_sec=.05, chassis_yaw=self.reference_yaw)
        response.success = True
        response.message = 'Reference frozen; deviation >=0.20m within 2m of robot; same criteria for all variants'
        return response

    def accepted(self, message):
        route = self.transform_route(message.header, [p.pose.position for p in message.poses])
        if route:
            route = [[p[i]+self.reference_offset[i] for i in range(2)] for p in route]
        deviation = None
        if route and self.reference and self.last_robot:
            distances = [point_route_distance(p, self.reference, clip_end=True) for p in route
                         if math.dist(p, self.last_robot) <= 2.0]
            distances = [d for d in distances if d is not None]
            deviation = max(distances, default=0.0)
            if self.started and deviation >= .20:
                self.first.setdefault('curve', stamp(message))
        self.record('controller_prediction', stamp(message), route=route, deviation=deviation)

    def command(self, message):
        self.record('cmd_vel_mpc', velocity=[message.linear.x, message.linear.y, message.angular.z])

    def mask(self, topic, message):
        blocked = sum(v == 100 for v in message.data)
        if self.started and blocked:
            self.first.setdefault('prediction_mask' if 'prediction' in topic else 'current_mask', stamp(message))
        t = stamp(message)
        if t - self.last_mask_record.get(topic, -1) < .1:
            return
        self.last_mask_record[topic] = t
        # Store actual map cells, not a display-only reconstruction from tracks.
        indices = [i for i,v in enumerate(message.data) if v == 100]
        runs = []
        for i in indices:
            if runs and i == runs[-1][0]+runs[-1][1]:
                runs[-1][1] += 1
            else:
                runs.append([i,1])
        self.record(topic, t, blocked=blocked, origin=[message.info.origin.position.x, message.info.origin.position.y],
                    width=message.info.width, resolution=message.info.resolution,
                    frame=message.header.frame_id, occupied_runs=runs)

    def finish(self):
        matches = match_observations(self.observations, self.truth)
        for row in matches:
            target, t = row['target'], row['time']
            old = self.association.get(target)
            if old is not None and old != row['id']:
                self.switches[target] += 1
            self.association[target] = row['id']
            if row['dynamic']:
                self.first_dynamic.setdefault(target, t)
            if t-self.started[target] >= 2.0:
                self.errors.append(row['error'])
                if t-row['segment'] >= 2.0:
                    self.constant_errors.append((t, target, row['error'], row['segment']))
        windows = []
        for row in sorted(self.constant_errors, key=lambda r: (r[1], r[3], r[0])):
            t, target, error, segment = row
            if not windows or windows[-1]['target'] != target or windows[-1]['segment'] != segment or t-windows[-1]['end'] > .3:
                windows.append(dict(target=target, segment=segment, start=t, end=t, errors=[]))
            window = windows[-1]
            window['end'] = t
            window['errors'].append(error)
        qualified = []
        for window in windows:
            errors = window.pop('errors')
            window['duration_sec'] = window['end']-window['start']
            window['samples'] = len(errors)
            window['qualified'] = window['duration_sec'] >= 2.0
            window['speed_mae'] = statistics.mean(abs(e[2]) for e in errors)
            window['vx_mae'] = statistics.mean(abs(e[0]) for e in errors)
            window['vy_mae'] = statistics.mean(abs(e[1]) for e in errors)
            if window['qualified']:
                qualified.extend(errors)
        conflict = None
        if self.reference:
            for i, position in enumerate(self.reference):
                t = self.reference_time + i*.05  # Existing MINCO publisher uses 50ms samples.
                for history in self.truth.values():
                    if not history:
                        continue
                    row = min(history, key=lambda r: abs(r[0]-t))
                    if abs(row[0]-t) > .06:
                        continue
                    target = [row[1]+row[3]*(t-row[0]), row[2]+row[4]*(t-row[0])]
                    if planar_clearance(position, self.reference_yaw, target) <= 0:
                        conflict = t
                        break
                if conflict is not None:
                    break
        if conflict is not None:
            self.first['reference_conflict'] = conflict
        summary = dict(counts=dict(self.counts), first_event_times=self.first,
            confirmation_delay={str(i): self.first_dynamic[i] - start if i in self.first_dynamic else None for i, start in self.started.items()},
            id_switches=dict(self.switches), matched_speed_samples=len(self.errors),
            speed_mae=statistics.mean(abs(e[2]) for e in self.errors) if self.errors else None,
            speed_abs_error_p95=percentile([abs(e[2]) for e in self.errors], .95),
            vx_mae=statistics.mean(abs(e[0]) for e in self.errors) if self.errors else None,
            vy_mae=statistics.mean(abs(e[1]) for e in self.errors) if self.errors else None,
            robot_path_length_m=self.travel, min_clearance_lower_bound_m=self.min_circle_clearance,
            min_planar_shape_clearance_m=self.min_shape_clearance,
            geometric_contact_episodes=self.contact_episodes,
            constant_speed_samples=len(self.constant_errors),
            constant_speed_mae=statistics.mean(abs(e[2][2]) for e in self.constant_errors) if self.constant_errors else None,
            constant_speed_abs_error_p95=percentile([abs(e[2][2]) for e in self.constant_errors], .95),
            constant_speed_windows=windows,
            qualified_constant_speed_mae=statistics.mean(abs(e[2]) for e in qualified) if qualified else None,
            reference_frozen=self.reference is not None,
            caveats=['ID and speed use offline one-to-one truth association per sensor stamp; event rows contain tentative nearest matches.',
                     'Speed statistics include all matched segments after 2s; filter bounce/occlusion before constant-speed acceptance.',
                     'Enclosing-circle clearance is a conservative lower bound; negative does not prove collision.',
                     'Arrival/action result is recorded separately in driver.json.',
                     'Reference conflict uses frozen 50ms MINCO samples and measured target truth; null means no sampled conflict.'])
        (self.output / 'evaluation.json').write_text(json.dumps(summary, indent=2))
        self.events.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    parser.add_argument('--wall-duration', type=float, default=0,
                        help='Recorder run budget only; never used as sensor age')
    args, ros_args = parser.parse_known_args()
    rclpy.init(args=ros_args)
    node = Evaluation(args.output)
    deadline = time.monotonic() + args.wall_duration if args.wall_duration > 0 else None
    try:
        while rclpy.ok() and (deadline is None or time.monotonic() < deadline):
            rclpy.spin_once(node, timeout_sec=.1)
    except KeyboardInterrupt:
        pass
    finally:
        node.finish()
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
