# Foxglove XYZ 与 Wz 速度对比面板改造记录

## User Intent

用户要求编写Foxglove面板比较XYZ速度，沿用近期偏好：每次更新提供导航启动命令。当前使用独立2314d3e旧版导航。

## Scope

新增可导入布局和说明，原工程与旧版目录各保存一份。仅可视化配置，无运行源码改动。

## Out of Scope

不修改控制器/串口/导航算法、topic、frame、QoS或timer；不计算未经坐标系/采样时间确认的跟踪误差，不构建，不更换当前运行进程，不发送速度或目标。

## Explorer Findings

### Files inspected

nav_serial_driver/config/foxglove_velocity.json/.yaml、SerialSendData/ReceiveData.msg、nav_serial_node.cpp、旧版minco_mpc_controller.cpp，以及实际stop_check_20261205_171713录包消息。Foxglove官方Layouts和Plot文档用于核对导入入口及接收时间同步。

### Active logic path

/cmd_vel_mpc为Twist，/nav/serial/send为SerialSendData，/cmd_vel_real为Twist。串口只包含linear_x/linear_y/angular_z；当前控制器和反馈映射不赋值linear.z，故其零值不表示真实Z方向测速。

### Data flow

蓝=导航指令，橙=主机UART写入成功观测，绿=电控上报。X/Y/Wz各三线；Z线速度两线，无伪造串口Z值。所有曲线receiveTime，20秒跟随窗口、同步时间轴。面板不做坐标转换，反馈和指令坐标约定一致才可直接解释逐轴偏差。

### Risk notes

Twist无header/frame_id，电控无原始采样时间；曲线差异包含通信/调度因素，不能声明精确内部控制延迟。UI未实际导入目视验收，JSON/消息字段和录包可读性已验证。

### Recommended modification boundary

独立新增布局，保留原布局和全部运行行为。

## Modifier Changes

### Files changed

两工作区均新增：
- src/navigation/nav_serial_driver/config/foxglove_velocity_xyz.json
- src/navigation/nav_serial_driver/config/foxglove_velocity_xyz.md
- docs/ai_refactor_records/20261205_foxglove_xyz_velocity_layout.md

### Key changes

四格：左上X、右上Y、左下Z线速度、右下Wz角速度。标题与每条图例均带轴名、单位和来源，即使Foxglove不显示自定义标题也能识别。去掉对该新布局无关的big_yaw依赖，原布局保持。

### Behavior preserved

节点、消息、时间戳、旧版业务源码、原有布局均不变；当前foxglove_bridge已运行8765端口，可直接连接，不启动重复桥接。

### Behavior intentionally adjusted

新增可选的速度对比显示，供用户手动导入。

### Notes

未执行构建：AGENTS.md 禁止在未获用户明确许可前运行构建命令。本次为独立JSON/Markdown文件，导入无需构建或重启导航。

## Auditor Review

### Checks performed

- [x] 消息定义与发布源码检查。
- [x] 4面板、11条数值字段、布局引用及图例轴名检查。
- [x] 实际录包3个话题反序列化，全部曲线字段可读。
- [x] JSON语法和两工作区文件一致性检查。
- [x] 无业务源码、节点、通信和Git写操作。
- [ ] Foxglove UI实际导入预览（用户操作）。

### Issues found

串口不存在Z线速度，布局明确不显示该曲线；不把Z线速度与Wz角速度混称。当前接口下Z零值是未赋值结果。面板可用性仍需用户导入查看，未宣称UI实测。

### Final result

PASS（配置与真实消息字段验证）；未执行Foxglove UI导入测试。
