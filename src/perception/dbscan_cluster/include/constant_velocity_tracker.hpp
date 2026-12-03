#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <stdexcept>
#include <tuple>
#include <vector>

#include <Eigen/Cholesky>
#include "data_types.hpp"

namespace DBSCANCluster {

// Opt-in LiDAR-only tracker. The existing CA/vision tracker stays unchanged
// until this core has passed its tests and its ROS integration is enabled.
class ConstantVelocityTracker
{
public:
  struct Config {
    double acceleration_spectral_density{1.0};  // m^2/s^3, continuous white acceleration
    double position_variance{0.01};             // m^2, each observation axis
    double chi_square_gate{9.210340371976184};   // 2 DOF, 99% chi-square gate
    double distance_gate{0.75};                 // m, also bound association spatially
    double max_age_sec{0.4};
    double reset_gap_sec{1.0};
    int max_missed_frames{3};
    double dynamic_speed{0.25};                 // m/s
    double dynamic_displacement{0.20};          // m over motion_window_sec
    double motion_window_sec{0.8};
    int confirmation_frames{3};
    int stop_frames{3};
    double size_alpha{0.2};
    double orientation_alpha{0.2};
  };
  struct Result {
    Detected_Obj object;
    std::int64_t observation_ns{0};
    std::int64_t state_ns{0};
    bool predicted{false};
  };

  ConstantVelocityTracker() = default;
  explicit ConstantVelocityTracker(const Config & config) : config_(config)
  {
    if (!(std::isfinite(config.acceleration_spectral_density) &&
          config.acceleration_spectral_density > 0.0 &&
          std::isfinite(config.position_variance) && config.position_variance > 0.0 &&
          std::isfinite(config.chi_square_gate) && config.chi_square_gate > 0.0 &&
          std::isfinite(config.distance_gate) && config.distance_gate > 0.0 &&
          std::isfinite(config.max_age_sec) && config.max_age_sec > 0.0 &&
          std::isfinite(config.reset_gap_sec) && config.reset_gap_sec > config.max_age_sec &&
          std::isfinite(config.dynamic_speed) && config.dynamic_speed > 0.0 &&
          std::isfinite(config.dynamic_displacement) && config.dynamic_displacement > 0.0 &&
          std::isfinite(config.motion_window_sec) && config.motion_window_sec > 0.0 &&
          config.max_missed_frames >= 0 && config.confirmation_frames > 0 &&
          config.stop_frames > 0 && config.size_alpha > 0.0 && config.size_alpha <= 1.0 &&
          config.orientation_alpha > 0.0 && config.orientation_alpha <= 1.0)) {
      throw std::invalid_argument("invalid CV tracker configuration");
    }
  }

  bool update(const std::vector<Detected_Obj> & detections, std::int64_t stamp_ns)
  {
    if (stamp_ns <= 0 || (has_stamp_ && stamp_ns <= last_stamp_ns_)) { return false; }
    for (const auto & detection : detections) {
      if (!valid(detection)) { return false; }
    }
    if (has_stamp_ && seconds(stamp_ns - last_stamp_ns_) > config_.reset_gap_sec) {
      reset();
    }
    expire(stamp_ns);
    const double dt = has_stamp_ ? seconds(stamp_ns - last_stamp_ns_) : 0.0;
    last_stamp_ns_ = stamp_ns;
    has_stamp_ = true;
    const Eigen::Matrix4d transition = transitionMatrix(dt);
    const Eigen::Matrix4d process_noise = processNoise(dt);
    for (auto & track : tracks_) {
      track.state = transition * track.state;
      track.covariance = transition * track.covariance * transition.transpose() + process_noise;
    }
    std::vector<std::tuple<double, std::size_t, std::size_t>> pairs;
    for (std::size_t i = 0; i < tracks_.size(); ++i) {
      const auto & track = tracks_[i];
      const Eigen::Matrix2d innovation_covariance =
        track.covariance.topLeftCorner<2, 2>() +
        config_.position_variance * Eigen::Matrix2d::Identity();
      const Eigen::LDLT<Eigen::Matrix2d> solver(innovation_covariance);
      if (solver.info() != Eigen::Success || !solver.isPositive()) { continue; }
      for (std::size_t j = 0; j < detections.size(); ++j) {
        const Eigen::Vector2d innovation =
          detections[j].centroid.head<2>().cast<double>() - track.state.head<2>();
        const double distance = innovation.norm();
        const double nis = innovation.dot(solver.solve(innovation));
        if (!std::isfinite(nis) || nis > config_.chi_square_gate ||
            distance > config_.distance_gate) { continue; }
        // IoU uses the world-axis AABBs enclosing the oriented footprints.
        const double cost = 0.7 * distance / config_.distance_gate +
          0.3 * (1.0 - footprintIou(track, detections[j]));
        pairs.emplace_back(cost, i, j);
      }
    }
    std::sort(pairs.begin(), pairs.end());
    std::vector<bool> track_used(tracks_.size(), false), detection_used(detections.size(), false);
    for (const auto & pair : pairs) {
      const auto i = std::get<1>(pair), j = std::get<2>(pair);
      if (track_used[i] || detection_used[j]) { continue; }
      correct(tracks_[i], detections[j], stamp_ns);
      track_used[i] = true;
      detection_used[j] = true;
    }
    for (std::size_t i = 0; i < tracks_.size(); ++i) {
      if (!track_used[i]) {
        ++tracks_[i].misses;
        tracks_[i].moving_frames = 0;
      }
    }
    tracks_.erase(std::remove_if(tracks_.begin(), tracks_.end(), [this](const Track & track) {
      return track.misses > config_.max_missed_frames;
    }), tracks_.end());
    for (std::size_t j = 0; j < detections.size(); ++j) {
      if (detection_used[j]) { continue; }
      Track track;
      track.geometry = detections[j];
      track.geometry.orientation.normalize();
      track.geometry.track_id = next_id_++;
      track.geometry.dynamic_confirmed = false;
      track.state.head<2>() = detections[j].centroid.head<2>().cast<double>();
      track.covariance.topLeftCorner<2, 2>() *= config_.position_variance;
      track.covariance.bottomRightCorner<2, 2>() *= 4.0;
      track.observation_ns = stamp_ns;
      track.history.emplace_back(stamp_ns, track.state.head<2>());
      tracks_.push_back(track);
    }
    return true;
  }

  // Clock-driven maintenance does not count missing sensor frames or fabricate
  // measurements. Prediction always remains bounded by the last real sighting.
  void expire(std::int64_t now_ns)
  {
    if (has_stamp_ && now_ns < last_stamp_ns_) { reset(); return; }
    tracks_.erase(std::remove_if(tracks_.begin(), tracks_.end(), [&](const Track & track) {
      return seconds(now_ns - track.observation_ns) >= config_.max_age_sec;
    }), tracks_.end());
  }
  void reset() { tracks_.clear(); has_stamp_ = false; last_stamp_ns_ = 0; }

  std::vector<Result> snapshot(std::int64_t now_ns) const
  {
    std::vector<Result> results;
    if (!has_stamp_ || now_ns < last_stamp_ns_) { return results; }
    for (const auto & track : tracks_) {
      if (seconds(now_ns - track.observation_ns) >= config_.max_age_sec) { continue; }
      Result result;
      result.object = track.geometry;
      const Eigen::Vector4d state = transitionMatrix(seconds(now_ns - last_stamp_ns_)) * track.state;
      result.object.centroid.head<2>() = state.head<2>().cast<float>();
      result.object.vx = static_cast<float>(state(2));
      result.object.vy = static_cast<float>(state(3));
      result.object.speed = static_cast<float>(state.tail<2>().norm());
      result.observation_ns = track.observation_ns;
      result.state_ns = now_ns;
      result.predicted = now_ns != track.observation_ns;
      results.push_back(result);
    }
    return results;
  }

private:
  struct Track {
    Detected_Obj geometry;
    Eigen::Vector4d state{Eigen::Vector4d::Zero()};
    Eigen::Matrix4d covariance{Eigen::Matrix4d::Identity()};
    std::int64_t observation_ns{0};
    int misses{0};
    int moving_frames{0};
    int stopped_frames{0};
    std::deque<std::pair<std::int64_t, Eigen::Vector2d>> history;
  };
  static double seconds(std::int64_t ns) { return static_cast<double>(ns) * 1.0e-9; }
  static bool valid(const Detected_Obj & object)
  {
    return object.centroid.allFinite() && object.size.allFinite() &&
      (object.size.array() > 0.0f).all() && object.orientation.coeffs().allFinite() &&
      object.orientation.norm() > 1.0e-6f;
  }
  static Eigen::Matrix4d transitionMatrix(double dt)
  {
    Eigen::Matrix4d matrix = Eigen::Matrix4d::Identity();
    matrix(0, 2) = dt; matrix(1, 3) = dt;
    return matrix;
  }
  Eigen::Matrix4d processNoise(double dt) const
  {
    Eigen::Matrix4d noise = Eigen::Matrix4d::Zero();
    for (int axis = 0; axis < 2; ++axis) {
      noise(axis, axis) = dt * dt * dt / 3.0;
      noise(axis, axis + 2) = noise(axis + 2, axis) = dt * dt / 2.0;
      noise(axis + 2, axis + 2) = dt;
    }
    return config_.acceleration_spectral_density * noise;
  }
  static Eigen::Vector2d footprintHalfSize(const Detected_Obj & object)
  {
    const Eigen::Matrix3f rotation = object.orientation.normalized().toRotationMatrix();
    return (0.5f * rotation.topLeftCorner<2, 2>().cwiseAbs() * object.size.head<2>()).cast<double>();
  }
  static double footprintIou(const Track & track, const Detected_Obj & object)
  {
    const Eigen::Vector2d a = footprintHalfSize(track.geometry), b = footprintHalfSize(object);
    const Eigen::Vector2d center = object.centroid.head<2>().cast<double>();
    const Eigen::Vector2d upper = (track.state.head<2>() + a).cwiseMin(center + b);
    const Eigen::Vector2d lower = (track.state.head<2>() - a).cwiseMax(center - b);
    const double intersection = (upper - lower).cwiseMax(0.0).prod();
    return intersection / std::max(1.0e-12, 4.0 * a.prod() + 4.0 * b.prod() - intersection);
  }
  void correct(Track & track, const Detected_Obj & object, std::int64_t stamp_ns)
  {
    const Eigen::Matrix2d measurement_noise = config_.position_variance * Eigen::Matrix2d::Identity();
    const Eigen::Matrix2d innovation_covariance = track.covariance.topLeftCorner<2, 2>() + measurement_noise;
    const Eigen::Matrix<double, 4, 2> gain =
      innovation_covariance.ldlt().solve(track.covariance.leftCols<2>().transpose()).transpose();
    track.state += gain * (object.centroid.head<2>().cast<double>() - track.state.head<2>());
    Eigen::Matrix4d residual = Eigen::Matrix4d::Identity();
    residual.leftCols<2>() -= gain;
    // Joseph form retains covariance symmetry and positive semidefiniteness.
    track.covariance = residual * track.covariance * residual.transpose() +
      gain * measurement_noise * gain.transpose();
    track.covariance = (0.5 * (track.covariance + track.covariance.transpose())).eval();
    track.geometry.centroid.z() = object.centroid.z();
    track.geometry.size = ((1.0 - config_.size_alpha) * track.geometry.size +
      config_.size_alpha * object.size).eval();
    // XY PCA frames are equivalent under pi, not just quaternion sign reversal.
    Eigen::Quaternionf target = object.orientation.normalized();
    const Eigen::Quaternionf alternate = target *
      Eigen::Quaternionf(Eigen::AngleAxisf(static_cast<float>(std::acos(-1.0)), Eigen::Vector3f::UnitZ()));
    if (std::abs(track.geometry.orientation.dot(alternate)) >
        std::abs(track.geometry.orientation.dot(target))) { target = alternate; }
    if (track.geometry.orientation.dot(target) < 0.0f) { target.coeffs() *= -1.0f; }
    if (object.size.x() > 1.1f * object.size.y()) {
      track.geometry.orientation = track.geometry.orientation.slerp(
        static_cast<float>(config_.orientation_alpha), target).normalized();
    }
    track.misses = 0;
    track.observation_ns = stamp_ns;
    track.history.emplace_back(stamp_ns, object.centroid.head<2>().cast<double>());
    while (track.history.size() > 1 &&
           seconds(stamp_ns - track.history.front().first) > config_.motion_window_sec) {
      track.history.pop_front();
    }
    const double displacement = (object.centroid.head<2>().cast<double>() -
      track.history.front().second).norm();
    const double speed = track.state.tail<2>().norm();
    track.moving_frames = speed >= config_.dynamic_speed ? track.moving_frames + 1 : 0;
    if (track.moving_frames >= config_.confirmation_frames &&
        displacement >= config_.dynamic_displacement) {
      track.geometry.dynamic_confirmed = true;
    }
    track.stopped_frames = speed < 0.5 * config_.dynamic_speed ? track.stopped_frames + 1 : 0;
    if (track.stopped_frames >= config_.stop_frames) {
      track.geometry.dynamic_confirmed = false;
      track.moving_frames = 0;
    }
  }
  Config config_;
  std::vector<Track> tracks_;
  bool has_stamp_{false};
  std::int64_t last_stamp_ns_{0};
  int next_id_{0};
};
}  // namespace DBSCANCluster
