#include "qyg_bt/condition/is_low_hp.hpp"

#include <qyg_interfaces/msg/robot_status.hpp>

namespace QygBT
{
IsLowHp::IsLowHp(const std::string & name, const BT::NodeConfiguration & config)
: BT::ConditionNode(name, config) {}

BT::NodeStatus IsLowHp::tick()
{
  const auto & blackboard = config().blackboard;
  if (!blackboard) {
    throw BT::RuntimeError("IsLowHp: 未提供 blackboard");
  }
  if (!blackboard->get<bool>("robot_status_received")) {
    return BT::NodeStatus::FAILURE;
  }
  const auto robot = blackboard->get<qyg_interfaces::msg::RobotStatus>("robot_status");
  return robot.current_hp < 100 ? BT::NodeStatus::SUCCESS : BT::NodeStatus::FAILURE;
}
}  // namespace QygBT
