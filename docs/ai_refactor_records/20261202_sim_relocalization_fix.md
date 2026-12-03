# 仿真点云与重定位修复记录

## User Intent

修复“仿真能启动，但不能重定位，ROGMap 持续无点云”，成功验证后交付。
用户本轮明确允许构建相关 ROS 2 包并运行仿真验证。
遵守最小修改、不提交、不推送、不改比赛策略的约束。

## Scope

当前 `omni rmuc_2025` 仿真点云适配器、Point-LIO 帧末发布、仿真 GICP 与 RViz 初值接口，以及相关启动配置。

## Out of Scope

MINCO/MPC 算法或参数调整、行为树、实车串口、地图重新配准、坐标系原点重新定义、运动跟踪精度验收。
没有发布导航目标或非零速度。

## Explorer Findings

### Files inspected

详见同日 `20261202_sim_relocalization_diagnosis.md`，另检查仿真 CMake、IMU conditioning、仿真现有测试、车体过滤测试、安装后的配置与库。

### Active logic path

四路 Gazebo PointCloud2 → bridge → pointcloud_adapter → `/livox/lidar` → Point-LIO。
完整点云直接进入 GICP，同时经车体过滤进入 ROGMap。
Point-LIO、适配器、planner 在同一 component container；bridge、Python 过滤器、GICP 仍独立进程。本次没有调整容器组合。

### Data flow

- 8 秒对比订阅：四路 reliable 各约 56 帧，共同时间戳 56；best-effort 每路 16～22 帧，共同时间戳仅 1。bridge 四路提供 reliable，适配器原请求 best-effort。
- 适配器原实际编译 flags 没有优化参数，逐点 Eigen 变换影响吞吐。
- 完整点云使用帧末时间，原 TF 限频只覆盖较早的特征点时间。
- 仿真 GICP 未订阅初值，且原回调只接受 `pcd_map`；RViz 发 `map`。
- 原仿真允许 15 秒超时后发布默认位姿，不能据 TF 存在证明匹配成功。
- PCD 预处理耗时约二十多秒，原初值订阅又在预处理之后创建，加载期间的点击会丢失。
- 仿真 IMU 启动覆盖值为 1000，而 conditioning 默认和现有测试要求垂向动态限制为 0；首次全量测试揭示此已有不一致。

### Risk notes

本次修改涉及公共 Point-LIO 发布路径，采用最小改动策略；不修改滤波器内部状态、比赛参数、topic/frame 名称或已有 base_link 偏移。
帧末预测只是发布快照，不把预测结果写回 KF。严格按点云时刻查询 TF，不使用 latest TF 代替，不放宽同步容差或匹配质量阈值。

### Recommended modification boundary

仅修输入可靠性、适配器构建优化、完整点云与帧末 TF 一致性、初值接收/转换与确认状态。

## Modifier Changes

### Files changed

1. `src/simulation/sentry_simulation/src/pointcloud_adapter.cpp`
2. `src/simulation/sentry_simulation/CMakeLists.txt`
3. `src/simulation/sentry_simulation/launch/simulation.launch.py`
4. `src/simulation/sentry_simulation/config/gicp_sim.yaml`
5. `src/perception/Point-LIO/src/laserMapping.cpp`
6. `src/perception/icp_relocalization/include/gicp_ros_interface.hpp`
7. `src/perception/icp_relocalization/src/gicp_ros_interface.cpp`
8. 本记录。

### Key changes

- 四路仿真大点云输入请求 reliable；其余适配器输入/输出 QoS 不变。
- 仿真包未指定构建类型时默认 Release；最终 adapter flags 为 `-O3 -DNDEBUG`。
- 用当前估计状态生成帧末位置、旋转和速度发布快照；补全完整点云并先发布同一时刻 TF。odometry 仍受原 SensorTimeRateLimiter 限制，帧末 TF 不再被 odometry 限频遗漏。
- 同一时刻 body/base_link/slambase 三个 TF 一次发送，减少回调数量。
- 新增 `accept_initial_pose`，默认继承已有 `wait_for_initial_pose`，旧配置的等待策略不变。仿真设置 accept=true、wait=false，保留出生点自动初值，并允许随后手动重定位。
- 初值支持先按 TF 从输入 frame 转换到 PCD frame，再计算 camera_init 初值。拒绝无效或不连通的坐标系。
- 初值订阅提前到 PCD 预处理之前，TF listener 同样提前建立。
- 仿真使用真实存在的 `body` 作为初值参考；关闭超时默认位姿回退，并在三窗口质量确认后才持续发布定位 TF。
- 仅仿真进程设置过滤器 OPENBLAS_NUM_THREADS=1 和 GICP OMP_WAIT_POLICY=PASSIVE，减少线程竞争；过滤器算法和 50 ms 等待预算不变。
- 仿真 IMU 垂向动态限制恢复为 conditioning 默认值 0，与现有测试约定一致。

### Behavior preserved

四路同步 5 ms、扫描周期、采样点数、GICP 匹配质量阈值、三窗口稳定性门槛、topic/frame、地图、控制器、planner、比赛参数和已有车体偏移保持不变。

### Behavior intentionally adjusted

点云接收避免 best-effort 分片丢包；完整点云不再因帧末 TF 缺少而长期断流；仿真手动初值实际生效；默认位姿不再冒充定位成功。
公共 TF 改为同帧合并发送，帧末补充对应 TF，odometry 发布快照精确预测到发布时刻。

### Notes

构建均已获得本轮明确许可，主要命令：

```bash
source /opt/ros/humble/setup.bash
source install/setup.bash
export CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2
export PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 PYTHONDONTWRITEBYTECODE=1
colcon build --packages-select sentry_simulation point_lio icp_relocalization --symlink-install --executor sequential
```

增量修改后分别重新构建 `icp_relocalization`、`point_lio sentry_simulation` 和 `sentry_simulation`，均成功。
最后一轮 Point-LIO/simulation 构建通过（约 63 秒）；最后一轮 GICP 构建通过（约 43 秒）。
已有 underlay override 和 PCL CMake policy warning 未阻断构建。
初次 pytest 被用户环境的 anyio/旧 pytest 插件版本冲突阻断，禁用第三方自动插件后正常执行；未修改系统 Python 安装。

## Auditor Review

### Checks performed

- [x] 关键路径检查
- [x] diff / whitespace 检查
- [x] topic/frame/参数/发布顺序 grep 检查
- [x] XML / launch / YAML 静态解析
- [x] 用户允许范围内的测试或静态检查
- [x] 构建已取得用户明确许可
- [x] 三个相关包及最终增量均构建成功
- [x] 仿真与过滤器现有测试 61 项通过
- [x] 自动初值完成三窗口质量确认
- [x] 已定位后发送 map 初值，接收并再次完成三窗口确认
- [x] 最新二进制重启后自动定位与 map 初值二次确认
- [x] 初值订阅早于 PCD 预处理的创建顺序静态检查

### Issues found

此前持续无点云已解除。稳态 12.14 秒观测中融合 69 帧、完整点云 58 帧、过滤后 37 帧；ROGMap 有非空障碍点云，未再持续报告无输入。
高负载下仍可能出现少量严格 TF 等待超时或 best-effort 观测丢帧，本次不承诺无丢帧或达成固定实时频率。
大窗口探针若执行逐帧高频 TF 轮询，会影响自身接收，不能将其 TF 覆盖计数直接视为发布端缺失；单独轻量 endpoint 探针确认观测的尾部 12 帧均有精确同时间戳 TF，通常比点云到达早约 3～5 ms。

受控手动重定位发送 map 初值，叠加 0.08 m / -0.04 m / 0.02 rad 偏差；GICP 再次确认后与原定位平面差 0.00319 m。重新确认期间 TF 发布暂停约 12.26 秒；不能把该阶段旧缓存 TF 当成新定位结果。
验证中短暂出现过定位 TF 切换期间的 Nav2 extrapolation 报错；最终仍完成二次确认。未验收运动跟踪精度。

运行证据：

- `/tmp/sentry_sim_final_20261202.log`：自动与手动定位各一次确认。
- `/tmp/sentry_sim_manual_reset.json`：手动初值与二次定位对比。
- `/tmp/sentry_sim_stable_counts.json`：稳态点云计数。
- `/tmp/sentry_sim_early_pose_20261202.log`、`/tmp/sentry_sim_early_pose_result.json`：最新初值排队验证。

最新二进制验证报告 accepted=true、confirmed=true、fallback_used=false；日志中有自动和手动两次独立的三窗口确认。
该脚本未保存相对进程启动的精确发送时刻，不能把它当成“PCD 加载中消息排队耗时”的定量证明；提前建立订阅的顺序已检查源码。
测试实例在交付前退出，避免重复启动世界与 ROS 节点。

### Final result

PASS（当前 omni/rmuc_2025 点云输入恢复、自动定位及 map 初值手动重定位已构建并运行验证；不代表已验收运动跟踪精度或无丢帧）。


## 交付后日志复查（2026-12-02，14:52 启动实例）

用户附件前半是旧实例退出日志，后半对应启动 PID 65221。只读核对附件、该实例 launch.log 和 GICP 节点日志，未修改业务代码，未构建、未重启。

- 启动时间 1796194377.781，Ctrl+C 时间 1796194415.742，总计约 37.96 秒。
- RViz 在第 6.17 秒和第 20.77 秒发送 map 初值；GICP 在第 24.78 秒明确接收两次初值，证明提前订阅与 map 初值接收路径已生效。
- 附件截止于 Count: 0/3，未出现定位确认、质量拒绝或初值保护拒绝结果；终止距离开始处理初值约 13.18 秒。
- 先前最新二进制验证日志中，首轮 GICP 匹配耗时约 19.5 秒。因此本次不能仅凭 38 秒内仍无 map TF 判断配准已失败。
- 第二次点击 (4.79103, 6.71006) 距配置出生位置 (4.234, 7.3) 约 0.811 m；这只是按出生位置的几何对比，不能替代 GICP 的实际修正量。现有初值修正上限 0.5 m，后续有被保护拒绝的可能，当前没有对应结果日志，不能断言。
- map 与 camera_init 在匹配确认前不连接，Nav2 的等待 TF 和 RViz message filter queue full 因此可以出现在启动阶段。
- 本次退出时仍有 component_container -11、RViz/controller -6 等退出异常，发生在 Ctrl+C 之后；不能将其当作本次启动前已崩溃，也不能声称退出问题已修复。

本轮结果：定位验收未完成（主动终止），不据截断日志判定算法成功或失败。推荐先使用自动出生点初值、保持静止、不重复点击，观察 60～90 秒并以三窗口确认日志为准；持续无确认时需检查完整 GICP 配准结果。此前 PASS 仅对应已记录的受控定位测试，不表示启动无等待、退出无异常或运动跟踪精度已通过。
