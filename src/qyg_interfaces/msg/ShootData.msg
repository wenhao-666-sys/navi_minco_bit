# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-17，0x0207，第 16-17 页。
# 主控模块 → 对应机器人；实际弹丸发射后发送，不表示视觉允许开火。
uint8 BULLET_17MM=1
uint8 BULLET_42MM=2
uint8 SHOOTER_17MM=1
uint8 SHOOTER_42MM=3

uint8 bullet_type          # 字节 0；1 为 17mm，2 为 42mm
uint8 shooter_number       # 字节 1；1 为 17mm 发射机构，3 为 42mm，2 为保留值
uint8 launching_frequency  # 字节 2；弹丸射频，单位 Hz
float32 initial_speed      # 字节 3-6；实际弹丸初速度，单位 m/s
