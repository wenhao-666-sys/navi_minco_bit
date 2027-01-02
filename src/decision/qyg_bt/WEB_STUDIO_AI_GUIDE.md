# QYG Decision Studio — AI Agent 技术理解与维护指南

本文档面向后续接手开发、代码审查、排错或扩展的 AI Agent（Codex / Claude / Antigravity 等），提供 **QYG Decision Studio Web 工作台** 的准确架构全景、接口契约、核心不变量、测试保护点及修改红线。

> 阅读与修改仓库前，必须同时遵守仓库根目录 [AGENTS.md](../../../AGENTS.md)（特别是**禁止未经许可编译构建**、**禁止 Git 提交/写操作**、**禁止 writingplans**）。

---

## 1. 当前实现阶段与功能边界

### 实现范围与验证边界
- **第一轮（可视化行为树编辑器，18/18 验收通过）**：画布渲染、节点库、组合模板（从真实 XML 派生）、真实 HTML5 拖拽与槽位排序、节点属性/黑板绑定、严格 XML 双向解析与序列化、语义校验、撤销/重做、草稿与紧急 JSON 备份、最终导出一致性核验。
- **第二轮（决策开发与部署工具）**。Python 和 Node 测试覆盖前端、后端和模拟工具协议。C++ 构建、GTest、实际工厂加载及 Nav2 联调须分别验证。
  - 2.1 C++ 节点模型共享注册表（`node_registry.cpp`，适配本机 **BehaviorTree.CPP v3.8.7**）与 Web 模型同步对比；
  - 2.2 可视化 YAML 参数配置（严格多节点/类型解析、旧场地中心/补给独立确认、Center 模式 `input_source` 统一约束）；
  - 2.3 CSV 巡逻路线编辑器（严格 10 列格式、非平面四元数高精度保留、`NaN/null/0` 严格区分、二维直线预览）；
  - 2.4 决策工程管理（v1/v2 `.qygbt.json` 兼容、共享导出脱敏本机路径、编辑中/已导出/ROS 运行中三态区分）；
  - 2.5 `center.launch.py` / `pvp.launch.py` 增加可选 `tree_xml` 参数（文件缺失报错、不静默回退），Web 按 `has_patrol` 而非文件名判断任务类型；
  - 2.6 离线 C++ 验证工具 `qyg_bt_tool`（零 tick、零 ROS 初始化、零控制指令）+ Python 后端严格协议校验 + 前端 7 级验证 / 5 态就绪 / 双签名失效机制。
- **UI 精简与预览风格视觉升级**：单行 52px 三栏居中顶栏、三大一级工作空间（`设计` / `配置` / `调试`）、`100dvh` 无整页滚动画布、悬浮画布操作胶囊、Groot2×Apple 横向分栏节点卡片与圆形 SVG 端口锚点、配置页悬浮胶囊导航+白底圆角卡片、全宽 32px 底部状态栏、右侧 4 节紧凑「导出与部署」抽屉、浅/深色双主题、零外部 CDN。

### 明确尚未实现（严禁伪造或宣称已实现）
- **第三轮（未开发）**：真实 C++ 逐节点实时执行遥测（`RUNNING/SUCCESS/FAILURE` 状态流）。严禁把 `/qyg/decision/status` 摘要伪造成逐节点高亮。
- **第四轮（未开发）**：自动化场景测试卡、比赛回放与 RViz/真实地图交互选点。
- **运行中热切换行为树 / 动态修改实车参数**：明确禁止，所有变更均走导出副本 + 重启 `ros2 launch`。
- **`NeedsSupply` 阈值参数化**：`<100` 进入、`>300` 退出当前仍是 C++ 硬编码，Web 仅只读展示。

---

## 2. 总体架构与数据流

```text
Browser (Vanilla HTML/CSS/ES6, 零构建、零 CDN、可完全离线)
 ├── index.html + style.css + app.js           (顶栏、启动页、三工作空间路由、Debug 实时监控与 500ms 轮询)
 ├── bt_studio_model.js                        (节点目录、黑板契约、树操作纯函数、有序树布局 computeTreeLayout)
 ├── bt_studio_xml.js                          (严格 XML 预检/解析/序列化、docsEquivalent、compareDocs)
 ├── bt_studio_validator.js                    (静态结构/端口/黑板/公共门控/PatrolPoints 校验器)
 ├── bt_studio_params.js                       (ROS 2 YAML 严格解析/序列化/校验/差异 + 参数面板渲染)
 ├── bt_studio_csv.js                          (10 列巡逻 CSV 解析/序列化/校验/四元数 + 二维 SVG 与表格渲染)
 ├── bt_studio_project.js                      (v2 工程封包/脱敏/7 级完整性检查/5 态就绪/安全命令生成 + 部署抽屉)
 └── bt_studio.js + bt_studio.css              (Studio 主状态机、画布、节点库、属性/黑板、底部 Dock、草稿箱)
            │
            │ HTTP (127.0.0.1:2351, POST 需 X-QYG-Token)
            ▼
Python Backend (scripts/decision_web.py + scripts/studio_backend.py)
 ├── GET  /api/schema                         (消息定义、默认频率、页面令牌与启动配置)
 ├── GET  /api/state                          (决策反馈和测试发布状态，刷新 3 秒失联心跳)
 ├── POST /api/publish                        (模拟裁判与模拟视觉分别由 capabilities() 检查)
 ├── GET  /api/editor/templates/{center,pvp}   (固定白名单只读读取 tree/*.xml)
 ├── GET  /api/editor/configs/{center,pvp}     (固定白名单只读读取 config/*.yaml)
 ├── GET  /api/editor/csv/pvp                  (固定白名单只读读取 config/pvp_waypoints.csv)
 ├── GET  /api/editor/node-model               (优先执行 qyg_bt_tool --export-model-json，未构建回退源码静态提取)
 └── POST /api/editor/verify-cpp               (子进程调用 qyg_bt_tool --verify-xml，严格核验退出码与 JSON 契约)
            │
            ├── Subprocess (零 ROS、零 tick) ──► qyg_bt_tool (src/qyg_bt_tool.cpp + src/node_registry.cpp)
            └── ROS 2 Topics                ──► qyg_bt_node (src/bt_manager.cpp + src/node_registry.cpp)
```

---

## 3. 核心文件清单与职责

### 前端 (`src/decision/qyg_bt/web/`)
| 文件 | 职责 | 修改注意 |
|---|---|---|
| `index.html` | 页面骨架：精简星空启动页、52px 三栏顶栏、`<section id="btStudioRoot">`、`<section id="debugWorkspace">` | 保留 `#connection`、`#sourcePill`、`#topbarProjectBtn`、`#topbarCheckBtn`、`#openDeployDrawer`、`#globalPublishingBanner` 等 ID |
| `style.css` | 全局设计变量（浅/深色）、启动页、52px 顶栏、Debug 工作区样式 | 保持 100dvh 单屏无滚动、高对比度与 `.sr-only` |
| `app.js` | 500ms `/api/state` 轮询、3 工作空间切换、Debug 渲染、快捷裁判/血量/视觉发布、`window.QygWorkbench` | **严禁**在 `syncFieldsInPlace()`~`request()` 间出现未定义 `data`；必须保留 `f.has_patrol` 判断及**精确一次** `onWorkbenchState?.(data, true)` |
| `bt_studio_model.js` | 12 节点静态目录、黑板元数据、组合模板提取、树增删改移纯函数、`computeTreeLayout()`（`NODE_W=248`）、`compareWithCppManifest()` | 修改节点或布局尺寸时注意同步 SVG 锚点与 C++ 清单 |
| `bt_studio_xml.js` | 严格 XML 合法性预检（拒控制字符/缺空格/root 裸文本/DTD/实体注入）、双向解析序列化、`docsEquivalent()` | 保持未知节点只读原文保护与最终导出一致性 |
| `bt_studio_validator.js` | 公共门控顺序检查、`PatrolPoints` 三输出端口+`keep_running=false` 强制检查、视觉/补给优先级提醒 | 不得弱化错误级别或允许黑板绕过 `keep_running` |
| `bt_studio_params.js` | ROS 2 YAML 参数 schema、严格解析（多节点隔离/拒重复块与非法类型）、旧场地独立状态、参数 UI | `parseStrictFiniteNumber` 严禁把 `null`/`""` 转成 `0` |
| `bt_studio_csv.js` | 10 列 CSV 解析/序列化、Yaw↔四元数、非平面精度保留、`renderRouteSvg` 与航点表格 UI | `parseOptionalFiniteNumber` 严禁把 `null`/`""` 转成 `0` |
| `bt_studio_project.js` | 工程封包（`local_draft` vs `shared_export` 脱敏）、7 级完整性检查、双签名计算、安全启动命令生成、右侧抽屉 UI | 禁止导出含 `$HOME`/`~` 的 YAML 路径；禁止非法 slug/目录生成可复制命令 |
| `bt_studio.js` | `QygBtStudio` 主状态机、左侧节点库、画布与拖放、属性/黑板、底部 32px Dock、配置容器与抽屉托管 | `el()` 中 `draggable` 必须同时设 property 与 attribute；全局状态同步 `#topbarProjectName` / `#topbarCheckBadge` |
| `bt_studio.css` | IDE 全部局部样式（节点库、点阵画布、悬浮胶囊、Groot2×Apple 节点卡、配置白卡、32px 底栏、部署抽屉） | 保证 `1366×768` 下画布宽高均 ≥70% |

### 后端、C++、Launch 与测试
| 文件 | 职责 |
|---|---|
| `scripts/decision_web.py` | ROS 2 节点 `qyg_test_web` + `ThreadingHTTPServer`，静态白名单、令牌鉴权、真实裁判硬锁、3 秒失联停发 |
| `scripts/studio_backend.py` | 无 ROS 依赖的 Round-2 后端辅助：查找 `qyg_bt_tool`、源码静态清单回退、子进程调用与矛盾结果拦截 |
| `include/qyg_bt/node_registry.hpp`, `src/node_registry.cpp` | 运行时与离线工具共享的 C++ 节点注册、清单导出与离线验证核心（**严格针对 BT.CPP v3.8.7**） |
| `src/qyg_bt_tool.cpp` | 独立离线 CLI 支持 `--export-model-json`、`--export-model-xml` 和 `--verify-xml <path> [--csv <path>] [--map-frame <frame>]`。用 `-` 代替 XML 路径可从标准输入读取 |
| `launch/pvp.launch.py`, `launch/center.launch.py` | 支持可选 `tree_xml` 参数；`pvp` 支持 `input_source:=web\|referee`，`center` 固定为 `web` |
| `test/test_bt_studio.py`, `test/test_bt_studio_round2.py` | 12 项核心自动化单测（含 Node 模拟 DOM 回归、HTTP 路由安全、C++ 源码兼容性与子进程协议测试） |

---

## 4. HTTP API 契约（`decision_web.py`）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/` 及 `STATIC_ROUTES` 白名单文件 | 无 | 仅允许白名单内的静态文件，防目录穿越 |
| `GET` | `/api/schema` | 无 | 返回 14 类消息的字段与默认频率、当前服务实例的 `token`、`settings`、`ros_domain_id` |
| `GET` | `/api/state` | 无 | 返回最新 ROS 反馈、发布组状态、视觉状态、事件日志，同时刷新 `browser_seen` 心跳 |
| `GET` | `/api/editor/templates/{center,pvp}` | 无 | 只读返回包内 `tree/center.xml` 或 `tree/pvp.xml` |
| `GET` | `/api/editor/configs/{center,pvp}` | 无 | 只读返回包内 `config/center.yaml` 或 `config/pvp.yaml` |
| `GET` | `/api/editor/csv/pvp` | 无 | 只读返回包内 `config/pvp_waypoints.csv` |
| `GET` | `/api/editor/node-model` | 无 | 返回 C++ 节点清单；`verified_binary=true` 仅在执行真实编译后的 `qyg_bt_tool` 成功时为真 |
| `POST` | `/api/publish` | `X-QYG-Token` | `referee` 模式禁止模拟裁判发布。视觉发布独立检查，仅允许测试话题。新鲜决策反馈与配置冲突时锁定相应来源 |
| `POST` | `/api/editor/verify-cpp` | `X-QYG-Token` | 传入 `{xml, csv?, map_frame?}`，调用 `qyg_bt_tool` 做零 tick 工厂与 CSV 校验 |

### 联调与验收

- `TestPanel.snapshot()` 从决策反馈读取 `GameStatus` 和 `RobotStatus`。真实模式只显示这两类裁判数据。模拟模式可发送 14 类，当前两棵活动树只订阅其中两类。模拟视觉另走 `/qyg/input/vision_target`。
- `web/app.js` 的 `quickHp()` 读取 `/api/schema` 中的 `messages.RobotStatus.default_rate`。该值由 `scripts/decision_web.py` 的 `MESSAGES` 定义，当前为 10 Hz。预设和自定义血量共用这一路径。比赛快捷键为 1 Hz，仅发送 `GameStatus`。视觉测试为 20 Hz。手动消息表单仍使用用户指定的频率。
- `robot_timeout_sec` 默认为 1 秒。不要把血量快捷发送周期设成与超时窗口相同。测试时先启动血量周期发送，再模拟开赛。
- 加载工作区环境后用 `ros2 pkg executables qyg_bt` 检查工具是否已安装。若 `GET /api/editor/node-model` 返回 `verified_binary=false`，不能据此认定已加载实际工厂。即使清单同步成功，仍需对目标 XML 单独执行验证。
- 在工作区根目录运行下列命令前，先确认已获得执行工具的授权并已准备好实际点表。仓库默认 `pvp_waypoints.csv` 只有表头，不能用作成功解析的样例。

```bash
ros2 run qyg_bt qyg_bt_tool --verify-xml src/decision/qyg_bt/tree/pvp.xml \
  --csv /opt/qyg_projects/pvp_supply/pvp_supply_waypoints.csv --map-frame map
```

检查退出码为 0，`ok`、`xml_factory_ok`、`csv_checked`、`csv_ok` 均为 true，`ticked` 为 false。未提供 CSV 时，`csv_checked=false` 表示未验证点表。

---

## 5. 关键工程不变量（修改时绝不能打破）

1. **BehaviorTree.CPP v3.8.7 接口锁定**：
   - 宿主机同时装有 `behaviortree_cpp_v3 3.8.7` 与 `behaviortree_cpp 4.11.1`，本包严格依赖 **v3.8.7**。
   - `node_registry.cpp` 必须使用 `BT::VerifyXML(xml_text, node_types)`、`info.defaultValue()` 和 `BT::demangle(info.type())`；**严禁出现 v4 的 `defaultValueString()` 或 `typeName()`**（单测有源码正则断言）。
2. **数值严格性（P0-3）**：
   - 严禁使用 `Number(null)` / `Number('')` 把空值变成 `0`。缺失或非法数值在草稿与 JSON 往返后必须保持 `null`（触发校验错误、阻断 YAML/CSV 导出），而合法 `0` 必须保留为数字 `0`。
3. **手动 XML 保护与最终导出一致性**：
   - 底部 XML 文本框手改后设置 `xmlDirtyManual = true`，**绝不在 `input` 事件中自动解析回写画布**；导出/撤销/切换草稿前必须经 `guardManualXml()` 显式处理；紧急 JSON 备份必须保留未应用的 `xmlBuffer` 和 `xmlApplyError`。
   - `handleExportXml()` 下载前必须对最终 `xmlText` 再次 `parseBtXml` 并校验 `docsEquivalent(verified.doc, state.doc)`。
4. **双签名与 5 态验证**：
   - 区分 `factoryVerificationSignature`（XML + CSV + `map_frame` + 节点模型版本）与 `deployVerificationSignature`（含全部部署影响参数、launch 入口、部署目录、外部 CSV 确认）；
   - 区分 5 种状态：`tool_unbuilt` / `not_verified` / `failed` / `passed` / `stale`；
   - 任何工厂失败、CSV 解析失败、未确认的 `patrol_csv` 路径不匹配或异步验证竞态都不得标为 `canDeploy=true` 或 `trialRecommended=true`；
   - Python 后端 `verify_xml_with_cpp_tool()` 必须保留子进程真实 `ticked` 值（无法确定时为 `'unknown'`，绝不伪造 `false`），非零信号退出或矛盾字段一律判失败。
5. **共享导出脱敏与安全命令生成**：
   - `buildProjectEnvelope(..., { target: 'shared_export' })` 必须剔除个人绝对路径（如 `/home/...`），严禁写入 token 或实时裁判数据；
   - `buildLaunchCommands()` 使用统一文件名生成 `buildArtifactFilename()` 与单引号 Shell 转义 `shellSingleQuote()`，拒绝含 `;`/`$HOME`/`~`/`..`/`:` 等非法字符的工程名或目录。
6. **无编译时的静态安全规则**：
   - 前端严禁使用 `innerHTML`、`outerHTML`、`insertAdjacentHTML`（全部走 `document.createElement` / `textContent` / `createElementNS`）；
   - 严禁引入外部 CDN URL。

---

## 6. 自动化测试依赖的 DOM 与代码契约

修改前端 UI 时，以下契约被 [test_bt_studio.py](test/test_bt_studio.py) 与 [test_bt_studio_round2.py](test/test_bt_studio_round2.py) 直接断言（注意单测会独立挂载 `#btStudioRoot`，**不加载 `index.html` 和 `app.js`**）：

- **必须存在于 `#btStudioRoot` 内的按钮精确文本**（可收在 `hidden` 工程菜单或抽屉内，但 DOM 中需可被找到）：
  - `'从 PVP 复制'`、`'从中心树复制'`、`'空白树'`、`'导出 XML'`、`'下载原始 XML'`、`'保存副本'`、`'导入工程'`、`'导入 XML'`、`'应用到画布'`、`'载入隔离示例 A/B/C'`、`'执行真实 C++ 工厂加载验证（不 tick）'`、`'新建空白工程'`。
- **模糊匹配按钮文本**：
  - `.includes('XML 实时预览')`（位于底部状态栏）
  - `.startsWith('撤销')`（图标按钮可用 `<span class="sr-only">撤销</span>` 保持视觉纯净且文本匹配）
  - `.includes('放弃手动 XML')`
  - `.includes('立即下载工程 JSON 备份')`
- **关键 CSS 类与 `data-*` 属性**：
  - `.bt-palette-item`（非 `.planned` 项 ≥15 个，且 `draggable === true` + `getAttribute('draggable') === 'true'`）
  - `.bt-reorder-handle`（`draggable === true` + `getAttribute('draggable') === 'true'`）
  - `.bt-node`、`.bt-drop-slot`（`.slot-before` / `.slot-after`）、`.bt-readonly-banner`、`.bt-xml-textarea`
  - `[data-xml-dirty-guard="true"]`、`[data-studio-subtab="csv"|"params"|"project"]`、`[data-old-venue-banner="true"]`、`[data-param-key="center_x"]`、`[data-confirm-old-venue="supply"]`
- **`app.js` 静态检查约束**：
  - `onWorkbenchState?.(data, true)` 精确出现 1 次，且不得位于 `syncFieldsInPlace()` 与 `request()` 之间；
  - 必须包含 `f.has_patrol`。

---

## 7. 常用无编译验证命令（符合 AGENTS.md 规范）

在未获用户明确编译许可前，可使用以下命令验证全部前端、Python 后端与契约：

```bash
# 1. 前端全部 JS 语法检查
for f in src/decision/qyg_bt/web/*.js; do node --check "$f" || exit 1; done

# 2. Python 语法检查（用 ast.parse，禁止 py_compile）
python3 -c "import ast, pathlib; [ast.parse(pathlib.Path(p).read_text('utf-8')) for p in ['src/decision/qyg_bt/scripts/decision_web.py', 'src/decision/qyg_bt/scripts/studio_backend.py']]; print('PY_AST_OK')"

# 3. 运行第一轮与第二轮全部自动化单测（无需编译，共 12 项）
python3 -m unittest -v \
  src/decision/qyg_bt/test/test_bt_studio.py \
  src/decision/qyg_bt/test/test_bt_studio_round2.py

# 4. 静态 XSS 与外部 CDN 审计
grep -RIn "innerHTML\|outerHTML\|insertAdjacentHTML\|https\?://" src/decision/qyg_bt/web/
```

宿主机若经用户明确许可执行构建与 C++ 测试：
```bash
colcon build --packages-select qyg_bt --symlink-install
colcon test --packages-select qyg_bt --event-handlers console_direct+
```
