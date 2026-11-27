#include "qyg_bt/bt_manager.hpp"

#include <ament_index_cpp/get_package_share_directory.hpp>

#include "qyg_bt/action/navigate_center.hpp"
#include "qyg_bt/condition/game_ready.hpp"
#include "qyg_bt/condition/has_valid_target.hpp"
#include "qyg_bt/condition/is_low_hp.hpp"
#include "qyg_bt/ros_interface.hpp"

namespace QygBT
{
BTManager::BTManager(const BT::Blackboard::Ptr & blackboard,
  const std::shared_ptr<RosInterface> & interface)
{
  factory_.registerNodeType<HasValidTarget>("HasValidTarget");
  factory_.registerNodeType<IsLowHp>("IsLowHp");
  factory_.registerBuilder<GameReady>("GameReady",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<GameReady>(name, config, interface);
    });
  factory_.registerBuilder<NavigateCenter>("NavigateCenter",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<NavigateCenter>(name, config, interface);
    });
  const auto tree_path = interface->declare_parameter<std::string>("tree_xml",
    ament_index_cpp::get_package_share_directory("qyg_bt") + "/tree/center.xml");
  tree_ = factory_.createTreeFromFile(tree_path, blackboard);
}

void BTManager::tick()
{
  tree_.tickRoot();
}

void BTManager::halt()
{
  tree_.haltTree();
}
}  // namespace QygBT
