# 动态障碍提取、跟踪与 ESDF 仿真复现 改造记录

## User Intent

在当前导航工程复现 5.4.2.3：依据占据历史/更新时间提取动态候选、聚类、匀速 Kalman 观测与卡方关联，获得障碍运动速度。用户提供 `/home/robomaster/动态障碍聚类跟踪与ESDF接入_仿真复现提示词.md`，其中 A/B/C 实际入图、速度定向扩散、真实移动实体和对照验收均作为要求。用户直接要求 CV，优先于附件 CA 描述。

用户明确授权“允许构建、测试和仿真验证”。只操作仿真，不访问真实串口/底盘；不执行 Git 暂存、提交、推送等写操作。单 Agent 实施，未使用 writingplans 或多 Agent。记录为事后审计材料；NEEDS_FIX 是整个复现任务尚未验收，不代表仅编译结论。

## Scope

- perception/dbscan_cluster、perception/rog_map：默认关闭的新证据/跟踪/覆盖路径。
- 必要 DynamicObstacle 消息字段、MINCO 动态安全失效处理、MPC 无参考零速输出。
- 专用 Gazebo 测试入口、真实可扫描实体、平地隔离环境、RViz、评价与驱动脚本、测试、说明书。
- 本次涉及既有比赛导航安全链，采用最小改动策略；原参数、CA/视觉路径和普通仿真入口默认保持，专用参数单独配置。

## Out of Scope

真实串口、硬件标定修改、替换 MINCO/MPC、重新启用 backup、更换底盘、全仓库重构、版本控制写操作。没有可靠地面高度模型时不验收 S10。不得将 flat_arena 已知位姿启动当作 GICP/RMUC 定位验收。

## Explorer Findings

### Files inspected

- simulation.launch.py、nav2_sim.yaml、point_lio_sim.yaml、worlds.yaml、SDF、pointcloud_adapter.cpp、cmd_vel_adapter.py。
- dbscan_cluster 既有聚类、PCA、CA tracker、视觉回调、参数和构建文件。
- rog_map 的 ProbMap 射线缓存/概率更新/active/滑窗、projection、field、MapSnapshot、DynamicLayerQueryAdapter、ROS 更新与可视化回调。
- MINCO PlannerModeContext、FrameAwareRogQuery、TrajectorySafetyChecker、FSM、全局搜索、ReplanLocal、安全 timer 与发布路径。
- MPC 缓存、空参考处理、全局 frame、lever-arm 速度补偿及仿真转发 watchdog。
- navi2 pointcloud_self_filter 源码和既有测试，只读，没有更改其通用过滤流程。

### Active logic path

```text
4路 Gazebo 真实扫描 → adapter + Point-LIO（同一 MT container）
→ 完整去畸变世界点云 /cloud_registered_full，camera_init，帧末传感器时间
→ Python self_filter（独立进程，保留时间/frame）→ /cloud_registered_filtered
→ planner_server 内 ROGMap（独立云回调组、更新组）
→ 同批动态候选 /perception/dynamic_points，SensorDataQoS
→ dbscan_cluster_node（独立进程）→ /perception/dynamic_obstacles
→ 原始命中/未知风险 + 当前 OBB + 速度预测 mask
→ 融合先验、投影、实际 field、query snapshot
→ PRIORMAP 的 map↔camera_init FrameAwareRogQuery
→ MINCO 优化/全段验证/剩余轨迹安全监视 → /opt_path
→ MPC 引用缓存 → /cmd_vel_mpc → 既有仿真适配器
```

### Data flow

旧体素只有 last_hit/last_update，无 EVER_FREE。旧 CA 的 dt 截断、视觉占位零速度以及固定预测高度不用于新 CV。原聚类范围以世界原点裁剪，现新增可传实际机器人位置的接口，旧调用保持默认。

source stamp 与状态 stamp 分开。timer/预测不能更新真实观测年龄。地图、tracker 使用 ROS 时间；计算耗时用 steady_clock。新感知和地图不读目标真值；旧模拟 adapter 已使用机器人真值做运动补偿，边界明确保留。

### Risk notes

1. 原 Point-LIO/仿真定位修复已有 7 个修改文件：Point-LIO laserMapping、GICP hpp/cpp、sentry_simulation CMake/gicp_sim.yaml/simulation.launch.py/pointcloud_adapter.cpp。本任务没有覆盖旧修改，文件中可能同时存在前次与本次差异。
2. 实际观测到 full cloud 对应 TF 最终存在，但部分 TF 接收晚数百毫秒至约 1.86s 墙钟；仅扩大 self_filter 超时不能解释或消除所有丢帧。ROS 新 CV 加有界精确时间 TF 重试，未改 QoS/回调组/周期。
3. 当前实车 base_link 偏移与仿真 SDF 不重合，约 .438m；基础 yaw 固定，物理 body 却可旋转。专用对照锁角速度隔离平移，不能声称旋转导航已修好。
4. 原软 safe_dist=.45m、硬 collision_dist=.20m。专用软距离改为 .65m、硬检查 .45m，另 .40m 补导航参考点偏移；相等的软/硬阈值曾导致软最优解反复被硬拒绝，原配置不改。
5. 目标过期后若直接揭示旧先验 FREE，遮挡中的目标会消失。本次保持 UNKNOWN，是否阻塞遵守既有 unknown_as_occupied；早期无条件阻塞 UNKNOWN 的实现造成保守等待，冻结版本已修正，失败数据保留。
6. 全部历史轨迹参与新动态安全监测会被身后障碍永久否决；仅新动态路径监视按当前位置截取剩余轨迹，同时检查当前位置。新候选仍保留全段 validation。

### Recommended modification boundary

不更名旧接口、不调比赛默认值、不恢复 backup。当前与预测覆盖分开，真实区域过期为未知而不是假自由。新安全失效仅随动态开关开启；MPC 无参考时同步发布自定义零速度，修补既有自定义接口无明确零指令的缺口。

## Modifier Changes

### Files changed

- 新增 `src/perception/rog_map/include/rog_map/{dynamic_evidence.hpp,dynamic_overlay.hpp}`。
- 修改 ROGMap `prob_map.h/.cpp`、`rog_map.h/.cpp`、`rog_map_core/config.hpp`、`rog_map_ros/rog_map_ros2.hpp`、`performance_monitor.hpp/.cpp`、CMake/package.xml。
- 新增 dbscan_cluster `include/constant_velocity_tracker.hpp`、`src/cv_ros_interface.cpp`、`config/dynamic_sim.params.yaml`、`test/test_dynamic_obstacle_core.cpp`、`test/test_cv_ros_integration.py`。
- 修改 dbscan_cluster 聚类/ROS interface hpp/cpp、CMakeLists.txt。
- 修改 `src/ros_interfaces/msg/cluster/DynamicObstacle.msg` 及 CMake/package.xml。
- 修改 `src/navigation/minco_planner/src/minco_core/minco_planner.cpp`、`src/navigation/minco_controller/src/minco_mpc_controller.cpp`。
- 新增 sentry_simulation `plugins/dynamic_obstacle/DynamicObstacleMotion.cc`、`launch/dynamic_obstacles.launch.py`、`config/dynamic_obstacles.yaml`、`config/dynamic_obstacles.rviz`。
- 新增 `sentry_simulation/{dynamic_test_control.py,dynamic_test_run.py,dynamic_evaluation.py}`、`test/test_dynamic_evaluation.py`。
- 后续新增 `sentry_simulation/{dynamic_test_suite.py,dynamic_test_report.py,dynamic_test_fault.py}`、对应测试及 `tools/render_dynamic_obstacle_trials.py`，用于隔离批次、只读评价、仅所属进程断流测试和原生 field 离线视频。
- `navi2_bringup/scripts/pointcloud_self_filter.py` 增加默认关闭的 performance_csv，记录收到、覆盖、超时和发布；普通过滤流程、队列、QoS、TF 精确查询不变。
- 修改 sentry_simulation CMake/package.xml、原 launch 只增默认兼容的参数覆盖入口。
- 新增 `docs/dynamic_obstacle_simulation.md`；本记录覆盖旧的“仅核心实施”状态。

### Key changes

- EVER_FREE 统计该体素连续有效自由观测，未扫描该体素的全局帧不增计数、不清零；真实 HIT/观测 UNKNOWN 才打断。全局索引、历史 26 邻域约束、当前时间分组、TTL、真实连续晋升、滑窗/回退清理。未知首见仍普通占据。
- TTL 不写 FREE。未重新观测为空的历史命中保持 UNKNOWN（snapshot value=255），可通行性遵守既有 unknown_as_occupied；不续命 ID、框和预测。真实自由观测解除，窗口/重置清理。
- CV 四维，真实 dt 连续白加速度 Q、Joseph 更新、2DOF NIS 门控、距离/IoU 贪心关联、净位移+速度迟滞、pi 朝向等价处理。三帧有界 TF 队列，超 .4s 输入不接收，不拿最新 TF 替代。
- 原始瞬时命中低延迟入图，跟踪 OBB 当前覆盖、速度扫掠分别合并；半格采样+余量保证扫掠连续。独立可移除覆盖，不改静态/先验。原始/未知体素也使用专用几何余量。
- 当前几何与规划场分别可查/可视化，预测进入实际 EDT、query、优化、验证和安全监测，非仅 Marker。
- 动态输入超龄或旧轨迹不安全时发布空 /opt_path；全局搜索失败未进入 ReplanLocal 也覆盖。MPC 无有效参考时同步发布零 /cmd_vel_mpc。真实制动仍需试验。
- SDF 移动物体有 visual/collision，kinematic 位姿控制，有真实雷达回波；真值输出与新感知隔离。
- 专用 matching flat arena、RMUC 可选入口、场景/seed/速度/距离/三版本控制、显式启停、reset、导航/冻结参考自动驱动、评价数据。
- RViz 目标框/速度/ID、真实入图预测、两种 field、路径、TF、机器人模型；按订阅构建 Marker。
- CSV 增加必要候选提取耗时/点数；修正既有 raycast/prob_update CSV 列标 ms 却记录秒的问题。未承诺实时预算通过。
- 2026-12-03 补充融合/当前几何 field 耗时，并在 map.csv.dynamic.csv 单独区分真实云更新和时钟维护，避免把 timer 当作传感器帧。当前几何场与实际规划场同一更新 stamp 配对发布，消除异步场比较的伪方向性。

### Behavior preserved

普通导航/实车默认 dynamic=false；旧 CA/视觉路径保留。topic/frame 名、默认 QoS、控制/重规划频率、Nav2 组合不更改。原定位修复保留，backup 仍未重新启用。原比赛 max_velocity、hard collision_dist、实车标定不改。

### Behavior intentionally adjusted

专用配置启用动态路径、.40m 几何校准余量、.65m 软距离和 .45m 硬检查，锁 MPC angular velocity 为 0 以隔离平移（既有固定 base_link 航向与物理 body 不一致，旋转导航仍未验收）。专用 BT 服务确认超时 500ms、container executor 线程数 4；普通默认不变。专用 self_filter 等待默认 .2s，冻结对照显式用 1.0s；普通 launch 默认 .05s 不变。测试仿真 real_time_factor 默认 .25，不能据此宣布实时 10Hz 通过。

新 DynamicObstacle 增加观测时间、dynamic_confirmed、predicted，改变线协议，依赖包必须重建。MPC 无参考零输出属于明确的安全行为修正，即使动态功能关闭时也生效。

### Notes

授权后的主要构建命令：

```bash
source /opt/ros/humble/setup.bash
source install/setup.bash
CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build \
  --packages-select rog_map dbscan_cluster minco_planner sentry_simulation \
  --symlink-install --executor sequential \
  --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release
```

消息/依赖接线阶段也已构建 ros_interfaces、minco_controller。本轮四包构建完成，再单独构建 rog_map（10.7s）及 minco_planner（45.2s）完成。首次核心测试接线缺 Eigen include 失败为本次问题，已修；后续只有既有 fmt/unused、PCL/CMake 与 colcon override 警告。ament 选择的 Python 未发现 pytest，因此 Python 测试使用已实际可用的 python3 手工运行，不能说 CTest 自动跑了这些测试。

证据目录：`/home/robomaster/dynamic_obstacle_results/20261202/`。早期 /tmp 会被环境重置清掉，不再引用不存在的日志。当前持久目录含 build*.log、core/ROS/Python 检查日志、performance_summary.json、各轮 events/evaluation/driver/run/world/map/tracker/planner CSV。arena2/bag 包含真实动态点、TF、目标真值等，不能当作完整导航 bag。

## Auditor Review

### Checks performed

- [x] 关键路径检查（查询、field、MPC 缓存失效链）
- [x] diff 检查：git diff --check 通过；保留已有定位改动
- [x] grep 检查：frame、stamp、TTL、prediction、opt_path、backup
- [x] XML / launch / yaml 静态解析
- [x] 核心 17 组 C++ 检查通过，含 20 帧候选、0.5/1.2/2.0m/s、静态抖动、回退/滑窗、实际 field/query 删除/重叠及两种 UNKNOWN 策略
- [x] 实际 CV ROS 节点合成消息集成检查通过：精确 TF 延后、同 ID/速度、暂停、超时、回退后新 ID
- [x] 最新 69 项 Python 检查通过（61 项仿真脚本与评价、8 项自体过滤），见 20261203/python_regression.log
- [x] 如需构建，已取得用户明确许可
- [x] 冻结版本三版本各三次到达/无几何碰撞，9 次证据保存完整
- [ ] 稳定有效提前量与完整跟踪验收：目前仅 1/3 对照满足预测先入场且提前 ≥.05s
- [ ] 全场景矩阵与视频证据

### Issues found

| 项目 | 目前证据与结论 |
|---|---|
| S01 静态静止 | 多轮移动前 10ROS秒预热未见候选；短时观测，不能等同每分钟误报率验收 |
| S02 静态自运动 | 未完成；固定 base_link 航向与物理旋转不一致，专用平移对照锁角速度 |
| S03 单目标 | 1.2m/s 实扫可跟踪/测速，仍有 ID 切换和确认超时；.5/2.0 仅核心合成通过，实际未验收 |
| S04 交叉 | 场景已实现，未运行验收 |
| S05 遮挡/消失 | ROS 合成 TTL/漏检通过，真实遮挡未验收 |
| S06 横穿 | 早期 nav_prediction 等失败保留；后续 frozen 三版本各三次均到达、几何接触 0。预测曲线提前量为 +.160/-.077/-.182s，后两组首次曲线早于预测入场，因此稳定预测收益仍未通过 |
| S07 迎面 | 场景已实现，未运行验收 |
| S08 无法绕行 | 场景/失效保护已实现，真实制动包络未验收 |
| S09 走停/再移动 | 脚本及核心迟滞/晋升通过，实际未验收 |
| S10 地面高度 | 未完成，无坡道地面估计器 |
| S11 断流/RViz | cloud/tracker 各中断 2ROS秒、RViz 关闭实测：均恢复并到达、无几何接触。点云输出断流初速1.015m/s，首次零指令 .120s，稳定停车 .997s，位移 .409m；tracker 断流后预测清零、原始当前覆盖仍保护。只代表该次条件，不泛化所有制动工况 |
| S12 暂停回退/滑窗 | 核心与 ROS 暂停/回退通过，完整 Gazebo 滑窗往返未验收 |
| S13 反向/离开 | 核心扫掠反向/删除通过，实际方向与轨迹收益未验收 |

udp_single（非导航）251 帧地图实测：候选提取 p50/p95/p99≈72.5/104.8/145.1ms；完整更新≈169.3/221.7/266.9ms。包含启动和静态段，不能称指定稳定恒速段性能验收。其恒速筛选样本 MAE≈.115m/s 仍不足以掩盖 2 次 ID 切换和约1.70s确认延迟。后续评价另要求至少2s连续有效窗口，窗口不足时 qualified 指标为空。

2026-12-03 的静止机器人 1.2m/s 长时实扫：已匹配速度 MAE .1015m/s，但无满足至少2s的连续有效窗口，3次 ID 切换、确认延迟 .999s，仍不能验收无遮挡稳定跟踪。ROS 20..49.9 的158云帧候选提取 p50/p95/p99=91.65/125.75/137.16ms，完整更新197.87/266.21/298.55ms，帧数未达200，且包含往返与地图窗口可见性变化，不称恒速稳定性能验收。聚类中位 .265ms、关联 .009ms，主要耗时不在 Kalman 求解。

完整九次对照报告：`/home/robomaster/dynamic_obstacle_results/20261203/frozen_comparison.md`。源码快照在 `20261202/frozen_comparison/source_snapshot`，当时核心版本保持冻结；后续计时及过滤器诊断另记版本。离线原生场视频在 `20261202/frozen_comparison/comparison_seed0.mp4` 和 `20261203/comparison_seed1.mp4`。最新续作事实见 `20261203_dynamic_obstacle_progress.md`。

最终验收仍未完成，必须继续处理 ID、观测间断和稳定预测收益。已保存失败数据，未将截图、field 变化或编译通过当作提前避障成功。

### Final result

NEEDS_FIX（主链、构建/核心及九次横穿到达/净空通过；完整跟踪、稳定预测收益与完整场景验收未完成）。
