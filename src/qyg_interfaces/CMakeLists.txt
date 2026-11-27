cmake_minimum_required(VERSION 3.8)
project(qyg_interfaces)

find_package(ament_cmake REQUIRED)
find_package(rosidl_default_generators REQUIRED)

rosidl_generate_interfaces(${PROJECT_NAME}
  "msg/GameStatus.msg"
  "msg/GameResult.msg"
  "msg/GameRobotHp.msg"
  "msg/FieldEvent.msg"
  "msg/RefereeWarning.msg"
  "msg/RobotStatus.msg"
  "msg/PowerHeatData.msg"
  "msg/RobotPosition.msg"
  "msg/RobotBuff.msg"
  "msg/RobotHurt.msg"
  "msg/ShootData.msg"
  "msg/ProjectileAllowance.msg"
  "msg/RfidStatus.msg"
  "msg/GroundRobotPosition.msg"
)

ament_export_dependencies(rosidl_default_runtime)

ament_package()
