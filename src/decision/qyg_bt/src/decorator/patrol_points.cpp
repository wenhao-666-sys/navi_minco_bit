#include "qyg_bt/decorator/patrol_points.hpp"

#include <algorithm>
#include <filesystem>
#include <ament_index_cpp/get_package_share_directory.hpp>

namespace QygBT
{
PatrolPoints::PatrolPoints(const std::string & name, const BT::NodeConfiguration & config,
  const std::shared_ptr<rclcpp::Node> & node)
: BT::DecoratorNode(name, config)
{
  const auto csv = node->declare_parameter<std::string>("patrol_csv", "");
  std::string frame;
  node->get_parameter("map_frame", frame);
  std::filesystem::path path(csv);
  try {
    if (!csv.empty() && path.is_relative()) {
      path = std::filesystem::path(ament_index_cpp::get_package_share_directory("qyg_bt")) / path;
    }
    points_ = loadPatrolCsv(path.string(), frame);
  } catch (const std::exception & error) {
    load_error_ = error.what();
  }
  config.blackboard->set("patrol_csv_path", path.string());
  config.blackboard->set("patrol_count", static_cast<int>(points_.size()));
  config.blackboard->set("patrol_load_error", load_error_);
  updateProgress();
}

BT::PortsList PatrolPoints::providedPorts()
{
  return {
    BT::OutputPort<geometry_msgs::msg::PoseStamped>("goal", "当前巡逻位姿"),
    BT::OutputPort<bool>("goal_configured", "CSV是否有效"),
    BT::OutputPort<std::string>("task", "当前巡逻点的导航任务标识")};
}

void PatrolPoints::report(const std::string & task, const std::string & reason)
{
  config().blackboard->set("current_task", task);
  config().blackboard->set("decision_reason", reason);
}

void PatrolPoints::updateProgress()
{
  double remaining = waiting_ ? wait_remaining_ : 0.0;
  if (waiting_ && wait_started_ != Clock::time_point{}) {
    remaining = std::max(0.0, remaining -
      std::chrono::duration<double>(Clock::now() - wait_started_).count());
  }
  config().blackboard->set("patrol_index", points_.empty() ? -1 : static_cast<int>(index_));
  config().blackboard->set("patrol_waiting", waiting_);
  config().blackboard->set("patrol_wait_remaining_sec", remaining);
}

BT::NodeStatus PatrolPoints::tick()
{
  if (!child_node_ || !config().blackboard) {
    throw BT::RuntimeError("PatrolPoints需要一个NavigateToGoal子节点及blackboard");
  }
  setStatus(BT::NodeStatus::RUNNING);
  const auto generation = config().blackboard->get<uint64_t>("match_generation");
  if (generation != match_generation_) {
    resetChild();
    match_generation_ = generation;
    index_ = 0;
    failed_ = false;
    waiting_ = false;
    wait_remaining_ = 0.0;
    wait_started_ = Clock::time_point{};
  }
  updateProgress();
  setOutput("goal_configured", !points_.empty());
  if (points_.empty()) {
    report("WAITING_PATROL_POINTS", load_error_);
    return BT::NodeStatus::RUNNING;
  }
  config().blackboard->set("patrol_index", static_cast<int>(index_));
  if (failed_) {
    report("PATROL_NAV_FAILED", "巡逻点" + std::to_string(index_ + 1) +
      "导航失败，保持当前点并等待；不把失败当作到达，不自动跳点");
    return BT::NodeStatus::RUNNING;
  }

  const auto now = Clock::now();
  if (waiting_) {
    if (wait_started_ == Clock::time_point{}) {
      wait_started_ = now;
    }
    const double elapsed = std::chrono::duration<double>(now - wait_started_).count();
    if (elapsed < wait_remaining_) {
      report("PATROL_WAIT", "已到巡逻点" + std::to_string(index_ + 1) + "，按CSV等待");
      return BT::NodeStatus::RUNNING;
    }
    waiting_ = false;
    wait_started_ = Clock::time_point{};
    index_ = (index_ + 1) % points_.size();
    config().blackboard->set("patrol_index", static_cast<int>(index_));
  }

  setOutput("goal", points_[index_].goal);
  setOutput("task", "pvp_patrol_" + std::to_string(match_generation_) + "_" + std::to_string(index_));
  const auto result = child_node_->executeTick();
  if (result == BT::NodeStatus::SUCCESS) {
    resetChild();
    waiting_ = true;
    wait_remaining_ = points_[index_].wait_sec;
    wait_started_ = now;
    report("PATROL_WAIT", "已到巡逻点" + std::to_string(index_ + 1) + "，按CSV等待");
  } else if (result == BT::NodeStatus::FAILURE) {
    failed_ = true;
    report("PATROL_NAV_FAILED", "巡逻点" + std::to_string(index_ + 1) + "导航失败，停止推进路线");
  } else if (result != BT::NodeStatus::RUNNING) {
    throw BT::RuntimeError("PatrolPoints子节点返回了无效状态");
  }
  updateProgress();
  return BT::NodeStatus::RUNNING;
}

void PatrolPoints::halt()
{
  if (waiting_ && wait_started_ != Clock::time_point{}) {
    const double elapsed = std::chrono::duration<double>(Clock::now() - wait_started_).count();
    wait_remaining_ = std::max(0.0, wait_remaining_ - elapsed);
    wait_started_ = Clock::time_point{};
  }
  // Child halt uses the existing owner/cancel protection. Keep progress and failure latch.
  updateProgress();
  BT::DecoratorNode::halt();
}
}  // namespace QygBT
