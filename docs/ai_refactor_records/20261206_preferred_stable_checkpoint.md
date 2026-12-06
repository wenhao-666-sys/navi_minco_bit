# 首选实车基线与待办存档记录

## User Intent

用户要求将当前版本设为优先使用的稳定版本，并以“稳定运行版本（to do）：1小障碍物避障      2脱困逻辑       3（扫描模式导航运行”作为提交说明保存。

## Scope

明确当前实车基线目录、提供原仓库可发现的首选启动入口、保存源码差异与可回溯哈希、原文提交说明和待办。

## Out of Scope

按用户AGENTS.md第0.1节不执行任何Git索引/历史/分支/远端写操作。不覆盖原工程动态开发版本，不重新构建，不启动或重启实车，不实施脱困或扫描模式功能。

## Explorer Findings

### Files inspected

原仓库只读git status、独立旧版启动脚本/运行库/源码和已有低障碍、自体过滤、脱困诊断记录、磁盘可用空间、Git忽略规则。

### Active logic path

原工程新增“启动稳定导航.bash”明确委托独立2314d3e目录的start_real_baseline.bash，由后者清理overlay后加载旧版install，继续使用GICP、当前地图和ttyNAVI0。该入口为首选使用约定；没有改变ROS package解析默认值或系统自启动。

### Data flow

稳定版本=2314d3e基础源码＋薄表面障碍临时分类＋scan_z_min_abs=-0.28＋body外扩过滤＋Foxglove布局。增量源码归档、完整文件SHA256清单及原始提交说明存于/home/robomaster/navi_rollbacks/stable_20261206。

### Risk notes

“稳定”是用户指定基线标签，三项TODO尚未完成。原仓库HEAD仍95f0d8c，未提交动态代码保留，独立旧版没有.git，不能把原工程全部提交当成该旧版存档。磁盘再次100%，在/dev/shm无损压缩Agent生成的2314d3e.tar，解压前后SHA256一致后用.tar.gz替代，原始内容未丢失；未删除地图或录包。增量检查点避免重复复制约396MB源码。

### Recommended modification boundary

仅增加入口与版本说明，保留原业务代码与启动脚本，不擅自切换Git分支。

## Modifier Changes

### Files changed

原工程：启动稳定导航.bash、stable_version.json、STABLE_VERSION.md、本记录。
独立旧版：stable_version.json、STABLE_VERSION.md、本记录。外部新增源码检查点。

### Key changes

首选入口转发用户额外launch参数，不自动启动。JSON明确工作目录、基础提交、TODO和git_commit_created=false。COMMIT_MESSAGE.txt逐字保存用户提供的原文，不把未完成工作写成已通过。

### Behavior preserved

原有业务源码、参数、安全检查、运行进程、Git分支/索引/历史均保持。此前低障碍/过滤改动作为基线的一部分保存。

### Behavior intentionally adjusted

新增首选实车入口与可回溯约定，后续默认推荐此稳定目录，不使用原开发工程install。

### Notes

未执行构建：此任务只保存入口与版本材料，无需编译。AGENTS.md禁止未经授权构建；已授权的旧版构建结果不冒充本次重新构建。

## Auditor Review

### Checks performed

- [x] 首选入口bash -n与--show-args通过，未实际启动节点。
- [x] 当前真实源码与基础提交逐文件哈希比较，增量和删除清单保存。
- [x] 基础归档＋增量覆盖重建逐文件哈希验证，不依赖原目录状态。
- [x] 原文提交说明与三项TODO完整保存。
- [x] 没有Git写操作、无提交号，无未通过功能被标记完成。
- [x] 入口和版本说明JSON一致性检查。

### Issues found

AGENTS.md明确禁止Agent提交，故未执行用户要求中的Git提交部分，已在交付中说明。工作区材料和源码检查点完成；三项功能TODO未解决。

### Final result

PASS（首选入口与源码检查点完整性）；Git提交未执行，三项功能TODO仍待完成。
