# 首选实车版本：稳定运行版本（to do）

当前首选实车启动目录为 `/home/robomaster/2027-sentry-navi_baseline_2314d3e`，基于 `2314d3e` 加本机临时修正。原仓库 `navi_develop` 仍在 `95f0d8c`，包含未提交动态开发改动；原开发工作区没有切换分支或被覆盖；独立旧版以 stable_real_20261206 保存。

此处“稳定运行版本”是用户指定的使用基线名称，不等于所有避障和恢复工况已验收。

## 启动

终端A（若PTP已运行，不重复启动）：

```bash
sudo bash /home/robomaster/mid360-ptp/start.sh enp2s0
```

终端B（先停止旧导航，避免重复节点）：

```bash
bash ~/2027-sentry-navi/启动稳定导航.bash
```

入口清理旧overlay后加载独立旧版install，使用GICP、`~/maps/pcd_site_20261205_152421_range10/map.yaml`、`/dev/ttyNAVI0`。启动后用RViz设置真实初始位姿，等待定位确认。目录内的旧 `start_real_baseline.bash` 仍可使用。

## 本基线包含

- 2314d3e旧版导航，未合入原工程后续动态预测开发链路。
- ≤25cm薄表面柱临时按障碍物处理。
- ROGMap扫描下界-0.28m，与名义离地10cm障碍带对齐，不能承诺识别5cm物体。
- body自体过滤x/y±0.50m、z[-0.35,1.20]m。
- Foxglove XYZ/Wz对比布局。

## 待办

1. 小障碍物避障：低矮/稀疏目标及近场真障碍现场回归，不能只凭参数判定完成。
2. 脱困逻辑：同目标刷新重置恢复计数、Nav2超时取消后FSM仍发参考等问题尚未修复。
3. 扫描模式导航运行：任务描述按用户原文记录，尚未实施或验收。

## 回溯

源码与差异检查点：`/home/robomaster/navi_rollbacks/stable_20261206`。用户要求的提交说明原文在该目录 `COMMIT_MESSAGE.txt`。

用户后续明确授权直接Git提交，覆盖此前AGENTS.md §0.1对本次提交的限制。本稳定版本提交在 stable_real_20261206，基于2314d3e；独立旧版目录已建立Git关联，原开发工作区仍保留navi_develop及其未提交改动。仅本地保存，没有推送远端。不要将原开发目录全部修改混入稳定分支。

检查点采用“2314d3e完整归档＋本版增量覆盖归档＋全文件哈希清单”，减少重复磁盘占用。只保存源代码/配置/本地必需运行库，不复制build/install/log、录包和地图；外部地图与依赖路径另在说明中记录。恢复后需要重新构建，不使用来自其他版本的install。
