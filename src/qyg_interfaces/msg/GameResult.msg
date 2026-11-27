# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-7，0x0002，第 8 页。
# 服务器 → 全体机器人；比赛结束触发发送。
uint8 DRAW=0
uint8 RED_WIN=1
uint8 BLUE_WIN=2

uint8 winner # 字节 0；0 平局，1 红方胜利，2 蓝方胜利
