#include "qyg_bt/bt_manager.hpp"

#include <ament_index_cpp/get_package_share_directory.hpp>

#include "qyg_bt/action/navigate_to_goal.hpp"
#include "qyg_bt/action/pause_navigation_for_vision.hpp"
#include "qyg_bt/decorator/patrol_points.hpp"
#include "qyg_bt/condition/game_ready.hpp"
#include "qyg_bt/condition/has_valid_target.hpp"
#include "qyg_bt/condition/needs_supply.hpp"
#include "qyg_bt/condition/robot_health_ready.hpp"
#include "qyg_bt/condition/vision_pause_required.hpp"
#include "qyg_bt/ros_interface.hpp"

namespace QygBT
{
BTManager::BTManager(const BT::Blackboard::Ptr & blackboard,
  const std::shared_ptr<RosInterface> & interface)
{
  factory_.registerNodeType<HasValidTarget>("HasValidTarget");
  factory_.registerNodeType<VisionPauseRequired>("VisionPauseRequired");
  factory_.registerBuilder<PauseNavigationForVision>("PauseNavigationForVision",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<PauseNavigationForVision>(name, config, interface);
    });
  factory_.registerBuilder<RobotHealthReady>("RobotHealthReady",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<RobotHealthReady>(name, config, interface);
    });
  factory_.registerNodeType<NeedsSupply>("NeedsSupply");
  factory_.registerBuilder<GameReady>("GameReady",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<GameReady>(name, config, interface);
    });
  const BT::NodeBuilder navigation_builder =
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<NavigateToGoal>(name, config, interface);
    };
  factory_.registerBuilder<NavigateToGoal>("NavigateToGoal", navigation_builder);
  factory_.registerBuilder<PatrolPoints>("PatrolPoints",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<PatrolPoints>(name, config, interface);
    });
  // 兼容旧 XML 的 NavigateCenter 名称，仍复用同一份动作实现。
  auto center_ports = NavigateToGoal::providedPorts();
  center_ports.at("goal").setDefaultValue("{center_goal}");
  center_ports.at("goal_configured").setDefaultValue("{center_goal_configured}");
  center_ports.at("task").setDefaultValue("center");
  factory_.registerBuilder(BT::CreateManifest<NavigateToGoal>("NavigateCenter", center_ports),
    navigation_builder);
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
