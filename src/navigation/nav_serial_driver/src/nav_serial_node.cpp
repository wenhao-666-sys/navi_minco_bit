#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <limits>
#include <memory>
#include <stdexcept>

#include "geometry_msgs/msg/twist.hpp"
#include "nav_msgs/msg/odometry.hpp"
#include "nav_serial_driver/msg/serial_receive_data.hpp"
#include "nav_serial_driver/msg/serial_send_data.hpp"
#include "nav_serial_driver/qyg_protocol.hpp"
#include "nav_serial_driver/uart_transporter.hpp"
#include "rclcpp/rclcpp.hpp"

namespace qyg = qd::serial_driver::protocol::qyg;
using Clock = std::chrono::steady_clock;

class NavSerialNode : public rclcpp::Node
{
public:
  NavSerialNode() : Node("nav_serial_driver")
  {
    const auto port = declare_parameter<std::string>("port_name", "/dev/rm_nav0");
    const auto baud = declare_parameter<int>("baud_rate", 921600);
    timeout_ = declare_parameter<double>("command_timeout", 0.25);
    rotate_to_gimbal_yaw_ = declare_parameter<bool>("rotate_to_gimbal_yaw", false);
    const auto odom_topic = declare_parameter<std::string>("odom_topic", "/aft_mapped_to_init");
    odom_timeout_ = declare_parameter<double>("odom_timeout", 0.5);
    gimbal_yaw_offset_ = declare_parameter<double>("gimbal_yaw_offset", 0.0);
    gimbal_yaw_lead_time_ = declare_parameter<double>("gimbal_yaw_lead_time", 0.0);
    if (!std::isfinite(timeout_) || timeout_ <= 0) throw std::invalid_argument("Invalid command_timeout");
    if (!std::isfinite(odom_timeout_) || odom_timeout_ <= 0) throw std::invalid_argument("Invalid odom_timeout");
    if (!std::isfinite(gimbal_yaw_offset_)) throw std::invalid_argument("Invalid gimbal_yaw_offset");
    if (!std::isfinite(gimbal_yaw_lead_time_) || gimbal_yaw_lead_time_ < 0.0 || gimbal_yaw_lead_time_ > 0.3)
      throw std::invalid_argument("Invalid gimbal_yaw_lead_time");
    if (baud != 921600 && baud != 115200 && baud != 19200 && baud != 9600 &&
        baud != 4800 && baud != 2400 && baud != 1200 && baud != 300)
      throw std::invalid_argument("Unsupported baud_rate");
    uart_ = std::make_unique<qd::serial_driver::UartTransporter>(port, baud);
    tx_pub_ = create_publisher<nav_serial_driver::msg::SerialSendData>("/nav/serial/send", rclcpp::SensorDataQoS());
    rx_pub_ = create_publisher<nav_serial_driver::msg::SerialReceiveData>("/nav/serial/receive", rclcpp::SensorDataQoS());
    actual_pub_ = create_publisher<geometry_msgs::msg::Twist>("/cmd_vel_real", rclcpp::SensorDataQoS());
    if (rotate_to_gimbal_yaw_) {
      odom_sub_ = create_subscription<nav_msgs::msg::Odometry>(
        odom_topic, rclcpp::SensorDataQoS(), [this](nav_msgs::msg::Odometry::ConstSharedPtr msg) {
          const auto & q = msg->pose.pose.orientation;
          if (!valid(q.w) || !valid(q.x) || !valid(q.y) || !valid(q.z)) return;
          const double norm_sq = q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z;
          if (norm_sq < 1e-12) return;
          const double inv_norm = 1.0 / std::sqrt(norm_sq);
          const double qw = q.w * inv_norm;
          const double qx = q.x * inv_norm;
          const double qy = q.y * inv_norm;
          const double qz = q.z * inv_norm;
          const double yaw = std::atan2(
            2.0 * (qw * qz + qx * qy), 1.0 - 2.0 * (qy * qy + qz * qz));
          if (!valid(yaw)) return;
          // 倾斜雷达（-45° roll）下，用 3D 四元数把体轴角速度旋回世界系取水平偏航角速度 omega_z。
          double omega_world_z = 0.0;
          const auto & w = msg->twist.twist.angular;
          if (valid(w.x) && valid(w.y) && valid(w.z)) {
            const double wz =
              2.0 * (qx * qz - qw * qy) * w.x +
              2.0 * (qy * qz + qw * qx) * w.y +
              (1.0 - 2.0 * (qx * qx + qy * qy)) * w.z;
            if (valid(wz)) omega_world_z = wz;
          }
          latest_yaw_ = yaw;
          latest_omega_z_ = omega_world_z;
          has_odom_stamp_ = (msg->header.stamp.sec != 0 || msg->header.stamp.nanosec != 0);
          if (has_odom_stamp_) {
            latest_odom_stamp_ = rclcpp::Time(msg->header.stamp, get_clock()->get_clock_type());
          }
          last_odom_ = Clock::now();
          have_odom_ = true;
        });
    }
    command_sub_ = create_subscription<geometry_msgs::msg::Twist>(
      "/cmd_vel_mpc", rclcpp::SensorDataQoS(), [this](geometry_msgs::msg::Twist::ConstSharedPtr msg) {
        const auto now_tp = Clock::now();
        last_command_ = now_tp;
        have_command_ = true;
        latest_ = *msg;
        if (!valid(latest_.linear.x) || !valid(latest_.linear.y) || !valid(latest_.angular.z)) {
          latest_ = geometry_msgs::msg::Twist();
          RCLCPP_WARN_THROTTLE(get_logger(), *get_clock(), 2000, "Invalid velocity; sending zero");
        } else if (rotate_to_gimbal_yaw_) {
          if (!have_odom_ || std::chrono::duration<double>(now_tp - last_odom_).count() > odom_timeout_) {
            latest_ = geometry_msgs::msg::Twist();
            RCLCPP_WARN_THROTTLE(
              get_logger(), *get_clock(), 2000, "Gimbal odom yaw unavailable or stale; sending zero");
          } else {
            // /cmd_vel_mpc 保持 camera_init 世界系；下发串口前按相位超前后的云台水平朝向旋转。
            double odom_age = std::chrono::duration<double>(now_tp - last_odom_).count();
            if (has_odom_stamp_) {
              const double stamp_age = (now() - latest_odom_stamp_).seconds();
              if (std::isfinite(stamp_age) && stamp_age >= 0.0) {
                odom_age = stamp_age;
              }
            }
            odom_age = std::clamp(odom_age, 0.0, 0.10);
            const double yaw =
              latest_yaw_ + latest_omega_z_ * (odom_age + gimbal_yaw_lead_time_) + gimbal_yaw_offset_;
            const double cos_yaw = std::cos(yaw);
            const double sin_yaw = std::sin(yaw);
            const double vx_world = latest_.linear.x;
            const double vy_world = latest_.linear.y;
            latest_.linear.x = cos_yaw * vx_world + sin_yaw * vy_world;
            latest_.linear.y = -sin_yaw * vx_world + cos_yaw * vy_world;
          }
        }
        send(latest_);
      });
    // 所有串口收发与重连仅由单线程执行器调用。
    timer_ = create_wall_timer(std::chrono::milliseconds(5), [this] { tick(); });
    RCLCPP_INFO(get_logger(),
      "Navigation UART: %s, %d baud, 8N1, no flow control "
      "(rotate_to_gimbal_yaw=%s, odom=%s, offset=%.4f rad, lead=%.3f s)",
      port.c_str(),
      static_cast<int>(baud),
      rotate_to_gimbal_yaw_ ? "true" : "false",
      odom_topic.c_str(),
      gimbal_yaw_offset_,
      gimbal_yaw_lead_time_);
  }

  ~NavSerialNode() override
  {
    // ROS 上下文可能已经关闭；退出时仅尽力写零帧，不发布观测话题。
    if (uart_->isOpen()) {
      const auto zero = makeFrame(geometry_msgs::msg::Twist());
      uart_->write(&zero, sizeof(zero));
      uart_->close();
    }
  }

private:
  static bool valid(double value)
  {
    return std::isfinite(value) && std::abs(value) <= std::numeric_limits<float>::max();
  }

  static qyg::QygSendFrame makeFrame(const geometry_msgs::msg::Twist & velocity)
  {
    return qyg::makeSendFrame(static_cast<float>(velocity.linear.x),
      static_cast<float>(velocity.linear.y), static_cast<float>(velocity.angular.z));
  }

  void disconnect()
  {
    uart_->close();
    parser_ = qyg::QygStreamParser();
    next_open_ = Clock::now() + std::chrono::seconds(1);
    RCLCPP_WARN_THROTTLE(get_logger(), *get_clock(), 2000, "Navigation UART unavailable: %s", uart_->errorMessage().c_str());
  }

  bool connect()
  {
    if (uart_->isOpen()) return true;
    if (Clock::now() < next_open_) return false;
    if (!uart_->open()) { disconnect(); return false; }
    RCLCPP_INFO(get_logger(), "Navigation UART connected");
    return true;
  }

  void send(const geometry_msgs::msg::Twist & velocity)
  {
    if (!connect()) return;
    const auto frame = makeFrame(velocity);
    if (uart_->write(&frame, sizeof(frame)) != static_cast<int>(sizeof(frame))) {
      disconnect();
      return;
    }
    nav_serial_driver::msg::SerialSendData msg;
    msg.header.stamp = now();
    msg.linear_x = frame.linear_x;
    msg.linear_y = frame.linear_y;
    msg.angular_z = frame.angular_z;
    tx_pub_->publish(msg);
  }

  void tick()
  {
    const auto time = Clock::now();
    if (!have_command_ || std::chrono::duration<double>(time - last_command_).count() > timeout_) {
      if (time >= next_zero_) {
        send(geometry_msgs::msg::Twist());
        next_zero_ = time + std::chrono::milliseconds(50);
      }
    }
    if (!connect()) return;
    std::array<uint8_t, 512> bytes{};
    // 限制每次回调工作量，避免连续反馈挤占指令和看门狗。
    for (int i = 0; i < 8; ++i) {
      const int length = uart_->read(bytes.data(), bytes.size());
      if (length < 0) { disconnect(); return; }
      if (length == 0) break;
      parser_.append(bytes.data(), static_cast<size_t>(length));
      while (const auto frame = parser_.popFrame()) publishFeedback(*frame);
    }
  }

  void publishFeedback(const qyg::QygReceiveFrame & frame)
  {
    nav_serial_driver::msg::SerialReceiveData msg;
    msg.header.stamp = now();
    msg.chassis_vx = frame.chassis_vx;
    msg.chassis_vy = frame.chassis_vy;
    msg.chassis_wz = frame.chassis_wz;
    msg.big_yaw = frame.big_yaw;
    rx_pub_->publish(msg);
    geometry_msgs::msg::Twist velocity;
    velocity.linear.x = frame.chassis_vx;
    velocity.linear.y = frame.chassis_vy;
    velocity.angular.z = frame.chassis_wz;
    actual_pub_->publish(velocity);
  }

  std::unique_ptr<qd::serial_driver::UartTransporter> uart_;
  qyg::QygStreamParser parser_;
  double timeout_;
  bool rotate_to_gimbal_yaw_{false};
  double odom_timeout_{0.5};
  double gimbal_yaw_offset_{0.0};
  double gimbal_yaw_lead_time_{0.0};
  bool have_command_{false};
  bool have_odom_{false};
  bool has_odom_stamp_{false};
  double latest_yaw_{0.0};
  double latest_omega_z_{0.0};
  rclcpp::Time latest_odom_stamp_{0, 0, RCL_ROS_TIME};
  Clock::time_point last_command_{}, last_odom_{}, next_zero_{}, next_open_{};
  geometry_msgs::msg::Twist latest_;
  rclcpp::TimerBase::SharedPtr timer_;
  rclcpp::Subscription<nav_msgs::msg::Odometry>::SharedPtr odom_sub_;
  rclcpp::Subscription<geometry_msgs::msg::Twist>::SharedPtr command_sub_;
  rclcpp::Publisher<nav_serial_driver::msg::SerialSendData>::SharedPtr tx_pub_;
  rclcpp::Publisher<nav_serial_driver::msg::SerialReceiveData>::SharedPtr rx_pub_;
  rclcpp::Publisher<geometry_msgs::msg::Twist>::SharedPtr actual_pub_;
};

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  try {
    rclcpp::spin(std::make_shared<NavSerialNode>());
  } catch (const std::exception & error) {
    RCLCPP_ERROR(rclcpp::get_logger("nav_serial_driver"), "%s", error.what());
    if (rclcpp::ok()) rclcpp::shutdown();
    return 1;
  }
  if (rclcpp::ok()) rclcpp::shutdown();
  return 0;
}
