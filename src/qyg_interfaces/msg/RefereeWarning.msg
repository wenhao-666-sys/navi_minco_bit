# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-10，0x0104，第 12 页。
# 服务器 → 被判罚方全体机器人；判罚时触发，其余时间 1Hz。
# 表达最近一次己方判罚，不应把每次重发视为一次新判罚。
uint8 BOTH_YELLOW=1
uint8 YELLOW=2
uint8 RED=3
uint8 LOSS=4

uint8 level               # 字节 0；判罚等级，编码见上述常量
uint8 offending_robot_id  # 字节 1；违规机器人 ID；判负或双方黄牌时为 0
uint8 count               # 字节 2；对应机器人、对应等级的违规次数，开局默认为 0
