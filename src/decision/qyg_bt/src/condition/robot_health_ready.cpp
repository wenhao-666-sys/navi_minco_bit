#include "qyg_bt/condition/robot_health_ready.hpp"

namespace QygBT
{
RobotHealthReady::RobotHealthReady(const std::string & name, const BT::NodeConfiguration & config,
  const std::shared_ptr<RosInterface> & interface)
: BT::ConditionNode(name, config), interface_(interface) {}

BT::NodeStatus RobotHealthReady::tick()
{
  return interface_->robotHealthReady() ? BT::NodeStatus::SUCCESS : BT::NodeStatus::FAILURE;
}
}  // namespace QygBT
