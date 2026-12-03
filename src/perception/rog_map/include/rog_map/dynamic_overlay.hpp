#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <vector>
#include <Eigen/Core>

namespace rog_map {
struct DynamicBox {
  int id{0};
  Eigen::Vector2d position{Eigen::Vector2d::Zero()};
  Eigen::Vector2d size{Eigen::Vector2d::Zero()};
  Eigen::Vector2d velocity{Eigen::Vector2d::Zero()};
  double yaw{0.0};
  double observation_stamp{0.0};
  double state_stamp{0.0};
  bool dynamic_confirmed{false};
};

struct DynamicPredictionConfig {
  bool enable{true};
  double horizon_sec{0.5};
  double min_speed{0.25};
  double max_speed{4.0};
  double max_state_age_sec{0.4};
  double geometry_margin{0.0};
  double uncertainty_margin{0.05};
};

// Preserve prior/real obstacles and the existing UNKNOWN traversal policy.
// Expiration is never a measurement proving FREE, even when UNKNOWN is allowed.
inline std::vector<std::uint8_t> mergeDynamicMasks(std::vector<std::uint8_t> & mask,
  std::vector<std::uint8_t> & values, const std::vector<std::uint8_t> & current,
  const std::vector<std::uint8_t> & prediction, const std::vector<std::uint8_t> & unobserved,
  bool unknown_as_occupied, std::vector<std::uint8_t> * geometry_values = nullptr)
{
  if (values.size() != mask.size() || current.size() != mask.size() ||
      prediction.size() != mask.size() || unobserved.size() != mask.size()) {
    throw std::invalid_argument("dynamic mask geometry mismatch");
  }
  auto geometry = mask;
  if (geometry_values) { *geometry_values = values; }
  for (std::size_t i = 0; i < mask.size(); ++i) {
    const bool real_blocked = !geometry[i] || !current[i];
    geometry[i] = !real_blocked && (!unknown_as_occupied || unobserved[i]) ? 1U : 0U;
    if (geometry_values) {
      if (!real_blocked && !unobserved[i]) { (*geometry_values)[i] = 255U; }
      else if (!geometry[i]) { (*geometry_values)[i] = 254U; }
    }
    mask[i] = geometry[i] && prediction[i] ? 1U : 0U;
    if (!real_blocked && prediction[i] && !unobserved[i]) {
      values[i] = 255U;
    } else if (!mask[i]) {
      values[i] = 254U;
    }
  }
  return geometry;
}

// Occupancy mask convention: zero=blocked, one=unblocked. No removal ever
// modifies static evidence: callers rebuild these independent masks each tick.
inline void rasterizeDynamicBoxes(const std::vector<DynamicBox> & boxes,
  const DynamicPredictionConfig & config, double now, int width, int height,
  double resolution, const Eigen::Vector2d & origin,
  std::vector<std::uint8_t> & current_mask, std::vector<std::uint8_t> & prediction_mask)
{
  if (width <= 0 || height <= 0 || !(std::isfinite(resolution) && resolution > 0.0) ||
      !std::isfinite(now) || !origin.allFinite() ||
      !(std::isfinite(config.horizon_sec) && config.horizon_sec >= 0.0 && config.horizon_sec <= 1.0 &&
        std::isfinite(config.min_speed) && config.min_speed >= 0.0 &&
        std::isfinite(config.max_speed) && config.max_speed > 0.0 &&
        std::isfinite(config.max_state_age_sec) && config.max_state_age_sec > 0.0 &&
        std::isfinite(config.geometry_margin) && config.geometry_margin >= 0.0 &&
        std::isfinite(config.uncertainty_margin) && config.uncertainty_margin >= 0.0)) {
    throw std::invalid_argument("invalid dynamic overlay geometry/configuration");
  }
  const auto count = static_cast<std::size_t>(width) * static_cast<std::size_t>(height);
  current_mask.assign(count, 1U);
  prediction_mask.assign(count, 1U);
  auto draw = [&](const DynamicBox & box, const Eigen::Vector2d & center,
      double margin, std::vector<std::uint8_t> & mask) {
    const double c = std::cos(box.yaw), s = std::sin(box.yaw);
    // Mark every grid square touched by the box, using a conservative cell
    // circumradius, rather than losing thin objects between cell centers.
    const Eigen::Vector2d half = 0.5 * box.size.array().matrix() +
      Eigen::Vector2d::Constant(margin + resolution * std::sqrt(0.5));
    const Eigen::Vector2d extent(std::abs(c) * half.x() + std::abs(s) * half.y(),
      std::abs(s) * half.x() + std::abs(c) * half.y());
    const Eigen::Vector2d lower = ((center - extent - origin) / resolution).array().floor();
    const Eigen::Vector2d upper = ((center + extent - origin) / resolution).array().floor();
    // Clamp in floating point before casting, including far out-of-window boxes.
    const int x0 = static_cast<int>(std::clamp(lower.x(), 0.0, static_cast<double>(width)));
    const int x1 = static_cast<int>(std::clamp(upper.x(), -1.0, static_cast<double>(width - 1)));
    const int y0 = static_cast<int>(std::clamp(lower.y(), 0.0, static_cast<double>(height)));
    const int y1 = static_cast<int>(std::clamp(upper.y(), -1.0, static_cast<double>(height - 1)));
    for (int y = y0; y <= y1; ++y) {
      for (int x = x0; x <= x1; ++x) {
        const Eigen::Vector2d delta = origin +
          resolution * Eigen::Vector2d(x + 0.5, y + 0.5) - center;
        const double local_x = c * delta.x() + s * delta.y();
        const double local_y = -s * delta.x() + c * delta.y();
        if (std::abs(local_x) <= half.x() && std::abs(local_y) <= half.y()) {
          mask[static_cast<std::size_t>(y) * width + x] = 0U;
        }
      }
    }
  };
  for (const auto & box : boxes) {
    const double age = now - box.observation_stamp;
    if (!box.position.allFinite() || !box.size.allFinite() ||
        !(box.size.x() > 0.0 && box.size.y() > 0.0) || !std::isfinite(box.yaw) ||
        !std::isfinite(age) || age < 0.0 || age >= config.max_state_age_sec ||
        !std::isfinite(box.state_stamp) || box.state_stamp > now ||
        box.state_stamp < box.observation_stamp) { continue; }
    // An unreliable velocity never makes the currently observed geometry free.
    const double speed = box.velocity.norm();
    const bool reliable = box.dynamic_confirmed && box.velocity.allFinite() &&
      speed >= config.min_speed && speed <= config.max_speed;
    const Eigen::Vector2d velocity = reliable ? box.velocity : Eigen::Vector2d::Zero().eval();
    const Eigen::Vector2d current = box.position + velocity * (now - box.state_stamp);
    draw(box, current, config.geometry_margin, current_mask);
    if (!config.enable || !reliable || config.horizon_sec == 0.0) { continue; }
    // Adjacent predicted boxes move at most half a cell. Add half a sampling
    // step as geometric margin so the swept union has no temporal gaps.
    const int steps = std::max(1, static_cast<int>(std::ceil(
      speed * config.horizon_sec / (0.5 * resolution))));
    const double step_margin = 0.5 * speed * config.horizon_sec / steps;
    for (int i = 0; i <= steps; ++i) {
      const double tau = config.horizon_sec * i / steps;
      draw(box, current + velocity * tau,
        config.geometry_margin + config.uncertainty_margin + step_margin, prediction_mask);
    }
  }
}
}  // namespace rog_map
