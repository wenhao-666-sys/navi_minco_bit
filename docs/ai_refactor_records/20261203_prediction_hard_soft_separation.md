# 预测软代价与当前几何硬检查分离 改造记录

## User Intent

用户要求继续仅在仿真中完善动态障碍链路。构建、测试、仿真及仅仿真reliable对照均已有明确授权，不访问实车，不执行Git写操作、不使用多Agent。

## Scope

ROGMap配对查询快照、MINCO搜索/走廊/硬安全查询接线、专用仿真显式对照开关及回归测试。本次修改涉及比赛验证逻辑，采用最小改动策略；默认开关false，不改变实车默认行为。

## Out of Scope

不修改实车标定、控制频率、QoS默认值、安全距离、场地出生位姿和旧定位修复。不启用backup trajectory。不以忽略真实碰撞修饰结果。

## Explorer Findings

### Files inspected

rog_map.h/.cpp、dynamic_overlay.hpp、query_adapter.hpp/.cpp、planner_mode_context.hpp/.cpp、minco_planner.cpp、核心测试、专用launch/suite/report，以及head_on_reliable与head_on_horizon1证据。

### Active logic path

原预测场通过dynamicQuery同时进入SMAC/Astar距离硬拒绝、走廊、优化器和TrajectorySafetyChecker。reliable预测版停车后仍被来车接触；时域从.5延长1.0未改善。并非据此证明唯一根因，但显示不能单纯扩大硬包络作为修复。

### Data flow

实际扫描→动态证据/目标框→当前几何和速度扫掠→同完成时刻两个快照。开关true时搜索/走廊/轨迹硬检查使用当前几何；优化器仍查询包含预测的距离和梯度。空参考/输入超龄失效处理保持。

### Risk notes

空间扫掠不等于同时存在的真实几何。分离可能降低对未来来车的硬保守性，必须以实际接触/净空验证，不能据单元测试宣布安全。预测与UNKNOWN重叠不能误造FREE；缺失/过期几何快照必须拒绝查询。

### Recommended modification boundary

仅增加默认false对照开关；保留碰撞阈值.45、优化safe_dist=.65、几何余量.4和默认时域.5，不改真实安全几何及未知区策略。

## Modifier Changes

### Files changed

- src/perception/rog_map/include/rog_map/rog_map.h
- src/perception/rog_map/src/rog_map/rog_map.cpp
- src/perception/rog_map/include/rog_map/dynamic_overlay.hpp
- src/perception/rog_map/include/rog_map/query_adapter.hpp
- src/perception/rog_map/src/rog_map/query_adapter.cpp
- src/navigation/minco_planner/include/minco_core/components/planner_mode_context.hpp
- src/navigation/minco_planner/src/minco_core/components/planner_mode_context.cpp
- src/navigation/minco_planner/src/minco_core/minco_planner.cpp
- src/perception/dbscan_cluster/test/test_dynamic_obstacle_core.cpp
- src/simulation/sentry_simulation/launch/dynamic_obstacles.launch.py
- src/simulation/sentry_simulation/sentry_simulation/dynamic_test_suite.py
- src/simulation/sentry_simulation/sentry_simulation/dynamic_test_report.py

### Key changes

ROGMap动态启用时提供geometry_query；mergeDynamicMasks可输出未叠加预测的实际值，准确保存UNKNOWN；updateGeometry复用配对时间/序号及场几何，缺失/过期拒绝。MINCO增加dynamic_prediction_soft_only，默认false。专用launch prediction_soft_only默认false，suite --prediction-soft-only；run.yaml保存，报告禁止跨配置配对。

### Behavior preserved

默认false时collisionQuery与既有dynamicQuery相同对象；实车默认不启用动态层。优化器一直读取预测场；当前障碍、先验墙、unknown_as_occupied策略及原安全阈值保持。默认不改QoS/频率/线程/控制协议。

### Behavior intentionally adjusted

只有显式仿真开关true，预测扫掠从硬拒绝改为优化软代价；当前几何仍作硬检查。此变化必须以实扫闭环验证，未验证前不得作为默认修复。

### Notes

18组核心测试（原17组，加本轮新增一组）与72项Python已通过。新增核心组验证真实QueryAdapter中软预测存在、硬几何分离、墙/UNKNOWN保留、源快照不可变、时间序号一致及缺失/过期失败关闭。

构建命令：CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build --packages-select rog_map dbscan_cluster minco_planner sentry_simulation --symlink-install --executor sequential --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release。日志 /home/robomaster/dynamic_obstacle_results/20261203/soft_prediction/build.log。四包构建通过1分42秒；现有fmt/PCL/pytest发现等警告保留，显式Python测试72项通过7.50秒；核心ctest通过。源码SHA256/基线commit与局部diff在soft_prediction/source_snapshot。

## Auditor Review

### Checks performed

- [x] 关键路径检查
- [x] diff检查及关键调用grep
- [x] Python AST检查
- [x] 用户授权范围内核心ctest与72项Python测试
- [x] 构建已有用户明确许可
- [x] 完整构建结束
- [x] 新开关真实扫描闭环：3组迎面配对、横穿与点云断流回归
- [x] 仿真结束后14份冻结文件SHA256一致、Python AST与git diff --check通过

### Issues found

同源码三组迎面对照中，旧硬预测两组接触；新软预测三组均零接触到达，但路径更长。这支持该局部接线继续作为仿真实验，不能外推为全部场景已安全。

首次控制曲线偏转在三组中均早于预测距离场生效，不能据此宣称预测带来首次提前转弯。全段ID仍可能切换，速度统计未取得合格连续窗口；狭窄通道、遮挡、自运动和时间场景仍未完成。

### Final result

NEEDS_FIX（本轮实现和有限闭环回归通过，完整动态障碍复现尚未验收）。


## 实际闭环结果

全部证据根目录：`/home/robomaster/dynamic_obstacle_results/20261203/soft_prediction`。`comparison.json/.md`保存三组逐项配对、命令、到达、实际几何净空和时序；`comparison.png`及`render_comparison.py`提供从events.jsonl重绘的模型原点路径和真实SDF平面净空，并非伪造ESDF或Gazebo接触传感器读数。

### 迎面三组配对

| seed | 硬预测接触/最小净空 | 软预测接触/最小净空 | 硬/软路径长度 |
|---|---|---|---|
| 0 | 0 / .13397m | 0 / .31635m | 6.5745 / 7.1110m |
| 1 | 2 / -.22503m | 0 / .35951m | 6.3381 / 7.1635m |
| 2 | 2 / -.25896m | 0 / .48344m | 6.3369 / 7.0766m |

六次均到达status4；接触按实际SDF底盘及四轮XY投影计算的重叠事件。硬组domain160/162/164、软组161/163/165，各自新世界、顺序执行。条件一致：flat_arena、目标迎面1.2m/s往返距离4m、reliable、.5秒时域、.4m几何余量、.45m硬阈值、.65m软安全距离、RTF=.25、TF等待1墙钟秒。唯一处理差异为prediction_soft_only。

14个源码/配置/AGENTS文件在`source_snapshot/sha256.json`冻结，包含基线commit和局部diff；六次期间没有修改在线源码。soft组实际参数服务读取true，保存`soft/head_on_prediction_seed0/live_parameters.json`；hard实时读取false。ros2 CLI一次未发现节点，改用独立rclpy参数服务确认，不能将CLI发现失败误判成planner崩溃。

目标启动后1～5秒的采样停车时长：硬组.76/2.99/2.96秒，软组1.64/1.06/1.00秒。软组并非每次停车更少，也没有证明首次提前转弯；本轮实际支持的结论是此场景三次零接触且净空增加，代价是路径增长约.54/.83/.74米。三组不是覆盖全部时序扰动的统计保证。

### 横穿与点云断流回归

- `transverse/single_prediction_seed0` domain166：软预测、目标(7.5,4.4)向+Y、距离8m、速度1.2m/s，status4、接触0、净空.87963m。
- `fault_cloud/single_prediction_seed0` domain167：相同横穿场景，仅暂停所属pointcloud_self_filter进程，11.209～13.209 ROS秒；初速.93397m/s，首条零指令延迟.299秒，实际稳定停车1.121秒，暂停期间最大位移.51549m，.6秒后非零命令0。恢复后status4、接触0、净空1.67790m。详细数据`fault_evaluation.json`。
- 上述是一次给定初速下的断流回归，停车延迟和位移必须纳入后续S08制动预算；不能把“已发零速”当作车已停止，也不能称所有初速下已有安全保证。
- 两次回归结束，suite及本次所属仿真已退出；未访问真实串口、未改默认开关、未执行Git写操作。
- 两次回归及源码一致性汇总为`regression_summary.json`。图表生成器首次遇到无sensor_time的事件后报错，已跳过该类非传感器事件并成功重绘、人工查看；这不涉及在线算法、评价阈值或仿真数据修改。

## 后续未解决边界

S07有限重复已有改善，但全任务仍需S08不可绕行制动、S04/S05交叉遮挡ID连续性、S02自运动误识别、S12时间/滑窗、S13方向性风险逐段验收。旧S08存在来车往返进入停车机器人位置、通道与保守包络可能不兼容的问题，必须单独审计场景有效性和制动时间窗；保留旧失败数据，不能通过静默缩小碰撞几何或放宽指标替代修复。
