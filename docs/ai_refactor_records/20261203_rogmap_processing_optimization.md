# ROGMap 处理耗时优化改造记录

## User Intent

用户要求按缓存复用、字节对齐、raycast 合并/提交前体素重排、多线程/OpenMP 方法实现一版完整的处理时间优化；不指定性能门槛。沿用此前相关包构建、测试、独立仿真授权，不访问真实串口/底盘，不执行版本控制写操作。

## Scope

map / ROGMap 局部性能优化、串并行计数一致性修复、已有 FREE 快速路径适用条件修复，及回归验证和记录。允许调整内部存储/遍历顺序，保持地图判定语义。

## Out of Scope

不改变分辨率、地图尺寸、topic/frame、QoS、timer、callback group、launch 组合和线程参数默认值；不调规划/控制参数，不修复动态导航全部碰撞/到达问题，不改实车配置，不处理原有退出异常。

## Explorer Findings

### Files inspected

`prob_map.h/.cpp`、`dynamic_evidence.hpp`、`sliding_map.cpp`、`projection_layer.hpp/.cpp`、`rog_map.h/.cpp`、`counter_map.cpp`、`inf_map.cpp`、`config.hpp`、ROGMap CMake、动态测试入口/配置和耗时 CSV。先前只读结论见 `20261203_rogmap_cache_openmp_audit.md`。

### Active logic path

原串行 raycast 按首次访问顺序保存全局索引；动态提取复制候选队列再算槽位；概率提交又算一次槽位。动态提取先读取更新前历史，随后更新状态。原并行实现对 hit/miss 去重，丢失重复次数，不能作为串行的等价替代。

### Data flow

点云 → raycast → 候选体素 → 动态证据 → 概率提交 → decay → projection → 距离场/查询快照。该数据链不变。

### Risk notes

本次涉及比赛共用地图代码，采用最小改动策略。注意全局键所有权、滑窗换槽、动态两阶段历史、hit-wins 规则、重复计数和 uint16 回绕。提高吞吐不等于动态避障验收通过。

### Recommended modification boundary

连续记录保存 global key 和物理 slot；复用记录/scratch 容量。线程只写私有计数，合并后走原有串行提交，不并行写共享邻域/哈希容器。投影只改列访问和索引复用，保持分类、滞回、滤波阶段。

## Modifier Changes

### Files changed

- `src/perception/rog_map/include/rog_map/prob_map.h`
- `src/perception/rog_map/src/rog_map/prob_map.cpp`
- `src/perception/rog_map/include/rog_map/dynamic_evidence.hpp`
- `src/perception/rog_map/src/rog_map/rog_map.cpp`
- `src/perception/rog_map/src/rog_map/projection_layer.cpp`
- `src/perception/rog_map/CMakeLists.txt`
- 新增 `src/perception/rog_map/test/test_update_equivalence.cpp`
- 新增 `src/perception/rog_map/test/test_update_equivalence.py`
- 本记录、`docs/dynamic_obstacle_simulation.md` 和进度记录。

### Key changes

1. 候选队列改为可复用连续记录，保存完整全局键和预计算槽位。提交前按物理槽位排序，动态证据和概率提交共用记录，消除队列复制和重复槽位换算。
2. 复用射线端点、动态观测、动态命中标记、线程私有缓冲的容量。动态命中标记用批次下标对应的 byte vector 代替临时哈希集合，保持先读历史、再写状态的两阶段边界。
3. OpenMP 使用线程私有密集 miss 计数和 touched slots，只清理触达槽位；去掉原始路径的大向量拼接与 sort/unique，合并真实次数，保留原有 hit-wins 提交规则。uint16 主计数回绕时，候选插入次数也与串行一致。
4. 线程局部缓冲头 `alignas(64)`，隔开相邻 vector 元数据；没有对每个体素填充缓存行，没有改变 Eigen 既有对齐。
5. 投影按 x 外层、y 内层扫描；每列只算一次槽位，顺序递增并处理循环 z 回绕。局部窗口检查移到列级，保持有效高度范围。
6. 饱和 FREE 快速路径增加 `l_miss <= 0` 条件，正向 miss 进入原有概率更新分支。

### Behavior preserved

分辨率、地图尺寸、证据条件、滑窗全局键所有权、TTL/UNKNOWN、动态历史、hit-wins、概率阈值、投影分类/滞回/滤波、默认串行配置、所有接口和调度参数不变；没有修改实车参数。

### Behavior intentionally adjusted

修正旧 OpenMP 丢失重复次数的行为，使其与串行一致；修正 FREE 快速路径在正向 miss 时错误保持 FREE 的边界。内部存储/访问顺序改变。

并行模式增加每线程每体素 4 字节计数：201×201×61 地图约 9.4 MiB/线程，另有 touched slots；仅在选择并行且输入满足原有门槛时分配，后续复用。默认串行不分配此线程计数。这是减少重复路径存储/排序的内存权衡。

### Notes

证据：`/home/robomaster/dynamic_obstacle_results/20261203/rogmap_optimization`。`before/` 保存本次前的源码、SHA256、静态库和基线程序，没有用 Git 覆盖工作区建立基线。`summary.json` 保存耗时及日志哈希。

```bash
source /home/robomaster/dynamic_obstacle_results/20261202/env.bash
CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build \
  --packages-select rog_map dbscan_cluster minco_planner \
  --symlink-install --executor sequential \
  --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release

# 本机 /opt/MVS 的旧 libusb 与 PCL 冲突，仅为测试进程选系统库。
export LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libusb-1.0.so.0
ctest --test-dir build/rog_map --output-on-failure
ctest --test-dir build/dbscan_cluster --output-on-failure
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python3 -m pytest -q \
  src/simulation/sentry_simulation/test \
  src/navigation/navi2_bringup/test/test_pointcloud_self_filter.py
```

3 包构建通过（`build_optimized.log`，1min35s）；补充计数边界后 rog_map/minco_planner 再构建通过（`build_final_count_guard.log`，11.2s）。最终测试目标构建 `build_test_handoff.log` 通过；最终 CTest `parity_handoff.log` 通过（11.42s）。已有 PCL/fmt/unused/override 提示，无最终构建错误。

开发失败日志保留：测试程序最初的 query 签名、虚函数返回限定符有误，已修正；测试夹具调用未开启的 unknown inflation、使用配置拒绝的 dynamic+batch2、未清空上一批计数，以及 float 点落在精确格边界，均在夹具修正，未为通过测试改变生产几何规则。MVS libusb 与外部 pytest/anyio 插件冲突，分别用测试进程 LD_PRELOAD 和禁用自动插件加载处理，未安装/升级系统包。

离线程序：`test_update_equivalence <threads> <dynamic:0/1> <large:0/1> <batch> <no_rays:0/1> [extra_checks:0/1]`。large 为 5 cm、201×201×61，48 帧、固定种子、非空帧 5000 点；这是独立计算负载，不是雷达 bag 回放。

| 离线同输入，均值 ms | 旧串行 | 新串行 | 新 2 线程 | 新 4 线程 |
|---|---:|---:|---:|---:|
| raycast | 14.59 | 12.58 | 20.27 | 18.84 |
| 概率更新合计 | 81.70 | 54.77 | 54.37 | 54.62 |
| 其中动态证据 | 52.14 | 37.07 | 36.63 | 36.73 |
| projection | 20.94 | 10.07 | 10.14 | 10.22 |
| 整次更新 | 190.86 | 125.20 | 128.60 | 134.72 |
| 整次更新 p95 | 245.07 | 194.03 | 176.26 | 219.13 |

该次负载新串行均值约降低 34.4%，四种模式逐帧地图状态校验值一致。2/4 线程均值未胜过新串行，因此不强行开启，也不据单次 p95 选线程数。没有硬件 cache miss/带宽数据，不能宣称测出了缓存命中率提升。

完整仿真命令在 `simulation/head_on_prediction_seed0/commands.json`：独立 ROS domain 219、localhost、独立 IGN partition，head_on/prediction/seed0、RTF=1、responsive、此前授权的 reliable 对照、soft-only，10 秒 warmup、25 秒导航窗口；未启动真实串口。

| 仿真各自完整记录均值 ms | 前次参考 170 帧 | 本次 215 帧 |
|---|---:|---:|
| raycast | 38.19 | 38.24 |
| 概率更新合计 | 100.46 | 70.91 |
| 其中动态证据 | 62.45 | 39.72 |
| projection | 41.58 | 16.80 |
| 整次更新 | 198.31 | 146.50 |

两次是独立闭环，运动/点云不同，不能把差值当严格同输入加速比。动态证据属于概率更新子项，不重复相加。新版仍可能超过 100 ms 点云周期，没有承诺实时预算全部达标。

## Auditor Review

### Checks performed

- [x] 关键路径：先读历史、后写状态，概率/投影/滤波阶段边界。
- [x] 与本次前快照逐文件 diff；保留已有修改，无 Git 写操作。
- [x] grep：队列残留、OpenMP、计数、参数及接口默认值。
- [x] YAML/launch 未改；75 项 Python 回归通过（5.36s）。
- [x] ROGMap CTest：串行/2/4 线程，动态开/关、普通两帧攒批、无射线、负坐标/滑窗、空帧、重复点/7 万次计数回绕、正向 miss。
- [x] 既有 dbscan 核心 CTest（19 组核心断言）通过。
- [x] 旧/新串行小地图两种模式各 48 帧校验值一致；大地图四种模式各 48 帧一致。覆盖概率、时间戳、剩余计数、膨胀占据、动态 Cell/候选/晋升集合、投影 Cell、距离/梯度；不比较对象 padding。
- [x] 仿真目标接受，规划/MPC/动态链路运行，运行期间无组件退出。
- [x] 已获得本任务构建、测试和仿真授权；未触及实车。
- [x] 本次所属仿真进程已退出/清理，未操作其他进程。

### Issues found

1. 整体动态避障仍未通过：本次窗口未到达，离线几何接触 6 次、最小平面形状净空约 -0.361m。前次为 7 次，但输入/运动不同，不能宣称碰撞率下降。原有规划失败和输入/参考有效性问题另案处理。
2. 仿真停止时容器在 SIGINT/lifecycle cleanup 后退出 -11，Gazebo 升级终止，出现 ROS adapter shutdown 异常；前次参考日志同样存在。不能称为干净退出；本轮未定位该既有问题根因。
3. 并行无本次均值优势，默认关闭。其他点数/CPU/实车需重新测量。
4. 未测硬件缓存计数、伪共享计数、实车性能或峰值 RSS；内存开销仅按容量计算。

### Final result

**PASS：本次限定范围的处理耗时优化实现、构建、等价性及运行验证完成，可交付工作区版本。**

**NEEDS_FIX：整套动态避障及干净退出仍未通过，不因性能优化完成而标记整体通过。**
