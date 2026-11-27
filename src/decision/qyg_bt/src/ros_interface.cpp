#include "qyg_bt/ros_interface.hpp"

#include <cmath>
#include <iomanip>
#include <sstream>
#include <stdexcept>

namespace
{
std::string jsonString(const std::string & value)
{
  std::ostringstream out;
  out << '"';
  for (unsigned char c : value) {
    if (c == '"' || c == '\\') {
      out << '\\' << static_cast<char>(c);
    } else if (c < 0x20) {
      out << "\\u" << std::hex << std::setw(4) << std::setfill('0') << static_cast<int>(c)
          << std::dec;
    } else {
      out << static_cast<char>(c);
    }
  }
  out << '"';
  return out.str();
}
}

namespace QygBT
{
RosInterface::RosInterface(const BT::Blackboard::Ptr & blackboard)
: Node("qyg_bt_node"), blackboard_(blackboard)
{
  const auto game_topic = declare_parameter<std::string>("game_status_topic", "/qyg/input/game_status");
  const auto status_topic = declare_parameter<std::string>("decision_status_topic", "/qyg/decision/status");
  action_name_ = declare_parameter<std::string>("navigate_action", "navigate_to_pose");
  game_timeout_sec_ = declare_parameter<double>("game_timeout_sec", 3.0);
  const bool goal_configured = declare_parameter<bool>("center_goal_configured", false);
  geometry_msgs::msg::PoseStamped center_goal;
  center_goal.header.frame_id = declare_parameter<std::string>("map_frame", "map");
  center_goal.pose.position.x = declare_parameter<double>("center_x", 0.0);
  center_goal.pose.position.y = declare_parameter<double>("center_y", 0.0);
  const auto yaw = declare_parameter<double>("center_yaw_deg", 0.0);
  if (!std::isfinite(game_timeout_sec_) || game_timeout_sec_ <= 0.0 ||
    !std::isfinite(center_goal.pose.position.x) || !std::isfinite(center_goal.pose.position.y) ||
    !std::isfinite(yaw) || center_goal.header.frame_id.empty())
  {
    throw std::invalid_argument("中心点、坐标系或比赛消息超时参数无效");
  }
  const double half_yaw = yaw * 3.14159265358979323846 / 360.0;
  center_goal.pose.orientation.z = std::sin(half_yaw);
  center_goal.pose.orientation.w = std::cos(half_yaw);
  blackboard_->set("game_status", qyg_interfaces::msg::GameStatus{});
  blackboard_->set("game_status_received", false);
  blackboard_->set("game_status_received_at", SteadyClock::time_point{});
  blackboard_->set("robot_status", qyg_interfaces::msg::RobotStatus{});
  blackboard_->set("robot_status_received", false);
  blackboard_->set("target_valid", false);
  blackboard_->set("vision_received", false);
  blackboard_->set("vision_received_at", SteadyClock::time_point{});
  // 固定任务目标与当前执行目标分开，其他导航不能覆盖中心点输入。
  blackboard_->set("center_goal", center_goal);
  blackboard_->set("center_goal_configured", goal_configured);
  blackboard_->set("nav_goal", center_goal);
  blackboard_->set("goal_configured", goal_configured);
  blackboard_->set("goal_reached", false);
  blackboard_->set("center_reached", false);
  blackboard_->set("navigation_state", std::string("IDLE"));
  setTask("WAITING_INPUT", "等待比赛状态消息");

  nav_client_ = rclcpp_action::create_client<Navigation>(this, action_name_);
  status_pub_ = create_publisher<std_msgs::msg::String>(status_topic, 10);
  game_sub_ = create_subscription<qyg_interfaces::msg::GameStatus>(game_topic, 10,
    [this](const qyg_interfaces::msg::GameStatus::SharedPtr msg) {
      blackboard_->set("game_status", *msg);
      blackboard_->set("game_status_received", true);
      blackboard_->set("game_status_received_at", SteadyClock::now());
      if (msg->game_progress != qyg_interfaces::msg::GameStatus::RUNNING ||
        msg->game_type != 4 || msg->stage_remain_time == 0)
      {
        cancelNavigation();
      }
      // 非比赛阶段重置本轮完成/失败锁存；取消中的旧目标仍必须等到终态。
      if (msg->game_progress != qyg_interfaces::msg::GameStatus::RUNNING) {
        blackboard_->set("goal_reached", false);
        blackboard_->set("center_reached", false);
        navigation_attempted_ = false;
      }
    });
  robot_status_sub_ = create_subscription<qyg_interfaces::msg::RobotStatus>(
    "/qyg/input/robot_status", 10,
    [this](qyg_interfaces::msg::RobotStatus::ConstSharedPtr msg) {
      blackboard_->set("robot_status", *msg);
      blackboard_->set("robot_status_received", true);
    });
  // 仅接收有效目标参考；不读取开火建议，也不在 250Hz 回调中执行导航动作。
  vision_sub_ = create_subscription<rm_interfaces::msg::GimbalCmd>(
    "/armor_solver/cmd_gimbal", rclcpp::SensorDataQoS(),
    [this](rm_interfaces::msg::GimbalCmd::ConstSharedPtr msg) {
      blackboard_->set("target_valid", msg->reference_valid);
      blackboard_->set("vision_received", true);
      blackboard_->set("vision_received_at", SteadyClock::now());
    });
  RCLCPP_INFO(get_logger(), "Game input: %s; status: %s; action: %s; center configured: %s",
    game_topic.c_str(), status_topic.c_str(), action_name_.c_str(), goal_configured ? "true" : "false");
}

void RosInterface::setTask(const std::string & task, const std::string & reason)
{
  blackboard_->set("current_task", task);
  blackboard_->set("decision_reason", reason);
}

bool RosInterface::gameReady()
{
  if (!blackboard_->get<bool>("game_status_received")) {
    setTask("WAITING_INPUT", "等待比赛状态消息");
    return false;
  }
  const double age = std::chrono::duration<double>(SteadyClock::now() -
    blackboard_->get<SteadyClock::time_point>("game_status_received_at")).count();
  if (age > game_timeout_sec_) {
    setTask("WAITING_INPUT", "比赛状态消息已超时，暂停导航任务并请求取消自身目标");
    return false;
  }
  const auto game = blackboard_->get<qyg_interfaces::msg::GameStatus>("game_status");
  if (game.game_type != 4 || game.game_progress > 5) {
    setTask("WAITING_GAME", "需要有效的 RMUL 3V3 比赛状态（game_type=4，阶段为 0-5）");
    return false;
  }
  if (game.game_progress != qyg_interfaces::msg::GameStatus::RUNNING) {
    setTask(game.game_progress == qyg_interfaces::msg::GameStatus::SETTLEMENT ? "STOPPED" : "WAITING_GAME",
      game.game_progress == qyg_interfaces::msg::GameStatus::SETTLEMENT ?
      "比赛已进入结算阶段" : "等待比赛开始（game_progress=4）");
    return false;
  }
  if (game.stage_remain_time == 0) {
    setTask("STOPPED", "比赛阶段剩余时间为 0，等待新的有效状态");
    return false;
  }
  return true;
}

BT::NodeStatus RosInterface::navigateToGoal(geometry_msgs::msg::PoseStamped goal,
  const BT::TreeNode * owner, const std::string & task, bool configured)
{
  if (configured) {
    auto & q = goal.pose.orientation;
    const double norm = std::sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
    if (!owner || task.empty() || goal.header.frame_id.empty() ||
      !std::isfinite(goal.pose.position.x) || !std::isfinite(goal.pose.position.y) ||
      !std::isfinite(goal.pose.position.z) || !std::isfinite(norm) || norm < 1e-12)
    {
      cancelNavigation();
      setTask(navigationPending() ? "WAITING_CANCEL" : "NAV_FAILED",
        "导航位姿缺失或无效：需要坐标系、有限坐标及非零有限四元数；不发送替代目标");
      return navigationPending() ? BT::NodeStatus::RUNNING : BT::NodeStatus::FAILURE;
    }
    q.x /= norm;
    q.y /= norm;
    q.z /= norm;
    q.w /= norm;
  }
  // 时间戳不是目标身份；发送时统一填写当前 ROS 时间。
  const bool changed = navigation_owner_ != owner || navigation_task_ != task ||
    navigation_goal_.header.frame_id != goal.header.frame_id ||
    navigation_goal_.pose != goal.pose ||
    blackboard_->get<bool>("goal_configured") != configured;
  if (navigationPending()) {
    if (changed || !configured) {
      cancelNavigation();
      // 改目标后又改回原目标，也必须在旧请求结束后重新执行。
      navigation_attempted_ = false;
    }
    if (cancel_requested_) {
      setTask("WAITING_CANCEL", "等待上一导航目标取消或结束，不发送重叠目标");
      requestCancel();
    } else {
      setTask(task == "center" ? "GO_CENTER" : "NAVIGATING",
        "任务 " + task + (goal_response_pending_ ? "：等待 Nav2 接受目标" : "：正在导航"));
    }
    return BT::NodeStatus::RUNNING;
  }
  if (changed) {
    // 只有旧目标进入终态后才能交接；同时使旧目标的迟到回调失效。
    ++goal_generation_;
    navigation_owner_ = owner;
    navigation_goal_ = goal;
    navigation_task_ = task;
    navigation_attempted_ = false;
    distance_remaining_ = -1.0;
    blackboard_->set("nav_goal", goal);
    blackboard_->set("goal_configured", configured);
    blackboard_->set("goal_reached", false);
    blackboard_->set("center_reached", false);
    blackboard_->set("navigation_state", std::string("IDLE"));
  }
  if (!configured) {
    setTask("WAITING_GOAL", "任务 " + task + "：等待行为树目标配置有效");
    return BT::NodeStatus::RUNNING;
  }
  if (blackboard_->get<bool>("goal_reached")) {
    setTask(task == "center" ? "AT_CENTER" : "AT_GOAL",
      "Nav2 确认已到达任务 " + task + " 的目标；不代表裁判系统确认占领或补给完成");
    return BT::NodeStatus::SUCCESS;
  }
  if (navigation_attempted_) {
    setTask("NAV_FAILED", "任务 " + task + " 的导航失败、被拒绝或外部取消；相同请求不自动重试");
    return BT::NodeStatus::FAILURE;
  }
  if (!nav_client_->action_server_is_ready()) {
    setTask("WAITING_NAV2", "任务 " + task + "：等待 navigate_to_pose Action 服务就绪");
    return BT::NodeStatus::RUNNING;
  }

  Navigation::Goal request;
  request.pose = goal;
  request.pose.header.stamp = now();
  // 使用 Nav2 自己的导航树；不把上层决策 XML 作为 Nav2 的 behavior_tree 参数。
  request.behavior_tree = "";
  navigation_attempted_ = true;
  goal_response_pending_ = true;
  cancel_requested_ = false;
  cancel_sent_ = false;
  distance_remaining_ = -1.0;
  const auto generation = ++goal_generation_;
  blackboard_->set("navigation_state", std::string("SENDING"));
  setTask(task == "center" ? "GO_CENTER" : "NAVIGATING", "发送任务 " + task + " 的导航目标");
  rclcpp_action::Client<Navigation>::SendGoalOptions options;
  options.goal_response_callback = [this, generation](GoalHandle::SharedPtr handle) {
    if (generation != goal_generation_) {
      if (handle && rclcpp::ok()) {
        nav_client_->async_cancel_goal(handle);
      }
      return;
    }
    goal_response_pending_ = false;
    if (!handle) {
      blackboard_->set("navigation_state", std::string(cancel_requested_ ? "CANCELED" : "REJECTED"));
      cancel_requested_ = false;
      return;
    }
    goal_handle_ = handle;
    blackboard_->set("navigation_state", std::string("RUNNING"));
    if (cancel_requested_ || !gameReady()) {
      cancelNavigation();
    }
  };
  options.feedback_callback = [this, generation](GoalHandle::SharedPtr,
    const std::shared_ptr<const Navigation::Feedback> feedback) {
    if (generation == goal_generation_ && !cancel_requested_ &&
      std::isfinite(feedback->distance_remaining))
    {
      distance_remaining_ = feedback->distance_remaining;
    }
  };
  options.result_callback = [this, generation](const GoalHandle::WrappedResult & result) {
    if (generation != goal_generation_) {
      return;
    }
    goal_handle_.reset();
    goal_response_pending_ = false;
    const bool canceled = cancel_requested_ || result.code == rclcpp_action::ResultCode::CANCELED;
    cancel_requested_ = false;
    cancel_sent_ = false;
    if (canceled) {
      blackboard_->set("navigation_state", std::string("CANCELED"));
    } else if (result.code == rclcpp_action::ResultCode::SUCCEEDED) {
      blackboard_->set("goal_reached", true);
      blackboard_->set("center_reached", navigation_task_ == "center");
      blackboard_->set("navigation_state", std::string("SUCCEEDED"));
    } else {
      blackboard_->set("navigation_state", std::string("FAILED"));
    }
  };
  try {
    nav_client_->async_send_goal(request, options);
  } catch (const std::exception &) {
    goal_response_pending_ = false;
    blackboard_->set("navigation_state", std::string("SEND_ERROR"));
  }
  return BT::NodeStatus::RUNNING;
}

void RosInterface::haltNavigation(const BT::TreeNode * owner)
{
  if (navigation_owner_ != owner) {
    return;
  }
  cancelNavigation();
  // 主动 halt 允许同一节点稍后重新进入；真实失败仍保持锁存。
  navigation_attempted_ = false;
  blackboard_->set("goal_reached", false);
  blackboard_->set("center_reached", false);
}

bool RosInterface::navigationPending() const
{
  return goal_response_pending_ || static_cast<bool>(goal_handle_);
}

void RosInterface::requestCancel()
{
  if (!goal_handle_ || cancel_sent_ || !rclcpp::ok()) {
    return;
  }
  try {
    const auto generation = goal_generation_;
    nav_client_->async_cancel_goal(goal_handle_, [this, generation](
      rclcpp_action::Client<Navigation>::CancelResponse::SharedPtr response) {
      if (generation == goal_generation_ && goal_handle_ && response->goals_canceling.empty()) {
        blackboard_->set("navigation_state", std::string("CANCEL_REJECTED"));
      }
    });
    cancel_sent_ = true;
    blackboard_->set("navigation_state", std::string("CANCELING"));
  } catch (const std::exception &) {
    blackboard_->set("navigation_state", std::string("CANCEL_ERROR"));
  }
}

void RosInterface::cancelNavigation()
{
  if (navigationPending()) {
    cancel_requested_ = true;
    blackboard_->set("navigation_state", std::string("CANCELING"));
    requestCancel();
  }
}

void RosInterface::publishStatus()
{
  const auto current = SteadyClock::now();
  if (std::chrono::duration<double>(current - last_status_publish_).count() < 0.5) {
    return;
  }
  last_status_publish_ = current;
  const bool received = blackboard_->get<bool>("game_status_received");
  const bool goal_configured = blackboard_->get<bool>("goal_configured");
  const auto nav_goal = blackboard_->get<geometry_msgs::msg::PoseStamped>("nav_goal");
  const auto game = blackboard_->get<qyg_interfaces::msg::GameStatus>("game_status");
  std::ostringstream json;
  json << std::setprecision(10) << "{\"schema_version\":1,\"task\":"
       << jsonString(blackboard_->get<std::string>("current_task"))
       << ",\"reason\":" << jsonString(blackboard_->get<std::string>("decision_reason"))
       << ",\"navigation_state\":" << jsonString(blackboard_->get<std::string>("navigation_state"))
       << ",\"action_name\":" << jsonString(action_name_)
       << ",\"nav_server_ready\":" << (nav_client_->action_server_is_ready() ? "true" : "false")
       << ",\"goal_configured\":" << (goal_configured ? "true" : "false")
       << ",\"goal_reached\":" << (blackboard_->get<bool>("goal_reached") ? "true" : "false")
       << ",\"center_reached\":" << (blackboard_->get<bool>("center_reached") ? "true" : "false")
       << ",\"goal\":";
  if (goal_configured) {
    const auto & q = nav_goal.pose.orientation;
    const double yaw = std::atan2(2.0 * (q.w * q.z + q.x * q.y),
      1.0 - 2.0 * (q.y * q.y + q.z * q.z));
    json << "{\"x\":" << nav_goal.pose.position.x << ",\"y\":" << nav_goal.pose.position.y
         << ",\"yaw_deg\":" << yaw * 180.0 / 3.14159265358979323846
         << ",\"frame_id\":" << jsonString(nav_goal.header.frame_id) << '}';
  } else {
    json << "null";
  }
  json << ",\"distance_remaining\":";
  if (distance_remaining_ >= 0.0) {
    json << distance_remaining_;
  } else {
    json << "null";
  }
  json << ",\"game_received\":" << (received ? "true" : "false") << ",\"game_age_sec\":";
  if (received) {
    json << std::chrono::duration<double>(current -
      blackboard_->get<SteadyClock::time_point>("game_status_received_at")).count();
  } else {
    json << "null";
  }
  json << ",\"game_status\":";
  if (received) {
    json << "{\"game_type\":" << static_cast<unsigned>(game.game_type)
         << ",\"game_progress\":" << static_cast<unsigned>(game.game_progress)
         << ",\"stage_remain_time\":" << game.stage_remain_time
         << ",\"sync_time_stamp\":" << jsonString(std::to_string(game.sync_time_stamp)) << '}';
  } else {
    json << "null";
  }
  json << '}';
  std_msgs::msg::String message;
  message.data = json.str();
  status_pub_->publish(message);
}
}  // namespace QygBT
