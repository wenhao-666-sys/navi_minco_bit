# 动态障碍提取、跟踪与预测距离场

当前状态：实现与验收进行中，不能当作已验证的比赛避障方案。2026-12-03 已完成冻结版本的三版本各三次横穿：9/9 到达，几何接触次数为零。原算法最小净空 .121～.409m，当前几何版 .731～1.243m，预测版 1.057～1.285m；预测仅 1/3 组首次有效曲线更早，提前 .160s，其余两组未证明预测收益。早期接触/停车失败数据仍保留；完整场景及稳定跟踪尚未验收。报告在 `/home/robomaster/dynamic_obstacle_results/20261203/frozen_comparison.md`，最终状态仍为 NEEDS_FIX。

## 数据与模块

2026-12-03 已完成两轮 ROGMap 耗时优化。第一轮复用候选体素/临时缓存、按物理槽位提交、复用投影列索引，并修正 OpenMP 重复计数，见 [第一轮记录](ai_refactor_records/20261203_rogmap_processing_optimization.md)。第二轮将动态证据放入连续槽位、保留完整键和别名后备，并在概率提交中复用整数索引；同输入两轮串行测量由 127.09 降至 92.21ms，完整仿真均值 128.11ms。见 [第二轮记录](ai_refactor_records/20261203_rogmap_dense_optimization.md)。原启动命令和默认参数不变，并行仍默认关闭；第二轮 2 线程单次总均值较低，但 raycast 更慢，尚不据此改默认。完整仿真仍有接触、超周期和退出异常，动态导航整体仍 NEEDS_FIX。

```text
Gazebo 可扫描、带碰撞几何的移动实体
  → 四路雷达 → 原有 adapter → Point-LIO /cloud_registered_full
  → self_filter /cloud_registered_filtered
  → ROGMap 射线证据、EVER_FREE、历史静态邻域约束
  → /perception/dynamic_points（仅同一真实观测批次）
  → DBSCAN / PCA OBB → 匀速 Kalman + NIS/距离门控 + IoU 关联
  → /perception/dynamic_obstacles
  → ROGMap 当前覆盖 + 有效速度扫掠 → 融合 mask + 原有二维 EDT
  → MapSnapshot → DynamicLayerQueryAdapter → FrameAwareRogQuery
  → MINCO 优化、全段验证、安全检查 → /opt_path → MPC → /cmd_vel_mpc
```

算法按用户直接要求使用四维 CV（px,py,vx,vy）；原 CA/视觉融合默认路径保留。传感器观测、生命周期使用 ROS/仿真时间；耗时用 steady_clock。timer 不算自由观测，不更新 last real observation。短漏检可有限外推；过期停止外推。暂停不因墙钟变老；回退清理状态，ID 不回收复活。

体素使用全局索引，滑窗换槽不继承证据。需要该体素连续 5 次有效自由观测；未扫到该体素的全局帧不增计数也不清零，真实命中或观测到 UNKNOWN 才打断自由计数。未知区域首见仍走普通障碍路径，当前候选不混合整条历史尾迹。短时命中占据过期后是 UNKNOWN（值 255），不伪造 FREE；可通行性遵守原有 `projection.unknown_as_occupied`，默认 true 时阻塞，专用仿真 false 时允许未知空间。真实自由观测、窗口移出或明确重置解除该未知状态；它不续命 tracker、不制造命中、不产生预测长尾。当前/规划场都包含相应未知策略，不等同于完整物理几何真值。

新感知、关联、地图不订阅目标真值。Gazebo 目标真值只供评价。原 adapter 已使用机器人真值做模拟扫描运动补偿，不能宣称整个仿真系统不使用真值。flat_arena 使用已知出生位姿的 map→camera_init，跳过 GICP；它只用于平地算法隔离验收，不能证明 RMUC 实景或定位能力。

## 启动

构建需要用户明确授权；本任务已获授权。接口消息改变后应重建所有依赖者，不要混用旧 DynamicObstacle 二进制。

```bash
cd ~/2027-sentry-navi
source /opt/ros/humble/setup.bash
source install/setup.bash
export ROS_DOMAIN_ID=87
export ROS_LOCALHOST_ONLY=1
export RMW_IMPLEMENTATION=rmw_fastrtps_cpp
export IGN_PARTITION=sentry_dynamic_test
unset FASTRTPS_DEFAULT_PROFILES_FILE FASTDDS_DEFAULT_PROFILES_FILE
export SENTRY_SIMULATION_SHARE="$PWD/src/simulation/sentry_simulation"
export IGN_GAZEBO_RESOURCE_PATH="$SENTRY_SIMULATION_SHARE/resource/models:${IGN_GAZEBO_RESOURCE_PATH:-}"
export PYTHONDONTWRITEBYTECODE=1

ros2 launch sentry_simulation dynamic_obstacles.launch.py \
  environment:=flat_arena scenario:=single variant:=prediction \
  target_speed:=1.2 seed:=0 real_time_factor:=0.25 \
  output_dir:="$HOME/sentry_dynamic_runs/prediction_1"
```

`headless:=true rviz:=false` 可用于无人值守测试。默认普通入口 `./simlation.bash omni rmuc_2025` 不启用新动态模块。专用入口 `environment:=rmuc_2025` 使用原比赛世界和 GICP，须先完成初始定位。flat_arena 自动生成一致的实体世界和 PGM；不是 RMUL/RMUC 的替代验收。

所有后续终端同样 source 并设置 ROS_DOMAIN_ID、ROS_LOCALHOST_ONLY、RMW_IMPLEMENTATION。不要与真实串口域共用测试控制。

```bash
# 终端 B：评价，应在移动目标启动之前运行
ros2 run sentry_simulation sentry_dynamic_evaluation \
  --output "$HOME/sentry_dynamic_runs/prediction_1"

# 终端 C：预热 10 个 ROS 秒，发导航目标，冻结参考轨迹，然后启动目标
ros2 run sentry_simulation sentry_dynamic_test_run \
  --navigate --goal-x 9.8 --goal-y 7.3 \
  --duration 20 --wall-budget 240 \
  --output "$HOME/sentry_dynamic_runs/prediction_1"

# 仅静止机器人测速：去掉 --navigate。
# 2.0m/s 的 2s 暖机 + 至少 2s 有效窗口需长直线：
# flat_arena + single 可设置 target_x:=6 target_y:=2 target_distance:=12
# 手动启动/停放目标
ros2 service call /dynamic_test/set_running std_srvs/srv/SetBool '{data: true}'
ros2 service call /dynamic_test/set_running std_srvs/srv/SetBool '{data: false}'
ros2 service call /dynamic_test/reset std_srvs/srv/Trigger '{}'
```

reset 会停放在地板下；等待 tracker TTL 以及真实自由观测完成地图清理后再启动。它不重置机器人位置。独立重复试验必须 Ctrl+C 退出本次 launch 后重新启动，恢复相同初始状态。场景、速度、tracker、prediction、参数修改均重启生效。

## 三种对照及场景

### 手动选目标与随机障碍物

使用上文相同的ROS环境，单独启动以下场景即可；不运行自动发目标的`sentry_dynamic_test_run`：

```bash
ros2 launch sentry_simulation dynamic_obstacles.launch.py \
  environment:=flat_arena scenario:=random variant:=prediction \
  prediction_soft_only:=true cloud_reliable:=true \
  self_filter_tf_timeout:=1.0 target_speed:=1.2 seed:=7 \
  real_time_factor:=0.25 headless:=true rviz:=true \
  output_dir:="$HOME/sentry_dynamic_runs/manual_random_$(date +%Y%m%d_%H%M%S)"
```

等待Nav2激活后，在RViz工具栏选择`Nav2 Goal`，在地图空闲位置按下鼠标并拖动方向后松开。可以重复点击更换目标；机器人不需要自动测试脚本发目标。平地入口自动使用已知出生位姿，不需要再做GICP初始定位。两个实体障碍物生成后自动随机游走，不跟随机器人；改变seed可换一组路线。

随机目标中心限制在地图x=[2,10]m、y=[3,12]m。每段随机选终点及设定速度，默认0.5～1.2m/s，`target_speed`为上限；小于0.5时使用该固定速度。转角处改变速度方向，保持位置连续；位姿差分速度在转角跨段采样时可能低于设定下限。不具备自主避让机器人或另一障碍物的能力。`target_distance`仅用于旧往返场景，在random中不起作用。随机场景仅支持flat_arena，避免在未做静态碰撞路径检查的比赛网格地图内穿墙。

random场景自动生成简洁manual.rviz，隐藏密集距离场与调试标签；其他场景仍保留原诊断视图。RViz启用`Tracks: DYN red, TRK cyan; arrows = velocity x 1s`，标签`ID … 0.85 m/s DYN/TRK`为雷达跟踪器估计值，箭头为速度向量乘1秒，PRED表示短时外推。它可能受遮挡、确认和关联影响而跳变或暂时消失；仿真真值仍在`/sim/dynamic_truth/target0`与`target1`，不输入跟踪器。想同时看Gazebo实体窗口时把`headless:=true`改为`false`。RTF=.25表示1仿真秒约4墙钟秒，显示速度的单位仍是米/仿真秒。

需要暂停演示时，另开同域同环境终端调用上文`/dynamic_test/set_running`为false，会将障碍物停放在地板下；再次true按seed重启路线。这不是在原地冻结障碍物。机器人导航不受该服务直接控制。

### 底盘响应与演示倍率

平地专用入口可显式加`drive_profile:=responsive`，在输出目录生成robot.sdf，使用X/Y相同P=1000和180N力上限，仍保留质量、摩擦与物理接触；默认baseline仍是原X=100/100N、Y=500/200N，不修改原模型文件。它是改善模拟执行误差的实验配置，尚无实车阶跃标定。suite对应`--drive-profile responsive`，报告按该值隔离。

1m/s三秒阶跃实测：baseline稳态X/Y约.748/.740m/s；responsive约.967/.926m/s，到.9m/s需.25/.37ROS秒。X停车时间.82→.23秒，Y为.13→.16秒，初速不同，不能说所有制动距离都变好。详见`docs/ai_refactor_records/20261203_simulation_drive_response.md`及证据response/step_comparison.json。

real_time_factor=.25会将整个模拟运动按墙钟放慢4倍，单位仍为米/仿真秒。改成1只改变时间推进预算，不会补偿动力学误差。本机RTF=1的实际底盘阶跃可达.998，但完整动态导航地图每轮平均约306ms，其中动态证据提取约132ms，跟不上100ms雷达输入；已出现过期停车、一次迎面试验4次接触且未到达。不要将real_time_factor=1当作已验证演示配置或通过放宽超龄保护规避此问题。responsive在RTF=.25的一次迎面试验零接触到达、净空.694m，只是局部回归，不代表全部随机路线安全。

RTF=.5也补测一次：虽到达却有3次接触，最小净空-.147m，因此当前仍推荐仅用`.25`做观察演示，并显式加`drive_profile:=responsive`改善车体执行响应。更流畅的实时避障仍需先优化动态证据和地图更新吞吐。不要把上述有限验证称为实车一致或全场景安全。

同一启动命令分别设置 `variant:=original`、`variant:=current`、`variant:=prediction`，使用不同 output_dir。original 关闭新提取/覆盖/tracker；current 开启提取/当前覆盖而不扫掠；prediction 开启速度扫掠。`prediction:=false` 可单独关闭扫掠，`tracker:=false` 可检验原始瞬时命中与清理。对照必须冻结相同参数、seed、速度、场景、导航目标、TF 等待预算，并从新世界开始；每种至少三次再统计收益。

| scenario | 可重复实体运动 |
|---|---|
| static | 不创建移动目标，供静态误报/自运动测试 |
| single | x≈6，y=5.3 起向 +Y 往返 |
| crossing | 再增加 x=2、y≈9.3 起向 +X 往返的目标；distance8时与默认目标0交叉 |
| head_on | x=8、y≈7.3 起向 -X 往返 |
| blocked | 同迎面目标，加真实墙体形成 0.9m 内宽通道；需按设计制动距离限定试验时长，运动实体不会主动为静止机器人刹车 |
| stop_go | 每 4s 运动、3s 停止，按仿真时间重复 |
| random | 仅flat_arena，两个目标自动启动、在固定范围内随机分段运动，供RViz手动发目标演示 |

目标盒为 0.6×0.6×0.8m；速度限定 (0,2]m/s；默认单程 4m，target_distance 通常可设 (0,8]m。flat_arena 的 single 测速可延长至 12m，延长路线必须整体位于墙内，供 2.0m/s 留出暖机后的有效窗口；其他场景限制仍为 8m。RMUC 场地中需自行核对移动路线无静态穿墙。

### 自动运行与结果汇总

以下冻结横穿命令与已完成的九次实验一致；输出目录必须不存在，脚本拒绝覆盖已有证据。每次创建隔离 ROS domain/Gazebo partition，记录实际命令，结束时只清理自身进程。

```bash
python3 -m sentry_simulation.dynamic_test_suite \
  --output "$HOME/sentry_dynamic_runs/crossing_comparison" \
  --variants original current prediction --seeds 0 1 2 --domain-base 130 \
  --target-x 7.5 --target-y 4.4 --distance 8 \
  --duration 20 --wall-budget 170 --bag

python3 -m sentry_simulation.dynamic_test_report \
  --roots "$HOME/sentry_dynamic_runs/crossing_comparison" \
  --output "$HOME/sentry_dynamic_runs/crossing_report"

python3 tools/render_dynamic_obstacle_trials.py \
  --runs "$HOME/sentry_dynamic_runs/crossing_comparison/single_current_seed0" \
         "$HOME/sentry_dynamic_runs/crossing_comparison/single_prediction_seed0" \
  --output "$HOME/sentry_dynamic_runs/comparison.mp4" --duration 12 --fps 10
```

2026-12-03 用户另行允许仿真 QoS 对照。专用 launch 的 `cloud_reliable:=true` 或批次工具的 `--cloud-reliable` 同时将过滤器输出发布者和 ROGMap 输入订阅者设为 reliable；默认仍 false。其底层参数为过滤器 `output_reliable=false`、ROGMap `ros_callback.cloud_reliable=false`。两端均保持 volatile，订阅队列仍为 1，过滤器输出队列仍为 5；不改普通导航默认和其他接口的 QoS。此开关仍是实验项，不作为普通导航默认修复。2026-12-03同条件单目标对照：发布456/471帧，地图回调303/468帧；确认延迟 .599/.399秒，输入年龄p95为27.53/28.58ms。可靠传输改善接收完整性，尚不能证明迎面碰撞修复。报告 `/home/robomaster/dynamic_obstacle_results/20261203/qos_comparison.md`。

```bash
# 使用相同参数与代码，分别省略和添加 --cloud-reliable；输出目录分开。
python3 -m sentry_simulation.dynamic_test_suite \
  --output "$HOME/sentry_dynamic_runs/qos_reliable" \
  --variants prediction --seeds 0 --domain-base 138 \
  --target-x 6 --target-y 2 --distance 12 --speed 1.2 \
  --duration 45 --wall-budget 310 --no-navigate --cloud-reliable
```

专用运行写入 filter.csv：received、published、overwritten、expired、invalid 是该过滤器内事件；计算耗时和队列等待为墙钟毫秒，sensor_ros/receipt_ros 为传感器/ROS 时刻。普通参数 performance_csv 为空时不生成该文件。map.csv 附带已有 callback/valid/drop 计数、消息年龄与里程计年龄；map.csv.dynamic.csv 区分云更新和 timer 维护。不同节点和 bag 的 best-effort 计数不能相互替代，也不能据录包接收时间直接断言过滤器收到 TF 的时间。

故障验证只暂停本次 launch 的所属节点，核对 PID 启动标识，结束时恢复；不操作名称相同的其他节点：

```bash
python3 -m sentry_simulation.dynamic_test_suite \
  --output "$HOME/sentry_dynamic_runs/cloud_outage" \
  --variants prediction --seeds 0 --domain-base 128 \
  --target-x 7.5 --target-y 4.4 --distance 8 \
  --duration 20 --wall-budget 170 --fault cloud --fault-after 1.2 --fault-hold 2
# tracker 断流将 --fault cloud 换成 --fault tracker。
```

报告区分首次曲线、实际运动、预测入场与冻结参考冲突时刻；先偏转后入预测的运行不归因于预测。速度窗口采用任务要求 `MAE≤max(.15m/s, 真值速度×20%)`，1.2m/s 对应 .24m/s，窗口不足记 UNMEASURED。离线视频读取 bag 原生规划场，不补造 EDT；它是记录数据重绘，不是 RViz 屏幕录像。

## 参数与安全语义

所有新增参数启动读取、需要重启。ROG 路径为 `planner_server.ros__parameters.MincoPlanner.rog_map`，以下省略该前缀；基准默认来自 config.hpp / dynamic_overlay.hpp，专用值来自 config/dynamic_obstacles.yaml。

| 参数 | 基准默认 / 专用值 | 单位、含义 |
|---|---|---|
| dynamic.enable | false / true | 新证据与覆盖开关 |
| dynamic.ever_free_frames | 5 | 该体素连续有效自由观测；未观测帧不计数、不重置 |
| dynamic.transient_ttl_sec | .25 | s；原始瞬时占据期限，过期为未知风险 |
| dynamic.static_promote_sec | 2.5 | s；同体素连续命中晋升 |
| dynamic.max_hit_gap_sec | .2 | s；晋升连续性的最大间断 |
| dynamic.flat_ground_z | -.3 | m；平地在 camera_init 的高度 |
| dynamic.ground_margin / max_height | .15 / 2.0 | m；相对平地高度带 |
| dynamic.max_detection_range | 10 | m；围绕该帧雷达位置 |
| dynamic.input_max_age_sec | .4 | s；点云断流保护期限，独立于 track 保留 |
| dynamic.points_topic / obstacles_topic | /perception/dynamic_points / /perception/dynamic_obstacles | PointCloud2 / DynamicObstacleArray |
| dynamic.prediction.enable | true；总开关默认 false | 扫掠开关 |
| dynamic.prediction.horizon_sec | .5 | s；规划预测时域，非箭头 1s 显示尺度 |
| dynamic.prediction.min_speed / max_speed | .25 / 4 | m/s；低速不扫掠，异常高速不外推 |
| dynamic.prediction.max_state_age_sec | .4 / .8 | s；距最后真实观测的上限 |
| dynamic.prediction.geometry_margin | 0 / .4 | m；测试模型与实车导航参考点偏移补偿，见下文 |
| dynamic.prediction.uncertainty_margin | .05 | m；仅预测的不确定余量 |

扫掠方向取速度向量，不取 OBB 长轴。采样位移不超过半个网格，附带半步覆盖余量消除空洞。当前状态 header.stamp 与 observation_stamp 分开，避免重复计算 age。当前 geometry、prediction、最终规划场分别可观察。旧预测贡献重建后删除，静态/先验/另一目标不被清空。扫掠是保守空间包络，不是完整时空避障，可能导致多余等待。

专用仿真原 SDF 虚拟融合原点为 (0,-.2,.3)，而当前实车 base_link 标定仍为 (.06994,-.23215,0)。车体中心到导航参考点约 .438m，转动时也会改变偏移方向；不能当作重合。原软 safe_dist=.45m、实际硬 collision_dist=.20m。专用硬检查已统一为 .45m；它仍不能同时覆盖 .387m 的整车包络半径和此偏移，故专用 .40m 几何余量用于补这个差额：.40+.45≥.438+.387。专用 MPC 的 omega_min=omega_max=0，用于隔离平移对照；不代表原航向控制已修复。该余量用于原始命中、未知风险和 tracker 覆盖；额外 .05m 仅用于预测。不改实车标定，也不改普通入口参数。仍须用真实几何净空评价，不能凭这条预算宣布无碰撞。

tracker 参数读取 cv_ros_interface.cpp 与 ros_interface.cpp；专用来源 dbscan_cluster/config/dynamic_sim.params.yaml：

| 参数 | 专用值 | 含义 |
|---|---|---|
| tracking.model / frame / robot_frame | constant_velocity / camera_init / body | 原默认模型仍为 legacy_ca |
| tracking.input_max_age_sec | .4s | 精确传感器时间 TF 重试，三帧有界队列，不用最新 TF 替代 |
| cluster.z_min / z_max / max_detection_range | -10 / 10 / 10m | 高度已由 ROG 门控；范围围绕真实机器人 |
| cluster.leaf_size / cluster_tolerance | .05 / .25m | 降采样与 XY DBSCAN 半径 |
| cluster.dbscan_min_points | 4 | 邻域包含查询点自身 |
| cluster.min_cluster_size / max_cluster_size | 8 / 1000 | 点数 |
| cluster.min_valid_size / max_valid_size | .01 / 3m | 各 OBB 边；单面回波不能被 8cm 厚度门槛误删 |
| tracker.cv.acceleration_spectral_density | 1 m²/s³ | 连续白加速度 Q，使用实际 dt |
| tracker.cv.position_variance | .01m² | 每轴位置观测噪声 |
| tracker.cv.chi_square_gate | 9.21034 | 二自由度 99% NIS 门控 |
| tracker.cv.distance_gate | .75m | 关联空间上限；代价 .7距离+.3 enclosing-AABB IoU |
| tracker.cv.max_age_sec / reset_gap_sec | .8 / 1.5s | 遮挡保留、长间断重置；真实年龄，不续命 |
| tracker.cv.max_missed_frames | 3 | 超过则删除；timer 不累计漏检帧 |
| tracker.cv.dynamic_speed / dynamic_displacement | .25m/s / .20m | 速度与净位移均满足 |
| tracker.cv.motion_window_sec / confirmation_frames / stop_frames | .8s / 3 / 3 | 连续确认与退出迟滞 |
| tracker.cv.size_alpha / orientation_alpha | .2 / .2 | 框平滑，朝向处理 pi 等价 |
| tracker.cv.performance_csv | 默认空，launch 指向 output_dir/tracker.csv | 可选 CSV |
| topics.input / output / markers | /perception/dynamic_points / dynamic_obstacles / dynamic_obstacles_vis | 后两个同样位于 /perception/ |

专用 launch 额外参数：environment=rmuc_2025、scenario=single、variant=prediction、target_speed=1.2、target_distance=4、seed=0、real_time_factor=.25、tracker=true、prediction=true、headless=false、rviz=true、self_filter_tf_timeout=.2（墙钟秒）、output_dir=/tmp/sentry_dynamic_test。长期证据应显式放在 HOME。普通 simulation.launch.py 的 TF 等待默认仍 .05s；单纯加长等待并不能解决 DDS/调度间断。

## 可视化与评价

专用 RViz 配置包含机器人模型、TF、原始/过滤/动态点、OBB 12 边、半透明框、ID/速度文字、1s 速度箭头、实际入图预测覆盖、当前/规划距离场和轨迹。DYN 红色，TRK 青色，预测覆盖洋红色。Marker 有清除与 lifetime；没有 RViz 订阅也照常跟踪和入图。

DynamicObstacle 新增 observation_stamp、dynamic_confirmed、predicted。新消息 header 是状态时刻，observation_stamp 是真实观测时刻。消息的序列化接口已变化；所有相关消费者必须重新构建。旧 CA 源码可保留默认字段，但新覆盖不接受无有效来源时间的状态。

评价真值只在 dynamic_evaluation 使用：轨迹冻结后才启动目标，偏转阈值 .20m，控制器预测路径比较范围为距机器人 2m。导航点和物理中心存在偏移，因此冻结一次评价平移，同时用于两条比较路线；它不输入规划。t_motion 是实际 chassis 真值偏离冻结路线的时刻；t_curve 是控制器已接受路径的偏转，二者分开。参考冲突按冻结的 50ms MINCO 样本和目标真值进行离线计算，缺失为 null。不能把普通转弯或取消目标当作提前避让收益。

evaluation.json 中整体速度 MAE 可能包含掉头/加减速；constant_speed_* 仅取真值速度连续稳定至少 2s 后的样本，constant_speed_windows 进一步按 0.3s 以上观测间断拆段，仅持续至少 2s 的窗口进入 qualified_constant_speed_mae；仍要核查遮挡及帧数。geometric_contact_episodes 使用实际 SDF 底盘矩形和四轮投影的有符号 XY 净空；平地高度相交时负值判几何重叠。它不是 Gazebo 接触传感器计数。包络圆净空另报下界，不能把负圆下界单独当碰撞。

安全检查检测到动态场上旧轨迹不安全、或输入超龄，会通过空 /opt_path 使 MPC 引用失效并输出零速；不启用 backup trajectory。该逻辑仍需用断流与不可绕行实测制动距离验收，零命令不能直接代表已停止。

## 录包与排错

```bash
ros2 bag record -o "$HOME/sentry_dynamic_runs/prediction_1/bag" \
  /clock /tf /tf_static /cloud_registered_full /cloud_registered_filtered \
  /perception/dynamic_points /perception/dynamic_obstacles /perception/dynamic_obstacles_vis \
  /perception/dynamic_current_mask /perception/dynamic_prediction_mask \
  /perception/current_field /rog_map/field /rog_map/map_bound \
  /opt_path /mpc_predict_path /cmd_vel_mpc /sim/cmd_vel \
  /sim/ground_truth/odom /sim/dynamic_truth/target0 /sim/dynamic_truth/target1
```

map.csv/tracker.csv/planner.csv 为真实函数耗时，不能拿 ROS 时间差冒充 CPU 时间。先检查 /cloud_registered_full→filtered→dynamic_points 的频率、TF 精确时间、候选点数、tracker 确认、当前/预测 mask；有速度箭头不代表场进入 planner，有到达不代表无碰撞。

测试命令（先授权构建，当前任务已授权）：

```bash
build/dbscan_cluster/test_dynamic_obstacle_core
ROS_DOMAIN_ID=89 python3 src/perception/dbscan_cluster/test/test_cv_ros_integration.py
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python3 -m pytest -q -p no:cacheprovider src/simulation/sentry_simulation/test
```

核心测试、ROS 合成消息测试与真实扫描 Gazebo 实验分别报告。S10 坡道没有局部地面高度估计，不支持验收。性能不足、ID 切换、碰撞或未完成三次对照，均必须保留 FAIL/未完成状态。


2026-12-03 迎面补测：reliable 下 current 一次零接触、净空 .120m；prediction 仍两次接触、净空 -.340m。专用 `prediction_horizon:=1.0`（批次 `--prediction-horizon 1.0`）补测一次仍接触，净空 -.476m，默认仍0.5秒。显式时域范围[0,1]秒，重启生效、记录run.yaml，报告不跨时域配对。它是预算对照接口，不是已经有效的调参修复。

S04 `scenario:=crossing target_distance:=8` 的目标1由(2,9.3)沿+X运动，与默认目标0在(6,9.3)交叉。修复了旧起点(4,7.3)与静止机器人重叠的问题；旧试验保留并标记无效场景，不纳入有效验收。


预测软代价分离对照（默认关闭）：专用launch可设置 `prediction_soft_only:=true`，批次工具使用 `--prediction-soft-only`，对应planner参数 `MincoPlanner.dynamic_prediction_soft_only=false`。只在显式启用时，搜索/走廊/轨迹安全检查读当前几何距离场，优化器仍读包含速度扫掠的规划场。两个快照共用完成时刻与序号，当前障碍/先验/UNKNOWN策略保留。改变该开关需重启，run.yaml保存实际值，离线报告禁止跨该配置配对。

2026-12-03同代码三组迎面配对：硬预测接触0/2/2次、最小几何净空.134/-.225/-.259m；软预测三组零接触到达、净空.316/.360/.483m，路径增长.54/.83/.74m。首次曲线均早于预测场，不能宣称稳定提前避让收益。软预测另完成横穿一次和点云断流一次零接触到达；断流初速.934m/s，.299秒零命令、1.121秒实际稳定停车、最大位移.515m。证据`/home/robomaster/dynamic_obstacle_results/20261203/soft_prediction/comparison.json`；改造记录`docs/ai_refactor_records/20261203_prediction_hard_soft_separation.md`。这是有限仿真改善，默认保持关闭，S08制动与交叉遮挡ID等完整验收仍未通过，不作实车配置。
