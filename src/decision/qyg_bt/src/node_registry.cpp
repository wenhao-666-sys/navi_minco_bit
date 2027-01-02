#include "qyg_bt/node_registry.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <unordered_map>

#include <behaviortree_cpp_v3/control_node.h>
#include <behaviortree_cpp_v3/decorator_node.h>
#include <behaviortree_cpp_v3/xml_parsing.h>
#include <geometry_msgs/msg/pose_stamped.hpp>
#include <qyg_interfaces/msg/game_status.hpp>
#include <qyg_interfaces/msg/robot_status.hpp>

#include "qyg_bt/action/navigate_to_goal.hpp"
#include "qyg_bt/action/pause_navigation_for_vision.hpp"
#include "qyg_bt/condition/game_ready.hpp"
#include "qyg_bt/condition/has_valid_target.hpp"
#include "qyg_bt/condition/needs_supply.hpp"
#include "qyg_bt/condition/robot_health_ready.hpp"
#include "qyg_bt/condition/vision_pause_required.hpp"
#include "qyg_bt/decorator/patrol_points.hpp"
#include "qyg_bt/ros_interface.hpp"
#include "qyg_bt/utils/patrol_csv.hpp"

namespace QygBT
{
namespace
{
constexpr size_t kMaxXmlBytes = 256 * 1024;

// 仅用于 interface==nullptr 的离线工厂创建验证；复用 PatrolPoints::providedPorts()，不触碰 ROS 参数或执行 tick。
class OfflinePatrolPointsVerifier : public BT::DecoratorNode
{
public:
  OfflinePatrolPointsVerifier(const std::string & name, const BT::NodeConfiguration & config)
  : BT::DecoratorNode(name, config) {}

  static BT::PortsList providedPorts()
  {
    return PatrolPoints::providedPorts();
  }

  BT::NodeStatus tick() override
  {
    throw BT::RuntimeError("OfflinePatrolPointsVerifier 禁止在离线验证中执行 tick");
  }
};

std::string jsonEscape(const std::string & value)
{
  std::ostringstream out;
  out << '"';
  for (unsigned char c : value) {
    if (c == '"' || c == '\\') {
      out << '\\' << static_cast<char>(c);
    } else if (c == '\b') {
      out << "\\b";
    } else if (c == '\f') {
      out << "\\f";
    } else if (c == '\n') {
      out << "\\n";
    } else if (c == '\r') {
      out << "\\r";
    } else if (c == '\t') {
      out << "\\t";
    } else if (c < 0x20) {
      out << "\\u" << std::hex << std::setw(4) << std::setfill('0') << static_cast<int>(c)
          << std::dec;
    } else {
      out << static_cast<char>(c);
    }
  }
  out << '"';
  return out.str();
}

std::string nodeTypeToString(BT::NodeType type)
{
  switch (type) {
    case BT::NodeType::ACTION: return "Action";
    case BT::NodeType::CONDITION: return "Condition";
    case BT::NodeType::CONTROL: return "Control";
    case BT::NodeType::DECORATOR: return "Decorator";
    case BT::NodeType::SUBTREE: return "SubTree";
    default: return "Undefined";
  }
}

std::string portDirectionToString(BT::PortDirection dir)
{
  switch (dir) {
    case BT::PortDirection::INPUT: return "in";
    case BT::PortDirection::OUTPUT: return "out";
    case BT::PortDirection::INOUT: return "inout";
    default: return "in";
  }
}

std::string normalizeShortType(const std::string & raw_type)
{
  if (raw_type.find("PoseStamped") != std::string::npos) {
    return "PoseStamped";
  }
  if (raw_type == "bool") {
    return "bool";
  }
  if (raw_type == "double" || raw_type == "float") {
    return "double";
  }
  if (raw_type.find("string") != std::string::npos) {
    return "string";
  }
  if (raw_type == "int" || raw_type == "int32_t" || raw_type == "int64_t" ||
    raw_type == "unsigned int" || raw_type == "uint32_t")
  {
    return "int";
  }
  return raw_type.empty() ? "any" : raw_type;
}

std::string normalizeDefaultString(const std::string & short_type, const std::string & raw_default)
{
  if (short_type == "bool") {
    if (raw_default == "1") return "true";
    if (raw_default == "0") return "false";
  }
  return raw_default;
}

// 明确适配 ROS 2 Humble 的 behaviortree_cpp_v3 3.8.7 PortInfo 接口（禁止使用 v4 接口）。
std::string extractPortDefaultString(const BT::PortInfo & info)
{
  return info.defaultValue();
}

std::string extractPortTypeName(const BT::PortInfo & info)
{
  if (info.type() == nullptr) {
    return "";
  }
  return BT::demangle(info.type());
}

// FNV-1a 64-bit 指纹，用于 Web 端快速比对当前 C++ 工厂节点模型版本。
std::string computeFnv1aHex(const std::string & data)
{
  uint64_t hash = 14695981039346656037ULL;
  for (unsigned char c : data) {
    hash ^= static_cast<uint64_t>(c);
    hash *= 1099511628211ULL;
  }
  std::ostringstream out;
  out << std::hex << std::setw(16) << std::setfill('0') << hash;
  return out.str();
}

bool containsCaseInsensitive(const std::string & text, const std::string & needle)
{
  auto it = std::search(
    text.begin(), text.end(), needle.begin(), needle.end(),
    [](char a, char b) {
      return std::tolower(static_cast<unsigned char>(a)) ==
             std::tolower(static_cast<unsigned char>(b));
    });
  return it != text.end();
}

bool isBlackboardRef(const std::string & value, std::string & key_out)
{
  if (value.size() >= 3 && value.front() == '{' && value.back() == '}') {
    key_out = value.substr(1, value.size() - 2);
    return !key_out.empty();
  }
  return false;
}

bool isPositiveFiniteDoubleLiteral(const std::string & raw)
{
  if (raw.empty()) return false;
  try {
    size_t used = 0;
    const double val = std::stod(raw, &used);
    return used == raw.size() && std::isfinite(val) && val > 0.0;
  } catch (const std::exception &) {
    return false;
  }
}

std::string buildManifestCanonicalSignature(const BT::BehaviorTreeFactory & factory)
{
  std::map<std::string, BT::TreeNodeManifest> ordered(
    factory.manifests().begin(), factory.manifests().end());
  const auto & builtins = factory.builtinNodes();
  std::ostringstream sig;
  for (const auto & [id, manifest] : ordered) {
    const bool is_builtin = builtins.count(id) > 0;
    if (is_builtin && id != "ReactiveSequence" && id != "ReactiveFallback" && id != "Fallback") {
      continue;
    }
    sig << id << "|" << nodeTypeToString(manifest.type) << "|";
    std::map<std::string, BT::PortInfo> ordered_ports(
      manifest.ports.begin(), manifest.ports.end());
    for (const auto & [pname, pinfo] : ordered_ports) {
      const std::string stype = normalizeShortType(extractPortTypeName(pinfo));
      sig << pname << ":" << portDirectionToString(pinfo.direction())
          << ":" << stype
          << ":" << normalizeDefaultString(stype, extractPortDefaultString(pinfo)) << ";";
    }
    sig << "\n";
  }
  return computeFnv1aHex(sig.str());
}

std::set<std::string> initialRuntimeBlackboardKeys()
{
  return {
    "game_status",
    "game_status_received",
    "match_generation",
    "game_status_received_at",
    "robot_status",
    "robot_status_received",
    "robot_status_received_at",
    "target_valid",
    "vision_received",
    "vision_received_at",
    "vision_false_since",
    "vision_pause_active",
    "vision_pause_requested",
    "vision_timeout_sec",
    "vision_lost_delay_sec",
    "center_goal",
    "center_goal_configured",
    "supply_goal",
    "supply_goal_configured",
    "supply_required",
    "nav_goal",
    "goal_configured",
    "goal_reached",
    "center_reached",
    "navigation_state",
    "current_task",
    "decision_reason",
  };
}

// 按树执行顺序与作用域递归核对端口、必填项、黑板键可用性及 PatrolPoints 约束。
void verifyTreeNodeScoped(
  const BT::TreeNode * node,
  const std::unordered_map<std::string, BT::TreeNodeManifest> & manifests,
  std::set<std::string> available_keys,
  std::set<std::string> & used_types,
  int & patrol_count,
  std::vector<std::string> & errors)
{
  if (!node) return;
  const std::string & reg_id = node->registrationName();
  used_types.insert(reg_id);
  const auto m_it = manifests.find(reg_id);
  if (m_it == manifests.end()) {
    errors.push_back("检测到未在当前工厂注册的节点：" + reg_id);
    return;
  }

  const auto & cfg = node->config();
  const auto & manifest = m_it->second;

  // 1) 检查未声明端口与必填无默认端口（HasValidTarget / VisionPauseRequired / PauseNavigationForVision / NavigateToGoal / PatrolPoints）
  for (const auto & [pname, pinfo] : manifest.ports) {
    const bool has_default = !extractPortDefaultString(pinfo).empty();
    const std::string short_type = normalizeShortType(extractPortTypeName(pinfo));
    if (pinfo.direction() == BT::PortDirection::INPUT) {
      const auto in_it = cfg.input_ports.find(pname);
      const bool provided = (in_it != cfg.input_ports.end() && !in_it->second.empty());
      if (!provided && !has_default) {
        errors.push_back("节点 " + reg_id + " 缺少必填输入端口：" + pname);
      }
      if (provided) {
        std::string bb_key;
        if (isBlackboardRef(in_it->second, bb_key)) {
          if (available_keys.find(bb_key) == available_keys.end()) {
            errors.push_back("节点 " + reg_id + " 端口 " + pname + " 引用的黑板键 {" + bb_key +
              "} 在当前执行作用域/顺序中尚未写入或未初始化");
          }
        } else if (short_type == "PoseStamped") {
          errors.push_back("节点 " + reg_id + " 的 PoseStamped 端口 " + pname + " 必须绑定黑板键 {key}");
        } else if ((pname == "timeout_sec" || pname == "lost_delay_sec") &&
          !isPositiveFiniteDoubleLiteral(in_it->second))
        {
          errors.push_back("节点 " + reg_id + " 端口 " + pname + " 必须为有限正数或有效黑板键");
        }
      }
    } else if (pinfo.direction() == BT::PortDirection::OUTPUT) {
      const auto out_it = cfg.output_ports.find(pname);
      const bool provided = (out_it != cfg.output_ports.end() && !out_it->second.empty());
      if (!provided && !has_default) {
        errors.push_back("节点 " + reg_id + " 缺少必填输出端口：" + pname);
      }
    }
  }

  for (const auto & [pname, _] : cfg.input_ports) {
    if (manifest.ports.find(pname) == manifest.ports.end()) {
      errors.push_back("节点 " + reg_id + " 包含未声明输入端口：" + pname);
    }
  }

  std::set<std::string> emitted_keys;
  for (const auto & [pname, pval] : cfg.output_ports) {
    if (manifest.ports.find(pname) == manifest.ports.end()) {
      errors.push_back("节点 " + reg_id + " 包含未声明输出端口：" + pname);
      continue;
    }
    std::string bb_key;
    if (!isBlackboardRef(pval, bb_key)) {
      errors.push_back("节点 " + reg_id + " 输出端口 " + pname + " 必须绑定黑板键 {key}");
    } else {
      emitted_keys.insert(bb_key);
    }
  }

  // 2) PatrolPoints 专属结构与端口匹配约束
  if (reg_id == "PatrolPoints") {
    ++patrol_count;
    const auto * deco = dynamic_cast<const BT::DecoratorNode *>(node);
    const BT::TreeNode * child = deco ? deco->child() : nullptr;
    if (!child || child->registrationName() != "NavigateToGoal") {
      errors.push_back("PatrolPoints 的唯一子节点必须是 NavigateToGoal");
    } else {
      const auto & child_in = child->config().input_ports;
      for (const std::string & port : {"goal", "goal_configured", "task"}) {
        const auto out_it = cfg.output_ports.find(port);
        const auto in_it = child_in.find(port);
        if (out_it == cfg.output_ports.end() || out_it->second.empty()) {
          errors.push_back("PatrolPoints 缺少必填输出端口：" + port);
        } else if (in_it == child_in.end() || in_it->second != out_it->second) {
          errors.push_back("PatrolPoints 输出端口 " + port + " 与子 NavigateToGoal 输入不匹配");
        }
      }
      const auto kr_it = child_in.find("keep_running");
      if (kr_it != child_in.end() && !kr_it->second.empty() && kr_it->second != "false") {
        errors.push_back(
          "PatrolPoints 下的 NavigateToGoal 必须设置 keep_running=\"false\"（禁止 true 或黑板绕过）");
      }
    }
  }

  // 3) 递归检查子节点并传递作用域（Decorator 的输出仅对其子作用域可见；Fallback 分支间不共享同级输出）
  if (const auto * deco = dynamic_cast<const BT::DecoratorNode *>(node)) {
    std::set<std::string> child_keys = available_keys;
    child_keys.insert(emitted_keys.begin(), emitted_keys.end());
    verifyTreeNodeScoped(deco->child(), manifests, child_keys, used_types, patrol_count, errors);
  } else if (const auto * ctrl = dynamic_cast<const BT::ControlNode *>(node)) {
    const bool is_sequence = (reg_id == "ReactiveSequence" || reg_id == "Sequence" || reg_id == "SequenceStar");
    std::set<std::string> seq_keys = available_keys;
    for (const BT::TreeNode * child : ctrl->children()) {
      verifyTreeNodeScoped(
        child, manifests, is_sequence ? seq_keys : available_keys,
        used_types, patrol_count, errors);
      if (is_sequence && child) {
        // 顺序节点中前置节点的直接输出对后续兄弟节点可见（不含 Decorator 子树私有输出）
        if (dynamic_cast<const BT::DecoratorNode *>(child) == nullptr) {
          for (const auto & [_, pval] : child->config().output_ports) {
            std::string bb_key;
            if (isBlackboardRef(pval, bb_key)) {
              seq_keys.insert(bb_key);
            }
          }
        }
      }
    }
  }
}
}  // namespace

void registerQygNodes(BT::BehaviorTreeFactory & factory,
  const std::shared_ptr<RosInterface> & interface)
{
  factory.registerNodeType<HasValidTarget>("HasValidTarget");
  factory.registerNodeType<VisionPauseRequired>("VisionPauseRequired");
  factory.registerBuilder<PauseNavigationForVision>("PauseNavigationForVision",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<PauseNavigationForVision>(name, config, interface);
    });
  factory.registerBuilder<RobotHealthReady>("RobotHealthReady",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<RobotHealthReady>(name, config, interface);
    });
  factory.registerNodeType<NeedsSupply>("NeedsSupply");
  factory.registerBuilder<GameReady>("GameReady",
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<GameReady>(name, config, interface);
    });
  const BT::NodeBuilder navigation_builder =
    [interface](const std::string & name, const BT::NodeConfiguration & config) {
      return std::make_unique<NavigateToGoal>(name, config, interface);
    };
  factory.registerBuilder<NavigateToGoal>("NavigateToGoal", navigation_builder);
  if (interface) {
    factory.registerBuilder<PatrolPoints>("PatrolPoints",
      [interface](const std::string & name, const BT::NodeConfiguration & config) {
        return std::make_unique<PatrolPoints>(name, config, interface);
      });
  } else {
    // 离线验证/模型导出模式复用同一份 PatrolPoints::providedPorts()，不创建 ROS 节点。
    factory.registerBuilder(
      BT::CreateManifest<PatrolPoints>("PatrolPoints", PatrolPoints::providedPorts()),
      [](const std::string & name, const BT::NodeConfiguration & config) {
        return std::make_unique<OfflinePatrolPointsVerifier>(name, config);
      });
  }
  // 兼容旧 XML 的 NavigateCenter 名称，仍复用同一份动作实现。
  auto center_ports = NavigateToGoal::providedPorts();
  center_ports.at("goal").setDefaultValue("{center_goal}");
  center_ports.at("goal_configured").setDefaultValue("{center_goal_configured}");
  center_ports.at("task").setDefaultValue("center");
  factory.registerBuilder(BT::CreateManifest<NavigateToGoal>("NavigateCenter", center_ports),
    navigation_builder);
}

std::string exportTreeNodesModelXml(const BT::BehaviorTreeFactory & factory)
{
  return BT::writeTreeNodesModelXML(factory);
}

std::string exportNodeManifestJson(const BT::BehaviorTreeFactory & factory)
{
  std::map<std::string, BT::TreeNodeManifest> ordered(
    factory.manifests().begin(), factory.manifests().end());
  const auto & builtins = factory.builtinNodes();
  const std::string hash = buildManifestCanonicalSignature(factory);
  const std::string model_xml = exportTreeNodesModelXml(factory);

  std::ostringstream out;
  out << "{\"schema_version\":1"
      << ",\"source\":\"cpp_factory\""
      << ",\"bt_cpp_version\":";
#ifdef BTCPP_LIBRARY_VERSION
  out << jsonEscape(std::to_string(BTCPP_LIBRARY_VERSION));
#else
  out << "\"3.8.7\"";
#endif
  out << ",\"manifest_hash\":" << jsonEscape(hash)
      << ",\"tree_nodes_model_xml\":" << jsonEscape(model_xml)
      << ",\"builtin_nodes\":[";
  bool first_builtin = true;
  for (const auto & b : builtins) {
    if (!first_builtin) out << ',';
    first_builtin = false;
    out << jsonEscape(b);
  }
  out << "],\"nodes\":{";
  bool first_node = true;
  for (const auto & [id, manifest] : ordered) {
    const bool is_builtin = builtins.count(id) > 0;
    if (is_builtin && id != "ReactiveSequence" && id != "ReactiveFallback" && id != "Fallback") {
      continue;
    }
    if (!first_node) out << ',';
    first_node = false;
    out << jsonEscape(id) << ":{\"id\":" << jsonEscape(id)
        << ",\"node_type\":" << jsonEscape(nodeTypeToString(manifest.type))
        << ",\"builtin\":" << (is_builtin ? "true" : "false")
        << ",\"ports\":[";
    std::map<std::string, BT::PortInfo> ordered_ports(
      manifest.ports.begin(), manifest.ports.end());
    bool first_port = true;
    for (const auto & [pname, pinfo] : ordered_ports) {
      if (!first_port) out << ',';
      first_port = false;
      const std::string raw_type = extractPortTypeName(pinfo);
      const std::string short_type = normalizeShortType(raw_type);
      const std::string def_val = normalizeDefaultString(short_type, extractPortDefaultString(pinfo));
      out << "{\"name\":" << jsonEscape(pname)
          << ",\"direction\":" << jsonEscape(portDirectionToString(pinfo.direction()))
          << ",\"cpp_type\":" << jsonEscape(raw_type)
          << ",\"type\":" << jsonEscape(short_type)
          << ",\"default_value\":" << jsonEscape(def_val)
          << ",\"has_default\":" << (!def_val.empty() ? "true" : "false")
          << ",\"description\":" << jsonEscape(pinfo.description()) << '}';
    }
    out << "]}";
  }
  out << "}}";
  return out.str();
}

BT::Blackboard::Ptr createOfflineVerificationBlackboard()
{
  auto blackboard = BT::Blackboard::create();
  using SteadyClock = std::chrono::steady_clock;
  geometry_msgs::msg::PoseStamped pose;
  pose.header.frame_id = "map";
  pose.pose.orientation.w = 1.0;

  blackboard->set("game_status", qyg_interfaces::msg::GameStatus{});
  blackboard->set("game_status_received", false);
  blackboard->set("match_generation", uint64_t{0});
  blackboard->set("game_status_received_at", SteadyClock::time_point{});
  blackboard->set("robot_status", qyg_interfaces::msg::RobotStatus{});
  blackboard->set("robot_status_received", false);
  blackboard->set("robot_status_received_at", SteadyClock::time_point{});
  blackboard->set("target_valid", false);
  blackboard->set("vision_received", false);
  blackboard->set("vision_received_at", SteadyClock::time_point{});
  blackboard->set("vision_false_since", SteadyClock::time_point{});
  blackboard->set("vision_pause_active", false);
  blackboard->set("vision_pause_requested", false);
  blackboard->set("vision_timeout_sec", 0.2);
  blackboard->set("vision_lost_delay_sec", 1.0);
  blackboard->set("center_goal", pose);
  blackboard->set("center_goal_configured", false);
  blackboard->set("supply_goal", pose);
  blackboard->set("supply_goal_configured", false);
  blackboard->set("supply_required", false);
  blackboard->set("nav_goal", pose);
  blackboard->set("goal_configured", false);
  blackboard->set("goal_reached", false);
  blackboard->set("center_reached", false);
  blackboard->set("navigation_state", std::string("IDLE"));
  blackboard->set("current_task", std::string("WAITING_INPUT"));
  blackboard->set("decision_reason", std::string("离线工厂验证"));
  return blackboard;
}

OfflineVerifyResult verifyXmlWithFactory(
  const std::string & xml_text,
  const std::string & csv_path,
  const std::string & map_frame)
{
  OfflineVerifyResult res;
  res.ticked = false;
  BT::BehaviorTreeFactory factory;
  registerQygNodes(factory, nullptr);
  res.manifest_hash = buildManifestCanonicalSignature(factory);

  if (xml_text.empty()) {
    res.errors.push_back("XML 内容为空");
    return res;
  }
  if (xml_text.size() > kMaxXmlBytes) {
    res.errors.push_back("XML 体积超出 256 KB 上限");
    return res;
  }
  if (containsCaseInsensitive(xml_text, "<!DOCTYPE") ||
    containsCaseInsensitive(xml_text, "<!ENTITY"))
  {
    res.errors.push_back("拒绝包含 <!DOCTYPE> 或 <!ENTITY> 的 XML 文档");
    return res;
  }

  // 1) 直接调用 ROS 2 Humble behaviortree_cpp_v3 3.8.7 原生 BT::VerifyXML(xml, node_types)
  std::unordered_map<std::string, BT::NodeType> node_types;
  for (const auto & item : factory.manifests()) {
    node_types.emplace(item.first, item.second.type);
  }
  try {
    BT::VerifyXML(xml_text, node_types);
  } catch (const std::exception & err) {
    res.errors.push_back(std::string("BT::VerifyXML 失败：") + err.what());
    return res;
  }

  // 2) 使用真实工厂与默认黑板创建行为树（绝不调用 tickRoot）
  BT::Tree tree;
  auto blackboard = createOfflineVerificationBlackboard();
  try {
    tree = factory.createTreeFromText(xml_text, blackboard);
  } catch (const std::exception & err) {
    res.errors.push_back(std::string("BT::BehaviorTreeFactory::createTreeFromText 失败：") + err.what());
    return res;
  }

  // 3) 按树实际执行顺序与作用域核对节点、必填端口、黑板键与 PatrolPoints 约束
  res.node_count = tree.nodes.size();
  std::set<std::string> used_types;
  int patrol_count = 0;
  verifyTreeNodeScoped(
    tree.rootNode(), factory.manifests(), initialRuntimeBlackboardKeys(),
    used_types, patrol_count, res.errors);

  if (patrol_count > 1) {
    res.errors.push_back("单棵树中不允许出现多个 PatrolPoints 节点（会重复声明 patrol_csv 参数）");
  }

  res.registered_nodes_used.assign(used_types.begin(), used_types.end());
  res.xml_factory_ok = res.errors.empty();

  // 4) 如提供了 CSV 路径，则调用真实 loadPatrolCsv 做离线校验；失败独立记录且阻断整体验证通过
  if (!csv_path.empty()) {
    res.csv_checked = true;
    try {
      const auto pts = loadPatrolCsv(csv_path, map_frame.empty() ? "map" : map_frame);
      res.csv_point_count = pts.size();
      res.csv_ok = true;
    } catch (const std::exception & err) {
      res.csv_ok = false;
      res.csv_errors.push_back(std::string("巡逻 CSV 解析失败：") + err.what());
    }
  }

  res.ok = res.xml_factory_ok && (!res.csv_checked || res.csv_ok);
  return res;
}

std::string serializeVerifyResultJson(const OfflineVerifyResult & result)
{
  std::ostringstream out;
  out << "{\"ok\":" << (result.ok ? "true" : "false")
      << ",\"xml_factory_ok\":" << (result.xml_factory_ok ? "true" : "false")
      << ",\"cpp_verified\":" << (result.xml_factory_ok ? "true" : "false")
      << ",\"verification_level\":" << jsonEscape(
        result.ok ? "cpp_factory_verified" : (result.xml_factory_ok ? "csv_failed" : "failed"))
      << ",\"ticked\":" << (result.ticked ? "true" : "false")
      << ",\"node_count\":" << result.node_count
      << ",\"manifest_hash\":" << jsonEscape(result.manifest_hash)
      << ",\"csv_checked\":" << (result.csv_checked ? "true" : "false")
      << ",\"csv_ok\":" << (result.csv_ok ? "true" : "false")
      << ",\"csv_point_count\":" << result.csv_point_count
      << ",\"registered_nodes_used\":[";
  for (size_t i = 0; i < result.registered_nodes_used.size(); ++i) {
    if (i > 0) out << ',';
    out << jsonEscape(result.registered_nodes_used[i]);
  }
  out << "],\"errors\":[";
  for (size_t i = 0; i < result.errors.size(); ++i) {
    if (i > 0) out << ',';
    out << jsonEscape(result.errors[i]);
  }
  out << "],\"csv_errors\":[";
  for (size_t i = 0; i < result.csv_errors.size(); ++i) {
    if (i > 0) out << ',';
    out << jsonEscape(result.csv_errors[i]);
  }
  out << "],\"warnings\":[";
  for (size_t i = 0; i < result.warnings.size(); ++i) {
    if (i > 0) out << ',';
    out << jsonEscape(result.warnings[i]);
  }
  out << "]}";
  return out.str();
}
}  // namespace QygBT
