# 2314d3e 实车基线恢复记录

## User Intent

用户选择 2026-12-01 的 2314d3e，要求回退并以能够实车启动的版本交付。

## Scope

独立恢复该提交的源码，保留当前工作区；核对设备、地图、外部运行库和启动依赖；准备隔离启动入口，等待本次构建及实车启动许可后验证。

## Out of Scope

不改 Git 索引、历史、分支或远端；不覆盖原工作区；不引入近期动态聚类/保护改造；不发送目标或非零速度；不将静止启动等同于动态导航验收。

## Explorer Findings

### Files inspected

原仓库 Git 状态、2314d3e 源码及 package.xml、navigation2.launch.py、Point-LIO/Livox launch 和混合雷达配置、专用运行库 manifest、地图 bundle、现有设备和网络。

### Active logic path

旧版 navigation2.launch.py → 双雷达驱动/Point-LIO → 点云过滤 → ROGMap/MINCO/Nav2/MPC；GICP 使用当前地图 PCD，地图服务器和先验使用同组 YAML/PGM。使用旧版自体过滤和规划逻辑，不追加近期动态功能。

### Data flow

当前源码备份至 /home/robomaster/navi_rollbacks/20261205_174757/workspace_source_before.tar.gz，包含跟踪源码、未跟踪源码及 src/docs/scripts 下本地文件；Git 差异单独保存为 working_tree.patch。bags、navi_bag、build/install/log 及外部地图原地保留，未复制或删除。

2314d3ef68595b8d1df89a081957fd352f4f564c 通过只读 git archive 解包到本独立目录。1147 个 Git blob 的内容逐一与提交对象哈希核对，全部一致。

### Risk notes

原仓库仍在 navi_develop 的 95f0d8c，未提交改动全部保留；本目录为历史源码导出，不是切换 Git HEAD。运行必须使用本目录新构建的 install，不能 source 原工程 install。

历史源码不等于已证明稳定。旧版仍包含脱困逻辑；旧自体过滤与近期测量后的圆柱过滤不同。编译/静态启动不能证明实车运动安全或误检已消除。

当前两台雷达 .100/.157 可 ping 通，enp2s0=192.168.1.50。/dev/ttyNAVI0 指向 Sentinel CDC 接口0；旧默认 /dev/rm_nav0 不存在。启动脚本显式覆盖串口，不改旧配置。当前无导航/串口/PTP运行；sudo 需用户在本机输入密码。

### Recommended modification boundary

保持历史跟踪代码原样，仅恢复匹配的忽略二进制运行库并增加本机隔离启动脚本；如遇实车启动阻碍，先定位再做最小兼容修复并记录。

## Modifier Changes

### Files changed

- 独立历史源码目录 /home/robomaster/2027-sentry-navi_baseline_2314d3e。
- src/navigation/navi2_bringup/runtime/librclcpp.so：补回 Git 未收录的本机运行库。
- scripts/start_real_baseline.bash：新增本机启动入口。
- 本记录。原工程业务文件未修改。

### Key changes

运行库 SHA256=d06f33e7e989075a19359d9cde22a9d9c87f24adfad9499b1c4e172480ca229b，与历史 manifest 完全一致。启动脚本清除继承的 overlay/库路径后 source /opt/ros/humble、本目录 install/local_setup 和外部 pointcloud_to_laserscan/local_setup，防止新旧混用。

地图使用 /home/robomaster/maps/pcd_site_20261205_152421_range10/map.yaml，三文件 SHA256 与 map_bundle.json 一致。启动复用独立 PTP，start_ptp=false、serial_port=/dev/ttyNAVI0。

### Behavior preserved

1147 个历史跟踪文件内容完全不变。雷达标定、Point-LIO、地图参数、QoS、控制器及比赛策略均使用历史版本。

### Behavior intentionally adjusted

仅启动环境和串口路径适配本机现状，不改变旧版算法。不会继承当前动态导航 overlay。

### Notes

用户已明确允许构建、软件检查，并确认底盘固定/架空、允许实车启动验证。独立 PTP 多次核查仍未运行；sudo -n -v 提示需要密码，已请求用户本机运行同步脚本。

构建命令（独立干净 shell，仅加载系统和点云转扫描包）：

```bash
source /opt/ros/humble/setup.bash
source /home/robomaster/fwh/install/pointcloud_to_laserscan/share/pointcloud_to_laserscan/local_setup.bash
export CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 PYTHONDONTWRITEBYTECODE=1
colcon build --packages-up-to navi2 --symlink-install --executor sequential \
  --cmake-args -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=ON \
  -DCMAKE_PREFIX_PATH=/home/robomaster/.local/livox-sdk2
```

首次会话在 Point-LIO 阶段中断，继续运行同一命令复用已完成目标；最终 9 packages finished [34.7s]，退出码 0。没有源码编译错误；存在历史第三方 fmt/未使用函数等警告和 colcon underlay override 提示。实际运行的 ament 索引逐一检查均来自本独立目录；外部仅保留 pointcloud_to_laserscan 和系统包。

软件检查：协议 ctest 1/1通过；ROS domain87 下伪终端集成覆盖正常收发、watchdog、非法值、二进制透明、拆包重连和退出归零，通过；历史自体过滤 8 项通过。首次集成测试过早 source 尚未生成的 workspace local_setup，出现 import 错误，改为加载已完成的单包后通过；pytest 曾被本机 anyio 插件与系统 pytest 版本冲突阻断，使用 PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 后 8 项通过，未修改业务源码。

实体串口验证：domain87、输入重映射到无发布者的 /baseline_no_command，8秒收到793条反馈、792条实际速度、146条UART写入观测，全部下发零值；最新反馈vx/vy/wz=0/0/0，进程退出0。没有发送非零指令或导航目标。

完整旧版实际 launch 已运行，RViz、双雷达驱动、Point-LIO、GICP、地图服务、Nav2、串口进程启动；当前等待用户 PTP 和 RViz 初始位姿。GICP 尚未确认定位，map/camera_init未连接，因此 planner 全局 costmap 尚不能完成激活。不能据节点进程存活声称整链成功。

所有构建/测试/启动证据：/home/robomaster/navi_rollbacks/20261205_174757/ 下 build.log、build_resume.log、serial_filter_tests.log、filter_tests.log、physical_serial.json、runtime_dependencies.log、runtime_prefixes.json、launch_args.log、bringup.log、live_probe.json。

## Auditor Review

### Checks performed

- [x] 关键路径和 Git 提交对象内容检查：1147 个 blob 一致。
- [x] 原工作区状态、备份清单和源码归档 SHA256 保存。
- [x] package.xml 与 launch Python AST 静态检查。
- [x] 地图三文件 SHA256 校验。
- [x] 专用运行库 SHA256 校验，系统 rclcpp 未替换。
- [x] 新启动脚本 bash -n 通过。
- [x] 双雷达网络及串口设备检查。
- [x] 已授权构建9包通过；启动参数解析、库依赖和包来源检查通过。
- [x] 协议测试、串口伪终端集成、过滤器8项、实体串口零帧验证通过。
- [ ] 实车完整启动验收：已授权并启动节点，等待PTP及用户初始位姿，未完成GICP/导航激活。

### Issues found

缺少历史版本的运行库二进制，已按历史 manifest 恢复；旧串口路径不存在，使用启动参数覆盖。旧版已构建并启动节点，但尚待用户PTP和初始定位，缺少完整导航激活证据。

### Final result

NEEDS_FIX：历史源码、独立构建、软件检查和实体串口已完成；完整实车启动仍待PTP/初始定位和导航激活验收，不表示已经通过实际行驶验证。


### 实际运行追加证据

10.008秒只读采样：完整点云136帧、过滤点云134帧、里程计680条、串口接收946条/发送181条，非零串口发送0。观察到camera_init→body/base_link/slambase TF，尚无map→camera_init。点云平均接收年龄约11.4ms（完整）/66.4ms（过滤），不是严格传感器时间同步验收。/proc加载库检查确认Point-LIO、Livox、MINCO、ROGMap和私有rclcpp均来自独立历史目录；原工程Git/工作区状态与备份前完全一致。

截至记录更新，旧版验证进程保持运行，等待用户完成PTP和RViz初始位姿；未发导航目标。
