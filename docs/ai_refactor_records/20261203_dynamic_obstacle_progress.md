# 动态障碍复现续作进度

更新时间：2026-12-03。本文件保存已经检查的事实和中断位置；完整实现记录见 `20261202_dynamic_obstacle_reproduction.md`。

本日新增续作：用户已授权按缓存/重排/OpenMP 实现处理耗时优化。该限定任务已完成构建与验证，见 [耗时优化交付记录](20261203_rogmap_processing_optimization.md)。同输入离线 190.86→125.20 ms；一次完整仿真均值 146.50 ms，动态导航仍有接触且未到达，不能据性能完成标记整体 PASS。并行计数已修正，2/4 线程状态与串行一致，但均值未占优，默认关闭。证据在 `/home/robomaster/dynamic_obstacle_results/20261203/rogmap_optimization`，本次仿真进程已清理。

## User Intent

继续复现动态候选提取、DBSCAN/OBB、匀速 Kalman + 卡方关联，以及实际 ROGMap/MINCO/MPC 的预测避障闭环。构建、测试和仿真已有用户明确授权。仅使用隔离仿真，不访问实车串口，不执行任何 Git 写操作，不使用多 Agent。

## Scope

沿用当前实现，补全同一版本、同一参数的三版本各三次横穿对照，核实评价和保存进度，继续单目标与断流试验。本次修改涉及比赛验证逻辑，采用最小改动策略；普通配置的动态功能默认关闭。

## Out of Scope

不改实车标定、既有定位修复、比赛默认策略；不把平地结果当作坡道或实车验收；不提交或推送。

## Explorer Findings

### Files inspected

`AGENTS.md`、增量 C++ 技能、动态障碍任务附件、`dynamic_test_suite.py`、既有改造记录及 `frozen_comparison` / `frozen_remaining` 的 driver、evaluation、bag 元数据。

### Active logic path

Gazebo 实体扫描 → Point-LIO 完整点云 → 自体过滤 → ROGMap 历史自由证据/瞬时命中 → 聚类和 CV 跟踪 → 当前/速度扫掠覆盖 → 实际规划距离场 → MINCO → MPC → 仿真底盘。

### Data flow

新感知、地图和控制不读取目标真值；真值只用于离线评价。观测年龄用 ROS 时间，函数耗时用 steady clock。当前几何场与规划场按同一地图更新时刻配对发布。

### Risk notes

- 已有 7 个定位相关文件的用户修改必须保留，不能将整个工作区差异归为本任务。
- 预热结束后才启动目标；导航基准曲线在启动目标前冻结。
- 专用对照锁定角速度为零，隔离既有 base_link 航向与物理底盘旋转差异，不代表旋转导航通过。
- 过期位置保持 UNKNOWN，是否阻塞遵守既有 unknown_as_occupied 配置，不伪造 FREE。
- 目前存在确认延迟、ID 切换、观测间断；部分速度窗口不够长或误差超过目标，不能宣称 A/B/C 全验收通过。

### Recommended modification boundary

横穿批次完成前冻结算法与参数。只补评价、复现实验和记录；失败结果保留。

## Modifier Changes

### Files changed

本进度记录、完整说明书和前日改造记录；新增 dynamic_test_report.py、dynamic_test_fault.py 及对应测试；dynamic_test_suite.py 增加仅所属进程故障注入；ROGMap performance_monitor.hpp/.cpp、rog_map.cpp 补融合和时钟维护计时；自体过滤器加默认关闭的 performance_csv，两个 launch 传入专用诊断路径；渲染脚本修正坐标标签边距。

### Key changes

恢复并核对持久证据目录：

- `/home/robomaster/dynamic_obstacle_results/20261202/frozen_comparison`：original/current/prediction seed 0，original/current seed 1。
- `/home/robomaster/dynamic_obstacle_results/20261203/frozen_remaining`：prediction seed 1，已完成。
- `/home/robomaster/dynamic_obstacle_results/20261203/frozen_seed2`：original/current/prediction seed 2 均完成。

9 次均有 driver/evaluation JSON 和已关闭的 bag 元数据。current seed 1 的录包持续到目标停止以后，因此不能用整包时长当作导航耗时。完整汇总为 `/home/robomaster/dynamic_obstacle_results/20261203/frozen_comparison.md` 和同名 JSON。

其他新证据：

- `20261203/speed_12/single_prediction_seed0`：40ROS秒长时实扫、1.2m/s、静止机器人。整体匹配速度 MAE=.10154m/s，3次ID切换、确认.999s；无连续至少2s的合格窗口，不能以整体均值代替验收。bag 约4.3GB。
- `20261203/fault_cloud/single_prediction_seed0`：仅暂停本次 launch 的 self_filter，11.283～13.283ROS秒，初速1.015m/s；首次零指令 .120s，稳定停车 .997s，最大位移 .409m；.6s 后至恢复无非零指令，恢复后到达，无几何接触，净空1.418m。见 fault_evaluation.json。
- `20261203/fault_tracker/single_prediction_seed0`：tracker暂停2ROS秒。后半段预测格数归零，原始当前障碍覆盖仍有724格；继续绕行到达，几何接触0、净空.481m。不能把本实验要求误写成所有 tracker 断流都必须停车。
- `20261203/comparison_seed1.mp4/.png`：从 bag 原生 field 重绘的 current/prediction 并列证据，非 RViz 屏幕录像。
- `20261203/speed_05` / `speed_20`：0.5/2.0m/s 补充测试已顺序启动，ROS domain131/132；无大点云录包，以自体过滤 CSV 直接记录队列/超时/实际发布。运行结果待回填。
- 上述两次已完成：.5m/s 的2.40s合格窗口 MAE=.04956m/s，2.0m/s 的2.70s/2.40s窗口 MAE=.12569/.09790m/s；窗口内部各自 ID 连续无切换。长时往返整体各8次 ID 重建，包含窗口外/回程，仍不等于无遮挡全段稳定 ID。整体确认延迟 .5m/s为1.098s（高于候选门槛.8s），2.0m/s为.599s。
- .5m/s 过滤器实际收到484、发布471、TF超时13，过滤计算中位2.77ms/p99=4.82ms；评价端过滤话题302帧，地图回调/有效率约5.19/5.10ROS Hz。不能将所有下游数量缺口归因于过滤器超时。
- `20261203/head_on`：current/prediction 各一次均到达，但分别1/2次几何接触、最小净空-.04786/-.22816m，两次都 FAIL；不以更早曲线掩盖碰撞。数据与大点云 bag 均保留。

### Behavior preserved

冻结批次沿用 soft safe_dist=.65m、hard collision_dist=.45m、几何余量 .40m、预测时域 .5s、4 个 container executor 线程、专用 BT 服务超时 500ms、自体过滤等待显式 1s。普通配置不变。

### Behavior intentionally adjusted

三版本分别为不启用新动态层、当前几何层、当前几何加速度扫掠；三者使用相同实验校准参数，original 不等于原仓库所有默认参数原封不动。本次未修改核心识别/跟踪/规划算法；增加可选诊断和测试工具。flat_arena/single 的目标往返单程上限可达12m且校验墙内边界，供高速测速留足暖机后窗口，普通及其他场景仍8m。

### Notes

剩余批次实际启动命令：

```bash
source /home/robomaster/dynamic_obstacle_results/20261202/env.bash
python3 -m sentry_simulation.dynamic_test_suite \
  --output /home/robomaster/dynamic_obstacle_results/20261203/frozen_seed2 \
  --variants original current prediction --seeds 2 --domain-base 123 \
  --target-x 7.5 --target-y 4.4 --distance 8 \
  --duration 20 --wall-budget 170 --bag
```

已有源码快照及 SHA256 在 `frozen_comparison/source_snapshot`；恢复时与快照仅离线视频渲染脚本有差异，核心算法未变。

本次授权构建：

```bash
CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build \
  --packages-select rog_map minco_planner sentry_simulation \
  --symlink-install --executor sequential \
  --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release
colcon build --packages-select navi2 sentry_simulation --symlink-install --executor sequential
```

分别通过，48.1s / .99s；日志 build_stage_timing.log / build_filter_diagnostics.log。另一次 sentry_simulation 工具安装见 build_fault_tools.log。首次离线报告运行发现新 Python 模块尚未安装及真实字段名 speed/stamp_ros 与假设不符，已修正并用实际六次/九次数据运行通过；未改动实验数据来适配脚本。

注意：tf_delivery_analysis.json 仅为 recorder 视角，best-effort 丢包与回调接收顺序可能不同，不能据其时间差断言过滤器收到 TF 的时刻。新增过滤器 CSV 才记录该节点的实际接收、超时、覆盖与发布；不增加高频控制台日志、不改 QoS/队列/等待默认值。

### 追加授权与 QoS 对照

用户已明确回复：“允许仅仿真对照，比较丢帧和延迟”。据此增加 `cloud_reliable` 显式实验开关，默认 false；过滤器 output_reliable 与 ROGMap ros_callback.cloud_reliable 两端配套。普通/实车默认不变，队列、durability、频率和 callback group 不改。map.csv 只导出已有接收/有效/丢弃计数与年龄，无新增高频日志。

相关 rog_map、minco_planner、navi2、sentry_simulation 构建通过，76s，见 `20261203/build_qos_comparison.log`。源码与 SHA256 快照在 `20261203/qos_source_snapshot`。同一代码按序运行：

- `20261203/qos_best_effort/single_prediction_seed0`，domain137。
- `20261203/qos_reliable/single_prediction_seed0`，domain138。

两次均 single、1.2m/s、target=(6,2)、distance12、seed0、40余ROS秒测量、不导航、不录大点云。实际命令在各 commands.json，qos_graph.json 记录运行时端点可靠性。两次已完成。过滤器发布456/471帧，地图回调303/468帧，有效更新300/464帧；发布到地图计数比约66.4%/99.4%，端点停止边界略有差异。首次动态确认 .599/.399秒。相同12～54.9ROS秒窗口，输入年龄p95为27.53/28.58ms；完整更新墙钟p95为254.36/256.32ms，因此不以可靠传输改善掩盖地图计算预算。合格测速窗口从1段增至6段，但不同窗口不能直接比较MAE优劣。详见 `20261203/qos_comparison.md/.json`。这只证明该场景传输改善，未证明迎面避障修复。

续作启动 `20261203/head_on_reliable`，current/prediction、seed0、domain143/144；保留原 .5s预测时域，仅开启cloud_reliable，完成前不修改算法。

## Auditor Review

### Checks performed

- [x] 关键路径检查与持久实验产物核对
- [x] 只读 Git 状态及源码快照哈希检查
- [x] 恢复前检查无遗留仿真进程
- [x] 如需构建，已有用户明确许可
- [x] 剩余 3 次对照完成，9/9 到达且几何接触为零
- [x] 72项 Python 检查通过（5.38s），17组核心 C++ / ctest 通过
- [x] AST/YAML/XML 静态解析与 git diff --check
- [x] 点云输出/tracker各2ROS秒断流、恢复实测并保存证据
- [ ] 三组配对提前量和全任务验收

### Issues found

seed 0 的预测版较当前几何版首次控制曲线偏转早 .160s；seed 1/2 预测版分别晚约 .077/.182s，且首次曲线偏转发生在预测进入距离场之前，不能将该次偏转归因于预测。9次均到达、几何接触次数为零。证据仅支持1/3组有效提前，不能宣称稳定预测收益。其他场景、连续有效测速窗口、每段200帧性能与旋转/坡道仍未完整验收。

### Final result

NEEDS_FIX（任务继续中；已实现主链，剩余重复实验、跟踪精度及完整场景验收尚未完成）。


## 本次继续执行：迎面可靠传输与时间预算

`head_on_reliable` current/prediction seed0两次均status4到达。current净空 .12036m、接触0；prediction净空 -.33971m、接触2。不能据此推广 reliable 已解决碰撞。预测版首次曲线10.420、预测入场10.562、实际偏转达阈值15.680ROS秒；最初偏转早于预测入场，不能计为预测收益。12.270秒开始重叠时机器人速度约 .021m/s、横向偏离仅 .162m。11～14.5秒 `/opt_path` 有效20条、失效238条，支持“停车后仍被来车碰到”的现象；这不单独证明全部因果。

增加专用 `prediction_horizon` / suite `--prediction-horizon`，限制[0,1]秒、默认仍.5；run.yaml记录实际值，离线配对加入该条件，防止跨时域混配。仅用于同条件1秒时域试验，不改变真实导航默认。预算依据为已测 .4秒确认和约1秒实际停车，原.5秒扫掠不足以覆盖两者；增大包络也可能加剧硬拒绝，因此先验证，不宣布修复。

构建 `colcon build --packages-select sentry_simulation --symlink-install --executor sequential` 通过3.92秒，日志 `build_horizon_trial.log`；CMake有PCL policy和其选定解释器pytest发现警告，显式运行的Python测试正常。新增时域后离线报告6项通过；修改前整套72项通过，ctest核心通过。

启动 `head_on_horizon1` prediction seed0、domain145、reliable、时域1.0秒，其余保持原场景，证据不覆盖旧目录。已结束：status4到达，接触1，最小净空-.47648m，实际偏转16.16ROS秒，未改善；维持默认.5秒。汇总见 `20261203/head_on_comparison.md`。

## 场景验收覆盖（不以单元测试替代真实扫描）

| 场景 | 当前结果 | 尚缺证据 |
|---|---|---|
| S01 静态静止 | 部分 | 至少一分钟实际误确认率 |
| S02 静态自运动 | 部分 | 直行与转动独立评价、视频 |
| S03 三档测速 | 部分 | .5/1.2/2.0已有合格窗口；全段ID/低速确认未全部达标 |
| S04 双目标交叉 | 未完成 | 实扫ID切换、合并再分离 |
| S05 遮挡消失 | 部分 | 合成生命周期通过；实扫遮挡同ID与过期清理 |
| S06 横穿 | 部分通过 | 9次零接触到达，预测有效提前仅1/3 |
| S07 迎面 | FAIL | 可靠传输预测版仍接触；需修复并重复对照 |
| S08 无法绕行 | 未完成 | 制动包络内物理停车，不能用断流停车替代 |
| S09 走停再移动 | 部分 | 核心状态测试与真实静态晋升再移动 |
| S10 坡道 | 不支持 | 当前限定平地，无可靠局部地面模型 |
| S11 断流/RViz关闭 | 部分通过 | 两类所属进程暂停、无RViz已实测；不是所有初速普适保证 |
| S12 时间/滑窗 | 部分 | 核心/ROS合成通过，完整Gazebo暂停与滑窗往返 |
| S13 反向停车远离 | 部分 | 长程往返测速已运行，风险方向/长尾逐段量化 |


### 补场景与场景脚本修复

`scenario_matrix_reliable` 按序启动S01/S04/S09/S08，不开RViz、不导航的用例不误报为到达失败。S01静止预热后10～70ROS秒，6001条机器人真值样本、速度恒0、确认动态消息0/ID0，结果PASS（仅静止平地），`static/static_prediction_seed0/static_evaluation.json`。

首次S04目标1硬编码(4,7.3)，与机器人(4.234,7.3)几何重叠。该运行记录4次机器人接触，但机器人未被要求导航，属于测试场景无效，不作为避障失败或跟踪验收。修复专用crossing目标1为(2,9.3+offset)，配合distance8，默认目标0在(6,5.3)向+Y，与目标1在(6,9.3)交叉，路线避开静止机器人。保留其他场景出生点、默认距离和普通导航参数；修复后单独重跑S04。

源码检查还发现预测距离场同时用于优化软代价、搜索可通行和轨迹硬拒绝；单纯延长扫掠可更早触发失效停车。这是下一步需验证的耦合点，不等同于已证明唯一根因。本轮不通过删除碰撞检查或放宽真实几何阈值掩盖失败。


### 本轮结束时已落盘结果

- S04修正后 `crossing_corrected/crossing_prediction_seed0` 完成：机器人静止、接触0，两目标首次确认各.498秒；整段ID切换目标0为10次、目标1为12次，包含交叉合并与离开局部窗/回程，不能称稳定ID通过。其目标路线有效性已恢复，仍需逐段评价跟踪。
- S09 `scenario_matrix_reliable/stop_go` 完成：接触0、首次确认.898秒、ID切换9次，无连续合格恒速窗口；未通过完整生命周期验收。
- S08 `scenario_matrix_reliable/blocked` 完成：status4到达但接触2，FAIL。目标真值369条。曾仅凭目标停止后末尾机器人记录的净空null误判“没有真值”，完整记录核查后已纠正；不能以末尾null判断整个运行缺真值。
- S01独立静止60秒PASS；不等同于静态自运动通过。
- 本轮统计报告 `20261203/scenario_followup.md/.json`；旧无效crossing未混入报告，原数据不删除。预测时域对照 `head_on_comparison.md/.json`。
- 修改后Python整套72项通过6.89秒，`python_regression_followup.log`；核心ctest通过。非法时域nan/inf/负值/>1均在创建目录/启动进程前拒绝；动态Python AST通过、git diff --check通过。所有本轮suite已退出并执行所属进程清理。

本轮修改文件：dynamic_obstacles.launch.py（新增显式时域及修正crossing目标1起点）、dynamic_test_suite.py（时域参数与边界检查）、dynamic_test_report.py（按时域隔离对照）、本进度记录、dynamic_obstacle_simulation.md。普通导航不启用这些场景；预测时域默认.5、QoS默认best-effort、碰撞阈值保持原值，未执行Git写操作。

最终结果仍NEEDS_FIX。最紧迫的剩余问题是预测软代价与硬碰撞表示耦合、已停车仍被来车接触、实际遮挡/再观测ID连续性；S02/S05/S12/S13完整验收和相应视频仍待完成。禁止将本次结论改写为已经修复迎面/窄道避障。


## 最新续作入口：预测软/硬分离对照

用户再次要求仅仿真完善，现已做默认关闭的`prediction_soft_only`对照接线；具体源码/测试/边界在 `20261203_prediction_hard_soft_separation.md`。四包已构建通过，18组C++、72项Python通过。证据目录 `20261203/soft_prediction`，14文件SHA256冻结；六次迎面对照期间未改在线源码。不得按此前只有参数调节的状态重复开发或删除失败数据。

三组迎面对照全部结束：硬预测接触0/2/2次、净空.134/-.225/-.259m；软预测接触0/0/0次、净空.316/.360/.483m，六次均到达。软组路径增加.54/.83/.74m，首次曲线均早于预测场，因此仍未证明C的稳定提前转弯。`comparison.json/.md/.png`保存实际逐项证据。

软预测横穿回归一次零接触到达、净空.880m。点云断流回归初速.934m/s、暂停2ROS秒，.299秒出现零命令、1.121秒实际稳定停车、最大位移.515m，.6秒后非零命令0，恢复后零接触到达。不能外推所有初速下安全；详细`fault_cloud/single_prediction_seed0/fault_evaluation.json`。

默认仍false，实车入口没有开启此链路；共享ROGMap/planner源码增加可选接线，不表示实车已经验证。整体NEEDS_FIX：S07只有有限重复改善，S08制动场景需有效性审计，ID连续性、遮挡、自运动、时间与滑窗等仍需补齐。当前8次仿真及suite均已退出，结果保留，不执行Git写操作。

## 手动导航与随机障碍演示入口

用户要求自己在RViz发目标，并观察随机移动障碍速度。新增显式`scenario:=random environment:=flat_arena`：两个不同seed的可扫描实体在x=[2,10]、y=[3,12]范围分段随机游走，生成后自动启动。默认每段设定速度.5～1.2m/s；利用已有tracker文字和箭头，修正MarkerArray Topic字段，random场景自动生成简洁manual.rviz。普通场景和实车默认不变，不能用随机演示替代严格冻结参考的A/B/C验收。

单包构建通过6.41秒；66项仿真Python测试通过（最终7.11秒）。两个新世界验证实际随机路线、同seed回放、RViz速度显示和多次目标接收；本轮未声明随机导航全部到达或零接触。两次所属仿真已关闭，SIGINT后共享节点退出报错仍待解决。完整文件清单、证据与风险见`20261203_manual_random_obstacles.md`；数据`/home/robomaster/dynamic_obstacle_results/20261203/manual_random`。整体仍NEEDS_FIX。

## 用户反馈底盘慢后的响应核验

新增显式平地`drive_profile:=responsive`，默认baseline不变。阶跃1m/s下原模型实际仅.748/.740，新模型.967/.926，达到.9需.25/.37ROS秒；并非靠瞬移/强置速度，仍用有限力、原实体质量和摩擦。构建单包7.37秒通过、完整67项Python通过，suite/report追加profile隔离后8项针对回归通过。实际RTF=.25/1分别.250/.998，确认倍率放慢和物理响应不足是两个问题。

新模型各一次迎面闭环：RTF=.25零接触到达、净空.694m；.5虽到达有3次接触、净空-.147；1未到达且4次接触、净空-.494。不能推荐提高倍率。RTF=1地图更新平均306/p95 375ms，主要占据更新190ms（含动态证据132ms），射线46ms、投影51ms，EDT约2.75ms；10Hz雷达输入无法持续消化，出现积压/过期保护。下一步优先保持证据语义优化占据/动态提取吞吐，不放宽过期保护或缩安全几何。

证据`20261203/response`，记录`20261203_simulation_drive_response.md`，本次运行已清理。默认实车入口和比赛参数不变，真实车辆响应未标定，整体NEEDS_FIX。


## 第二轮 ROGMap 连续存储与索引复用已交付

用户要求“执行优化”后，动态证据从指针缓存/哈希节点改为拥有 Cell 的连续槽位，保留完整全局键及稀疏别名后备；增加已使用槽位生命周期维护，概率提交/decay/晋升复用整数索引。只改 ROGMap 三个源码文件及核心回归，不改地图语义、接口、默认线程/实车配置。完整变更和复核见 `20261203_rogmap_dense_optimization.md`。

3 包 rog_map/dbscan_cluster/minco_planner 构建通过（1min33s），20 组核心、串行/2/4线程全状态 CTest、75 项 Python 均通过；ASan/UBSan 新旧头文件 1600 随机帧差分、四种小地图新旧对照和六次大地图历史均一致。同输入 5cm/201×201×61、48帧×两次串行，整次均值127.09→92.21ms（-27.44%）、p95 216.92→137.66ms；动态证据37.90→13.67ms。2线程单次总均值85.25、4线程102.68ms，但raycast本身均慢于串行，默认仍关闭，不能宣称用满线程更好。

独立 head_on/prediction/seed0/domain220、RTF1/responsive/reliable/soft-only 结束，227行完整更新均值128.11ms/p95 181.05ms，平均输入18334点。前轮参考146.50ms/p95 298.15ms、17416点；两次独立闭环不属于严格同输入加速比。新版本仍超100ms输入周期。本轮status4到达、路径6.183m，但4次几何接触、最小净空-.370m、17次ID切换，完整动态避障仍NEEDS_FIX；没有用耗时改善掩盖碰撞。原有SIGINT后container -11/Gazebo -15与adapter退出异常仍存在。

证据 `/home/robomaster/dynamic_obstacle_results/20261203/rogmap_dense_optimization`，包含本轮前快照、源码差异/哈希、构建/测试/六次同输入日志和仿真。suite已清理domain220所属进程。后续应从当前瓶颈 raycast约39ms、概率更新约53ms（内含动态25ms）、projection约17ms继续取证；不直接启用更多线程或降低输入质量。局部优化PASS，整体仍NEEDS_FIX；未执行Git写操作。
