#pragma once

#include <memory>
#include <behaviortree_cpp_v3/action_node.h>
#include "qyg_bt/ros_interface.hpp"

namespace QygBT
{
class PauseNavigationForVision : public BT::StatefulActionNode
{
public:
  PauseNavigationForVision(const std::string & name, const BT::NodeConfiguration & config,
    const std::shared_ptr<RosInterface> & interface);
  static BT::PortsList providedPorts();
  BT::NodeStatus onStart() override;
  BT::NodeStatus onRunning() override;
  // 补给接管时释放实际暂停，但保留待确认请求；新一轮由比赛回调清除。
  void onHalted() override;

private:
  BT::NodeStatus tickPause();
  std::shared_ptr<RosInterface> interface_;
};
}  // namespace QygBT
