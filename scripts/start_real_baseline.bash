#!/usr/bin/env bash
set -e
# Isolate the old-version workspace from previously sourced navigation overlays.
unset AMENT_PREFIX_PATH CMAKE_PREFIX_PATH COLCON_PREFIX_PATH PYTHONPATH LD_LIBRARY_PATH LD_PRELOAD
unset FASTRTPS_DEFAULT_PROFILES_FILE FASTDDS_DEFAULT_PROFILES_FILE
source /opt/ros/humble/setup.bash
baseline_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$baseline_root/install/local_setup.bash"
source /home/robomaster/fwh/install/pointcloud_to_laserscan/share/pointcloud_to_laserscan/local_setup.bash
export ROS_DOMAIN_ID=0 ROS_LOCALHOST_ONLY=0 RMW_IMPLEMENTATION=rmw_fastrtps_cpp
cd "$baseline_root"
exec ros2 launch navi2 navigation2.launch.py \
  localization:=gicp \
  map:=/home/robomaster/maps/pcd_site_20261205_152421_range10/map.yaml \
  start_ptp:=false \
  start_sensors:=true \
  start_serial:=true \
  serial_port:=/dev/ttyNAVI0 "$@"
