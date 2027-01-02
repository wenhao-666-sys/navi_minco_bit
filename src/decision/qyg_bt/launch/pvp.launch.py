from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.conditions import IfCondition
from launch.substitutions import LaunchConfiguration, PathJoinSubstitution, PythonExpression
from launch_ros.actions import Node
from launch_ros.parameter_descriptions import ParameterValue
from launch_ros.substitutions import FindPackageShare


def generate_launch_description():
    source = LaunchConfiguration('input_source')
    game_topic = PythonExpression([
        "'/qyg/referee/game_status' if '", source,
        "' == 'referee' else '/qyg/input/game_status'"])
    robot_topic = PythonExpression([
        "'/qyg/referee/robot_status' if '", source,
        "' == 'referee' else '/qyg/input/robot_status'"])
    return LaunchDescription([
        DeclareLaunchArgument('params_file', default_value=PathJoinSubstitution(
            [FindPackageShare('qyg_bt'), 'config', 'pvp.yaml'])),
        DeclareLaunchArgument('tree_xml', default_value=PathJoinSubstitution(
            [FindPackageShare('qyg_bt'), 'tree', 'pvp.xml']),
            description='行为树 XML 路径（未指定时默认加载内置 pvp.xml；文件不存在将报错，不静默回退）'),
        DeclareLaunchArgument('input_source', default_value='referee', choices=['referee', 'web'],
                             description='referee话题预留给后续串口适配；web复用已有模拟输入'),
        DeclareLaunchArgument('use_sim_time', default_value='false'),
        DeclareLaunchArgument('use_web', default_value='false'),
        DeclareLaunchArgument('web_port', default_value='2351'),
        DeclareLaunchArgument('vision_topic', default_value='/armor_solver/cmd_gimbal'),
        Node(package='qyg_bt', executable='qyg_bt_node', name='qyg_bt_node', output='screen',
             parameters=[LaunchConfiguration('params_file'), {
                 'tree_xml': ParameterValue(LaunchConfiguration('tree_xml'), value_type=str),
                 'game_status_topic': ParameterValue(game_topic, value_type=str),
                 'input_source': ParameterValue(source, value_type=str),
                 'use_sim_time': ParameterValue(LaunchConfiguration('use_sim_time'), value_type=bool),
             }],
             remappings=[('/qyg/input/robot_status', robot_topic),
                         ('/armor_solver/cmd_gimbal', LaunchConfiguration('vision_topic'))]),
        Node(package='qyg_bt', executable='decision_web.py', name='qyg_test_web', output='screen',
             condition=IfCondition(LaunchConfiguration('use_web')),
             arguments=['--port', LaunchConfiguration('web_port'),
                        '--input-source', source, '--profile', 'pvp',
                        '--vision-topic', LaunchConfiguration('vision_topic')]),
    ])
