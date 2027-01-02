'use strict';

(function (globalScope) {
  const Model = (typeof module !== 'undefined' && module.exports)
    ? require('./bt_studio_model.js')
    : globalScope.QygBtStudioModel;
  const Xml = (typeof module !== 'undefined' && module.exports)
    ? require('./bt_studio_xml.js')
    : globalScope.QygBtStudioXml;
  const Params = (typeof module !== 'undefined' && module.exports)
    ? require('./bt_studio_params.js')
    : globalScope.QygBtStudioParams;
  const Csv = (typeof module !== 'undefined' && module.exports)
    ? require('./bt_studio_csv.js')
    : globalScope.QygBtStudioCsv;

  const PROJECT_FORMAT_VERSION = 2;

  const KNOWN_ARTIFACT_EXTS = ['.qygbt.json', '.xml', '.yaml', '.yml', '.csv', '.json'];

  function stripKnownArtifactExtensions(name) {
    let base = String(name ?? '').trim();
    let changed = true;
    while (changed && base) {
      changed = false;
      const lower = base.toLowerCase();
      for (const ext of KNOWN_ARTIFACT_EXTS) {
        if (lower.endsWith(ext) && base.length > ext.length) {
          base = base.slice(0, base.length - ext.length).trim();
          changed = true;
          break;
        }
      }
    }
    return base;
  }

  // 严格字符白名单：仅允许中英文、数字、空格、下划线、短横线与点（禁止 : / \ .. $ ` ; & | < > ? * ! 引号 括号 换行 等）。
  function validateProjectSlug(rawName) {
    const trimmed = String(rawName ?? '').trim();
    if (!trimmed) {
      return { ok: false, slug: '', error: '工程名称不能为空' };
    }
    if (!/^[A-Za-z0-9\u4E00-\u9FFF _.-]+$/.test(trimmed)) {
      return {
        ok: false,
        slug: '',
        error: '工程名称包含白名单之外的非法字符（仅允许中文、字母、数字、空格、_、-、.；不允许 : / \\ $ ; & | 引号 等）',
      };
    }
    if (trimmed.includes('..') || trimmed.startsWith('.') || trimmed.endsWith('.')) {
      return { ok: false, slug: '', error: '工程名称不能包含连续点 (..) 或以点开头/结尾' };
    }
    const stripped = stripKnownArtifactExtensions(trimmed);
    const slug = stripped.replace(/\s+/g, '_').replace(/^[._]+|[._]+$/g, '');
    if (!slug || slug === '.' || slug === '..') {
      return { ok: false, slug: '', error: '工程名称无效' };
    }
    return { ok: true, slug };
  }

  function safeSlug(raw, fallback) {
    const res = validateProjectSlug(raw);
    if (res.ok) return res.slug;
    const stripped = stripKnownArtifactExtensions(raw || fallback || 'decision_project');
    return stripped
      .replace(/[^A-Za-z0-9\u4E00-\u9FFF._-]+/g, '_')
      .replace(/\.{2,}/g, '_')
      .replace(/^[._]+|[._]+$/g, '') || (fallback || 'decision_project');
  }

  // 统一所有产物文件名生成（XML、YAML、CSV、工程 JSON、启动命令、离线验证命令共用同一规则）。
  function buildArtifactFilename(rawName, ext, fallback) {
    const cleanExt = String(ext || '').trim();
    const base = safeSlug(rawName, fallback || 'decision_project');
    if (!cleanExt) return base;
    if (cleanExt === '_waypoints.csv') {
      const noWp = base.replace(/_waypoints$/i, '') || (fallback || 'decision_project');
      return noWp + '_waypoints.csv';
    }
    return base + cleanExt;
  }

  function buildArtifactFilenames(rawName, fallback) {
    const slugCheck = validateProjectSlug(rawName);
    const base = slugCheck.ok ? slugCheck.slug : safeSlug(rawName, fallback || 'decision_project');
    const wpBase = base.replace(/_waypoints$/i, '') || (fallback || 'decision_project');
    return {
      valid: slugCheck.ok,
      error: slugCheck.ok ? '' : slugCheck.error,
      slug: base,
      xmlFilename: base + '.xml',
      yamlFilename: base + '.yaml',
      csvFilename: wpBase + '_waypoints.csv',
      projectJsonFilename: base + '.qygbt.json',
      rawXmlFilename: base + '_原文.xml',
    };
  }

  function shellSingleQuote(str) {
    return "'" + String(str).replace(/'/g, "'\\''") + "'";
  }

  function isPersonalOrAbsolutePath(rawPath) {
    const s = String(rawPath ?? '').trim();
    if (!s) return false;
    return s.startsWith('/') ||
      /^[A-Za-z]:[\\/]/.test(s) ||
      s.startsWith('~') ||
      s.includes('$HOME') ||
      s.includes('${HOME}') ||
      s.includes('/home/') ||
      s.includes('/Users/');
  }

  function sanitizeSourceLabelForShare(label) {
    const s = String(label ?? '').trim();
    if (!s) return '共享决策工程';
    if (!isPersonalOrAbsolutePath(s) && !s.includes('\\') && !s.includes('/')) {
      return s;
    }
    // 仅保留末段文件名，绝不泄露本机目录结构
    const m = /([^/\\]+\.(?:xml|json|yaml|yml|csv))$/i.exec(s);
    return m ? `本地文件 ${m[1]}` : '导入的决策工程';
  }

  function sanitizeParamsForShare(rawParams, portableCsvRef) {
    const p = Params.cloneParams(rawParams);
    let sanitizedPatrolCsv = false;
    if (p.patrol_csv && isPersonalOrAbsolutePath(p.patrol_csv)) {
      p.patrol_csv = portableCsvRef || '';
      sanitizedPatrolCsv = true;
    }
    return { params: p, sanitizedPatrolCsv };
  }

  function inspectTreeUsage(doc) {
    const out = {
      treeUsesSupply: false,
      treeUsesCenter: false,
      treeUsesPatrol: false,
      treeUsesVision: false,
    };
    if (!doc || !doc.nodes || !doc.rootId) return out;
    const ids = Model.collectSubtreeIds(doc, doc.rootId);
    for (const id of ids) {
      const n = doc.nodes[id];
      if (!n) continue;
      if (n.type === 'NeedsSupply') out.treeUsesSupply = true;
      if (n.type === 'PatrolPoints') out.treeUsesPatrol = true;
      if (n.type === 'PauseNavigationForVision' || n.type === 'HasValidTarget' || n.type === 'VisionPauseRequired') {
        out.treeUsesVision = true;
      }
      const goalVal = String(n.ports?.goal || '');
      if (goalVal === '{supply_goal}') out.treeUsesSupply = true;
      if (goalVal === '{center_goal}' || n.type === 'NavigateCenter') out.treeUsesCenter = true;
    }
    return out;
  }

  // 1) 真实 C++ 工厂创建签名：仅绑定 qyg_bt_tool 实际检验的输入（XML、CSV、map_frame、节点模型）。
  function computeFactoryVerificationSignature(ctx) {
    const p = ctx.params ? Params.cloneParams(ctx.params) : Params.createDefaultParams();
    const csvText = Csv.serializePatrolCsv(ctx.waypoints || []);
    return JSON.stringify({
      xml: String(ctx.currentXml || ''),
      csv: csvText,
      map_frame: String(p.map_frame || ''),
      node_model_hash: String(ctx.nodeModelSync?.manifestHash || ''),
      node_model_source: String(ctx.nodeModelSync?.source || ''),
    });
  }

  // 2) 整体部署验证签名：覆盖全部影响实际运行/部署的 19 项参数（含 supply_x、game_timeout_sec 等）、XML、CSV、节点模型与部署配置。
  function computeDeployVerificationSignature(ctx) {
    const p = ctx.params ? Params.cloneParams(ctx.params) : Params.createDefaultParams();
    const csvText = Csv.serializePatrolCsv(ctx.waypoints || []);
    return JSON.stringify({
      xml: String(ctx.currentXml || ''),
      csv: csvText,
      params: p,
      node_model_hash: String(ctx.nodeModelSync?.manifestHash || ''),
      node_model_source: String(ctx.nodeModelSync?.source || ''),
      launchFile: String(ctx.launchFile || ''),
      deployDir: String(ctx.deployDir || ''),
      externalCsvConfirmedPath: String(ctx.externalCsvConfirmedPath || ''),
    });
  }

  // 向后兼容导出名：默认指向完整部署验证签名。
  function computeVerificationSignature(ctx) {
    return computeDeployVerificationSignature(ctx);
  }

  // 构建工程封包（区分 local_draft 本地草稿/紧急备份 vs shared_export 共享工程 JSON）。
  // - local_draft：保留用户当前本机参数（含本机绝对路径）与未应用 XML 缓冲区。
  // - shared_export：脱敏清除本机绝对路径与个人目录，仅保留可迁移文件名引用；绝不写入 token 或实时裁判数据。
  function buildProjectEnvelope(ctx, options) {
    const opts = options || {};
    const target = opts.target === 'shared_export' ? 'shared_export' : 'local_draft';
    const now = new Date().toISOString();
    const names = buildArtifactFilenames(ctx.draftName || ctx.projectName, 'qyg_decision');

    let paramsOut = Params.cloneParams(ctx.params);
    let baseParamsOut = Params.cloneParams(ctx.baseParams);
    let sourceLabelOut = ctx.sourceLabel || '决策工程';
    let pathSanitized = false;
    let externalCsvConfirmedOut = String(ctx.externalCsvConfirmedPath || '').trim();

    if (target === 'shared_export') {
      const s1 = sanitizeParamsForShare(ctx.params, '');
      const s2 = sanitizeParamsForShare(ctx.baseParams, '');
      paramsOut = s1.params;
      baseParamsOut = s2.params;
      pathSanitized = s1.sanitizedPatrolCsv || s2.sanitizedPatrolCsv;
      sourceLabelOut = sanitizeSourceLabelForShare(sourceLabelOut);
      if (externalCsvConfirmedOut && isPersonalOrAbsolutePath(externalCsvConfirmedOut)) {
        externalCsvConfirmedOut = '';
        pathSanitized = true;
      }
    }

    const oldVenue = Params.normalizeOldVenueState(
      ctx.oldVenueUnconfirmed !== undefined ? ctx.oldVenueUnconfirmed : ctx.inheritedOldVenueCoords,
      paramsOut
    );
    const safeLaunchFile = (ctx.launchFile === 'center.launch.py' || ctx.launchFile === 'pvp.launch.py')
      ? ctx.launchFile
      : (ctx.sourceKind === 'center' ? 'center.launch.py' : 'pvp.launch.py');

    const env = {
      formatVersion: PROJECT_FORMAT_VERSION,
      exportKind: target,
      id: ctx.id,
      projectName: ctx.draftName || ctx.projectName || '未命名工程',
      draftName: ctx.draftName || ctx.projectName || '未命名工程',
      createdAt: ctx.createdAt || now,
      updatedAt: now,
      sourceKind: ctx.sourceKind || 'custom',
      sourceLabel: sourceLabelOut,
      launchFile: safeLaunchFile,
      nodeModelVersion: ctx.nodeModelSync?.manifestHash || 'builtin_v1',
      nodeModelSource: ctx.nodeModelSync?.source || 'offline_builtin',
      oldVenueUnconfirmed: oldVenue,
      inheritedOldVenueCoords: Boolean(oldVenue.center || oldVenue.supply),
      externalCsvConfirmedPath: externalCsvConfirmedOut,
      doc: Model.cloneDoc(ctx.doc),
      baseDoc: ctx.baseDoc ? Model.cloneDoc(ctx.baseDoc) : null,
      baseXml: ctx.baseXml || '',
      originalXml: ctx.originalXml || '',
      dirty: Boolean(ctx.dirty),
      readOnly: Boolean(ctx.readOnly),
      unsupportedReasons: Array.isArray(ctx.unsupportedReasons) ? ctx.unsupportedReasons.slice() : [],
      params: paramsOut,
      baseParams: baseParamsOut,
      csv: {
        waypoints: Csv.cloneWaypoints(ctx.waypoints),
        baseCsvText: typeof ctx.baseCsvText === 'string' ? ctx.baseCsvText : Csv.CSV_HEADER.join(',') + '\n',
      },
      artifacts: {
        xmlFilename: names.xmlFilename,
        yamlFilename: names.yamlFilename,
        csvFilename: names.csvFilename,
        projectJsonFilename: names.projectJsonFilename,
      },
    };
    if (pathSanitized) {
      env.portabilityNotice = '共享导出已移除原机器本机绝对路径（patrol_csv），导入目标设备后请重新填写实际部署绝对路径。';
    }
    if (ctx.xmlDirtyManual && typeof ctx.xmlBuffer === 'string') {
      env.xmlDirtyManual = true;
      env.xmlBuffer = ctx.xmlBuffer;
      if (ctx.xmlApplyError) env.xmlApplyError = ctx.xmlApplyError;
    }
    return env;
  }

  // 解析 v1（第一轮）与 v2（第二轮）工程 JSON；严格保持非法数值（null）不静默回退为 0。
  function parseProjectEnvelope(rawObj) {
    if (!rawObj || typeof rawObj !== 'object' || !rawObj.doc || !rawObj.doc.nodes || !rawObj.doc.rootId) {
      return { ok: false, error: '工程 JSON 缺少有效的行为树 doc 结构' };
    }
    const ver = Number(rawObj.formatVersion || 1);
    if (ver !== 1 && ver !== 2) {
      return { ok: false, error: `不支持的工程格式版本：${rawObj.formatVersion}` };
    }
    const name = rawObj.projectName || rawObj.draftName || '已恢复工程';
    const params = rawObj.params ? Params.cloneParams(rawObj.params) : Params.createDefaultParams();
    const baseParams = rawObj.baseParams ? Params.cloneParams(rawObj.baseParams) : Params.cloneParams(params);
    let waypoints = [];
    if (rawObj.csv && Array.isArray(rawObj.csv.waypoints)) {
      waypoints = rawObj.csv.waypoints.map((w) => Csv.createWaypoint(w));
    }
    const oldVenue = Params.normalizeOldVenueState(
      rawObj.oldVenueUnconfirmed !== undefined ? rawObj.oldVenueUnconfirmed : rawObj.inheritedOldVenueCoords,
      params
    );
    const launchFile = (rawObj.launchFile === 'center.launch.py' || rawObj.launchFile === 'pvp.launch.py')
      ? rawObj.launchFile
      : (rawObj.sourceKind === 'center' ? 'center.launch.py' : 'pvp.launch.py');
    const rawConfirmedCsv = typeof rawObj.externalCsvConfirmedPath === 'string' ? rawObj.externalCsvConfirmedPath.trim() : '';
    const externalCsvConfirmedPath = (rawConfirmedCsv && rawConfirmedCsv === String(params.patrol_csv || '').trim())
      ? rawConfirmedCsv
      : '';
    return {
      ok: true,
      formatVersion: ver,
      envelope: {
        id: rawObj.id || 'draft_' + Date.now(),
        draftName: name,
        projectName: name,
        createdAt: rawObj.createdAt || rawObj.updatedAt || new Date().toISOString(),
        updatedAt: rawObj.updatedAt || new Date().toISOString(),
        sourceKind: rawObj.sourceKind || 'imported',
        sourceLabel: rawObj.sourceLabel || (ver === 1 ? '第一轮工程 JSON (v1)' : '决策工程 JSON (v2)'),
        launchFile,
        nodeModelVersion: rawObj.nodeModelVersion || '',
        nodeModelSource: rawObj.nodeModelSource || '',
        oldVenueUnconfirmed: oldVenue,
        inheritedOldVenueCoords: Boolean(oldVenue.center || oldVenue.supply),
        externalCsvConfirmedPath,
        portabilityNotice: typeof rawObj.portabilityNotice === 'string' ? rawObj.portabilityNotice : '',
        doc: Model.cloneDoc(rawObj.doc),
        baseDoc: rawObj.baseDoc ? Model.cloneDoc(rawObj.baseDoc) : Model.cloneDoc(rawObj.doc),
        baseXml: typeof rawObj.baseXml === 'string' ? rawObj.baseXml : Xml.serializeBtXml(rawObj.doc),
        originalXml: typeof rawObj.originalXml === 'string' ? rawObj.originalXml : '',
        dirty: Boolean(rawObj.dirty),
        readOnly: Boolean(rawObj.readOnly),
        unsupportedReasons: Array.isArray(rawObj.unsupportedReasons) ? rawObj.unsupportedReasons.slice() : [],
        xmlDirtyManual: Boolean(rawObj.xmlDirtyManual && typeof rawObj.xmlBuffer === 'string'),
        xmlBuffer: typeof rawObj.xmlBuffer === 'string' ? rawObj.xmlBuffer : '',
        xmlApplyError: typeof rawObj.xmlApplyError === 'string' ? rawObj.xmlApplyError : '',
        params,
        baseParams,
        waypoints,
        baseCsvText: (rawObj.csv && typeof rawObj.csv.baseCsvText === 'string')
          ? rawObj.csv.baseCsvText
          : Csv.CSV_HEADER.join(',') + '\n',
      },
    };
  }

  function validateDeployDir(rawDir) {
    const dir = String(rawDir ?? '').trim();
    if (!dir) {
      return {
        ok: false,
        dir: '',
        error: '请填写目标机器上的实际绝对部署目录（例如 /opt/qyg_projects/pvp_supply）；编辑器不会猜测用户名或写入未展开的 $HOME / ~。',
      };
    }
    if (/[\r\n\0`$();&|<>?*!'"]/.test(dir)) {
      return { ok: false, dir, error: '部署目录包含非法字符或 Shell 元字符（禁止 $ ` ; & | ( ) < > ? * ! 引号 换行）' };
    }
    if (dir.startsWith('~') || dir.includes('$HOME') || dir.includes('${')) {
      return { ok: false, dir, error: '部署目录请填写已展开的实际绝对路径（以 / 开头），禁止使用 $HOME 或 ~，以确保与 YAML 内 patrol_csv 一致' };
    }
    if (!dir.startsWith('/')) {
      return { ok: false, dir, error: '部署目录必须是以 / 开头的目标机器绝对路径' };
    }
    const clean = dir.replace(/\/+$/, '') || '/';
    if (clean.split('/').includes('..')) {
      return { ok: false, dir: clean, error: '部署目录不允许包含上级目录跳转 (..)' };
    }
    if (clean === '/') {
      return { ok: false, dir: clean, error: '部署目录不能直接为根目录 /，请指定专用工程子目录' };
    }
    return { ok: true, dir: clean };
  }

  function buildLaunchCommands(opts) {
    const errors = [];
    const warnings = [];
    const names = buildArtifactFilenames(opts.projectName, 'pvp_supply');
    if (!names.valid) errors.push(names.error);
    const slug = names.slug;

    const dirCheck = validateDeployDir(opts.deployDir);
    if (!dirCheck.ok) errors.push(dirCheck.error);

    const launchFile = opts.launchFile;
    if (launchFile !== 'pvp.launch.py' && launchFile !== 'center.launch.py') {
      errors.push('Launch 入口仅允许 pvp.launch.py 或 center.launch.py');
    }

    const inputSource = opts.inputSource;
    if (inputSource !== 'web' && inputSource !== 'referee') {
      errors.push('input_source 仅允许 web 或 referee');
    }
    if (launchFile === 'center.launch.py' && inputSource === 'referee') {
      errors.push('center.launch.py 当前不支持 referee 真实裁判只读模式，请改用 web 或切换为 pvp.launch.py');
    }
    if (launchFile === 'center.launch.py' && String(opts.yamlInputSource || '') === 'referee') {
      errors.push('YAML 参数中 input_source=referee 与 center.launch.py（仅支持 web）冲突，请先在参数配置改为 web 或改用 pvp.launch.py');
    }

    const visionTopic = opts.visionTopic;
    if (visionTopic !== '/qyg/input/vision_target' && visionTopic !== '/armor_solver/cmd_gimbal') {
      errors.push('vision_topic 仅允许 /qyg/input/vision_target 或 /armor_solver/cmd_gimbal');
    }

    const mapFrame = String(opts.mapFrame ?? '').trim();
    if (!mapFrame || !/^[A-Za-z0-9_./-]+$/.test(mapFrame)) {
      errors.push('map_frame 坐标系名非法，仅允许字母、数字及 _ . / -');
    }

    const domainRaw = opts.rosDomainId;
    const domainNum = typeof domainRaw === 'number' ? domainRaw : Params.parseStrictFiniteNumber(domainRaw);
    if (domainNum === null || !Number.isInteger(domainNum) || domainNum < 0 || domainNum > 232) {
      errors.push('ROS_DOMAIN_ID 必须为 0–232 的整数');
    }

    const useWeb = opts.useWeb === false ? 'false' : 'true';
    const dir = dirCheck.ok ? dirCheck.dir : '';
    const xmlPath = dir ? `${dir}/${names.xmlFilename}` : '';
    const yamlPath = dir ? `${dir}/${names.yamlFilename}` : '';
    const csvPath = dir ? `${dir}/${names.csvFilename}` : '';

    if (opts.hasPatrol && opts.patrolCsvParam) {
      const paramPath = String(opts.patrolCsvParam).trim();
      const confirmedExternal = Boolean(opts.externalCsvConfirmedPath && opts.externalCsvConfirmedPath === paramPath);
      if (csvPath && paramPath !== csvPath && !confirmedExternal) {
        warnings.push(`YAML 中 patrol_csv="${paramPath}" 与本工程导出路径 "${csvPath}" 不一致，请一键同步或显式确认使用外部 CSV。`);
      }
    }

    if (errors.length > 0) {
      return {
        valid: false,
        errors,
        warnings,
        slug,
        filenames: names,
        xmlPath,
        yamlPath,
        csvPath,
        envPrefix: '',
        launchCmd: '',
        verifyCmd: '',
      };
    }

    const envPrefix = `export ROS_DOMAIN_ID=${domainNum}\nexport ROS_LOCALHOST_ONLY=1`;
    let launchCmd;
    if (launchFile === 'pvp.launch.py') {
      launchCmd = [
        `ros2 launch qyg_bt pvp.launch.py \\`,
        `  input_source:=${inputSource} \\`,
        `  use_web:=${useWeb} \\`,
        `  vision_topic:=${visionTopic} \\`,
        `  tree_xml:=${shellSingleQuote(xmlPath)} \\`,
        `  params_file:=${shellSingleQuote(yamlPath)}`,
      ].join('\n');
    } else {
      launchCmd = [
        `ros2 launch qyg_bt center.launch.py \\`,
        `  use_web:=${useWeb} \\`,
        `  vision_topic:=${visionTopic} \\`,
        `  tree_xml:=${shellSingleQuote(xmlPath)} \\`,
        `  params_file:=${shellSingleQuote(yamlPath)}`,
      ].join('\n');
    }

    const verifyCmd = opts.hasPatrol
      ? `ros2 run qyg_bt qyg_bt_tool --verify-xml ${shellSingleQuote(xmlPath)} --csv ${shellSingleQuote(csvPath)} --map-frame ${shellSingleQuote(mapFrame)}`
      : `ros2 run qyg_bt qyg_bt_tool --verify-xml ${shellSingleQuote(xmlPath)}`;

    return {
      valid: true,
      errors: [],
      warnings,
      slug,
      filenames: names,
      xmlPath,
      yamlPath,
      csvPath,
      envPrefix,
      launchCmd,
      verifyCmd,
    };
  }

  function checkProjectIntegrity(ctx) {
    const usage = inspectTreeUsage(ctx.doc);
    const launchFile = ctx.launchFile || 'pvp.launch.py';
    const oldVenue = Params.normalizeOldVenueState(
      ctx.oldVenueUnconfirmed !== undefined ? ctx.oldVenueUnconfirmed : ctx.inheritedOldVenueCoords,
      ctx.params
    );
    const paramVal = Params.validateParams(ctx.params, Object.assign({}, usage, {
      launchFile,
      oldVenueUnconfirmed: oldVenue,
    }));
    const csvVal = Csv.validateWaypoints(ctx.waypoints);
    const treeVal = ctx.validation || { errors: [], unsupported: [], warnings: [], canExportExecutable: false, trialRecommended: false };

    const issues = [];
    const seenKeys = new Set();
    const pushIssue = (item) => {
      const dedupKey = `${item.level}|${item.code || ''}|${item.nodeId || ''}|${item.title}`;
      if (seenKeys.has(dedupKey)) return;
      seenKeys.add(dedupKey);
      issues.push(item);
    };

    // 1) 完整继承行为树 errors / unsupported / warnings（保留节点定位与原级别）
    for (const i of treeVal.errors || []) pushIssue(Object.assign({ source: 'tree' }, i));
    for (const i of treeVal.unsupported || []) pushIssue(Object.assign({ source: 'tree' }, i));
    for (const i of treeVal.warnings || []) pushIssue(Object.assign({ source: 'tree' }, i));

    // 2) 手动未应用 XML 与最终导出一致性检查
    let finalXmlConsistent = true;
    if (ctx.xmlDirtyManual) {
      finalXmlConsistent = false;
      pushIssue({
        level: 'error',
        source: 'xml',
        code: 'UNAPPLIED_MANUAL_XML',
        nodeId: null,
        title: '存在尚未应用的手动 XML 修改',
        impact: '当前画布与手动 XML 文本不一致，禁止直接导出或部署。',
        fix: '请回到「行为树画布 → XML 实时预览」点击「应用到画布」或「放弃手动 XML 修改」。',
      });
    } else if (treeVal.canExportExecutable && typeof ctx.currentXml === 'string') {
      const reparsed = Xml.parseBtXml(ctx.currentXml);
      if (!reparsed.ok || reparsed.readOnly || !Xml.docsEquivalent(reparsed.doc, ctx.doc)) {
        finalXmlConsistent = false;
        pushIssue({
          level: 'error',
          source: 'xml',
          code: 'EXPORT_XML_MISMATCH',
          nodeId: null,
          title: '最终导出 XML 文本未通过合法性或树模型一致性核验',
          impact: '即将导出的 XML 存在非法字符或与已校验树不一致，已阻断导出。',
          fix: '请检查原始 XML 内容或修改并重新生成干净 XML。',
        });
      }
    }

    // 3) 节点模型同步差异
    if (ctx.nodeModelSync && ctx.nodeModelSync.available && !ctx.nodeModelSync.inSync) {
      pushIssue({
        level: 'warning',
        source: 'node_model',
        code: 'NODE_MODEL_DRIFT',
        nodeId: null,
        title: `Web 节点目录与本机 C++ 清单存在 ${ctx.nodeModelSync.mismatches.length} 项差异`,
        impact: '端口名、默认值或节点类型漂移可能导致真实工厂加载失败。',
        fix: ctx.nodeModelSync.mismatches.map((m) => m.message).slice(0, 3).join('；'),
      });
    }

    // 4) YAML 参数校验（与树提醒去重）
    const hasTreeSupplyWarn = (treeVal.warnings || []).some((w) => w.code === 'PVP_SUPPLY_CONFIG_MISSING');
    for (const e of paramVal.errors) {
      pushIssue({ level: 'error', source: 'yaml', code: 'YAML_' + e.key, nodeId: null, title: `YAML 参数错误：${e.title}`, fix: e.fix });
    }
    for (const w of paramVal.warnings) {
      if (w.key === 'supply_goal_configured' && hasTreeSupplyWarn) continue;
      pushIssue({ level: 'warning', source: 'yaml', code: 'YAML_WARN_' + w.key, nodeId: null, title: `YAML 参数提醒：${w.title}`, fix: w.fix });
    }

    // 5) CSV 航点与部署路径一致性校验（与树提醒去重）
    const hasTreeCsvWarn = (treeVal.warnings || []).some((w) => w.code === 'PATROL_CSV_CHECK');
    for (const e of csvVal.errors) {
      pushIssue({ level: 'error', source: 'csv', code: 'CSV_ROW_' + e.index, nodeId: null, title: `巡逻 CSV 错误：${e.title}`, fix: e.fix });
    }
    for (const w of csvVal.warnings) {
      if (w.index === -1 && hasTreeCsvWarn) continue;
      if (usage.treeUsesPatrol || w.index >= 0) {
        pushIssue({ level: 'warning', source: 'csv', code: 'CSV_WARN_' + w.index, nodeId: null, title: `巡逻 CSV 提示：${w.title}`, fix: w.fix });
      }
    }

    // 6) 自定义工程 patrol_csv 与实际导出 CSV 一致性检查（未同步且未显式确认使用外部 CSV 前禁止标为部署就绪）
    const names = buildArtifactFilenames(ctx.draftName, 'pvp_supply');
    const expectedCsvName = names.csvFilename;
    const deployDirCheck = ctx.deployDir ? validateDeployDir(ctx.deployDir) : { ok: false, dir: '' };
    const expectedCsvPath = deployDirCheck.ok ? `${deployDirCheck.dir}/${expectedCsvName}` : '';
    const patrolParamRaw = String(ctx.params?.patrol_csv || '').trim();
    const patrolPathInfo = Params.classifyPatrolCsvPath(patrolParamRaw);
    const externalCsvConfirmed = Boolean(
      patrolParamRaw &&
      ctx.externalCsvConfirmedPath &&
      String(ctx.externalCsvConfirmedPath).trim() === patrolParamRaw
    );
    let patrolPathReady = true;
    let patrolPathMismatch = false;
    if (usage.treeUsesPatrol) {
      if (patrolPathInfo.kind === 'shell_var' || patrolPathInfo.kind === 'invalid' || patrolPathInfo.kind === 'empty') {
        patrolPathReady = false;
      } else if ((ctx.waypoints || []).length > 0 && patrolParamRaw === 'config/pvp_waypoints.csv') {
        patrolPathReady = false;
        pushIssue({
          level: 'warning',
          source: 'deploy',
          code: 'PATROL_CSV_STILL_DEFAULT',
          nodeId: null,
          title: 'YAML 的 patrol_csv 仍指向包内默认 config/pvp_waypoints.csv（空表）',
          impact: '即使你在编辑器里配置了航点并导出 CSV，启动时仍会读取包内默认空表并停在 WAITING_PATROL_POINTS。',
          fix: deployDirCheck.ok
            ? `请点击下方一键同步将 patrol_csv 设为 ${expectedCsvPath}。`
            : `请先在下方填写目标机器绝对部署目录，再将 patrol_csv 设为 <目标目录>/${expectedCsvName}。`,
        });
      } else {
        const matchesDeploy = expectedCsvPath
          ? patrolParamRaw === expectedCsvPath
          : (patrolParamRaw.endsWith('/' + expectedCsvName) || patrolParamRaw === expectedCsvName);
        if (!matchesDeploy) {
          patrolPathMismatch = true;
          if (!externalCsvConfirmed) {
            patrolPathReady = false;
            pushIssue({
              level: 'warning',
              source: 'deploy',
              code: 'PATROL_CSV_DEPLOY_MISMATCH',
              nodeId: null,
              title: expectedCsvPath
                ? `YAML 中 patrol_csv (${patrolParamRaw}) 与当前工程导出文件 (${expectedCsvPath}) 不一致（未确认）`
                : `YAML 中 patrol_csv (${patrolParamRaw}) 指向外部路径，尚未同步本工程导出文件 (${expectedCsvName}) 或确认外部 CSV`,
              impact: '未同步且未显式确认使用外部 CSV 前，禁止标为部署就绪，避免启动时加载错点表。',
              fix: expectedCsvPath
                ? `请点击下方「同步 YAML 的 patrol_csv」或显式点击「确认使用外部 CSV」。`
                : `请填写目标机器部署目录后一键同步，或显式点击「确认使用外部 CSV」。`,
            });
          } else {
            pushIssue({
              level: 'warning',
              source: 'deploy',
              code: 'PATROL_CSV_EXTERNAL_CONFIRMED',
              nodeId: null,
              title: `已显式确认使用外部巡逻 CSV：${patrolParamRaw}`,
              impact: '部署时不会加载本工程导出的默认同名 CSV，请确保目标机器存在该外部 CSV。',
              fix: '如改用本工程导出点表，可随时点击下方一键同步。',
            });
          }
        }
      }
    }

    // 7) 区分真实 C++ 工厂创建签名与整体部署验证签名，明确五种状态：
    //    tool_unbuilt（工具未构建）/ not_verified（尚未验证）/ failed（验证失败）/ passed（验证通过）/ stale（验证结果已失效）
    const currentFactorySig = computeFactoryVerificationSignature(ctx);
    const currentDeploySig = computeDeployVerificationSignature(Object.assign({}, ctx, { launchFile }));
    const v = ctx.cppVerify || null;
    let factoryVerifyFresh = false;
    let deployVerifyFresh = false;
    let cppFactoryTier = 'not_verified';
    let csvVerifyTier = usage.treeUsesPatrol ? 'not_verified' : 'not_applicable';
    let deployVerifyState = 'not_verified';

    if (v && v.attempted) {
      if (v.tool_available === false || v.verification_level === 'tool_unbuilt') {
        cppFactoryTier = 'tool_unbuilt';
        if (usage.treeUsesPatrol) csvVerifyTier = 'tool_unbuilt';
        deployVerifyState = 'tool_unbuilt';
      } else {
        factoryVerifyFresh = Boolean(
          (v.factorySignature ? v.factorySignature === currentFactorySig : v.signature === currentDeploySig) &&
          !ctx.xmlDirtyManual
        );
        deployVerifyFresh = Boolean(v.signature === currentDeploySig && !ctx.xmlDirtyManual);
        if (!factoryVerifyFresh) {
          cppFactoryTier = 'stale';
          if (usage.treeUsesPatrol) csvVerifyTier = 'stale';
          deployVerifyState = 'stale';
        } else {
          cppFactoryTier = v.xml_factory_ok === true ? 'passed' : 'failed';
          if (v.csv_checked) {
            csvVerifyTier = v.csv_ok === true ? 'passed' : 'failed';
          } else {
            csvVerifyTier = usage.treeUsesPatrol ? 'not_verified' : 'not_applicable';
          }
          if (v.xml_factory_ok !== true || (v.csv_checked && v.csv_ok !== true) || v.ok !== true) {
            deployVerifyState = 'failed';
          } else if (!deployVerifyFresh) {
            deployVerifyState = 'stale';
          } else {
            deployVerifyState = 'passed';
          }
        }
      }
    }

    if (cppFactoryTier === 'failed') {
      pushIssue({
        level: 'error',
        source: 'cpp_factory',
        code: 'CPP_FACTORY_FAILED',
        nodeId: null,
        title: '真实 C++ 工厂加载验证未通过',
        impact: '行为树未通过本机 BehaviorTree.CPP v3 工厂加载校验，禁止标为可部署或建议试跑。',
        fix: ((v?.errors || []).join('；')) || '请修正节点注册、端口或黑板绑定错误后重新验证。',
      });
    }
    if (csvVerifyTier === 'failed') {
      pushIssue({
        level: 'error',
        source: 'cpp_csv',
        code: 'CPP_CSV_FAILED',
        nodeId: null,
        title: '真实 C++ 巡逻 CSV 解析未通过',
        impact: 'CSV 未通过 C++ loadPatrolCsv 校验，禁止标为可部署或建议试跑。',
        fix: ((v?.csv_errors || []).join('；')) || '请修正巡逻航点格式后重新验证。',
      });
    }
    if (deployVerifyState === 'failed' && cppFactoryTier !== 'failed' && csvVerifyTier !== 'failed') {
      pushIssue({
        level: 'error',
        source: 'cpp_factory',
        code: 'CPP_VERIFY_FAILED',
        nodeId: null,
        title: 'C++ 离线验证未通过或返回异常结果',
        impact: '离线验证存在异常（如 ticked 非 false、信号中断或输出矛盾），禁止标为可部署。',
        fix: ((v?.errors || []).join('；')) || '请检查 qyg_bt_tool 状态并重新验证。',
      });
    }

    const errors = issues.filter((i) => i.level === 'error' || i.level === 'unsupported');
    const warnings = issues.filter((i) => i.level === 'warning');

    const canSaveDraft = true;
    const canExportXml = Boolean(treeVal.canExportExecutable && finalXmlConsistent && !ctx.xmlDirtyManual);
    const canRunFactoryVerify = Boolean(!ctx.xmlDirtyManual && typeof ctx.currentXml === 'string' && ctx.currentXml.trim().length > 0);
    const cppOrCsvFailed = (cppFactoryTier === 'failed' || csvVerifyTier === 'failed' || deployVerifyState === 'failed');
    const canDeploy = Boolean(
      canExportXml &&
      finalXmlConsistent &&
      paramVal.ok &&
      csvVal.ok &&
      patrolPathReady &&
      (!usage.treeUsesPatrol || (ctx.waypoints && ctx.waypoints.length > 0)) &&
      !cppOrCsvFailed
    );
    const trialRecommended = Boolean(canDeploy && treeVal.trialRecommended && !cppOrCsvFailed);

    return {
      ok: errors.length === 0,
      usage,
      issues,
      errors,
      warnings,
      paramVal,
      csvVal,
      patrolPathReady,
      patrolPathMismatch,
      externalCsvConfirmed,
      expectedCsvPath,
      factoryVerificationSignature: currentFactorySig,
      verificationSignature: currentDeploySig,
      factoryVerifyFresh,
      verifyFresh: deployVerifyFresh,
      deployVerifyState,
      readiness: {
        canSaveDraft,
        canExportXml,
        canRunFactoryVerify,
        canDeploy,
        trialRecommended,
      },
      tiers: {
        staticCheck: (canExportXml && errors.length === 0) ? 'passed' : 'failed',
        cppFactory: cppFactoryTier,
        csvVerify: csvVerifyTier,
        yamlCheck: paramVal.ok ? 'passed' : 'failed',
        deployReady: canDeploy ? 'passed' : 'failed',
        simulation: 'not_verified',
        realRobot: 'not_verified',
      },
    };
  }

  function tierLabel(code) {
    if (code === 'passed') return { text: '验证通过', cls: 'online' };
    if (code === 'failed') return { text: '验证失败', cls: 'danger' };
    if (code === 'stale') return { text: '验证结果已失效', cls: 'warn' };
    if (code === 'tool_unbuilt') return { text: '未验证（工具未构建）', cls: 'warn' };
    if (code === 'not_applicable') return { text: '不适用（无巡逻）', cls: '' };
    return { text: '尚未验证', cls: 'warn' };
  }

  // ---------- Modular UI Renderer (Compact 4-Section Export & Deploy Drawer) ----------
  function renderProjectPanel(el, api) {
    const ctx = api.getContext();
    const launchCfg = api.getLaunchConfig();
    const integrity = checkProjectIntegrity(Object.assign({}, ctx, {
      deployDir: launchCfg.deployDir,
      launchFile: launchCfg.launchFile,
    }));
    const effectiveInputSource = launchCfg.launchFile === 'center.launch.py' ? 'web' : launchCfg.inputSource;
    const cmds = buildLaunchCommands({
      projectName: ctx.draftName,
      deployDir: launchCfg.deployDir,
      launchFile: launchCfg.launchFile,
      inputSource: effectiveInputSource,
      yamlInputSource: ctx.params?.input_source,
      useWeb: launchCfg.useWeb,
      visionTopic: launchCfg.visionTopic,
      rosDomainId: launchCfg.rosDomainId,
      hasPatrol: integrity.usage.treeUsesPatrol,
      mapFrame: ctx.params.map_frame,
      patrolCsvParam: ctx.params.patrol_csv,
      externalCsvConfirmedPath: ctx.externalCsvConfirmedPath,
    });
    const r = integrity.readiness;
    const ws = ctx.workbenchState;
    const runningTree = ws?.feedback?.tree_xml ? ws.feedback.tree_xml.split('/').pop() : null;
    const runningCard = ctx.workbenchConnected
      ? (runningTree ? `${runningTree}（${ws.feedback.has_patrol || ws.feedback.patrol ? '含巡逻' : '无巡逻'} · ${ws.mode?.input_source || '未知'}）` : '后端在线，等待决策反馈')
      : 'ROS 离线（仅本地编辑）';

    const tiers = [
      ['1. XML 静态', integrity.tiers.staticCheck],
      ['2. C++ 工厂', integrity.tiers.cppFactory],
      ['3. CSV 解析', integrity.tiers.csvVerify],
      ['4. YAML 参数', integrity.tiers.yamlCheck],
      ['5. 部署就绪', integrity.tiers.deployReady],
      ['6. 仿真验证', integrity.tiers.simulation],
      ['7. 实车验证', integrity.tiers.realRobot],
    ];

    const body = el('div', { className: 'bt-drawer-body' });

    // ==================== 1. 工程检查 ====================
    const sec1 = el('section', { className: 'bt-drawer-section', 'aria-label': '工程检查' }, [
      el('div', { className: 'bt-drawer-section-title' }, [
        el('span', { textContent: '1. 工程检查' }),
        el('span', {
          className: 'badge ' + (r.canDeploy ? (r.trialRecommended ? 'online' : 'warn') : 'danger'),
          textContent: r.canDeploy
            ? (r.trialRecommended ? '可部署 · 建议隔离试跑' : '可部署 · 存在提醒')
            : `未就绪（${integrity.errors.length} 错误 / ${integrity.warnings.length} 提醒）`,
        }),
      ]),
      el('div', { className: 'bt-tier-strip' }, [
        el('span', { className: 'badge online', textContent: '草稿可保存' }),
        el('span', { className: 'badge ' + (r.canExportXml ? 'online' : 'danger'), textContent: r.canExportXml ? 'XML 可导出' : 'XML 已阻断' }),
        el('span', { className: 'badge ' + (r.canDeploy ? 'online' : 'warn'), textContent: r.canDeploy ? '部署就绪' : '部署未就绪' }),
        el('span', { className: 'badge ' + (r.trialRecommended ? 'online' : 'danger'), textContent: r.trialRecommended ? '建议隔离试跑' : '不建议试跑' }),
      ]),
      el('button', {
        type: 'button',
        className: 'bt-btn primary',
        disabled: Boolean(ctx.cppVerifyBusy) || !r.canRunFactoryVerify,
        textContent: ctx.cppVerifyBusy ? '正在调用 C++ 工厂验证…' : '执行真实 C++ 工厂加载验证（不 tick）',
        onClick: () => api.runCppVerify(),
      }),
    ]);

    // C++ 验证结果条（严格区分 5 种状态与参数变更失效，绝不隐藏）
    if (ctx.cppVerify && ctx.cppVerify.attempted) {
      const v = ctx.cppVerify;
      let cls = 'notice error';
      let detail = '';
      if (v.tool_available === false || v.verification_level === 'tool_unbuilt') {
        detail = '未验证（工具未构建）：' + ((v.errors && v.errors.join('；')) || '本机尚未编译 qyg_bt_tool。');
      } else if (!integrity.factoryVerifyFresh) {
        detail = '验证结果已失效：XML、CSV、map_frame 或节点模型已变更，请重新验证。';
      } else if (v.ok && !integrity.verifyFresh) {
        cls = 'notice';
        detail = `C++ 工厂创建仍有效（${v.node_count} 节点，ticked=false），但 YAML 部署参数已变更，整体部署验证已失效，请重新复核。`;
      } else if (v.ok) {
        cls = 'notice';
        detail = `验证通过：真实 C++ 工厂创建 ${v.node_count} 节点（ticked=false` +
          (v.csv_checked ? `，CSV 解析通过 ${v.csv_point_count} 点` : '') + '；未代表仿真/实车通过）。';
      } else if (v.xml_factory_ok && v.csv_checked && !v.csv_ok) {
        detail = `XML 工厂通过（${v.node_count} 节点），但 CSV 解析失败（不可部署）：` + (v.csv_errors || []).join('；');
      } else {
        const tickedNote = v.ticked !== false ? `（ticked=${String(v.ticked)}）` : '';
        detail = `验证失败${tickedNote}：` + ((v.errors || []).concat(v.csv_errors || []).join('；') || v.error || '未知错误');
      }
      sec1.append(el('div', { className: cls, role: 'status', dataset: { cppVerifyBanner: 'true' }, textContent: detail }));
    }

    // 阻塞问题与重要警告直接展开展示，详细七级检查按需展开
    if (integrity.issues.length > 0) {
      const box = el('div', { className: 'bt-param-issues' });
      for (const issue of integrity.issues) {
        const lvlCls = issue.level === 'error' ? 'level-error' : (issue.level === 'unsupported' ? 'level-unsupported' : 'level-warning');
        const tagText = issue.level === 'error' ? '错误' : (issue.level === 'unsupported' ? '不支持' : '提醒');
        const advice = issue.fix || issue.suggestion || '';
        box.append(el('div', { className: 'bt-issue-item ' + lvlCls }, [
          el('strong', { textContent: `[${tagText}] ${issue.title}` }),
          advice ? el('small', { textContent: advice }) : null,
          issue.nodeId ? el('button', {
            type: 'button',
            className: 'bt-btn compact',
            textContent: '定位画布节点',
            onClick: () => api.focusTreeNode(issue.nodeId, issue.port),
          }) : null,
        ]));
      }
      sec1.append(box);
    }

    sec1.append(el('details', { className: 'bt-disclosure' }, [
      el('summary', {}, [
        el('span', { textContent: '展开七级验证明细与节点模型状态' }),
        el('span', { className: 'subtle', textContent: `${tiers.filter(([, c]) => c === 'passed').length}/7` }),
      ]),
      el('div', { className: 'bt-disclosure-body' }, [
        el('div', { className: 'bt-tier-strip' }, tiers.map(([label, code]) => {
          const info = tierLabel(code);
          return el('span', { className: 'badge ' + info.cls, textContent: `${label}：${info.text}` });
        })),
      ]),
    ]));
    body.append(sec1);

    // ==================== 2. 部署设置 ====================
    const sec2 = el('section', { className: 'bt-drawer-section', 'aria-label': '部署设置' }, [
      el('div', { className: 'bt-drawer-section-title' }, [
        el('span', { textContent: '2. 部署设置' }),
        el('span', { className: 'subtle', textContent: '不写入共享工程 JSON' }),
      ]),
      el('div', { className: 'bt-launch-form' }, [
        el('label', { className: 'bt-wp-cell bt-span-2' }, [
          el('span', { textContent: '目标机器绝对部署目录（禁止 $HOME / ~）' }),
          el('input', {
            type: 'text',
            value: launchCfg.deployDir || '',
            placeholder: '例如 /opt/qyg_projects/pvp_supply',
            dataset: { launchField: 'deployDir' },
            onChange: (e) => api.updateLaunchConfig({ deployDir: e.target.value.trim() }),
          }),
        ]),
        el('label', { className: 'bt-wp-cell' }, [
          el('span', { textContent: 'Launch 入口' }),
          (() => {
            const s = el('select', {
              dataset: { launchField: 'launchFile' },
              onChange: (e) => {
                const lf = e.target.value;
                api.updateLaunchConfig({
                  launchFile: lf,
                  inputSource: lf === 'center.launch.py' ? 'web' : launchCfg.inputSource,
                });
              },
            });
            for (const opt of ['pvp.launch.py', 'center.launch.py']) {
              const o = el('option', { value: opt, textContent: opt });
              if (launchCfg.launchFile === opt) o.selected = true;
              s.append(o);
            }
            return s;
          })(),
        ]),
        el('label', { className: 'bt-wp-cell' }, [
          el('span', { textContent: '裁判输入源' }),
          (() => {
            const isCenter = launchCfg.launchFile === 'center.launch.py';
            const s = el('select', {
              disabled: isCenter,
              dataset: { launchField: 'inputSource' },
              onChange: (e) => api.updateLaunchConfig({ inputSource: e.target.value }),
            });
            const opts = isCenter
              ? [['web', 'web（center 仅支持）']]
              : [['web', 'web（模拟测试）'], ['referee', 'referee（真实裁判）']];
            for (const opt of opts) {
              const o = el('option', { value: opt[0], textContent: opt[1] });
              if (effectiveInputSource === opt[0]) o.selected = true;
              s.append(o);
            }
            return s;
          })(),
        ]),
        el('label', { className: 'bt-wp-cell' }, [
          el('span', { textContent: '视觉话题 (vision_topic)' }),
          (() => {
            const s = el('select', {
              dataset: { launchField: 'visionTopic' },
              onChange: (e) => api.updateLaunchConfig({ visionTopic: e.target.value }),
            });
            for (const opt of ['/qyg/input/vision_target', '/armor_solver/cmd_gimbal']) {
              const o = el('option', { value: opt, textContent: opt });
              if (launchCfg.visionTopic === opt) o.selected = true;
              s.append(o);
            }
            return s;
          })(),
        ]),
        el('label', { className: 'bt-wp-cell' }, [
          el('span', { textContent: 'ROS_DOMAIN_ID (0–232)' }),
          el('input', {
            type: 'number',
            value: String(launchCfg.rosDomainId),
            dataset: { launchField: 'rosDomainId' },
            onChange: (e) => api.updateLaunchConfig({ rosDomainId: Params.parseStrictFiniteNumber(e.target.value) }),
          }),
        ]),
      ]),
      integrity.usage.treeUsesPatrol && (cmds.csvPath || integrity.patrolPathMismatch) ? el('div', { className: 'bt-bar-actions' }, [
        cmds.csvPath ? el('button', {
          type: 'button',
          className: 'bt-btn compact',
          dataset: { syncPatrolCsv: 'true' },
          textContent: `同步 patrol_csv 为部署路径`,
          title: cmds.csvPath,
          onClick: () => api.syncPatrolCsvPath(cmds.csvPath),
        }) : null,
        integrity.patrolPathMismatch && String(ctx.params?.patrol_csv || '').trim() ? el('button', {
          type: 'button',
          className: 'bt-btn compact' + (integrity.externalCsvConfirmed ? '' : ' primary'),
          dataset: { confirmExternalCsv: 'true' },
          textContent: integrity.externalCsvConfirmed ? '已确认外部 CSV（撤销）' : '确认使用外部 CSV',
          title: String(ctx.params.patrol_csv).trim(),
          onClick: () => api.confirmExternalCsv?.(integrity.externalCsvConfirmed ? '' : String(ctx.params.patrol_csv).trim()),
        }) : null,
      ]) : null,
    ]);
    body.append(sec2);

    // ==================== 3. 文件导出 ====================
    const sec3 = el('section', { className: 'bt-drawer-section', 'aria-label': '文件导出' }, [
      el('div', { className: 'bt-drawer-section-title' }, [
        el('span', { textContent: '3. 文件导出与工程' }),
        el('span', { className: 'subtle', textContent: '共享导出自动脱敏本机路径' }),
      ]),
      el('div', { className: 'bt-export-grid' }, [
        el('button', { type: 'button', className: 'bt-btn primary', disabled: !r.canExportXml, textContent: '导出 XML', onClick: () => api.exportXml() }),
        el('button', { type: 'button', className: 'bt-btn', disabled: !integrity.paramVal.ok, textContent: '导出 YAML', onClick: () => api.exportYaml() }),
        el('button', { type: 'button', className: 'bt-btn', disabled: !integrity.csvVal.ok, textContent: '导出 CSV', onClick: () => api.exportCsv() }),
        el('button', { type: 'button', className: 'bt-btn', textContent: '导出共享工程 JSON', onClick: () => api.exportProjectJson() }),
        el('button', { type: 'button', className: 'bt-btn', textContent: '导入工程 JSON', onClick: () => api.importProject() }),
        el('button', { type: 'button', className: 'bt-btn', textContent: '保存本地副本', onClick: () => api.saveCopy() }),
        el('button', { type: 'button', className: 'bt-btn', textContent: '新建空白工程', onClick: () => api.newProject() }),
      ]),
      el('div', { className: 'bt-three-state-mini' }, [
        el('span', { textContent: `编辑中：${ctx.draftName}（${Model.countNodes(ctx.doc)} 节点）` }),
        el('span', { textContent: `最近导出：${ctx.lastExport ? ctx.lastExport.filename : '本会话未导出'}` }),
        el('span', { textContent: `ROS 运行中：${runningCard}` }),
      ]),
    ]);
    body.append(sec3);

    // ==================== 4. 启动命令 ====================
    const sec4 = el('section', { className: 'bt-drawer-section', 'aria-label': '启动命令' }, [
      el('div', { className: 'bt-drawer-section-title' }, [
        el('span', { textContent: '4. 启动命令（仅复制，不执行）' }),
      ]),
      !cmds.valid ? el('div', { className: 'bt-issue-item level-error', dataset: { launchCmdInvalid: 'true' } }, [
        el('strong', { textContent: '参数未通过校验，已禁止复制启动命令：' }),
        ...cmds.errors.map((err) => el('small', { textContent: '• ' + err })),
      ]) : null,
      cmds.valid && cmds.warnings.length ? el('div', { className: 'bt-issue-item level-warning' }, [
        ...cmds.warnings.map((w) => el('small', { textContent: '• ' + w })),
      ]) : null,
      el('div', { className: 'bt-cmd-block' }, [
        el('div', { className: 'bt-pane-header' }, [
          el('small', { className: 'subtle', textContent: '离线 C++ 验证命令' }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact',
            disabled: !cmds.valid,
            textContent: '复制验证命令',
            onClick: () => api.copyText(cmds.verifyCmd, '已复制离线 C++ 验证命令。'),
          }),
        ]),
        el('pre', { className: 'bt-code-preview', textContent: cmds.valid ? cmds.verifyCmd : '# 请先填写合法目标部署目录与工程名' }),
      ]),
      el('div', { className: 'bt-cmd-block' }, [
        el('div', { className: 'bt-pane-header' }, [
          el('small', { className: 'subtle', textContent: 'ROS 2 隔离启动命令' }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact primary',
            disabled: !cmds.valid,
            textContent: '复制启动命令',
            onClick: () => api.copyText(`${cmds.envPrefix}\n${cmds.launchCmd}`, '已复制 ROS 2 启动命令。'),
          }),
        ]),
        el('pre', { className: 'bt-code-preview', textContent: cmds.valid ? `${cmds.envPrefix}\n${cmds.launchCmd}` : '# 修正上方参数错误后生成' }),
      ]),
    ]);
    body.append(sec4);

    return body;
  }

  const api = {
    PROJECT_FORMAT_VERSION,
    validateProjectSlug,
    safeSlug,
    buildArtifactFilename,
    buildArtifactFilenames,
    shellSingleQuote,
    validateDeployDir,
    isPersonalOrAbsolutePath,
    inspectTreeUsage,
    computeFactoryVerificationSignature,
    computeDeployVerificationSignature,
    computeVerificationSignature,
    buildProjectEnvelope,
    parseProjectEnvelope,
    checkProjectIntegrity,
    buildLaunchCommands,
    renderProjectPanel,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.QygBtStudioProject = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
