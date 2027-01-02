cmake_minimum_required(VERSION 3.8)
project(qyg_bt)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(ament_cmake REQUIRED)
find_package(ament_index_cpp REQUIRED)
find_package(behaviortree_cpp_v3 REQUIRED)
find_package(geometry_msgs REQUIRED)
find_package(nav2_msgs REQUIRED)
find_package(qyg_interfaces REQUIRED)
find_package(rclcpp REQUIRED)
find_package(rclcpp_action REQUIRED)
find_package(rm_interfaces REQUIRED)
find_package(std_msgs REQUIRED)

set(QYG_BT_CORE_SOURCES
  src/node_registry.cpp
  src/ros_interface.cpp
  src/action/navigate_to_goal.cpp
  src/action/pause_navigation_for_vision.cpp
  src/decorator/patrol_points.cpp
  src/utils/patrol_csv.cpp
  src/condition/game_ready.cpp
  src/condition/has_valid_target.cpp
  src/condition/needs_supply.cpp
  src/condition/robot_health_ready.cpp
  src/condition/vision_pause_required.cpp
)

add_executable(qyg_bt_node
  src/main.cpp
  src/bt_manager.cpp
  ${QYG_BT_CORE_SOURCES}
)
target_include_directories(qyg_bt_node PRIVATE include)
ament_target_dependencies(qyg_bt_node
  ament_index_cpp behaviortree_cpp_v3 geometry_msgs nav2_msgs
  qyg_interfaces rclcpp rclcpp_action rm_interfaces std_msgs
)

add_executable(qyg_bt_tool
  src/qyg_bt_tool.cpp
  ${QYG_BT_CORE_SOURCES}
)
target_include_directories(qyg_bt_tool PRIVATE include)
ament_target_dependencies(qyg_bt_tool
  ament_index_cpp behaviortree_cpp_v3 geometry_msgs nav2_msgs
  qyg_interfaces rclcpp rclcpp_action rm_interfaces std_msgs
)

install(TARGETS qyg_bt_node qyg_bt_tool DESTINATION lib/${PROJECT_NAME})
install(PROGRAMS scripts/decision_web.py DESTINATION lib/${PROJECT_NAME})
install(FILES scripts/studio_backend.py DESTINATION lib/${PROJECT_NAME})
install(DIRECTORY config launch tree web DESTINATION share/${PROJECT_NAME})
install(FILES README.md DESTINATION share/${PROJECT_NAME})

if(BUILD_TESTING)
  find_package(ament_cmake_gtest REQUIRED)
  ament_add_gtest(test_patrol_points
    test/test_patrol_points.cpp
    src/decorator/patrol_points.cpp
    src/utils/patrol_csv.cpp)
  target_include_directories(test_patrol_points PRIVATE include)
  ament_target_dependencies(test_patrol_points
    ament_index_cpp behaviortree_cpp_v3 geometry_msgs rclcpp)

  ament_add_gtest(test_bt_registry_and_verifier
    test/test_bt_registry_and_verifier.cpp
    ${QYG_BT_CORE_SOURCES})
  target_include_directories(test_bt_registry_and_verifier PRIVATE include)
  target_compile_definitions(test_bt_registry_and_verifier PRIVATE
    QYG_BT_SOURCE_DIR="${CMAKE_CURRENT_SOURCE_DIR}")
  ament_target_dependencies(test_bt_registry_and_verifier
    ament_index_cpp behaviortree_cpp_v3 geometry_msgs nav2_msgs
    qyg_interfaces rclcpp rclcpp_action rm_interfaces std_msgs)
endif()

ament_package()
