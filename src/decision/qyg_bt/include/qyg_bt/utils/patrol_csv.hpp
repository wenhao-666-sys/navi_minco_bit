#pragma once

#include <string>
#include <vector>
#include <geometry_msgs/msg/pose_stamped.hpp>

namespace QygBT
{
struct PatrolWaypoint
{
  geometry_msgs::msg::PoseStamped goal;
  double wait_sec{0.0};
};

// COD/waypoint_editor: id,x,y,z,qx,qy,qz,qw[,command[,wait_sec]].
// Invalid rows reject the complete route instead of silently dropping points.
std::vector<PatrolWaypoint> loadPatrolCsv(const std::string & path, const std::string & frame);
}  // namespace QygBT
