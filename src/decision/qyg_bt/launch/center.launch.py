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
        DeclareLaunchArgument('tree_xml', default_value=PathJoinSubstitution(
            [FindPackageShare('qyg_bt'), 'tree', 'center.xml']),
            description='行为树 XML 路径（未指定时默认加载内置 center.xml；文件不存在将报错，不静默回退）'),
        DeclareLaunchArgument('use_sim_time', default_value='false'),
        DeclareLaunchArgument('use_web', default_value='true'),
        DeclareLaunchArgument('web_port', default_value='2351'),
        DeclareLaunchArgument('vision_topic', default_value='/armor_solver/cmd_gimbal',
                             description='视觉输入；Web 测试时设为 /qyg/input/vision_target'),
        Node(package='qyg_bt', executable='qyg_bt_node', name='qyg_bt_node',
             output='screen',
             remappings=[('/armor_solver/cmd_gimbal', LaunchConfiguration('vision_topic'))],
             parameters=[LaunchConfiguration('params_file'),
                         {'tree_xml': ParameterValue(
                              LaunchConfiguration('tree_xml'), value_type=str),
                          'use_sim_time': ParameterValue(
                              LaunchConfiguration('use_sim_time'), value_type=bool)}]),
        Node(package='qyg_bt', executable='decision_web.py', name='qyg_test_web',
             output='screen', condition=IfCondition(LaunchConfiguration('use_web')),
             arguments=['--port', LaunchConfiguration('web_port'),
                        '--input-source', 'web', '--profile', 'center',
                        '--vision-topic', LaunchConfiguration('vision_topic')]),
    ])
