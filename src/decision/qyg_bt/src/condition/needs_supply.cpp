#include "qyg_bt/condition/needs_supply.hpp"

#include <qyg_interfaces/msg/robot_status.hpp>

namespace QygBT
{
NeedsSupply::NeedsSupply(const std::string & name, const BT::NodeConfiguration & config)
: BT::ConditionNode(name, config) {}

BT::NodeStatus NeedsSupply::tick()
{
  const auto & blackboard = config().blackboard;
  if (!blackboard) {
    throw BT::RuntimeError("NeedsSupply: 未提供 blackboard");
  }
  const auto robot = blackboard->get<qyg_interfaces::msg::RobotStatus>("robot_status");
  bool required = blackboard->get<bool>("supply_required");
  if (robot.current_hp > 300) {
    required = false;
  } else if (robot.current_hp > 0 && robot.current_hp < 100) {
    required = true;
  }
  blackboard->set("supply_required", required);
  return required ? BT::NodeStatus::SUCCESS : BT::NodeStatus::FAILURE;
}
}  // namespace QygBT
