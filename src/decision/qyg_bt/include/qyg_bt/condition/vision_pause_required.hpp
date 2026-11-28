#pragma once

#include <behaviortree_cpp_v3/condition_node.h>

namespace QygBT
{
// 接收暂停请求、保持已有接管；视觉曾上线后断流也要求暂停。
class VisionPauseRequired : public BT::ConditionNode
{
public:
  VisionPauseRequired(const std::string & name, const BT::NodeConfiguration & config);
  static BT::PortsList providedPorts();
  BT::NodeStatus tick() override;
};
}  // namespace QygBT
