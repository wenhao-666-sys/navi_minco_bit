#include "qyg_bt/action/pause_navigation_for_vision.hpp"

#include <cmath>

namespace QygBT
{
PauseNavigationForVision::PauseNavigationForVision(const std::string & name,
  const BT::NodeConfiguration & config, const std::shared_ptr<RosInterface> & interface)
: BT::StatefulActionNode(name, config), interface_(interface) {}

BT::PortsList PauseNavigationForVision::providedPorts()
{
  return {
    BT::InputPort<double>("timeout_sec", "视觉消息最大接收年龄，秒"),
    BT::InputPort<double>("lost_delay_sec", "连续新鲜无目标后释放暂停的时间，秒")};
}

BT::NodeStatus PauseNavigationForVision::tickPause()
{
  const auto timeout = getInput<double>("timeout_sec");
  const auto delay = getInput<double>("lost_delay_sec");
  if (!timeout || !delay || !std::isfinite(timeout.value()) || timeout.value() <= 0.0 ||
    !std::isfinite(delay.value()) || delay.value() <= 0.0)
  {
    throw BT::RuntimeError("PauseNavigationForVision: timeout_sec 和 lost_delay_sec 必须为有限正数");
  }
  const auto & blackboard = config().blackboard;
  if (!blackboard) {
    throw BT::RuntimeError("PauseNavigationForVision: 未提供 blackboard");
  }
  using Clock = RosInterface::SteadyClock;
  const auto now = Clock::now();
  const double age = std::chrono::duration<double>(now -
    blackboard->get<Clock::time_point>("vision_received_at")).count();
  const bool fresh = blackboard->get<bool>("vision_received") &&
    age >= 0.0 && age <= timeout.value();
  const bool target_valid = blackboard->get<bool>("target_valid");
  blackboard->set("vision_pause_active", true);
  interface_->cancelNavigation();

  const auto false_since = blackboard->get<Clock::time_point>("vision_false_since");
  if (!interface_->navigationPending() && fresh && !target_valid &&
    false_since != Clock::time_point{} &&
    std::chrono::duration<double>(now - false_since).count() >= delay.value())
  {
    blackboard->set("vision_pause_active", false);
    blackboard->set("vision_pause_requested", false);
    // 本优先分支释放，让同一次 tick 继续选择未完成的导航任务。
    return BT::NodeStatus::FAILURE;
  }
  interface_->reportVisionPause(!fresh, target_valid);
  return BT::NodeStatus::RUNNING;
}

BT::NodeStatus PauseNavigationForVision::onStart() { return tickPause(); }
BT::NodeStatus PauseNavigationForVision::onRunning() { return tickPause(); }

void PauseNavigationForVision::onHalted()
{
  const auto & blackboard = config().blackboard;
  if (blackboard && blackboard->get<bool>("vision_pause_active")) {
    blackboard->set("vision_pause_requested", true);
    blackboard->set("vision_pause_active", false);
  }
  // 不取消补给分支可能已发送的新目标，不重新锁存已被比赛回调清除的状态。
}
}  // namespace QygBT
