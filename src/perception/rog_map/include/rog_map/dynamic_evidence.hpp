#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace rog_map {

// Sensor-evidence bookkeeping only. It never writes FREE into the base map.
// The caller supplies global voxel indices, not reusable circular-buffer slots.
class DynamicEvidence
{
public:
  using Key = std::array<int, 3>;
  struct Hash {
    std::size_t operator()(const Key & k) const noexcept
    {
      // Avalanche all coordinates; adjacent 3-D grid keys otherwise form long
      // collision chains with the short boost-style combine on this workload.
      std::uint64_t h = static_cast<std::uint32_t>(k[0]) * 0x9e3779b185ebca87ULL;
      h ^= static_cast<std::uint32_t>(k[1]) * 0xc2b2ae3d27d4eb4fULL;
      h ^= static_cast<std::uint32_t>(k[2]) * 0x165667b19e3779f9ULL;
      h ^= h >> 30U; h *= 0xbf58476d1ce4e5b9ULL;
      h ^= h >> 27U; h *= 0x94d049bb133111ebULL;
      return static_cast<std::size_t>(h ^ (h >> 31U));
    }
  };
  enum class Evidence { KnownFree, Hit, Unknown };
  struct Observation { Key key; Evidence evidence; };
  struct Config {
    int ever_free_frames{5};
    std::int64_t transient_ttl_ns{250000000};
    std::int64_t static_promote_ns{2500000000};
    std::int64_t max_hit_gap_ns{200000000};
  };
  struct Cell {
    std::uint8_t free_count{0};
    bool ever_free{false};
    bool occupied{false};
    bool transient{false};
    std::uint64_t last_sequence{0};
    std::int64_t first_hit_ns{0};
    std::int64_t last_hit_ns{0};
  };
  struct Frame {
    bool accepted{false};
    bool reset{false};
    std::uint64_t sequence{0};
    std::int64_t stamp_ns{0};
    // Only this observation time, never a spatially merged historical tail.
    std::vector<Key> candidates;
    std::vector<Key> promoted;
  };

  DynamicEvidence() = default;
  DynamicEvidence(const DynamicEvidence &) = default;
  DynamicEvidence & operator=(const DynamicEvidence &) = default;
  DynamicEvidence(DynamicEvidence &&) = default;
  DynamicEvidence & operator=(DynamicEvidence &&) = default;
  // Keep the existing API: configured slots now own their Cells directly.
  // Full keys still guard slot reuse. Aliases outside a single local window
  // remain in cells_, preserving standalone callers with overlapping keys.
  void configureLookupCache(const Key & dimensions)
  {
    std::size_t size = 1;
    for (const int dimension : dimensions) {
      if (dimension <= 0 || size > std::numeric_limits<std::size_t>::max() / dimension) {
        throw std::invalid_argument("invalid evidence lookup cache dimensions");
      }
      size *= dimension;
    }
    if (!dense_cells_.empty() && dimensions == cache_dimensions_) { return; }
    std::vector<DenseEntry> next(size);
    std::vector<std::size_t> next_ids;
    std::unordered_map<Key, Cell, Hash> aliases;
    auto place = [&](const Key & key, const Cell & cell) {
      const auto slot = cacheIndex(key, dimensions);
      auto & entry = next[slot];
      if (!entry.valid) {
        entry.key = key; entry.cell = cell; entry.valid = true; entry.listed = true;
        next_ids.push_back(slot);
      } else { aliases.emplace(key, cell); }
    };
    for (const auto & item : cells_) { place(item.first, item.second); }
    for (const auto slot : dense_ids_) {
      const auto & entry = dense_cells_[slot];
      if (entry.valid) { place(entry.key, entry.cell); }
    }
    dense_cells_.swap(next); dense_ids_.swap(next_ids); cells_.swap(aliases);
    cache_dimensions_ = dimensions;
  }
  explicit DynamicEvidence(const Config & config) : config_(config)
  {
    if (config.ever_free_frames < 1 || config.ever_free_frames > 127 ||
        config.transient_ttl_ns <= 0 || config.static_promote_ns <= 0 ||
        config.max_hit_gap_ns <= 0 || config.max_hit_gap_ns > config.transient_ttl_ns) {
      throw std::invalid_argument("invalid dynamic evidence configuration");
    }
  }

  Frame observe(std::int64_t stamp_ns, const std::vector<Observation> & observations, bool already_unique = false)
  {
    Frame result;
    // Old messages are not proof of a clock reset. A clock-driven expire()
    // call, or an explicit reset(), handles actual simulation time rollback.
    if (stamp_ns <= 0 || (has_frame_ && stamp_ns <= last_stamp_ns_)) { return result; }
    result.accepted = true;
    result.stamp_ns = stamp_ns;
    result.sequence = ++sequence_;
    last_stamp_ns_ = stamp_ns;
    has_frame_ = true;
    expire(stamp_ns);

    // The ROG cache already contains each global index exactly once. Standalone
    // callers still get hit-wins deduplication by default.
    std::vector<Observation> unique;
    if (!already_unique) {
      std::unordered_map<Key, Evidence, Hash> deduplicated;
      deduplicated.reserve(observations.size());
      for (const auto & observation : observations) {
        const auto it = deduplicated.find(observation.key);
        if (it == deduplicated.end() || observation.evidence == Evidence::Hit) {
          deduplicated[observation.key] = observation.evidence;
        }
      }
      unique.reserve(deduplicated.size());
      for (const auto & entry : deduplicated) { unique.push_back({entry.first, entry.second}); }
    }
    const auto & batch = already_unique ? observations : unique;
    // batch is unique; retain per-entry classification without hashing keys
    // into another temporary set. The pre-batch read/write barrier remains.
    dynamic_hit_flags_.assign(batch.size(), 0U);
    for (std::size_t i = 0; i < batch.size(); ++i) {
      const auto & entry = batch[i];
      if (entry.evidence != Evidence::Hit) { continue; }
      const auto * old = find(entry.key);
      if (!old || !old->ever_free) { continue; }
      bool near_static = false;
      for (int x = -1; x <= 1 && !near_static; ++x) {
        for (int y = -1; y <= 1 && !near_static; ++y) {
          for (int z = -1; z <= 1; ++z) {
            // Include the center so a promoted static cell stays static until
            // real free evidence clears it. All reads use pre-batch history.
            const Key key{{entry.key[0] + x, entry.key[1] + y, entry.key[2] + z}};
            const auto * neighbor = find(key);
            if (neighbor && neighbor->occupied &&
                !neighbor->transient) { near_static = true; break; }
          }
        }
      }
      if (!near_static) { dynamic_hit_flags_[i] = 1U; }
    }

    for (std::size_t i = 0; i < batch.size(); ++i) {
      const auto & entry = batch[i];
      const auto * existing = find(entry.key);
      auto & cell = existing ? *const_cast<Cell *>(existing) : createCell(entry.key);
      if (entry.evidence == Evidence::KnownFree) {
        // Consecutive valid observations of THIS voxel. Sparse LiDAR not
        // traversing it in another frame is no contradictory observation.
        // HIT or observed UNKNOWN still resets the streak; a timer never adds.
        // A previous FREE observation already removed both memberships. HIT
        // and observed UNKNOWN reset free_count, so only the first FREE after
        // either needs the (usually unsuccessful) hash-table erases.
        if (cell.free_count == 0) {
          active_.erase(entry.key);
          unobserved_.erase(entry.key);
        }
        cell.free_count = static_cast<std::uint8_t>(std::min<int>(127, cell.free_count + 1));
        cell.ever_free = cell.ever_free || cell.free_count >= config_.ever_free_frames;
        cell.occupied = false;
        cell.transient = false;
      } else if (entry.evidence == Evidence::Hit) {
        unobserved_.erase(entry.key);
        const bool was_transient = cell.transient;
        cell.free_count = 0;
        const bool continuous = cell.occupied && cell.transient &&
          stamp_ns - cell.last_hit_ns <= config_.max_hit_gap_ns;
        if (!continuous) { cell.first_hit_ns = stamp_ns; }
        cell.last_hit_ns = stamp_ns;
        cell.occupied = true;
        cell.transient = dynamic_hit_flags_[i] != 0U &&
          stamp_ns - cell.first_hit_ns < config_.static_promote_ns;
        if (cell.transient) {
          active_.insert(entry.key);
          result.candidates.push_back(entry.key);
        } else {
          active_.erase(entry.key);
          if (was_transient && continuous) { result.promoted.push_back(entry.key); }
        }
      } else {
        cell.free_count = 0;
      }
      cell.last_sequence = sequence_;
    }
    return result;
  }

  bool expire(std::int64_t now_ns)
  {
    if (has_frame_ && now_ns < last_stamp_ns_) { reset(); return true; }
    bool changed = false;
    for (auto it = active_.begin(); it != active_.end();) {
      auto * found = const_cast<Cell *>(find(*it));
      if (!found) { throw std::logic_error("active evidence has no owned cell"); }
      auto & cell = *found;
      if (now_ns - cell.last_hit_ns >= config_.transient_ttl_ns) {
        // UNKNOWN: expiration is not a free-space observation.
        cell.occupied = false;
        cell.transient = false;
        unobserved_.insert(*it);
        it = active_.erase(it);
        changed = true;
      } else { ++it; }
    }
    return changed;
  }

  // Call when the ROGMap window moves. No state can follow a reused slot.
  void retainWindow(const Key & lower, const Key & upper)
  {
    if (window_valid_ && lower == lower_ && upper == upper_) { return; }
    lower_ = lower; upper_ = upper; window_valid_ = true;
    auto inside = [&](const Key & key) {
      return key[0] >= lower[0] && key[0] <= upper[0] &&
        key[1] >= lower[1] && key[1] <= upper[1] && key[2] >= lower[2] && key[2] <= upper[2];
    };
    std::size_t retained = 0;
    for (const auto slot : dense_ids_) {
      auto & entry = dense_cells_[slot];
      if (entry.valid && !inside(entry.key)) {
        active_.erase(entry.key); unobserved_.erase(entry.key); entry.valid = false;
      }
      if (entry.valid) { dense_ids_[retained++] = slot; }
      else { entry.listed = false; }
    }
    dense_ids_.resize(retained);
    for (auto it = cells_.begin(); it != cells_.end();) {
      const auto & key = it->first;
      if (!inside(key)) {
        active_.erase(key); unobserved_.erase(key); it = cells_.erase(it);
      } else { ++it; }
    }
  }
  void reset()
  {
    for (const auto slot : dense_ids_) {
      dense_cells_[slot].valid = false; dense_cells_[slot].listed = false;
    }
    dense_ids_.clear();
    cells_.clear(); active_.clear(); unobserved_.clear(); sequence_ = 0; last_stamp_ns_ = 0; has_frame_ = false; window_valid_ = false;
  }
  void erase(const Key & key)
  {
    if (!dense_cells_.empty()) {
      auto & entry = dense_cells_[cacheIndex(key, cache_dimensions_)];
      if (entry.valid && entry.key == key) { entry.valid = false; }
    }
    active_.erase(key); unobserved_.erase(key); cells_.erase(key);
  }
  const Cell * find(const Key & key) const
  {
    if (!dense_cells_.empty()) {
      const auto & entry = dense_cells_[cacheIndex(key, cache_dimensions_)];
      if (entry.valid && entry.key == key) { return &entry.cell; }
    }
    const auto it = cells_.find(key);
    return it == cells_.end() ? nullptr : &it->second;
  }
  const std::unordered_set<Key, Hash> & active() const { return active_; }
  // An expired return is UNKNOWN until a real free ray clears it. A prior map
  // that was free before target entry cannot supply that newer observation.
  const std::unordered_set<Key, Hash> & unobserved() const { return unobserved_; }

private:
  struct DenseEntry {
    Key key{};
    bool valid{false};
    bool listed{false};
    Cell cell{};
  };
  Key cache_dimensions_{};
  std::vector<DenseEntry> dense_cells_;
  // listed prevents duplicate IDs when a slot is erased/reused before the
  // next window pass. Reset/eviction visit used slots, not the whole volume.
  std::vector<std::size_t> dense_ids_;
  std::vector<std::uint8_t> dynamic_hit_flags_;
  static std::size_t cacheIndex(const Key & key, const Key & dimensions)
  {
    std::size_t index = 0;
    for (int axis = 0; axis < 3; ++axis) {
      const int dimension = dimensions[axis];
      int wrapped = key[axis] % dimension;
      if (wrapped < 0) { wrapped += dimension; }
      index = index * dimension + wrapped;
    }
    return index;
  }
  Cell & createCell(const Key & key)
  {
    if (!dense_cells_.empty()) {
      const auto slot = cacheIndex(key, cache_dimensions_);
      auto & entry = dense_cells_[slot];
      if (!entry.valid) {
        if (!entry.listed) { dense_ids_.push_back(slot); entry.listed = true; }
        entry.key = key; entry.cell = Cell{}; entry.valid = true;
        return entry.cell;
      }
    }
    return cells_[key];
  }
  Key lower_{}, upper_{};
  bool window_valid_{false};
  Config config_;
  std::unordered_map<Key, Cell, Hash> cells_;
  std::unordered_set<Key, Hash> active_;
  std::unordered_set<Key, Hash> unobserved_;
  std::uint64_t sequence_{0};
  std::int64_t last_stamp_ns_{0};
  bool has_frame_{false};
};
}  // namespace rog_map
