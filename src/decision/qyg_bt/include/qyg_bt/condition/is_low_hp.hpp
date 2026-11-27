#pragma once

#include <behaviortree_cpp_v3/condition_node.h>

namespace QygBT
{
// 只判断最近一次收到的本机血量，不执行补给、停车或导航。
class IsLowHp : public BT::ConditionNode
{
public:
  IsLowHp(const std::string & name, const BT::NodeConfiguration & config);
  static BT::PortsList providedPorts() { return {}; }
  BT::NodeStatus tick() override;
};
}  // namespace QygBT
