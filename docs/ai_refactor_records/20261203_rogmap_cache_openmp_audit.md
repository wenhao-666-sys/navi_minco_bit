# ROGMap 缓存、对齐、体素重排与 OpenMP 排查记录

## User Intent

逐项排查 CPU 缓存复用、字节对齐、raycast 合并/提交阶段体素索引重排、多线程和 OpenMP 是否适合当前 ROGMap 性能问题。依据当前源码和已有仿真记录，区分事实、候选优化与未测量推断。本轮仅审计，不实施性能改造。

## Scope

map / ROGMap；文档 / 实验记录。读取源码、现有构建标志、硬件缓存信息和已有 CSV/YAML，运行 Python 静态算术检查；新增本记录。

## Out of Scope

不改算法、地图分辨率、默认参数、QoS、线程数、timer、callback group、launch、topic/frame。不启动新仿真、不访问串口、不构建、不执行 Git 写操作。不把仿真耗时外推为实车耗时。

## Explorer Findings

### Files inspected

- `src/perception/rog_map/src/rog_map/prob_map.cpp`：串/并行 raycast、候选缓存、动态证据提取、概率提交。
- `src/perception/rog_map/include/rog_map/prob_map.h`：连续数组、队列和线程局部缓存。
- `src/perception/rog_map/include/rog_map/dynamic_evidence.hpp`：真实哈希表、直接查找缓存、邻域历史读取和状态写入。
- `src/perception/rog_map/src/rog_map/sliding_map.cpp`：循环索引和线性槽位。
- `src/perception/rog_map/src/rog_map/rog_map.cpp`、`projection_layer.cpp`：列扫描、更新顺序、分类和后处理。
- `src/perception/rog_map/src/rog_map/counter_map.cpp`、`inf_map.cpp`：共享计数与邻域副作用。
- `src/perception/rog_map/include/rog_map/rog_map_core/config.hpp`、`CMakeLists.txt`、`include/super_utils/eigen_alias.hpp`：参数加载、OpenMP、Eigen 对齐。
- `src/perception/rog_map/src/rog_map/performance_monitor.cpp`：已有性能 CSV 导出范围。
- `build/rog_map/CMakeFiles/rog_map.dir/flags.make`：现有构建使用 `-O3 -DNDEBUG -fPIC -fPIC -fopenmp`。
- `/home/robomaster/dynamic_obstacle_results/20261203/delivery/cache_second_probe/head_on_prediction_seed0/{run.yaml,map.csv}`：198 ms 对应的配置和数据。

### Active logic path

1. 该次配置为 5 cm、10×10×3 m，两个并行开关均为 false，线程参数均为 4；实际采用串行 raycast。
2. `config.hpp:318–321` 先加载 `raycasting.parallel_enable/num_threads`，再加载 `performance.parallel_raycast_enable/raycast_num_threads` 到相同成员，后者覆盖前者。只改其中一组不能保证实际生效。
3. raycast 收集候选 → `probabilisticMapFromCache()` 先提取动态证据，再逐格概率提交 → decay → projection → 距离场和快照等。
4. 动态证据先读取整批更新前的历史邻域，再更新状态；不能将两个阶段随意交错。

### Data flow

**耗时基线：** CSV 共 171 条，其中末条缺少部分字段；使用 170 条完整记录计算平均：

| 阶段 | 平均 ms |
|---|---:|
| raycast | 38.1894 |
| 概率更新合计 | 100.4648 |
| 其中动态证据提取 | 62.4481 |
| 概率更新其余部分 | 38.0167 |
| decay | 7.6988 |
| projection | 41.5828 |
| planning field | 2.5466 |
| geometry field | 2.8021 |
| 总计 | 198.3113 |

动态证据 62.4481 ms 已包含在概率更新 100.4648 ms 内，不可重复相加。仅 raycast 理想 4 倍提速、忽略额外合并开销时，总计约 169.6692 ms；即使 raycast 为零，其余仍约 160.1 ms。

**缓存与布局：**

- occupancy、时间戳、hit/operation 计数已经是连续的独立数组。`hash_id` 是 `x*Ny*Nz+y*Nz+z` 的线性槽位，不是 `unordered_map` 桶查找。
- global→local 每次执行三个坐标取模及归一化。动态提取复制候选 `std::queue` 后遍历，概率提交再次遍历，并重复坐标/槽位转换。
- `DynamicEvidence::cells_` 才是真正的 `unordered_map`；现有 lookup cache 保存 key 和 Cell 指针，减少哈希查找，但 Cell 本体仍分散。应用查找缓存不等于 CPU 硬件缓存。
- 本机 Core Ultra 7 155U，12 核/14 逻辑 CPU，异构核心；L3 12 MiB，缓存行 64 字节。不能将 14 个逻辑 CPU 当作同等性能的可用独立核。
- 当前 201×201×61＝2,464,461 个槽位，occupancy 约 9.401 MiB，两组 double 时间戳约 37.605 MiB，两个 uint16 计数约 9.401 MiB。按常见 64 位 ABI 每个 lookup entry 24 字节估计，查找缓存约 56.407 MiB，另有动态 Cell 哈希节点。这是分配容量，不能据此声称每帧全部访问或已经证实内存带宽瓶颈。

**重排与投影：**

- 串行候选按射线首次触达顺序进入队列；按物理槽位排序并保存 global key、slot、hit/operation count，可以复用索引并改善基本数组访问局部性。稀疏槽位间仍有跳跃，不能宣称完全连续，也不会自动让动态 Cell 节点连续。
- 并行路径已有全局坐标字典序 sort/unique，但循环映射的边界会打断物理槽位递增。排序原始射线路径点还存在复制和 `O(M log M)` 合并成本。
- 投影外层 y、内层 x，列内 z；3D 数组 z 最快、y 次之、x 最慢。在未绕回区段，跨 x 的列起点相差 Ny×Nz＝12,261 个槽位。列内 z 已有较好局部性，循环边界除外。列扫描每个 z 还重复全局槽位换算和边界检查。
- 可考察按物理列顺序/分块扫描、复用列基址、将循环 z 分成连续区段；需要权衡 2D 缓冲访问顺序，保留边界与分类语义。现有 CSV 没有导出足够子阶段数据，不能断言 projection 的 41.6 ms 都来自索引或遍历。

**对齐：**

- Eigen 的 `vec_E` 已使用 `Eigen::aligned_allocator`，线程局部结构有 `EIGEN_MAKE_ALIGNED_OPERATOR_NEW`；这不等于所有对象均按 64 字节缓存行对齐。
- 普通 typed vector 自然对齐不等于完全无优化空间，但给每个体素补齐到 64 字节会扩大占用，不建议作为首项。也不建议压成 1 字节对齐造成非对齐字段访问。
- 相邻线程局部 vector 元数据可能共享缓存行，存在伪共享可能，尚未测量。若证实，可仅处理线程局部缓存头的对齐与复用。

**OpenMP 正确性阻碍：**

- 代码已经编译 OpenMP，只有射线步进并行；前处理、合并、动态证据、概率提交、投影未因此自动并行。
- 串行对同一体素累加每次命中/穿越次数；并行对 hit_ids、miss_ids 排序去重后只提交一次，且 hit 优先过滤 miss。因此两条路径概率证据强度不同，不能直接作为语义等价的性能开关。
- 使用保存配置做静态算术反例：已知自由体素起点 p_min=0.12，p_hit=0.9、p_occ=0.85。同帧 3 次 hit，原串行更新达到 p_max=0.97（occupied）；去重为 1 次后约 0.551020（unknown）。这是对应普通非 transient 概率分支的公式检查，不是新运行的 C++ 对照测试。
- 合并可按槽位聚合并保留 hit/operation 次数，而非丢失重复计数；是否真正等价仍须同输入逐格对照，包括滑窗边界和动态证据。

**其他并行限制：**

- 不可直接 parallel for 概率提交：膨胀/ESDF/计数图存在共享邻域更新，dirty flags、dirty vector、active vector 也共享。
- 不可直接 parallel for 动态证据：`find() const` 会写 mutable lookup cache；存在同时读写同一 entry 的风险，后续 unordered_map/set/vector 更新亦非安全并发写。预留容量不消除数据竞争。
- 投影中冻结地图和几何后，不同列的扫描/分类及独立 cell 写入是较清楚的并行候选；邻域 filterMask、填洞等阶段必须保留阶段隔离，不能整段随意并行。
- 多线程 ROS executor 不会自动拆分一个耗时回调。增加 OpenMP 线程还会与 Point-LIO、Gazebo、规划和控制争抢 CPU；不能默认使用全部逻辑 CPU。

### Risk notes

- `/proc/sys/kernel/perf_event_paranoid=4`；已有 perf 访问受限，未获得硬件 cache miss、带宽、stall 数据，本轮没有调整系统权限。因此“存在局部性改进点”是源码事实，“缓存是主瓶颈”尚未证明。
- 本轮未启动新仿真、未测量实际新增加速比；原闭环碰撞问题仍未验收通过。
- 已有饱和 FREE 快速路径缺少 `l_miss <= 0` 的显式适用条件；当前保存配置 p_miss=0.45 满足，而默认值可为 0.70，不满足该推理。该既有边界问题仍需后续修复，本轮不改代码。
- 本次涉及比赛共用地图代码，未来实现须采用最小改动策略，禁止把专用仿真实验参数直接写成比赛默认值。

### Recommended modification boundary

优先复用本帧体素槽位/计数和临时容量，验证物理槽位排序及投影索引复用；保持动态证据读取更新前历史的阶段边界。之后在计数语义一致的前提下比较串行与 2/4 线程 raycast；投影独立扫描阶段单独评估。仅在证据支持时处理对齐/伪共享，不进行全图结构重写。

验收必须同时关注同输入状态一致性（逐格计数、概率、ever-free、TTL、动态 mask、距离场）、滑窗换槽正确性和整链路 p50/p95/p99 延迟；不能只比较射线均值或单次闭环。仿真与实车须分别测量。

## Modifier Changes

### Files changed

仅新增 `docs/ai_refactor_records/20261203_rogmap_cache_openmp_audit.md`。

### Key changes

保存源码证据、现有完整帧耗时、静态计数反例、优化优先级及并行边界。

### Behavior preserved

算法、参数、构建产物、运行进程、Git 索引和历史均未变动。

### Behavior intentionally adjusted

无。

### Notes

本轮未执行构建：这是只读源码/数据审计，无需构建；AGENTS.md 禁止未授权构建，此前动态障碍任务的构建和仿真授权仍保留。未执行 Git 提交类操作。

## Auditor Review

### Checks performed

- [x] 关键路径检查：串/并行 raycast、动态两阶段处理、提交和投影。
- [x] 工作区状态检查；本轮未编辑源代码或覆盖已有修改。
- [x] grep 检查：计数、sort/unique、OpenMP、配置覆盖、缓存可变写入。
- [x] YAML 检查：静态解析保存的 run.yaml。
- [x] 用户允许范围内静态检查：Python 概率公式、容量计算、CSV 重算。
- [x] 构建边界检查：本轮不构建；未触及真实硬件。

### Issues found

1. 现有 OpenMP 分支与串行分支重复观测计数不等价，是直接开启前的阻碍。
2. 尚无硬件缓存计数及新性能对照，不能确认各候选实际收益。
3. 既有 FREE 快速路径适用条件边界未修复。
4. 整体动态避障闭环仍有碰撞，未达到交付条件。

### Final result

审计已完成。性能改造与整体动态避障交付仍为 **NEEDS_FIX**；本记录不代表已实现加速或通过仿真验收。
