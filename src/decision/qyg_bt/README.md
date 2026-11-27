# QYG 最小中心点决策与本地 Web

当前功能：收到有效的 RMUL 3V3 比赛中状态后，等待中心点配置与标准 Nav2 Action 就绪，向中心点发送一个导航目标。到达后保持本轮完成状态；不实现巡逻、补给、视觉交战、姿态、资源兑换或占领确认策略。

当前 `config/center.yaml` 已使用用户通过 RViz 提供的中心点附近调试位置：map 下 x=6.57854700088501、y=4.342596530914307，并设置 `center_goal_configured=true`；点击点不含朝向，保留 yaw=0°。这是用户选定的导航位置，不代表裁判系统确认的控制区中心。无有效地图或希望只测试等待状态时，将 `center_goal_configured` 设为 false；C++ 内置默认值仍为 false。

## 图片中的“当前任务＋选择原因”已经如何实现

决策在 `/qyg/decision/status` 发布 `std_msgs/msg/String`，内容为 JSON。Web 订阅这个话题显示实际任务、原因、比赛输入和导航状态；没有决策反馈时明确显示“等待决策节点”，不会自行模拟选择结果。

这是软件诊断输出，不是裁判系统原始数据；因此未将它混入 `qyg_interfaces` 的官方裁判消息。

```text
Web 后端 → /qyg/input/game_status → ROS 回调 → BT blackboard
                                                   ↓
                              GameReady → NavigateCenter
                                                   ↓
                         nav2_msgs/action/NavigateToPose
                                                   ↓
              /qyg/decision/status → Web 显示实际状态
```

## 文件与当前行为树

```text
qyg_bt/
├── include/qyg_bt/{bt_manager.hpp,ros_interface.hpp,action/,condition/}
├── src/{main.cpp,bt_manager.cpp,ros_interface.cpp,action/,condition/}
├── tree/center.xml
├── config/center.yaml
├── launch/center.launch.py
├── scripts/decision_web.py
├── web/{index.html,app.js,style.css}
└── test/web_contract_test.py
```

代码职责参考旧 `bt_manager` 分开管理：

- `main.cpp`：创建共享 blackboard 和 ROS 接口，保持 100 ms 行为树 tick、单线程 executor，以及退出时取消自身导航目标的顺序。
- `bt_manager.hpp/.cpp`：集中注册条件和动作，按 `tree_xml` 加载树，提供单次 `tick()` 和 `halt()`；不创建线程或定时器。
- `ros_interface.hpp/.cpp`：声明现有参数、初始化 blackboard，处理比赛/视觉订阅、Nav2 Action 和状态发布。
- `condition/`、`action/` 与 `tree/`：分别放判断节点、动作节点与策略组合。新增节点时在 `bt_manager.cpp` 注册，在 CMake 中加入源文件，再按实际需求写入 XML。

当前直接使用一份 `BT::Blackboard`，由 ROS 接口和行为树共享；没有额外的 context 或黑板包装类。视觉条件仅注册，不会因代码整理而自动进入活动树。

XML 活动路径只有：

```text
ReactiveSequence
├── GameReady
└── NavigateCenter
```

`GameReady` 要求收到过比赛消息、距本机最近接收不超过 `game_timeout_sec`（默认 3 秒）、比赛类型为 4、阶段为 4、该阶段剩余时间大于 0。准备、自检、倒计时阶段不会导航；结算或输入过期会阻断分支，并请求取消本节点自己的目标。

`NavigateCenter` 等待明确配置目标和 `navigate_to_pose` 就绪；只发送一次，不在每次 tick 重发。目标被拒绝、失败或外部取消后，本轮不自动重试。通过“准备阶段 → 开始比赛”可开始新一轮测试。上一个目标尚未结束或取消时不会叠加发送新目标。

## 可复用的视觉目标判断节点

`HasValidTarget` 已注册到本包工厂，只读取视觉订阅回调更新的黑板，不执行停车。后续 XML 可使用：

```xml
<HasValidTarget name="发现有效目标参考" timeout_sec="0.2"/>
```

`timeout_sec` 是必填的行为树输入端口，必须为有限正数；0.2 秒仅为写法示例，不是本包默认参数，实际值由联调确定。缺少或填入无效超时会报配置错误，不默默改用其他值。

| 黑板状态 | 返回值 |
| --- | --- |
| 已收到消息、接收年龄不超过 timeout_sec、target_valid=true | SUCCESS |
| 尚未收到消息 | FAILURE |
| 新鲜消息中的 target_valid=false | FAILURE |
| 消息超时或接收时刻异常 | FAILURE |

数据源为 `/armor_solver/cmd_gimbal` 的 `rm_interfaces/msg/GimbalCmd.reference_valid`。它表示可用目标及完整规划参考有效，false 不一定等于没有检测到敌人。节点使用本机单调接收时间，不以消息参考时刻当作接收时刻。

FAILURE 不区分“新鲜无目标”和“视觉断流”，调用方仍可通过 vision_received 和 vision_received_at 区分。不能只用 Inverter 反转本条件，就认定可以恢复导航；停车保持、丢失确认和恢复仍需单独实现。

当前 `tree/center.xml` 保持 GameReady → NavigateCenter，没有插入本条件；插到普通顺序树中会形成“只有目标有效才导航”的门控，不符合发现目标停车的任务设计。

## 可复用的低血量判断节点

`IsLowHp` 已注册，使用现有 `qyg_interfaces/msg/RobotStatus`，无需新增 msg：

```text
/qyg/input/robot_status → RosInterface → blackboard.robot_status → IsLowHp
```

后续 XML 可使用：

```xml
<IsLowHp name="本机血量低于100"/>
```

本版阈值固定为 100，严格判断 `current_hp < 100`：

| 输入状态 | 返回值 |
| --- | --- |
| 尚未收到 RobotStatus | FAILURE |
| 已收到，current_hp 为 0～99 | SUCCESS |
| 已收到，current_hp 为 100 或更高 | FAILURE |

收到的 0 血量也满足这个数值条件，但本节点不判断战亡、复活或是否应该运动。血量来自本机状态 0x0201 的 current_HP 字段，不使用队友血量消息。

黑板中的 `robot_status_received` 由初始化设为 false，收到消息后设为 true；`robot_status` 保存最后一条完整消息。当前没有增加血量超时判断，断流后仍按最后收到的值判断，不能将本节点成功视为数据仍然新鲜。

当前中心点 XML 未插入本节点，也不因低血量自动取消导航或前往补给。Web 的 RobotStatus 面板已可向对应话题发送数据；单次发送即可更新保存值。条件返回值需要在后续实际使用它的树中观察，现有 Web 状态反馈没有新增条件结果字段。

## 使用前

qyg_interfaces 已由用户手动构建；视觉原版 rm_interfaces 新放在仓库根目录，也需要先生成接口。下面显式包含两个源码位置，并按依赖顺序构建到 qyg_bt。命令供用户手动执行，本次 Agent 未执行：

```bash
cd /home/ubuntu22/navi_minco_bit
source /opt/ros/humble/setup.bash
source install/setup.bash
colcon build --base-paths src rm_interfaces --symlink-install --packages-up-to qyg_bt
source install/setup.bash
ros2 launch qyg_bt center.launch.py
```

启动后浏览器打开 **http://127.0.0.1:2351**。默认只启动新决策和本地 Web，不启动仿真、定位、Nav2、旧决策或任何串口。

测试前先停止此前命令行对相同输入话题的周期发布，避免旧测试值与 Web 数据交替进入决策。

不需要网页时：

```bash
ros2 launch qyg_bt center.launch.py use_web:=false
```

也可以在已 source ROS 和本工作区的终端，直接运行 Web 源码；这不需要先构建 qyg_bt，但仍需要已经构建的 qyg_interfaces：

```bash
/usr/bin/python3 src/decision/qyg_bt/scripts/decision_web.py --port 2351
```

Web 单独运行可以发布测试消息，但不会出现真实决策反馈，除非另行启动决策节点。

## 现在没有地图时怎么验证

1. 启动决策和 Web，决策显示 `WAITING_INPUT`，未收到比赛状态。
2. 点击“准备阶段”，发送 GameStatus：类型 4、阶段 1、剩余 180；决策显示 `WAITING_GAME`。
3. 若只测试无地图等待分支，先将 `center_goal_configured=false` 并重启。点击“开始比赛”，发送类型 4、阶段 4、剩余 300，并在后端递减时间；决策显示 `WAITING_GOAL`。当前仓库配置已经启用用户选定的位置，保持 true 时会等待 Nav2 就绪，并在就绪后发送目标。
4. 点击“比赛结束”，发送阶段 5、剩余 0；决策显示 `STOPPED`，有自身目标时请求取消。
5. 停止 GameStatus 周期发送，超过 3 秒后决策显示输入超时。

终端观察实际反馈：

```bash
ros2 topic echo /qyg/decision/status
ros2 topic echo /qyg/input/game_status
```

以上是实现后的预期验证步骤。Agent 未编译本次 C++，未将这些决策运行步骤写成已实测通过。

## 建图后配置中心点

确认导航所用 `map` 的中心点坐标和朝向，再修改 `config/center.yaml`：

```yaml
center_goal_configured: true
map_frame: map
center_x: <确认后的 x>
center_y: <确认后的 y>
center_yaw_deg: <确认后的朝向，度>
```

上面是字段示意，不是可直接粘贴使用的数值配置。真实文件必须填写有限数值，修改后重启决策；这些参数按启动配置使用，不支持在线重新配置目标。

启动定位和 Nav2，确认导航生命周期激活后再开始比赛。与 Nav2 使用同一 ROS_DOMAIN_ID；仿真时决策可以传 `use_sim_time:=true`。比赛数据新鲜度仍使用单调时钟，不受仿真暂停影响。

导航使用标准类型 `nav2_msgs/action/NavigateToPose` 和默认名称 `navigate_to_pose`，目标为 `geometry_msgs/PoseStamped`。Nav2 的 `behavior_tree` 留空使用其自身导航树；不能把本包上层决策 XML 传给 Nav2。

不要同时运行旧 bt_manager 或其他持续发送同一导航 Action 的决策节点，它们可能互相抢占目标。

## Web 输入面板

可编辑并发送现有 14 类消息，话题均为 `/qyg/input/<名称>`。全部输入默认停止发布，点击后才开始；本版行为树只读取比赛状态，不会因其他消息触发额外策略。

| 消息 | 话题后缀 |
| --- | --- |
| GameStatus | game_status |
| GameResult | game_result |
| GameRobotHp | game_robot_hp |
| FieldEvent | field_event |
| RefereeWarning | referee_warning |
| RobotStatus | robot_status |
| PowerHeatData | power_heat_data |
| RobotPosition | robot_position |
| RobotBuff | robot_buff |
| RobotHurt | robot_hurt |
| ShootData | shoot_data |
| ProjectileAllowance | projectile_allowance |
| RfidStatus | rfid_status |
| GroundRobotPosition | ground_robot_position |

周期默认频率参考协议；GameResult、RobotHurt、ShootData 为事件，只开放单次发送。RefereeWarning 可单次或周期发送。RFID 和控制区位段有辅助控件，同时保留原始位掩码字段编辑。

- 所有字段完整发送，布尔、整数范围和有限浮点数由后端检查。
- uint64 使用十进制字符串经 HTTP 传递，后端转换为整数，避免 JS 超过 2^53 丢精度。
- 普通输入初始为零值，不代表真实裁判状态。当前决策不使用这些零值推断血量、增益或位置。
- 修改表单后点击“发送一次”或“应用字段并周期发送”才应用；不会在编辑一半时发送。
- 停止某一消息不会停止其他消息；“停止全部周期数据”停止所有周期输入。
- 页面关闭、后端失去页面状态轮询超过 3 秒会停止全部周期输入；不会继续伪造在线数据。
- 发送记录只证明后端执行了 publish，不证明决策已经收到。查看决策反馈中的实际比赛字段与接收年龄。
- Web 不自动判断伤害、回血、占点、胜负或复活，不是虚拟裁判系统。
- 本地服务默认只绑定 127.0.0.1，没有外部资源、前端构建或额外 Python Web 框架。

## 状态输出

`/qyg/decision/status` 约每秒 2 次，JSON `schema_version=1`：

| 字段 | 含义 |
| --- | --- |
| task / reason | 行为树实际任务和原因 |
| navigation_state | IDLE、SENDING、RUNNING、CANCELING、CANCELED、SUCCEEDED、FAILED、REJECTED、SEND_ERROR、CANCEL_ERROR 或 CANCEL_REJECTED |
| game_received / game_age_sec / game_status | 实际是否收到比赛数据、距上次接收时间和最新字段；同步时间用字符串保留精度 |
| goal_configured / goal | 中心点配置状态；未配置时 goal=null，不展示虚假默认目标 |
| action_name / nav_server_ready | 标准 Action 名称及当前服务就绪情况 |
| center_reached / distance_remaining | Nav2 到达结果与剩余距离；未知距离为 null |

任务可为 WAITING_INPUT、WAITING_GAME、WAITING_GOAL、WAITING_NAV2、WAITING_CANCEL、GO_CENTER、AT_CENTER、NAV_FAILED 或 STOPPED。Web 对超过 2 秒未更新的决策反馈标记过期。

## 边界与检查

- “到达中心目标”只根据 Nav2 成功终态，不等于 RFID 入区或裁判控制归属；本次没有实现占领确认。
- 本机血量和视觉已接入黑板，并提供独立条件节点，但当前中心点树未使用；供电故障、碰撞和真实源数据年龄等安全判断尚未实现，不把本版视作完整比赛安全系统。
- 输入停止或比赛结束仅通过 Action 请求取消自身目标，不写速度话题、不取消其他客户端所有目标；物理停车仍需验证 Nav2 与控制链路。
- 普通 SIGINT/SIGTERM 退出会保持 ROS 上下文，先取消自身目标并最多等待 2 秒，再关闭 ROS；未收到终态不能当成停车确认，强制杀进程不保证取消送达。
- ROS 回调、行为树 tick、Action 回调使用同一个 SingleThreadedExecutor，无跨线程访问 blackboard；Web HTTP 线程通过队列交给 ROS 线程发布。

Agent 已完成 Python、JS、XML、YAML 和包清单静态检查。在隔离 ROS 测试域中完成 Web→14 类消息真实发布接收、范围校验、倒计时、停止、反馈订阅和页面失联停止的接口测试。反馈测试使用测试发布者，不代表 C++ 行为树已运行。浏览器连接宿主不可用，没有进行页面截图或视觉验收。

重现接口测试时，先在已 source 的测试终端运行一个独立 Web 实例：

```bash
ROS_DOMAIN_ID=173 /usr/bin/python3 src/decision/qyg_bt/scripts/decision_web.py --port 2359
```

再让另一个已 source 的终端执行。测试脚本要求非零独立域，并核对后端域号；不要在测试域连接实机或正式比赛节点：

```bash
ROS_DOMAIN_ID=173 /usr/bin/python3 src/decision/qyg_bt/test/web_contract_test.py --url http://127.0.0.1:2359
```

未执行构建：AGENTS.md 禁止在未获用户明确许可前运行构建命令。本次 C++ 编译、行为树运行和真实 Nav2 导航/取消联调均未验证。
