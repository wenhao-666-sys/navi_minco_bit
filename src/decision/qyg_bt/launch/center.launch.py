from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.conditions import IfCondition
from launch.substitutions import LaunchConfiguration, PathJoinSubstitution
from launch_ros.actions import Node
from launch_ros.parameter_descriptions import ParameterValue
from launch_ros.substitutions import FindPackageShare


def generate_launch_description():
    return LaunchDescription([
        DeclareLaunchArgument('params_file', default_value=PathJoinSubstitution(
            [FindPackageShare('qyg_bt'), 'config', 'center.yaml'])),
        DeclareLaunchArgument('use_sim_time', default_value='false'),
        DeclareLaunchArgument('use_web', default_value='true'),
        DeclareLaunchArgument('web_port', default_value='2351'),
        Node(package='qyg_bt', executable='qyg_bt_node', name='qyg_bt_node',
             output='screen', parameters=[LaunchConfiguration('params_file'),
                                         {'use_sim_time': ParameterValue(
                                             LaunchConfiguration('use_sim_time'), value_type=bool)}]),
        Node(package='qyg_bt', executable='decision_web.py', name='qyg_test_web',
             output='screen', condition=IfCondition(LaunchConfiguration('use_web')),
             arguments=['--port', LaunchConfiguration('web_port')]),
    ])
