# ROGMap 动态证据连续存储与索引复用改造记录

## User Intent

用户要求“执行优化”，继续上一轮缓存复用、顺序访问、OpenMP 性能工作，不设具体耗时门槛。沿用本任务已经明确获得的相关包构建、测试、独立仿真授权；不访问真实串口/底盘，不执行 Git 写操作。使用 cpp-incremental-task-executor；按仓库约束不提交代码、不使用 writingplans、不启动多 Agent。

## Scope

map / ROGMap 局部性能优化：动态证据内部存储和概率提交的整数索引复用，以及对应回归、同输入测量和一次独立仿真。允许改变内部数据布局，保持地图判定语义。

## Out of Scope

不改 topic、frame、QoS、timer、callback group、launch 组合、比赛参数、分辨率、地图尺寸、并行默认值。不调整识别/跟踪/规划/控制算法，不宣称完成全部动态避障验收，不修复原有 SIGINT 清理异常。

## Explorer Findings

### Files inspected

`dynamic_evidence.hpp`、`prob_map.h/.cpp`、`sliding_map.cpp`、`rog_map.cpp`、`test_dynamic_obstacle_core.cpp`、`test_update_equivalence.cpp/.py`、相关 CMake、动态仿真 suite 和既有耗时记录。由同一个 Agent 顺序完成源码检查、修改和复核。

### Active logic path

第一轮已按概率图物理槽位排序候选，并复用临时缓存，但动态证据缓存仍保存指向 unordered_map 节点的指针。命中缓存后仍须访问独立堆节点；插入、擦除及窗口维护也使用哈希节点。概率提交已经取得全局整数索引，却仍多次转换为世界坐标再转回整数索引。

### Data flow

点云 → raycast → 已排序候选 → 动态证据先读历史/后写状态 → 概率提交 → decay → projection → 距离场/快照。阶段顺序、真实观测时间及上下游接口不变。

### Risk notes

本次修改涉及比赛验证逻辑，采用最小改动策略。密集槽位必须保存完整全局键；不得将循环槽号当作证据所有权。独立调用者可能同时保留周期别名，必须兼容。重配、复制、移动、擦除、TTL、窗口移出和时钟重置均需检查。

### Recommended modification boundary

窗口内常用证据直接存放于连续槽位；有别名或未配置窗口的调用保持稀疏存储。仅调整存储与寻址，不改变两阶段历史、邻域规则和生命周期。共享地图写入仍串行。

## Modifier Changes

### Files changed

- `src/perception/rog_map/include/rog_map/dynamic_evidence.hpp`
- `src/perception/rog_map/include/rog_map/prob_map.h`
- `src/perception/rog_map/src/rog_map/prob_map.cpp`
- `src/perception/dbscan_cluster/test/test_dynamic_obstacle_core.cpp`
- 本记录、`docs/dynamic_obstacle_simulation.md`、`docs/ai_refactor_records/20261203_dynamic_obstacle_progress.md`

### Key changes

1. 保留 `configureLookupCache` API，槽位直接拥有 Cell 和完整全局键；冲突键保留在稀疏表。配置前后的已有历史均迁移。取消内部指针缓存，复制无需重建指针。
2. 记录已使用槽位，窗口变化和 reset 只访问这些槽位。listed 标记保证擦除后反复复用也不重复记录槽位。find 为只读寻址，不再写缓存。
3. hit/miss、状态变换、decay 和静态晋升直接传递已有整数索引。仅在分类变化且需更新 inflation/ESDF 时恢复体素中心坐标。
4. 增加密集/别名迁移、复制/移动、过期、200 次擦除复用、窗口压缩和重置回归；保留已有负坐标、计数回绕及正向 miss 检查。

### Behavior preserved

5 次真实 FREE 证据、先读更新前历史再写当前状态、静态邻域约束、hit-wins、TTL 后 UNKNOWN、晋升、滑窗所有权、概率/投影语义及所有默认参数不变。原始和完整点云输出不变；实车入口未新增启用项。

### Behavior intentionally adjusted

只改变内部存储、生命周期维护的访问方式及坐标换算次数；不改变期望地图结果。没有增加新线程，没有默认开启 OpenMP，也没有逐体素填充到 64 字节。

密集存储的内存随完整地图体积增长，而非仅随已观测体素增长；另有使用槽位列表与别名后备表。低占用、大窗口下可能增加内存，不能由单次 RSS 推广到所有负载。动态功能关闭时不会配置该密集存储。本次离线串行进程两次平均峰值 RSS 为优化前 376.29 MiB、优化后 368.89 MiB（包含整个测试进程）。

### Notes

证据根目录：`/home/robomaster/dynamic_obstacle_results/20261203/rogmap_dense_optimization`。`before/` 保存本轮前源码、库、基线程序和哈希；`source_changes.diff` 为相对该快照的差异，`after_sha256.json` 记录最终源码。未用 Git 覆盖工作区，也未混入前一轮作为本轮改动。

授权构建命令：

```bash
source /home/robomaster/dynamic_obstacle_results/20261202/env.bash
CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build \
  --packages-select rog_map dbscan_cluster minco_planner \
  --symlink-install --executor sequential \
  --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release
```

3 包构建通过，1min33s，`build.log`。有已有 fmt/PCL/unused 等提示，无构建失败。

验证：

```bash
export LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libusb-1.0.so.0
ctest --test-dir build/rog_map --output-on-failure
ctest --test-dir build/dbscan_cluster --output-on-failure
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python3 -m pytest -q \
  src/simulation/sentry_simulation/test \
  src/navigation/navi2_bringup/test/test_pointcloud_self_filter.py
```

分别通过 10.73s / .01s / 75 项 5.44s。LD_PRELOAD 仅为测试进程规避本机 MVS 旧 libusb 冲突；禁用 pytest 自动插件仅避开外部插件冲突，未改变系统依赖。20 组核心检查结果见构建目录 LastTest.log。

额外的独立头文件差分程序以 `-fsanitize=address,undefined -fno-omit-frame-pointer` 构建，比较本轮前实现与新实现，1600 随机帧通过，覆盖别名、负键、删键、滑窗、过期、重配、复制/移动、重置。程序及日志在证据根目录。新旧完整地图小规模对照，动态开/关、普通两帧攒批、无 raycast 共四组，每组 48 帧及 7 万次计数回绕状态完全一致，见 `small_parity.log`。

离线同输入采用既有 test_update_equivalence，大地图 5 cm、201×201×61，固定随机种子，每次 48 帧，非空帧 5000 点，含负坐标、滑窗及空帧。依次运行旧串行、新串行、新 2 线程、新 4 线程、新串行、旧串行；六次逐帧完整状态摘要完全一致。计时不包含摘要遍历，无编译/仿真与之并行。`benchmark.py/.log`、各次日志与 `benchmark_summary.json` 保存原始数据。

| 同输入，ms | 优化前串行两次合并 | 优化后串行两次合并 | 新 2 线程一次 | 新 4 线程一次 |
|---|---:|---:|---:|---:|
| raycast 均值 | 12.67 | 12.07 | 19.47 | 18.81 |
| 概率更新均值（含动态证据） | 55.61 | 30.30 | 30.03 | 29.81 |
| 动态证据均值 | 37.90 | 13.67 | 13.57 | 13.46 |
| projection 均值 | 9.99 | 9.72 | 9.63 | 9.89 |
| 整次更新均值 | 127.09 | 92.21 | 85.25 | 102.68 |
| 整次更新 p95 | 216.92 | 137.66 | 135.87 | 147.61 |

串行均值降低 27.44%，动态证据均值降低 63.92%。2 线程该次总均值较低，但 raycast 本身更慢，未完成其闭环重复对照，因此不据此改变并行默认值。4 线程未优于串行，不把“用满线程”等同于优化完成。无硬件 cache miss 计数，不能声称测得缓存命中率。

完整仿真使用既有 suite：prediction/head_on/seed0，目标 1.2m/s，RTF=1、responsive、已授权的 reliable 仿真对照、soft-only，warmup10s/导航窗口25s，独立 domain220/IGN partition。完整命令见 `simulation/head_on_prediction_seed0/commands.json`，未启动真实串口。

| 完整记录均值 ms | 前一轮参考（215 行） | 本轮（227 行） |
|---|---:|---:|
| 点数均值 | 17416 | 18334 |
| raycast | 38.24 | 39.09 |
| 概率更新（含动态证据） | 70.91 | 53.10 |
| 其中动态证据 | 39.72 | 25.24 |
| decay | 7.56 | 7.51 |
| projection | 16.80 | 16.96 |
| 整次更新 | 146.50 | 128.11 |
| 整次更新 p95 | 298.15 | 181.05 |

两次为独立闭环，输入和运动不同，不能把差值当严格同输入加速比。动态证据是概率更新子项，不重复相加。新版本仍高于 100 ms 输入周期，未完成实时预算验收。

本轮 status4 到达、路径 6.183m，但有 4 次几何接触、最小形状净空 -.370m、17 次关联 ID 切换；不得将到达写成安全避障通过。SIGINT 后 container -11、Gazebo -15、ROS adapter shutdown 异常与此前退出问题一致，本轮没有修复，运行期无对应崩溃。suite 已清理所属进程，domain220 无遗留，见 `cleanup.json`。

## Auditor Review

### Checks performed

- [x] 关键路径：动态历史读写边界、全局键所有权、概率/投影语义。
- [x] 相对本轮前快照的 diff 检查；保留其他已有工作区修改，无 Git 写操作。
- [x] grep 检查 find/cells/erase/expire/retainWindow/reset 和全部 hit/miss/state 调用。
- [x] launch/YAML、接口及默认值未改；原有 Python 回归通过。
- [x] ASan/UBSan 差分、核心 CTest、串并行状态、新旧地图状态对照及独立仿真。
- [x] 构建沿用用户对本任务的明确许可，记录命令、结果和日志。
- [x] 同输入性能改善可复现；内存权衡和独立闭环比较限制已记录。

### Issues found

未发现本轮存储/索引修改的状态差异或构建失败。完整仿真仍有碰撞、ID 切换、超过输入周期及原有退出异常；不通过调整几何、放宽过期或降低输入质量隐藏这些问题。

### Final result

PASS（本轮局部性能优化、构建及一致性验证）。完整动态导航仍为 NEEDS_FIX；该结论不等于整体动态避障或实车通过。
