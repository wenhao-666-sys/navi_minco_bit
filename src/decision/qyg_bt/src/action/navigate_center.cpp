#include "qyg_bt/action/navigate_center.hpp"

namespace QygBT
{
NavigateCenter::NavigateCenter(const std::string & name, const BT::NodeConfiguration & config,
  const std::shared_ptr<RosInterface> & interface)
: BT::StatefulActionNode(name, config), interface_(interface) {}

BT::NodeStatus NavigateCenter::onStart() { return interface_->navigateCenter(); }
BT::NodeStatus NavigateCenter::onRunning() { return interface_->navigateCenter(); }
void NavigateCenter::onHalted() { interface_->cancelNavigation(); }
}  // namespace QygBT
