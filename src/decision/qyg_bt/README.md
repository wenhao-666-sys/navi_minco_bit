# QYG 最小中心点决策与本地 Web

首次接手请先读源码目录中的 [AI 交接指南](AI_HANDOFF.md)，其中列出了 GitHub 交付范围、依赖、启动模式和不接实车的验证步骤。

默认 `center.xml` 有两个导航任务：开赛后默认前往中心点；血量低于100时返回补给区，严格超过300退出补给。优先级为补给、视觉暂停、中心点：普通导航遇有效目标时取消，连续新鲜false满1秒且旧目标结束后释放，断流保持暂停；补给不受视觉打断。比赛和血量门控仍保留；该树不实现实际停稳确认、RFID入区、完整复活虚弱、巡逻、姿态或资源兑换，射击仍由视觉与电控负责。独立的 PVP CSV 巡逻见文末。

当前 `config/center.yaml` 已启用原场地的中心点和补给点。换地图后请先核对两处坐标和朝向。只测试等待状态时，在配置副本中将 `center_goal_configured` 和 `supply_goal_configured` 都设为 false，再通过 `params_file` 加载该副本。

## 图片中的“当前任务＋选择原因”已经如何实现

决策在 `/qyg/decision/status` 发布 `std_msgs/msg/String`，内容为 JSON。Web 订阅这个话题显示实际任务、原因、比赛输入和导航状态；没有决策反馈时明确显示“等待决策节点”，不会自行模拟选择结果。

这是软件诊断输出，不是裁判系统原始数据；因此未将它混入 `qyg_interfaces` 的官方裁判消息。

```text
Web / 串口适配层 → GameStatus、RobotStatus → ROS 回调 → BT blackboard
                                                        ↓
                             GameReady → RobotHealthReady → 补给或中心点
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
- `condition/`、`action/` 与 `tree/`：分别放判断节点、动作节点与策略组合。新增节点时在 `bt_manager.cpp` 注册，在 CMake 中加入源文件，再按实际需求写入 XML。 当前只保留实际使用的七个节点类；低血需求由 NeedsSupply 处理，补给状态由 NavigateToGoal 调用共享接口报告。

已实现节点清单（每个类均有对应 `.hpp/.cpp`，下表链接为实现文件）：

| 类型 | XML 节点名 / 类名 | 实现文件 | 作用 |
| --- | --- | --- | --- |
| 条件 | GameReady | [game_ready.cpp](src/condition/game_ready.cpp) | 检查比赛阶段、类型和消息时效 |
| 条件 | RobotHealthReady | [robot_health_ready.cpp](src/condition/robot_health_ready.cpp) | 检查本机血量新鲜、有效且存活 |
| 条件 | NeedsSupply | [needs_supply.cpp](src/condition/needs_supply.cpp) | 直接读写黑板，低于100触发、严格超过300清除 |
| 条件 | HasValidTarget | [has_valid_target.cpp](src/condition/has_valid_target.cpp) | 检查新鲜有效视觉目标，当前树用于触发暂停 |
| 条件 | VisionPauseRequired | [vision_pause_required.cpp](src/condition/vision_pause_required.cpp) | 保持暂停请求/接管，或检测已上线视觉的断流 |
| 动作 | NavigateToGoal | [navigate_to_goal.cpp](src/action/navigate_to_goal.cpp) | 根据输入黑板位姿管理导航 |
| 动作 | PauseNavigationForVision | [pause_navigation_for_vision.cpp](src/action/pause_navigation_for_vision.cpp) | 请求取消导航，等待连续新鲜无目标确认后释放 |

`bt_manager.cpp` 仅负责节点注册、共享接口注入和树加载，不放节点 tick 的判断或端口读取逻辑。RobotHealthReady 与 GameReady 一样调用 RosInterface 的现有检查方法；NeedsSupply 的补给锁存判断已集中在自身实现文件。NavigateCenter 是 NavigateToGoal 的旧名称兼容注册，不是额外节点类。

当前直接使用一份 `BT::Blackboard`，由 ROS 接口和行为树共享；没有额外的 context 或黑板包装类。视觉暂停由活动 XML 中的独立分支明确接入。

当前 XML 活动路径：

```text
ReactiveSequence
├── GameReady
├── RobotHealthReady
└── ReactiveFallback
    ├── NeedsSupply → NavigateToGoal（supply_goal，保持到血量>300）
    ├── 有效目标/暂停保持/视觉断流 → PauseNavigationForVision
    └── NavigateToGoal（center_goal，持续保持中心点任务）
```

`GameReady` 要求收到过比赛消息、距本机最近接收不超过 `game_timeout_sec`（默认 3 秒）、比赛类型为 4、阶段为 4、该阶段剩余时间大于 0。准备、自检、倒计时阶段不会导航；结算或输入过期会阻断分支，并请求取消本节点自己的目标。

`RobotHealthReady` 要求收到 RobotStatus，接收年龄不超过 `robot_timeout_sec`（默认 1 秒），maximum_hp 大于 0，current_hp 不超过 maximum_hp，且 current_hp 大于 0。缺失、过期或无效时显示 WAITING_ROBOT；0 血量显示 DEAD，并通过树 halt 请求取消导航。

`NavigateToGoal` 从输入端口读取目标，等待配置与 `navigate_to_pose` 就绪；相同请求不会每 tick 重发。目标被拒绝、失败或外部取消后，相同请求不自动重试；改变目标/任务/节点、重新准备，或主动 halt 后重新进入可开始新的执行。上一个目标尚未结束或取消时不会叠加发送新目标。

## 可复用的导航动作

动作源码为 `action/navigate_to_goal.hpp/.cpp`，目标类型为 `geometry_msgs/msg/PoseStamped`。行为树用 `{键名}` 指定读取哪一个黑板位姿，不新增 ROS Action 类型：

```xml
<!-- 当前中心点任务，已配置并启用 -->
<NavigateToGoal name="前往中心点" goal="{center_goal}"
                goal_configured="{center_goal_configured}" task="center" keep_running="true"/>

<!-- 补给区目标已在 center.yaml 中启用 -->
<NavigateToGoal name="返回补给区" goal="{supply_goal}"
                goal_configured="{supply_goal_configured}" task="supply" keep_running="true"/>
<!-- 后续用法示例，尚未加入活动树 -->
<NavigateToGoal name="前压到指定位置" goal="{advance_goal}" task="advance"/>
```

| 输入端口 | 类型 | 默认值与用途 |
| --- | --- | --- |
| goal | PoseStamped | 无默认值，从指定黑板键读取完整目标 |
| goal_configured | bool | 默认 true；false 时保持 RUNNING 等待，不发送目标 |
| keep_running | bool | 默认 false；true 时在到达或失败后仍向父节点返回RUNNING，保持当前任务直至外层条件切换 |
| task | string | 默认 navigation；任务标识，center 保留原中心点状态显示 |

当前 center_goal、supply_goal 及各自的配置有效标志均从 center.yaml 初始化。advance_goal 仍只是示例，需要后续写入真实 PoseStamped。位姿包含 frame_id、x/y/z、四元数；朝向为 0°时四元数应为 x=0、y=0、z=0、w=1。

```cpp
// 示例：pose 必须先由实际坐标或配置构造完成。
blackboard_->set("supply_goal", pose);
```

输入缺失、类型错误、空坐标系、非有限坐标或无效四元数，不会退回原点或旧中心点发送；配置为有效时会报告导航输入失败，若有旧目标则先请求取消。有限非零四元数会归一化。

执行契约：

- 不同导航节点实例、task、frame 或 pose 改变时，旧目标先取消，等到终态后再执行新目标；同一实例运行期间也会检查输入变化。只改变时间戳不重发目标。
- 主动 halt 只作用于当前拥有者的目标，允许该节点稍后重新进入；其他节点的迟到 halt 不会取消新目标。视觉暂停时已结束的成功/失败请求保留终态，未完成请求允许取消后重入。主动恢复需要等待旧目标结束，不能当成已经物理停稳。
- 成功状态只对当前请求有效。执行中心点 → 补给点 → 中心点时，返回中心点会重新导航，不沿用旧的到达标记。普通失败不在每次 tick 无限重试。
- 原始中心点输入 `center_goal` 不被其他任务覆盖；`nav_goal`、`goal_configured`、`goal_reached` 表示当前选定请求，供状态发布使用。`center_reached` 仅在 task=center 的当前请求成功时为 true，切换请求时清除。
- 所有动作共享一个导航客户端，应放在单一运动仲裁分支中，不能用 Parallel 同时运行多个导航动作。上层保留 GameReady 等运行权限检查。
- 当前中心点与补给分支均设 keep_running=true：到达不重发，相同请求失败仍保持失败锁存、不重试，真实结果仍写入 goal_reached/navigation_state。这样补给失败不会落入低优先级中心点，不再需要XML中的多层等待/失败包装。默认false时仍按正常导航结果返回SUCCESS/FAILURE。
- “保持中心点任务”表示不主动切换其他目标，不是新增持续位置闭环；被外力推离后自动归位尚未实现。

旧 XML 的 `<NavigateCenter/>` 仍保留为兼容注册名，默认映射到中心点输入，使用同一份通用实现；新 XML 优先使用 NavigateToGoal。

## 可复用的视觉目标判断节点

`HasValidTarget` 只读取视觉订阅回调更新的黑板，不执行停车。当前 XML 用它触发高优先级暂停分支：

```xml
<HasValidTarget name="发现有效目标参考" timeout_sec="0.2"/>
```

`timeout_sec` 是必填端口，必须为有限正数；端口自身无默认值。当前 XML 从黑板 vision_timeout_sec 读取，系统配置默认0.2秒，实际值由联调确定。缺少或填入无效超时会报配置错误。

| 黑板状态 | 返回值 |
| --- | --- |
| 已收到消息、接收年龄不超过 timeout_sec、target_valid=true | SUCCESS |
| 尚未收到消息 | FAILURE |
| 新鲜消息中的 target_valid=false | FAILURE |
| 消息超时或接收时刻异常 | FAILURE |

数据源为 `/armor_solver/cmd_gimbal` 的 `rm_interfaces/msg/GimbalCmd.reference_valid`。它表示可用目标及完整规划参考有效，false 不一定等于没有检测到敌人。节点使用本机单调接收时间，不以消息参考时刻当作接收时刻。

FAILURE 不区分“新鲜无目标”和“视觉断流”。当前树由 VisionPauseRequired 和 PauseNavigationForVision 继续区分并保持暂停，不使用 Inverter 把本条件失败直接当成可以恢复。

## 视觉暂停与恢复（当前已接入）

- 视觉入口仍为原话题与GimbalCmd类型，只使用reference_valid。高频回调只更新黑板，不执行导航。
- 新鲜true由HasValidTarget触发；回调还锁存vision_pause_requested，避免两个决策tick之间短暂true被后续false覆盖而漏掉。
- PauseNavigationForVision设置vision_pause_active并请求取消自身目标；旧目标仍未结束时持续等待，不发送新的导航目标。
- 持续收到新鲜false满vision_lost_delay_sec（默认1秒）才释放。新true、消息间隔超过vision_timeout_sec（默认0.2秒）、新一轮重置都会重新开始无目标确认。取消等待期间可以累计false时间，但恢复必须等旧目标结束。
- 完全断流不会恢复。视觉曾收到过消息后，超过0.2秒未更新也会进入暂停，即使最后一条是false；从未收到过视觉消息时暂不阻断原任务。
- 正常释放时该优先分支返回FAILURE，让同一tick继续选择下方导航任务。未完成目标从当前实际位置重新交给Nav2；已到达或已失败的请求保留原结果，不因视觉暂停自动重发。
- 暂停期间不切换导航；释放后按最新血量重评任务。原任务仍适用时恢复原目标，血量已超过300等情况下按现有策略重新选择。
- 低血补给优先级最高，视觉暂停不能打断补给，包括断流；补给需求解除后再执行视觉暂停或中心点。视觉暂停过程中出现低血会交给补给，保留待确认视觉请求，不让旧暂停动作取消新补给目标。比赛结束或0血/血量失效仍由更高层门控阻断；非比赛阶段清除暂停锁存。
- 未接入实际速度反馈确认，VISION_HOLD只代表导航已结束并保持暂停，不是底盘停稳或射击许可。

新增节点保持独立`.hpp/.cpp`：VisionPauseRequired为条件，PauseNavigationForVision为状态动作。参数在center.yaml配置：

```yaml
vision_timeout_sec: 0.2
vision_lost_delay_sec: 1.0
```

新增黑板键：vision_pause_requested（回调锁存true事件）、vision_pause_active（实际暂停接管）、vision_false_since（连续false起点）、vision_timeout_sec和vision_lost_delay_sec（输入端口参数）。原target_valid、vision_received、vision_received_at保持原含义。

## 低血补给（当前已接入）

- 进入条件：有效血量为 1～99。恰好 100 且此前没有补给需求时，继续中心点任务。
- 任务保持：进入后即使血量超过100，仍保持 supply_required=true，直到 current_hp>300；恰好300仍保持。maximum_hp仅用于输入有效性检查，不再作为退出阈值。血量超过300即可解除需求，不强制等待导航到达。
- 优先级为补给、视觉暂停、中心点；视觉不会打断低血补给。通用导航动作负责取消旧目标、等待终态后交接；切换回中心点时重新执行导航，不继承旧到达结果。
- 若手动设置 supply_goal_configured=false，触发补给时显示 WAITING_GOAL，停止推进中心点任务，不发送占位目标。
- 目标配置后，到达显示 WAITING_RECOVERY，等待新鲜血量严格超过300。尚未接入 RFID，因此到达不代表已进入有效补给区，回血由裁判反馈确认。
- 补给导航失败时显示 SUPPLY_NAV_FAILED，通过导航动作的keep_running保持需求，不跌落到中心点，也不无限重发。血量超过300或新一轮准备后才退出该需求。
- 0 血量由 RobotHealthReady 阻断；非比赛阶段重置本轮 supply_required。没有实现完整复活/虚弱状态机。

补给目标配置使用已有 map_frame，填写实际 supply_x、supply_y、supply_yaw_deg，确认 supply_goal_configured 为 true 后重启决策读取。

Web 测试时，先给 RobotStatus 填写 current_hp=400、maximum_hp=400（示例）、按10 Hz周期发送，再开始比赛。改为99并应用后应进入补给；改为100/200/300仍保持；改为301则重新选择中心点。未触发过补给时，100～300不会自行触发。停止血量周期发送超过1秒后应进入WAITING_ROBOT。以上为源码预期，未进行本次C++运行验证。

## Web 视觉目标测试

页面新增“视觉目标测试”区域，复用 `rm_interfaces/msg/GimbalCmd.reference_valid`，无需新增 msg：

| 操作 | 发送行为 |
| --- | --- |
| 目标有效 · true | 立即发送，并以 20 Hz 持续发送 reference_valid=true |
| 目标无效 · false | 立即发送，并以 20 Hz 持续发送 reference_valid=false |
| 停止视觉发送 | 不再发布消息，用于模拟视觉断流；不会补发 false |

默认不发送。点击“停止全部周期数据”或页面失联超过 3 秒，会一并停止视觉周期数据。
视觉发布频率保持 20 Hz，由 Web 后端 10 ms 调度器按独立截止时刻触发；不模拟视觉算法的 250 Hz 算力或时序表现。

测试消息固定发往独立的 `/qyg/input/vision_target`，使用 SensorDataQoS。除头部时间戳和 reference_valid 外，其他字段保持消息默认值，fire_advice=false；这些消息不是可用于控制云台的完整规划参考。

决策默认仍订阅真实视觉 `/armor_solver/cmd_gimbal`。用 Web 测试时，通过现有订阅的 launch remap 接到测试话题：

```bash
ros2 launch qyg_bt center.launch.py \
  use_sim_time:=false \
  use_web:=true \
  vision_topic:=/qyg/input/vision_target
```

仿真时将 use_sim_time 改为 true。默认 vision_topic=/armor_solver/cmd_gimbal；恢复真实视觉输入时去掉该覆盖并重启。Web 不向真实云台指令话题发布数据。

已 source ROS 与工作区的终端可观察测试消息：

```bash
ros2 topic echo /qyg/input/vision_target rm_interfaces/msg/GimbalCmd \
  --field reference_valid --qos-reliability best_effort
```

页面徽标只显示 Web 发布状态，不代表决策接收确认。当前树已接入视觉暂停；先持续发送比赛和血量，再点目标有效应进入VISION_WAIT_CANCEL/VISION_HOLD，点目标无效并持续1秒应恢复任务，点停止视觉发送则应进入VISION_TIMEOUT。消息恢复后需重新连续false确认，不能只补发一次false。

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

也可以在已 source ROS 和本工作区的终端，直接运行 Web 源码；这不需要先构建 qyg_bt，但仍需要已经构建的 qyg_interfaces 和 rm_interfaces：

```bash
/usr/bin/python3 src/decision/qyg_bt/scripts/decision_web.py --port 2351
```

Web 单独运行可以发布测试消息，但不会出现真实决策反馈，除非另行启动决策节点。

## 现在没有地图时怎么验证

1. 启动决策和 Web，决策显示 `WAITING_INPUT`，未收到比赛状态。
2. 点击“准备阶段”，发送 GameStatus：类型 4、阶段 1、剩余 180；决策显示 `WAITING_GAME`。
3. 在 RobotStatus 面板填写有效血量及上限（例如 400/400），开启 10 Hz 周期发送。若只测试无地图等待分支，先将 center_goal_configured=false 并重启。再点击“开始比赛”；血量有效时显示 WAITING_GOAL，缺失时先显示 WAITING_ROBOT。当前仓库配置已启用中心点，保持 true 时会等待 Nav2 并发送目标。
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

可编辑并发送现有 14 类消息，话题均为 `/qyg/input/<名称>`。全部输入默认停止发布，点击后才开始；当前活动树读取比赛状态与本机血量，其他裁判消息尚未参与策略。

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

- 裁判消息周期频率支持 0.2～50 Hz。后端每 10 ms 调度一次，各消息独立按设定频率发布；推进原截止时刻，避免每次从实际发送时刻重新计时造成频率下降。系统繁忙时跳过错过的周期，不集中补发，实际频率仍受系统调度和 ROS 传输影响。
- “发送一次”只发送一条；“应用字段并周期发送”没有固定时长，持续到手动停止、页面失联超过 3 秒或后端退出。视觉有效/无效按钮也是持续发送，视觉停止按钮只停止视觉流。
- 准备、开始、结束快捷按钮均启动 1 Hz 周期比赛状态。倒计时减至 0 后继续发送剩余时间为 0 的消息，不自动停止发布；决策按已有规则停止任务。其他字段保持已应用的值，不会自动模拟血量和场地变化。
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
| goal_configured / goal | 当前选定导航目标的配置状态与位姿；未配置时 goal=null，不展示虚假默认目标 |
| action_name / nav_server_ready | 标准 Action 名称及当前服务就绪情况 |
| goal_reached / center_reached / distance_remaining | 当前目标到达结果、当前 center 任务到达结果与剩余距离；未知距离为 null |

任务可为 WAITING_INPUT、WAITING_GAME、WAITING_ROBOT、DEAD、WAITING_GOAL、WAITING_NAV2、WAITING_CANCEL、GO_CENTER、AT_CENTER、NAVIGATING、AT_GOAL、WAITING_RECOVERY、SUPPLY_NAV_FAILED、NAV_FAILED、VISION_WAIT_CANCEL、VISION_HOLD、VISION_LOST_WAIT、VISION_TIMEOUT 或 STOPPED。Web 对超过2秒未更新的反馈标记过期。

## 边界与检查

- “到达中心目标”只根据 Nav2 成功终态，不等于 RFID 入区或裁判控制归属；本次没有实现占领确认。
- 当前树已使用本机血量和视觉暂停。决策层尚未检查底盘供电、碰撞和真实源数据年龄。血量时效依据本机接收时刻，电控重复转发旧缓存仍需另行识别。
- 比赛/血量失效、比赛结束或视觉暂停仅通过Action请求取消自身目标，不写速度话题、不取消其他客户端所有目标；物理停车仍需验证Nav2与控制链路。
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

## PVP：启动读取 CSV，视觉暂停后继续原点

`tree/pvp.xml` 与默认比赛树独立：比赛状态有效且已开始、本机血量有效且存活后，优先处理视觉暂停，否则循环巡逻。不加入低血补给、供电检查或自动首杀结束；开始和结束跟随裁判服务器。

`PatrolPoints` 是巡逻管理装饰节点，读取路线并输出当前 `goal / goal_configured / task`，内部仍是现有 `NavigateToGoal`，使用 `keep_running=false`。到点成功才执行 CSV 等待并切点；导航失败保持当前点并报告 `PATROL_NAV_FAILED`。它不创建额外 Action 客户端、不发布速度、不控制射击。

配置文件为 `config/pvp.yaml`。`patrol_csv` 支持绝对路径，相对路径以 qyg_bt 安装 share 目录为基准。默认 `config/pvp_waypoints.csv` 只有表头，没有虚构坐标：未填写有效点时报告 `WAITING_PATROL_POINTS`，不发送占位目标。

CSV 与 COD/waypoint_editor 列顺序兼容：

```csv
id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec
```

每行一个位姿；位置单位 m，rot_x/y/z/w 是四元数，不是欧拉角或角度。非零四元数加载时归一化。`wait_sec` 是非负秒数，省略为 0；第九列 command 只保留格式兼容，不执行命令。接受 COD 导出的尾部空列和 UTF-8 BOM；坏行拒绝整条路线，不默默丢点。

CSV 在节点启动时只读一次。修改 CSV 或 patrol_csv 后，重启决策加载；同一进程中的视觉暂停、新一局开始都不会重读文件。视觉暂停保留当前点、剩余到点等待时间和失败锁存，连续新鲜 false 满 1 秒且旧导航结束后恢复。有效比赛类型从非 RUNNING 进入 RUNNING（或启动后第一次有效 RUNNING）作为新一局，重新从第一个点开始并清除巡逻失败。复活、恢复供电或视觉恢复不被当作新一局。

`expected_game_type` 必须与服务器真实类型一致，默认 4，与原比赛树保持一致；不会把所有类型都当作比赛已开始。

新增 C++ 需要先构建。下面命令启动决策，不启动导航；使用前停止旧的 qyg_bt 节点和占用同端口的 Web 实例。

使用 Web 模拟裁判和视觉输入进行联调

```bash
ros2 launch qyg_bt pvp.launch.py \
  input_source:=web use_web:=true \
  vision_topic:=/qyg/input/vision_target
```

仿真时在上述命令后增加 `use_sim_time:=true`；用真实自瞄时将 vision_topic 设为 `/armor_solver/cmd_gimbal`。

真实裁判输入预留入口：

```bash
ros2 launch qyg_bt pvp.launch.py input_source:=referee use_web:=false
```

`input_source=referee` 为默认值，决策订阅 `/qyg/referee/game_status`、`/qyg/referee/robot_status`。这两条话题需要外部适配层发布，未接入时保持等待。`input_source=web` 使用 `/qyg/input/game_status`、`/qyg/input/robot_status`。选择只在启动时生效，视觉独立由 vision_topic 选择。

在 referee 模式下设置 `use_web:=true` 可以只读查看决策反馈中的比赛和本机状态。Web 后端会拒绝模拟裁判发布。切换页面视图不会改变决策实际订阅的话题。

Web 通过 `/qyg/decision/status` 显示当前任务、原因和 CSV 巡逻进度。巡逻诊断包括 `WAITING_PATROL_POINTS / PATROL_WAIT / PATROL_NAV_FAILED`。Action 取消与完成不等于实际底盘停稳，禁射仍由视觉、电控处理。

验证：`test/test_pvp_launch.py` 在不启动 ROS 节点的情况下检查两套输入隔离、XML 接线和空点表默认。`test/test_patrol_points.cpp` 提供 CSV 解析、循环、暂停恢复、失败保持、新局重置及只加载一次的离线 GTest，用伪导航子节点，不向 Nav2 发目标；需先构建测试后才能运行。
