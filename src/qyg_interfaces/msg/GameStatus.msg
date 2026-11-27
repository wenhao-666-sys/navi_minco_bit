# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-6，0x0001，第 7-8 页。
# 完整保留该命令已定义的业务字段；这是解码后的 ROS 消息，不是官方串口帧布局。

# 比赛阶段编码，对应数据段字节 0 的 bit 4-7。
uint8 NOT_STARTED=0     # 未开始比赛
uint8 PREPARATION=1     # 准备阶段
uint8 SELF_CHECK=2      # 十五秒裁判系统自检阶段
uint8 COUNTDOWN=3       # 五秒倒计时
uint8 RUNNING=4         # 比赛中
uint8 SETTLEMENT=5      # 比赛结算中

uint8 game_type         # 字节 0，bit 0-3；4 为 RMUL 3V3，5 为 RMUL 步兵对抗
uint8 game_progress     # 字节 0，bit 4-7；取值含义见上述阶段常量
uint16 stage_remain_time # 字节 1-2；当前阶段剩余时间，单位：秒
uint64 sync_time_stamp   # 字节 3-10；对应 SyncTimeStamp，UNIX 时间，正确连接裁判系统 NTP 服务器后生效
