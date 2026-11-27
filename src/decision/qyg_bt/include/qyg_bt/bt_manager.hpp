#pragma once

#include <memory>

#include <behaviortree_cpp_v3/bt_factory.h>

namespace QygBT
{
class RosInterface;

// 只管理节点注册与行为树；调度和 ROS 退出顺序由 main 保持。
class BTManager
{
public:
  BTManager(const BT::Blackboard::Ptr & blackboard,
    const std::shared_ptr<RosInterface> & interface);

  void tick();
  void halt();

private:
  // 工厂先构造、后销毁，覆盖树及其节点的生命周期。
  BT::BehaviorTreeFactory factory_;
  BT::Tree tree_;
};
}  // namespace QygBT
