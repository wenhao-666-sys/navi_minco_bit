# ROGMap 阶段版本的结果摘要

本目录保存2026-12-03第二轮优化的原始JSON摘要副本，供异机回溯。完整状态与待办见[版本记录](../20261203_rogmap_version_checkpoint.md)。

- benchmark_summary.json：新旧同输入负载六次状态一致，串行各两次合并，均值127.09→92.21ms。
- rogmap_dense_optimization_simulation_summary.json：本轮227行完整仿真耗时；均值128.11ms，p95 181.05ms。
- rogmap_optimization_simulation_summary.json：前轮参考，独立闭环，不能作严格同输入比较。
- simulation_commands/driver/evaluation.json：隔离仿真的实际命令、到达回执及碰撞/速度/ID评价。
- after_sha256.json：第二轮验证时的源码哈希；test_exit_codes.json为相关回归退出码。
- cleanup.json：该次domain220所属进程清理检查。
- evidence_sha256.json：本机原始日志哈希，日志本身未全部上传。
- SHA256SUMS.json：本目录其余JSON文件的SHA256，便于检查字节一致性。

本机完整证据原路径：/home/robomaster/dynamic_obstacle_results/20261203/rogmap_dense_optimization。摘要不替代完整原始数据，也不证明动态避障已经通过；本轮仍有4次几何接触和17次ID切换。
