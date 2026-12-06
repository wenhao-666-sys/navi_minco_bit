# Foxglove XYZ / Wz 速度对比

导入 `foxglove_velocity_xyz.json`（Foxglove 布局菜单 → Import from file）。布局和图例均明确标注轴名：

| 位置 | 数据 | 单位 |
| --- | --- | --- |
| 左上 | X线速度 | m/s |
| 右上 | Y线速度 | m/s |
| 左下 | Z竖直线速度 | m/s |
| 右下 | 绕Z轴角速度 Wz | rad/s |

蓝色为 /cmd_vel_mpc 导航指令，橙色为 /nav/serial/send 串口实际写入值，绿色为 /cmd_vel_real 电控上报值。Z线速度没有串口字段，因此不画橙线；目前控制器/串口反馈均未赋值 linear.z，预计蓝绿为零，不能把这两条零线当成Z向测速结果。底盘平面运动主要观察X、Y、Wz。

全部使用消息接收时间，窗口20秒、时间轴同步，可用于在线和离线包。归零/断流请结合消息时间检查，不以连接线代替持续收到的命令。电控反馈本身无采样时间戳，曲线时间差包含通信与ROS调度时间，不能等同于底盘内部响应延迟。

该布局直接比较现有数值，不进行坐标转换；只有电控反馈与导航指令采用相同坐标约定时，X/Y逐轴差值才可解释为跟踪误差。Twist自身没有header/frame_id，布局不能校验坐标系。

当前已有foxglove_bridge占用8765端口时，直接连接 ws://127.0.0.1:8765，不重复启动桥接。需要启动时，在导航工作区source后执行：

```bash
ros2 launch foxglove_bridge foxglove_bridge_launch.xml port:=8765
```

离线比较至少录制 /cmd_vel_mpc /nav/serial/send /cmd_vel_real。只有话题被录制/发布时对应曲线才有数据。该布局不依赖big_yaw，避免原录包无接收话题时出现无关报错。

官方说明：https://docs.foxglove.dev/docs/visualization/layouts 、https://docs.foxglove.dev/docs/visualization/panels/plot
