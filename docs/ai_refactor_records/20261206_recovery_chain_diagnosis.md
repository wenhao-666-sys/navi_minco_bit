# 旧版脱困链路只读诊断记录

## User Intent

用户反馈车辆可以规划路径，但似乎不能脱困，要求排查当前运行链路。

## Scope

只读检查独立旧版FSM、恢复逻辑、Nav2行为树、控制器、当前参数和真实话题/日志。不发导航目标、速度或修改参数，不重启车辆。

## Out of Scope

不实施未确认的控制策略修改，不降低安全距离，不启用被注释的倒车/旋转行为，不修改QoS/线程/定时器，不执行Git写操作和构建。

## Explorer Findings

### Files inspected

minco_fsm.cpp、minco_planner.cpp、recovery_behaivor.cpp/.hpp、minco_utils.cpp、minco_mpc_controller.cpp、navigate_to_pose_w_replanning_and_recovery.xml、sentry1.yaml；运行日志component_container_mt_4933_1796546537579、controller_server_4937、bt_navigator_4943；实际get_parameters和20秒订阅结果。

### Active logic path

Nav2周期createPlan返回最简两点path并设置pending_goal→FSM生成全局种子和MINCO轨迹；独立脱困分支连续发布10点/0.5秒匀速参考到/opt_path→运行中的FollowPath调用MPC→/cmd_vel_mpc→串口。路径可视化存在不能证明完整MINCO参考或FollowPath仍有效。

### Data flow

16:50:05.303～16:50:24.005期间只读采样：/opt_path342条，每条10点，逐条满足publishEscapeCommand的匀速位置/速度/零加速度公式，第一条map系参考速度约(0.02267,0.49949)m/s。/cmd_vel_mpc未收到消息；/nav/serial/send380条全部零，实际速度2003条全部零；odom1852条。因此不是串口把持续有效MPC速度吞掉，也不能说当前从未进入脱困。

同期NavigateToPose状态消息全部为4/6终态，没有1/2/3活动状态。16:50:05.0228、.0458 BT报compute_path_to_pose goal应答超时；.0527 controller收到取消并停车；.0618 bt_navigator记录Goal failed。时间上对应采样开始前，支持“任务结束后FSM仍发脱困参考，而FollowPath不再运行/MPC无输出”。

### Risk notes

20秒采样是在当前目标失败后，不能外推此前每段静止都由同一原因造成。状态机状态没有公开话题，依据10点参考的精确形状及源码唯一脱困发布路径定位，不依赖看图猜测。没有闭环测试新目标，未改变任何运行状态。

其他源码问题：相同目标的周期createPlan无条件设置pending，FSM消耗后setMissionGoal→reset清零恢复计数；连续失败门槛5、FSM20Hz，约0.2秒目标刷新可能打断累计。此缺陷不能解释本次采样全部静止，因为这次已经发布脱困参考。RecoverServer::finishRecovery和reset的状态管理也需要在后续修改中审计。

Nav2 BT的倒车/旋转节点均注释，behavior_server仅wait，现有恢复主要是清costmap与planner内部脱困。独立旧版safetyTimer仅设置is_traj_safe，不发空参考；不能套用12月5日动态链路的“安全定时器发空参考覆盖脱困”结论。

实际参数读取：fail_threshold5、cooldown1s、recovery_window3s、escape_speed0.5m/s、scan_z_min_abs=-0.28。default_server_timeout配置20，需按安装Nav2实现的milliseconds单位理解；注释中“秒”不可靠。规划、地图、FSM调度延迟可能造成应答超时，但当前采样未量化超时的CPU/锁根因，不能把全部失败归结为20ms配置。

### Recommended modification boundary

优先修复重复相同目标不应重置任务/失败计数；对齐导航动作结束与FSM恢复退出生命周期，避免已取消任务继续发布参考；测量并调整合理的动作应答预算，而非关闭安全检查或让控制器在取消后自行运动。必须保留实际新目标切换和取消语义。不在只读诊断中直接实施这些修改。

## Modifier Changes

### Files changed

仅新增本诊断记录；外部只读证据/home/robomaster/navi_rollbacks/20261206_recovery_diagnosis/live_probe.json和params.json。业务源码、参数及启动文件无修改。

### Key changes

无运行行为变更。将推断与观测分开记录，纠正仅从计数门槛解释当前静止的假设。

### Behavior preserved

当前车辆进程、PTP、导航、控制和串口全部原样运行；不发新目标、不输出速度、不重启、不构建。

### Behavior intentionally adjusted

无。

### Notes

未执行构建：本次只读诊断不需要编译；遵守AGENTS.md未经许可不得构建的限制。

## Auditor Review

### Checks performed

- [x] 实际启用行为树与源码链路检查。
- [x] 当前参数get_parameters只读核查。
- [x] 20秒真实topic采样和342条脱困参考公式核对。
- [x] 动作终态、BT超时、FollowPath取消时间对应检查。
- [x] 区分旧版safetyTimer与新动态链路，未移植错误因果。
- [x] 未修改业务文件、运行参数、QoS、定时器或发送控制指令。
- [ ] 任务生命周期修复及取消/新目标/脱困回归，尚未实施。

### Issues found

当前采样直接证据支持任务已终止但FSM继续发布脱困参考，MPC没有活动控制循环；重复目标重置恢复计数为额外源码问题。BT超时更底层的阻塞来源尚未量化。

### Final result

NEEDS_FIX：只读诊断完成，脱困/任务生命周期仍需修复，未宣布实车脱困通过。
