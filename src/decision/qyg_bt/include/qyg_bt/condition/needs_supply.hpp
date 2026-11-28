#pragma once

#include <behaviortree_cpp_v3/condition_node.h>

namespace QygBT
{
// 低于100触发补给，严格超过300时清除；由上层先检查输入有效性。
class NeedsSupply : public BT::ConditionNode
{
public:
  NeedsSupply(const std::string & name, const BT::NodeConfiguration & config);
  static BT::PortsList providedPorts() { return {}; }
  BT::NodeStatus tick() override;
};
}  // namespace QygBT
