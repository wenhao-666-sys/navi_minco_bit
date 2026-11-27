# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-16，0x0206，第 15-16 页。
# 主控模块 → 对应机器人；伤害发生后发送。两个半字节分别解码为 uint8。
# 裁判系统本地即时判定事件，实际是否造成伤害以服务器最终判定为准。
# 命中坐标属于装甲检测面：左下角为原点，向右为 x 正方向，向上为 y 正方向。
uint8 BULLET_HIT=0
uint8 ARMOR_OFFLINE=1
uint8 CAPACITOR_MODULE_OFFLINE=2
uint8 COLLISION=5

uint8 armor_id             # 字节 0，bit 0-3；装甲或测速模块 ID；其他原因扣血时为 0
uint8 hp_deduction_reason  # 字节 0，bit 4-7；血量变化类型，编码见上述常量
uint16 hit_sequence        # 字节 1-2；每发命中递增的事件序号
int16 hit_position_x       # 字节 3-4；装甲表面命中位置 x，单位 mm，不是敌人地图坐标
int16 hit_position_y       # 字节 5-6；装甲表面命中位置 y，单位 mm
