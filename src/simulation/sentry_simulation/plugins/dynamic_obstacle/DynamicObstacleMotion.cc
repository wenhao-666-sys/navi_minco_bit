#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <memory>
#include <random>
#include <stdexcept>
#include <string>

#include <ignition/gazebo/Model.hh>
#include <ignition/gazebo/System.hh>
#include <ignition/gazebo/Util.hh>
#include <ignition/msgs/boolean.pb.h>
#include <ignition/msgs/odometry.pb.h>
#include <ignition/plugin/Register.hh>
#include <ignition/transport/Node.hh>

namespace sentry_simulation {
class DynamicObstacleMotion : public ignition::gazebo::System,
  public ignition::gazebo::ISystemConfigure,
  public ignition::gazebo::ISystemPreUpdate,
  public ignition::gazebo::ISystemPostUpdate
{
public:
  void Configure(const ignition::gazebo::Entity & entity,
    const std::shared_ptr<const sdf::Element> & sdf,
    ignition::gazebo::EntityComponentManager &, ignition::gazebo::EventManager &) override
  {
    model_ = ignition::gazebo::Model(entity);
    x_ = sdf->Get<double>("x", 6.0).first;
    y_ = sdf->Get<double>("y", 5.3).first;
    z_ = sdf->Get<double>("z", 0.4).first;
    dx_ = sdf->Get<double>("dx", 0.0).first;
    dy_ = sdf->Get<double>("dy", 1.0).first;
    speed_ = sdf->Get<double>("speed", 1.2).first;
    length_ = sdf->Get<double>("travel_distance", 4.0).first;
    stop_go_ = sdf->Get<bool>("stop_go", false).first;
    random_walk_ = sdf->Get<bool>("random_walk", false).first;
    seed_ = sdf->Get<unsigned int>("seed", 0U).first;
    const auto topic = sdf->Get<std::string>("truth_topic", "/sim/dynamic_truth/target0").first;
    const double norm = std::hypot(dx_, dy_);
    if (!(norm > 0.0 && speed_ >= 0.0 && speed_ <= 2.0 && length_ > 0.0)) {
      throw std::invalid_argument("invalid dynamic target motion configuration");
    }
    dx_ /= norm; dy_ /= norm;
    if (random_walk_ && !(speed_ > 0.0 && x_ >= 2.0 && x_ <= 10.0 && y_ >= 3.0 && y_ <= 12.0)) {
      throw std::invalid_argument("random target must start inside the flat-arena roaming bounds");
    }
    publisher_ = transport_.Advertise<ignition::msgs::Odometry>(topic);
    transport_.Subscribe("/sim/dynamic_test/run", &DynamicObstacleMotion::OnRun, this);
  }

  void PreUpdate(const ignition::gazebo::UpdateInfo & info,
    ignition::gazebo::EntityComponentManager & ecm) override
  {
    if (info.paused) { return; }
    const double now = std::chrono::duration<double>(info.simTime).count();
    if (now < last_time_) { running_ = false; start_time_ = now; has_truth_ = false; }
    last_time_ = now;
    const bool requested = requested_.load();
    if (requested && !running_) {
      start_time_ = now; has_truth_ = false;
      if (random_walk_) {
        random_.seed(seed_);
        random_start_.Set(x_, y_);
        PickRandomSegment(now);
      }
    }
    running_ = requested;
    if (!running_) {
      model_.SetWorldPoseCmd(ecm, ignition::math::Pose3d(x_, y_, -5.0, 0, 0, 0));
      has_truth_ = false;
      return;
    }
    if (random_walk_) {
      // Piecewise constant velocity in simulation time; seed makes replay
      // repeatable. Never teleport to a new waypoint or use robot/tracker data.
      unsigned int skipped = 0;
      while (now >= segment_end_ && skipped++ < 256U) {
        random_start_ = random_goal_;
        PickRandomSegment(segment_end_);
      }
      if (now >= segment_end_) { PickRandomSegment(now); }
      const double alpha = std::clamp((now - start_time_) / (segment_end_ - start_time_), 0.0, 1.0);
      const auto position = random_start_ + (random_goal_ - random_start_) * alpha;
      model_.SetWorldPoseCmd(ecm, ignition::math::Pose3d(position.X(), position.Y(), z_, 0, 0, 0));
      return;
    }
    double elapsed = now - start_time_;
    if (stop_go_) {
      // Repeating 4s motion / 3s stop, deterministic in simulation time.
      elapsed = 4.0 * std::floor(elapsed / 7.0) + std::min(4.0, std::fmod(elapsed, 7.0));
    }
    const double travel = std::fmod(speed_ * elapsed, 2.0 * length_);
    const double displacement = travel <= length_ ? travel : 2.0 * length_ - travel;
    model_.SetWorldPoseCmd(ecm, ignition::math::Pose3d(
      x_ + dx_ * displacement, y_ + dy_ * displacement, z_, 0, 0, 0));
  }

  void PostUpdate(const ignition::gazebo::UpdateInfo & info,
    const ignition::gazebo::EntityComponentManager & ecm) override
  {
    if (info.paused || !running_) { return; }
    const double now = std::chrono::duration<double>(info.simTime).count();
    if (has_truth_ && now - truth_time_ < 0.05) { return; }
    // Actual simulated pose after physics, not the requested path pose.
    const auto pose = ignition::gazebo::worldPose(model_.Entity(), ecm);
    ignition::msgs::Odometry truth;
    const auto sec = static_cast<std::int64_t>(std::floor(now));
    truth.mutable_header()->mutable_stamp()->set_sec(sec);
    truth.mutable_header()->mutable_stamp()->set_nsec(static_cast<int>((now - sec) * 1.0e9));
    auto * frame = truth.mutable_header()->add_data();
    frame->set_key("frame_id"); frame->add_value("map");
    auto * child = truth.mutable_header()->add_data();
    child->set_key("child_frame_id"); child->add_value("dynamic_target");
    truth.mutable_pose()->mutable_position()->set_x(pose.Pos().X());
    truth.mutable_pose()->mutable_position()->set_y(pose.Pos().Y());
    truth.mutable_pose()->mutable_position()->set_z(pose.Pos().Z());
    truth.mutable_pose()->mutable_orientation()->set_w(pose.Rot().W());
    truth.mutable_pose()->mutable_orientation()->set_x(pose.Rot().X());
    truth.mutable_pose()->mutable_orientation()->set_y(pose.Rot().Y());
    truth.mutable_pose()->mutable_orientation()->set_z(pose.Rot().Z());
    if (has_truth_ && now > truth_time_) {
      const auto velocity = (pose.Pos() - truth_position_) / (now - truth_time_);
      truth.mutable_twist()->mutable_linear()->set_x(velocity.X());
      truth.mutable_twist()->mutable_linear()->set_y(velocity.Y());
    }
    publisher_.Publish(truth);
    truth_time_ = now; truth_position_ = pose.Pos(); has_truth_ = true;
  }

private:
  void PickRandomSegment(double now)
  {
    std::uniform_real_distribution<double> x(2.0, 10.0), y(3.0, 12.0);
    do { random_goal_.Set(x(random_), y(random_)); }
    while ((random_goal_ - random_start_).Length() < 1.0);
    std::uniform_real_distribution<double> velocity(std::min(0.5, speed_), speed_);
    start_time_ = now;
    segment_end_ = now + (random_goal_ - random_start_).Length() / velocity(random_);
  }

  void OnRun(const ignition::msgs::Boolean & message) { requested_.store(message.data()); }
  ignition::gazebo::Model model_{ignition::gazebo::kNullEntity};
  ignition::transport::Node transport_;
  ignition::transport::Node::Publisher publisher_;
  std::atomic<bool> requested_{false};
  bool running_{false}, has_truth_{false}, stop_go_{false}, random_walk_{false};
  unsigned int seed_{0};
  std::mt19937 random_;
  ignition::math::Vector2d random_start_, random_goal_;
  double segment_end_{0.0};
  double x_{6.0}, y_{5.3}, z_{0.4}, dx_{0.0}, dy_{1.0};
  double speed_{1.2}, length_{4.0}, start_time_{0.0}, last_time_{0.0}, truth_time_{0.0};
  ignition::math::Vector3d truth_position_;
};
}  // namespace sentry_simulation

IGNITION_ADD_PLUGIN(sentry_simulation::DynamicObstacleMotion,
  ignition::gazebo::System, sentry_simulation::DynamicObstacleMotion::ISystemConfigure,
  sentry_simulation::DynamicObstacleMotion::ISystemPreUpdate,
  sentry_simulation::DynamicObstacleMotion::ISystemPostUpdate)
IGNITION_ADD_PLUGIN_ALIAS(sentry_simulation::DynamicObstacleMotion, "sentry_simulation::DynamicObstacleMotion")
