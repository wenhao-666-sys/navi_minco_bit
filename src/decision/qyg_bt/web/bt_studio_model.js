'use strict';

(function (globalScope) {
  const FORMAT_VERSION = 1;
  const MAX_XML_BYTES = 256 * 1024;
  const MAX_TREE_DEPTH = 32;
  const MAX_NODE_COUNT = 300;

  // 首版仅开放 center.xml 与 pvp.xml 已使用的 C++ 已注册节点 + 旧名兼容 NavigateCenter。
  // 所有端口方向、类型、默认值与隐式黑板读写均核对自 src/decision/qyg_bt/src/。
  const NODE_CATALOG = Object.freeze({
    ReactiveSequence: {
      type: 'ReactiveSequence',
      category: 'control',
      zhName: '响应顺序',
      icon: '→',
      badge: '控制 · 顺序',
      summary: '每轮 tick 从第一个子节点重新检查；前序条件失败立即中止后续动作。',
      minChildren: 1,
      maxChildren: Infinity,
      ports: [],
      implicitReads: [],
      implicitWrites: [],
      notes: '用于“条件门控 + 执行动作”。上游条件一旦变为 FAILURE，会立即 halt 正在 RUNNING 的下游子节点。',
      paletteVisible: true,
    },
    ReactiveFallback: {
      type: 'ReactiveFallback',
      category: 'control',
      zhName: '响应选择',
      icon: '?',
      badge: '控制 · 优先级选择',
      summary: '按子节点编号从上到下依次尝试，每轮都会重新检查更高优先级的分支。',
      minChildren: 1,
      maxChildren: Infinity,
      ports: [],
      implicitReads: [],
      implicitWrites: [],
      notes: '子节点顺序即运行优先级！排在前面的永久 RUNNING 分支会遮挡后续分支；若高优先级分支恢复为 RUNNING/SUCCESS，会打断低优先级分支。',
      paletteVisible: true,
    },
    Fallback: {
      type: 'Fallback',
      category: 'control',
      zhName: '记忆选择',
      icon: '?·',
      badge: '控制 · 顺序选择',
      summary: '按顺序尝试子节点直到某个返回 SUCCESS 或 RUNNING；子项 RUNNING 时下轮直接续跑该项。',
      minChildren: 1,
      maxChildren: Infinity,
      ports: [],
      implicitReads: [],
      implicitWrites: [],
      notes: '适合短条件组合（如“有效目标 或 继续保持暂停”）。与 ReactiveFallback 不同，不会每轮打断已进入 RUNNING 的分支。',
      paletteVisible: true,
    },
    GameReady: {
      type: 'GameReady',
      category: 'condition',
      zhName: '比赛有效检查',
      icon: '⚑',
      badge: '条件 · 公共门控',
      summary: '检查裁判 GameStatus 是否已收到、未超时、比赛类型匹配且处于进行中。',
      minChildren: 0,
      maxChildren: 0,
      ports: [],
      implicitReads: ['game_status', 'game_status_received', 'game_status_received_at'],
      implicitWrites: ['current_task', 'decision_reason'],
      notes: '订阅 /qyg/input/game_status（web）或 /qyg/referee/game_status（referee）。默认要求 game_type=4、game_progress=4、stage_remain_time>0、接收年龄 ≤ game_timeout_sec(3.0s)。失败时阻断下游并取消旧导航。',
      paletteVisible: true,
    },
    RobotHealthReady: {
      type: 'RobotHealthReady',
      category: 'condition',
      zhName: '本机存活检查',
      icon: '♥',
      badge: '条件 · 公共门控',
      summary: '检查本机血量消息是否新鲜、上下限合法且 current_hp > 0。',
      minChildren: 0,
      maxChildren: 0,
      ports: [],
      implicitReads: ['robot_status', 'robot_status_received', 'robot_status_received_at'],
      implicitWrites: ['current_task', 'decision_reason'],
      notes: '订阅 /qyg/input/robot_status（web）或 /qyg/referee/robot_status（referee）。要求 0 < current_hp <= maximum_hp 且接收年龄 ≤ robot_timeout_sec(1.0s)。阵亡或血量过期时阻断所有导航。',
      paletteVisible: true,
    },
    NeedsSupply: {
      type: 'NeedsSupply',
      category: 'condition',
      zhName: '低血补给判断',
      icon: '✚',
      badge: '条件 · 迟滞锁存',
      summary: '迟滞判断本机是否需要补给：0 < HP < 100 触发，严格 HP > 300 清除。',
      minChildren: 0,
      maxChildren: 0,
      ports: [],
      implicitReads: ['robot_status', 'supply_required'],
      implicitWrites: ['supply_required'],
      notes: '【只读 C++ 阈值】进入阈值 current_hp < 100，退出阈值 current_hp > 300（恰好 100 或 300 时维持原锁存状态）。两阈值当前写在 src/condition/needs_supply.cpp，无 XML 端口。',
      paletteVisible: true,
    },
    HasValidTarget: {
      type: 'HasValidTarget',
      category: 'condition',
      zhName: '发现新鲜有效目标',
      icon: '◎',
      badge: '条件 · 视觉',
      summary: '判断视觉消息是否在 timeout_sec 内新鲜到达且 reference_valid 为 true。',
      minChildren: 0,
      maxChildren: 0,
      ports: [
        {
          name: 'timeout_sec',
          direction: 'in',
          type: 'double',
          positiveOnly: true,
          required: true,
          defaultValue: '',
          recommendedBinding: '{vision_timeout_sec}',
          desc: '视觉消息最大接收年龄（秒），必须为有限正数，推荐绑定 {vision_timeout_sec}',
        },
      ],
      implicitReads: ['vision_received', 'vision_received_at', 'target_valid'],
      implicitWrites: [],
      notes: '消费 rm_interfaces/msg/GimbalCmd.reference_valid（SensorDataQoS，不读 fire_advice）。从未收到视觉消息时返回 FAILURE。',
      paletteVisible: true,
    },
    VisionPauseRequired: {
      type: 'VisionPauseRequired',
      category: 'condition',
      zhName: '保持暂停或视觉断流',
      icon: '⏸',
      badge: '条件 · 视觉锁存',
      summary: '已锁存暂停请求、正在暂停，或收过视觉消息后超时断流时返回 SUCCESS。',
      minChildren: 0,
      maxChildren: 0,
      ports: [
        {
          name: 'timeout_sec',
          direction: 'in',
          type: 'double',
          positiveOnly: true,
          required: true,
          defaultValue: '',
          recommendedBinding: '{vision_timeout_sec}',
          desc: '视觉断流超时阈值（秒），必须为有限正数，推荐与同分支其他视觉节点保持一致',
        },
      ],
      implicitReads: ['vision_pause_active', 'vision_pause_requested', 'vision_received', 'vision_received_at'],
      implicitWrites: [],
      notes: '从未收到过视觉消息时返回 FAILURE（不阻断普通导航）；收过视觉后断流超过 timeout_sec 会持续返回 SUCCESS 以保持暂停。',
      paletteVisible: true,
    },
    PauseNavigationForVision: {
      type: 'PauseNavigationForVision',
      category: 'action',
      zhName: '视觉暂停并等待释放',
      icon: '■',
      badge: '动作 · 视觉接管',
      summary: '取消当前导航并保持暂停；连续新鲜 false 满 lost_delay_sec 且旧导航结束后返回 FAILURE 以释放控制权。',
      minChildren: 0,
      maxChildren: 0,
      ports: [
        {
          name: 'timeout_sec',
          direction: 'in',
          type: 'double',
          positiveOnly: true,
          required: true,
          defaultValue: '',
          recommendedBinding: '{vision_timeout_sec}',
          desc: '视觉消息新鲜度上限（秒），必须为有限正数',
        },
        {
          name: 'lost_delay_sec',
          direction: 'in',
          type: 'double',
          positiveOnly: true,
          required: true,
          defaultValue: '',
          recommendedBinding: '{vision_lost_delay_sec}',
          desc: '连续新鲜无目标多久后释放暂停（秒），默认参数 1.0',
        },
      ],
      implicitReads: ['vision_received', 'vision_received_at', 'target_valid', 'vision_false_since'],
      implicitWrites: ['vision_pause_active', 'vision_pause_requested', 'current_task', 'decision_reason'],
      notes: '满足释放条件时返回 FAILURE，使外层 ReactiveFallback 在同一 tick 继续选择低优先级导航任务。被高优先级分支（如补给）halt 时不会取消补给已发的新目标。',
      paletteVisible: true,
    },
    NavigateToGoal: {
      type: 'NavigateToGoal',
      category: 'action',
      zhName: '导航到目标点',
      icon: '➤',
      badge: '动作 · Nav2',
      summary: '通过 Nav2 navigate_to_pose Action 下发黑板中的单个 PoseStamped 目标。',
      minChildren: 0,
      maxChildren: 0,
      ports: [
        {
          name: 'goal',
          direction: 'in',
          type: 'PoseStamped',
          required: true,
          blackboardOnly: true,
          defaultValue: '',
          recommendedBinding: '{center_goal}',
          desc: '黑板中的完整导航位姿（geometry_msgs/PoseStamped），必须绑定已有 PoseStamped 键',
        },
        {
          name: 'goal_configured',
          direction: 'in',
          type: 'bool',
          required: false,
          defaultValue: 'true',
          recommendedBinding: '{center_goal_configured}',
          desc: '目标是否已配置；false 时保持等待（WAITING_GOAL），绝不发默认原点',
        },
        {
          name: 'task',
          direction: 'in',
          type: 'string',
          required: false,
          defaultValue: 'navigation',
          recommendedBinding: 'center',
          desc: '任务标识（如 center / supply / {patrol_task}），用于状态回显与目标切换识别',
        },
        {
          name: 'keep_running',
          direction: 'in',
          type: 'bool',
          required: false,
          defaultValue: 'false',
          recommendedBinding: 'false',
          desc: 'true：到达或失败后保持 RUNNING（适合中心点/补给）；false：返回实际终态（巡逻子节点必须为 false）',
        },
      ],
      implicitReads: [],
      implicitWrites: ['nav_goal', 'goal_configured', 'goal_reached', 'navigation_state', 'current_task', 'decision_reason'],
      notes: 'request.behavior_tree 始终留空，由 Nav2 自己的行为树负责 MINCO/MPC 规划与跟踪。在 PatrolPoints 内部必须设置 keep_running="false"。',
      paletteVisible: true,
    },
    PatrolPoints: {
      type: 'PatrolPoints',
      category: 'decorator',
      zhName: 'CSV 循环巡逻',
      icon: '↻',
      badge: '装饰 · 航点表',
      summary: '启动时读取 patrol_csv 点表，按行输出当前目标给唯一子节点，到点等待后循环切换。',
      minChildren: 1,
      maxChildren: 1,
      ports: [
        {
          name: 'goal',
          direction: 'out',
          type: 'PoseStamped',
          required: true,
          blackboardOnly: true,
          defaultValue: '',
          recommendedBinding: '{patrol_goal}',
          desc: '输出当前巡逻位姿到黑板（供唯一子节点 NavigateToGoal 读取）',
        },
        {
          name: 'goal_configured',
          direction: 'out',
          type: 'bool',
          required: true,
          blackboardOnly: true,
          defaultValue: '',
          recommendedBinding: '{patrol_goal_configured}',
          desc: '输出点表是否加载有效到黑板',
        },
        {
          name: 'task',
          direction: 'out',
          type: 'string',
          required: true,
          blackboardOnly: true,
          defaultValue: '',
          recommendedBinding: '{patrol_task}',
          desc: '输出当前巡逻点任务标识到黑板',
        },
      ],
      implicitReads: ['match_generation'],
      implicitWrites: ['patrol_csv_path', 'patrol_count', 'patrol_load_error', 'patrol_index', 'patrol_waiting', 'patrol_wait_remaining_sec', 'current_task', 'decision_reason'],
      notes: '【项目约束】每棵树最多只能放 1 个 PatrolPoints（构造时会声明 ROS 参数 patrol_csv 且共享黑板状态）。唯一子节点应为 NavigateToGoal 且 keep_running="false"。',
      paletteVisible: true,
    },
    NavigateCenter: {
      type: 'NavigateCenter',
      category: 'action',
      zhName: '前往中心点(旧名兼容)',
      icon: '➤',
      badge: '动作 · 兼容旧名',
      summary: '与 NavigateToGoal 共用同一 C++ 实现，默认绑定中心点黑板键；新建树推荐直接使用 NavigateToGoal。',
      minChildren: 0,
      maxChildren: 0,
      legacy: true,
      ports: [
        {
          name: 'goal',
          direction: 'in',
          type: 'PoseStamped',
          required: false,
          blackboardOnly: true,
          defaultValue: '{center_goal}',
          recommendedBinding: '{center_goal}',
          desc: '默认 {center_goal}',
        },
        {
          name: 'goal_configured',
          direction: 'in',
          type: 'bool',
          required: false,
          defaultValue: '{center_goal_configured}',
          recommendedBinding: '{center_goal_configured}',
          desc: '默认 {center_goal_configured}',
        },
        {
          name: 'task',
          direction: 'in',
          type: 'string',
          required: false,
          defaultValue: 'center',
          recommendedBinding: 'center',
          desc: '默认 center',
        },
        {
          name: 'keep_running',
          direction: 'in',
          type: 'bool',
          required: false,
          defaultValue: 'false',
          recommendedBinding: 'true',
          desc: '默认 false',
        },
      ],
      implicitReads: [],
      implicitWrites: ['nav_goal', 'goal_configured', 'goal_reached', 'navigation_state', 'current_task', 'decision_reason'],
      notes: '在 src/bt_manager.cpp:45-50 注册为兼容别名；保留导入支持，新建策略推荐使用 NavigateToGoal。',
      paletteVisible: false,
    },
  });

  // 未实现条件仅作待开发备注，严禁生成伪可执行标签。
  const PLANNED_NODE_NOTES = Object.freeze([
    {
      id: 'planned_rfid_zone',
      zhName: 'RFID 已到区（待开发备注）',
      type: '待注册 C++ 条件',
      summary: '当前 qyg_bt 尚未接入 RfidStatus 订阅与条件节点。',
      reason: '需要后续先在 C++ RosInterface 订阅 rfid_status、开放黑板白名单并注册带类型比较节点后，才允许进入可执行树。',
    },
    {
      id: 'planned_chassis_power',
      zhName: '底盘供电/热量门控（待开发备注）',
      type: '待注册 C++ 条件',
      summary: '当前决策层未接入 PowerHeatData 门控条件。',
      reason: '禁止生成未注册 XML 标签；请先完成 C++ 节点注册和单测再纳入节点库。',
    },
  ]);

  const CATEGORY_META = Object.freeze([
    { id: 'control', label: '控制节点', desc: '决定子分支的执行顺序与抢占规则' },
    { id: 'condition', label: '判断条件', desc: '每轮快速检查状态，返回 SUCCESS / FAILURE' },
    { id: 'action', label: '执行动作', desc: '下发导航目标或执行暂停接管' },
    { id: 'decorator', label: '装饰节点', desc: '包裹唯一子节点并为其提供循环/数据上下文' },
  ]);

  // 黑板键全量目录（严格核对自 src/ros_interface.cpp 与 src/decorator/patrol_points.cpp）
  const BLACKBOARD_KEYS = Object.freeze({
    center_goal: {
      key: 'center_goal',
      type: 'PoseStamped',
      origin: 'param',
      readonly: true,
      pairFlag: 'center_goal_configured',
      writers: ['RosInterface（启动参数 center_x/y/yaw_deg + map_frame）'],
      scope: '全局（仅当 YAML 配置 center_goal_configured=true 时有效）',
      defaultDesc: 'center.yaml 已配置；pvp.yaml 默认未启用',
      bindableIn: true,
      bindableOut: false,
    },
    center_goal_configured: {
      key: 'center_goal_configured',
      type: 'bool',
      origin: 'param',
      readonly: true,
      writers: ['RosInterface（启动参数 center_goal_configured）'],
      scope: '全局（应与 center_goal 成对使用）',
      defaultDesc: 'C++ 默认 false；center.yaml 为 true',
      bindableIn: true,
      bindableOut: false,
    },
    supply_goal: {
      key: 'supply_goal',
      type: 'PoseStamped',
      origin: 'param',
      readonly: true,
      pairFlag: 'supply_goal_configured',
      writers: ['RosInterface（启动参数 supply_x/y/yaw_deg + map_frame）'],
      scope: '全局（仅当 YAML 配置 supply_goal_configured=true 时有效）',
      defaultDesc: 'center.yaml 已配置；pvp.yaml 默认未配置（将停在 WAITING_GOAL）',
      bindableIn: true,
      bindableOut: false,
    },
    supply_goal_configured: {
      key: 'supply_goal_configured',
      type: 'bool',
      origin: 'param',
      readonly: true,
      writers: ['RosInterface（启动参数 supply_goal_configured）'],
      scope: '全局（应与 supply_goal 成对使用）',
      defaultDesc: 'C++ 默认 false；center.yaml 为 true；pvp.yaml 未配置',
      bindableIn: true,
      bindableOut: false,
    },
    patrol_goal: {
      key: 'patrol_goal',
      type: 'PoseStamped',
      origin: 'decorator',
      readonly: false,
      pairFlag: 'patrol_goal_configured',
      requiresAncestor: 'PatrolPoints',
      writers: ['PatrolPoints（运行时输出端口 goal）'],
      scope: '仅限 PatrolPoints 子树内部可靠；拖出父节点后来源失效',
      defaultDesc: '启动时从 patrol_csv 加载',
      bindableIn: true,
      bindableOut: true,
    },
    patrol_goal_configured: {
      key: 'patrol_goal_configured',
      type: 'bool',
      origin: 'decorator',
      readonly: false,
      requiresAncestor: 'PatrolPoints',
      writers: ['PatrolPoints（运行时输出端口 goal_configured）'],
      scope: '仅限 PatrolPoints 子树内部可靠',
      defaultDesc: 'CSV 非空有效时为 true',
      bindableIn: true,
      bindableOut: true,
    },
    patrol_task: {
      key: 'patrol_task',
      type: 'string',
      origin: 'decorator',
      readonly: false,
      requiresAncestor: 'PatrolPoints',
      writers: ['PatrolPoints（运行时输出端口 task）'],
      scope: '仅限 PatrolPoints 子树内部可靠',
      defaultDesc: '形如 pvp_patrol_<gen>_<idx>',
      bindableIn: true,
      bindableOut: true,
    },
    vision_timeout_sec: {
      key: 'vision_timeout_sec',
      type: 'double',
      origin: 'param',
      readonly: true,
      writers: ['RosInterface（启动参数 vision_timeout_sec）'],
      scope: '全局（视觉条件与暂停动作建议统一绑定此键）',
      defaultDesc: '默认 0.2 秒',
      bindableIn: true,
      bindableOut: false,
    },
    vision_lost_delay_sec: {
      key: 'vision_lost_delay_sec',
      type: 'double',
      origin: 'param',
      readonly: true,
      writers: ['RosInterface（启动参数 vision_lost_delay_sec）'],
      scope: '全局（供 PauseNavigationForVision 释放暂停计时使用）',
      defaultDesc: '默认 1.0 秒',
      bindableIn: true,
      bindableOut: false,
    },
    // 以下为 C++ / ROS 内部只读状态键（供黑板视图展示因果关系，不作为 XML 端口绑定）
    game_status: {
      key: 'game_status',
      type: 'GameStatus',
      origin: 'ros_internal',
      readonly: true,
      writers: ['RosInterface（GameStatus 订阅回调）'],
      scope: '只读内部状态（GameReady 消费）',
      defaultDesc: '由裁判或 Web 模拟话题更新',
      bindableIn: false,
      bindableOut: false,
    },
    robot_status: {
      key: 'robot_status',
      type: 'RobotStatus',
      origin: 'ros_internal',
      readonly: true,
      writers: ['RosInterface（RobotStatus 订阅回调）'],
      scope: '只读内部状态（RobotHealthReady / NeedsSupply 消费）',
      defaultDesc: '含 current_hp 与 maximum_hp',
      bindableIn: false,
      bindableOut: false,
    },
    supply_required: {
      key: 'supply_required',
      type: 'bool',
      origin: 'cpp_internal',
      readonly: true,
      writers: ['NeedsSupply（0<HP<100 置 true，HP>300 置 false）', 'RosInterface（非比赛阶段清零）'],
      scope: '只读内部锁存状态',
      defaultDesc: 'false',
      bindableIn: false,
      bindableOut: false,
    },
    target_valid: {
      key: 'target_valid',
      type: 'bool',
      origin: 'ros_internal',
      readonly: true,
      writers: ['RosInterface（GimbalCmd.reference_valid 回调）'],
      scope: '只读内部状态（HasValidTarget / PauseNavigationForVision 消费）',
      defaultDesc: 'false',
      bindableIn: false,
      bindableOut: false,
    },
    vision_pause_active: {
      key: 'vision_pause_active',
      type: 'bool',
      origin: 'cpp_internal',
      readonly: true,
      writers: ['PauseNavigationForVision', 'RosInterface（非比赛阶段清零）'],
      scope: '只读内部锁存状态（VisionPauseRequired 读取）',
      defaultDesc: 'false',
      bindableIn: false,
      bindableOut: false,
    },
    vision_pause_requested: {
      key: 'vision_pause_requested',
      type: 'bool',
      origin: 'cpp_internal',
      readonly: true,
      writers: ['RosInterface（收到 true 瞬时锁存）', 'PauseNavigationForVision（onHalted/释放）'],
      scope: '只读内部锁存状态（VisionPauseRequired 读取）',
      defaultDesc: 'false',
      bindableIn: false,
      bindableOut: false,
    },
    match_generation: {
      key: 'match_generation',
      type: 'uint64',
      origin: 'ros_internal',
      readonly: true,
      writers: ['RosInterface（新局开赛递增）'],
      scope: '只读内部状态（PatrolPoints 用于新局重置首点）',
      defaultDesc: '0',
      bindableIn: false,
      bindableOut: false,
    },
  });

  function isBlackboardRef(value) {
    if (typeof value !== 'string') return false;
    return /^\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value.trim());
  }

  function extractBlackboardKey(value) {
    if (!isBlackboardRef(value)) return null;
    return value.trim().slice(1, -1);
  }

  function cloneDoc(doc) {
    return JSON.parse(JSON.stringify(doc));
  }

  function nextNodeId(doc) {
    let max = 0;
    for (const id of Object.keys(doc.nodes || {})) {
      const m = /^n(\d+)$/.exec(id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return 'n' + (max + 1);
  }

  function makeIdGenerator(doc) {
    let max = 0;
    for (const id of Object.keys(doc.nodes || {})) {
      const m = /^n(\d+)$/.exec(id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return function allocId() {
      max += 1;
      return 'n' + max;
    };
  }

  // 任务书 §3A：空白树默认带 ReactiveSequence -> GameReady、RobotHealthReady、ReactiveFallback 骨架
  function createEmptySkeleton(mainTreeId) {
    return {
      formatVersion: FORMAT_VERSION,
      mainTreeId: mainTreeId || 'CustomMission',
      rootId: 'n1',
      nodes: {
        n1: {
          type: 'ReactiveSequence',
          name: '比赛中循环任务',
          ports: {},
          children: ['n2', 'n3', 'n4'],
        },
        n2: {
          type: 'GameReady',
          name: '比赛状态已收到且有效并已开赛',
          ports: {},
          children: [],
        },
        n3: {
          type: 'RobotHealthReady',
          name: '血量消息新鲜有效且本机存活',
          ports: {},
          children: [],
        },
        n4: {
          type: 'ReactiveFallback',
          name: '按优先级选择任务（待补充分支）',
          ports: {},
          children: [],
        },
      },
    };
  }

  function buildParentMap(doc) {
    const parents = {};
    const multiParents = [];
    for (const [pid, node] of Object.entries(doc.nodes || {})) {
      for (const cid of node.children || []) {
        if (Object.prototype.hasOwnProperty.call(parents, cid)) {
          multiParents.push({ childId: cid, parentId: pid, firstParentId: parents[cid] });
        } else {
          parents[cid] = pid;
        }
      }
    }
    return { parents, multiParents };
  }

  function isAncestor(doc, maybeAncestorId, nodeId) {
    if (!maybeAncestorId || !nodeId) return false;
    if (maybeAncestorId === nodeId) return true;
    const visited = new Set();
    const stack = [maybeAncestorId];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === nodeId) return true;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const node = doc.nodes[cur];
      if (!node) continue;
      for (const cid of node.children || []) stack.push(cid);
    }
    return false;
  }

  function collectSubtreeIds(doc, rootId) {
    const result = [];
    const visited = new Set();
    function walk(id) {
      if (!id || visited.has(id) || !doc.nodes[id]) return;
      visited.add(id);
      result.push(id);
      for (const cid of doc.nodes[id].children || []) walk(cid);
    }
    walk(rootId);
    return result;
  }

  function getAncestors(doc, nodeId) {
    const { parents } = buildParentMap(doc);
    const list = [];
    const seen = new Set();
    let cur = parents[nodeId];
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      list.push(cur);
      cur = parents[cur];
    }
    return list;
  }

  function defaultPortsFor(type) {
    const spec = NODE_CATALOG[type];
    if (!spec) return {};
    const ports = {};
    for (const p of spec.ports) {
      if (p.required || p.recommendedBinding) {
        if (p.recommendedBinding) ports[p.name] = p.recommendedBinding;
        else if (p.defaultValue !== '') ports[p.name] = p.defaultValue;
      }
    }
    return ports;
  }

  function createNodeSpec(type) {
    const spec = NODE_CATALOG[type];
    return {
      type,
      name: spec ? spec.zhName : type,
      ports: defaultPortsFor(type),
      children: [],
    };
  }

  function canAcceptMoreChildren(doc, parentId, addCount, ignoreExistingChildId) {
    const parent = doc.nodes[parentId];
    if (!parent) return { ok: false, reason: '目标父节点不存在' };
    const spec = NODE_CATALOG[parent.type];
    if (!spec) return { ok: false, reason: '未知父节点类型，禁止挂接子节点' };
    const currentCount = (parent.children || []).filter((c) => c !== ignoreExistingChildId).length;
    if (spec.maxChildren === 0) {
      return { ok: false, reason: `${parent.type} 是叶子节点，不能添加子节点` };
    }
    if (currentCount + addCount > spec.maxChildren) {
      return { ok: false, reason: `${parent.type} 最多只能有 ${spec.maxChildren} 个子节点` };
    }
    return { ok: true };
  }

  function insertNewNode(doc, type, parentId, index) {
    const next = cloneDoc(doc);
    const check = canAcceptMoreChildren(next, parentId, 1, null);
    if (!check.ok) return { ok: false, error: check.reason };
    const id = nextNodeId(next);
    next.nodes[id] = createNodeSpec(type);
    const children = next.nodes[parentId].children;
    const pos = typeof index === 'number' ? Math.max(0, Math.min(index, children.length)) : children.length;
    children.splice(pos, 0, id);
    return { ok: true, doc: next, insertedId: id };
  }

  // 从已解析的真实树中提取子树片段（返回独立局部节点表），供组合模板使用。
  function extractSubtreeFragment(sourceDoc, startId) {
    if (!sourceDoc || !sourceDoc.nodes || !sourceDoc.nodes[startId]) return null;
    const fragNodes = {};
    const visited = new Set();
    function walk(id) {
      if (!id || visited.has(id) || !sourceDoc.nodes[id]) return;
      visited.add(id);
      const n = sourceDoc.nodes[id];
      fragNodes[id] = {
        type: n.type,
        name: n.name || '',
        ports: Object.assign({}, n.ports || {}),
        children: Array.isArray(n.children) ? n.children.slice() : [],
      };
      for (const cid of fragNodes[id].children) walk(cid);
    }
    walk(startId);
    return { rootIds: [startId], nodes: fragNodes };
  }

  // 直接从真实 center.xml 与 pvp.xml 的解析结果派生 5 个常用行为组合模板，禁止硬编码拓扑。
  function buildComboTemplatesFromSeeds(centerDoc, pvpDoc) {
    const combos = [];

    function findFirst(doc, pred) {
      if (!doc || !doc.nodes) return null;
      const ordered = collectSubtreeIds(doc, doc.rootId);
      for (const id of ordered) {
        if (pred(doc.nodes[id], id, doc)) return id;
      }
      return null;
    }

    // 1. 比赛与存活（来自 center.xml 的 GameReady + RobotHealthReady）
    if (centerDoc) {
      const gameId = findFirst(centerDoc, (n) => n.type === 'GameReady');
      const healthId = findFirst(centerDoc, (n) => n.type === 'RobotHealthReady');
      if (gameId && healthId) {
        const nodes = {};
        for (const id of [gameId, healthId]) {
          const n = centerDoc.nodes[id];
          nodes[id] = { type: n.type, name: n.name || '', ports: Object.assign({}, n.ports || {}), children: [] };
        }
        combos.push({
          id: 'combo_public_gates',
          label: '比赛与存活',
          source: 'center.xml',
          desc: '公共门控：比赛进行中 + 本机血量新鲜有效且存活（2 个条件节点）',
          fragment: { rootIds: [gameId, healthId], nodes },
        });
      }

      // 2. 低血补给（来自 center.xml 中含 NeedsSupply 的 ReactiveSequence）
      const supplySeqId = findFirst(centerDoc, (n, id, d) =>
        n.type === 'ReactiveSequence' && (n.children || []).some((cid) => d.nodes[cid] && d.nodes[cid].type === 'NeedsSupply')
      );
      if (supplySeqId) {
        combos.push({
          id: 'combo_low_hp_supply',
          label: '低血补给',
          source: 'center.xml',
          desc: '低于 100 血触发、严格超过 300 血退出，保持返回补给区（3 个节点）',
          fragment: extractSubtreeFragment(centerDoc, supplySeqId),
        });
      }

      // 3. 视觉暂停与恢复（来自 center.xml 中含 PauseNavigationForVision 的 ReactiveSequence）
      const visionSeqId = findFirst(centerDoc, (n, id, d) =>
        n.type === 'ReactiveSequence' && (n.children || []).some((cid) => d.nodes[cid] && d.nodes[cid].type === 'PauseNavigationForVision')
      );
      if (visionSeqId) {
        combos.push({
          id: 'combo_vision_pause',
          label: '视觉暂停与恢复',
          source: 'center.xml',
          desc: '发现有效目标或视觉断流时取消导航，连续新鲜 false 满 1 秒释放（5 个节点）',
          fragment: extractSubtreeFragment(centerDoc, visionSeqId),
        });
      }

      // 4. 中心任务（来自 center.xml 中 task=center 的 NavigateToGoal）
      const centerNavId = findFirst(centerDoc, (n) =>
        n.type === 'NavigateToGoal' && (n.ports?.task === 'center' || n.ports?.goal === '{center_goal}')
      );
      if (centerNavId) {
        combos.push({
          id: 'combo_center_task',
          label: '中心任务',
          source: 'center.xml',
          desc: '前往中心点并保持中心任务（1 个动作节点）',
          fragment: extractSubtreeFragment(centerDoc, centerNavId),
        });
      }
    }

    // 5. CSV 巡逻（来自 pvp.xml 的 PatrolPoints 子树）
    if (pvpDoc) {
      const patrolId = findFirst(pvpDoc, (n) => n.type === 'PatrolPoints');
      if (patrolId) {
        combos.push({
          id: 'combo_csv_patrol',
          label: 'CSV 巡逻',
          source: 'pvp.xml',
          desc: '启动读取 CSV 航点、到点等待、循环切换并复用 NavigateToGoal（2 个节点）',
          fragment: extractSubtreeFragment(pvpDoc, patrolId),
        });
      }
    }

    return combos;
  }

  function insertFragment(doc, fragment, parentId, index) {
    if (!fragment || !Array.isArray(fragment.rootIds) || !fragment.rootIds.length) {
      return { ok: false, error: '组合模板为空' };
    }
    const next = cloneDoc(doc);
    const check = canAcceptMoreChildren(next, parentId, fragment.rootIds.length, null);
    if (!check.ok) return { ok: false, error: check.reason };

    const allocId = makeIdGenerator(next);
    const idMap = {};

    function cloneFromFrag(oldId) {
      if (idMap[oldId]) return idMap[oldId];
      const src = fragment.nodes[oldId];
      if (!src) return null;
      const newId = allocId();
      idMap[oldId] = newId;
      next.nodes[newId] = {
        type: src.type,
        name: src.name || '',
        ports: Object.assign({}, src.ports || {}),
        children: [],
      };
      for (const cid of src.children || []) {
        const mapped = cloneFromFrag(cid);
        if (mapped) next.nodes[newId].children.push(mapped);
      }
      return newId;
    }

    const newRootIds = [];
    for (const oldRoot of fragment.rootIds) {
      const mapped = cloneFromFrag(oldRoot);
      if (mapped) newRootIds.push(mapped);
    }

    const children = next.nodes[parentId].children;
    const pos = typeof index === 'number' ? Math.max(0, Math.min(index, children.length)) : children.length;
    children.splice(pos, 0, ...newRootIds);
    return { ok: true, doc: next, insertedIds: newRootIds, insertedId: newRootIds[0] };
  }

  function duplicateSubtree(doc, nodeId) {
    if (nodeId === doc.rootId) {
      return { ok: false, error: '不能复制根节点；请选择子节点分支进行复制' };
    }
    const { parents } = buildParentMap(doc);
    const parentId = parents[nodeId];
    if (!parentId || !doc.nodes[parentId]) {
      return { ok: false, error: '找不到该节点的父节点' };
    }
    const frag = extractSubtreeFragment(doc, nodeId);
    const siblings = doc.nodes[parentId].children || [];
    const idx = siblings.indexOf(nodeId);
    return insertFragment(doc, frag, parentId, idx + 1);
  }

  function deleteSubtree(doc, nodeId) {
    if (nodeId === doc.rootId) {
      return { ok: false, error: '不能删除根节点' };
    }
    const { parents } = buildParentMap(doc);
    const parentId = parents[nodeId];
    if (!parentId || !doc.nodes[parentId]) {
      return { ok: false, error: '找不到该节点的父节点' };
    }
    const next = cloneDoc(doc);
    const toRemove = collectSubtreeIds(next, nodeId);
    next.nodes[parentId].children = (next.nodes[parentId].children || []).filter((cid) => cid !== nodeId);
    for (const id of toRemove) delete next.nodes[id];
    return { ok: true, doc: next, removedIds: toRemove, nextSelectedId: parentId };
  }

  function moveNode(doc, nodeId, targetParentId, targetIndex) {
    if (nodeId === doc.rootId) {
      return { ok: false, error: '不能移动根节点' };
    }
    if (!doc.nodes[nodeId] || !doc.nodes[targetParentId]) {
      return { ok: false, error: '源节点或目标父节点不存在' };
    }
    if (isAncestor(doc, nodeId, targetParentId)) {
      return { ok: false, error: '不能将节点拖入自身或其后代节点内部（会形成环）' };
    }
    const { parents } = buildParentMap(doc);
    const oldParentId = parents[nodeId];
    if (!oldParentId) {
      return { ok: false, error: '无法定位当前节点的父节点' };
    }

    const next = cloneDoc(doc);
    const check = canAcceptMoreChildren(next, targetParentId, 1, oldParentId === targetParentId ? nodeId : null);
    if (!check.ok) return { ok: false, error: check.reason };

    const oldChildren = next.nodes[oldParentId].children;
    const oldIdx = oldChildren.indexOf(nodeId);
    if (oldIdx < 0) return { ok: false, error: '父节点中未找到该节点' };

    let insertIdx = typeof targetIndex === 'number' ? targetIndex : next.nodes[targetParentId].children.length;
    if (oldParentId === targetParentId && oldIdx < insertIdx) {
      insertIdx -= 1;
    }
    oldChildren.splice(oldIdx, 1);
    const targetChildren = next.nodes[targetParentId].children;
    insertIdx = Math.max(0, Math.min(insertIdx, targetChildren.length));
    targetChildren.splice(insertIdx, 0, nodeId);
    return { ok: true, doc: next };
  }

  function shiftSibling(doc, nodeId, delta) {
    const { parents } = buildParentMap(doc);
    const parentId = parents[nodeId];
    if (!parentId || !doc.nodes[parentId]) {
      return { ok: false, error: '根节点无法调整兄弟顺序' };
    }
    const children = doc.nodes[parentId].children || [];
    const idx = children.indexOf(nodeId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= children.length) {
      return { ok: false, error: delta < 0 ? '已经是该分支第一个子节点' : '已经是该分支最后一个子节点' };
    }
    const next = cloneDoc(doc);
    const list = next.nodes[parentId].children;
    const tmp = list[idx];
    list[idx] = list[target];
    list[target] = tmp;
    return { ok: true, doc: next };
  }

  function updateNode(doc, nodeId, patch) {
    if (!doc.nodes[nodeId]) return { ok: false, error: '节点不存在' };
    const next = cloneDoc(doc);
    const node = next.nodes[nodeId];
    if (Object.prototype.hasOwnProperty.call(patch, 'name')) {
      node.name = String(patch.name ?? '');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'ports')) {
      node.ports = Object.assign({}, patch.ports || {});
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'portName')) {
      if (patch.portValue === null || patch.portValue === undefined) {
        delete node.ports[patch.portName];
      } else {
        node.ports[patch.portName] = String(patch.portValue);
      }
    }
    return { ok: true, doc: next };
  }

  function countNodes(doc) {
    if (!doc || !doc.nodes) return 0;
    return Object.keys(doc.nodes).length;
  }

  // 计算有序树自上而下的清晰布局坐标（不写入运行 XML）
  function computeTreeLayout(doc, collapsedSet) {
    const NODE_W = 248;
    const NODE_H = 104;
    const GAP_X = 28;
    const GAP_Y = 66;
    const PAD_X = 48;
    const PAD_Y = 36;
    const collapsed = collapsedSet || new Set();
    const positions = {};
    const edges = [];
    const widths = {};
    const visited = new Set();

    function measure(id) {
      if (!id || !doc.nodes[id] || visited.has(id)) return NODE_W;
      visited.add(id);
      const node = doc.nodes[id];
      const kids = collapsed.has(id) ? [] : (node.children || []).filter((c) => doc.nodes[c]);
      if (!kids.length) {
        widths[id] = NODE_W;
        return NODE_W;
      }
      let total = 0;
      for (let i = 0; i < kids.length; i += 1) {
        if (i > 0) total += GAP_X;
        total += measure(kids[i]);
      }
      widths[id] = Math.max(NODE_W, total);
      return widths[id];
    }

    const placed = new Set();
    let maxRight = PAD_X + NODE_W;
    let maxBottom = PAD_Y + NODE_H;

    function place(id, leftX, depth) {
      if (!id || !doc.nodes[id] || placed.has(id)) return;
      placed.add(id);
      const span = widths[id] || NODE_W;
      const x = leftX + (span - NODE_W) / 2;
      const y = PAD_Y + depth * (NODE_H + GAP_Y);
      positions[id] = { x, y, w: NODE_W, h: NODE_H, depth };
      maxRight = Math.max(maxRight, x + NODE_W + PAD_X);
      maxBottom = Math.max(maxBottom, y + NODE_H + PAD_Y);

      const node = doc.nodes[id];
      const kids = collapsed.has(id) ? [] : (node.children || []).filter((c) => doc.nodes[c]);
      let totalKids = 0;
      for (let i = 0; i < kids.length; i += 1) {
        if (i > 0) totalKids += GAP_X;
        totalKids += widths[kids[i]] || NODE_W;
      }
      let curX = leftX + Math.max(0, (span - totalKids) / 2);
      for (let i = 0; i < kids.length; i += 1) {
        const cid = kids[i];
        place(cid, curX, depth + 1);
        edges.push({ from: id, to: cid, order: i + 1 });
        curX += (widths[cid] || NODE_W) + GAP_X;
      }
    }

    if (doc && doc.rootId && doc.nodes[doc.rootId]) {
      measure(doc.rootId);
      place(doc.rootId, PAD_X, 0);
    }

    return {
      positions,
      edges,
      width: Math.max(760, maxRight),
      height: Math.max(460, maxBottom),
      nodeWidth: NODE_W,
      nodeHeight: NODE_H,
    };
  }

  function normalizeManifestNodeType(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'control') return 'Control';
    if (s === 'condition') return 'Condition';
    if (s === 'action') return 'Action';
    if (s === 'decorator') return 'Decorator';
    if (s === 'subtree') return 'SubTree';
    return String(raw || '');
  }

  function normalizePortDefaultValue(portType, rawDefault) {
    const str = String(rawDefault ?? '').trim();
    if (portType === 'bool') {
      if (str === '1' || str.toLowerCase() === 'true') return 'true';
      if (str === '0' || str.toLowerCase() === 'false') return 'false';
    }
    return str;
  }

  function compareWithCppManifest(manifest) {
    if (!manifest || !manifest.nodes || typeof manifest.nodes !== 'object') {
      return {
        available: false,
        inSync: false,
        source: 'offline_builtin',
        manifestHash: '',
        btCppVersion: '',
        mismatches: [],
        registeredNodeIds: Object.keys(NODE_CATALOG),
      };
    }
    const cppNodes = manifest.nodes;
    const mismatches = [];
    const registeredNodeIds = Object.keys(cppNodes);

    for (const [id, webSpec] of Object.entries(NODE_CATALOG)) {
      const cppSpec = cppNodes[id];
      if (!cppSpec) {
        mismatches.push({
          kind: 'missing_in_cpp',
          nodeId: id,
          message: `Web 节点目录包含 ${id}，但当前 C++ 工厂清单未注册该节点。`,
        });
        continue;
      }
      const expectedNodeType = normalizeManifestNodeType(webSpec.category);
      const actualNodeType = normalizeManifestNodeType(cppSpec.node_type);
      if (expectedNodeType && actualNodeType && expectedNodeType !== actualNodeType) {
        mismatches.push({
          kind: 'node_type_mismatch',
          nodeId: id,
          message: `节点 ${id} 类型不一致：Web=${expectedNodeType}，C++=${actualNodeType}。`,
        });
      }
      const cppPortMap = Object.fromEntries((cppSpec.ports || []).map((p) => [p.name, p]));
      const webPortMap = Object.fromEntries((webSpec.ports || []).map((p) => [p.name, p]));
      for (const [pname, wPort] of Object.entries(webPortMap)) {
        const cPort = cppPortMap[pname];
        if (!cPort) {
          mismatches.push({
            kind: 'port_missing_in_cpp',
            nodeId: id,
            port: pname,
            message: `节点 ${id} 端口 ${pname} 存在于 Web 目录，但 C++ providedPorts() 未声明。`,
          });
          continue;
        }
        if (cPort.direction !== wPort.direction) {
          mismatches.push({
            kind: 'port_direction_mismatch',
            nodeId: id,
            port: pname,
            message: `节点 ${id}.${pname} 方向不一致：Web=${wPort.direction}，C++=${cPort.direction}。`,
          });
        }
        if (cPort.type && wPort.type && cPort.type !== wPort.type) {
          mismatches.push({
            kind: 'port_type_mismatch',
            nodeId: id,
            port: pname,
            message: `节点 ${id}.${pname} 类型不一致：Web=${wPort.type}，C++=${cPort.type}。`,
          });
        }
        const canonicalType = wPort.type || cPort.type || '';
        const webDef = normalizePortDefaultValue(canonicalType, wPort.defaultValue || '');
        const cppDef = normalizePortDefaultValue(canonicalType, cPort.default_value || '');
        if (webDef !== cppDef) {
          mismatches.push({
            kind: 'port_default_mismatch',
            nodeId: id,
            port: pname,
            message: `节点 ${id}.${pname} 默认值不一致：Web="${webDef}"，C++="${cppDef}"。`,
          });
        }
      }
      for (const [pname] of Object.entries(cppPortMap)) {
        if (!webPortMap[pname]) {
          mismatches.push({
            kind: 'port_missing_in_web',
            nodeId: id,
            port: pname,
            message: `C++ 节点 ${id} 新增端口 ${pname}，Web 目录尚未同步。`,
          });
        }
      }
    }

    for (const [id, cppSpec] of Object.entries(cppNodes)) {
      if (!cppSpec.builtin && !NODE_CATALOG[id]) {
        mismatches.push({
          kind: 'extra_in_cpp',
          nodeId: id,
          message: `C++ 工厂注册了新节点 ${id}（${cppSpec.node_type || 'Unknown'}），Web 目录尚未同步中文说明。`,
        });
      }
    }

    return {
      available: true,
      inSync: mismatches.length === 0,
      source: manifest.source || 'cpp_factory',
      manifestHash: manifest.manifest_hash || '',
      btCppVersion: manifest.bt_cpp_version || '',
      mismatches,
      registeredNodeIds,
    };
  }

  const api = {
    FORMAT_VERSION,
    MAX_XML_BYTES,
    MAX_TREE_DEPTH,
    MAX_NODE_COUNT,
    NODE_CATALOG,
    PLANNED_NODE_NOTES,
    CATEGORY_META,
    BLACKBOARD_KEYS,
    isBlackboardRef,
    extractBlackboardKey,
    cloneDoc,
    createEmptySkeleton,
    buildParentMap,
    isAncestor,
    collectSubtreeIds,
    getAncestors,
    defaultPortsFor,
    createNodeSpec,
    canAcceptMoreChildren,
    insertNewNode,
    extractSubtreeFragment,
    buildComboTemplatesFromSeeds,
    insertFragment,
    duplicateSubtree,
    deleteSubtree,
    moveNode,
    shiftSibling,
    updateNode,
    countNodes,
    computeTreeLayout,
    compareWithCppManifest,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.QygBtStudioModel = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
