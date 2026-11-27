#pragma once
#include <memory>
#include <behaviortree_cpp_v3/condition_node.h>
#include "qyg_bt/ros_interface.hpp"

namespace QygBT
{
class GameReady : public BT::ConditionNode
{
public:
  GameReady(const std::string & name, const BT::NodeConfiguration & config,
    const std::shared_ptr<RosInterface> & interface);
  static BT::PortsList providedPorts() { return {}; }
  BT::NodeStatus tick() override;
private:
  std::shared_ptr<RosInterface> interface_;
};
}  // namespace QygBT
