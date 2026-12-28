#pragma once

#include <chrono>
#include <cstdint>
#include <memory>
#include <string>

#include <behaviortree_cpp_v3/blackboard.h>
#include <behaviortree_cpp_v3/basic_types.h>
#include <geometry_msgs/msg/pose_stamped.hpp>
#include <nav2_msgs/action/navigate_to_pose.hpp>
#include <qyg_interfaces/msg/game_status.hpp>
#include <qyg_interfaces/msg/robot_status.hpp>
#include <rclcpp/rclcpp.hpp>
#include <rclcpp_action/rclcpp_action.hpp>
#include <rm_interfaces/msg/gimbal_cmd.hpp>
#include <std_msgs/msg/string.hpp>

namespace BT { class TreeNode; }

namespace QygBT
{
class RosInterface : public rclcpp::Node
{
public:
  using Navigation = nav2_msgs::action::NavigateToPose;
  using GoalHandle = rclcpp_action::ClientGoalHandle<Navigation>;
  using SteadyClock = std::chrono::steady_clock;

  explicit RosInterface(const BT::Blackboard::Ptr & blackboard);
  bool gameReady();
  bool robotHealthReady();
  void reportSupplyStatus(bool failed);
  void reportVisionPause(bool stale, bool target_valid);
  BT::NodeStatus navigateToGoal(geometry_msgs::msg::PoseStamped goal,
    const BT::TreeNode * owner, const std::string & task, bool configured);
  void haltNavigation(const BT::TreeNode * owner);
  void cancelNavigation();
  bool navigationPending() const;
  void publishStatus();

private:
  void setTask(const std::string & task, const std::string & reason);
  void requestCancel();
  BT::Blackboard::Ptr blackboard_;
  rclcpp::Subscription<qyg_interfaces::msg::GameStatus>::SharedPtr game_sub_;
  rclcpp::Subscription<qyg_interfaces::msg::RobotStatus>::SharedPtr robot_status_sub_;
  rclcpp::Subscription<rm_interfaces::msg::GimbalCmd>::SharedPtr vision_sub_;
  rclcpp::Publisher<std_msgs::msg::String>::SharedPtr status_pub_;
  rclcpp_action::Client<Navigation>::SharedPtr nav_client_;
  GoalHandle::SharedPtr goal_handle_;
  std::string action_name_;
  std::string input_source_;
  double game_timeout_sec_;
  double robot_timeout_sec_;
  double vision_timeout_sec_;
  int expected_game_type_;
  bool goal_response_pending_{false};
  bool cancel_requested_{false};
  bool cancel_sent_{false};
  bool navigation_attempted_{false};
  // 只有当前拥有者能 halt 自己的目标；实际取消完成前不交接目标。
  const BT::TreeNode * navigation_owner_{nullptr};
  geometry_msgs::msg::PoseStamped navigation_goal_;
  std::string navigation_task_;
  uint64_t goal_generation_{0};
  double distance_remaining_{-1.0};
  SteadyClock::time_point last_status_publish_{};
};
}  // namespace QygBT
