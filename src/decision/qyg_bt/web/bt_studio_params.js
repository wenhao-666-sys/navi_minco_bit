'use strict';

(function (globalScope) {
  // 严格对应 src/ros_interface.cpp 与 src/decorator/patrol_points.cpp 实际 declare_parameter 声明。
  const PARAM_GROUPS = Object.freeze([
    { id: 'match', label: '比赛配置', desc: '控制比赛类型匹配与裁判状态新鲜度超时判断。' },
    { id: 'vision', label: '视觉配置', desc: '控制视觉消息断流判定与连续无目标恢复等待时间。' },
    { id: 'center', label: '中心点配置', desc: '中心点位姿。未启用时运行保持 WAITING_GOAL，绝不自动下发 (0, 0)。' },
    { id: 'supply', label: '补给区配置', desc: '低血补给目标位姿。未启用时触发补给会停在 WAITING_GOAL，绝不自动下发 (0, 0)。' },
    { id: 'nav', label: '导航与通信配置', desc: '坐标系、Nav2 Action 名称、巡逻 CSV 路径及只读/高级话题参数。' },
  ]);

  const PARAM_SCHEMA = Object.freeze([
    {
      key: 'expected_game_type',
      group: 'match',
      zhName: '期望比赛类型',
      type: 'int',
      unit: '枚举 1–5',
      defaultValue: 4,
      min: 1,
      max: 5,
      rangeText: '整数 1–5（4 = RMUL 3V3，5 = 步兵对抗，1 = RMUC 7V7）',
      desc: 'RosInterface 校验 GameStatus.game_type 是否与此值一致，不匹配将保持 WAITING_GAME。',
    },
    {
      key: 'game_timeout_sec',
      group: 'match',
      zhName: '比赛状态超时阈值',
      type: 'double',
      unit: 's',
      defaultValue: 3.0,
      positiveOnly: true,
      rangeText: '有限正数 (> 0 s)',
      desc: '超过此时间未收到 GameStatus 即判定输入超时，取消导航并进入 WAITING_INPUT。',
    },
    {
      key: 'robot_timeout_sec',
      group: 'match',
      zhName: '本机血量超时阈值',
      type: 'double',
      unit: 's',
      defaultValue: 1.0,
      positiveOnly: true,
      rangeText: '有限正数 (> 0 s)',
      desc: '超过此时间未收到 RobotStatus 即判定血量数据过期，阻断导航进入 WAITING_ROBOT。',
    },
    {
      key: 'vision_timeout_sec',
      group: 'vision',
      zhName: '视觉断流超时阈值',
      type: 'double',
      unit: 's',
      defaultValue: 0.2,
      positiveOnly: true,
      rangeText: '有限正数 (> 0 s)',
      desc: '写入黑板 {vision_timeout_sec}；收过视觉帧后若断流超过此时间则保持暂停。',
    },
    {
      key: 'vision_lost_delay_sec',
      group: 'vision',
      zhName: '目标丢失恢复等待时间',
      type: 'double',
      unit: 's',
      defaultValue: 1.0,
      positiveOnly: true,
      rangeText: '有限正数 (> 0 s)',
      desc: '写入黑板 {vision_lost_delay_sec}；连续收到新鲜 false 满此时长且旧导航结束后才恢复任务。',
    },
    {
      key: 'center_goal_configured',
      group: 'center',
      zhName: '启用中心点目标',
      type: 'bool',
      unit: '开关',
      defaultValue: false,
      rangeText: 'true / false',
      desc: '写入黑板 {center_goal_configured}。关闭时绝不会把 (0, 0) 当成替代目标下发。',
    },
    {
      key: 'center_x',
      group: 'center',
      zhName: '中心点 X 坐标',
      type: 'double',
      unit: 'm',
      defaultValue: 0.0,
      rangeText: '有限实数 (map 坐标系)',
      desc: '中心点在 map_frame 下的 X 坐标（米）。仅当 center_goal_configured=true 时有效。',
    },
    {
      key: 'center_y',
      group: 'center',
      zhName: '中心点 Y 坐标',
      type: 'double',
      unit: 'm',
      defaultValue: 0.0,
      rangeText: '有限实数 (map 坐标系)',
      desc: '中心点在 map_frame 下的 Y 坐标（米）。仅当 center_goal_configured=true 时有效。',
    },
    {
      key: 'center_yaw_deg',
      group: 'center',
      zhName: '中心点朝向 Yaw',
      type: 'double',
      unit: '°',
      defaultValue: 0.0,
      rangeText: '有限角度（建议 -180° ~ 180°）',
      desc: '中心点平面偏航角（度），启动时由 C++ 换算为平面四元数写入 {center_goal}。',
    },
    {
      key: 'supply_goal_configured',
      group: 'supply',
      zhName: '启用补给区目标',
      type: 'bool',
      unit: '开关',
      defaultValue: false,
      rangeText: 'true / false',
      desc: '写入黑板 {supply_goal_configured}。关闭时触发低血补给会保持 WAITING_GOAL，不发原点。',
    },
    {
      key: 'supply_x',
      group: 'supply',
      zhName: '补给区 X 坐标',
      type: 'double',
      unit: 'm',
      defaultValue: 0.0,
      rangeText: '有限实数 (map 坐标系)',
      desc: '补给区在 map_frame 下的 X 坐标（米）。仅当 supply_goal_configured=true 时有效。',
    },
    {
      key: 'supply_y',
      group: 'supply',
      zhName: '补给区 Y 坐标',
      type: 'double',
      unit: 'm',
      defaultValue: 0.0,
      rangeText: '有限实数 (map 坐标系)',
      desc: '补给区在 map_frame 下的 Y 坐标（米）。仅当 supply_goal_configured=true 时有效。',
    },
    {
      key: 'supply_yaw_deg',
      group: 'supply',
      zhName: '补给区朝向 Yaw',
      type: 'double',
      unit: '°',
      defaultValue: 0.0,
      rangeText: '有限角度（建议 -180° ~ 180°）',
      desc: '补给区平面偏航角（度），启动时由 C++ 换算为四元数写入 {supply_goal}。',
    },
    {
      key: 'map_frame',
      group: 'nav',
      zhName: '导航地图坐标系',
      type: 'string',
      unit: 'frame_id',
      defaultValue: 'map',
      nonEmpty: true,
      rangeText: '非空 TF 坐标系名（默认 map）',
      desc: '用于中心点、补给点与 CSV 巡逻航点的 PoseStamped.header.frame_id。',
    },
    {
      key: 'navigate_action',
      group: 'nav',
      zhName: 'Nav2 导航 Action 名',
      type: 'string',
      unit: 'Action',
      defaultValue: 'navigate_to_pose',
      nonEmpty: true,
      rangeText: '非空 ROS 2 Action 名',
      desc: 'RosInterface 连接的 Nav2 NavigateToPose Action 服务端名称。',
    },
    {
      key: 'patrol_csv',
      group: 'nav',
      zhName: '巡逻航点 CSV 路径',
      type: 'string',
      unit: '路径',
      defaultValue: '',
      rangeText: '目标机实际绝对路径（如 /opt/qyg_projects/.../xxx.csv）或包 share 相对路径（禁止 $HOME / ~）',
      desc: 'C++ PatrolPoints 使用 std::filesystem::path，不会展开 $HOME 或 ~；自定义 CSV 必须填写实际绝对路径。',
    },
    {
      key: 'game_status_topic',
      group: 'nav',
      zhName: '比赛状态话题',
      type: 'string',
      unit: 'Topic',
      defaultValue: '/qyg/input/game_status',
      nonEmpty: true,
      rangeText: 'ROS 2 话题名（pvp.launch.py 会按 input_source 覆写）',
      desc: 'center.launch.py 使用此参数；pvp.launch.py 启动时会根据 input_source 自动覆盖。',
    },
    {
      key: 'decision_status_topic',
      group: 'nav',
      zhName: '决策状态回显话题',
      type: 'string',
      unit: 'Topic',
      defaultValue: '/qyg/decision/status',
      nonEmpty: true,
      rangeText: '默认 /qyg/decision/status（修改将导致当前 Web 收不到反馈）',
      desc: 'RosInterface 发布 JSON 状态摘要的话题，建议保持默认值。',
    },
    {
      key: 'input_source',
      group: 'nav',
      zhName: '裁判输入来源',
      type: 'enum',
      options: ['web', 'referee'],
      unit: '模式',
      defaultValue: 'web',
      rangeText: 'web 或 referee（pvp.launch.py 覆写；center.launch.py 当前仅支持 web）',
      desc: '仅用于 RosInterface 记录与权限对齐；真实裁判只读模式需通过 pvp.launch.py input_source:=referee 启动。',
    },
  ]);

  const SCHEMA_BY_KEY = Object.freeze(Object.fromEntries(PARAM_SCHEMA.map((s) => [s.key, s])));

  // 严格区分合法数字 0 与 null / undefined / '' / NaN / Infinity（绝不把 null 或 '' 转成 0）。
  function parseStrictFiniteNumber(value) {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string') {
      const s = value.trim();
      if (!s) return null;
      if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function classifyPatrolCsvPath(rawPath) {
    const str = String(rawPath ?? '').trim();
    if (!str) return { kind: 'empty', path: '' };
    if (/[\r\n\0]/.test(str)) {
      return { kind: 'invalid', path: str, reason: 'patrol_csv 包含非法换行或空字符' };
    }
    if (/(^|\/)~(\/|$)|\$HOME\b|\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*/.test(str)) {
      return {
        kind: 'shell_var',
        path: str,
        reason: 'C++ PatrolPoints 使用 std::filesystem::path，不会展开 $HOME、${HOME} 或 ~；请填写目标机器上的实际绝对路径（例如 /opt/qyg_projects/...）或有效包 share 相对路径',
      };
    }
    const parts = str.split('/');
    if (parts.includes('..')) {
      return { kind: 'invalid', path: str, reason: 'patrol_csv 不允许包含上级目录跳转 (..)' };
    }
    if (str.startsWith('/')) {
      return { kind: 'absolute', path: str };
    }
    return { kind: 'share_relative', path: str };
  }

  function createDefaultParams() {
    const out = {};
    for (const s of PARAM_SCHEMA) out[s.key] = s.defaultValue;
    return out;
  }

  function cloneParams(params) {
    const base = createDefaultParams();
    if (params && typeof params === 'object') {
      for (const s of PARAM_SCHEMA) {
        if (!Object.prototype.hasOwnProperty.call(params, s.key)) continue;
        const raw = params[s.key];
        if (raw === undefined) continue;
        if (s.type === 'int' || s.type === 'double') {
          // 保留 null 以标记空值或 JSON 往返后的非法数值，绝不静默回退为 0。
          base[s.key] = parseStrictFiniteNumber(raw);
        } else if (s.type === 'bool') {
          base[s.key] = typeof raw === 'boolean' ? raw : null;
        } else {
          base[s.key] = raw === null ? '' : String(raw);
        }
      }
    }
    return base;
  }

  function normalizeOldVenueState(raw, params) {
    const p = params || {};
    if (raw && typeof raw === 'object') {
      return {
        center: Boolean(raw.center),
        supply: Boolean(raw.supply),
      };
    }
    if (raw === true) {
      return {
        center: Boolean(p.center_goal_configured),
        supply: Boolean(p.supply_goal_configured),
      };
    }
    return { center: false, supply: false };
  }

  function unquoteYamlString(trimmed) {
    if (trimmed.length < 2) return null;
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        return typeof parsed === 'string' ? parsed : null;
      } catch (_) {
        return null;
      }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      const inner = trimmed.slice(1, -1);
      // 单引号 YAML 中仅允许 '' 转义单引号，禁止未转义的孤立单引号
      if (/(^|[^'])'([^']|$)/.test(inner.replace(/''/g, ''))) return null;
      return inner.replace(/''/g, "'");
    }
    return null;
  }

  function parseScalarYamlValue(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return { kind: 'empty', value: '' };
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
      const unquoted = unquoteYamlString(trimmed);
      if (unquoted === null) return { kind: 'invalid_syntax', value: trimmed };
      return { kind: 'string', value: unquoted };
    }
    if (
      trimmed.startsWith('[') || trimmed.startsWith('{') ||
      trimmed === '|' || trimmed === '>' ||
      /^[|>][+-]?\d*$/.test(trimmed) ||
      trimmed.startsWith('&') || trimmed.startsWith('*')
    ) {
      return { kind: 'collection', value: trimmed };
    }
    const lower = trimmed.toLowerCase();
    if (lower === 'true') return { kind: 'bool', value: true };
    if (lower === 'false') return { kind: 'bool', value: false };
    if (lower === 'yes' || lower === 'no' || lower === 'on' || lower === 'off') {
      return { kind: 'ambiguous_bool', value: trimmed };
    }
    if (lower === 'null' || lower === '~') return { kind: 'null', value: null };
    if (/^[+-]?(\.inf|\.nan|inf|nan)$/i.test(trimmed)) {
      return { kind: 'invalid_number', value: trimmed };
    }
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return { kind: 'number', value: n };
      return { kind: 'invalid_number', value: trimmed };
    }
    if (/^[+-]?(0x[0-9a-fA-F]+|0o[0-7]+)$/.test(trimmed)) {
      return { kind: 'invalid_number', value: trimmed };
    }
    return { kind: 'string', value: trimmed };
  }

  function parseYamlHeaderKey(trimmed) {
    if (trimmed.startsWith('"')) {
      let end = -1;
      for (let i = 1; i < trimmed.length; i += 1) {
        if (trimmed[i] === '\\') { i += 1; continue; }
        if (trimmed[i] === '"') { end = i; break; }
      }
      if (end < 0) return null;
      const after = trimmed.slice(end + 1).trim();
      if (!after.startsWith(':')) return null;
      const key = unquoteYamlString(trimmed.slice(0, end + 1));
      if (key === null) return null;
      return { key, rest: after.slice(1).trim(), quoted: true };
    }
    if (trimmed.startsWith("'")) {
      let end = -1;
      for (let i = 1; i < trimmed.length; i += 1) {
        if (trimmed[i] === "'" && trimmed[i + 1] === "'") { i += 1; continue; }
        if (trimmed[i] === "'") { end = i; break; }
      }
      if (end < 0) return null;
      const after = trimmed.slice(end + 1).trim();
      if (!after.startsWith(':')) return null;
      const key = unquoteYamlString(trimmed.slice(0, end + 1));
      if (key === null) return null;
      return { key, rest: after.slice(1).trim(), quoted: true };
    }
    const m = /^([A-Za-z0-9_/*.-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!m) return null;
    return { key: m[1], rest: m[2].trim(), quoted: false };
  }

  function stripInlineYamlComment(line) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '\\' && inDouble) { i += 1; continue; }
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === '#' && !inSingle && !inDouble) {
        if (i === 0 || /\s/.test(line[i - 1])) {
          return line.slice(0, i);
        }
      }
    }
    return line;
  }

  // 严格解析 ROS 2 YAML：
  // - 仅读取 qyg_bt_node 下的 ros__parameters，带引号或其他 ROS 节点块严格忽略；
  // - 拒绝重复 qyg_bt_node 块、重复 ros__parameters 块、重复参数键、未知缩进/嵌套覆盖与非法类型（如 map_frame: 123）；
  // - 未知嵌套配置块内的同名键绝不会覆盖 qyg_bt_node 参数。
  function parseParamsYaml(yamlText) {
    if (typeof yamlText !== 'string' || !yamlText.trim()) {
      return { ok: false, error: 'YAML 内容为空' };
    }
    const lines = yamlText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const values = createDefaultParams();
    const presentKeys = [];
    const seenKeys = new Set();
    const duplicateKeys = [];
    const unknownKeys = [];
    const otherNodes = [];
    let currentTopNode = null;
    let inTargetRosParams = false;
    let rosParamsIndent = -1;
    let paramIndent = -1;
    let nestedSkipIndent = null;
    let qygNodeCount = 0;
    let qygRosParamsCount = 0;
    let sawAnyNodeHeader = false;

    for (let idx = 0; idx < lines.length; idx += 1) {
      const rawLine = lines[idx];
      if (rawLine.includes('\t')) {
        return { ok: false, error: `YAML 第 ${idx + 1} 行包含 Tab 缩进，无法可靠解析，请改为空格缩进` };
      }
      const clean = stripInlineYamlComment(rawLine);
      if (!clean.trim()) continue;
      const indent = clean.length - clean.trimStart().length;
      const trimmed = clean.trim();
      if (trimmed === '---' || trimmed === '...') continue;

      // 顶层节点声明（indent === 0），支持带引号或不带引号的 ROS 节点名
      if (indent === 0) {
        const header = parseYamlHeaderKey(trimmed);
        if (!header) {
          return { ok: false, error: `YAML 第 ${idx + 1} 行顶层节点语法无法解析：${trimmed}` };
        }
        sawAnyNodeHeader = true;
        inTargetRosParams = false;
        rosParamsIndent = -1;
        paramIndent = -1;
        nestedSkipIndent = null;
        currentTopNode = header.key;

        if (currentTopNode === 'ros__parameters') {
          return { ok: false, error: `YAML 第 ${idx + 1} 行缺少 qyg_bt_node 节点包裹（需 qyg_bt_node -> ros__parameters）` };
        }
        if (currentTopNode === 'qyg_bt_node') {
          qygNodeCount += 1;
          if (qygNodeCount > 1) {
            return { ok: false, error: `YAML 第 ${idx + 1} 行包含重复的 qyg_bt_node 配置块，拒绝静默覆盖` };
          }
          if (header.rest) {
            return { ok: false, error: `YAML 第 ${idx + 1} 行 qyg_bt_node 不支持行内值，请使用标准缩进 ros__parameters 块` };
          }
        } else {
          if (!otherNodes.includes(currentTopNode)) otherNodes.push(currentTopNode);
        }
        continue;
      }

      if (!sawAnyNodeHeader) {
        return { ok: false, error: `YAML 第 ${idx + 1} 行不在 qyg_bt_node.ros__parameters 下：${trimmed}` };
      }

      // 忽略其他 ROS 节点块下的全部内容（包括其中的 ros__parameters 与同名键）
      if (currentTopNode !== 'qyg_bt_node') {
        continue;
      }

      // 若正在跳过未知嵌套块（例如未知嵌套子对象内的同名参数），严格跳过更深缩进内容
      if (nestedSkipIndent !== null) {
        if (indent > nestedSkipIndent) {
          continue;
        }
        nestedSkipIndent = null;
      }

      // 离开 ros__parameters 缩进范围
      if (inTargetRosParams && indent <= rosParamsIndent) {
        inTargetRosParams = false;
        paramIndent = -1;
      }

      // qyg_bt_node 直接子块：识别 ros__parameters（并拒绝重复块）
      if (!inTargetRosParams) {
        const subHeader = parseYamlHeaderKey(trimmed);
        if (!subHeader) {
          return { ok: false, error: `YAML 第 ${idx + 1} 行在 qyg_bt_node 下语法无法解析：${trimmed}` };
        }
        if (subHeader.key === 'ros__parameters') {
          qygRosParamsCount += 1;
          if (qygRosParamsCount > 1) {
            return { ok: false, error: `YAML 第 ${idx + 1} 行 qyg_bt_node 下包含重复的 ros__parameters 配置块，拒绝静默覆盖` };
          }
          if (subHeader.rest) {
            return { ok: false, error: `YAML 第 ${idx + 1} 行 ros__parameters 不支持行内值，请使用标准缩进键值` };
          }
          inTargetRosParams = true;
          rosParamsIndent = indent;
          paramIndent = -1;
          continue;
        }
        // qyg_bt_node 下其他未知顶层块：跳过其全部子节点，防止其内部键污染 ros__parameters
        if (!subHeader.rest) {
          nestedSkipIndent = indent;
        }
        unknownKeys.push({ key: subHeader.key, value: subHeader.rest || '(nested)', line: idx + 1 });
        continue;
      }

      // inTargetRosParams === true：仅接受同级标量参数，绝不把更深嵌套对象中的同名键当作顶层参数
      if (paramIndent === -1) {
        paramIndent = indent;
      } else if (indent !== paramIndent) {
        return { ok: false, error: `YAML 第 ${idx + 1} 行在 qyg_bt_node.ros__parameters 下缩进不一致，无法可靠解析` };
      }

      if (trimmed.startsWith('-')) {
        return { ok: false, error: `YAML 第 ${idx + 1} 行 ros__parameters 期望键值对而非列表项：${trimmed}` };
      }

      const kv = parseYamlHeaderKey(trimmed);
      if (!kv || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(kv.key)) {
        return { ok: false, error: `YAML 第 ${idx + 1} 行语法无法解析：${trimmed}` };
      }
      const key = kv.key;
      const rawVal = kv.rest;
      if (seenKeys.has(key)) {
        duplicateKeys.push({ key, line: idx + 1 });
        if (!rawVal) nestedSkipIndent = indent;
        continue;
      }
      seenKeys.add(key);

      if (!SCHEMA_BY_KEY[key]) {
        if (!rawVal) {
          // 未知嵌套配置块：跳过更深缩进内容，绝不让其内部同名参数覆盖 qyg_bt_node 参数
          nestedSkipIndent = indent;
        }
        unknownKeys.push({ key, value: rawVal ? parseScalarYamlValue(rawVal).value : '(nested)', line: idx + 1 });
        continue;
      }

      const spec = SCHEMA_BY_KEY[key];
      if (!rawVal) {
        return { ok: false, error: `YAML 第 ${idx + 1} 行参数 ${key} 为空或包含不支持的嵌套结构（若需空字符串请显式写 ""）` };
      }
      const parsedScalar = parseScalarYamlValue(rawVal);
      if (parsedScalar.kind === 'invalid_syntax' || parsedScalar.kind === 'collection') {
        return { ok: false, error: `YAML 第 ${idx + 1} 行参数 ${key} 包含不支持的集合或引号语法：${rawVal}` };
      }
      if (spec.type === 'string' || spec.type === 'enum') {
        // 严格类型区分：禁止 map_frame: 123、map_frame: true、null 等非字符串标量被静默强转
        if (parsedScalar.kind !== 'string') {
          return { ok: false, error: `YAML 第 ${idx + 1} 行字符串参数 ${key} 类型错误（收到 ${parsedScalar.kind}: ${rawVal}；字符串请使用文本或加引号）` };
        }
        values[key] = parsedScalar.value;
      } else if (spec.type === 'bool') {
        if (parsedScalar.kind !== 'bool') {
          return { ok: false, error: `YAML 第 ${idx + 1} 行布尔参数 ${key} 仅接受无引号 true/false（收到 ${rawVal}）` };
        }
        values[key] = parsedScalar.value;
      } else if (spec.type === 'int') {
        if (parsedScalar.kind !== 'number' || !Number.isInteger(parsedScalar.value)) {
          return { ok: false, error: `YAML 第 ${idx + 1} 行整数参数 ${key} 仅接受无引号整数（收到 ${rawVal}）` };
        }
        values[key] = parsedScalar.value;
      } else if (spec.type === 'double') {
        if (parsedScalar.kind !== 'number' || !Number.isFinite(parsedScalar.value)) {
          return { ok: false, error: `YAML 第 ${idx + 1} 行数值参数 ${key} 仅接受无引号有限数值（收到 ${rawVal}）` };
        }
        values[key] = parsedScalar.value;
      }
      presentKeys.push(key);
    }

    if (qygNodeCount === 0) {
      return { ok: false, error: '未在 YAML 中找到 qyg_bt_node 节点配置块' };
    }
    if (qygRosParamsCount === 0) {
      return { ok: false, error: '未在 qyg_bt_node 下找到 ros__parameters 配置块' };
    }
    if (duplicateKeys.length > 0) {
      const desc = duplicateKeys.map((d) => `${d.key}(第 ${d.line} 行)`).join('、');
      return { ok: false, error: `qyg_bt_node.ros__parameters 包含重复参数（拒绝静默覆盖）：${desc}` };
    }
    if (presentKeys.length === 0 && unknownKeys.length === 0) {
      return { ok: false, error: 'qyg_bt_node.ros__parameters 下没有任何参数定义' };
    }
    return {
      ok: true,
      params: values,
      presentKeys,
      unknownKeys,
      otherNodes,
      warnings: [
        ...(otherNodes.length ? [`YAML 含其他 ROS 节点配置（${otherNodes.join('、')}），已严格忽略，未覆盖 qyg_bt_node 参数。`] : []),
        ...(unknownKeys.length ? [`检测到 ${unknownKeys.length} 个未声明或嵌套参数（${unknownKeys.map((u) => u.key).join('、')}），已忽略且不会覆盖 qyg_bt_node 参数。`] : []),
      ],
    };
  }

  function formatYamlScalar(spec, value) {
    if (spec.type === 'bool') return value ? 'true' : 'false';
    if (spec.type === 'int') return String(Math.trunc(Number(value)));
    if (spec.type === 'double') {
      const n = Number(value);
      if (!Number.isFinite(n)) return '0.0';
      return Number.isInteger(n) ? n.toFixed(1) : String(n);
    }
    const str = String(value ?? '');
    if (!str) return '""';
    if (/^[A-Za-z0-9_./-]+$/.test(str) && !['true', 'false', 'null', 'yes', 'no'].includes(str.toLowerCase())) {
      return str;
    }
    return JSON.stringify(str);
  }

  function serializeParamsYaml(params, options) {
    const opts = options || {};
    const p = cloneParams(params);
    const lines = [
      '# 由 QYG 决策工作台导出的参数配置副本（重启加载生效，不覆盖包内默认 YAML）',
      '# 注意：NeedsSupply 低血阈值（<100 进入，>300 退出）当前仍在 C++ 硬编码。',
      '# 注意：patrol_csv 仅支持实际绝对路径或包 share 相对路径，禁止使用 $HOME 或 ~。',
      'qyg_bt_node:',
      '  ros__parameters:',
    ];
    for (const s of PARAM_SCHEMA) {
      if (s.key === 'patrol_csv' && !String(p.patrol_csv || '').trim() && !opts.includeEmptyPatrolCsv) {
        continue;
      }
      lines.push(`    ${s.key}: ${formatYamlScalar(s, p[s.key])}`);
    }
    return lines.join('\n') + '\n';
  }

  function validateParams(params, context) {
    const ctx = context || {};
    const p = cloneParams(params);
    const errors = [];
    const warnings = [];

    for (const s of PARAM_SCHEMA) {
      const v = p[s.key];
      if (s.type === 'int') {
        if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) {
          errors.push({ key: s.key, title: `${s.zhName} (${s.key}) 缺失或不是有效整数`, fix: `请填写 ${s.rangeText}（禁止空值或 NaN）。` });
        } else if ((s.min !== undefined && v < s.min) || (s.max !== undefined && v > s.max)) {
          errors.push({ key: s.key, title: `${s.zhName} (${s.key}=${v}) 超出范围`, fix: `有效范围：${s.rangeText}。` });
        }
      } else if (s.type === 'double') {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          errors.push({ key: s.key, title: `${s.zhName} (${s.key}) 缺失或不是有限数值`, fix: `禁止空值、null、NaN 或 Infinity（默认 ${s.defaultValue}）。` });
        } else if (s.positiveOnly && v <= 0) {
          errors.push({ key: s.key, title: `${s.zhName} (${s.key}=${v}) 必须大于 0`, fix: `请填写大于 0 的有限数值（默认 ${s.defaultValue}）。` });
        }
      } else if (s.type === 'bool') {
        if (typeof v !== 'boolean') {
          errors.push({ key: s.key, title: `${s.zhName} (${s.key}) 必须是布尔值`, fix: '仅支持 true 或 false。' });
        }
      } else if (s.type === 'enum') {
        if (!s.options.includes(String(v))) {
          errors.push({ key: s.key, title: `${s.zhName} (${s.key}) 取值非法`, fix: `仅允许：${s.options.join(' / ')}。` });
        }
      } else if (s.type === 'string') {
        const str = String(v ?? '').trim();
        if (s.nonEmpty && !str) {
          errors.push({ key: s.key, title: `${s.zhName} (${s.key}) 不能为空`, fix: `默认值为 ${s.defaultValue}。` });
        }
        if (s.key === 'map_frame' && str && !/^[A-Za-z0-9_./-]+$/.test(str)) {
          errors.push({ key: s.key, title: `坐标系名称 map_frame="${str}" 包含非法字符`, fix: '请使用合法 TF frame_id（如 map）。' });
        }
        if (s.key === 'patrol_csv' && str) {
          const pathInfo = classifyPatrolCsvPath(str);
          if (pathInfo.kind === 'shell_var' || pathInfo.kind === 'invalid') {
            errors.push({ key: 'patrol_csv', title: `巡逻 CSV 路径非法：${str}`, fix: pathInfo.reason });
          }
        }
      }
    }

    // Center 入口统一约束：center.launch.py 当前不支持 referee，禁止参数配置/YAML 导出出现 referee 与部署页 web 冲突
    if (ctx.launchFile === 'center.launch.py' && String(p.input_source) === 'referee') {
      errors.push({
        key: 'input_source',
        title: 'center.launch.py 入口不支持 input_source=referee',
        fix: '请将 input_source 改为 web，或在「工程与部署」切换 Launch 入口为 pvp.launch.py。',
      });
    }

    if (String(p.decision_status_topic || '').trim() !== '/qyg/decision/status') {
      warnings.push({
        key: 'decision_status_topic',
        title: `decision_status_topic 已改为 "${p.decision_status_topic}"`,
        fix: '当前 Web 面板固定订阅 /qyg/decision/status，修改会导致网页收不到决策状态反馈。',
      });
    }
    if (p.center_goal_configured && p.center_x === 0 && p.center_y === 0) {
      warnings.push({
        key: 'center_x',
        title: '中心点已启用且坐标为 (0, 0)',
        fix: '请核实 (0, 0) 是否真的是当前地图中的合法安全中心点，避免把占位原点发给实车。',
      });
    }
    if (p.supply_goal_configured && p.supply_x === 0 && p.supply_y === 0) {
      warnings.push({
        key: 'supply_x',
        title: '补给区已启用且坐标为 (0, 0)',
        fix: '请核实 (0, 0) 是否真的是当前地图中的补给点，避免把占位原点发给实车。',
      });
    }
    const oldVenue = normalizeOldVenueState(
      ctx.oldVenueUnconfirmed !== undefined ? ctx.oldVenueUnconfirmed : ctx.inheritedOldVenueCoords,
      p
    );
    if (oldVenue.center && p.center_goal_configured) {
      warnings.push({
        key: 'center_goal_configured',
        title: '中心点坐标继承自原 center.yaml 旧场地（尚未核对确认）',
        fix: '请核对并更新中心点 (center_x/center_y/center_yaw_deg)，点击确认已核对，或先将 center_goal_configured 置为 false。',
      });
    }
    if (oldVenue.supply && p.supply_goal_configured) {
      warnings.push({
        key: 'supply_goal_configured',
        title: '补给区坐标继承自原 center.yaml 旧场地（尚未核对确认）',
        fix: '请核对并更新补给区 (supply_x/supply_y/supply_yaw_deg)，点击确认已核对，或先将 supply_goal_configured 置为 false。',
      });
    }
    if (ctx.treeUsesSupply && !p.supply_goal_configured) {
      warnings.push({
        key: 'supply_goal_configured',
        title: '当前行为树使用了补给目标 {supply_goal}，但 supply_goal_configured 为 false',
        fix: '运行触发低血补给时会停在 WAITING_GOAL（不会发占位原点 (0,0)）；请核对并开启补给目标配置。',
      });
    }
    if (ctx.treeUsesCenter && !p.center_goal_configured) {
      warnings.push({
        key: 'center_goal_configured',
        title: '当前行为树使用了中心目标 {center_goal}，但 center_goal_configured 为 false',
        fix: '前往中心点时会停在 WAITING_GOAL（不会发占位原点 (0,0)）；请核对并开启中心点配置。',
      });
    }
    if (ctx.treeUsesPatrol && !String(p.patrol_csv || '').trim()) {
      warnings.push({
        key: 'patrol_csv',
        title: '当前行为树包含 PatrolPoints，但 patrol_csv 路径为空',
        fix: '请在 YAML 参数中填写目标机器上的 CSV 绝对路径，或指向包 share 相对路径。',
      });
    }

    return {
      ok: errors.length === 0,
      errors,
      warnings,
    };
  }

  function diffParams(baseParams, currentParams) {
    const base = cloneParams(baseParams);
    const cur = cloneParams(currentParams);
    const diffs = [];
    for (const s of PARAM_SCHEMA) {
      const a = base[s.key];
      const b = cur[s.key];
      if (String(a) !== String(b)) {
        diffs.push({
          key: s.key,
          zhName: s.zhName,
          unit: s.unit,
          before: a,
          after: b,
        });
      }
    }
    return diffs;
  }

  // ---------- Modular UI Renderer (Focused Single-Category Configure View) ----------
  function renderParamsPanel(el, api) {
    const params = api.getParams();
    const baseParams = api.getBaseParams();
    const launchFile = api.getLaunchFile ? api.getLaunchFile() : 'pvp.launch.py';
    const activeGroup = api.getActiveGroup ? api.getActiveGroup() : 'match';
    const oldVenue = normalizeOldVenueState(
      api.getOldVenueUnconfirmed ? api.getOldVenueUnconfirmed() : api.getInheritedOldVenueCoords?.(),
      params
    );
    const treeCtx = Object.assign({}, api.getTreeContext(), {
      launchFile,
      oldVenueUnconfirmed: oldVenue,
    });
    const val = validateParams(params, treeCtx);
    const diffs = diffParams(baseParams, params);
    const defaultDiffs = diffParams(createDefaultParams(), params);
    const yamlPreview = val.ok
      ? serializeParamsYaml(params, { includeEmptyPatrolCsv: false })
      : '# 参数存在未通过校验的错误（例如空值、非法数值、center 模式下误设 referee 或含 $HOME / ~ 的 patrol_csv），修复前禁止导出可部署 YAML。';

    const wrap = el('div', { className: 'bt-subview-wrap' });
    const currentGroupMeta = PARAM_GROUPS.find((g) => g.id === activeGroup) || PARAM_GROUPS[0];
    const groupSpecs = PARAM_SCHEMA.filter((s) => s.group === currentGroupMeta.id);

    const card = el('section', { className: 'bt-clean-card', 'aria-label': 'YAML 参数配置' });

    card.append(el('div', { className: 'bt-clean-card-head' }, [
      el('div', {}, [
        el('h2', { className: 'bt-clean-card-title', textContent: currentGroupMeta.label }),
        el('div', { className: 'subtle', textContent: currentGroupMeta.desc }),
      ]),
      el('div', { className: 'bt-clean-card-meta' }, [
        el('span', {
          className: 'badge ' + (val.ok ? (val.warnings.length ? 'warn' : 'online') : 'danger'),
          textContent: val.ok ? (val.warnings.length ? `${val.warnings.length} 提醒` : '校验通过') : `${val.errors.length} 错误`,
        }),
        diffs.length ? el('span', { className: 'badge', textContent: `已改 ${diffs.length} 项` }) : null,
      ]),
    ]));

    // 旧场地未核对坐标警告绝不隐藏
    const unconfirmedCenter = Boolean(oldVenue.center && params.center_goal_configured);
    const unconfirmedSupply = Boolean(oldVenue.supply && params.supply_goal_configured);
    if (unconfirmedCenter || unconfirmedSupply) {
      const pendingLabels = [
        unconfirmedCenter ? '中心点 (center)' : null,
        unconfirmedSupply ? '补给区 (supply)' : null,
      ].filter(Boolean);
      const bannerActions = [];
      if (unconfirmedCenter) {
        bannerActions.push(
          el('button', {
            type: 'button',
            className: 'bt-btn compact',
            dataset: { confirmOldVenue: 'center' },
            textContent: '确认中心点已核对',
            onClick: () => api.confirmOldVenueTarget?.('center'),
          }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact danger',
            dataset: { disableOldVenue: 'center' },
            textContent: '关闭中心点',
            onClick: () => api.updateParam('center_goal_configured', false),
          })
        );
      }
      if (unconfirmedSupply) {
        bannerActions.push(
          el('button', {
            type: 'button',
            className: 'bt-btn compact',
            dataset: { confirmOldVenue: 'supply' },
            textContent: '确认补给区已核对',
            onClick: () => api.confirmOldVenueTarget?.('supply'),
          }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact danger',
            dataset: { disableOldVenue: 'supply' },
            textContent: '关闭补给区',
            onClick: () => api.updateParam('supply_goal_configured', false),
          })
        );
      }
      card.append(el('div', {
        className: 'bt-readonly-banner',
        role: 'alert',
        dataset: {
          oldVenueBanner: 'true',
          unconfirmedCenter: String(unconfirmedCenter),
          unconfirmedSupply: String(unconfirmedSupply),
        },
      }, [
        el('div', {}, [
          el('strong', { textContent: `安全提醒（旧场地坐标未核对：${pendingLabels.join('、')}）：` }),
          el('span', { textContent: '中心点与补给区需分别修改或确认，或分别关闭启用开关。' }),
        ]),
        el('div', { className: 'bt-bar-actions' }, bannerActions),
      ]));
    }

    if (val.errors.length || val.warnings.length) {
      const box = el('div', { className: 'bt-param-issues' });
      for (const err of val.errors) {
        box.append(el('div', { className: 'bt-issue-item level-error' }, [
          el('strong', { textContent: `[错误] ${err.title}` }),
          el('small', { textContent: err.fix }),
        ]));
      }
      for (const warn of val.warnings) {
        box.append(el('div', { className: 'bt-issue-item level-warning' }, [
          el('strong', { textContent: `[提醒] ${warn.title}` }),
          el('small', { textContent: warn.fix }),
        ]));
      }
      card.append(box);
    }

    if (currentGroupMeta.id === 'supply') {
      card.append(el('div', { className: 'bt-readonly-info-strip' }, [
        el('strong', { textContent: '只读 C++ 硬编码阈值：' }),
        el('span', { textContent: 'NeedsSupply（current_hp < 100 进入，> 300 退出；src/condition/needs_supply.cpp），本轮只读展示。' }),
      ]));
    }
    if (currentGroupMeta.id === 'center' && !params.center_goal_configured) {
      card.append(el('div', { className: 'bt-goal-unconfigured-pill', textContent: '当前未启用中心点：运行时保持 WAITING_GOAL，绝不自动下发 (0, 0)。' }));
    }
    if (currentGroupMeta.id === 'supply' && !params.supply_goal_configured) {
      card.append(el('div', { className: 'bt-goal-unconfigured-pill', textContent: '当前未启用补给区：低血时保持 WAITING_GOAL，绝不自动下发 (0, 0)。' }));
    }

    const fieldsWrap = el('div', { className: 'bt-param-fields' });
    for (const spec of groupSpecs) {
      const curVal = params[spec.key];
      const isDisabledGoalCoord =
        (currentGroupMeta.id === 'center' && spec.key !== 'center_goal_configured' && !params.center_goal_configured) ||
        (currentGroupMeta.id === 'supply' && spec.key !== 'supply_goal_configured' && !params.supply_goal_configured);
      const row = el('div', { className: 'bt-param-row' + (isDisabledGoalCoord ? ' muted' : ''), title: `${spec.desc}（范围：${spec.rangeText}）` });
      row.append(el('div', { className: 'bt-param-label-row' }, [
        el('label', { textContent: spec.zhName }),
        el('code', { className: 'bt-param-raw', textContent: spec.key }),
        el('span', { className: 'bt-param-unit', textContent: spec.unit }),
      ]));

      if (spec.type === 'bool') {
        const check = el('input', {
          type: 'checkbox',
          checked: Boolean(curVal),
          dataset: { paramKey: spec.key },
          onChange: (e) => api.updateParam(spec.key, Boolean(e.target.checked)),
        });
        row.append(el('label', { className: 'bt-check-inline' }, [
          check,
          el('span', { textContent: curVal ? '已启用 (true)' : '未启用 (false)' }),
        ]));
      } else if (spec.type === 'enum') {
        const isCenterInputLocked = (spec.key === 'input_source' && launchFile === 'center.launch.py');
        const sel = el('select', {
          disabled: isCenterInputLocked && String(curVal) !== 'referee',
          dataset: { paramKey: spec.key },
          onChange: (e) => api.updateParam(spec.key, e.target.value),
        });
        for (const opt of spec.options) {
          const label = (isCenterInputLocked && opt === 'web')
            ? 'web（center.launch.py 仅支持模拟输入）'
            : (isCenterInputLocked && opt === 'referee' ? 'referee（center.launch.py 不支持）' : opt);
          const o = el('option', { value: opt, disabled: isCenterInputLocked && opt === 'referee', textContent: label });
          if (String(curVal) === opt) o.selected = true;
          sel.append(o);
        }
        row.append(sel);
        if (isCenterInputLocked && String(curVal) === 'referee') {
          row.append(el('button', {
            type: 'button',
            className: 'bt-btn compact danger',
            textContent: '修正为 web（对齐 center.launch.py）',
            onClick: () => api.updateParam('input_source', 'web'),
          }));
        }
      } else if (spec.type === 'int' || spec.type === 'double') {
        const displayVal = (typeof curVal === 'number' && Number.isFinite(curVal)) ? String(curVal) : '';
        row.append(el('input', {
          type: 'number',
          step: spec.type === 'int' ? '1' : 'any',
          value: displayVal,
          placeholder: '必填有限数值',
          dataset: { paramKey: spec.key },
          onChange: (e) => api.updateParam(spec.key, parseStrictFiniteNumber(e.target.value)),
        }));
      } else {
        row.append(el('input', {
          type: 'text',
          value: String(curVal ?? ''),
          dataset: { paramKey: spec.key },
          onChange: (e) => api.updateParam(spec.key, e.target.value.trim()),
        }));
      }

      row.append(el('small', {
        className: 'subtle',
        textContent: `默认 ${spec.defaultValue === '' ? '空' : spec.defaultValue} · ${spec.rangeText}`,
      }));
      fieldsWrap.append(row);
    }
    card.append(fieldsWrap);

    card.append(el('div', { className: 'bt-card-actions-bar' }, [
      el('div', { className: 'bt-bar-actions' }, [
        el('button', { type: 'button', className: 'bt-btn ghost', textContent: '载入 center.yaml', onClick: () => api.loadPreset('center') }),
        el('button', { type: 'button', className: 'bt-btn ghost', textContent: '载入 pvp.yaml', onClick: () => api.loadPreset('pvp') }),
        el('button', { type: 'button', className: 'bt-btn ghost', textContent: '恢复默认', onClick: () => api.resetDefaults() }),
      ]),
      el('div', { className: 'bt-bar-actions' }, [
        el('button', { type: 'button', className: 'bt-btn', textContent: '导入 YAML', onClick: () => api.importYaml() }),
        el('button', {
          type: 'button',
          className: 'bt-btn primary',
          disabled: !val.ok,
          textContent: '导出 YAML 副本',
          onClick: () => api.exportYaml(),
        }),
      ]),
    ]));

    wrap.append(card);

    // 差异对比、YAML 源码、完整说明默认折叠
    const diffDetails = el('details', { className: 'bt-disclosure' }, [
      el('summary', {}, [
        el('span', { textContent: `参数差异对比（相对基准 ${diffs.length} 项 / 相对默认 ${defaultDiffs.length} 项）` }),
        el('span', { className: 'subtle', textContent: '展开查看' }),
      ]),
      el('div', { className: 'bt-disclosure-body' }, [
        !diffs.length
          ? el('p', { className: 'subtle', textContent: '当前参数与基准 YAML 一致。' })
          : el('div', { className: 'bt-diff-list' }, diffs.map((d) =>
              el('div', { className: 'bt-param-diff-row' }, [
                el('code', { textContent: d.key }),
                el('span', { textContent: `${d.zhName}：` }),
                el('span', { className: 'bt-diff-old', textContent: String(d.before === '' || d.before === null ? '(空/无效)' : d.before) }),
                el('span', { textContent: ' → ' }),
                el('span', { className: 'bt-diff-new', textContent: String(d.after === '' || d.after === null ? '(空/无效)' : d.after) }),
              ])
            )),
      ]),
    ]);

    const yamlDetails = el('details', { className: 'bt-disclosure' }, [
      el('summary', {}, [
        el('span', { textContent: 'YAML 副本源码预览（重启 launch 加载，不覆盖原文件）' }),
        el('span', { className: 'subtle', textContent: '展开查看' }),
      ]),
      el('div', { className: 'bt-disclosure-body' }, [
        el('pre', { className: 'bt-code-preview', textContent: yamlPreview }),
      ]),
    ]);

    wrap.append(diffDetails, yamlDetails);
    return wrap;
  }

  const api = {
    PARAM_GROUPS,
    PARAM_SCHEMA,
    SCHEMA_BY_KEY,
    parseStrictFiniteNumber,
    classifyPatrolCsvPath,
    normalizeOldVenueState,
    createDefaultParams,
    cloneParams,
    parseParamsYaml,
    serializeParamsYaml,
    validateParams,
    diffParams,
    renderParamsPanel,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.QygBtStudioParams = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
