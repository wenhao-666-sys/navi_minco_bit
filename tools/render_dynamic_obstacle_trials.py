#!/usr/bin/env python3
"""Render recorded trials, including native field samples from rosbag2.

Read-only offline evaluation: no ROS graph connection or navigation commands.
Uses measured map cells/field values, never substitutes a reconstructed EDT.
"""
import argparse
from bisect import bisect_right
from collections import defaultdict
import json
import math
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
from matplotlib import animation, colors, patches, pyplot as plt, transforms
import numpy as np
import yaml


class Recording:
    def __init__(self, path, field_topic):
        self.path = Path(path)
        self.config = yaml.safe_load((self.path/'run.yaml').read_text())
        self.driver = json.loads((self.path/'driver.json').read_text())
        self.summary = json.loads((self.path/'evaluation.json').read_text())
        self.start = next(e['ros_time'] for e in self.driver['events'] if e['kind'] == 'target_started')
        self.data = defaultdict(list)
        self.reference = None
        for line in (self.path/'events.jsonl').open():
            row = json.loads(line)
            kind = row['kind']
            if kind == 'frozen_reference':
                self.reference = row['route']
            if kind in ('robot', 'truth', 'track', 'controller_prediction', 'cmd_vel_mpc') or kind.endswith('_mask'):
                t = row.get('sensor_time')
                row['time'] = t if t is not None else row['receipt_ros']
                self.data[kind].append(row)
        self.fields = []
        self.camera = None
        self.read_fields(field_topic)
        for kind in self.data:
            self.data[kind].sort(key=lambda row: row['time'])
        self.times = {kind:[r['time'] for r in rows] for kind,rows in self.data.items()}
        self.field_times = [r[0] for r in self.fields]

    def read_fields(self, topic):
        bag = self.path/'bag'
        if not (bag/'metadata.yaml').exists():
            return
        import rosbag2_py
        from rclpy.serialization import deserialize_message
        from sensor_msgs.msg import PointCloud2
        from tf2_msgs.msg import TFMessage
        reader = rosbag2_py.SequentialReader()
        reader.open(rosbag2_py.StorageOptions(uri=str(bag), storage_id='sqlite3'),
                    rosbag2_py.ConverterOptions('', ''))
        reader.set_filter(rosbag2_py.StorageFilter(topics=[topic, '/tf_static']))
        last = -float('inf')
        while reader.has_next():
            name, raw, _ = reader.read_next()
            if name == '/tf_static':
                for tf in deserialize_message(raw, TFMessage).transforms:
                    if tf.header.frame_id == 'map' and tf.child_frame_id == 'camera_init':
                        q = tf.transform.rotation
                        yaw = math.atan2(2*(q.w*q.z+q.x*q.y), 1-2*(q.y*q.y+q.z*q.z))
                        self.camera = (yaw, tf.transform.translation.x, tf.transform.translation.y)
                continue
            message = deserialize_message(raw, PointCloud2)
            t = message.header.stamp.sec + message.header.stamp.nanosec*1e-9
            if t < self.start-.2 or t-last < .2 or t > self.start+25:
                continue
            fields = {f.name:f for f in message.fields}
            if not all(k in fields and fields[k].datatype == 7 for k in ('x','y','intensity')):
                continue
            endian = '>' if message.is_bigendian else '<'
            dtype = np.dtype(dict(names=['x','y','d'], formats=[endian+'f4']*3,
                offsets=[fields[k].offset for k in ('x','y','intensity')], itemsize=message.point_step))
            points = np.ndarray((message.height,message.width), dtype=dtype, buffer=message.data,
                strides=(message.row_step,message.point_step)).reshape(-1)
            nx = int(np.count_nonzero(np.abs(points['y']-points['y'][0]) < 1e-6))
            if nx < 2 or len(points)%nx:
                continue
            step = float(points['x'][1]-points['x'][0])
            ny = len(points)//nx
            extent = (float(points['x'][0]-step/2), float(points['x'][nx-1]+step/2),
                      float(points['y'][0]-step/2), float(points['y'][-1]+step/2))
            self.fields.append((t, points['d'].copy().reshape(ny,nx), extent, message.header.frame_id))
            last = t
        self.fields.sort(key=lambda r:r[0])

    def latest(self, kind, t, max_age=None):
        times = self.times.get(kind, [])
        i = bisect_right(times,t)-1
        if i < 0:
            return None
        row = self.data[kind][i]
        return None if max_age is not None and t-row['time'] > max_age else row

    def map_points(self, xy, frame):
        xy = np.asarray(xy)
        if frame == 'map':
            return xy
        if frame != 'camera_init' or self.camera is None:
            return None
        yaw,x,y = self.camera
        c,s = math.cos(yaw),math.sin(yaw)
        return xy @ np.array([[c,s],[-s,c]]) + [x,y]

    def draw(self, axis, elapsed):
        axis.clear()
        t = self.start+elapsed
        axis.set(xlim=(3,11), ylim=(3.5,13), aspect='equal', xlabel='map x [m]', ylabel='map y [m]')
        axis.grid(alpha=.15)
        status = self.driver['navigation_status']
        gap = self.summary['min_planar_shape_clearance_m']
        gap_text = f'{gap:.2f}m' if gap is not None else 'unmeasured'
        axis.set_title(f'{self.config["variant"]}, seed={self.config["seed"]}\n'
            f'arrival={status == 4}, contacts={self.summary["geometric_contact_episodes"]}, min gap={gap_text}', fontsize=10)
        i = bisect_right(self.field_times,t)-1
        if i >= 0:
            _, image, extent, frame = self.fields[i]
            affine = transforms.Affine2D()
            if frame == 'camera_init' and self.camera:
                yaw,x,y = self.camera
                affine.rotate(yaw).translate(x,y)
            if frame == 'map' or frame == 'camera_init' and self.camera:
                axis.imshow(image, extent=extent, origin='lower', vmin=-1, vmax=2,
                    cmap='RdYlBu', alpha=.60, interpolation='nearest',
                    transform=affine+axis.transData, zorder=0)
        else:
            axis.text(.02,.02,'No native field recording at this time',transform=axis.transAxes,fontsize=7)
        for kind,color,label in (('/perception/dynamic_current_mask','#e39116','current hits/boxes'),
                                 ('/perception/dynamic_prediction_mask','#d529c8','admitted prediction')):
            row = self.latest(kind,t,.5)
            if row and row['occupied_runs']:
                indices = np.concatenate([np.arange(start,start+count) for start,count in row['occupied_runs']])
                xy = np.column_stack((indices%row['width']+.5, indices//row['width']+.5))
                xy = xy*row['resolution']+row['origin']
                xy = self.map_points(xy,row['frame'])
                if xy is not None:
                    axis.scatter(xy[:,0],xy[:,1],s=4,c=color,marker='s',alpha=.45,label=label)
        if self.reference:
            xy = np.asarray(self.reference)
            axis.plot(xy[:,0],xy[:,1],'--',c='gray',lw=1,label='frozen reference')
        robot_rows = [r for r in self.data['robot'] if self.start <= r['time'] <= t]
        if robot_rows:
            xy = np.asarray([r['position'] for r in robot_rows])
            axis.plot(xy[:,0],xy[:,1],c='#079f9b',lw=2,label='measured robot path')
        route = self.latest('controller_prediction',t,.3)
        if route and route['route']:
            xy = np.asarray(route['route'])
            axis.plot(xy[:,0],xy[:,1],c='#064fd4',lw=2,label='controller prediction')
        robot = self.latest('robot',t,.2)
        if robot:
            x,y = robot['position']; yaw=robot['yaw']; c,s=math.cos(yaw),math.sin(yaw)
            body = patches.Rectangle((-.2,-.2),.4,.4,fc='black')
            body.set_transform(transforms.Affine2D().rotate(yaw).translate(x,y)+axis.transData)
            axis.add_patch(body)
            for dx in (-.22,.22):
                for dy in (-.22,.22):
                    axis.add_patch(patches.Circle((x+c*dx-s*dy,y+s*dx+c*dy),.076,color='black'))
        for kind, key, age in (('truth','target',.15), ('track','id',.8)):
            alive={}
            for row in self.data[kind]:
                if t-age <= row['time'] <= t:
                    alive[row[key]]=row
            for row in alive.values():
                if kind == 'truth':
                    x,y = row['position'][:2]
                    axis.add_patch(patches.Rectangle((x-.3,y-.3),.6,.6,fill=False,ec='#f45c16',lw=2))
                else:
                    x,y = row['position_map']; vx,vy = row['velocity_map']
                    axis.arrow(x,y,vx,vy,width=.025,color='red',length_includes_head=True)
                    axis.text(x+.12,y+.2,f'ID{row["id"]}: {math.hypot(vx,vy):.2f} m/s',fontsize=7)
                    if 'orientation_map_yaw' in row:
                        sx,sy = row['size'][:2]
                        box = patches.Rectangle((-sx/2,-sy/2),sx,sy,fill=False,ec='red',lw=1)
                        box.set_transform(transforms.Affine2D().rotate(row['orientation_map_yaw']).translate(x,y)+axis.transData)
                        axis.add_patch(box)
        axis.text(.02,.97,f'target elapsed {elapsed:.2f}s',va='top',transform=axis.transAxes,fontsize=9)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runs',nargs='+',required=True)
    parser.add_argument('--output',required=True)
    parser.add_argument('--field',choices=('planning','current'),default='planning')
    parser.add_argument('--duration',type=float,default=12)
    parser.add_argument('--fps',type=int,default=10)
    parser.add_argument('--snapshot',type=float,default=2.0)
    args=parser.parse_args()
    if min(args.duration,args.fps) <= 0:
        parser.error('duration and fps must be positive')
    recordings=[Recording(p,'/rog_map/field' if args.field=='planning' else '/perception/current_field') for p in args.runs]
    fig, axes=plt.subplots(1,len(recordings),figsize=(max(7,5*len(recordings)),6),squeeze=False)
    def draw(t):
        for recording,axis in zip(recordings,axes[0]):
            recording.draw(axis,t)
        fig.suptitle(f'Recorded {args.field} field [m]; magenta = admitted prediction\n'
            'Orange: physical target; red: track velocity x 1s\n'
            'Cyan: measured robot; blue: accepted MPC path; dashed: frozen reference',fontsize=9)
        fig.tight_layout(rect=(0,.04,1,.92))
    output=Path(args.output).expanduser().resolve()
    output.parent.mkdir(parents=True,exist_ok=True)
    draw(args.snapshot)
    fig.savefig(output.with_suffix('.png'),dpi=140)
    movie=animation.FuncAnimation(fig,draw,frames=np.arange(0,args.duration,1/args.fps),interval=1000/args.fps)
    movie.save(str(output),writer=animation.FFMpegWriter(fps=args.fps,codec='libx264',extra_args=['-pix_fmt','yuv420p']),dpi=100)
    print(output)


if __name__ == '__main__':
    main()
