cmake_minimum_required(VERSION 3.8)
project(dbscan_cluster)

if(POLICY CMP0074)
  cmake_policy(SET CMP0074 NEW)
endif()

if(DEFINED PYTHON_EXECUTABLE)
  message(STATUS "PYTHON_EXECUTABLE provided by caller: ${PYTHON_EXECUTABLE}")
endif()

if(CMAKE_COMPILER_IS_GNUCXX OR CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  add_compile_options(-Wall -Wextra -Wpedantic)
endif()

find_package(ament_cmake REQUIRED)
find_package(Eigen3 REQUIRED)
find_package(rclcpp REQUIRED)
find_package(sensor_msgs REQUIRED)
find_package(std_msgs REQUIRED)
find_package(visualization_msgs REQUIRED)
find_package(pcl_conversions REQUIRED)
find_package(ros_interfaces REQUIRED)
find_package(tf2_ros REQUIRED)
find_package(tf2_geometry_msgs REQUIRED)
find_package(PCL REQUIRED COMPONENTS common filters segmentation search)

include_directories(
  include
  ${PCL_INCLUDE_DIRS}
)
link_directories(${PCL_LIBRARY_DIRS})
add_definitions(${PCL_DEFINITIONS})

add_executable(${PROJECT_NAME}_node
  src/dbscan_cluster_node.cpp
  src/ros_interface.cpp
  src/dbscan_cluster.cpp
  src/kalman_tracker.cpp
  src/cv_ros_interface.cpp
)

ament_target_dependencies(${PROJECT_NAME}_node
  rclcpp
  sensor_msgs
  std_msgs
  visualization_msgs
  pcl_conversions
  ros_interfaces
  tf2_ros
  tf2_geometry_msgs
)

target_link_libraries(${PROJECT_NAME}_node
  ${PCL_LIBRARIES}
)

install(TARGETS ${PROJECT_NAME}_node
  DESTINATION lib/${PROJECT_NAME}
)

install(DIRECTORY launch
  DESTINATION share/${PROJECT_NAME}
)

install(DIRECTORY config
  DESTINATION share/${PROJECT_NAME}
)

if(BUILD_TESTING)
  enable_testing()
  add_executable(test_dynamic_obstacle_core test/test_dynamic_obstacle_core.cpp)
  target_sources(test_dynamic_obstacle_core PRIVATE
    src/dbscan_cluster.cpp
    ../rog_map/src/rog_map/field_layer.cpp
    ../rog_map/src/rog_map/esdf_utils.cpp
    ../rog_map/src/rog_map/query_adapter.cpp
    ../rog_map/src/rog_map/map_query_interface.cpp)
  target_compile_features(test_dynamic_obstacle_core PRIVATE cxx_std_17)
  target_link_libraries(test_dynamic_obstacle_core Eigen3::Eigen ${PCL_LIBRARIES})
  # Header-only evidence core: tests do not link ROGMap or require a ROS graph.
  target_include_directories(test_dynamic_obstacle_core PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../rog_map/include)
  add_test(NAME dynamic_obstacle_core COMMAND test_dynamic_obstacle_core)
endif()

ament_package()
