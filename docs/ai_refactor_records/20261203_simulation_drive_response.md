# 专用仿真底盘速度响应 改造记录

## User Intent

用户实测认为规划快、车体响应慢，慢速和延迟不符合实车，来车可能撞到无法避开的机器人，要求继续完善。沿用本动态任务已明确的构建、测试及仅仿真授权。无Git写操作，无实车串口、无多Agent。

## Scope

专用平地仿真底盘响应对照、模型文件覆盖、时间倍率实测及速度阶跃验证。不通过瞬移/强置速度替换物理仿真。

## Out of Scope

无实车阶跃数据，不能声称模型已匹配实车。暂不改实车MPC或规划参数，不删除碰撞和断流停车、不放宽障碍物几何、不改普通仿真默认增益或倍率。

## Explorer Findings

### Files inspected

MecanumDrive2.cc、cmd_vel_adapter.py/kinematics.py、simulation.launch.py、dynamic_obstacles.launch.py、nav2_sim.yaml、dynamic_obstacles.yaml、MPC速度输出路径、SDF质量及摩擦、现有测试和本机Gazebo组件头文件。

### Active logic path

MPC /cmd_vel_mpc在camera_init输出，adapter按里程计yaw旋转到车体系，经bridge /sim/cmd_vel→/sentry/cmd_vel，MecanumDrive2以底盘局部速度误差施加有限力；不是速度直接赋值。默认X P=100/力上限100N，Y P=500/200N，车体35kg加轮与传感器。专用仿真RTF默认.25，模拟速度不能直接按墙钟观看得出速度不足结论。

### Data flow

无导航目标阶跃测试向现有/cmd_vel_mpc发1m/s，观察物理/sim/ground_truth/odom。8～11ROS秒X阶跃，13～16秒Y阶跃，其余零。无其他发速节点竞争，保留实体接触/质量/摩擦与完整感知负载。消息速度模长用于区分坐标方向，延迟用仿真时间，实际RTF用ROS/steady时间跨度。

### Risk notes

高增益配置只减少模拟执行误差，不解决地图掉帧、追踪或不安全参考。快底盘也会在刹车前走更远，不能只比较停车时间。随机来车是运动学实体，不主动避车。真实与模拟加速度、延迟仍需实测标定，不能用一次阶跃宣布已匹配实车。

### Recommended modification boundary

新增默认baseline的drive_profile=responsive，只允许flat_arena；增加已有插件SDF可选增益和力上限，旧值保持，模型文件输出到本次结果目录，普通model.sdf不改。保持所有控制话题/QoS/频率和规划安全检查。

## Modifier Changes

### Files changed

- src/simulation/sentry_simulation/plugins/mecanum_drive2/MecanumDrive2.cc
- src/simulation/sentry_simulation/launch/simulation.launch.py
- src/simulation/sentry_simulation/launch/dynamic_obstacles.launch.py
- src/simulation/sentry_simulation/sentry_simulation/dynamic_test_suite.py
- src/simulation/sentry_simulation/sentry_simulation/dynamic_test_report.py
- src/simulation/sentry_simulation/test/test_simulation_contract.py
- docs/dynamic_obstacle_simulation.md
- 本记录、进度记录

### Key changes

responsive生成独立robot.sdf：X/Y P=1000、力上限180N。质量、摩擦、传感器、角速度控制保持。simulation.launch.py支持显式model_file，默认仍原文件。suite --drive-profile，run.yaml记录，报告按配置隔离以免混合不同物理模型。

### Behavior preserved

drive_profile默认baseline；原X/Y增益、力上限与普通实车/仿真默认保持。RTF默认仍.25，不因本次测试自动改为1。不修改MPC加速度约束、话题、控制器频率、碰撞失效停车。

### Behavior intentionally adjusted

仅显式responsive平地仿真改变物理速度反馈，仍施加有限世界力，不修改真值或强制位姿。profile不是实车标定。

### Notes

构建：`CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build --packages-select sentry_simulation --symlink-install --executor sequential --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release`，1包通过7.37秒，日志`/home/robomaster/dynamic_obstacle_results/20261203/response/build.log`。已有本任务明确授权。

证据根目录`/home/robomaster/dynamic_obstacle_results/20261203/response`。baseline在改二进制前结束，responsive在构建后新世界启动。单独域176/177/178，localhost，独立partition，所属进程清理；step.py/analyze.py、command.json、samples.json可复查。

| 1m/s阶跃，RTF=.25 | 旧X | 旧Y | responsive X | responsive Y |
|---|---|---|---|---|
| 末1秒平均实际速度m/s | .7480 | .7397 | .9674 | .9256 |
| 首次达到.9m/s，ROS秒 | 3秒内未达到 | 3秒内未达到 | .25 | .37 |
| 发零后连续10样本低于.05m/s，秒 | .82 | .13 | .23 | .16 |
| 至稳定停车位移m | .2171 | .0479 | .1088 | .0789 |

两组实际RTF均.25000。Y停车时间和位移并非全部变好，因为初速不同；不能将其写成全方向制动能力已提升。responsive还有约3.3%/7.4%的稳态误差。

## Auditor Review

### Checks performed

- [x] 关键链路、默认参数与话题检查
- [x] 阶跃前后实际物理速度、停止位移
- [x] 构建明确授权且通过
- [x] 67项仿真Python测试通过6.39秒（新增模型隔离/物理质量/传感器保留测试）
- [x] 最终diff/AST/生成模型XML检查；测试包含YAML加载与模型隔离
- [x] RTF=1负载与动态避障闭环（运行完成、验收失败）
- [x] 新模型RTF=.25/.5/1各一次迎面闭环，保留失败数据

### Issues found

suite/report接线之后8项相关回归通过.81秒，report_tests.log。完整67项测试已在模型接线后通过；随后仅suite/report追加profile隔离并做针对性回归。diff --check、Python AST及实际生成的模型XML通过。六份代码结束时快照在source_snapshot；完整命令、CSV、events保留。无未授权构建或Git写操作。

### 实时倍率与闭环结果

responsive在RTF目标1下实际倍率约.9978；单独底盘阶跃稳态和上升时间与.25相同，X/Y稳定速度.9674/.9256，t90=.25/.37ROS秒。因此播放倍率与模拟底盘执行误差是独立问题。

新模型三种倍率各一次迎面实扫闭环（reliable、.5秒预测、soft-only、其余条件相同，新世界、依次执行，隔离域179/180/181）：

| RTF目标 | 到达 | 几何接触事件 | 最小净空m | 地图更新平均/p95墙钟ms |
|---|---|---|---|---|
| .25 | status4 | 0 | .69439 | 209.0 / 382.3 |
| .5 | status4 | 3 | -.14661 | 240.8 / 425.1 |
| 1 | 未在25ROS秒目标运行窗内到达，随后取消 | 4 | -.49405 | 306.0 / 375.4 |

不能据status4称.5通过，也不能将各一次结果外推稳定概率。旧soft-only baseline seed0在先前版本冻结实验净空.316m、运行约10.23ROS秒，本新模型.25本次到达约6.34ROS秒、净空.694m；不是同期多次随机配对，不宣称纯因果统计收益。

RTF=1地图开销中，占据更新平均190.0ms（包含动态证据提取132.1ms），射线46.2ms、投影51.5ms，EDT仅2.75ms，合计平均306ms。10Hz雷达100ms输入周期无法由此串行更新稳定消化；有Unfinished frame和dynamic input stale日志。冻结参考到16.974ROS秒才成功，目标实际16.976秒开始，不能把原定10秒当作实际目标启动时间。输入过期停车是保护，不通过放宽阈值解除。下一步应以动态证据/占据更新为性能优化入口，分别量化扫描体素数、哈希/内存与滑窗开销，再保持语义做优化；不能先缩地图分辨率、缩安全几何或凭观察调MPC。

证据closed_loop_summary.json记录上述统计及有效行数；.5案例CSV结束时有一行dynamic_extract未完整写入，跳过该字段的1个缺值，其余字段按实际完整数统计，原数据保留。未伪造补零。

所有本次所属阶跃/闭环运行已结束。退出仍出现原有SIGINT后RViz/组件上下文清理报错、Gazebo需TERM，未混为运行中崩溃，不在本轮扩大修复范围。实际实车响应未标定。

### Final result

NEEDS_FIX（底盘响应局部改善并有物理实测；RTF=.5/1避障失败、地图吞吐与实车匹配尚未解决）。
