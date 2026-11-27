# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-12，0x0201，第 13-14 页。
# 完整保留该命令已定义的业务字段；电源输出位解码为 bool，非实际执行动作的完成状态。
# 这是解码后的 ROS 消息，不是官方串口帧布局。

uint8 robot_id                # 字节 0；本机器人 ID
uint8 robot_level             # 字节 1；机器人等级
uint16 current_hp             # 字节 2-3；机器人当前血量，对应 current_HP
uint16 maximum_hp             # 字节 4-5；机器人血量上限，对应 maximum_HP

uint16 shooter_barrel_cooling_value # 字节 6-7；机器人射击热量每秒冷却值
uint16 shooter_barrel_heat_limit    # 字节 8-9；机器人射击热量上限
uint16 chassis_power_limit         # 字节 10-11；机器人底盘功率上限
float32 bullet_speed_limit         # 字节 12-15；机器人射击初速度上限

bool chassis_power_enabled    # 字节 16，bit 1；false 无输出，true 为 chassis 口 24V 输出
bool gimbal_power_enabled     # 字节 16，bit 0；false 无输出，true 为 gimbal 口 24V 输出
bool shooter_power_enabled    # 字节 16，bit 2；false 无输出，true 为 shooter 口 24V 输出
