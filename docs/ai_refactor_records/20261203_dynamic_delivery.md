# 动态仿真实时交付验证 改造记录

## User Intent

用户要求继续改善仿真底盘响应、动态避障，并验证到可直接交付。随后要求先解释当前问题，担心单人调试陷入局部。构建、测试及隔离仿真授权沿用本任务已有明确许可；无多 Agent，无 Git 写操作，无真实串口或底盘访问。

## Scope

动态证据查询性能、同义占据更新与投影扫描优化、实际实时闭环对照。

## Out of Scope

不宣称已匹配实车。不修改普通导航默认分辨率、几何、安全保护、QoS、timer、callback group。实验参数只在结果目录临时 share 中覆盖；不作为产品默认。

## Explorer Findings

### Files inspected

DynamicEvidence、ProbMap、ROGMap projection scanner、ROS 输入新鲜度检查、MINCO safety timer、MPC 无参考输出、仿真 launch/config、速度响应及测试报告。

### Active logic path

动态证据随真实射线批次更新；地图输出当前与预测场；安全检查失效发布空参考，MPC 输出零。旧实时完整链路每帧平均 306ms，超过 100ms 点云周期。

### Data flow

物理雷达 → adapter → Point-LIO → self filter → ROGMap → tracker/field → MINCO → MPC → 有限力底盘。目标真值仅评价。独立 ROS domain 185～192、localhost、独立 IGN partition。所有实验命令及实际配置保留于结果目录。

### Risk notes

地图吞吐提升不等于避障成功。对向实体不会主动为停止的机器人让行。栅格、预测和权重对照改变不同条件，不能混为配对统计。当前仍有已知失败，不可标记交付 PASS。

### Recommended modification boundary

保留全局键所有权、真实 FREE 证据、TTL 后 UNKNOWN、窗口清除、碰撞阈值与超龄保护。仅优化重复查询和计算。本次涉及原有地图更新路径，采用最小改动策略。

## Modifier Changes

### Files changed

- src/perception/rog_map/include/rog_map/dynamic_evidence.hpp
- src/perception/rog_map/src/rog_map/prob_map.cpp
- src/perception/rog_map/src/rog_map/rog_map.cpp
- src/perception/dbscan_cluster/test/test_dynamic_obstacle_core.cpp
- 本记录

### Key changes

动态模式配置全局键校验的循环查询缓存；删除/滑窗/reset 清理缓存，复制对象不复制缓存指针。已连续 FREE 的体素避免重复集合删除；饱和 FREE 的真实 miss 保留时间和 dirty 标记，跳过位置/索引往返；投影复用已查出的 hash 读取时间戳。当前地图缓存额外约 56.4MiB。

### Behavior preserved

普通导航动态功能默认关闭；没有改变射线命中/自由证据条件、地图尺寸与分辨率、TTL、安全阈值、话题或运行时调度。未将实验性 10cm 栅格、1秒预测、加速度权重或更大优化距离写回默认配置。

### Behavior intentionally adjusted

动态启用时增加缓存内存以减少查询成本。无意改变判定语义。

### Notes

证据目录：/home/robomaster/dynamic_obstacle_results/20261203/delivery。
构建命令：CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 colcon build --packages-select rog_map dbscan_cluster minco_planner --symlink-install --executor sequential --cmake-args -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release。第二次 3 包通过，1min24s；已有 fmt/PCL 警告，无致命错误，build_second.log。首次还构建 sentry_simulation，4 包通过。

首次缓存版本单独 28.8 万体素基准 31.25→7.02ms/帧，不代表整链路。真实 5cm 实时对向三次均未到达，各 4 接触；首次缓存地图平均约239ms。第二轮同义计算优化后一次地图平均约198ms，仍未到达，7 接触。

临时 10cm 栅格对照平均约48ms，可到达但4接触；10cm加1秒预测1接触；10cm加加速度惩罚15000为3接触；10cm将优化safe_dist改1.0为2接触。各仅一次，不构成稳定统计，也没有得到可交付配置。所有失败保留，不删除、不通过放宽停车保护掩盖。

## Auditor Review

### Checks performed

- [x] 关键路径检查
- [x] 修改点审查；缓存完整键、删除、复制生命周期
- [x] 关键配置和输入超龄/停车调用检查
- [x] 实验配置由 YAML 解析并实际启动
- [x] 1600 随机差分帧与旧实现比较，覆盖重复输入、负键、别名、删除、窗口、到期、reset、copy；ASan/UBSan 通过（equivalence_second.log）
- [x] 19 组 C++ 核心断言 ctest 通过（core_tests_second.log）
- [x] 首次缓存版本 75 项 Python 回归通过；第二轮尚需最终静态/回归审计
- [x] 本任务已有明确构建许可

### Issues found

尚未找到同时解决实时吞吐与接触失败的配置；10cm 对照说明仅解决吞吐不足以消除接触。仍需同次失败中对齐传感器时间、地图、参考有效性、速度命令与实际运动。饱和 FREE 快路径需要补充非负 miss 参数边界审计，再作最终构建/检查；不应作为已验收实现交付。未修改 perf_event_paranoid；perf 无权限，未提升权限。

### Final result

NEEDS_FIX。用户要求先解释，停止继续试参数。当前工作区保留待审查改动与全部实验数据。


## 仿真与实车边界、离线时序复核

用户补充“实车的情况未必和仿真一样”。本次后续仅离线读取已结束的实验，不改代码、不启动新仿真、不触及硬件、不构建。分析产物位于 delivery/timing_audit/analyze.py、summary.json、cache_second_probe.png、grid10_probe.png；输入文件 SHA256 记在 summary.json。此结论不外推实车。当前入口使用仿真已知出生位姿，没有验证 GICP 或真实串口链路。

| 同次运行首3秒（按实际 target_started 对齐） | 5cm第二轮优化 | 10cm对照 |
|---|---|---|
| 目标实际开始ROS时间 | 10.290 | 10.043 |
| 重规划次数 | 37 | 23 |
| 输入过期失败 | 30 | 2 |
| 动力学超限拒绝 | 0 | 5 |
| 优化器失败 | 0 | 5 |
| 接受 | 7 | 11 |
| 首次离线几何重叠ROS时间 | 12.820 | 12.020 |
| 当时车体速度模长m/s | .000634 | .001026 |

5cm同次运行：有效参考与空参考反复切换，例如10.482有效→10.532空，11.120有效→11.218空；相应命令在约10.490非零→10.539为零、11.132非零→11.226为零。该运行支持“输入过期使参考失效并导致脉冲式运动”的解释，不支持“所有碰撞均由执行器慢造成”。

10cm同次运行：首次动力学拒绝11.108；空参考11.109，零命令11.115。11.390和11.533虽再次接受轨迹，随后11.435和11.630又收到空参考；12.020首次几何重叠，车已基本静止。支持“处理加快后仍存在参考有效性/重规划失败导致持续避让不足”的解释。首次拒绝的优化耗时约1.30ms，整次重规划1.44ms，因此不能用优化耗时短判断产生了可执行轨迹。为何恢复后再次失效仍需针对检查来源定位，不将它直接定性为安全检查错误或实车必现问题。

两个运行的代码阶段、分辨率不同，只用来定位各自失败模式，不构成同版本单变量性能收益或碰撞概率比较。轨迹与命令时间使用评价节点收到消息时刻；Twist无header，存在接收调度误差。track事件可能经过评价端TF重试，不能直接把它的receipt当成跟踪器真实发布时间；使用tracker.csv观测时刻与publish_age重建发布时刻。map.csv stamp为更新开始，不能当作点云时间。接触计数为离线XY几何重叠估计，并非Gazebo contact sensor；较深重叠仍证明本测试未安全避开。

可迁移到实车的是按时间戳检查输入新鲜度、参考有效性及命令输出的软件核查方法。地图耗时、RTF、P增益/有限力、几何偏移及动态目标行为均属于本机本模型条件；任何实车收益需要独立bag/实测。普通入口未显式开启dynamic，配置默认dynamic.enable=false，但共用C++源码仍有本任务改动，不能说实车二进制完全不受影响。后续实车对照需使用实车实际配置和话题，不以Gazebo参数作为标定依据。

本轮检查结果：离线事件与源码失效路径对应；本轮未执行构建，仅分析已有结果。本任务已有明确构建许可，后续构建仍限制在获准的仿真任务范围内。整体Final Result仍为NEEDS_FIX。
