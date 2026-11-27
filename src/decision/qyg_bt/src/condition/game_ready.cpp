#include "qyg_bt/condition/game_ready.hpp"

namespace QygBT
{
GameReady::GameReady(const std::string & name, const BT::NodeConfiguration & config,
  const std::shared_ptr<RosInterface> & interface)
: BT::ConditionNode(name, config), interface_(interface) {}

BT::NodeStatus GameReady::tick()
{
  return interface_->gameReady() ? BT::NodeStatus::SUCCESS : BT::NodeStatus::FAILURE;
}
}  // namespace QygBT
