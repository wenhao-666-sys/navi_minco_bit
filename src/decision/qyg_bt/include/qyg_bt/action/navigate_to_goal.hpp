#pragma once
#include <memory>
#include <behaviortree_cpp_v3/action_node.h>
#include "qyg_bt/ros_interface.hpp"

namespace QygBT
{
class NavigateToGoal : public BT::StatefulActionNode
{
public:
  NavigateToGoal(const std::string & name, const BT::NodeConfiguration & config,
    const std::shared_ptr<RosInterface> & interface);
  static BT::PortsList providedPorts();
  BT::NodeStatus onStart() override;
  BT::NodeStatus onRunning() override;
  void onHalted() override;
private:
  BT::NodeStatus tickNavigation();
  std::shared_ptr<RosInterface> interface_;
};
}  // namespace QygBT
