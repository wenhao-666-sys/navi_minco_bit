#include <algorithm>
#include <cmath>
#include <functional>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

#include "constant_velocity_tracker.hpp"
#include "dbscan_cluster.hpp"
#include <rog_map/dynamic_evidence.hpp>
#include <rog_map/dynamic_overlay.hpp>
#include <rog_map/query_adapter.hpp>

namespace {
using Evidence = rog_map::DynamicEvidence;
using Tracker = DBSCANCluster::ConstantVelocityTracker;
using Object = DBSCANCluster::Detected_Obj;
constexpr std::int64_t step = 100000000;
const Evidence::Key a{{0, 0, 0}}, b{{1, 0, 0}};

void require(bool condition, const std::string & message)
{
  if (!condition) { throw std::runtime_error(message); }
}
Object object(float x, float y = 0.0f)
{
  Object result;
  result.centroid = Eigen::Vector3f(x, y, 0.5f);
  result.size = Eigen::Vector3f(0.6f, 0.3f, 0.8f);
  return result;
}
void warm(Evidence & evidence, const std::vector<Evidence::Key> & keys)
{
  std::vector<Evidence::Observation> observations;
  for (const auto & key : keys) { observations.push_back({key, Evidence::Evidence::KnownFree}); }
  for (int i = 1; i <= 5; ++i) { evidence.observe(i * step, observations); }
}
std::int64_t train(Tracker & tracker, double speed, int frames = 35)
{
  for (int i = 0; i < frames; ++i) {
    require(tracker.update({object(static_cast<float>(speed * i * 0.1))}, (i + 1) * step),
      "training frame rejected");
  }
  return frames * step;
}

void freeEvidenceAndIndependentFrames()
{
  Evidence evidence;
  evidence.observe(step, {{a, Evidence::Evidence::KnownFree}});
  for (int i = 0; i < 10; ++i) {
    require(!evidence.observe(step, {{a, Evidence::Evidence::KnownFree}}).accepted,
      "same frame counted repeatedly");
  }
  require(evidence.find(a)->free_count == 1 && !evidence.find(a)->ever_free,
    "duplicate observations created EVER_FREE");
  evidence.observe(2 * step, {});
  evidence.observe(3 * step, {{a, Evidence::Evidence::KnownFree}});
  require(evidence.find(a)->free_count == 2, "unobserved voxel was mistaken for contradictory evidence");
  evidence.observe(4 * step, {{a, Evidence::Evidence::Unknown}});
  require(evidence.find(a)->free_count == 0, "observed UNKNOWN failed to break free streak");
  evidence.observe(5 * step, {{a, Evidence::Evidence::KnownFree}});
  require(evidence.find(a)->free_count == 1, "free streak did not restart after contradiction");
  for (int i = 6; i <= 9; ++i) { evidence.observe(i * step, {{a, Evidence::Evidence::KnownFree}}); }
  require(evidence.find(a)->ever_free, "five independent free frames did not confirm history");
  require(evidence.observe(10 * step, {{a, Evidence::Evidence::Hit}}).candidates.size() == 1,
    "new obstacle in confirmed free space not detected");
}
void sameBatchIsNotHistoricalStatic()
{
  Evidence evidence;
  warm(evidence, {a, b});
  const auto frame = evidence.observe(6 * step,
    {{a, Evidence::Evidence::Hit}, {b, Evidence::Evidence::Hit}, {a, Evidence::Evidence::KnownFree}});
  require(frame.candidates.size() == 2, "same-batch hits suppressed each other or free ray defeated hit");
  const auto next = evidence.observe(7 * step, {{b, Evidence::Evidence::Hit}});
  require(next.candidates.size() == 1 && next.candidates.front() == b,
    "previous timestamp tail was merged into the current observation");
  require(evidence.active().size() == 2, "previous tail disappeared before its TTL");
}
void historicalStaticNeighborAndUnknown()
{
  Evidence evidence;
  warm(evidence, {a});
  evidence.observe(6 * step, {{b, Evidence::Evidence::Hit}});
  require(evidence.find(b)->occupied && !evidence.find(b)->transient,
    "unknown-area obstacle must remain ordinary occupied evidence");
  require(evidence.observe(7 * step, {{a, Evidence::Evidence::Hit}}).candidates.empty(),
    "historical 26-neighbor static constraint missing");
}
void ttlPauseAndClockReset()
{
  Evidence evidence;
  warm(evidence, {a});
  evidence.observe(6 * step, {{a, Evidence::Evidence::Hit}});
  require(!evidence.expire(6 * step), "paused simulation cleared evidence");
  require(!evidence.expire(8 * step), "TTL expired too early");
  require(evidence.expire(9 * step), "no-cloud clock maintenance did not expire evidence");
  require(!evidence.find(a)->occupied && evidence.find(a)->free_count == 0,
    "TTL was converted into a fabricated free measurement");
  require(evidence.unobserved().count(a) == 1,
    "TTL lost UNKNOWN risk and would expose an older free prior map");
  evidence.observe(10 * step, {{a, Evidence::Evidence::KnownFree}});
  require(evidence.unobserved().empty(), "real free evidence failed to clear UNKNOWN risk");
  require(!evidence.observe(5 * step, {{a, Evidence::Evidence::Hit}}).accepted,
    "out-of-order sensor message accepted");
  evidence.expire(step);
  require(evidence.find(a) == nullptr && evidence.unobserved().empty(),
    "time rollback did not reset historical state");
}
void slidingWindowAndStaticPromotion()
{
  Evidence evidence;
  warm(evidence, {a, b});
  evidence.retainWindow(b, b);
  require(evidence.find(a) == nullptr && evidence.find(b)->ever_free,
    "window removal lost retained state or retained evicted state");
  require(evidence.observe(6 * step, {{a, Evidence::Evidence::Hit}}).candidates.empty(),
    "re-entered voxel inherited old EVER_FREE");
  evidence.reset();
  warm(evidence, {a});
  for (int i = 6; i <= 31; ++i) { evidence.observe(i * step, {{a, Evidence::Evidence::Hit}}); }
  require(evidence.find(a)->occupied && !evidence.find(a)->transient,
    "continuous occupancy did not promote to static");
  evidence.observe(32 * step, {{a, Evidence::Evidence::KnownFree}});
  require(evidence.observe(33 * step, {{a, Evidence::Evidence::Hit}}).candidates.size() == 1,
    "static promotion permanently prevented renewed motion");
}
void sparseHitsDoNotPromote()
{
  Evidence evidence;
  warm(evidence, {a});
  for (int i = 6; i <= 42; i += 3) {
    evidence.observe(i * step, {{a, Evidence::Evidence::Hit}});
    require(evidence.find(a)->transient, "sparse hits were treated as continuous static occupancy");
  }
}
void movingObjectKeepsIdAndMeasuresVelocity()
{
  for (const double speed : {0.5, 1.2, 2.0}) {
    Tracker tracker;
    int id = -1;
    double absolute_error = 0.0;
    for (int i = 0; i < 40; ++i) {
      require(tracker.update({object(static_cast<float>(speed * i * 0.1))}, (i + 1) * step),
        "moving-object frame rejected");
      const auto results = tracker.snapshot((i + 1) * step);
      require(results.size() == 1, "single object lost or duplicated");
      if (id < 0) { id = results[0].object.track_id; }
      require(results[0].object.track_id == id, "unoccluded target changed ID");
      if (i >= 20) { absolute_error += std::abs(results[0].object.vx - speed); }
    }
    const auto result = tracker.snapshot(40 * step).front();
    require(absolute_error / 20.0 <= std::max(0.15, 0.20 * speed), "constant-speed MAE exceeded gate");
    require(result.object.dynamic_confirmed, "moving object never confirmed dynamic");
    require(std::abs(result.object.vy) < 0.05f, "x motion created persistent y velocity");
  }
}
void jitterDoesNotBecomeDynamic()
{
  Tracker tracker;
  for (int i = 0; i < 100; ++i) {
    const float jitter = i % 2 == 0 ? -0.05f : 0.05f;
    tracker.update({object(jitter, -jitter)}, (i + 1) * step);
    require(!tracker.snapshot((i + 1) * step).front().object.dynamic_confirmed,
      "controlled +/-5cm static jitter became dynamic");
  }
}
void dtAndMissingObservationAge()
{
  Tracker tracker;
  const auto stamp = train(tracker, 1.2);
  const auto before = tracker.snapshot(stamp).front();
  tracker.update({}, stamp + 3 * step);
  const auto predicted = tracker.snapshot(stamp + 3 * step).front();
  require(predicted.object.track_id == before.object.track_id && predicted.predicted,
    "temporary occlusion did not retain predicted track");
  require(std::abs(predicted.object.centroid.x() - before.object.centroid.x() - 0.3f * before.object.vx) < 0.01f,
    "real 0.3s interval was clamped to a fabricated dt");
  require(predicted.observation_ns == stamp, "prediction refreshed observation timestamp");
  tracker.expire(stamp + 5 * step);
  require(tracker.snapshot(stamp + 5 * step).empty(), "no-cloud timer did not delete stale track");
}
void gatesAndInvalidTimes()
{
  Tracker tracker;
  auto stamp = train(tracker, 0.0);
  const int original = tracker.snapshot(stamp).front().object.track_id;
  require(!tracker.update({object(0.0f)}, stamp), "duplicate stamp accepted");
  require(!tracker.update({object(0.0f)}, stamp - step), "out-of-order stamp accepted");
  tracker.update({object(0.70f)}, stamp + step);
  const auto gated = tracker.snapshot(stamp + step);
  require(gated.size() == 2, "chi-square outlier was associated despite being inside distance gate");
  const auto measured = std::find_if(gated.begin(), gated.end(), [](const auto & r) { return !r.predicted; });
  require(measured != gated.end() && measured->object.track_id != original,
    "outlier incorrectly reused old ID");
  auto invalid = object(0.0f);
  invalid.centroid.x() = std::numeric_limits<float>::quiet_NaN();
  require(!tracker.update({invalid}, stamp + 2 * step), "NaN detection corrupted filter");
  tracker.expire(step);
  require(tracker.snapshot(step).empty(), "clock rollback did not clear tracker");
  tracker.update({object(0.0f)}, 2 * step);
  require(tracker.snapshot(2 * step).front().object.track_id > original,
    "clock reset recycled IDs and could resurrect old markers");
}
void stopAndRestart()
{
  Tracker tracker;
  auto stamp = train(tracker, 1.2);
  const int id = tracker.snapshot(stamp).front().object.track_id;
  const float position = 1.2f * 34 * 0.1f;
  for (int i = 0; i < 30; ++i) { stamp += step; tracker.update({object(position)}, stamp); }
  require(!tracker.snapshot(stamp).front().object.dynamic_confirmed,
    "stopped target retained dynamic status forever");
  for (int i = 1; i <= 25; ++i) { stamp += step; tracker.update({object(position - i * 0.12f)}, stamp); }
  const auto result = tracker.snapshot(stamp).front();
  require(result.object.track_id == id && result.object.dynamic_confirmed && result.object.vx < -1.0f,
    "restart/reversal lost identity or failed to recover dynamic velocity");
}
void lidarIgnoresVisionPlaceholder()
{
  Tracker tracker;
  std::int64_t stamp = step;
  for (int i = 0; i < 35; ++i) {
    auto detection = object(i * 0.12f);
    detection.has_vision_match = true;
    detection.vision_vx = 0.0f;
    detection.vision_vy = 0.0f;
    tracker.update({detection}, stamp);
    if (i < 34) { stamp += step; }
  }
  require(tracker.snapshot(stamp).front().object.vx > 1.0f,
    "placeholder vision zero velocity contaminated LiDAR-only estimate");
}

void directionalSweepAndExpiry()
{
  rog_map::DynamicBox box;
  box.position = Eigen::Vector2d(0.0, 0.0); box.size = Eigen::Vector2d(0.4, 0.4);
  box.velocity = Eigen::Vector2d(1.2, 0.0); box.yaw = std::acos(-1.0) / 2.0;
  box.observation_stamp = box.state_stamp = 10.0; box.dynamic_confirmed = true;
  rog_map::DynamicPredictionConfig config;
  const Eigen::Vector2d origin(-5.0, -5.0);
  std::vector<std::uint8_t> current, prediction;
  auto index = [](double x, double y) {
    return static_cast<std::size_t>(std::floor((y + 5.0) / 0.05)) * 200 +
      static_cast<std::size_t>(std::floor((x + 5.0) / 0.05));
  };
  rog_map::rasterizeDynamicBoxes({box}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  require(current[index(0, 0)] == 0 && current[index(0.6, 0)] == 1,
    "current geometry was incorrectly inflated into the prediction region");
  require(prediction[index(0.65, 0)] == 0 && prediction[index(-0.65, 0)] == 1,
    "forward risk missing or OBB yaw used instead of velocity direction");
  for (double x = 0; x <= 0.75; x += 0.01) {
    require(prediction[index(x, 0)] == 0, "discrete sweep has a passable hole");
  }
  const auto forward_count = std::count(prediction.begin(), prediction.end(), 0U);
  box.velocity.x() = 2.0;
  rog_map::rasterizeDynamicBoxes({box}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  require(std::count(prediction.begin(), prediction.end(), 0U) > forward_count,
    "increased speed did not extend the prediction region");
  box.velocity.x() = -1.2;
  rog_map::rasterizeDynamicBoxes({box}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  require(prediction[index(-0.65, 0)] == 0 && prediction[index(0.65, 0)] == 1,
    "velocity reversal did not remove old-direction risk");
  config.enable = false;
  rog_map::rasterizeDynamicBoxes({box}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  require(std::count(prediction.begin(), prediction.end(), 0U) == 0 && current[index(0, 0)] == 0,
    "disabling prediction removed current collision geometry");
  config.enable = true;
  box.velocity.setZero();
  rog_map::rasterizeDynamicBoxes({box}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  require(std::count(prediction.begin(), prediction.end(), 0U) == 0,
    "stopped object retained a directed tail");
  rog_map::rasterizeDynamicBoxes({box}, config, 10.5, 200, 200, 0.05, origin, current, prediction);
  require(std::count(current.begin(), current.end(), 0U) == 0,
    "expired last observation continued to renew geometry");
}

void fusedFieldQueryAndOverlapRemoval()
{
  rog_map::DynamicBox first, second;
  first.size = second.size = Eigen::Vector2d(0.4, 0.4);
  first.position = Eigen::Vector2d(0.0, 0.0); second.position = Eigen::Vector2d(0.2, 0.0);
  first.observation_stamp = first.state_stamp = second.observation_stamp = second.state_stamp = 10.0;
  rog_map::DynamicPredictionConfig config;
  const Eigen::Vector2d origin(-5.0, -5.0);
  std::vector<std::uint8_t> current, prediction, base(40000, 1U);
  const std::size_t wall = 100 * 200 + 160;
  base[wall] = 0U;
  rog_map::rasterizeDynamicBoxes({first, second}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  auto field = std::make_shared<rog_map::DynamicLayer>();
  rog_map::QueryAdapter query;
  auto commit = [&]() {
    auto mask = base;
    for (std::size_t i = 0; i < mask.size(); ++i) { mask[i] = mask[i] && current[i] && prediction[i] ? 1U : 0U; }
    field->update(200, 200, 0.05, origin, mask, 0.0, 6.0, -3.0, true, rog_map::InterpolationMode::BILINEAR);
    auto snapshot = std::make_shared<rog_map::MapSnapshot>();
    snapshot->width = snapshot->height = 200; snapshot->resolution = 0.05;
    snapshot->origin_x = snapshot->origin_y = -5.0;
    snapshot->values.resize(mask.size());
    for (std::size_t i = 0; i < mask.size(); ++i) { snapshot->values[i] = mask[i] ? 0U : 254U; }
    snapshot->distances = field->distances(); snapshot->field_stale = false;
    query.update(snapshot, field);
  };
  commit();
  double distance = 0.0; Eigen::Vector3d gradient;
  require(query.evaluate(Eigen::Vector3d(0.1, 0.0, 0.0), distance, gradient) && distance < 0.0,
    "actual map query did not see negative distance inside fused obstacle");
  double near = 0.0, far = 0.0;
  require(query.evaluate(Eigen::Vector3d(0.8, 0.0, 0.0), near, gradient) && gradient.x() > 0.5,
    "query gradient did not point away from obstacle");
  require(query.evaluate(Eigen::Vector3d(1.1, 0.0, 0.0), far, gradient) && far > near,
    "free-space distance did not increase away from obstacle");
  rog_map::rasterizeDynamicBoxes({second}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  commit();
  require(query.evaluate(Eigen::Vector3d(0.2, 0.0, 0.0), distance, gradient) && distance < 0.0,
    "removing one overlapping target deleted the other target");
  rog_map::rasterizeDynamicBoxes({}, config, 10.0, 200, 200, 0.05, origin, current, prediction);
  commit();
  require(query.evaluate(Eigen::Vector3d(0.2, 0.0, 0.0), distance, gradient) && distance > 0.0,
    "removing targets did not restore field");
  require(query.value(160, 100) == 254U, "dynamic removal cleared the independent static wall");
}

void planarFaceAndMovingRangeCenter()
{
  DBSCANCluster::DBSCANClusterAlg cluster;
  DBSCANCluster::ClusterConfig config;
  config.z_min = -1.0f; config.z_max = 2.0f;
  config.dbscan_min_points = 4; config.min_cluster_size = 8;
  config.min_valid_size = .08f;
  pcl::PointCloud<pcl::PointXYZ>::Ptr cloud(new pcl::PointCloud<pcl::PointXYZ>);
  for (int y = 0; y <= 12; ++y) {
    for (int z = 0; z <= 12; ++z) { cloud->emplace_back(101.23f, .05f * y, .05f * z); }
  }
  std::vector<Object> objects;
  cluster.configure(config);
  cluster.processCloud(cloud, objects, Eigen::Vector3f(100, 0, 0));
  require(objects.empty(), "legacy all-axis size filtering changed");
  config.min_valid_size = .01f;
  cluster.configure(config);
  cluster.processCloud(cloud, objects, Eigen::Vector3f(100, 0, 0));
  require(objects.size() == 1, "scan-visible planar face was rejected");
  require((objects[0].centroid - Eigen::Vector3f(101.23f, .3f, .3f)).norm() < .04f,
    "PCA box center did not transform back to world coordinates");
  cluster.processCloud(cloud, objects);
  require(objects.empty(), "range crop did not follow its supplied robot center");
}

void continuousTwentyFrames()
{
  Evidence evidence;
  std::vector<Evidence::Key> keys;
  for (int i = 0; i < 20; ++i) { keys.push_back({{3 * i, 0, 0}}); }
  warm(evidence, keys);
  for (int i = 0; i < 20; ++i) {
    const auto frame = evidence.observe((i + 6) * step, {{keys[i], Evidence::Evidence::Hit}}, true);
    require(frame.accepted && frame.candidates.size() == 1,
      "continuous real-time observations in confirmed free space lost a candidate");
  }
}

void expiredUnknownPolicy()
{
  for (const bool block_unknown : {false, true}) {
    std::vector<std::uint8_t> mask{1, 0, 1, 1}, values{0, 254, 0, 0};
    const std::vector<std::uint8_t> current{1, 1, 0, 1}, prediction{1, 1, 1, 0};
    const std::vector<std::uint8_t> unobserved{0, 0, 0, 0};
    std::vector<std::uint8_t> geometry_values;
    const auto geometry = rog_map::mergeDynamicMasks(mask, values, current, prediction,
      unobserved, block_unknown, &geometry_values);
    require(geometry_values[0] == 255 && geometry_values[3] == 255 &&
      geometry_values[1] == 254 && geometry_values[2] == 254,
      "geometry query fabricated free under prediction or cleared a real obstacle");
    require(values[0] == 255 && mask[0] == (block_unknown ? 0 : 1),
      "expired evidence violated UNKNOWN traversal policy or fabricated FREE");
    require(mask[1] == 0 && values[1] == 254,
      "UNKNOWN overwrote a prior/static obstacle");
    require(mask[2] == 0 && values[2] == 254,
      "UNKNOWN overwrote a currently observed obstacle");
    require(mask[3] == 0 && values[3] == 254 && geometry[3] == (block_unknown ? 0 : 1),
      "UNKNOWN overwrote prediction or contaminated geometry with prediction");
  }
}
void geometryQuerySeparatesPrediction()
{
  constexpr int width = 100;
  const Eigen::Vector2d origin(-2.5, -2.5);
  rog_map::DynamicBox box;
  box.position.setZero(); box.size = Eigen::Vector2d(.4, .4);
  box.velocity = Eigen::Vector2d(1.0, 0.0); box.dynamic_confirmed = true;
  box.observation_stamp = box.state_stamp = 10.0;
  rog_map::DynamicPredictionConfig cfg;
  std::vector<uint8_t> current, prediction, mask(width * width, 1U), values(mask.size(), 0U);
  std::vector<uint8_t> unobserved(mask.size(), 1U), geometry_values;
  const size_t wall = 50 * width + 85, unknown = 70 * width + 70;
  mask[wall] = 0; values[wall] = 254; unobserved[unknown] = 0;
  rog_map::rasterizeDynamicBoxes({box}, cfg, 10.0, width, width, .05, origin, current, prediction);
  auto geometry_mask = rog_map::mergeDynamicMasks(mask, values, current, prediction,
    unobserved, false, &geometry_values);
  auto planning_field = std::make_shared<rog_map::DynamicLayer>();
  auto geometry_field = std::make_shared<rog_map::DynamicLayer>();
  planning_field->update(width, width, .05, origin, mask, 0., 6., -3., true, rog_map::InterpolationMode::BILINEAR);
  geometry_field->update(width, width, .05, origin, geometry_mask, 0., 6., -3., true, rog_map::InterpolationMode::BILINEAR);
  auto snapshot = std::make_shared<rog_map::MapSnapshot>();
  snapshot->width = snapshot->height = width; snapshot->resolution = .05;
  snapshot->origin_x = snapshot->origin_y = -2.5;
  snapshot->values = values; snapshot->distances = planning_field->distances(); snapshot->field_stale = false;
  snapshot->sequence = snapshot->snapshot_sequence = 42; snapshot->field_sequence = 7; snapshot->stamp = 10.0;
  rog_map::QueryAdapter planning, geometry;
  planning.update(snapshot, planning_field);
  geometry.updateGeometry(snapshot, geometry_values, geometry_field);
  const Eigen::Vector3d future(.6, 0., 0.);
  require(planning.query(future).ok && planning.query(future).distance < 0.,
    "optimizer no longer sees swept prediction");
  require(geometry.query(future).ok && geometry.query(future).distance > .3,
    "prediction still treated as current hard geometry");
  require(geometry.query(Eigen::Vector3d::Zero()).distance < 0. && geometry.value(85, 50) == 254,
    "separating prediction removed current geometry or static wall");
  require(geometry.value(70, 70) == 255, "geometry query fabricated UNKNOWN as FREE");
  require(geometry.snapshot()->snapshot_sequence == 42 && geometry.snapshot()->field_sequence == 7 &&
    geometry.snapshot()->stamp == 10.0 && planning.snapshot()->values == values,
    "geometry query lost provenance or mutated planning snapshot");
  geometry.updateGeometry(snapshot, {}, geometry_field);
  require(!geometry.query(future).ok, "missing geometry values did not fail closed");
  snapshot->field_stale = true;
  geometry.updateGeometry(snapshot, geometry_values, geometry_field);
  require(!geometry.query(future).ok, "stale paired field accepted for hard collision");
}
}  // namespace

void lookupCacheLifecycle()
{
  Evidence evidence;
  evidence.configureLookupCache({{3, 3, 3}});
  const Evidence::Key negative{{-3, 0, 0}}, alias{{0, 0, 0}};
  warm(evidence, {negative, alias});
  evidence.observe(6 * step, {{negative, Evidence::Evidence::Hit}});
  require(evidence.find(negative)->transient && evidence.find(alias)->free_count == 5,
    "negative wrapped key inherited an aliased cell");
  Evidence copy = evidence;
  evidence.erase(negative);
  require(!evidence.find(negative) && copy.find(negative)->transient,
    "cache copy refers to the original erased node");
  copy.retainWindow(alias, {{3, 3, 3}});
  require(!copy.find(negative) && copy.find(alias)->ever_free,
    "window eviction left a dangling cached pointer");
  evidence.observe(7 * step, {{negative, Evidence::Evidence::Hit}});
  require(!evidence.find(negative)->ever_free && !evidence.find(negative)->transient,
    "erased key reused old free history");
  copy.reset();
  require(!copy.find(alias) && copy.active().empty() && copy.unobserved().empty(),
    "clock reset retained cached history");
}

void denseEvidenceReconfiguration()
{
  Evidence evidence;
  const Evidence::Key a{{-3, 0, 0}}, b{{0, 0, 0}}, c{{3, 0, 0}};
  warm(evidence, {a, b, c});
  evidence.observe(6 * step, {{a, Evidence::Evidence::Hit}, {b, Evidence::Evidence::Hit}});
  // Configuring after observations must migrate both dense and aliased history.
  for (const int size : {3, 2, 1, 4, 3}) {
    evidence.configureLookupCache({{size, size, size}});
    require(evidence.find(a)->transient && evidence.find(b)->transient &&
      evidence.find(c)->free_count == 5 && evidence.active().size() == 2,
      "reconfiguration lost evidence or active ownership");
  }
  Evidence assigned;
  assigned = evidence;
  Evidence moved = std::move(assigned);
  evidence.erase(a);
  evidence.erase(b);
  require(moved.find(a)->transient && moved.find(b)->transient,
    "dense copy/move shares original storage");
  moved.expire(6 * step + 250000000);
  require(moved.active().empty() && moved.unobserved().size() == 2 &&
    !moved.find(a)->occupied && !moved.find(b)->occupied,
    "dense/alias expiration lost UNKNOWN ownership");
  // Repeated erase/reuse before eviction must never restore a slot's old state.
  for (int i = 0; i < 200; ++i) {
    moved.erase(a);
    moved.observe((12 + i) * step, {{a, Evidence::Evidence::Hit}});
    require(!moved.find(a)->ever_free && !moved.find(a)->transient,
      "reused dense slot inherited free history");
  }
  moved.retainWindow({{0, -1, -1}}, {{3, 1, 1}});
  require(!moved.find(a) && moved.find(b) && moved.find(c),
    "window compaction lost aliased in-window history");
  moved.reset();
  moved.observe(step, {{a, Evidence::Evidence::KnownFree}});
  require(moved.find(a)->free_count == 1 && !moved.find(a)->ever_free &&
    !moved.find(b) && !moved.find(c) && moved.unobserved().empty(),
    "reset/reuse retained dense or sparse history");
}

int main()
{
  const std::vector<std::pair<std::string, std::function<void()>>> tests{
    {"independent_sensor_free_evidence", freeEvidenceAndIndependentFrames},
    {"same_batch_and_timestamp_separation", sameBatchIsNotHistoricalStatic},
    {"historical_static_and_unknown", historicalStaticNeighborAndUnknown},
    {"TTL_pause_out_of_order_clock_reset", ttlPauseAndClockReset},
    {"window_reuse_promotion_restart", slidingWindowAndStaticPromotion},
    {"sparse_hits_not_continuous", sparseHitsDoNotPromote},
    {"CV_ID_speed_0.5_1.2_2.0", movingObjectKeepsIdAndMeasuresVelocity},
    {"static_controlled_jitter", jitterDoesNotBecomeDynamic},
    {"real_dt_and_observation_age", dtAndMissingObservationAge},
    {"chi_square_invalid_times", gatesAndInvalidTimes},
    {"stop_and_reverse", stopAndRestart},
    {"no_fake_vision_velocity", lidarIgnoresVisionPlaceholder},
    {"directional_sweep_and_expiry", directionalSweepAndExpiry},
    {"fused_real_field_query_overlap_removal", fusedFieldQueryAndOverlapRemoval},
    {"planar_face_and_robot_center_crop", planarFaceAndMovingRangeCenter},
    {"continuous_20_unique_observations", continuousTwentyFrames},
    {"expired_UNKNOWN_policy_without_fabricated_free", expiredUnknownPolicy},
    {"separate_prediction_soft_cost_and_hard_geometry", geometryQuerySeparatesPrediction},
    {"lookup_cache_alias_copy_window_reset", lookupCacheLifecycle},
    {"dense_evidence_migration_copy_move_expire_reuse", denseEvidenceReconfiguration},
  };
  int failures = 0;
  for (const auto & test : tests) {
    try { test.second(); std::cout << "PASS " << test.first << '\n'; }
    catch (const std::exception & error) {
      ++failures;
      std::cerr << "FAIL " << test.first << ": " << error.what() << '\n';
    }
  }
  return failures == 0 ? 0 : 1;
}
