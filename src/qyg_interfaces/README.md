# QYG 公共裁判状态接口

按一个官方常规链路命令对应一个 ROS 消息组织，供后续电控接收适配层、决策和 Web 测试共用。接口完整保留所选命令的已定义业务字段，不要求行为树使用所有字段。

依据：[RoboMaster 2027 高校系列赛通信协议 V1.0.0（20261029）](</home/ubuntu22/下载/UTF-8__RoboMaster 2027 机甲大师高校系列赛通信协议 V1.0.0（20261029）.pdf>)。下面页码为 PDF 页脚页码，字节偏移均相对于对应命令的数据段，不包含帧头、命令码或 CRC。

目前只有消息定义和生成注册：没有执行构建或生成 ROS 类型，没有发布订阅节点、topic 名称约定、串口接入、blackboard 或行为树实现。

## 命令与消息目录

频率为官方链路规定，不是本包主动产生的发布频率。数据方向和频率依据协议表 1-5，第 5-6 页。

| 命令 | 消息类型（包名均为 qyg_interfaces） | 业务字段数 | 官方频率 / 时机 | 字段来源 |
| --- | --- | --- | --- | --- |
| `0x0001` | `GameStatus` | 4 | 1Hz | 表 1-6，第 7-8 页 |
| `0x0002` | `GameResult` | 1 | 比赛结束触发 | 表 1-7，第 8 页 |
| `0x0003` | `GameRobotHp` | 11 | 3Hz | 表 1-8，第 8-9 页 |
| `0x0101` | `FieldEvent` | 2 | 1Hz | 表 1-9，第 9-12 页 |
| `0x0104` | `RefereeWarning` | 3 | 己方判罚/判负触发，其余时间 1Hz | 表 1-10，第 12 页 |
| `0x0201` | `RobotStatus` | 11 | 10Hz | 表 1-12，第 13-14 页 |
| `0x0202` | `PowerHeatData` | 3 | 10Hz | 表 1-13，第 14 页 |
| `0x0203` | `RobotPosition` | 3 | 1Hz | 表 1-14，第 14-15 页 |
| `0x0204` | `RobotBuff` | 5 | 3Hz | 表 1-15，第 15 页 |
| `0x0206` | `RobotHurt` | 5 | 伤害发生后 | 表 1-16，第 15-16 页 |
| `0x0207` | `ShootData` | 4 | 实际发射后 | 表 1-17，第 16-17 页 |
| `0x0208` | `ProjectileAllowance` | 4 | 10Hz | 表 1-18，第 17 页 |
| `0x0209` | `RfidStatus` | 2 | 3Hz | 表 1-19，第 17-19 页 |
| `0x020B` | `GroundRobotPosition` | 6 | 1Hz，发给己方哨兵 | 表 1-21，第 20-21 页 |

合计 14 个消息、64 个数据字段；常量不计入数据字段数。

## 定义与转换规则

- ROS 消息表达解码后的业务数据，不复刻官方二进制帧布局；不能直接把串口数据复制到 ROS 消息对象。
- 不将官方保留字节作为业务字段；串口适配层仍需按官方长度、偏移跳过它们。
- 官方 `float` 对应 ROS `float32`，有符号字段保持有符号类型，数量、角度、坐标和增益保留官方单位及含义。
- 简单位段可展开为整数或布尔值；`FieldEvent`、`RfidStatus` 保留完整官方位掩码，不再重复保存一份派生状态。
- 不加入 `header`、`valid`、`source_age_ms` 等无官方原始字段对应的软件附加项；后续数据接收、有效性和超时机制需单独设计。
- 同一消息只代表这一组源数据。不能用其他消息的更新证明本组数据新鲜，电控反复转发缓存也不能证明裁判源数据刚刚更新。
- 官方协议同时包含多个赛项。保留字段不代表 RMUL 有对应比赛机制；未知、未上场或不适用数据不能直接参与决策。

## 逐字段映射

除表中明确改名或位段转换的项，其余 ROS 字段与官方 C 结构体字段同名。类型以 `.msg` 为准，字段旁注释同时标明来源偏移。

### GameStatus：0x0001

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `game_type` | uint8 | 0，bit 0-3 | 比赛类型；4 为联盟赛 3V3，5 为联盟赛步兵对抗 |
| `game_progress` | uint8 | 0，bit 4-7 | 当前比赛阶段 |
| `stage_remain_time` | uint16 | 1-2 | 当前阶段剩余秒数，不一定是比赛剩余秒数 |
| `sync_time_stamp` | uint64 | 3-10 | 官方 `SyncTimeStamp`；UNIX 时间，正确连接裁判 NTP 后生效 |

阶段常量：`NOT_STARTED=0`、`PREPARATION=1`、`SELF_CHECK=2`、`COUNTDOWN=3`、`RUNNING=4`、`SETTLEMENT=5`，对应未开始、准备、十五秒自检、五秒倒计时、比赛中和结算中。同步时间不等于 ROS 发布时间，文档未在该字段表中进一步标注精度，不自行转换。

### GameResult：0x0002

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `winner` | uint8 | 0 | 0 平局，1 红方胜，2 蓝方胜 |

常量 `DRAW=0`、`RED_WIN=1`、`BLUE_WIN=2` 对应表 1-7 的全部编码。

### GameRobotHp：0x0003

| ROS 字段 | 类型 | 协议位置 | 官方字段 / 含义 |
| --- | --- | --- | --- |
| `ally_1_robot_hp` | uint16 | 0-1 | `ally_1_robot_HP`，己方重装血量 |
| `ally_3_robot_hp` | uint16 | 4-5 | `ally_3_robot_HP`，己方 3 号步兵血量 |
| `ally_4_robot_hp` | uint16 | 6-7 | `ally_4_robot_HP`，己方 4 号步兵血量 |
| `damage_difference` | int16 | 8-9 | 己方全队总伤害减对方全队总伤害，可能为负 |
| `ally_7_robot_hp` | uint16 | 10-11 | `ally_7_robot_HP`，己方哨兵血量 |
| `outpost_r_hp` | uint16 | 12-13 | `outpost_R_HP`，R 前哨血量 |
| `ally_base_hp` | uint16 | 14-15 | `ally_base_HP`，己方基地血量 |
| `outpost_b_hp` | uint16 | 16-17 | `outpost_B_HP`，B 前哨血量 |
| `enemy_base_hp` | uint16 | 18-19 | `enemy_base_HP`，对方基地血量 |
| `ally_control_degree` | uint16 | 20-21 | 己方累计控制度，保留官方含义 |
| `enemy_control_degree` | uint16 | 22-23 | 对方累计控制度 |

字节 2-3 保留位省略；不包含敌方各机器人血量。血量为 0 也可能表示未上场或被罚下。前哨、基地等字段按赛项适用性使用。

### FieldEvent：0x0101

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `event_data` | uint32 | 0-3 | 场地事件位掩码 1，bit 0 为己方补给区激活状态 |
| `event_data_2` | uint32 | 4-7 | 场地事件位掩码 2，包含三个 RMUL 控制区状态 |

完整位掩码按原值传递，其余位按表 1-9 解释；不将其他赛项字段误作 RMUL 机制。

| event_data_2 位段 | 含义 |
| --- | --- |
| bit 16-17 | R 高地控制区激活状态 |
| bit 18-19 | R 高地控制区控制状态 |
| bit 20-21 | B 高地控制区激活状态 |
| bit 22-23 | B 高地控制区控制状态 |
| bit 24-25 | 中央控制区激活状态 |
| bit 26-27 | 中央控制区控制状态 |

激活值：0 未激活、1 己方、2 对方、3 双方同时激活；控制值：0 中立、1 己方、2 对方。R/B 表示固定场地区域，不能直接当作己方/对方。激活与归属独立，这里没有连续占领读条。

### RefereeWarning：0x0104

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `level` | uint8 | 0 | 己方最近判罚等级 |
| `offending_robot_id` | uint8 | 1 | 违规机器人 ID；判负和双方黄牌时为 0 |
| `count` | uint8 | 2 | 对应机器人、对应等级的违规次数，开局默认为 0 |

等级常量：`BOTH_YELLOW=1`、`YELLOW=2`、`RED=3`、`LOSS=4`，分别对应双方黄牌、黄牌、红牌、判负。要核对违规对象，不是收到任意己方警告都视为本机被罚；重复状态包不等于新判罚。

### RobotStatus：0x0201

| ROS 字段 | 类型 | 协议位置 | 官方字段 / 含义 |
| --- | --- | --- | --- |
| `robot_id` | uint8 | 0 | 本机器人 ID |
| `robot_level` | uint8 | 1 | 机器人等级 |
| `current_hp` | uint16 | 2-3 | `current_HP`，当前血量 |
| `maximum_hp` | uint16 | 4-5 | `maximum_HP`，血量上限 |
| `shooter_barrel_cooling_value` | uint16 | 6-7 | 每秒射击热量冷却值 |
| `shooter_barrel_heat_limit` | uint16 | 8-9 | 射击热量上限 |
| `chassis_power_limit` | uint16 | 10-11 | 底盘功率上限 |
| `bullet_speed_limit` | float32 | 12-15 | 射击初速度上限 |
| `chassis_power_enabled` | bool | 16，bit 1 | `power_management_chassis_output` |
| `gimbal_power_enabled` | bool | 16，bit 0 | `power_management_gimbal_output` |
| `shooter_power_enabled` | bool | 16，bit 2 | `power_management_shooter_output` |

电源位 0 → false（无输出），1 → true（24V 输出）；并不表示对应机构已完成动作。

### PowerHeatData：0x0202

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `buffer_energy` | uint16 | 8-9 | 缓冲能量，单位 J |
| `shooter_17mm_barrel_heat` | uint16 | 10-11 | 17mm 发射机构当前热量 |
| `shooter_42mm_barrel_heat` | uint16 | 12-13 | 42mm 发射机构当前热量 |

字节 0-7 的三个保留项省略；本版本不能将其解释为旧版的电压、电流、实际功率。42mm 字段完整保留，哨兵策略可以不使用。

### RobotPosition：0x0203

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `x` | float32 | 0-3 | 本机器人位置 x，单位 m |
| `y` | float32 | 4-7 | 本机器人位置 y，单位 m |
| `angle` | float32 | 8-11 | 测速模块朝向，单位度，正北为 0 度 |

实际数据有效性依赖定位模块和场地支持；不是云台朝向，也不能未经坐标对齐直接替代本机定位系统。

### RobotBuff：0x0204

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `recovery_buff` | uint8 | 0 | 回血百分比；10 表示每秒恢复上限血量的 10%，非整数四舍五入 |
| `cooling_buff` | uint16 | 1-2 | 每秒额外冷却直接值，不是百分比 |
| `defence_buff` | uint8 | 3 | 防御增益百分比；50 表示 50% |
| `vulnerability_buff` | uint8 | 4 | 负防御增益；30 表示 -30% 防御增益 |
| `attack_buff` | uint16 | 5-6 | 攻击增益百分比；50 表示 50% |

### RobotHurt：0x0206

| ROS 字段 | 类型 | 协议位置 | 官方字段 / 含义 |
| --- | --- | --- | --- |
| `armor_id` | uint8 | 0，bit 0-3 | 装甲或测速模块 ID；其他原因扣血时为 0 |
| `hp_deduction_reason` | uint8 | 0，bit 4-7 | `HP_deduction_reason`，血量变化类型 |
| `hit_sequence` | uint16 | 1-2 | 每发命中后递增的事件序号 |
| `hit_position_x` | int16 | 3-4 | 装甲表面命中位置 x，单位 mm |
| `hit_position_y` | int16 | 5-6 | 装甲表面命中位置 y，单位 mm |

原因常量：`BULLET_HIT=0`、`ARMOR_OFFLINE=1`、`CAPACITOR_MODULE_OFFLINE=2`、`COLLISION=5`，与表 1-16 编码一致。局部坐标原点为装甲检测面左下角，向右为 x、向上为 y 正方向，不是敌人地图坐标。事件是裁判模块本地判定，实际伤害以服务器最终判定为准。

### ShootData：0x0207

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `bullet_type` | uint8 | 0 | 弹丸类型，1 为 17mm，2 为 42mm |
| `shooter_number` | uint8 | 1 | 发射机构 ID，1 为 17mm，3 为 42mm，2 为保留值 |
| `launching_frequency` | uint8 | 2 | 弹丸射频，单位 Hz |
| `initial_speed` | float32 | 3-6 | 实际弹丸初速度，单位 m/s |

常量 `BULLET_17MM=1`、`BULLET_42MM=2`、`SHOOTER_17MM=1`、`SHOOTER_42MM=3` 对应表 1-17。此消息是已经发射的事件，不是视觉开火条件或射击请求。

### ProjectileAllowance：0x0208

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `projectile_allowance_17mm` | uint16 | 0-1 | 本机 17mm 允许发弹量 |
| `projectile_allowance_42mm` | uint16 | 2-3 | 本机 42mm 允许发弹量 |
| `remaining_gold_coin` | uint16 | 4-5 | 剩余金币数 |
| `projectile_allowance_fortress` | uint16 | 6-7 | 堡垒储备允许发弹量，与是否实际激活堡垒无关 |

允许发弹量不等于弹仓实际余弹；完整保留字段不代表 RMUL 哨兵获得补弹或堡垒机制。

### RfidStatus：0x0209

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `rfid_status` | uint32 | 0-3 | 官方 RFID 位掩码 1 |
| `rfid_status_2` | uint16 | 4-5 | 官方 RFID 位掩码 2 |

RMUL 重点位在 `rfid_status` 中：bit 0 己方补给区，bit 11 R 高地，bit 12 B 高地，bit 13 中央控制区。值 1 表示本机检测到对应卡，不能表示该区已归己方控制。

两个位掩码完整保留其余官方位；其他区域含义按表 1-19 查阅，不能把其他赛项的地形位直接映射为 RMUL 同名地形。所有 RFID 卡仅在赛内生效，赛外即使检测到卡，对应值也为 0。

### GroundRobotPosition：0x020B

| ROS 字段 | 类型 | 协议位置 | 对应含义 |
| --- | --- | --- | --- |
| `heavyengineer_x` | float32 | 0-3 | 己方重装位置 x，沿用官方字段名 |
| `heavyengineer_y` | float32 | 4-7 | 己方重装位置 y |
| `standard_3_x` | float32 | 16-19 | 己方 3 号步兵位置 x |
| `standard_3_y` | float32 | 20-23 | 己方 3 号步兵位置 y |
| `standard_4_x` | float32 | 24-27 | 己方 4 号步兵位置 x |
| `standard_4_y` | float32 | 28-31 | 己方 4 号步兵位置 y |

单位均为 m；字节 8-15、32-39 的保留项省略。表 1-21 将红方补给站附近围挡交点定义为原点，长边向蓝方为 X 正方向，短边向红方停机坪为 Y 正方向；实际场地适用性与本机 map 坐标对齐需联调确认。

这里是己方位置而不是敌方位置。无定位或未上场机器人坐标不得直接当有效目标；不能用坐标是否恰好为零来替代完整有效性判断。

## 本次没有接入的接口

- `0x020D`：保留此前结论，含多种 RMUL 未提供对应机制的状态；本次不创建消息，也不接入姿态、买血或付费复活策略。
- `0x0105`、`0x020A`、`0x020C`、`0x020E`、`0x0A01-0x0A06`：飞镖或雷达相关，本次不作为 RMUL 哨兵基础接口。
- `0x0301`、`0x0303`、`0x0311` 等：方向、子内容、人工干预及规则授权需另外设计，不默认作为自主哨兵输入。
- 视觉有效目标、开火条件、自身定位和决策状态不是从以上裁判字段凭空得到的，本次不虚构这些字段。
- 导航继续复用 `nav2_msgs/action/NavigateToPose`，名称 `navigate_to_pose`；不复制标准 Action 定义，也未新增客户端。

## 使用边界

现在可以据此继续编写测试发布端和决策订阅接口，但实际使用前仍需获得构建许可、生成消息类型。收到消息不代表所有字段在当前赛项有效；事件类输入和周期状态输入也需要分别处理，不能对每次状态重发重复执行事件动作。
