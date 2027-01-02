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
  input_source_ = declare_parameter<std::string>("input_source", "web");
  if (input_source_ != "web" && input_source_ != "referee") {
    throw std::invalid_argument("input_source必须为web或referee");
  }
  action_name_ = declare_parameter<std::string>("navigate_action", "navigate_to_pose");
  game_timeout_sec_ = declare_parameter<double>("game_timeout_sec", 3.0);
  robot_timeout_sec_ = declare_parameter<double>("robot_timeout_sec", 1.0);
  vision_timeout_sec_ = declare_parameter<double>("vision_timeout_sec", 0.2);
  const double vision_lost_delay = declare_parameter<double>("vision_lost_delay_sec", 1.0);
  expected_game_type_ = declare_parameter<int>("expected_game_type", 4);
  if (expected_game_type_ < 1 || expected_game_type_ > 5) {
    throw std::invalid_argument("expected_game_type必须是通信协议定义的1至5");
  }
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
  const bool supply_configured = declare_parameter<bool>("supply_goal_configured", false);
  geometry_msgs::msg::PoseStamped supply_goal;
  supply_goal.header.frame_id = center_goal.header.frame_id;
  supply_goal.pose.position.x = declare_parameter<double>("supply_x", 0.0);
  supply_goal.pose.position.y = declare_parameter<double>("supply_y", 0.0);
  const auto supply_yaw = declare_parameter<double>("supply_yaw_deg", 0.0);
  if (!std::isfinite(robot_timeout_sec_) || robot_timeout_sec_ <= 0.0 ||
    !std::isfinite(vision_timeout_sec_) || vision_timeout_sec_ <= 0.0 ||
    !std::isfinite(vision_lost_delay) || vision_lost_delay <= 0.0 ||
    !std::isfinite(supply_goal.pose.position.x) || !std::isfinite(supply_goal.pose.position.y) ||
    !std::isfinite(supply_yaw))
  {
    throw std::invalid_argument("补给目标、血量或视觉消息时效参数无效");
  }
  const double supply_half_yaw = supply_yaw * 3.14159265358979323846 / 360.0;
  supply_goal.pose.orientation.z = std::sin(supply_half_yaw);
  supply_goal.pose.orientation.w = std::cos(supply_half_yaw);
  blackboard_->set("game_status", qyg_interfaces::msg::GameStatus{});
  blackboard_->set("game_status_received", false);
  blackboard_->set("match_generation", uint64_t{0});
  blackboard_->set("game_status_received_at", SteadyClock::time_point{});
  blackboard_->set("robot_status", qyg_interfaces::msg::RobotStatus{});
  blackboard_->set("robot_status_received", false);
  blackboard_->set("robot_status_received_at", SteadyClock::time_point{});
  blackboard_->set("target_valid", false);
  blackboard_->set("vision_received", false);
  blackboard_->set("vision_received_at", SteadyClock::time_point{});
  blackboard_->set("vision_false_since", SteadyClock::time_point{});
  blackboard_->set("vision_pause_active", false);
  blackboard_->set("vision_pause_requested", false);
  blackboard_->set("vision_timeout_sec", vision_timeout_sec_);
  blackboard_->set("vision_lost_delay_sec", vision_lost_delay);
  // 固定任务目标与当前执行目标分开，其他导航不能覆盖中心点输入。
  blackboard_->set("center_goal", center_goal);
  blackboard_->set("center_goal_configured", goal_configured);
  blackboard_->set("supply_goal", supply_goal);
  blackboard_->set("supply_goal_configured", supply_configured);
  blackboard_->set("supply_required", false);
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
      const auto previous = blackboard_->get<qyg_interfaces::msg::GameStatus>("game_status");
      if (msg->game_type == expected_game_type_ &&
        msg->game_progress == qyg_interfaces::msg::GameStatus::RUNNING &&
        msg->stage_remain_time > 0 &&
        (!blackboard_->get<bool>("game_status_received") ||
        previous.game_progress != qyg_interfaces::msg::GameStatus::RUNNING ||
        previous.game_type != expected_game_type_))
      {
        blackboard_->set("match_generation", blackboard_->get<uint64_t>("match_generation") + 1);
      }
      blackboard_->set("game_status", *msg);
      blackboard_->set("game_status_received", true);
      blackboard_->set("game_status_received_at", SteadyClock::now());
      if (msg->game_progress != qyg_interfaces::msg::GameStatus::RUNNING ||
        msg->game_type != expected_game_type_ || msg->stage_remain_time == 0)
      {
        cancelNavigation();
      }
      // 非比赛阶段重置本轮完成/失败锁存；取消中的旧目标仍必须等到终态。
      if (msg->game_progress != qyg_interfaces::msg::GameStatus::RUNNING) {
        blackboard_->set("vision_pause_active", false);
        blackboard_->set("vision_pause_requested", false);
        blackboard_->set("vision_false_since", SteadyClock::time_point{});
        blackboard_->set("supply_required", false);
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
      blackboard_->set("robot_status_received_at", SteadyClock::now());
    });
  // 只记录视觉状态和连续 false 时间；不在高频回调中取消/发送导航。
  vision_sub_ = create_subscription<rm_interfaces::msg::GimbalCmd>(
    "/armor_solver/cmd_gimbal", rclcpp::SensorDataQoS(),
    [this](rm_interfaces::msg::GimbalCmd::ConstSharedPtr msg) {
      const auto received_at = SteadyClock::now();
      const double gap = std::chrono::duration<double>(received_at -
        blackboard_->get<SteadyClock::time_point>("vision_received_at")).count();
      if (msg->reference_valid) {
        // 锁存瞬时有效目标，避免 true/false 在两个决策 tick 间切换而漏掉暂停。
        blackboard_->set("vision_pause_requested", true);
        blackboard_->set("vision_false_since", SteadyClock::time_point{});
      } else if (!blackboard_->get<bool>("vision_received") ||
        blackboard_->get<bool>("target_valid") || gap < 0.0 || gap > vision_timeout_sec_ ||
        blackboard_->get<SteadyClock::time_point>("vision_false_since") == SteadyClock::time_point{})
      {
        blackboard_->set("vision_false_since", received_at);
      }
      blackboard_->set("target_valid", msg->reference_valid);
      blackboard_->set("vision_received", true);
      blackboard_->set("vision_received_at", received_at);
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
  if (game.game_type != expected_game_type_ || game.game_progress > 5) {
    setTask("WAITING_GAME", "等待有效比赛状态：game_type=" +
      std::to_string(expected_game_type_) + "，阶段为0-5");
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

bool RosInterface::robotHealthReady()
{
  if (!blackboard_->get<bool>("robot_status_received")) {
    setTask("WAITING_ROBOT", "等待本机血量消息 RobotStatus");
    return false;
  }
  const double age = std::chrono::duration<double>(SteadyClock::now() -
    blackboard_->get<SteadyClock::time_point>("robot_status_received_at")).count();
  if (age < 0.0 || age > robot_timeout_sec_) {
    setTask("WAITING_ROBOT", "本机血量消息已超时，暂停导航并等待新鲜数据");
    return false;
  }
  const auto robot = blackboard_->get<qyg_interfaces::msg::RobotStatus>("robot_status");
  if (robot.maximum_hp == 0 || robot.current_hp > robot.maximum_hp) {
    setTask("WAITING_ROBOT", "血量数据无效：需要有效血量上限且当前血量不超过上限");
    return false;
  }
  if (robot.current_hp == 0) {
    setTask("DEAD", "本机血量为0，取消普通导航并等待存活状态");
    return false;
  }
  return true;
}

void RosInterface::reportSupplyStatus(bool failed)
{
  if (failed) {
    setTask("SUPPLY_NAV_FAILED", "补给导航失败，保持补给任务并报告；不回退到中心点导航");
  } else {
    const auto robot = blackboard_->get<qyg_interfaces::msg::RobotStatus>("robot_status");
    setTask("WAITING_RECOVERY", "已到达补给目标，等待血量严格超过300：" +
      std::to_string(robot.current_hp) + "/" + std::to_string(robot.maximum_hp) +
      "；尚未接入RFID入区确认");
  }
}

void RosInterface::reportVisionPause(bool stale, bool target_valid)
{
  if (navigationPending()) {
    setTask("VISION_WAIT_CANCEL", "视觉暂停：等待自身导航目标取消或结束");
  } else if (stale) {
    setTask("VISION_TIMEOUT", "视觉消息缺失或超时，保持导航暂停，等待连续新鲜无目标确认");
  } else if (target_valid) {
    setTask("VISION_HOLD", "视觉目标有效，保持导航暂停；导航终态不代表已确认底盘停稳");
  } else {
    setTask("VISION_LOST_WAIT", "持续收到无目标状态，等待丢失确认时间后恢复任务");
  }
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
  // 视觉暂停不重置已经结束的请求，避免到点后反复重发或把失败当成可自动重试。
  if (blackboard_->get<bool>("vision_pause_active") && !navigationPending()) {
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
  std::string tree_xml;
  get_parameter("tree_xml", tree_xml);
  json << std::setprecision(10) << "{\"schema_version\":1,\"task\":"
       << jsonString(blackboard_->get<std::string>("current_task"))
       << ",\"tree_xml\":" << jsonString(tree_xml)
       << ",\"input_source\":" << jsonString(input_source_)
       << ",\"game_topic\":" << jsonString(game_sub_->get_topic_name())
       << ",\"robot_topic\":" << jsonString(robot_status_sub_->get_topic_name())
       << ",\"vision_topic\":" << jsonString(vision_sub_->get_topic_name())
       << ",\"expected_game_type\":" << expected_game_type_
       << ",\"game_timeout_sec\":" << game_timeout_sec_
       << ",\"robot_timeout_sec\":" << robot_timeout_sec_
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
  const bool robot_received = blackboard_->get<bool>("robot_status_received");
  json << ",\"robot_received\":" << (robot_received ? "true" : "false")
       << ",\"robot_age_sec\":";
  if (robot_received) {
    json << std::chrono::duration<double>(current -
      blackboard_->get<SteadyClock::time_point>("robot_status_received_at")).count();
  } else {
    json << "null";
  }
  json << ",\"robot_status\":";
  if (robot_received) {
    const auto robot = blackboard_->get<qyg_interfaces::msg::RobotStatus>("robot_status");
    json << "{\"robot_id\":" << static_cast<unsigned>(robot.robot_id)
         << ",\"robot_level\":" << static_cast<unsigned>(robot.robot_level)
         << ",\"current_hp\":" << robot.current_hp << ",\"maximum_hp\":" << robot.maximum_hp
         << ",\"shooter_barrel_cooling_value\":" << robot.shooter_barrel_cooling_value
         << ",\"shooter_barrel_heat_limit\":" << robot.shooter_barrel_heat_limit
         << ",\"chassis_power_limit\":" << robot.chassis_power_limit
         << ",\"bullet_speed_limit\":";
    if (std::isfinite(robot.bullet_speed_limit)) {
      json << robot.bullet_speed_limit;
    } else {
      json << "null";
    }
    json << ",\"chassis_power_enabled\":" << (robot.chassis_power_enabled ? "true" : "false")
         << ",\"gimbal_power_enabled\":" << (robot.gimbal_power_enabled ? "true" : "false")
         << ",\"shooter_power_enabled\":" << (robot.shooter_power_enabled ? "true" : "false") << '}';
  } else {
    json << "null";
  }
  const bool vision_received = blackboard_->get<bool>("vision_received");
  json << ",\"vision_received\":" << (vision_received ? "true" : "false")
       << ",\"vision_valid\":" << (blackboard_->get<bool>("target_valid") ? "true" : "false")
       << ",\"vision_pause_active\":" << (blackboard_->get<bool>("vision_pause_active") ? "true" : "false")
       << ",\"vision_timeout_sec\":" << vision_timeout_sec_ << ",\"vision_age_sec\":";
  if (vision_received) {
    json << std::chrono::duration<double>(current -
      blackboard_->get<SteadyClock::time_point>("vision_received_at")).count();
  } else {
    json << "null";
  }
  int count = 0;
  const bool has_patrol = blackboard_->get<int>("patrol_count", count);
  json << ",\"has_patrol\":" << (has_patrol ? "true" : "false")
       << ",\"patrol\":";
  if (has_patrol) {
    json << "{\"csv_path\":" << jsonString(blackboard_->get<std::string>("patrol_csv_path"))
         << ",\"count\":" << count << ",\"current_point\":";
    if (count > 0) {
      json << blackboard_->get<int>("patrol_index") + 1;
    } else {
      json << "null";
    }
    json << ",\"loaded\":" << (count > 0 ? "true" : "false")
         << ",\"waiting\":" << (blackboard_->get<bool>("patrol_waiting") ? "true" : "false")
         << ",\"wait_remaining_sec\":" << blackboard_->get<double>("patrol_wait_remaining_sec")
         << ",\"load_error\":" << jsonString(blackboard_->get<std::string>("patrol_load_error")) << '}';
  } else {
    json << "null";
  }
  json << '}';
  std_msgs::msg::String message;
  message.data = json.str();
  status_pub_->publish(message);
}
}  // namespace QygBT
