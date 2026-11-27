#include <chrono>
#include <csignal>
#include <memory>
#include <thread>

#include "qyg_bt/bt_manager.hpp"
#include "qyg_bt/ros_interface.hpp"

namespace
{
volatile std::sig_atomic_t stop_requested = 0;
void stopHandler(int) { stop_requested = 1; }
}

int main(int argc, char ** argv)
{
  // 保持 ROS 上下文可用，退出时先取消本节点自己的目标，再关闭 ROS。
  rclcpp::init(argc, argv, rclcpp::InitOptions(), rclcpp::SignalHandlerOptions::None);
  std::signal(SIGINT, stopHandler);
  std::signal(SIGTERM, stopHandler);
  try {
    auto blackboard = BT::Blackboard::create();
    auto interface = std::make_shared<QygBT::RosInterface>(blackboard);
    QygBT::BTManager manager(blackboard, interface);
    auto timer = interface->create_wall_timer(std::chrono::milliseconds(100), [&]() {
      manager.tick();
      interface->publishStatus();
    });
    rclcpp::executors::SingleThreadedExecutor executor;
    executor.add_node(interface);
    while (rclcpp::ok() && !stop_requested) {
      executor.spin_some();
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    timer->cancel();
    manager.halt();
    interface->cancelNavigation();
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (rclcpp::ok() && interface->navigationPending() &&
      std::chrono::steady_clock::now() < deadline)
    {
      executor.spin_some();
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    executor.remove_node(interface);
  } catch (const std::exception & error) {
    RCLCPP_ERROR(rclcpp::get_logger("qyg_bt"), "%s", error.what());
    rclcpp::shutdown();
    return 1;
  }
  rclcpp::shutdown();
  return 0;
}
