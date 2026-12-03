#!/usr/bin/env python3
"""Actual CV ROS node: delayed exact TF, pause, TTL and clock rollback.

Run after building in an otherwise unused ROS domain. Uses synthetic unit-test
clouds only; this is not Gazebo end-to-end obstacle detection evidence.
"""
from pathlib import Path
import signal
import struct
import subprocess
import time
import unittest

import rclpy
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from ament_index_python.packages import get_package_prefix, get_package_share_directory
from builtin_interfaces.msg import Time
from geometry_msgs.msg import TransformStamped
from rosgraph_msgs.msg import Clock
from sensor_msgs.msg import PointCloud2, PointField
from std_msgs.msg import Header
from tf2_msgs.msg import TFMessage
from ros_interfaces.msg import DynamicObstacleArray


def stamp(t):
    ns = round(t*1e9)
    return Time(sec=ns//10**9, nanosec=ns%10**9)


class CvRosIntegration(unittest.TestCase):
    def test_delayed_tf_pause_expiry_and_rollback(self):
        config = str(Path(get_package_share_directory('dbscan_cluster'))/'config/dynamic_sim.params.yaml')
        binary = str(Path(get_package_prefix('dbscan_cluster'))/'lib/dbscan_cluster/dbscan_cluster_node')
        process = subprocess.Popen([binary, '--ros-args', '--params-file', config], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        rclpy.init()
        node = Node('cv_ros_contract_test')
        received = []
        node.create_subscription(DynamicObstacleArray, '/perception/dynamic_obstacles', received.append, 100)
        cloud = node.create_publisher(PointCloud2, '/perception/dynamic_points', qos_profile_sensor_data)
        tf = node.create_publisher(TFMessage, '/tf', 100)
        clock = node.create_publisher(Clock, '/clock', 10)
        def spin(duration):
            end = time.monotonic()+duration
            while time.monotonic()<end:
                rclpy.spin_once(node, timeout_sec=.01)
        def frame(t, x):
            clock.publish(Clock(clock=stamp(t)))
            fields = [PointField(name=k, offset=i*4, datatype=PointField.FLOAT32, count=1) for i,k in enumerate(('x','y','z'))]
            data = b''.join(struct.pack('<fff', x+i*.05, j*.05, .3+k*.05) for i in range(4) for j in range(4) for k in range(4))
            cloud.publish(PointCloud2(header=Header(stamp=stamp(t), frame_id='camera_init'), height=1, width=64, fields=fields, point_step=12, row_step=768, data=data))
            spin(.06)  # Cloud reaches node before the corresponding TF.
            transform = TransformStamped(header=Header(stamp=stamp(t), frame_id='camera_init'), child_frame_id='body')
            transform.transform.rotation.w = 1.
            tf.publish(TFMessage(transforms=[transform]))
            spin(.06)
        try:
            spin(1.5)
            for i in range(15):
                frame(1.+i*.1, 1.+i*.12)
            moving = [o for m in received for o in m.obstacles if o.dynamic_confirmed]
            self.assertTrue(moving, 'Delayed TF must be retried, not immediately discard every frame')
            ids = {o.id for o in moving}
            self.assertEqual(len(ids), 1)
            self.assertAlmostEqual(moving[-1].velocity.x, 1.2, delta=.15)
            spin(1.)  # Wall time alone must not expire a paused ROS-time track.
            self.assertTrue(received[-1].obstacles)
            clock.publish(Clock(clock=stamp(3.5)))
            spin(.2)
            self.assertFalse(received[-1].obstacles, 'Real ROS-time TTL must remove stale state')
            clock.publish(Clock(clock=stamp(.1)))
            spin(.2)
            for i in range(15):
                frame(.2+i*.1, 1.+i*.12)
            recovered = received[-1].obstacles
            self.assertTrue(recovered)
            self.assertNotIn(recovered[0].id, ids)
        finally:
            node.destroy_node()
            rclpy.shutdown()
            process.send_signal(signal.SIGINT)
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == '__main__':
    unittest.main()
