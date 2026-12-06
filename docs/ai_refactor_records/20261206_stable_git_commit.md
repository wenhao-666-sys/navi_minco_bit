# 稳定运行版本Git提交记录

## User Intent

用户要求将当前实车版本作为首选基线，提交说明原文为“稳定运行版本（to do）：1小障碍物避障      2脱困逻辑       3（扫描模式导航运行”。用户随后明确“允许直接进行git提交和保存”，并再次要求“执行git提交”，覆盖此前用户AGENTS.md对本次Git提交的禁止。仅本地提交，不推送。

## Scope

保存当前独立2314d3e实车版本的3项业务文件差异、启动入口、Foxglove面板、版本说明、改造记录和三项TODO。原仓库增加可访问的同名稳定分支，不切换navi_develop，不纳入其未提交改动。

## Out of Scope

不实施脱困/小障碍/扫描模式的后续功能，不把TODO标记完成，不构建、不启动或重启实车，不推送、不覆盖开发工作区，不提交build/install/log、录包、地图或运行库二进制。

## Explorer Findings

### Files inspected

原仓库git status/branch/hooks、独立旧版源码与2314d3e差异、稳定元数据/启动入口、外部检查点哈希和先前构建/软件验证记录。

### Active logic path

首选实车目录为/home/robomaster/2027-sentry-navi_baseline_2314d3e。根目录启动稳定导航.bash转发到该目录start_real_baseline.bash；后者隔离overlay，使用旧版install。小障碍扫描带、薄表面障碍分类和外扩自体框是仅有的业务差异。

### Data flow

独立旧版建立Git仓库，复用原仓库object库以避免复制历史，不覆盖现有工作树；在2314d3e上建立stable_real_20261206。提交后将该分支本地导入原仓库，原navi_develop的HEAD和未提交业务文件不变。额外保存稳定分支增量bundle，前置提交2314d3e在原仓库可达。

### Risk notes

稳定是用户指定的基线名称，三项TODO未完成。独立旧版object alternates依赖原仓库；原仓库随后导入稳定分支保存完整可达历史，外部bundle另保存新增提交。私有rclcpp二进制按原约定不进Git；新机器需按runtime/README重建，已有源码检查点另保留本机匹配二进制。

### Recommended modification boundary

只提交稳定工作树明确清单，不在动态开发目录执行git add -A。

## Modifier Changes

### Files changed

业务文件：navigation2.launch.py、sentry1.yaml、projection_layer.cpp。其余为启动脚本、Foxglove JSON/说明、STABLE_VERSION.md、stable_version.json，以及对应20261205/20261206改造/诊断记录。精确列表由本提交git show --stat给出。

### Key changes

保存低障碍扫描下界-0.28、薄表面OCCUPIED、自体过滤XY±0.50/Z[-0.35,1.20]、首选入口和XYZ/Wz布局。提交原文逐字从COMMIT_MESSAGE.txt读取，不自动修改用户标点。

### Behavior preserved

此次仅保存已有源码，不改规划、感知、控制、通信行为。原开发工作区保留；不触发实车动作。

### Behavior intentionally adjusted

建立可回溯稳定分支和本地提交，使当前实际版本可从Git恢复；没有远端更新。

### Notes

未执行构建：本次仅版本保存，无需编译。已有两包构建、12项分类检查、8项过滤回归和边界检查的范围详见关联记录，不冒充本次新运行。Git提交前检查精确暂存范围、diff --check、JSON、shell和launch语法；不运行用户未授权的构建hooks。

## Auditor Review

### Checks performed

- [x] 用户本次明确Git授权核对。
- [x] 三项业务差异及文档/启动清单检查。
- [x] 暂存diff --check、JSON/shell/Python语法检查。
- [x] 原navi_develop HEAD/索引及业务文件保持；未混入动态开发改动。
- [x] 本地分支导入、提交父节点、原文说明、bundle恢复引用核对。

### Issues found

功能TODO仍未完成，提交不是完整实车验收结论。此前磁盘满已清理，当前可用空间约40GB。

### Final result

PASS（本地稳定版本保存）；最终提交号及核对回执保存在/home/robomaster/navi_rollbacks/stable_20261206/git_commit_receipt.json。未推送远端。
