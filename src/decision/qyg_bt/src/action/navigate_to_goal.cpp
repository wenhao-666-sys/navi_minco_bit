#include "qyg_bt/action/navigate_to_goal.hpp"

namespace QygBT
{
NavigateToGoal::NavigateToGoal(const std::string & name, const BT::NodeConfiguration & config,
  const std::shared_ptr<RosInterface> & interface)
: BT::StatefulActionNode(name, config), interface_(interface) {}

BT::PortsList NavigateToGoal::providedPorts()
{
  return {
    BT::InputPort<geometry_msgs::msg::PoseStamped>("goal", "黑板中的完整导航位姿"),
    BT::InputPort<bool>("goal_configured", true, "目标是否已配置，false 时等待"),
    BT::InputPort<bool>("keep_running", false, "到达或失败后保持任务，等待外层条件切换"),
    BT::InputPort<std::string>("task", "navigation", "任务标识，仅用于状态与目标切换识别")};
}

BT::NodeStatus NavigateToGoal::tickNavigation()
{
  const auto configured = getInput<bool>("goal_configured");
  const auto task = getInput<std::string>("task");
  const auto keep_running = getInput<bool>("keep_running");
  if (!configured || !task || !keep_running) {
    throw BT::RuntimeError("NavigateToGoal: goal_configured、task 或 keep_running 端口配置无效");
  }
  const auto goal = getInput<geometry_msgs::msg::PoseStamped>("goal");
  // 缺失或错误类型的位姿交给统一校验，绝不退回原点目标。
  const auto result = interface_->navigateToGoal(goal ? goal.value() : geometry_msgs::msg::PoseStamped{},
    this, task.value(), configured.value());
  // 保持选中的任务优先级；失败结果仍由接口记录，不触发重发。
  if (keep_running.value()) {
    if (task.value() == "supply" && result != BT::NodeStatus::RUNNING) {
      interface_->reportSupplyStatus(result == BT::NodeStatus::FAILURE);
    }
    return BT::NodeStatus::RUNNING;
  }
  return result;
}

BT::NodeStatus NavigateToGoal::onStart() { return tickNavigation(); }
BT::NodeStatus NavigateToGoal::onRunning() { return tickNavigation(); }
void NavigateToGoal::onHalted() { interface_->haltNavigation(this); }
}  // namespace QygBT
