#include "ros_interface.hpp"

#include <chrono>
#include <array>
#include <iomanip>
#include <sstream>
#include <pcl_conversions/pcl_conversions.h>

namespace DBSCANCluster {
void RosInterface::initializeCv()
{
  tracking_frame_ = declare_parameter<std::string>("tracking.frame", "camera_init");
  robot_frame_ = declare_parameter<std::string>("tracking.robot_frame", "body");
  if (tracking_frame_.empty() || robot_frame_.empty()) {
    throw std::invalid_argument("CV tracking/robot frames must be configured");
  }
  ConstantVelocityTracker::Config config;
  config.acceleration_spectral_density = declare_parameter<double>("tracker.cv.acceleration_spectral_density", 1.0);
  config.position_variance = declare_parameter<double>("tracker.cv.position_variance", 0.01);
  config.chi_square_gate = declare_parameter<double>("tracker.cv.chi_square_gate", 9.210340371976184);
  config.distance_gate = declare_parameter<double>("tracker.cv.distance_gate", 0.75);
  config.max_age_sec = declare_parameter<double>("tracker.cv.max_age_sec", 0.4);
  config.reset_gap_sec = declare_parameter<double>("tracker.cv.reset_gap_sec", 1.0);
  config.max_missed_frames = declare_parameter<int>("tracker.cv.max_missed_frames", 3);
  config.dynamic_speed = declare_parameter<double>("tracker.cv.dynamic_speed", 0.25);
  config.dynamic_displacement = declare_parameter<double>("tracker.cv.dynamic_displacement", 0.20);
  config.motion_window_sec = declare_parameter<double>("tracker.cv.motion_window_sec", 0.8);
  config.confirmation_frames = declare_parameter<int>("tracker.cv.confirmation_frames", 3);
  config.stop_frames = declare_parameter<int>("tracker.cv.stop_frames", 3);
  config.size_alpha = declare_parameter<double>("tracker.cv.size_alpha", 0.2);
  config.orientation_alpha = declare_parameter<double>("tracker.cv.orientation_alpha", 0.2);
  cv_tracker_ = ConstantVelocityTracker(config);
  cv_input_max_age_ = declare_parameter<double>("tracking.input_max_age_sec", 0.4);
  if (!std::isfinite(cv_input_max_age_) || cv_input_max_age_ <= 0 ||
      cv_input_max_age_ > config.max_age_sec) {
    throw std::invalid_argument("tracking.input_max_age_sec must be positive and <= tracker max_age_sec");
  }
  const auto csv = declare_parameter<std::string>("tracker.cv.performance_csv", "");
  if (!csv.empty()) {
    cv_performance_.open(csv);
    if (!cv_performance_) { throw std::invalid_argument("cannot open tracker performance CSV"); }
    cv_performance_ << "observation_ros,input_points,clusters,cluster_ms,tracking_ms,publish_age_ms\n";
  }
  cv_timer_ = create_wall_timer(std::chrono::milliseconds(50), [this]() {
    const auto clock_ns = now().nanoseconds();
    if (last_cv_clock_ns_ > 0 && clock_ns < last_cv_clock_ns_) {
      cv_tracker_.reset();
      cv_pending_.clear();
      last_cv_observation_ns_ = last_cv_publish_ns_ = 0;
    }
    last_cv_clock_ns_ = clock_ns;
    processCvPending();
    if (clock_ns < last_cv_observation_ns_ || clock_ns == last_cv_publish_ns_) { return; }
    cv_tracker_.expire(clock_ns);
    publishCv(clock_ns);
  });
}

void RosInterface::cvCloudCallback(const sensor_msgs::msg::PointCloud2::ConstSharedPtr & message)
{
  const auto stamp_ns = rclcpp::Time(message->header.stamp).nanoseconds();
  if (message->header.frame_id != tracking_frame_ || stamp_ns <= 0) {
    RCLCPP_WARN_THROTTLE(get_logger(), *get_clock(), 2000,
      "CV input requires positive sensor stamps and tracking frame '%s'", tracking_frame_.c_str());
    return;
  }
  // Retry sensor-time TF without blocking its listener. Bound memory and age;
  // never substitute the latest transform or refresh a real observation stamp.
  if (cv_pending_.size() == 3) { cv_pending_.pop_front(); }
  cv_pending_.push_back(message);
  processCvPending();
}

void RosInterface::processCvPending()
{
  while (!cv_pending_.empty()) {
    const auto & message = cv_pending_.front();
    const auto stamp_ns = rclcpp::Time(message->header.stamp).nanoseconds();
    const double age = static_cast<double>(now().nanoseconds() - stamp_ns) * 1e-9;
    if (stamp_ns <= last_cv_observation_ns_ || age > cv_input_max_age_ || age < -0.1) {
      cv_pending_.pop_front();
      continue;
    }
    if (!processCvCloud(message)) { return; }
    cv_pending_.pop_front();
  }
}

bool RosInterface::processCvCloud(const sensor_msgs::msg::PointCloud2::ConstSharedPtr & message)
{
  const auto stamp_ns = rclcpp::Time(message->header.stamp).nanoseconds();
  std::vector<Detected_Obj> objects;
  const auto start = std::chrono::steady_clock::now();
  if (message->width * message->height > 0) {
    Eigen::Vector3f robot;
    try {
      const auto transform = tf_buffer_->lookupTransform(
        tracking_frame_, robot_frame_, rclcpp::Time(message->header.stamp));
      robot = Eigen::Vector3f(transform.transform.translation.x,
        transform.transform.translation.y, transform.transform.translation.z);
    } catch (const tf2::TransformException & error) {
      RCLCPP_WARN_THROTTLE(get_logger(), *get_clock(), 2000,
        "CV range crop requires sensor-time robot TF: %s", error.what());
      return false;
    }
    pcl::PointCloud<pcl::PointXYZ>::Ptr cloud(new pcl::PointCloud<pcl::PointXYZ>);
    pcl::fromROSMsg(*message, *cloud);
    cluster_alg_.processCloud(cloud, objects, robot);
  }
  const auto clustered = std::chrono::steady_clock::now();
  if (!cv_tracker_.update(objects, stamp_ns)) { return true; }
  const auto tracked = std::chrono::steady_clock::now();
  last_cv_observation_ns_ = stamp_ns;
  publishCv(stamp_ns);
  if (cv_performance_) {
    cv_performance_ << std::setprecision(12) << static_cast<double>(stamp_ns) * 1e-9 << ','
      << message->width * message->height << ',' << objects.size() << ','
      << std::chrono::duration<double, std::milli>(clustered - start).count() << ','
      << std::chrono::duration<double, std::milli>(tracked - clustered).count() << ','
      << static_cast<double>(now().nanoseconds() - stamp_ns) * 1e-6 << '\n';
  }
  return true;
}

void RosInterface::publishCv(std::int64_t state_ns)
{
  const auto results = cv_tracker_.snapshot(state_ns);
  std_msgs::msg::Header header;
  header.stamp = rclcpp::Time(state_ns);
  header.frame_id = tracking_frame_;
  ros_interfaces::msg::DynamicObstacleArray message;
  message.header = header;
  for (const auto & result : results) {
    const auto & object = result.object;
    ros_interfaces::msg::DynamicObstacle output;
    output.id = object.track_id;
    output.centroid.x = object.centroid.x(); output.centroid.y = object.centroid.y(); output.centroid.z = object.centroid.z();
    output.size.x = object.size.x(); output.size.y = object.size.y(); output.size.z = object.size.z();
    output.orientation.x = object.orientation.x(); output.orientation.y = object.orientation.y();
    output.orientation.z = object.orientation.z(); output.orientation.w = object.orientation.w();
    output.velocity.x = object.vx; output.velocity.y = object.vy; output.speed = object.speed;
    output.observation_stamp = rclcpp::Time(result.observation_ns);
    output.dynamic_confirmed = object.dynamic_confirmed;
    output.predicted = result.predicted;
    message.obstacles.push_back(output);
  }
  pub_obstacles_->publish(std::move(message));
  last_cv_publish_ns_ = state_ns;
  if (pub_markers_->get_subscription_count() == 0) { return; }
  visualization_msgs::msg::MarkerArray markers;
  visualization_msgs::msg::Marker clear;
  clear.header = header;
  clear.action = visualization_msgs::msg::Marker::DELETEALL;
  markers.markers.push_back(clear);
  for (const auto & result : results) {
    const auto & object = result.object;
    visualization_msgs::msg::Marker base;
    base.header = header;
    base.id = object.track_id;
    base.action = visualization_msgs::msg::Marker::ADD;
    base.pose.position.x = object.centroid.x(); base.pose.position.y = object.centroid.y(); base.pose.position.z = object.centroid.z();
    base.pose.orientation.x = object.orientation.x(); base.pose.orientation.y = object.orientation.y();
    base.pose.orientation.z = object.orientation.z(); base.pose.orientation.w = object.orientation.w();
    base.color.r = object.dynamic_confirmed ? 1.0f : 0.0f;
    base.color.g = object.dynamic_confirmed ? 0.15f : 0.85f;
    base.color.b = object.dynamic_confirmed ? 0.1f : 1.0f;
    base.color.a = 1.0f;
    base.lifetime = rclcpp::Duration::from_seconds(0.35);
    auto fill = base;
    fill.ns = "tracker/bbox_fill"; fill.type = visualization_msgs::msg::Marker::CUBE;
    fill.scale.x = object.size.x(); fill.scale.y = object.size.y(); fill.scale.z = object.size.z();
    fill.color.a = 0.18f;
    markers.markers.push_back(fill);
    auto wire = base;
    wire.ns = "tracker/bbox_wireframe"; wire.type = visualization_msgs::msg::Marker::LINE_LIST;
    wire.scale.x = 0.02;
    std::array<geometry_msgs::msg::Point, 8> vertices;
    for (int i = 0; i < 8; ++i) {
      vertices[i].x = (i & 1 ? 0.5 : -0.5) * object.size.x();
      vertices[i].y = (i & 2 ? 0.5 : -0.5) * object.size.y();
      vertices[i].z = (i & 4 ? 0.5 : -0.5) * object.size.z();
    }
    for (int i = 0; i < 8; ++i) {
      for (int axis = 0; axis < 3; ++axis) {
        if ((i & (1 << axis)) == 0) {
          wire.points.push_back(vertices[i]); wire.points.push_back(vertices[i | (1 << axis)]);
        }
      }
    }
    markers.markers.push_back(wire);
    auto label = base;
    label.ns = "tracker/label"; label.type = visualization_msgs::msg::Marker::TEXT_VIEW_FACING;
    label.pose.position.z += 0.5 * object.size.z() + 0.20;
    label.pose.orientation = geometry_msgs::msg::Quaternion{}; label.pose.orientation.w = 1.0;
    label.scale.z = 0.18;
    std::ostringstream text;
    text << "ID " << object.track_id << ' ' << std::fixed << std::setprecision(2) << object.speed << " m/s "
         << (object.dynamic_confirmed ? "DYN" : "TRK") << (result.predicted ? " PRED" : "");
    label.text = text.str(); markers.markers.push_back(label);
    if (object.speed >= 0.08f) {
      auto arrow = base;
      arrow.ns = "tracker/velocity"; arrow.type = visualization_msgs::msg::Marker::ARROW;
      arrow.pose = geometry_msgs::msg::Pose{}; arrow.pose.orientation.w = 1.0;
      arrow.scale.x = 0.035; arrow.scale.y = 0.08; arrow.scale.z = 0.12;
      geometry_msgs::msg::Point start = base.pose.position, finish = start;
      finish.x += object.vx; finish.y += object.vy; // Display scale: 1 second, not the prediction horizon.
      arrow.points = {start, finish}; markers.markers.push_back(arrow);
    }
  }
  pub_markers_->publish(std::move(markers));
}
}  // namespace DBSCANCluster
