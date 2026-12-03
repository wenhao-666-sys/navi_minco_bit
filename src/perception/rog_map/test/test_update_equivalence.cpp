// Deterministic full-map regression and optional offline timing probe.
// No subscriptions, serial devices, simulation truth, or navigation commands.
#include <rog_map/rog_map.h>
#include <rclcpp/rclcpp.hpp>

#include <iomanip>
#include <iostream>
#include <random>
#include <stdexcept>

namespace {
class Probe : public rog_map::ROGMap
{
public:
  Probe(int threads, bool dynamic, bool large, int batch, bool no_rays)
  {
    const double size = large ? 10.0 : 3.0;
    rclcpp::NodeOptions options;
    options.parameter_overrides({
      {"r.resolution", large ? 0.05 : 0.1},
      {"r.inflation_resolution", large ? 0.05 : 0.1},
      {"r.map_size", std::vector<double>{size, size, large ? 3.0 : 2.0}},
      {"r.raycasting.local_update_box", std::vector<double>{size, size, large ? 3.0 : 2.0}},
      {"r.raycasting.ray_range", std::vector<double>{0.03, 10.0}},
      {"r.raycasting.p_hit", 0.9}, {"r.raycasting.p_miss", 0.45},
      {"r.raycasting.p_free", 0.499}, {"r.raycasting.p_occ", 0.85},
      {"r.raycasting.batch_update_size", batch},
      {"r.raycasting.enable", !no_rays},
      {"r.performance.parallel_raycast_enable", threads > 1},
      {"r.performance.raycast_num_threads", threads},
      {"r.point_filt_num", 1}, {"r.dynamic.enable", dynamic},
      {"r.dynamic.ground_margin", 0.0}, {"r.dynamic.max_height", 2.0},
      {"r.virtual_ground_height", -1.0}, {"r.virtual_ceil_height", 2.0},
      {"r.decay.enable", true}, {"r.decay.keep_time", 0.2},
      {"r.decay.clear_time", 0.5}, {"r.performance.dirty_column_enable", true},
      {"r.performance.enable", false}, {"r.performance.print_enable", false}});
    auto node = std::make_shared<rclcpp::Node>("rog_map_update_test", options);
    cfg_.loadFromRosNode(node, "r");
    init();
  }

  void update(const rog_map::PointCloud & cloud, const rog_map::Vec3f & position, double now)
  {
    now_ = now;
    updateMapInternal(cloud, {position, Eigen::Quaterniond::Identity()},
      static_cast<std::int64_t>(now * 1.e9));
  }

  void checkPositiveMiss()
  {
    // A positive log-odds miss must not take the saturated-FREE shortcut.
    resetLocalMap();
    cfg_.l_miss = 0.7;
    rog_map::Vec3i id(0, 0, 3);
    const int slot = getHashIndexFromGlobalIndex(id);
    occupancy_buffer_[slot] = cfg_.l_min;
    insertUpdateCandidate(id, false);
    const float expected = cfg_.l_min + cfg_.l_miss;
    probabilisticMapFromCache();
    if (std::abs(occupancy_buffer_[slot] - expected) > 1.e-6F) {
      throw std::runtime_error("positive miss incorrectly kept saturated FREE");
    }
  }

  void checkCountWrap()
  {
    resetLocalMap();
    runtime_stats_ = rog_map::RuntimeStats{};
    const rog_map::Vec3f sensor = local_map_origin_d_;
    // Use cell centers so float PointXYZI rounding cannot put the test's
    // reconstructed point on the other side of an exact grid boundary.
    const rog_map::Vec3f endpoint = sensor + rog_map::Vec3f(0.55, 0.15, 0.15);
    pcl::PointXYZI point;
    point.x = endpoint.x(); point.y = endpoint.y(); point.z = endpoint.z(); point.intensity = 10.F;
    rog_map::PointCloud cloud;
    cloud.assign(70000, point);
    updateLocalBox(sensor);
    raycastProcess(cloud, sensor);
    rog_map::Vec3i id;
    posToGlobalIndex(rog_map::Vec3f(point.x, point.y, point.z), id);
    if (raycast_data_.hit_cnt[getHashIndexFromGlobalIndex(id)] != static_cast<uint16_t>(70000) ||
        runtime_stats_.hit_count != 70000.0) {
      throw std::runtime_error("duplicate hit counts differ: endpoint=" +
        std::to_string(raycast_data_.hit_cnt[getHashIndexFromGlobalIndex(id)]) +
        ", total=" + std::to_string(runtime_stats_.hit_count) +
        ", used=" + std::to_string(runtime_stats_.raycast_used_point_count));
    }
    probabilisticMapFromCache();
    std::cout << "CHECK_WRAP " << digest() << '\n';
  }

  std::uint64_t digest() const
  {
    std::uint64_t hash = 1469598103934665603ULL;
    auto add = [&hash](const auto & value) {
      const auto * data = reinterpret_cast<const unsigned char *>(&value);
      for (size_t i = 0; i < sizeof(value); ++i) { hash = (hash ^ data[i]) * 1099511628211ULL; }
    };
    for (int a = 0; a < 3; ++a) { add(local_map_origin_i_[a]); }
    for (size_t slot = 0; slot < occupancy_buffer_.size(); ++slot) {
      add(occupancy_buffer_[slot]); add(last_hit_time_[slot]); add(last_update_time_[slot]);
      add(raycast_data_.operation_cnt[slot]); add(raycast_data_.hit_cnt[slot]);
    }
    for (int x = local_map_bound_min_i_.x(); x <= local_map_bound_max_i_.x(); ++x) {
      for (int y = local_map_bound_min_i_.y(); y <= local_map_bound_max_i_.y(); ++y) {
        for (int z = local_map_bound_min_i_.z(); z <= local_map_bound_max_i_.z(); ++z) {
          const rog_map::Vec3i id(x, y, z);
          rog_map::Vec3f position; globalIndexToPos(id, position);
          add(isOccupiedInflate(position));
          if (cfg_.unk_inflation_en) { add(isUnknownInflate(position)); }
          if (!dynamic_evidence_) { continue; }
          const auto * cell = dynamic_evidence_->find({{x, y, z}});
          add(cell != nullptr);
          if (cell) {
            add(cell->free_count); add(cell->ever_free); add(cell->occupied); add(cell->transient);
            add(cell->last_sequence); add(cell->first_hit_ns); add(cell->last_hit_ns);
          }
        }
      }
    }
    auto candidates = dynamic_frame_.candidates, promoted = dynamic_frame_.promoted;
    std::sort(candidates.begin(), candidates.end()); std::sort(promoted.begin(), promoted.end());
    add(candidates.size()); add(promoted.size());
    for (const auto & key : candidates) { for (int v : key) { add(v); } }
    for (const auto & key : promoted) { for (int v : key) { add(v); } }
    for (const auto & cell : layer_->cells()) {
      add(cell.type); add(cell.raw_type); add(cell.base_type); add(cell.pending_type);
      add(cell.value); add(cell.mask); add(cell.pending_count); add(cell.confidence);
      add(cell.occupied_z_min_abs); add(cell.occupied_z_max_abs); add(cell.height_delta);
      add(cell.vertical_occupancy_ratio); add(cell.raw_reason); add(cell.traversable);
      add(cell.hole_filled); add(cell.last_hit_time); add(cell.last_update_time);
      add(cell.occupied_clear_deadline);
    }
    for (unsigned int y = 0; y < query_->sizeY(); ++y) {
      for (unsigned int x = 0; x < query_->sizeX(); ++x) {
        double wx, wy; query_->mapToWorld(x, y, wx, wy);
        const auto result = query_->query(rog_map::Vec3f(wx, wy, 0.0));
        add(result.ok); add(result.status); add(result.distance);
        for (int a = 0; a < 3; ++a) { add(result.gradient[a]); }
      }
    }
    return hash;
  }

private:
  const double getSystemWalltimeNow() override { return now_; }
  double now_{1.0};
};
}  // namespace

int main(int argc, char ** argv)
{
  try {
    const int threads = argc > 1 ? std::stoi(argv[1]) : 1;
    const bool dynamic = argc <= 2 || std::stoi(argv[2]) != 0;
    const bool large = argc > 3 && std::stoi(argv[3]) != 0;
    const int batch = argc > 4 ? std::stoi(argv[4]) : 1;
    const bool no_rays = argc > 5 && std::stoi(argv[5]) != 0;
    rclcpp::init(0, nullptr);
    Probe map(threads, dynamic, large, batch, no_rays);
    std::mt19937 rng(5423);
    std::uniform_real_distribution<float> xy(-6.F, 6.F), z(-1.4F, 2.4F);
    for (int frame = 0; frame < 48; ++frame) {
      // Negative coordinates, circular wrap, out-of-window reset, disappearance,
      // repeated hits/rays, clipped rays, batch carry, and moving endpoints.
      const double shift = frame < 16 ? 0.0 : (frame < 32 ? -0.7 : 1.2);
      const rog_map::Vec3f sensor(shift, shift * 0.5, 0.3);
      rog_map::PointCloud cloud;
      const int count = (frame % 13 == 12) ? 0 : (large ? 5000 : 700);
      for (int i = 0; i < count; ++i) {
        pcl::PointXYZI point;
        point.x = xy(rng) + shift; point.y = xy(rng) + shift * 0.5;
        point.z = z(rng); point.intensity = 10.F;
        if (i % 4 == 0) { point.x = shift + 0.8F; point.y = shift * 0.5F + 0.2F; point.z = 0.4F; }
        cloud.push_back(point);
      }
      map.update(cloud, sensor, 1.0 + frame * 0.1);
      const auto stats = map.runtimeStats();
      std::cout << "FRAME " << frame << ' ' << map.digest() << ' ' << std::setprecision(9)
                << stats.raycast_time << ' ' << stats.prob_update_time << ' '
                << stats.dynamic_extract_time_ms << ' ' << stats.projection_time << ' '
                << stats.total_update_time << '\n';
    }
    if (argc > 6 && std::stoi(argv[6]) != 0) {
      map.checkCountWrap();
      map.checkPositiveMiss();
    }
    rclcpp::shutdown();
    return 0;
  } catch (const std::exception & e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
