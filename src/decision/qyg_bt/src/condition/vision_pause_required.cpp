#include "qyg_bt/condition/vision_pause_required.hpp"

#include <chrono>
#include <cmath>

namespace QygBT
{
VisionPauseRequired::VisionPauseRequired(const std::string & name,
  const BT::NodeConfiguration & config)
: BT::ConditionNode(name, config) {}

BT::PortsList VisionPauseRequired::providedPorts()
{
  return {BT::InputPort<double>("timeout_sec", "视觉消息最大接收年龄，秒，必须显式配置为正数")};
}

BT::NodeStatus VisionPauseRequired::tick()
{
  const auto timeout = getInput<double>("timeout_sec");
  if (!timeout || !std::isfinite(timeout.value()) || timeout.value() <= 0.0) {
    throw BT::RuntimeError("VisionPauseRequired: timeout_sec 必须显式配置为有限正数");
  }
  const auto & blackboard = config().blackboard;
  if (!blackboard) {
    throw BT::RuntimeError("VisionPauseRequired: 未提供 blackboard");
  }
  if (blackboard->get<bool>("vision_pause_active") ||
    blackboard->get<bool>("vision_pause_requested"))
  {
    return BT::NodeStatus::SUCCESS;
  }
  if (!blackboard->get<bool>("vision_received")) {
    return BT::NodeStatus::FAILURE;
  }
  using Clock = std::chrono::steady_clock;
  const double age = std::chrono::duration<double>(Clock::now() -
    blackboard->get<Clock::time_point>("vision_received_at")).count();
  return age < 0.0 || age > timeout.value() ? BT::NodeStatus::SUCCESS : BT::NodeStatus::FAILURE;
}
}  // namespace QygBT
