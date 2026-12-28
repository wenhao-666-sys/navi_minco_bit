# QYG 哨兵决策与 Web 交接指南

适用版本为 2026-12-27 核对的工作区源码，目标环境为 Ubuntu 22.04、ROS 2 Humble、C++17、BehaviorTree.CPP v3。交接对象是接收仓库的开发者和 AI。下文命令由接收人在独立工作区按需执行。原工程的历史提交不包含本次所有文件。

**给接手 AI 的第一条任务**　先核对三个 ROS 包、选用的 launch、实际加载的 XML 和话题发布者，说明当前能验证到哪一层。没有接入硬件时，先完成第 3 节的空表验证。不要把旧地图点位发给实车。

## 1. GitHub 交付范围

以包含 `src/` 的工作区根目录为起点，独立仓库建议保持以下布局。Web 随 `qyg_bt` 安装，无需另建前端工程。

| 路径 | 交付要求 | 原因 |
|---|---|---|
| `src/decision/qyg_bt/` | 完整保留，包括隐藏的 `.gitignore`、源码、配置、测试和本文 | 同时包含两棵可启动的树、ROS 节点、Web 后端与静态页面 |
| `src/qyg_interfaces/` | 完整保留 14 个 msg、清单、CMake 和说明 | 两棵树读取其中 2 类，Web 启动时会加载全部 14 类 |
| `rm_interfaces/` | 保证接收方有一份兼容版本。获得分发许可后可整包放在仓库根目录，或由视觉组单独提供 | C++ 和 Python 都依赖 `rm_interfaces/msg/GimbalCmd`。该包的构建文件还引用其他 msg 和 srv，单拷一个文件不够 |
| `LICENSE` 和适用的原作者声明 | 独立发布时保留适用的许可和来源说明，并在新仓库 README 链接本文 | `qyg_bt` 和 `qyg_interfaces` 声明 Apache-2.0。`rm_interfaces/package.xml` 的许可证仍为 `TODO: License declaration`，公开前请向视觉组核实，不能据根目录许可证推定 |

接入已有工程时，先比较两个接口包的完整消息定义和来源版本。已有兼容版本就复用，避免同一个工作区出现两个同名包。即使只跑模拟视觉也依赖 `rm_interfaces`。发布前复核维护者占位信息、个人邮箱、文档中的本机路径和场地点位。

**容易漏传的文件**

- `scripts/decision_web.py` 需保留可执行权限，配齐 `web/index.html`、`web/app.js`、`web/style.css`。只上传网页无法连接 ROS。
- `launch/pvp.launch.py`、`tree/pvp.xml`、`config/pvp.yaml`、`config/pvp_waypoints.csv` 和 `include/qyg_bt/`、`src/` 内的 `decorator/patrol_points` 与 `utils/patrol_csv` 要一起带上。
- 保留 `test/test_patrol_points.cpp`、`test/test_pvp_launch.py`、`test/test_web_modes.py`、`test/web_contract_test.py`。开启测试时 CMake 会引用 C++ 测试文件。原仓库有忽略 CSV、测试文件的规则，复制后要核查最终清单。

**排除范围**　无需附带旧 `bt_manager`、`ros_interfaces`、串口驱动、导航栈、地图、Gazebo、视觉算法、旧工作区的 `.git/`、`build/`、`install/`、`log/`、缓存、录包或调试凭据。想让机器人移动，接收方仍需另行提供 Nav2、定位、地图、TF 和底盘执行链。

**发送方检查**　单独分享决策时从当前工作区按目录整理到干净位置。直接推送原分支会带上它的导航提交。仅导出 `HEAD` 会漏掉本地修改和未跟踪文件，仅用 `git diff` 也会漏掉新文件。下面只读命令应在原仓库根目录执行，输出为候选清单，发布前还应与目标仓库实际文件比对。

```bash
git status --short --untracked-files=all -- src/decision/qyg_bt src/qyg_interfaces rm_interfaces
git ls-files --cached --others --exclude-standard -- LICENSE src/decision/qyg_bt src/qyg_interfaces rm_interfaces
git ls-files --stage -- src/decision/qyg_bt/scripts/decision_web.py
```

## 2. 接收方构建

在新工作区根目录执行。先确认 `colcon list` 能发现三个包。若视觉组已在其他工作区安装同版 `rm_interfaces`，先 source 该工作区，再从下面的目录列表去掉 `rm_interfaces`。不要直接复用发送方的安装目录。

```bash
source /opt/ros/humble/setup.bash
colcon list --base-paths src/decision/qyg_bt src/qyg_interfaces rm_interfaces
# 已配置 rosdep 且需要安装依赖时执行下一行
rosdep install --from-paths src/decision/qyg_bt src/qyg_interfaces rm_interfaces --ignore-src --rosdistro humble -y
colcon build --base-paths src/decision/qyg_bt src/qyg_interfaces rm_interfaces \
  --symlink-install --packages-up-to qyg_bt
source install/setup.bash
ros2 pkg executables qyg_bt
ros2 interface show rm_interfaces/msg/GimbalCmd
ros2 interface show qyg_interfaces/msg/RobotStatus
```

预期看到 `qyg_bt_node` 和 `decision_web.py` 两个可执行项，`GimbalCmd` 包含 `bool reference_valid`。安装目录应包含 `share/qyg_bt/{config,launch,tree,web}`。Web 使用 Python 标准库 HTTP 服务和 `rclpy`，无需 npm、rosbridge 或单独的前端构建。本文位于源码目录。

## 3. 首次验证，先隔离实车

选一个无其他节点的 ROS 域。以下以 87 为例，两个终端都在同一台机器、同一工作区执行以下环境设置。此时不要连接实车、启动 Nav2 或同时运行两棵树。

```bash
source /opt/ros/humble/setup.bash
source install/setup.bash
export ROS_DOMAIN_ID=87
export ROS_LOCALHOST_ONLY=1
```

终端 A 启动 PVP、模拟裁判和模拟视觉。保持默认 CSV 只有表头。

```bash
ros2 launch qyg_bt pvp.launch.py input_source:=web use_web:=true \
  vision_topic:=/qyg/input/vision_target use_sim_time:=false
```

终端 B 观察决策实际发布的 JSON。

```bash
ros2 topic echo /qyg/decision/status
```

在运行节点的电脑上打开 [本地面板](http://127.0.0.1:2351)，依次操作。

1. 选择 `RobotStatus`，将 `current_hp`、`maximum_hp` 都填为 400，设为 10 Hz，点「应用字段并周期发送」。400 只是测试值。
2. 点「目标无效 · false」，再点「模拟开始」。开始按钮只启动 `GameStatus`，默认 1 Hz、300 秒倒计时，不会代发血量。
3. 预期 `task=WAITING_PATROL_POINTS`。这说明比赛、血量和视觉条件已允许巡逻，当前点表为空。若使用了有效点表且没有 Nav2，预期为 `WAITING_NAV2`。
4. 切换视觉为 true，观察暂停。停止视觉发布后应保持暂停。再持续发送 false 满 1 秒，旧导航结束后应回到等待巡逻。只发一帧 false 不够。
5. 点「模拟结束」观察 `STOPPED`，再停止全部测试发布并退出。页面失联超过约 3 秒会停止周期测试数据。停止发布只会触发输入超时逻辑，不能代替硬件急停。

这一步验证浏览器、Python、ROS 消息、黑板、行为树和状态回显。Nav2 的取消、恢复、到点与实际刹停需要另行验证。

## 4. 运行模式与边界

| 入口 | 加载内容 | 裁判输入 | 启动 Web |
|---|---|---|---|
| `center.launch.py` | `config/center.yaml`，默认 `tree/center.xml` | 默认 `/qyg/input/*`，没有 PVP 的 `input_source` 启动参数 | 默认开启 |
| `pvp.launch.py` | `config/pvp.yaml`，显式加载 `tree/pvp.xml` | 默认 `referee`，测试时显式设 `web` | 默认关闭，设 `use_web:=true` 开启 |

- `use_web` 控制是否启动面板，`input_source` 选择 PVP 裁判数据，`vision_topic` 独立选择视觉来源。切换网页视图只改变显示，不切树、不改订阅，也不自动停止已经开启的发布。
- 两个 launch 的视觉默认均为 `/armor_solver/cmd_gimbal`。只有选择 `/qyg/input/vision_target` 并且反馈没有话题冲突时，Web 才开放模拟视觉。`referee` 模式禁止模拟裁判发布，页面从决策反馈查看比赛和本机状态。
- 两个 launch 均不启动导航、仿真、裁判串口桥或自瞄程序。接入已有仿真时，确保同一 ROS 域并有 `/clock`，再设 `use_sim_time:=true`。检查 `ros2 action info /navigate_to_pose` 是否有服务端。
- **中心和补给目标默认都启用，坐标来自原场地。** 先在自己的配置副本里改为当前 `map` 下的安全点，或将 `center_goal_configured` 和 `supply_goal_configured` 都置为 `false`。用 `params_file:=/绝对路径/center.yaml` 选择副本。

```bash
# 以下二选一，先关闭上一个 launch
# 请先替换为已核对点位的配置副本路径
ros2 launch qyg_bt center.launch.py params_file:=/绝对路径/center.yaml \
  use_web:=true vision_topic:=/qyg/input/vision_target
ros2 launch qyg_bt pvp.launch.py input_source:=referee use_web:=true
```

## 5. AI 读代码的顺序

以下相对路径以 `src/decision/qyg_bt/` 为准。先查启动参数和 XML，再查 C++ 实现。`HANDOFF_20261128.md` 是历史记录，`tree/sentry_main.xml` 是草案。

| 优先读 | 负责什么 |
|---|---|
| `launch/` → `config/` → `tree/` | 确认实际话题、参数覆盖、执行顺序与黑板端口 |
| `src/main.cpp` → `src/bt_manager.cpp` | 创建共享 `BT::Blackboard`，单线程执行器按 100 ms 墙钟周期 tick，注册节点、加载树 |
| `src/ros_interface.cpp`、`include/qyg_bt/ros_interface.hpp` | ROS 订阅、接收时间、目标所有者、取消交接、迟到回调、任务原因与 JSON 输出 |
| `src/condition/`、`src/action/` | 比赛、存活、低血量、视觉判断及通用导航动作 |
| `src/decorator/patrol_points.cpp`、`src/utils/patrol_csv.cpp` | 读取点表、选择当前目标、等待、暂停恢复和失败保持 |
| `scripts/decision_web.py` → `web/app.js`、`web/index.html`、`web/style.css` | 消息字段、发布权限、定时器、反馈订阅与网页渲染 |

```text
模拟输入    浏览器 → HTTP → decision_web.py → ROS 话题
真实输入    外部裁判桥、视觉程序 → ROS 话题
决策执行    所选 ROS 话题 → RosInterface → 黑板 → 当前 XML
导航执行    NavigateToGoal → RosInterface ⇄ Nav2 Action 服务端
状态回显    RosInterface → /qyg/decision/status → decision_web.py → 浏览器
```

| 数据 | ROS 接口 | 关键点 |
|---|---|---|
| 比赛 | `qyg_interfaces/msg/GameStatus` | 模拟 `/qyg/input/game_status`，真实 `/qyg/referee/game_status` |
| 血量 | `qyg_interfaces/msg/RobotStatus` | 模拟 `/qyg/input/robot_status`，真实 `/qyg/referee/robot_status` |
| 视觉 | `rm_interfaces/msg/GimbalCmd` | `SensorDataQoS`，只使用 `reference_valid`，不使用 `fire_advice` |
| 导航 | `nav2_msgs/action/NavigateToPose` | 默认 `navigate_to_pose`。每次下发单个目标，由 Nav2 负责具体规划和控制 |
| 状态 | `std_msgs/msg/String` | `/qyg/decision/status` 传 JSON，`schema_version=1`。先读 `task`、`reason`、`navigation_state`、`patrol`。只改 C++ 的状态话题会使 Web 收不到反馈 |

Web 通过 `/api/schema`、`/api/state` 读取配置和状态，`/api/publish` 提交测试操作。新增裁判字段时依次核对 `qyg_interfaces/msg`、后端 `MESSAGES`、订阅与黑板、XML 条件和反馈。Web 能发某条消息，不代表行为树已使用它。

## 6. 需要保持的行为

- **公共条件**　默认 `game_type=4`、`game_progress=4`、`stage_remain_time>0`，比赛消息接收年龄不超过 3 秒。血量要求 `0 < current_hp <= maximum_hp` 且接收年龄不超过 1 秒。两者默认可靠订阅、深度 10。使用本机单调时钟判断新鲜度，重复转发旧缓存仍可能被当作新输入。
- **中心树**　低血补给优先于视觉暂停，最后才前往中心。血量低于 100 进入补给，严格大于 300 退出。恰好 100 或 300 时维持原有补给状态。补给期间视觉不抢占。
- **PVP 树**　视觉暂停优先于巡逻，无低血补给。`PatrolPoints` 是装饰节点，写入 `patrol_goal`、`patrol_goal_configured`、`patrol_task`，复用 `NavigateToGoal`。成功后等待再推进，末点后循环。失败停在当前点，视觉暂停保留进度和剩余等待时间，进入新一局从首点重置。当前没有连续穿越绕桩或自动跳过失败点。
- **视觉**　从未收过视觉时允许普通导航。收到 true 后请求取消，收过消息后断流超过 0.2 秒也会暂停。连续新鲜 false 满 1 秒并等旧导航结束后释放。取消和到达均不能证明底盘物理停稳。
- **边界**　决策层没有接入 RFID 入区、底盘供电门控、真实裁判串口解码或射击控制。避免给尚未结束的旧目标叠加新目标。Nav2 内部恢复与决策重新发目标属于不同层。

### 巡逻点文件

`patrol_csv` 相对路径以安装后的 `qyg_bt` share 目录为基准。可在自己的 `pvp.yaml` 副本使用绝对路径，再通过 `params_file` 加载。点表只在启动时读取，修改后重启。若安装目录是副本，先确保副本已更新。

```csv
id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec
```

前 8 列必需，按文件行顺序执行。坐标单位为米，四元数不能全零，`command` 暂留，`wait_sec` 为非负秒数，未填默认 0。缺文件、坏行或空表均保持等待。无需为了消除等待状态而随意填入虚构点位。

## 7. 快速定位与验证

| 现象 | 先检查 |
|---|---|
| 页面能开，任务无反馈 | `ros2 topic echo /qyg/decision/status --once`。确认同一 ROS 域、节点已启动、状态话题一致 |
| `WAITING_INPUT` / `WAITING_GAME` | 检查实际输入前缀、比赛类型、阶段、剩余时间和发布频率 |
| `WAITING_ROBOT` / `DEAD` | 检查血量是否周期发送、上限是否合法、本机是否存活 |
| `WAITING_PATROL_POINTS` / `WAITING_GOAL` | 检查安装目录中的点表、路径、表头或目标启用标志 |
| `WAITING_NAV2` / `WAITING_CANCEL` | 分别查 Action 服务端或旧目标终态，不要盲目重复下发 |
| `PATROL_NAV_FAILED` | 检查 Nav2 日志、TF、目标可达性。当前点失败不会自动推进 |

`test/test_pvp_launch.py` 检查启动接线，`test/test_web_modes.py` 使用模拟发布器验证权限和数据，`test/test_patrol_points.cpp` 使用模拟导航节点。`test/web_contract_test.py` 涉及实际话题发布，只在隔离环境运行。接手后分别记录静态检查、构建、模拟输入、Nav2 仿真和实车验证结果，避免把其中一项通过当成全链路通过。
