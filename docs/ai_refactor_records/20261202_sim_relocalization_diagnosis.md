# 仿真重定位与点云断流检查记录

## User Intent

检查仿真可以启动、但不能重定位且反复报告 ROGMap 无点云的原因。
本次只读诊断运行中的 `omni rmuc_2025`，不修改运行参数或业务代码，不构建，不发布初值、目标或速度，不重启仿真。

## Scope

仿真桥接、四路点云融合、Point-LIO、车体过滤、ROGMap、GICP 实际订阅、参数和 TF。

## Out of Scope

实车串口、比赛策略、控制器调参、地图重建、自动修改或验证修复。

## Explorer Findings

### Files inspected

- `src/simulation/sentry_simulation/launch/simulation.launch.py`
- `src/simulation/sentry_simulation/config/{ros_gz_bridge,point_lio_sim,gicp_sim,worlds}.yaml`
- `src/simulation/sentry_simulation/src/pointcloud_adapter.cpp`
- `src/simulation/sentry_simulation/resource/models/sentry_omni/model.sdf`
- `src/navigation/navi2_bringup/scripts/pointcloud_self_filter.py`
- `src/perception/Point-LIO/src/laserMapping.cpp`
- `src/perception/icp_relocalization/src/{gicp_node,gicp_ros_interface}.cpp`
- `src/perception/rog_map/include/rog_map_ros/rog_map_ros2.hpp`
- 本次启动日志：`~/.ros/log/2026-12-02-14-03-36-961360-robomaster-Default-string-25717/`
- 同次启动对应的 component_container、RViz、过滤器、create 日志。

### Active logic path

当前运行命令为 `ros2 launch sentry_simulation simulation.launch.py chassis_type:=omni world:=rmuc_2025 headless:=false rviz:=true`。
模型创建成功，四路 Gazebo PointCloud2 和 IMU 均有输出。桥接使用 `/points` 和正确的 PointCloudPacked 类型，未发现本次是话题拼写或不兼容 QoS 导致完全断流。

GICP 使用 `/cloud_registered_full`，不经过车体过滤器。ROGMap 使用 `/cloud_registered_filtered`。
因此过滤器断流直接阻断 ROGMap，但不能独立解释 GICP 的全部问题。

### Data flow

独立只订阅探针在 10 秒墙钟窗口内收到：

| 环节 | 消息数 |
| --- | ---: |
| 左前、左后、右前、右后原始点云 | 49、44、49、46 |
| 原始 / 过滤后 IMU | 1717 / 1723 |
| `/livox/lidar` | 4 |
| `/aft_mapped_to_init` | 30 |
| `/cloud_registered_full` | 2 |
| `/cloud_registered_filtered` | 0 |

另一个 15 秒窗口中，四路原始点云分别收到 60、65、82、75 帧；四路共有的相同时间戳只有 8 个，时间戳并集为 131 个；融合输出 4 帧，完整点云 1 帧，过滤后 0 帧。探针为 best-effort 接收，统计不能证明适配器实际收到的每个时间戳，也不能独立定位丢帧发生在渲染、传输还是调度。

适配器只保存四路各自最新一帧，要求时间差不超过 5 ms，否则清除最旧帧；另要求仿真真值位姿历史覆盖扫描窗口且插值间隔不超过 50 ms。原始点云时间戳存在明显缺口，结合严格四路同步条件，融合有效帧显著不足；不能直接靠放宽同步容差修复，否则会混合不同时刻的点云。

对一帧完整点云进行独立 TF 等待观测：

- 点云时间：`296.999995`。
- 最新 `camera_init -> body` TF：`296.997443`。
- 相差约 2.552 ms，但等待 1.5 秒仍然报 future extrapolation。
- 过滤器默认 `transform_timeout=0.05`，必须精确匹配点云时刻，所以该帧必然超时丢弃。
- 过滤器本次日志确有 `Skipping cloud: TF wait budget expired`。

Point-LIO 配置启用按点时刻发布 odometry，100 Hz 限频同时约束 TF；完整点云却标记帧末 `lidar_end_time`。帧末补全完整点云处没有同时保证 TF 覆盖该帧末时刻。融合输入稀疏时，TF 可能一直等到下一扫描才越过当前帧末，放大过滤器丢帧问题。

GICP 运行参数由只读 GetParameters 服务确认：

- `mode=initial_guess`。
- `wait_for_initial_pose=false`。
- `source_cloud_topic=/cloud_registered_full`。
- `timeout_seconds=15.0`。
- `enable_continuous_relocalization=false`。
- 初值 `[4.273618795070444, 6.811953827360876, 0, 0, 0, 0.062672]`。

实时 ROS graph 中 GICP 没有 `/initialpose` 订阅，也已经没有点云订阅，仅保留 odometry 等订阅。RViz 日志显示用户两次发送 `frame=map` 的初值。代码仅在 `wait_for_initial_pose=true` 时订阅初值，且回调要求消息 frame 与 `map_frame` 完全一致；仿真 `map_frame=pcd_map`，所以仅启用订阅仍会拒绝当前 RViz 的 map 初值。

观测到 `pcd_map -> camera_init` 持续发布，平移与启动默认值一致。源码存在 15 秒墙钟超时后发布默认位姿、取消计算 timer 并释放点云订阅的路径。运行现象高度符合该回退路径，但本次 launch.log 未保存 GICP 的 stdout，未直接取得超时分支日志；不将此推断当成已证实的配准状态。TF 存在不能证明 GICP 配准成功。

### Risk notes

- ROGMap 警告源于尚未接收并接受有效点云，文字提示话题名并不证明话题名错误。
- GICP 与 ROGMap 使用不同点云输入，必须分别验证。
- 本次是当前运行状态的短窗口观测，不代表完整启动过程的长期频率。
- 100 Hz 是配置目标；稀疏扫描输入下实际 odometry/TF 输出远低于该目标。
- 未执行重新定位服务调用，避免改变用户当前状态。

### Recommended modification boundary

后续修复宜分别处理：四路融合有效帧不足的来源；Point-LIO 完整点云与帧末 TF 覆盖；仿真是否允许 RViz 重置初值及 map/pcd_map 转换；默认位姿回退与真实定位成功状态的区分。
不要用最新 TF 替代点云时刻 TF，不应直接放宽匹配质量阈值或四路同步容差掩盖问题。涉及公共 Point-LIO 时应保留实车里程计频率和状态一致性。

## Modifier Changes

### Files changed

仅新增本检查记录。

### Key changes

无业务代码、参数、launch 或运行状态修改。

### Behavior preserved

保持现有仿真和导航运行状态。

### Behavior intentionally adjusted

无。

### Notes

未执行构建：AGENTS.md 禁止在未获用户明确许可前运行构建命令。

## Auditor Review

### Checks performed

- [x] 关键路径检查
- [x] 只读 git status 检查，开始时工作区无改动
- [x] 关键 topic、参数、TF、源码交叉检查
- [x] launch / yaml 生效路径检查
- [x] 用户允许范围内的只读运行观测
- [ ] 修复后的仿真验证（本次未实施修复）
- [ ] 如需构建，已取得用户明确许可（本次不构建）

### Issues found

融合及完整点云有效帧不足；完整点云时刻未及时被 body TF 覆盖，过滤后点云为零；RViz 初值没有订阅且 frame 约定不兼容；当前 TF 状态可能来自默认位姿回退，不能据此确认重定位成功。

### Final result

NEEDS_FIX。诊断完成，尚未修改或验证修复。
