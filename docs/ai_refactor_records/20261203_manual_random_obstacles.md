# 手动导航与随机移动障碍演示 改造记录

## User Intent

用户希望在仿真中自己选择并发送目标点，移动障碍物随机通行，并能看到障碍物速度。沿用本任务已有构建、测试和仿真授权，仅仿真；不访问真实串口，不执行Git写操作，不使用多Agent。

## Scope

专用动态仿真launch、已有Gazebo目标运动插件、测试控制节点、专用RViz配置、必要测试及文档。允许改变新random场景行为，不改planner/controller/跟踪算法和实车启动。

## Out of Scope

不将随机演示作为完整避障或测速验收；不解决交叉ID切换、狭窄通道制动、真实比赛地图随机路径碰撞检查，不让仿真真值进入感知算法。

## Explorer Findings

### Files inspected

dynamic_obstacles.launch.py、DynamicObstacleMotion.cc、dynamic_test_control.py、dynamic_obstacles.rviz、cv_ros_interface.cpp的Marker发布、已有测试和sentry_simulation的CMake/package.xml。

### Active logic path

已有RViz Nav2 Goal可向NavigateToPose发目标，不需要新增发目标节点。已有跟踪器发布ID、m/s文字和速度箭头。原障碍插件仅往返/走停，控制节点默认停放。发现RViz MarkerArray配置误用Marker Topic字段；本机Humble RosTopicDisplay属性为Topic。

### Data flow

用户RViz目标→现有Nav2导航；随机插件实体→真实模拟雷达→原有Point-LIO/过滤→ROGMap→CV跟踪→估计速度Marker。目标实际位姿差分真值独立发布，只用于观察/评价，不进入候选提取和关联。

### Risk notes

随机目标不是自主避障机器人，可能进入机器人运动路线，两个目标也可能相互穿越。这里只保证运动指令在平地墙内范围与位置连续，不保证随机导航无碰撞。速度标签为估计值，不能当作真值或全任务验收。只开放flat_arena，避免未知静态结构中穿墙。

### Recommended modification boundary

利用现有插件添加显式random_walk/seed分支；原场景默认关闭，原控制默认停放。修正专用显示字段和初始视角，不改变算法默认参数、QoS、线程或频率。

## Modifier Changes

### Files changed

- src/simulation/sentry_simulation/plugins/dynamic_obstacle/DynamicObstacleMotion.cc
- src/simulation/sentry_simulation/launch/dynamic_obstacles.launch.py
- src/simulation/sentry_simulation/sentry_simulation/dynamic_test_control.py
- src/simulation/sentry_simulation/config/dynamic_obstacles.rviz
- src/simulation/sentry_simulation/test/test_simulation_contract.py
- docs/dynamic_obstacle_simulation.md
- 本记录及已有进度记录

### Key changes

增加scenario=random，创建两个不同seed的实体目标，自动启用已有run控制。每段随机选终点与设定速度，中心范围x=[2,10]、y=[3,12]m，速度[min(.5,target_speed),target_speed]，仿真时间推进且不在转角传送。停放再启动按seed重置；时间回退重置运动，暂停不推进。日志run.yaml记录范围、速度和自动启动状态。非法场地、起点与random种子在启动前拒绝。随机场景在output_dir生成manual.rviz，隐藏会遮挡速度文字的密集场、调试球及标签，保留地图、机器人、路径、过滤点和跟踪Marker；其他场景保持诊断显示。

### Behavior preserved

旧场景、默认launch、实车入口不启用随机运动；原往返/走停和run/reset含义保持。跟踪器速度计算和Marker文本不改。默认prediction_soft_only仍false，仅演示命令显式启用。无新增topic、定时器或QoS变更。

### Behavior intentionally adjusted

random场景两个障碍自动运行，无需测试driver；专用MarkerArray正确订阅Topic，视角移至平地中心，便于用户观察速度。RViz继续使用原生Nav2 Goal。

### Notes

构建授权来自此前本任务用户明确回复“允许构建、测试和仿真验证”。命令：`CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build --packages-select sentry_simulation --symlink-install --executor sequential --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release`。单包通过6.41秒，无失败；证据`/home/robomaster/dynamic_obstacle_results/20261203/manual_random/build.log`。

仿真Python整套66项通过5.14秒（原64项加2项，包含随机场景边界拒绝及实际SDF物理几何/种子）；简洁视图接线后重跑66项通过7.11秒，日志同目录python_tests_final.log。未重建无关planner/controller包。隔离域172、173，localhost、独立IGN partition进行真实扫描与可见RViz验证，命令/参数和结果保留同目录。

## Auditor Review

### Checks performed

- [x] 关键路径检查
- [x] diff检查
- [x] 参数、Marker发布者/显示订阅字段检查
- [x] Python/YAML/XML静态检查与66项测试
- [x] 构建已获本任务明确许可且通过
- [x] 实际随机轨迹、RViz Marker订阅与目标响应结果核对
- [x] 五个在线源文件冻结SHA256与结束时一致；仅清理本次所属进程

### Issues found

首轮完成35ROS秒并保存真值，评价脚本将ROS goal UUID的uint8直接写JSON失败，导致脚本未执行尾部清理；已按本次唯一output_dir与原进程start tick识别并清理所属launch，保留cleanup.json和原失败日志。脚本改为显式int，并用finally保证清理，再独立重跑简洁视图。该问题在仓库外验证脚本，不修改在线感知数据。

第二轮24ROS秒结束：每目标448条实际真值，均在限定范围内；两个目标实际速度上限1.185/.928m/s。转角处真值由相邻实际位姿差分，平均向量模长可低于分段设定速度下限，不能称每条真值均>=.5m/s。首轮每目标667条，分别覆盖11/9个0.1rad方向分箱。相同seed按运行起点对齐两次真值，每目标447个配对插值样本，最大位置差约8.1e-6/6.6e-7m，seed_replay_check.json；仅此版本/环境下可重复。

实际DDS端点确认RViz订阅/perception/dynamic_obstacles_vis。截图clean_view/rviz.png可见两个红框、箭头和约0.89/1.15m/s文字，Navigation active、Global Status OK。日志确认RViz多个用户目标和验证脚本/goal_pose的(9,8)、(3,11)均进入Begin navigating，未启动自动driver。连续换目标期间也记录到ABORTED(6)，本轮只验证接收/开始导航与速度显示，不宣称随机目标全部到达或无碰撞。

退出时SIGINT之后仍有RViz RCLError、cmd adapter退出异常、component container -11以及Gazebo需TERM的日志；未发现这些进程在本轮主动清理之前死亡。退出清理异常尚未归因，不扩大本轮改动修复共享节点。两个验证运行已结束，本次所属仿真已清理，不留后台演示。

### Final result

NEEDS_FIX（随机运动、手动目标输入与速度显示已验证；随机导航全程到达/无碰撞及共享退出清理仍未通过）。
