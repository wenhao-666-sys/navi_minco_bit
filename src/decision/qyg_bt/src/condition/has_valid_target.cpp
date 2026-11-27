#include "qyg_bt/condition/has_valid_target.hpp"

#include <chrono>
#include <cmath>

namespace QygBT
{
HasValidTarget::HasValidTarget(const std::string & name, const BT::NodeConfiguration & config)
: BT::ConditionNode(name, config) {}

BT::PortsList HasValidTarget::providedPorts()
{
  return {BT::InputPort<double>("timeout_sec", "视觉消息最大接收年龄，秒，必须显式配置为正数")};
}

BT::NodeStatus HasValidTarget::tick()
{
  const auto timeout = getInput<double>("timeout_sec");
  if (!timeout || !std::isfinite(timeout.value()) || timeout.value() <= 0.0) {
    throw BT::RuntimeError("HasValidTarget: timeout_sec 必须显式配置为有限正数");
  }
  const auto & blackboard = config().blackboard;
  if (!blackboard) {
    throw BT::RuntimeError("HasValidTarget: 未提供 blackboard");
  }
  if (!blackboard->get<bool>("vision_received")) {
    return BT::NodeStatus::FAILURE;
  }
  using SteadyClock = std::chrono::steady_clock;
  const auto received_at = blackboard->get<SteadyClock::time_point>("vision_received_at");
  const double age = std::chrono::duration<double>(SteadyClock::now() - received_at).count();
  const bool fresh = age >= 0.0 && age <= timeout.value();
  return fresh && blackboard->get<bool>("target_valid") ?
    BT::NodeStatus::SUCCESS : BT::NodeStatus::FAILURE;
}
}  // namespace QygBT
