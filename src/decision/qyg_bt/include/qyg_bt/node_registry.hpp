#pragma once

#include <memory>
#include <string>
#include <vector>

#include <behaviortree_cpp_v3/bt_factory.h>

namespace QygBT
{
class RosInterface;

// 统一的 QYG 节点注册入口：BTManager 运行时与离线验证/模型导出工具共享同一套注册逻辑。
// 当 interface 为 nullptr 时，仅用于离线工厂加载验证与节点模型导出，不初始化任何 ROS 节点或通信。
void registerQygNodes(BT::BehaviorTreeFactory & factory,
  const std::shared_ptr<RosInterface> & interface);

// 导出本机 BehaviorTree.CPP v3.8.7 工厂清单的 <TreeNodesModel> XML（调用 BT::writeTreeNodesModelXML）。
std::string exportTreeNodesModelXml(const BT::BehaviorTreeFactory & factory);

// 导出结构化 JSON 节点模型清单（基于 factory.manifests() 与 writeTreeNodesModelXML）。
std::string exportNodeManifestJson(const BT::BehaviorTreeFactory & factory);

// 为离线工厂创建预填充与 RosInterface 一致的默认黑板键（不依赖 ROS 节点）。
BT::Blackboard::Ptr createOfflineVerificationBlackboard();

struct OfflineVerifyResult
{
  bool ok{false};
  bool xml_factory_ok{false};
  bool csv_checked{false};
  bool csv_ok{true};
  bool ticked{false};
  std::string main_tree_id;
  size_t node_count{0};
  size_t csv_point_count{0};
  std::vector<std::string> registered_nodes_used;
  std::vector<std::string> errors;
  std::vector<std::string> csv_errors;
  std::vector<std::string> warnings;
  std::string manifest_hash;
};

// 离线真实工厂加载验证：调用 BT::VerifyXML 与 factory.createTreeFromText，
// 绝不执行 tree.tickRoot()，绝不向 Nav2 或机器人发送任何指令。
OfflineVerifyResult verifyXmlWithFactory(
  const std::string & xml_text,
  const std::string & csv_path = "",
  const std::string & map_frame = "map");

std::string serializeVerifyResultJson(const OfflineVerifyResult & result);
}  // namespace QygBT
