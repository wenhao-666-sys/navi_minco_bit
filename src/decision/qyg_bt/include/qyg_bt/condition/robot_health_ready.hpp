#pragma once

#include <memory>
#include <behaviortree_cpp_v3/condition_node.h>
#include "qyg_bt/ros_interface.hpp"

namespace QygBT
{
// 检查本机血量输入的时效、有效范围与存活条件。
class RobotHealthReady : public BT::ConditionNode
{
public:
  RobotHealthReady(const std::string & name, const BT::NodeConfiguration & config,
    const std::shared_ptr<RosInterface> & interface);
  static BT::PortsList providedPorts() { return {}; }
  BT::NodeStatus tick() override;

private:
  std::shared_ptr<RosInterface> interface_;
};
}  // namespace QygBT
