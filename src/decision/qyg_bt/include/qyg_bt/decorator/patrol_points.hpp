#pragma once

#include <chrono>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>
#include <behaviortree_cpp_v3/decorator_node.h>
#include <rclcpp/rclcpp.hpp>

#include "qyg_bt/utils/patrol_csv.hpp"

namespace QygBT
{
// Owns route progress only. The NavigateToGoal child owns the Nav2 Action.
class PatrolPoints : public BT::DecoratorNode
{
public:
  PatrolPoints(const std::string & name, const BT::NodeConfiguration & config,
    const std::shared_ptr<rclcpp::Node> & node);
  static BT::PortsList providedPorts();
  BT::NodeStatus tick() override;
  void halt() override;

private:
  using Clock = std::chrono::steady_clock;
  void report(const std::string & task, const std::string & reason);
  void updateProgress();
  std::vector<PatrolWaypoint> points_;
  std::string load_error_;
  size_t index_{0};
  uint64_t match_generation_{0};
  bool failed_{false};
  bool waiting_{false};
  double wait_remaining_{0.0};
  Clock::time_point wait_started_{};
};
}  // namespace QygBT
