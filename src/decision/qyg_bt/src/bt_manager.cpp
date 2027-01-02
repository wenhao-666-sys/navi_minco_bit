#include "qyg_bt/bt_manager.hpp"

#include <filesystem>
#include <stdexcept>

#include <ament_index_cpp/get_package_share_directory.hpp>

#include "qyg_bt/node_registry.hpp"
#include "qyg_bt/ros_interface.hpp"

namespace QygBT
{
BTManager::BTManager(const BT::Blackboard::Ptr & blackboard,
  const std::shared_ptr<RosInterface> & interface)
{
  registerQygNodes(factory_, interface);
  const auto default_tree = ament_index_cpp::get_package_share_directory("qyg_bt") + "/tree/center.xml";
  const auto tree_path = interface->declare_parameter<std::string>("tree_xml", default_tree);
  if (tree_path.empty()) {
    throw std::runtime_error("tree_xml 参数为空，拒绝静默回退到默认行为树");
  }
  std::filesystem::path resolved(tree_path);
  // 统一路径基准（与 patrol_csv 一致）：绝对路径直接使用，相对路径固定以包 share 目录为基准，不依赖当前工作目录。
  if (resolved.is_relative()) {
    for (const auto & part : resolved) {
      if (part == "..") {
        throw std::runtime_error("相对 tree_xml 路径不允许包含上级目录跳转 (..): " + tree_path);
      }
    }
    resolved = std::filesystem::path(ament_index_cpp::get_package_share_directory("qyg_bt")) / resolved;
  }
  if (!std::filesystem::is_regular_file(resolved)) {
    throw std::runtime_error("行为树 XML 文件不存在（拒绝静默回退）: " + resolved.string());
  }
  tree_ = factory_.createTreeFromFile(resolved.string(), blackboard);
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
