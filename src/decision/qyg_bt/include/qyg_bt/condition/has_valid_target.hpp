#pragma once

#include <behaviortree_cpp_v3/condition_node.h>

namespace QygBT
{
// 只判断视觉目标状态，不写黑板、不执行停车或导航。
class HasValidTarget : public BT::ConditionNode
{
public:
  HasValidTarget(const std::string & name, const BT::NodeConfiguration & config);
  static BT::PortsList providedPorts();
  BT::NodeStatus tick() override;
};
}  // namespace QygBT
