# 低障碍投影扫描带修正记录

## User Intent

用户反馈薄表面改为障碍后，低矮障碍仍未在ROGMap明显成为障碍。要求继续排查当前旧版链路。

## Scope

仅修改独立2314d3e旧版sentry1.yaml的投影扫描下界，先与现有二维扫描的离地10cm障碍带对齐。用户未给出需要识别的最低高度，不擅自承诺5cm障碍可检出。

## Out of Scope

不动原工程业务文件，不改变此前薄表面障碍分类，不修改自体过滤、Point-LIO降采样、分辨率、hit/miss/decay、QoS、定时器、地图文件、控制器或launch组合；不启动/重启实车，不执行Git写操作。

## Explorer Findings

### Files inspected

独立旧版sentry1.yaml、dual_lidar_mapping.yaml、navigation2.launch.py、mid360.yaml、Point-LIO TF发布、projection_layer.cpp、ROGMap扫描和SlidingMap索引转换、近期launch日志及临时参数文件。

### Active logic path

/cloud_registered_full→自体过滤→/cloud_registered_filtered→3D占据地图→扫描Z区间→薄表面OCCUPIED→二维mask/ESDF。ROGMap扫描坐标为camera_init绝对Z；scan转换器的obstacle_min_height仅供/scan使用，不自动改ROGMap扫描范围。

### Data flow

上一遍保留的实际启动参数/tmp/tmphyqled4h仍为scan_z_min_abs=-0.20。按照固定外参及安装高度计算，名义IMU距地0.3771139318802148m，平地启动时地面约z=-0.3771m。原下界相当于离地17.7cm，10/15cm顶部点不进入投影。5cm栅格使用floor(pos/res)，改变下界为-0.28后首扫描层索引由-4变-6；有效体素范围从-0.30起，名义10/15cm顶部点进入，地面和5cm顶部仍不进入。

### Risk notes

目前未发现导航/PTP运行，不能现场订阅确认物体在哪层丢失。本结论是已确认的配置限制，不是已证明该具体物体的唯一根因。实际地面高度受标定、初始化位置、地面平整度、里程计Z漂移影响。降低扫描带会增加地面噪声进入概率；本次没有切到地面层，也未缩小自体过滤。体素量化导致不能将10cm视作严格检测阈值，是否被占据还取决于命中、观测数量、遮挡与实际点数。5cm及以下不在本次承诺范围。

### Recommended modification boundary

仅降低既有扫描下界，不改整个地面分类框架或全部薄表面策略。若目标实高≥10cm仍丢失，需要实际云与TF确认，不盲目继续调低。

## Modifier Changes

### Files changed

- src/navigation/navi2_bringup/params/sentry1.yaml
- 本记录。

### Key changes

projection.scan_z_min_abs: -0.20 → -0.28，并增加平地/安装高度/10cm扫描目标及量化说明。保留此前薄表面作为障碍的源码修改。修改前配置、精确diff和检查产物在/home/robomaster/navi_rollbacks/20261206_low_obstacle_projection。

### Behavior preserved

YAML解析后比较，仅上述单一数值变化。其余高度上界、分类、先验、过滤器、控制器等全部相同。install中的sentry1.yaml为源文件软链接，读取内容一致；无需构建。原仓库和其他版本未改。

### Behavior intentionally adjusted

名义平地时，过去未纳入投影的10～15cm顶部点所在体素可参与障碍投影，不表示每个低物体均已得到足够观测并识别。

### Notes

未执行构建：本次仅YAML配置，已确认现有安装软链接同步，重启读取新值即可；不触发编译。此前用户对旧版构建与软件检查已授权，本次无需重复构建。

## Auditor Review

### Checks performed

- [x] 实际历史启动临时参数与源码默认路径检查。
- [x] YAML语法和语义diff，仅scan_z_min_abs变化。
- [x] 安装软链接内容与源配置一致。
- [x] 使用未修改launch源码中实际navigation_params赋值AST，运行RewrittenYaml，生成effective_navigation.yaml；新下界及当前先验地图路径均正确。
- [x] 按实际floor索引公式检查地面、2/5/10/15/20/25/30cm名义高度，10～30cm进入、地面不进入。
- [x] 启动脚本--show-args通过，未启动节点。
- [ ] 当前物体实高、距离和实际点云/TF现场复测。

### Issues found

原配置确实排除低于约17.7cm的连续高度区域，二维scan的10cm配置并不传递给ROGMap。修正后仍未覆盖5cm，且没有现场数据证明用户具体漏检已消除。

### Final result

PASS（配置与启动参数检查）；现场低障碍识别效果待验证，不能声称完整实车验收通过。
