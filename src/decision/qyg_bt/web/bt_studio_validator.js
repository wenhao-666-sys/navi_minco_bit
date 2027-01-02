'use strict';

(function (globalScope) {
  const Model = (typeof module !== 'undefined' && module.exports)
    ? require('./bt_studio_model.js')
    : globalScope.QygBtStudioModel;

  function isValidDoubleLiteral(raw, positiveOnly) {
    if (typeof raw !== 'string' || !raw.trim()) return false;
    const num = Number(raw.trim());
    if (!Number.isFinite(num)) return false;
    if (positiveOnly && num <= 0) return false;
    return true;
  }

  function isValidBoolLiteral(raw) {
    return raw === 'true' || raw === 'false';
  }

  function subtreeContainsType(doc, startId, targetType) {
    const ids = Model.collectSubtreeIds(doc, startId);
    return ids.some((id) => doc.nodes[id] && doc.nodes[id].type === targetType);
  }

  // 判断分支是否在执行前被特定条件类型（如 GameReady / RobotHealthReady）严格门控：
  // 存在某个祖先 ReactiveSequence，使得 conditionType 作为该 ReactiveSequence 中
  // 严格位于当前分支之前的前置检查节点（或嵌套在更前方的纯 ReactiveSequence 内）存在。
  function subtreeGuaranteesCondition(doc, nodeId, targetType, visited) {
    if (!nodeId || !doc.nodes[nodeId]) return false;
    const seen = visited || new Set();
    if (seen.has(nodeId)) return false;
    seen.add(nodeId);
    const n = doc.nodes[nodeId];
    if (n.type === targetType) return true;
    if (n.type === 'ReactiveSequence') {
      return (n.children || []).some((cid) => subtreeGuaranteesCondition(doc, cid, targetType, seen));
    }
    return false;
  }

  function isGatedByCondition(doc, nodeId, conditionType, parents) {
    let cur = nodeId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const pid = parents[cur];
      if (!pid || !doc.nodes[pid]) break;
      const pNode = doc.nodes[pid];
      if (pNode.type === 'ReactiveSequence') {
        const kids = pNode.children || [];
        const myIdx = kids.indexOf(cur);
        for (let i = 0; i < myIdx; i += 1) {
          if (subtreeGuaranteesCondition(doc, kids[i], conditionType)) {
            return true;
          }
        }
      }
      cur = pid;
    }
    return false;
  }

  function isAlwaysRunningBranch(doc, nodeId) {
    const n = doc.nodes[nodeId];
    if (!n) return false;
    if (n.type === 'PatrolPoints') return true;
    if (n.type === 'NavigateToGoal' || n.type === 'NavigateCenter') {
      const kr = n.ports?.keep_running ?? 'false';
      return kr === 'true';
    }
    return false;
  }

  // 三层导出前检查（任务书 §3D）：
  // 1) error: 结构或类型错误（阻止生成可运行 XML）
  // 2) unsupported: 当前项目不支持（阻止标为可执行，说明 C++ 原因）
  // 3) warning: 任务或环境风险（给出影响与核实项）
  function validateTree(doc, context) {
    const ctx = context || {};
    const issues = [];
    const add = (level, code, nodeId, port, title, impact, suggestion) => {
      issues.push({ level, code, nodeId: nodeId || null, port: port || null, title, impact, suggestion });
    };

    if (!doc || !doc.nodes || !doc.rootId || !doc.nodes[doc.rootId]) {
      add('error', 'MISSING_ROOT', null, null, '缺少根节点', '无法形成有效行为树。', '请新建空白树或导入有效 XML。');
      return summarize(issues, ctx);
    }

    if (!doc.mainTreeId || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(doc.mainTreeId)) {
      add('error', 'INVALID_TREE_ID', doc.rootId, null, 'BehaviorTree ID 格式无效', 'BehaviorTree.CPP v3 可能无法定位主树。', '请使用字母开头的树 ID（如 CenterMission、PvpSupplyMission）。');
    }

    if (doc.behaviorTreeId && doc.mainTreeId && doc.behaviorTreeId !== doc.mainTreeId) {
      add('error', 'ROOT_ID_MISMATCH', doc.rootId, null,
        `main_tree_to_execute ("${doc.mainTreeId}") 与 BehaviorTree ID ("${doc.behaviorTreeId}") 不一致`,
        'createTreeFromFile 找不到入口树。',
        '统一 main_tree_to_execute 与 BehaviorTree ID。');
    }

    // 只读导入原因透传为 unsupported，阻止标为可执行
    if (ctx.readOnly && Array.isArray(ctx.unsupportedReasons)) {
      for (const reason of ctx.unsupportedReasons) {
        add('unsupported', 'READONLY_IMPORT', doc.rootId, null,
          '导入文件包含首版未支持内容（只读保护）',
          reason,
          '可使用「下载原文本」取回原始文件，或基于已验证的中心树/PVP 树新建草稿。');
      }
    }

    // 1. 拓扑检查：多父、环、孤立节点、深度与数量上限
    const { parents, multiParents } = Model.buildParentMap(doc);
    for (const mp of multiParents) {
      add('error', 'MULTI_PARENT', mp.childId, null,
        `节点 ${mp.childId} 被多个父节点引用`,
        '破坏树结构，导出 XML 会产生重复或非法结构。',
        '确保每个节点仅属于唯一父节点。');
    }

    const reachable = new Set();
    const visiting = new Set();
    let maxDepth = 0;
    function dfs(id, depth) {
      if (!doc.nodes[id]) {
        add('error', 'DANGLING_CHILD', id, null, `引用了不存在的子节点 ${id}`, '树结构损坏。', '移除无效引用或撤销上一步。');
        return;
      }
      if (visiting.has(id)) {
        add('error', 'CYCLE_DETECTED', id, null, `检测到循环引用（节点 ${doc.nodes[id].name || doc.nodes[id].type}）`, '树出现环路，无法序列化或运行。', '撤销操作并断开环路。');
        return;
      }
      if (depth > maxDepth) maxDepth = depth;
      visiting.add(id);
      reachable.add(id);
      for (const cid of doc.nodes[id].children || []) dfs(cid, depth + 1);
      visiting.delete(id);
    }
    dfs(doc.rootId, 1);

    if (maxDepth > Model.MAX_TREE_DEPTH) {
      add('error', 'MAX_DEPTH', doc.rootId, null, `树深度 ${maxDepth} 超过上限 ${Model.MAX_TREE_DEPTH}`, '超出编辑器安全边界。', '精简嵌套层级。');
    }
    if (Object.keys(doc.nodes).length > Model.MAX_NODE_COUNT) {
      add('error', 'MAX_NODES', doc.rootId, null, `节点数超过上限 ${Model.MAX_NODE_COUNT}`, '超出编辑器安全边界。', '删减冗余分支。');
    }
    for (const id of Object.keys(doc.nodes)) {
      if (!reachable.has(id)) {
        add('error', 'ORPHAN_NODE', id, null,
          `孤立节点：${doc.nodes[id].name || doc.nodes[id].type} (${id})`,
          '该节点未挂在根节点下，不会被导出与执行。',
          '将其挂接到树中或删除。');
      }
    }

    // 统计跨节点规则所需信息
    const patrolIds = [];
    const visionTimeoutValues = [];
    const actionIds = [];
    let usesSupplyGoal = false;
    let usesCenterGoal = false;
    let hasGameReady = false;
    let hasRobotHealthReady = false;

    // 2. 逐节点结构、端口、类型、黑板检查
    for (const id of reachable) {
      const node = doc.nodes[id];
      const spec = Model.NODE_CATALOG[node.type];
      const label = node.name ? `${node.name} (${node.type})` : node.type;
      const kids = node.children || [];
      const ancestors = Model.getAncestors(doc, id);
      const ancestorTypes = ancestors.map((aid) => doc.nodes[aid]?.type);
      const underPatrolId = ancestors.find((aid) => doc.nodes[aid]?.type === 'PatrolPoints') || null;

      if (node.type === 'GameReady') hasGameReady = true;
      if (node.type === 'RobotHealthReady') hasRobotHealthReady = true;
      if (node.type === 'PatrolPoints') patrolIds.push(id);
      if (['NavigateToGoal', 'NavigateCenter', 'PauseNavigationForVision', 'PatrolPoints'].includes(node.type)) {
        actionIds.push(id);
      }

      if (!spec) {
        add('unsupported', 'UNKNOWN_NODE_TYPE', id, null,
          `未在本项目注册的节点类型：${node.type}`,
          'C++ BTManager 工厂未注册此节点，加载 XML 时会直接抛出异常。',
          '仅使用节点库中已注册节点；若为草案文件（如 sentry_main.xml），请只读查看或下载原文。');
        continue;
      }

      if (ctx.cppRegisteredNodes) {
        const regSet = ctx.cppRegisteredNodes instanceof Set
          ? ctx.cppRegisteredNodes
          : new Set(ctx.cppRegisteredNodes);
        if (!regSet.has(node.type)) {
          add('unsupported', 'UNREGISTERED_IN_CPP_FACTORY', id, null,
            `节点 ${label} 未在当前同步的 C++ BehaviorTree.CPP 工厂清单中注册`,
            '当前本机 C++ 工厂未包含该节点类型，实际加载必将失败；禁止标记为可执行。',
            '请先同步/重新编译 C++ 节点注册表，或改用已注册节点。');
        }
      }

      if (spec.legacy) {
        add('warning', 'LEGACY_NODE', id, null,
          `使用了兼容旧名节点 NavigateCenter`,
          '虽然当前 C++ 仍兼容注册，但新建策略建议统一使用 NavigateToGoal。',
          '需要维护新策略时可替换为 NavigateToGoal 并显式绑定 {center_goal}。');
      }

      // 子节点数量约束
      if (spec.maxChildren === 0 && kids.length > 0) {
        add('error', 'LEAF_HAS_CHILDREN', id, null,
          `叶子节点 ${label} 不允许拥有子节点`,
          'BehaviorTree.CPP 会拒绝加载带子节点的 Condition/Action。',
          '将子节点移出或删除。');
      }
      if (kids.length < spec.minChildren) {
        const kindDesc = spec.category === 'decorator' ? '装饰节点必须包含 1 个子节点' : '控制节点至少需要 1 个子节点';
        add('error', 'TOO_FEW_CHILDREN', id, null,
          `${label} 缺少子节点`,
          `${kindDesc}，空分支无法被 BT 工厂加载。`,
          '从左侧节点库或常用组合拖入子节点。');
      }
      if (kids.length > spec.maxChildren) {
        add('error', 'TOO_MANY_CHILDREN', id, null,
          `${label} 子节点超过上限（最多 ${spec.maxChildren} 个）`,
          '装饰节点只能包裹 1 个直接子节点。',
          '只保留 1 个 NavigateToGoal 子节点。');
      }

      // 未知端口检查
      const portMap = Object.fromEntries(spec.ports.map((p) => [p.name, p]));
      const actualPorts = node.ports || {};
      for (const pName of Object.keys(actualPorts)) {
        if (!portMap[pName]) {
          add('error', 'UNKNOWN_PORT', id, pName,
            `${label} 包含未声明端口 "${pName}"`,
            'C++ providedPorts() 未注册此端口，加载树或执行时可能出错。',
            '在右侧属性栏中移除未知端口。');
        }
      }

      // 逐声明端口检查
      for (const pSpec of spec.ports) {
        const hasVal = Object.prototype.hasOwnProperty.call(actualPorts, pSpec.name) && String(actualPorts[pSpec.name]).trim() !== '';
        const rawVal = hasVal ? String(actualPorts[pSpec.name]).trim() : '';

        if (pSpec.required && !hasVal) {
          add('error', 'MISSING_REQUIRED_PORT', id, pSpec.name,
            `${label} 缺少必填端口 ${pSpec.name}`,
            `C++ 运行时 getInput("${pSpec.name}") 缺失会抛出 BT::RuntimeError。`,
            `请为 ${pSpec.name} 绑定 ${pSpec.recommendedBinding || '有效值'}。`);
          continue;
        }
        if (!hasVal) continue;

        const isRef = Model.isBlackboardRef(rawVal);
        const bbKey = isRef ? Model.extractBlackboardKey(rawVal) : null;

        // 输出端口禁止写常量
        if (pSpec.direction === 'out' && !isRef) {
          add('error', 'OUTPUT_PORT_CONSTANT', id, pSpec.name,
            `${label} 的输出端口 ${pSpec.name} 不能填常量 "${rawVal}"`,
            '输出端口必须写入黑板变量（使用 {key} 语法）。',
            `请改为黑板键，例如 ${pSpec.recommendedBinding || '{patrol_goal}'}。`);
          continue;
        }

        // PoseStamped 端口必须绑定黑板键（不能靠输入字符串生成位姿）
        if (pSpec.blackboardOnly && !isRef) {
          add('error', 'POSE_MUST_BE_BB', id, pSpec.name,
            `${label} 的端口 ${pSpec.name} 必须绑定黑板键`,
            'PoseStamped 位姿由 ROS 参数或 PatrolPoints 写入，不能通过字符串常量构造。',
            `请改为绑定 {center_goal}、{supply_goal} 或 {patrol_goal}。`);
          continue;
        }

        if (isRef) {
          const keyMeta = Model.BLACKBOARD_KEYS[bbKey];
          if (bbKey === 'supply_goal') usesSupplyGoal = true;
          if (bbKey === 'center_goal') usesCenterGoal = true;

          if (!keyMeta) {
            if (pSpec.type === 'PoseStamped') {
              add('error', 'UNKNOWN_POSE_KEY', id, pSpec.name,
                `${label} 绑定了不存在的位姿黑板键 {${bbKey}}`,
                '当前 C++ 不会初始化该位姿键，运行时 getInput<PoseStamped> 缺失，目标将保持无效。',
                '请绑定已支持的位姿键：{center_goal}、{supply_goal} 或 {patrol_goal}。');
            } else {
              add('warning', 'CUSTOM_BB_KEY', id, pSpec.name,
                `${label} 使用了非内置黑板键 {${bbKey}}`,
                '当前 C++ 启动代码未默认初始化该键，请确认同树内有对应写入者。',
                '建议优先选择属性栏内置黑板键。');
            }
          } else {
            if (keyMeta.type !== pSpec.type) {
              add('error', 'BB_TYPE_MISMATCH', id, pSpec.name,
                `${label} 端口 ${pSpec.name} 类型不匹配：期望 ${pSpec.type}，但 {${bbKey}} 为 ${keyMeta.type}`,
                'BehaviorTree.CPP 读取类型不匹配会失败或抛异常。',
                `请改选类型为 ${pSpec.type} 的黑板键。`);
            }
            if (pSpec.direction === 'out' && keyMeta.readonly) {
              add('error', 'WRITE_READONLY_KEY', id, pSpec.name,
                `${label} 不能将只读参数/内部键 {${bbKey}} 作为输出目标`,
                '参数初始化或 ROS 回调维护的键不可由输出端口覆盖。',
                `请绑定 ${pSpec.recommendedBinding}。`);
            }
            if (keyMeta.requiresAncestor === 'PatrolPoints' && pSpec.direction === 'in' && !underPatrolId) {
              add('unsupported', 'PATROL_KEY_OUTSIDE_DECORATOR', id, pSpec.name,
                `${label} 在 PatrolPoints 外部读取了 {${bbKey}}`,
                'patrol_goal / patrol_goal_configured / patrol_task 仅在 PatrolPoints tick 时写入，离开其子树后来源不可靠。',
                '将此节点移回 PatrolPoints 内部，或改绑 {center_goal} / {supply_goal}。');
            }
          }
        } else {
          // 常量值校验
          if (pSpec.type === 'double' && !isValidDoubleLiteral(rawVal, pSpec.positiveOnly)) {
            add('error', 'INVALID_DOUBLE', id, pSpec.name,
              `${label} 的端口 ${pSpec.name}="${rawVal}" 不是有效正数`,
              'C++ 源码要求 timeout_sec / lost_delay_sec 必须为有限正数，否则抛出 BT::RuntimeError。',
              `请输入大于 0 的数字，或绑定 ${pSpec.recommendedBinding}。`);
          } else if (pSpec.type === 'bool' && !isValidBoolLiteral(rawVal)) {
            add('error', 'INVALID_BOOL', id, pSpec.name,
              `${label} 的布尔端口 ${pSpec.name}="${rawVal}" 无效`,
              '请明确填写 true 或 false（或绑定 bool 黑板键）。',
              '选择 true 或 false。');
          }
        }

        // 收集视觉超时值以检查一致性
        if (['HasValidTarget', 'VisionPauseRequired', 'PauseNavigationForVision'].includes(node.type) && pSpec.name === 'timeout_sec') {
          visionTimeoutValues.push({ id, label, value: rawVal });
        }
      }

      // NavigateToGoal 配对检查与 PatrolPoints 内部规则
      if (node.type === 'NavigateToGoal' || node.type === 'NavigateCenter') {
        const goalVal = actualPorts.goal || (node.type === 'NavigateCenter' ? '{center_goal}' : '');
        const cfgVal = actualPorts.goal_configured || (node.type === 'NavigateCenter' ? '{center_goal_configured}' : '');
        const krVal = actualPorts.keep_running ?? 'false';
        const goalKey = Model.extractBlackboardKey(goalVal);

        if (goalKey && Model.BLACKBOARD_KEYS[goalKey]?.pairFlag) {
          const expectedFlag = `{${Model.BLACKBOARD_KEYS[goalKey].pairFlag}}`;
          if (cfgVal !== expectedFlag) {
            add('warning', 'UNPAIRED_GOAL_FLAG', id, 'goal_configured',
              `${label} 绑定了 {${goalKey}}，但 goal_configured 未配对 ${expectedFlag}`,
              '未配对有效标志时，若 YAML 未启用该位姿，决策可能下发默认原点或错误等待。',
              `建议将 goal_configured 绑定为 ${expectedFlag}。`);
          }
        }

        if (underPatrolId) {
          const hasExplicitKr = Object.prototype.hasOwnProperty.call(actualPorts, 'keep_running') &&
            String(actualPorts.keep_running).trim() !== '';
          const rawKr = hasExplicitKr ? String(actualPorts.keep_running).trim() : 'false';
          if (rawKr === 'true') {
            add('unsupported', 'PATROL_KEEP_RUNNING', id, 'keep_running',
              `巡逻子节点 ${label} 开启了 keep_running="true"`,
              '导航到点后 NavigateToGoal 仍返回 RUNNING，会吞掉 SUCCESS 终态，PatrolPoints 无法切换到下一个巡逻点。',
              '将此节点的 keep_running 改为常量 false（或留空使用默认值 false）。');
          } else if (Model.isBlackboardRef(rawKr)) {
            add('unsupported', 'PATROL_KEEP_RUNNING_DYNAMIC', id, 'keep_running',
              `巡逻子节点 ${label} 的 keep_running 绑定了黑板键 ${rawKr}`,
              '黑板布尔值在运行时可能为 true，会吞掉 SUCCESS 终态导致 PatrolPoints 无法切换巡逻点；禁止通过黑板绑定绕过校验。',
              '将巡逻子节点的 keep_running 固定设为常量 false（或留空使用默认值 false）。');
          }

          const patrolNode = doc.nodes[underPatrolId];
          const pGoal = String(patrolNode.ports?.goal || '').trim();
          const pCfg = String(patrolNode.ports?.goal_configured || '').trim();
          const pTask = String(patrolNode.ports?.task || '').trim();
          const cGoal = String(actualPorts.goal || (node.type === 'NavigateCenter' ? '{center_goal}' : '')).trim();
          const cCfg = String(actualPorts.goal_configured || (node.type === 'NavigateCenter' ? '{center_goal_configured}' : '')).trim();
          const cTask = String(actualPorts.task || (node.type === 'NavigateCenter' ? 'center' : '')).trim();

          if (pGoal && cGoal !== pGoal) {
            add('unsupported', 'PATROL_PORT_MISMATCH', id, 'goal',
              `巡逻子节点 ${label} 的 goal (${cGoal || '未配置'}) 与父节点 PatrolPoints 输出 (${pGoal}) 不匹配`,
              '子节点无法读取 PatrolPoints 写入的当前巡逻位姿，巡逻路线不会生效。',
              `请将此节点的 goal 绑定为 ${pGoal}。`);
          }
          if (pCfg && cCfg !== pCfg) {
            add('unsupported', 'PATROL_PORT_MISMATCH', id, 'goal_configured',
              `巡逻子节点 ${label} 的 goal_configured (${cCfg || '未配置'}) 与父节点 PatrolPoints 输出 (${pCfg}) 不匹配`,
              '空点表或坏行时 PatrolPoints 置 false 的保护无法传给子节点，可能下发无效目标。',
              `请将此节点的 goal_configured 绑定为 ${pCfg}。`);
          }
          if (pTask && cTask !== pTask) {
            add('unsupported', 'PATROL_PORT_MISMATCH', id, 'task',
              `巡逻子节点 ${label} 的 task (${cTask || '未配置'}) 与父节点 PatrolPoints 输出 (${pTask}) 不匹配`,
              '巡逻点切换时任务标识不会变化，可能导致导航目标切换识别异常。',
              `请将此节点的 task 绑定为 ${pTask}。`);
          }
        }
      }

      // PatrolPoints 子节点类型检查
      if (node.type === 'PatrolPoints' && kids.length === 1) {
        const child = doc.nodes[kids[0]];
        if (child && child.type !== 'NavigateToGoal' && child.type !== 'NavigateCenter') {
          add('unsupported', 'PATROL_CHILD_TYPE', id, null,
            `PatrolPoints 的直接子节点是 ${child.type}，而非 NavigateToGoal`,
            'src/decorator/patrol_points.cpp:60 期望子节点消费 goal/goal_configured/task 并在到点后返回 SUCCESS。',
            '将 PatrolPoints 的唯一子节点设为 NavigateToGoal（keep_running="false"）。');
        }
      }

      // 选择器优先级与遮挡检查
      if (node.type === 'ReactiveFallback' || node.type === 'Fallback') {
        let supplyPos = -1;
        let visionPos = -1;
        for (let idx = 0; idx < kids.length; idx += 1) {
          const cid = kids[idx];
          if (subtreeContainsType(doc, cid, 'NeedsSupply') && supplyPos < 0) supplyPos = idx;
          if ((subtreeContainsType(doc, cid, 'PauseNavigationForVision') || subtreeContainsType(doc, cid, 'HasValidTarget')) && visionPos < 0) {
            visionPos = idx;
          }
          if (idx < kids.length - 1 && isAlwaysRunningBranch(doc, cid)) {
            const cNode = doc.nodes[cid];
            add('warning', 'SHADOWED_BRANCH', cid, null,
              `永久 RUNNING 分支「${cNode.name || cNode.type}」排在选择器第 ${idx + 1} 位，会遮挡后续分支`,
              `${node.type} 从上到下执行；该分支始终返回 RUNNING，排在它后面的分支永远得不到执行机会。`,
              '将永久 RUNNING 的兜底任务（如中心任务或巡逻）移到最后一个位置。');
          }
        }
        if (supplyPos >= 0 && visionPos >= 0 && visionPos < supplyPos) {
          add('warning', 'VISION_BEFORE_SUPPLY', kids[supplyPos], null,
            '「低血补给」当前排在「视觉暂停」之后',
            '低血且同时发现敌人（或视觉断流）时，视觉暂停会抢先接管并阻止返回补给区；与中心树默认策略（补给优先）相反。',
            '若希望低血保命优先，请将「低血补给」分支上移到「视觉暂停」之前。');
        }
      }
    }

    // 3. 多个 PatrolPoints 冲突检查（C++ 明确不支持）
    if (patrolIds.length > 1) {
      for (let idx = 1; idx < patrolIds.length; idx += 1) {
        add('unsupported', 'DUPLICATE_PATROL_POINTS', patrolIds[idx], null,
          `树中存在 ${patrolIds.length} 个 PatrolPoints 节点`,
          'C++ PatrolPoints 构造时会调用 node->declare_parameter("patrol_csv")，多实例会导致重复声明参数崩溃，且共享 patrol_index/patrol_waiting 黑板键。',
          '一棵树中只保留 1 个 PatrolPoints 节点。');
      }
    }

    // 4. 视觉超时值不一致提醒
    if (visionTimeoutValues.length > 1) {
      const distinct = new Set(visionTimeoutValues.map((v) => v.value));
      if (distinct.size > 1) {
        add('warning', 'VISION_TIMEOUT_MISMATCH', visionTimeoutValues[0].id, 'timeout_sec',
          `同一棵树中视觉节点使用了不同的 timeout_sec（${Array.from(distinct).join(' vs ')}）`,
          'RosInterface 回调断流判断使用 ROS 参数 vision_timeout_sec，与树内常量不一致可能导致暂停/释放时机错位。',
          '建议所有视觉条件与 PauseNavigationForVision 统一绑定 {vision_timeout_sec}。');
      }
    }

    // 5. 公共安全门控检查（不仅检查是否存在，还必须验证实际执行顺序：
    // 每个动作/巡逻节点都必须在某个祖先 ReactiveSequence 中严格位于 GameReady 与 RobotHealthReady 之后）
    if (!hasGameReady || !hasRobotHealthReady) {
      const missing = [];
      if (!hasGameReady) missing.push('GameReady（比赛有效）');
      if (!hasRobotHealthReady) missing.push('RobotHealthReady（本机存活）');
      add('warning', 'MISSING_PUBLIC_GATES', doc.rootId, null,
        `缺少公共安全门控：${missing.join('、')}`,
        '缺少公共门控的树可能在未开赛、比赛结束、血量无效或阵亡时继续发送导航目标，不得直接建议试跑。',
        '在顶层 ReactiveSequence 开头放入「比赛与存活」组合（GameReady + RobotHealthReady）。');
    } else if (actionIds.length > 0) {
      const ungated = [];
      for (const aid of actionIds) {
        const gOk = isGatedByCondition(doc, aid, 'GameReady', parents);
        const hOk = isGatedByCondition(doc, aid, 'RobotHealthReady', parents);
        if (!gOk || !hOk) {
          const miss = [];
          if (!gOk) miss.push('GameReady');
          if (!hOk) miss.push('RobotHealthReady');
          ungated.push({ id: aid, label: doc.nodes[aid].name || doc.nodes[aid].type, miss });
        }
      }
      if (ungated.length > 0) {
        const first = ungated[0];
        add('warning', 'MISSING_PUBLIC_GATES', first.id, null,
          `执行分支「${first.label}」未受前置公共门控保护（上游 ReactiveSequence 缺少前置 ${first.miss.join('、')}）`,
          '即使树中存在 GameReady / RobotHealthReady，若它们位于动作之后或位于 Fallback 分支内，也无法阻断未开赛/阵亡时的运动指令，不得建议试跑。',
          '确保 GameReady 和 RobotHealthReady 位于所有任务分支之前的顶层 ReactiveSequence 开头。');
      }
    } else {
      // 尚未放入动作节点时（如空白骨架），也检查顶层 ReactiveSequence 是否把两门控放在其他子节点前
      const rootNode = doc.nodes[doc.rootId];
      if (!rootNode || rootNode.type !== 'ReactiveSequence') {
        add('warning', 'MISSING_PUBLIC_GATES', doc.rootId, null,
          '顶层根节点不是 ReactiveSequence，公共门控无法按周期强制阻断下游任务',
          '使用 Fallback/ReactiveFallback 作为根节点时，门控失败会继续执行后续分支。',
          '使用 ReactiveSequence 作为顶层根节点，并将 GameReady 与 RobotHealthReady 放在最前面。');
      } else {
        const kids = rootNode.children || [];
        const gIdx = kids.findIndex((cid) => subtreeGuaranteesCondition(doc, cid, 'GameReady'));
        const hIdx = kids.findIndex((cid) => subtreeGuaranteesCondition(doc, cid, 'RobotHealthReady'));
        const firstOther = kids.findIndex((cid) =>
          !subtreeGuaranteesCondition(doc, cid, 'GameReady') && !subtreeGuaranteesCondition(doc, cid, 'RobotHealthReady')
        );
        if (gIdx < 0 || hIdx < 0 || (firstOther >= 0 && (gIdx > firstOther || hIdx > firstOther))) {
          add('warning', 'MISSING_PUBLIC_GATES', doc.rootId, null,
            '公共门控 GameReady / RobotHealthReady 未排在顶层 ReactiveSequence 最前面',
            '排在门控之前的分支会在未检查比赛与存活状态时执行。',
            '将 GameReady 和 RobotHealthReady 移到顶层 ReactiveSequence 的第 1、2 位。');
        }
      }
    }

    // 6. 环境配置提醒（若传入了当前工程的 YAML/CSV 状态，则联动反映真实配置，否则按第一轮默认提醒）
    const isPvpDerived = ctx.sourceKind === 'pvp' || patrolIds.length > 0;
    const pParams = ctx.projectParams || null;
    if (usesSupplyGoal && isPvpDerived) {
      if (pParams && pParams.supply_goal_configured === true) {
        add('warning', 'PVP_SUPPLY_DEPLOY_YAML', null, 'supply_goal',
          '当前工程已启用补给目标（supply_goal_configured=true），部署时必须使用本工程导出的 YAML 副本',
          '若仍以默认 pvp.yaml 启动（未配置补给坐标），触发低血补给时仍会停在 WAITING_GOAL。',
          '请通过 params_file:=<导出的工程 YAML 路径> 启动，勿覆盖包内默认 pvp.yaml。');
      } else {
        add('warning', 'PVP_SUPPLY_CONFIG_MISSING', null, 'supply_goal',
          '当前策略使用了补给目标 {supply_goal}，但默认 pvp.yaml 未配置补给点坐标',
          '若直接配合默认 pvp.yaml 启动，触发低血补给时 supply_goal_configured 为 false，实际运行会停在 WAITING_GOAL（不会发占位原点）。',
          '部署试跑前需在配置副本中设置 supply_goal_configured: true 及核对后的 supply_x / supply_y / supply_yaw_deg（当前配置状态：待核实）。');
      }
    }
    if (patrolIds.length > 0) {
      const csvCount = ctx.projectCsv && Array.isArray(ctx.projectCsv.waypoints) ? ctx.projectCsv.waypoints.length : null;
      if (csvCount === null || csvCount === 0) {
        add('warning', 'PATROL_CSV_CHECK', patrolIds[0], null,
          '巡逻点表（patrol_csv）需在启动前核实非空且坐标合法',
          '默认 config/pvp_waypoints.csv 仅含表头，空表或坏行会保持 WAITING_PATROL_POINTS。',
          '请在「巡逻路线 (CSV)」页签添加真实航点并导出 CSV，且确认 YAML 的 patrol_csv 指向该文件。');
      }
    }
    if (usesCenterGoal && !usesSupplyGoal && ctx.sourceKind === 'blank') {
      add('warning', 'CENTER_CONFIG_CHECK', null, 'center_goal',
        '请核对 YAML 中的 center_goal_configured 与实际场地坐标',
        '原 center.yaml 坐标来自旧场地，直接上实车存在撞墙风险。',
        '使用自己的配置副本并核实坐标（当前配置状态：待核实）。');
    }

    return summarize(issues, ctx);
  }

  function summarize(issues, ctx) {
    const errors = issues.filter((i) => i.level === 'error');
    const unsupported = issues.filter((i) => i.level === 'unsupported');
    const warnings = issues.filter((i) => i.level === 'warning');
    const hasPublicGateWarning = warnings.some((w) => w.code === 'MISSING_PUBLIC_GATES');
    const canExportExecutable = errors.length === 0 && unsupported.length === 0;
    const trialRecommended = canExportExecutable && !hasPublicGateWarning;
    return {
      issues,
      errors,
      unsupported,
      warnings,
      canExportExecutable,
      trialRecommended,
      cppVerified: false,
      verdictText: !canExportExecutable
        ? `存在 ${errors.length} 个结构/类型错误、${unsupported.length} 个不支持项：已阻止标记为可执行 XML（仍可保存草稿或取回原文）。`
        : (warnings.length > 0
          ? `通过前端静态结构检查，但有 ${warnings.length} 项任务/环境风险待核实；尚未经本机 C++ BT 工厂加载验证。`
          : '通过前端静态结构检查；尚未经本机 C++ BehaviorTree.CPP v3 工厂加载验证。'),
      sourceKind: ctx.sourceKind || 'custom',
    };
  }

  const api = { validateTree };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.QygBtStudioValidator = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
