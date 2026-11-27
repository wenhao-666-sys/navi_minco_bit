# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-18，0x0208，第 17 页。
# 服务器 → 己方重装、步兵、哨兵，10Hz；完整业务字段。
# 允许发弹量不等于弹仓实际余弹；保留 42mm、堡垒字段不代表 RMUL 哨兵适用对应机制。

uint16 projectile_allowance_17mm     # 字节 0-1；本机器人 17mm 允许发弹量
uint16 projectile_allowance_42mm     # 字节 2-3；本机器人 42mm 允许发弹量
uint16 remaining_gold_coin          # 字节 4-5；剩余金币数量
uint16 projectile_allowance_fortress # 字节 6-7；堡垒储备允许发弹量，与是否实际激活堡垒无关
