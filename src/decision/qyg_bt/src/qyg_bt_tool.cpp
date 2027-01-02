#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

#include "qyg_bt/node_registry.hpp"

namespace
{
std::string readTextSource(const std::string & path)
{
  if (path == "-") {
    std::ostringstream buffer;
    buffer << std::cin.rdbuf();
    return buffer.str();
  }
  std::ifstream stream(path);
  if (!stream) {
    throw std::runtime_error("无法打开 XML 文件：" + path);
  }
  std::ostringstream buffer;
  buffer << stream.rdbuf();
  return buffer.str();
}

void printUsage()
{
  std::cerr
    << "Usage:\n"
    << "  qyg_bt_tool --export-model-json\n"
    << "  qyg_bt_tool --export-model-xml\n"
    << "  qyg_bt_tool --verify-xml <xml_path|-> [--csv <csv_path>] [--map-frame <frame>]\n";
}
}  // namespace

// 纯离线工具：不调用 rclcpp::init、不创建 ROS 节点、不执行行为树 tick、不向 Nav2 或机器人发送任何指令。
int main(int argc, char ** argv)
{
  if (argc < 2) {
    printUsage();
    return 2;
  }
  const std::string mode = argv[1];
  try {
    if (mode == "--export-model-json") {
      BT::BehaviorTreeFactory factory;
      QygBT::registerQygNodes(factory, nullptr);
      std::cout << QygBT::exportNodeManifestJson(factory) << '\n';
      return 0;
    }
    if (mode == "--export-model-xml") {
      BT::BehaviorTreeFactory factory;
      QygBT::registerQygNodes(factory, nullptr);
      std::cout << QygBT::exportTreeNodesModelXml(factory) << '\n';
      return 0;
    }
    if (mode == "--verify-xml") {
      if (argc < 3) {
        printUsage();
        return 2;
      }
      const std::string xml_source = argv[2];
      std::string csv_path;
      std::string map_frame = "map";
      for (int i = 3; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--csv" && i + 1 < argc) {
          csv_path = argv[++i];
        } else if (arg == "--map-frame" && i + 1 < argc) {
          map_frame = argv[++i];
        } else {
          printUsage();
          return 2;
        }
      }
      const std::string xml_text = readTextSource(xml_source);
      const auto result = QygBT::verifyXmlWithFactory(xml_text, csv_path, map_frame);
      std::cout << QygBT::serializeVerifyResultJson(result) << '\n';
      return result.ok ? 0 : 1;
    }
    printUsage();
    return 2;
  } catch (const std::exception & error) {
    QygBT::OfflineVerifyResult fail;
    fail.ok = false;
    fail.errors.push_back(error.what());
    std::cout << QygBT::serializeVerifyResultJson(fail) << '\n';
    return 1;
  }
}
