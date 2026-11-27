# 来源：2027 高校系列赛通信协议 V1.0.0，表 1-8，0x0003，第 8-9 页。
# 服务器 → 全体机器人，3Hz；完整业务字段，省略字节 2-3 的保留位。
# 未上场或被罚下的机器人血量也为 0；不包含敌方各机器人的血量。
# 前哨、基地字段按赛项适用性使用；R/B 为固定场地区域，不等于己方/对方。

uint16 ally_1_robot_hp    # 字节 0-1；己方 1 号重装血量
uint16 ally_3_robot_hp    # 字节 4-5；己方 3 号步兵血量
uint16 ally_4_robot_hp    # 字节 6-7；己方 4 号步兵血量
int16 damage_difference  # 字节 8-9；己方全队总伤害减对方全队总伤害，保留有符号类型
uint16 ally_7_robot_hp    # 字节 10-11；己方 7 号哨兵血量
uint16 outpost_r_hp       # 字节 12-13；R 前哨血量
uint16 ally_base_hp       # 字节 14-15；己方基地血量
uint16 outpost_b_hp       # 字节 16-17；B 前哨血量
uint16 enemy_base_hp      # 字节 18-19；对方基地血量
uint16 ally_control_degree  # 字节 20-21；己方累计控制度，保留官方命名含义
uint16 enemy_control_degree # 字节 22-23；对方累计控制度
