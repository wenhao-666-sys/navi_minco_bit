#!/usr/bin/env python3
"""Explicit target start/stop/reset control. No perception or actuator inputs."""
import rclpy
from rclpy.node import Node
from std_msgs.msg import Bool
from std_srvs.srv import SetBool, Trigger


class DynamicTestControl(Node):
    def __init__(self):
        super().__init__("dynamic_test_control")
        self.publisher = self.create_publisher(Bool, "/sim/dynamic_test/run", 1)
        self.running = self.declare_parameter("start_running", False).value
        self.create_service(SetBool, "/dynamic_test/set_running", self.set_running)
        self.create_service(Trigger, "/dynamic_test/reset", self.reset)
        self.create_timer(0.1, self.publish)

    def publish(self):
        self.publisher.publish(Bool(data=self.running))

    def set_running(self, request, response):
        self.running = request.data
        self.publish()
        response.success = True
        response.message = "running" if self.running else "parked below the floor"
        return response

    def reset(self, _, response):
        self.running = False
        self.publish()
        response.success = True
        response.message = "targets parked; wait for tracking TTL and free observations before restarting"
        return response


def main():
    rclpy.init()
    node = DynamicTestControl()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == "__main__":
    main()
