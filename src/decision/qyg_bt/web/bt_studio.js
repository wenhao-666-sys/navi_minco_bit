'use strict';

(function (globalScope) {
  const Model = globalScope.QygBtStudioModel;
  const Xml = globalScope.QygBtStudioXml;
  const Validator = globalScope.QygBtStudioValidator;
  const Params = globalScope.QygBtStudioParams || null;
  const Csv = globalScope.QygBtStudioCsv || null;
  const Project = globalScope.QygBtStudioProject || null;

  const STORAGE_KEY = 'qyg_bt_studio_drafts_v1';
  const MAX_HISTORY = 80;

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'draggable') {
          node.draggable = Boolean(v);
          node.setAttribute('draggable', v ? 'true' : 'false');
          continue;
        }
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className') node.className = v;
        else if (k === 'textContent') node.textContent = v;
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) node.setAttribute(k, '');
        else node.setAttribute(k, String(v));
      }
    }
    if (children) {
      for (const child of Array.isArray(children) ? children : [children]) {
        if (child === undefined || child === null || child === false) continue;
        node.append(typeof child === 'string' ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    }
    return node;
  }

  // 简洁线性 SVG 图标集（零外部依赖，匹配浅深色与设计稿风格）
  const ICON_SHAPES = {
    sequence: [['path', { d: 'M3 5.5h9.5M10 3l2.5 2.5L10 8' }], ['path', { d: 'M13 10.5H3.5M6 8l-2.5 2.5L6 13' }]],
    fallback: [['path', { d: 'M4 3v10M4 7.5h4.5l3.5-3.5M8.5 7.5l3.5 3.5' }], ['path', { d: 'M10 4h2v2M10 11h2V9' }]],
    flag: [['path', { d: 'M3.5 14V2.5M3.5 3h8.5l-1.5 3 1.5 3H3.5' }]],
    heart: [['path', { d: 'M8 13.4s-5-3.2-5-6.7A2.8 2.8 0 0 1 8 4.8a2.8 2.8 0 0 1 5 1.9c0 3.5-5 6.7-5 6.7z' }], ['path', { d: 'M5.5 7.8h1.4l.8-1.4.9 2.6.8-1.2h1.2' }]],
    shield: [['path', { d: 'M8 2l5 2v4c0 3.2-2.1 5.3-5 6-2.9-.7-5-2.8-5-6V4l5-2z' }], ['path', { d: 'M8 5.8v4.4M5.8 8h4.4' }]],
    eye: [['path', { d: 'M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4z' }], ['circle', { cx: '8', cy: '8', r: '1.9' }]],
    clock: [['circle', { cx: '8', cy: '8', r: '5.8' }], ['path', { d: 'M8 4.8V8l2.2 1.4' }]],
    pause: [['circle', { cx: '8', cy: '8', r: '5.8' }], ['path', { d: 'M6.5 5.6v4.8M9.5 5.6v4.8' }]],
    nav: [['path', { d: 'M13.5 2.5L2.5 7.2l4.6 1.7 1.7 4.6 4.7-11z' }]],
    loop: [['path', { d: 'M12.5 6.2A4.8 4.8 0 0 0 4 5.4M3.5 9.8A4.8 4.8 0 0 0 12 10.6' }], ['path', { d: 'M12.6 3.5v2.8H9.8M3.4 12.5V9.7h2.8' }]],
    combo: [['rect', { x: '2.5', y: '2.5', width: '5', height: '5', rx: '1.2' }], ['rect', { x: '8.5', y: '8.5', width: '5', height: '5', rx: '1.2' }], ['path', { d: 'M9.5 4h3v3M6.5 12h-3V9' }]],
    unknown: [['path', { d: 'M8 2.4L14 13H2L8 2.4z' }], ['path', { d: 'M8 6.4v3.2M8 11.2h.01' }]],
    undo: [['path', { d: 'M4.5 6.5H10a3.5 3.5 0 1 1 0 7H6.5' }], ['path', { d: 'M6.8 4L4.2 6.5 6.8 9' }]],
    redo: [['path', { d: 'M11.5 6.5H6a3.5 3.5 0 1 0 0 7h3.5' }], ['path', { d: 'M9.2 4l2.6 2.5L9.2 9' }]],
    layout: [['rect', { x: '5.5', y: '2', width: '5', height: '3.2', rx: '0.8' }], ['rect', { x: '1.8', y: '10.8', width: '4.6', height: '3.2', rx: '0.8' }], ['rect', { x: '9.6', y: '10.8', width: '4.6', height: '3.2', rx: '0.8' }], ['path', { d: 'M8 5.2v2.6M4.1 10.8V7.8h7.8v3' }]],
    expand: [['path', { d: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10' }]],
    fit: [['path', { d: 'M2.5 5.5V3a.5.5 0 0 1 .5-.5h2.5M10.5 2.5H13a.5.5 0 0 1 .5.5v2.5M13.5 10.5V13a.5.5 0 0 1-.5.5h-2.5M5.5 13.5H3a.5.5 0 0 1-.5-.5v-2.5' }], ['circle', { cx: '8', cy: '8', r: '1.5' }]],
    sidebar: [['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '2' }], ['path', { d: 'M6 2.5v11' }]],
    search: [['circle', { cx: '7.2', cy: '7.2', r: '4.5' }], ['path', { d: 'M10.6 10.6l3 3' }]],
    chevron: [['polyline', { points: '4.5 6 8 9.6 11.5 6' }]],
    code: [['polyline', { points: '5.5 4.5 2 8 5.5 11.5' }], ['polyline', { points: '10.5 4.5 14 8 10.5 11.5' }], ['path', { d: 'M9 3.5l-2 9' }]],
    list: [['path', { d: 'M5.5 4.5h8M5.5 8h8M5.5 11.5h8' }], ['circle', { cx: '2.8', cy: '4.5', r: '0.8' }], ['circle', { cx: '2.8', cy: '8', r: '0.8' }], ['circle', { cx: '2.8', cy: '11.5', r: '0.8' }]],
    route: [['circle', { cx: '4', cy: '11.5', r: '2' }], ['circle', { cx: '12', cy: '4.5', r: '2' }], ['path', { d: 'M5.8 10.5C8 9.5 8 6.5 10.2 5.5' }]],
    target: [['circle', { cx: '8', cy: '8', r: '5.5' }], ['circle', { cx: '8', cy: '8', r: '2.2' }], ['path', { d: 'M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2' }]],
    sliders: [['path', { d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11' }], ['circle', { cx: '5.5', cy: '4.5', r: '1.4' }], ['circle', { cx: '10.5', cy: '8', r: '1.4' }], ['circle', { cx: '6.5', cy: '11.5', r: '1.4' }]],
  };

  function iconKeyForNode(type, cat) {
    if (type === 'ReactiveSequence' || type === 'Sequence' || type === 'SequenceStar') return 'sequence';
    if (type === 'ReactiveFallback' || type === 'Fallback') return 'fallback';
    if (type === 'GameReady') return 'flag';
    if (type === 'RobotHealthReady') return 'heart';
    if (type === 'NeedsSupply') return 'shield';
    if (type === 'HasValidTarget') return 'eye';
    if (type === 'VisionPauseRequired') return 'clock';
    if (type === 'PauseNavigationForVision') return 'pause';
    if (type === 'NavigateToGoal') return 'nav';
    if (type === 'PatrolPoints') return 'loop';
    if (cat === 'control') return 'sequence';
    if (cat === 'condition') return 'flag';
    if (cat === 'action') return 'nav';
    if (cat === 'decorator') return 'loop';
    return 'unknown';
  }

  function makeIcon(name, extraClass) {
    const svg = svgEl('svg', {
      class: 'ui-ico' + (extraClass ? ' ' + extraClass : ''),
      viewBox: '0 0 16 16',
      'aria-hidden': 'true',
    });
    const shapes = ICON_SHAPES[name] || ICON_SHAPES.unknown;
    for (const [tag, attrs] of shapes) {
      svg.append(svgEl(tag, attrs));
    }
    return svg;
  }

  function formatTime(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleString('zh-CN', { hour12: false });
    } catch (_) {
      return iso;
    }
  }

  function safeFilename(raw, ext) {
    if (Project && Project.buildArtifactFilename) {
      return Project.buildArtifactFilename(raw, ext, 'decision_tree');
    }
    const base = String(raw || 'decision_tree')
      .trim()
      .replace(/[^A-Za-z0-9\u4E00-\u9FFF._-]+/g, '_')
      .replace(/\.{2,}/g, '_')
      .replace(/^[._]+|[._]+$/g, '') || 'decision_tree';
    return base.endsWith(ext) ? base : base + ext;
  }

  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function createStudio(rootEl) {
    const state = {
      draftId: 'draft_' + Date.now(),
      draftName: '空白决策草稿',
      createdAt: new Date().toISOString(),
      sourceKind: 'blank', // 'blank' | 'center' | 'pvp' | 'imported'
      sourceLabel: '空白骨架',
      activeSubTab: 'canvas', // 'canvas' | 'params' | 'csv'
      configCategory: 'match', // 'match' | 'vision' | 'center' | 'supply' | 'csv' | 'nav'
      csvShowAdvanced: false,
      deployDrawerOpen: false,
      projectMenuOpen: false,
      focusMode: false,
      dockExpanded: false,
      inspectorOpen: false,
      inspectorPinned: false,
      doc: Model.createEmptySkeleton('CustomMission'),
      baseDoc: null,
      baseXml: '',
      originalXml: '',
      dirty: false,
      readOnly: false,
      unsupportedReasons: [],
      params: Params ? Params.createDefaultParams() : {},
      baseParams: Params ? Params.createDefaultParams() : {},
      oldVenueUnconfirmed: { center: false, supply: false },
      externalCsvConfirmedPath: '',
      waypoints: [],
      baseCsvText: Csv ? Csv.CSV_HEADER.join(',') + '\n' : '',
      nodeModelSync: null,
      cppVerify: null,
      cppVerifyBusy: false,
      cppVerifySeq: 0,
      lastExport: null,
      launchConfig: {
        deployDir: '',
        launchFile: 'pvp.launch.py',
        inputSource: 'web',
        useWeb: true,
        visionTopic: '/qyg/input/vision_target',
        rosDomainId: 87,
      },
      selectedId: 'n1',
      focusedPort: null,
      highlightBbKey: null,
      collapsed: new Set(),
      visualOffsets: {}, // 仅用于画布拖拽视觉微调，绝不写入运行 XML，也不影响 children 顺序
      pan: { x: 24, y: 20 },
      zoom: 1,
      history: [],
      future: [],
      paletteSearch: '',
      collapsedGroups: new Set(),
      inspectorTab: 'props', // 'props' | 'bb'
      dockTab: 'issues', // 'issues' | 'xml' | 'diff' | 'feedback'
      hideLeft: false,
      hideRight: false,
      showDrafts: false,
      xmlBuffer: '',
      xmlDirtyManual: false,
      xmlApplyError: '',
      dragPayload: null, // { kind: 'palette'|'combo'|'node', type?, comboId?, nodeId? }
      seeds: {
        center: null, pvp: null, centerXml: '', pvpXml: '',
        centerYaml: '', pvpYaml: '', pvpCsv: '',
        loaded: false, error: '',
      },
      combos: [],
      workbenchState: null,
      workbenchConnected: false,
      statusMessage: '',
      statusError: false,
      lastSavedAt: null,
      storageError: '',
      pendingXmlGuard: null, // { actionLabel, proceed: fn }
      validation: null,
    };

    state.baseDoc = Model.cloneDoc(state.doc);
    state.baseXml = Xml.serializeBtXml(state.doc);
    state.xmlBuffer = state.baseXml;

    // ---------- Local Draft Persistence (offline-safe, never stores token or ROS secrets) ----------
    function loadSavedDrafts() {
      try {
        const raw = globalScope.localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        return [];
      }
    }

    function writeSavedDrafts(list) {
      try {
        globalScope.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 20)));
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: (err && err.message) ? err.message : '浏览器 localStorage 不可用或配额已满',
        };
      }
    }

    function currentFactoryVerificationSignature() {
      const curXml = currentExportXml();
      if (Project && Project.computeFactoryVerificationSignature) {
        return Project.computeFactoryVerificationSignature({
          currentXml: curXml,
          waypoints: state.waypoints,
          params: state.params,
          nodeModelSync: state.nodeModelSync,
        });
      }
      return curXml;
    }

    function currentVerificationSignature() {
      const curXml = currentExportXml();
      if (Project && Project.computeDeployVerificationSignature) {
        return Project.computeDeployVerificationSignature({
          currentXml: curXml,
          waypoints: state.waypoints,
          params: state.params,
          nodeModelSync: state.nodeModelSync,
          launchFile: state.launchConfig.launchFile,
          deployDir: state.launchConfig.deployDir,
          externalCsvConfirmedPath: state.externalCsvConfirmedPath,
        });
      }
      return curXml;
    }

    function buildDraftEnvelope(overrideId, overrideName, options) {
      if (Project) {
        return Project.buildProjectEnvelope({
          id: overrideId || state.draftId,
          draftName: overrideName || state.draftName,
          createdAt: state.createdAt,
          sourceKind: state.sourceKind,
          sourceLabel: state.sourceLabel,
          launchFile: state.launchConfig.launchFile,
          nodeModelSync: state.nodeModelSync,
          oldVenueUnconfirmed: state.oldVenueUnconfirmed,
          externalCsvConfirmedPath: state.externalCsvConfirmedPath,
          doc: state.doc,
          baseDoc: state.baseDoc,
          baseXml: state.baseXml,
          originalXml: state.originalXml,
          dirty: state.dirty,
          readOnly: state.readOnly,
          unsupportedReasons: state.unsupportedReasons,
          xmlDirtyManual: state.xmlDirtyManual,
          xmlBuffer: state.xmlBuffer,
          xmlApplyError: state.xmlApplyError,
          params: state.params,
          baseParams: state.baseParams,
          waypoints: state.waypoints,
          baseCsvText: state.baseCsvText,
        }, options || { target: 'local_draft' });
      }
      const env = {
        formatVersion: Model.FORMAT_VERSION,
        id: overrideId || state.draftId,
        draftName: overrideName || state.draftName,
        sourceKind: state.sourceKind,
        sourceLabel: state.sourceLabel,
        updatedAt: new Date().toISOString(),
        doc: Model.cloneDoc(state.doc),
        baseDoc: state.baseDoc ? Model.cloneDoc(state.baseDoc) : null,
        baseXml: state.baseXml || '',
        originalXml: state.originalXml || '',
        dirty: Boolean(state.dirty),
        readOnly: Boolean(state.readOnly),
        unsupportedReasons: state.unsupportedReasons.slice(),
      };
      if (state.xmlDirtyManual && typeof state.xmlBuffer === 'string') {
        env.xmlDirtyManual = true;
        env.xmlBuffer = state.xmlBuffer;
        if (state.xmlApplyError) env.xmlApplyError = state.xmlApplyError;
      }
      return env;
    }

    function persistCurrentDraft(asNewCopy) {
      const list = loadSavedDrafts();
      const id = asNewCopy ? 'draft_' + Date.now() + '_' + Math.floor(Math.random() * 1000) : state.draftId;
      const name = asNewCopy ? state.draftName + '_副本' : state.draftName;
      const env = buildDraftEnvelope(id, name);
      const next = [env, ...list.filter((d) => d.id !== env.id)];
      const res = writeSavedDrafts(next);
      if (!res.ok) {
        state.storageError = `浏览器本地草稿保存失败（${res.error}）：当前修改尚未写入 localStorage，请立即点击「下载工程 JSON」或「导出 XML」备份。`;
        return { ok: false, env, error: res.error };
      }
      if (asNewCopy) {
        state.draftId = id;
        state.draftName = name;
      }
      state.storageError = '';
      state.lastSavedAt = env.updatedAt;
      return { ok: true, env };
    }

    // 当手工 XML 存在未应用修改时，禁止静默覆盖或导出旧画布；显式拦截并提供「应用到画布 / 放弃手动 XML 并继续」。
    function guardManualXml(actionLabel, proceedFn) {
      if (!state.xmlDirtyManual) {
        return proceedFn();
      }
      state.pendingXmlGuard = { actionLabel, proceed: proceedFn };
      state.dockTab = 'xml';
      setStatus(
        `检测到尚未应用的手动 XML 修改，已暂停「${actionLabel}」以防文本丢失；请先点击「应用到画布」或「放弃手动 XML 并继续」。`,
        true
      );
      render();
      return false;
    }

    function discardManualXmlAndProceed() {
      const pending = state.pendingXmlGuard;
      state.pendingXmlGuard = null;
      state.xmlDirtyManual = false;
      state.xmlApplyError = '';
      state.xmlBuffer = currentExportXml();
      if (pending && typeof pending.proceed === 'function') {
        pending.proceed();
      } else {
        setStatus('已放弃未应用的手动 XML 修改并恢复画布内容。', false);
        render();
      }
    }

    function restoreDraftEnvelope(rawEnv) {
      let env = rawEnv;
      if (Project) {
        const parsed = Project.parseProjectEnvelope(rawEnv);
        if (!parsed.ok) {
          setStatus('工程/草稿格式无效：' + parsed.error, true);
          return false;
        }
        env = parsed.envelope;
      } else if (!env || !env.doc || !env.doc.nodes || !env.doc.rootId) {
        setStatus('草稿格式无效，未能恢复。', true);
        return false;
      }
      state.draftId = env.id || 'draft_' + Date.now();
      state.draftName = env.draftName || '已恢复草稿';
      state.createdAt = env.createdAt || env.updatedAt || new Date().toISOString();
      state.sourceKind = env.sourceKind || 'imported';
      state.sourceLabel = env.sourceLabel || '本地草稿';
      state.doc = Model.cloneDoc(env.doc);
      state.baseDoc = env.baseDoc ? Model.cloneDoc(env.baseDoc) : Model.cloneDoc(env.doc);
      state.baseXml = typeof env.baseXml === 'string' ? env.baseXml : Xml.serializeBtXml(state.baseDoc);
      state.originalXml = typeof env.originalXml === 'string' ? env.originalXml : '';
      state.dirty = Boolean(env.dirty);
      state.readOnly = Boolean(env.readOnly);
      state.unsupportedReasons = Array.isArray(env.unsupportedReasons) ? env.unsupportedReasons.slice() : [];
      if (Params) {
        state.params = env.params ? Params.cloneParams(env.params) : Params.createDefaultParams();
        state.baseParams = env.baseParams ? Params.cloneParams(env.baseParams) : Params.cloneParams(state.params);
        state.oldVenueUnconfirmed = Params.normalizeOldVenueState(
          env.oldVenueUnconfirmed !== undefined ? env.oldVenueUnconfirmed : env.inheritedOldVenueCoords,
          state.params
        );
      } else {
        state.oldVenueUnconfirmed = { center: false, supply: false };
      }
      if (env.launchFile === 'center.launch.py' || env.launchFile === 'pvp.launch.py') {
        state.launchConfig.launchFile = env.launchFile;
      } else if (state.sourceKind === 'center') {
        state.launchConfig.launchFile = 'center.launch.py';
      }
      if (state.launchConfig.launchFile === 'center.launch.py') {
        state.launchConfig.inputSource = 'web';
      }
      state.externalCsvConfirmedPath = typeof env.externalCsvConfirmedPath === 'string' ? env.externalCsvConfirmedPath : '';
      if (Csv) {
        state.waypoints = Array.isArray(env.waypoints) ? Csv.cloneWaypoints(env.waypoints) : [];
        state.baseCsvText = typeof env.baseCsvText === 'string' ? env.baseCsvText : Csv.CSV_HEADER.join(',') + '\n';
      }
      state.cppVerifySeq += 1;
      state.cppVerify = null;
      state.cppVerifyBusy = false;
      state.lastExport = null;
      state.selectedId = state.doc.rootId;
      state.focusedPort = null;
      state.highlightBbKey = null;
      state.collapsed = new Set();
      state.visualOffsets = {};
      state.history = [];
      state.future = [];
      state.pendingXmlGuard = null;
      const hasManualXml = Boolean(env.xmlDirtyManual && typeof env.xmlBuffer === 'string');
      state.xmlDirtyManual = hasManualXml;
      state.xmlApplyError = hasManualXml && typeof env.xmlApplyError === 'string' ? env.xmlApplyError : '';
      state.lastSavedAt = env.updatedAt || null;
      if (hasManualXml) {
        state.xmlBuffer = env.xmlBuffer;
        state.dockTab = 'xml';
        syncDerived(false);
      } else {
        syncDerived(true);
      }
      fitCanvas();
      render();
      return true;
    }

    function setStatus(msg, isError) {
      state.statusMessage = msg || '';
      state.statusError = Boolean(isError);
    }

    // ---------- History & Mutations ----------
    function syncDerived(resetXmlBuffer) {
      state.validation = Validator.validateTree(state.doc, {
        sourceKind: state.sourceKind,
        readOnly: state.readOnly,
        unsupportedReasons: state.unsupportedReasons,
        cppRegisteredNodes: state.nodeModelSync?.available ? state.nodeModelSync.registeredNodeIds : null,
        projectParams: Params ? state.params : null,
        projectCsv: Csv ? { waypoints: state.waypoints } : null,
      });
      if (resetXmlBuffer || !state.xmlDirtyManual) {
        state.xmlBuffer = currentExportXml();
        state.xmlDirtyManual = false;
        state.xmlApplyError = '';
      }
    }

    function currentExportXml() {
      if (state.readOnly && state.originalXml) return state.originalXml;
      return Xml.serializeBtXml(state.doc, {
        preserveOriginalIfClean: true,
        dirty: state.dirty,
        originalXml: state.originalXml,
      });
    }

    function commitDoc(nextDoc, options) {
      const opts = options || {};
      if (state.readOnly) {
        setStatus('当前为包含未支持结构的只读文档，不能修改；请导出原文本或新建副本。', true);
        render();
        return false;
      }
      if (!opts.bypassXmlGuard && state.xmlDirtyManual) {
        return guardManualXml(opts.actionLabel || '画布修改', () =>
          commitDoc(nextDoc, Object.assign({}, opts, { bypassXmlGuard: true }))
        );
      }
      state.pendingXmlGuard = null;
      state.history.push({
        doc: Model.cloneDoc(state.doc),
        selectedId: state.selectedId,
        dirty: state.dirty,
      });
      if (state.history.length > MAX_HISTORY) state.history.shift();
      state.future = [];
      state.doc = nextDoc;
      state.dirty = true;
      if (opts.selectedId && state.doc.nodes[opts.selectedId]) {
        state.selectedId = opts.selectedId;
      } else if (!state.doc.nodes[state.selectedId]) {
        state.selectedId = state.doc.rootId;
      }
      state.focusedPort = null;
      syncDerived(true);
      const saved = persistCurrentDraft(false);
      if (!saved.ok) {
        setStatus(state.storageError, true);
      } else if (opts.status) {
        setStatus(opts.status, false);
      }
      render();
      return true;
    }

    function undo() {
      if (!state.history.length) return;
      return guardManualXml('撤销', () => {
        state.pendingXmlGuard = null;
        state.future.push({
          doc: Model.cloneDoc(state.doc),
          selectedId: state.selectedId,
          dirty: state.dirty,
        });
        const prev = state.history.pop();
        state.doc = prev.doc;
        state.selectedId = state.doc.nodes[prev.selectedId] ? prev.selectedId : state.doc.rootId;
        state.dirty = prev.dirty;
        syncDerived(true);
        const saved = persistCurrentDraft(false);
        setStatus(saved.ok ? '已撤销上一步操作。' : state.storageError, !saved.ok);
        render();
      });
    }

    function redo() {
      if (!state.future.length) return;
      return guardManualXml('重做', () => {
        state.pendingXmlGuard = null;
        state.history.push({
          doc: Model.cloneDoc(state.doc),
          selectedId: state.selectedId,
          dirty: state.dirty,
        });
        const next = state.future.pop();
        state.doc = next.doc;
        state.selectedId = state.doc.nodes[next.selectedId] ? next.selectedId : state.doc.rootId;
        state.dirty = next.dirty;
        syncDerived(true);
        const saved = persistCurrentDraft(false);
        setStatus(saved.ok ? '已重做操作。' : state.storageError, !saved.ok);
        render();
      });
    }

    // ---------- Template Loading (real XMLs from decision_web.py, never hardcoded) ----------
    async function loadBuiltinTemplates() {
      const fetchOne = async (kind) => {
        const resp = await fetch('/api/editor/templates/' + kind);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        const parsed = Xml.parseBtXml(data.xml);
        if (!parsed.ok) throw new Error(parsed.error);
        return { raw: data.xml, parsed };
      };
      try {
        const [c, p] = await Promise.all([fetchOne('center'), fetchOne('pvp')]);
        state.seeds.center = c.parsed.doc;
        state.seeds.centerXml = c.raw;
        state.seeds.pvp = p.parsed.doc;
        state.seeds.pvpXml = p.raw;
        state.seeds.loaded = true;
        state.seeds.error = '';
        state.combos = Model.buildComboTemplatesFromSeeds(state.seeds.center, state.seeds.pvp);
      } catch (err) {
        state.seeds.loaded = false;
        state.seeds.error = '后端模板接口不可用（离线模式）：仍可使用空白树、本地草稿或导入本地 center.xml / pvp.xml。';
        state.combos = Model.buildComboTemplatesFromSeeds(state.seeds.center, state.seeds.pvp);
      }
      // 异步拉取只读默认 YAML/CSV 与本机 C++ 节点模型清单（失败不影响离线编辑）
      try {
        const fetchJsonOpt = async (url) => {
          const r = await fetch(url);
          return r.ok ? r.json() : null;
        };
        const [cCfg, pCfg, pCsv, modelPayload] = await Promise.all([
          fetchJsonOpt('/api/editor/configs/center'),
          fetchJsonOpt('/api/editor/configs/pvp'),
          fetchJsonOpt('/api/editor/csv/pvp'),
          fetchJsonOpt('/api/editor/node-model'),
        ]);
        if (cCfg && typeof cCfg.yaml === 'string') state.seeds.centerYaml = cCfg.yaml;
        if (pCfg && typeof pCfg.yaml === 'string') state.seeds.pvpYaml = pCfg.yaml;
        if (pCsv && typeof pCsv.csv === 'string') state.seeds.pvpCsv = pCsv.csv;
        if (modelPayload && modelPayload.manifest && Model.compareWithCppManifest) {
          state.nodeModelSync = Object.assign(
            Model.compareWithCppManifest(modelPayload.manifest),
            {
              source: modelPayload.source || modelPayload.manifest.source || 'cpp_factory',
              verifiedBinary: Boolean(modelPayload.verified_binary),
              buildRequired: Boolean(modelPayload.build_required),
              message: modelPayload.message || modelPayload.error || '',
            }
          );
        }
      } catch (_) {
        // 离线模式保留内置节点目录，显式标注离线来源
      }
      render();
    }

    function openFromXmlText(xmlText, meta) {
      const parsed = Xml.parseBtXml(xmlText);
      if (!parsed.ok) {
        setStatus('XML 导入失败：' + parsed.error, true);
        render();
        return false;
      }
      // 如果用户离线导入了中心树或 PVP 树，顺带补齐组合模板种子（绝不硬编码拓扑）
      if (parsed.doc.mainTreeId === 'CenterMission' && !parsed.readOnly && !state.seeds.center) {
        state.seeds.center = Model.cloneDoc(parsed.doc);
        state.seeds.centerXml = xmlText;
        state.combos = Model.buildComboTemplatesFromSeeds(state.seeds.center, state.seeds.pvp);
      } else if (parsed.doc.mainTreeId === 'PvpMission' && !parsed.readOnly && !state.seeds.pvp) {
        state.seeds.pvp = Model.cloneDoc(parsed.doc);
        state.seeds.pvpXml = xmlText;
        state.combos = Model.buildComboTemplatesFromSeeds(state.seeds.center, state.seeds.pvp);
      }

      const m = meta || {};
      state.draftId = 'draft_' + Date.now();
      state.draftName = m.draftName || parsed.doc.mainTreeId || '导入草稿';
      state.createdAt = new Date().toISOString();
      state.sourceKind = m.sourceKind || 'imported';
      state.sourceLabel = m.sourceLabel || '导入 XML';
      state.doc = parsed.doc;
      state.baseDoc = Model.cloneDoc(parsed.doc);
      state.baseXml = xmlText;
      state.originalXml = xmlText;
      state.dirty = false;
      state.readOnly = parsed.readOnly;
      state.unsupportedReasons = parsed.unsupportedReasons.slice();
      if (Params) {
        state.params = m.params ? Params.cloneParams(m.params) : Params.createDefaultParams();
        state.baseParams = m.baseParams ? Params.cloneParams(m.baseParams) : Params.cloneParams(state.params);
        state.oldVenueUnconfirmed = Params.normalizeOldVenueState(
          m.oldVenueUnconfirmed !== undefined ? m.oldVenueUnconfirmed : m.inheritedOldVenueCoords,
          state.params
        );
      } else {
        state.oldVenueUnconfirmed = { center: false, supply: false };
      }
      state.externalCsvConfirmedPath = '';
      if (Csv) {
        state.waypoints = Array.isArray(m.waypoints) ? Csv.cloneWaypoints(m.waypoints) : [];
        state.baseCsvText = typeof m.baseCsvText === 'string' ? m.baseCsvText : (Csv.CSV_HEADER.join(',') + '\n');
      }
      state.cppVerifySeq += 1;
      state.cppVerify = null;
      state.cppVerifyBusy = false;
      state.lastExport = null;
      state.selectedId = parsed.doc.rootId;
      state.focusedPort = null;
      state.highlightBbKey = null;
      state.collapsed = new Set();
      state.visualOffsets = {};
      state.history = [];
      state.future = [];
      state.pendingXmlGuard = null;
      state.xmlDirtyManual = false;
      state.xmlApplyError = '';
      state.dockExpanded = false;
      state.inspectorOpen = false;
      state.projectMenuOpen = false;
      syncDerived(true);
      const saved = persistCurrentDraft(false);
      if (!saved.ok) {
        setStatus(state.storageError, true);
      } else if (parsed.readOnly) {
        state.dockTab = 'issues';
        setStatus(`已以只读模式打开（含 ${parsed.unknownNodes.length} 个未注册节点或未支持语法），原文已完整保留。`, true);
      } else if (state.oldVenueUnconfirmed.center || state.oldVenueUnconfirmed.supply) {
        setStatus(`已加载 ${state.sourceLabel}（共 ${Model.countNodes(state.doc)} 个节点）；注意参数已继承原 center.yaml 旧场地坐标，上实车前请分别核对中心点与补给区或关闭启用开关。`, false);
      } else {
        setStatus(`已加载 ${state.sourceLabel}（共 ${Model.countNodes(state.doc)} 个节点）。`, false);
      }
      fitCanvas();
      render();
      return true;
    }

    function openNewBlank() {
      const doc = Model.createEmptySkeleton('CustomMission');
      const xml = Xml.serializeBtXml(doc);
      // 完整重置全部工程状态后再统一持久化，防止刷新恢复旧工程的参数或巡逻航点（P1-1）。
      state.draftId = 'draft_' + Date.now();
      state.draftName = '空白决策草稿';
      state.createdAt = new Date().toISOString();
      state.sourceKind = 'blank';
      state.sourceLabel = '空白骨架';
      state.doc = doc;
      state.baseDoc = Model.cloneDoc(doc);
      state.baseXml = xml;
      state.originalXml = '';
      state.dirty = true;
      state.readOnly = false;
      state.unsupportedReasons = [];
      if (Params) {
        state.params = Params.createDefaultParams();
        state.baseParams = Params.createDefaultParams();
      }
      state.oldVenueUnconfirmed = { center: false, supply: false };
      state.externalCsvConfirmedPath = '';
      state.launchConfig.launchFile = 'pvp.launch.py';
      state.launchConfig.inputSource = 'web';
      if (Csv) {
        state.waypoints = [];
        state.baseCsvText = Csv.CSV_HEADER.join(',') + '\n';
      }
      state.cppVerifySeq += 1;
      state.cppVerify = null;
      state.cppVerifyBusy = false;
      state.lastExport = null;
      state.selectedId = 'n4';
      state.focusedPort = null;
      state.highlightBbKey = null;
      state.collapsed = new Set();
      state.visualOffsets = {};
      state.history = [];
      state.future = [];
      state.pendingXmlGuard = null;
      state.xmlDirtyManual = false;
      state.xmlApplyError = '';
      state.dockExpanded = false;
      state.inspectorOpen = false;
      state.projectMenuOpen = false;
      syncDerived(true);
      const saved = persistCurrentDraft(false);
      setStatus(
        saved.ok
          ? '已新建空白骨架树（参数、CSV 航点与验证状态均已重置）。'
          : state.storageError,
        !saved.ok
      );
      fitCanvas();
      render();
    }

    async function openFromSeed(kind) {
      if (!state.seeds[kind + 'Xml']) {
        await loadBuiltinTemplates();
      }
      const raw = state.seeds[kind + 'Xml'];
      if (!raw) {
        setStatus(`当前无法从后端读取 ${kind}.xml，请点击「导入本地 XML」直接选择包内 tree/${kind}.xml。`, true);
        render();
        return;
      }
      let seedParams = Params ? Params.createDefaultParams() : null;
      let oldVenueUnconfirmed = { center: false, supply: false };
      if (Params) {
        const seedYaml = state.seeds[kind + 'Yaml'];
        const parsedY = seedYaml ? Params.parseParamsYaml(seedYaml) : null;
        if (parsedY && parsedY.ok) {
          seedParams = parsedY.params;
          if (kind === 'center') {
            seedParams.input_source = 'web';
            oldVenueUnconfirmed = {
              center: Boolean(seedParams.center_goal_configured),
              supply: Boolean(seedParams.supply_goal_configured),
            };
          }
        }
      }
      state.launchConfig.launchFile = kind === 'center' ? 'center.launch.py' : 'pvp.launch.py';
      if (kind === 'center') state.launchConfig.inputSource = 'web';
      openFromXmlText(raw, {
        draftName: kind === 'center' ? '中心树副本' : 'PVP_副本',
        sourceKind: kind,
        sourceLabel: kind === 'center' ? '内置 center.xml' : '内置 pvp.xml',
        params: seedParams,
        baseParams: seedParams,
        waypoints: [],
        baseCsvText: state.seeds.pvpCsv || (Csv ? Csv.CSV_HEADER.join(',') + '\n' : ''),
        oldVenueUnconfirmed,
      });
    }

    function applyManualXml() {
      const text = state.xmlBuffer;
      const parsed = Xml.parseBtXml(text);
      if (!parsed.ok) {
        state.xmlApplyError = parsed.error;
        setStatus('手动 XML 解析失败：已保留当前有效画布和你的输入文本。', true);
        render();
        return false;
      }
      if (parsed.readOnly) {
        state.xmlApplyError = '手动输入的 XML 包含未注册节点或未支持特性：' + parsed.unsupportedReasons.join('；');
        setStatus('未覆盖画布：手动 XML 含不支持内容，请检查下方错误详情。', true);
        render();
        return false;
      }
      const pending = state.pendingXmlGuard;
      state.pendingXmlGuard = null;
      state.xmlApplyError = '';
      state.xmlDirtyManual = false;
      commitDoc(parsed.doc, {
        bypassXmlGuard: true,
        selectedId: parsed.doc.rootId,
        status: `已将手动 XML 应用到画布（共 ${Model.countNodes(parsed.doc)} 个节点）。`,
      });
      if (pending && pending.actionLabel && pending.actionLabel.startsWith('导出')) {
        pending.proceed();
      }
      return true;
    }

    // ---------- Canvas Pan / Zoom / Auto-Layout ----------
    function autoLayout() {
      state.visualOffsets = {};
      fitCanvas();
      setStatus('已重新执行有序树自动布局（不影响执行顺序）。', false);
      render();
    }

    function fitCanvas() {
      const layout = Model.computeTreeLayout(state.doc, state.collapsed);
      const vp = rootEl.querySelector('.bt-canvas-viewport');
      const vw = vp && vp.clientWidth > 100 ? vp.clientWidth : 960;
      const vh = vp && vp.clientHeight > 100 ? vp.clientHeight : 600;
      // 保持节点可读性，避免默认适应画布把节点缩得过小
      const rawScale = Math.min((vw - 40) / Math.max(1, layout.width), (vh - 40) / Math.max(1, layout.height));
      const scale = Math.min(1.05, Math.max(0.76, rawScale));
      state.zoom = Number(scale.toFixed(2));
      state.pan = {
        x: Math.max(20, Math.round((vw - layout.width * state.zoom) / 2)),
        y: Math.max(18, Math.round((vh - layout.height * state.zoom) / 2) > 60 ? 28 : 18),
      };
    }

    function focusNode(nodeId, portName) {
      if (!nodeId || !state.doc.nodes[nodeId]) return;
      for (const aid of Model.getAncestors(state.doc, nodeId)) {
        state.collapsed.delete(aid);
      }
      state.selectedId = nodeId;
      state.focusedPort = portName || null;
      state.inspectorTab = 'props';
      state.inspectorOpen = true;
      state.hideRight = false;
      state.deployDrawerOpen = false;
      render();
    }

    // ---------- Drag & Drop Insertion ----------
    function executeDrop(payload, targetNodeId, position) {
      if (!payload || state.readOnly) return;
      const { parents } = Model.buildParentMap(state.doc);
      let targetParentId = null;
      let targetIndex = null;

      if (position === 'inside') {
        targetParentId = targetNodeId;
        targetIndex = (state.doc.nodes[targetNodeId]?.children || []).length;
      } else {
        targetParentId = parents[targetNodeId];
        if (!targetParentId) {
          setStatus('根节点没有兄弟槽位，请拖入其内部作为子节点。', true);
          render();
          return;
        }
        const siblings = state.doc.nodes[targetParentId].children || [];
        const idx = siblings.indexOf(targetNodeId);
        targetIndex = position === 'before' ? idx : idx + 1;
      }

      if (payload.kind === 'palette') {
        const res = Model.insertNewNode(state.doc, payload.type, targetParentId, targetIndex);
        if (!res.ok) {
          setStatus(res.error, true);
          render();
          return;
        }
        commitDoc(res.doc, {
          selectedId: res.insertedId,
          status: `已插入节点 ${payload.type}。`,
        });
      } else if (payload.kind === 'combo') {
        const combo = state.combos.find((c) => c.id === payload.comboId);
        if (!combo) {
          setStatus('组合模板未加载。', true);
          render();
          return;
        }
        const res = Model.insertFragment(state.doc, combo.fragment, targetParentId, targetIndex);
        if (!res.ok) {
          setStatus(res.error, true);
          render();
          return;
        }
        commitDoc(res.doc, {
          selectedId: res.insertedId,
          status: `已插入组合「${combo.label}」（含 ${Object.keys(combo.fragment.nodes).length} 个节点）。`,
        });
      } else if (payload.kind === 'node') {
        const res = Model.moveNode(state.doc, payload.nodeId, targetParentId, targetIndex);
        if (!res.ok) {
          setStatus(res.error, true);
          render();
          return;
        }
        commitDoc(res.doc, {
          selectedId: payload.nodeId,
          status: '已调整节点挂载位置与执行顺序。',
        });
      }
    }

    function canDropAt(payload, targetNodeId, position) {
      if (!payload || state.readOnly) return false;
      const { parents } = Model.buildParentMap(state.doc);
      let targetParentId = position === 'inside' ? targetNodeId : parents[targetNodeId];
      if (!targetParentId || !state.doc.nodes[targetParentId]) return false;
      const addCount = payload.kind === 'combo'
        ? (state.combos.find((c) => c.id === payload.comboId)?.fragment?.rootIds?.length || 1)
        : 1;
      if (payload.kind === 'node') {
        if (Model.isAncestor(state.doc, payload.nodeId, targetParentId)) return false;
        const oldParent = parents[payload.nodeId];
        return Model.canAcceptMoreChildren(state.doc, targetParentId, 1, oldParent === targetParentId ? payload.nodeId : null).ok;
      }
      return Model.canAcceptMoreChildren(state.doc, targetParentId, addCount, null).ok;
    }

    // ---------- Export & Import Handlers ----------
    function handleExportXml() {
      return guardManualXml('导出 XML', () => {
        syncDerived(false);
        const val = state.validation;
        if (!val.canExportExecutable) {
          if (state.readOnly && state.originalXml) {
            downloadText(safeFilename(state.draftName, '_原文.xml'), state.originalXml, 'application/xml;charset=utf-8');
            setStatus('当前文档不可标为可执行 XML，已导出未修改的原始文本。', true);
            render();
            return;
          }
          state.dockTab = 'issues';
          setStatus('存在结构错误或当前项目不支持的配置，已阻止导出可执行 XML；请先修复下方问题列表。', true);
          render();
          return;
        }
        const xmlText = currentExportXml();
        const verified = Xml.parseBtXml(xmlText);
        if (!verified.ok || verified.readOnly || !Xml.docsEquivalent(verified.doc, state.doc)) {
          state.dockTab = 'issues';
          const reason = !verified.ok
            ? verified.error
            : (verified.readOnly
              ? ('包含未支持或只读 XML 结构：' + verified.unsupportedReasons.join('；'))
              : '即将导出的 XML 文本与当前已校验的树模型不一致');
          setStatus(`导出前最终 XML 核验未通过，已阻止下载可执行 XML：${reason}`, true);
          render();
          return;
        }
        const filename = safeFilename(state.draftName, '.xml');
        downloadText(filename, xmlText, 'application/xml;charset=utf-8');
        state.lastExport = { filename, kind: 'BehaviorTree XML', at: new Date().toISOString() };
        const factorySig = currentFactoryVerificationSignature();
        const cppOk = Boolean(state.cppVerify && state.cppVerify.xml_factory_ok && state.cppVerify.factorySignature === factorySig && !state.xmlDirtyManual);
        setStatus(
          cppOk
            ? '已下载 BehaviorTree.CPP v3 XML（已通过本机 C++ 工厂加载验证，尚未经仿真/实车验证）。'
            : '已下载 BehaviorTree.CPP v3 XML（仅通过前端静态校验，尚未经本机 C++ 工厂加载验证）。',
          false
        );
        render();
      });
    }

    function handleExportProjectJson() {
      return guardManualXml('导出共享工程 JSON', () => {
        const env = buildDraftEnvelope(state.draftId, state.draftName, { target: 'shared_export' });
        const filename = safeFilename(state.draftName, '.qygbt.json');
        downloadText(filename, JSON.stringify(env, null, 2), 'application/json;charset=utf-8');
        state.lastExport = { filename, kind: '共享工程 JSON', at: new Date().toISOString() };
        setStatus(
          env.portabilityNotice
            ? `已下载共享工程 JSON（${env.portabilityNotice}）。`
            : '已下载共享工程 JSON（不含令牌、实时裁判数据或本机绝对路径）。',
          false
        );
        render();
      });
    }

    function handleExportYaml() {
      if (!Params) return;
      const usage = Project ? Project.inspectTreeUsage(state.doc) : {};
      const val = Params.validateParams(state.params, Object.assign({}, usage, {
        launchFile: state.launchConfig.launchFile,
        oldVenueUnconfirmed: state.oldVenueUnconfirmed,
      }));
      if (!val.ok) {
        setStatus('参数存在错误（例如非法数值、非法 patrol_csv 或 center 模式下配置了 referee），请先修复后再导出 YAML 副本。', true);
        render();
        return;
      }
      const filename = safeFilename(state.draftName, '.yaml');
      const yamlText = Params.serializeParamsYaml(state.params, { includeEmptyPatrolCsv: false });
      downloadText(filename, yamlText, 'text/yaml;charset=utf-8');
      state.lastExport = { filename, kind: 'YAML 参数副本', at: new Date().toISOString() };
      setStatus(`已导出参数副本 ${filename}（未修改包内默认 YAML，重启 launch 时通过 params_file 加载）。`, false);
      render();
    }

    function handleExportCsv() {
      if (!Csv) return;
      const val = Csv.validateWaypoints(state.waypoints);
      if (!val.ok) {
        setStatus('巡逻航点存在错误，请先修复后再导出 CSV。', true);
        render();
        return;
      }
      const filename = safeFilename(state.draftName, '_waypoints.csv');
      const csvText = Csv.serializePatrolCsv(state.waypoints);
      downloadText(filename, csvText, 'text/csv;charset=utf-8');
      state.lastExport = { filename, kind: '巡逻航点 CSV', at: new Date().toISOString() };
      setStatus(`已导出巡逻路线 ${filename}（共 ${state.waypoints.length} 个航点，重启决策后生效）。`, false);
      render();
    }

    function triggerYamlOrCsvImport(kind) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = kind === 'yaml' ? '.yaml,.yml,text/yaml' : '.csv,text/csv';
      input.onchange = () => {
        const file = input.files && input.files[0];
        if (!file) return;
        if (file.size > Model.MAX_XML_BYTES * 2) {
          setStatus('文件体积超出上限，拒绝导入。', true);
          render();
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const text = String(reader.result || '');
          if (kind === 'yaml' && Params) {
            const parsed = Params.parseParamsYaml(text);
            if (!parsed.ok) {
              setStatus('YAML 导入失败：' + parsed.error, true);
              render();
              return;
            }
            state.params = parsed.params;
            state.baseParams = Params.cloneParams(parsed.params);
            state.oldVenueUnconfirmed = { center: false, supply: false };
            state.externalCsvConfirmedPath = '';
            const centerConflict = (state.launchConfig.launchFile === 'center.launch.py' && state.params.input_source === 'referee');
            const saved = persistCurrentDraft(false);
            const extra = (parsed.warnings && parsed.warnings.length) ? '（' + parsed.warnings.join(' ') + '）' : '';
            if (!saved.ok) {
              setStatus(state.storageError, true);
            } else if (centerConflict) {
              setStatus(`已导入 ${file.name}，但当前为 center.launch.py 入口不支持 input_source=referee，请在参数页修正为 web 或切换为 pvp.launch.py。`, true);
            } else {
              setStatus(`已导入参数文件 ${file.name}${extra}`, false);
            }
            render();
          } else if (kind === 'csv' && Csv) {
            const parsed = Csv.parsePatrolCsv(text, { requireNonEmpty: false });
            if (!parsed.ok) {
              setStatus('CSV 导入失败：' + parsed.error, true);
              render();
              return;
            }
            state.waypoints = parsed.waypoints;
            state.baseCsvText = text;
            const saved = persistCurrentDraft(false);
            setStatus(saved.ok ? `已导入巡逻 CSV ${file.name}（共 ${parsed.waypoints.length} 个航点）。` : state.storageError, !saved.ok);
            render();
          }
        };
        reader.readAsText(file, 'utf-8');
      };
      input.click();
    }

    async function runCppFactoryVerify() {
      if (state.xmlDirtyManual) {
        return guardManualXml('执行 C++ 工厂加载验证', () => runCppFactoryVerify());
      }
      const xmlText = currentExportXml();
      const reqId = ++state.cppVerifySeq;
      const reqDraftId = state.draftId;
      const reqFactorySig = currentFactoryVerificationSignature();
      const reqSig = currentVerificationSignature();
      state.cppVerifyBusy = true;
      render();
      try {
        const usage = Project ? Project.inspectTreeUsage(state.doc) : {};
        const payload = {
          xml: xmlText,
          map_frame: (state.params && state.params.map_frame) || 'map',
        };
        if (usage.treeUsesPatrol && Csv && state.waypoints.length > 0) {
          payload.csv = Csv.serializePatrolCsv(state.waypoints);
        }
        const headers = { 'Content-Type': 'application/json' };
        const tok = globalScope.QygWorkbench?.getToken?.() || '';
        if (tok) headers['X-QYG-Token'] = tok;
        const resp = await fetch('/api/editor/verify-cpp', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
        const data = await resp.json();
        // 防止异步请求期间切换/编辑工程导致旧结果覆盖当前工程（P1-4 E）。
        if (reqId !== state.cppVerifySeq || state.draftId !== reqDraftId || currentFactoryVerificationSignature() !== reqFactorySig) {
          return;
        }
        state.cppVerify = Object.assign({}, data, {
          attempted: true,
          verifiedXml: xmlText,
          factorySignature: reqFactorySig,
          signature: reqSig,
        });
        if (data.tool_available === false || data.verification_level === 'tool_unbuilt') {
          setStatus('工具未构建（未验证）：' + ((data.errors && data.errors.join('；')) || '尚未编译 qyg_bt_tool'), true);
        } else if (data.ok) {
          setStatus(`已通过本机 C++ BehaviorTree.CPP v3 工厂加载验证（${data.node_count} 节点，ticked=false）。`, false);
        } else if (data.xml_factory_ok && data.csv_checked && !data.csv_ok) {
          setStatus('行为树工厂加载通过，但 CSV 解析失败（不可部署）：' + (data.csv_errors || []).join('；'), true);
        } else {
          const msg = (data.errors && data.errors.join('；')) || data.error || '验证未通过';
          setStatus('C++ 工厂加载验证失败：' + msg, true);
        }
      } catch (err) {
        if (reqId !== state.cppVerifySeq || state.draftId !== reqDraftId || currentFactoryVerificationSignature() !== reqFactorySig) {
          return;
        }
        state.cppVerify = {
          ok: false,
          xml_factory_ok: false,
          cpp_verified: false,
          tool_available: false,
          ticked: 'unknown',
          verification_level: 'tool_unbuilt',
          attempted: true,
          verifiedXml: xmlText,
          factorySignature: reqFactorySig,
          signature: reqSig,
          errors: ['后端离线或验证接口不可达，无法执行真实 C++ 工厂加载验证（当前仅为静态校验）。'],
        };
        setStatus('无法连接后端验证接口：离线状态下不会标为“已通过 C++ 验证”。', true);
      } finally {
        if (reqId === state.cppVerifySeq) {
          state.cppVerifyBusy = false;
          render();
        }
      }
    }

    function copyToClipboard(text, okMsg) {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(() => {
          setStatus(okMsg || '已复制到剪贴板。', false);
          render();
        }).catch(() => {
          setStatus('浏览器限制了自动复制，请手动选中命令块复制。', true);
          render();
        });
      } else {
        setStatus('请手动选中下方命令块复制。', false);
        render();
      }
    }

    function triggerFileImport(kind) {
      return guardManualXml(kind === 'json' ? '导入工程 JSON' : '导入本地 XML', () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = kind === 'json' ? '.json,.qygbt.json' : '.xml,text/xml,application/xml';
        input.onchange = () => {
          const file = input.files && input.files[0];
          if (!file) return;
          if (file.size > Model.MAX_XML_BYTES * 2) {
            setStatus('文件体积超出上限，拒绝导入。', true);
            render();
            return;
          }
          const reader = new FileReader();
          reader.onload = () => {
            const text = String(reader.result || '');
            if (kind === 'json') {
              try {
                const parsed = JSON.parse(text);
                if (restoreDraftEnvelope(parsed)) {
                  const saved = persistCurrentDraft(false);
                  const manualHint = state.xmlDirtyManual ? '（已恢复未应用的手动 XML 缓冲区）' : '';
                  setStatus(saved.ok ? `已从工程文件 ${file.name} 恢复草稿${manualHint}。` : state.storageError, !saved.ok);
                  render();
                }
              } catch (err) {
                setStatus('工程 JSON 解析失败：' + err.message, true);
                render();
              }
            } else {
              const baseName = file.name.replace(/\.xml$/i, '');
              openFromXmlText(text, {
                draftName: baseName,
                sourceKind: baseName.includes('pvp') ? 'pvp' : (baseName.includes('center') ? 'center' : 'imported'),
                sourceLabel: '本地文件 ' + file.name,
              });
            }
          };
          reader.readAsText(file, 'utf-8');
        };
        input.click();
      });
    }

    // ---------- Rendering Helpers ----------
    function activePublishSummary() {
      const ws = state.workbenchState;
      if (!ws) return { count: 0, labels: [] };
      const labels = [];
      for (const [name, g] of Object.entries(ws.groups || {})) {
        if (g && g.enabled) labels.push(`${name}(${g.rate_hz}Hz)`);
      }
      if (ws.vision && ws.vision.enabled) {
        labels.push(`视觉(${ws.vision.reference_valid ? 'true' : 'false'})`);
      }
      return { count: labels.length, labels };
    }

    function runningTreeLabel() {
      const f = state.workbenchState?.feedback;
      if (!state.workbenchConnected) return '运行节点：后端离线（编辑器可离线使用）';
      if (!f) return '运行中：未收到决策反馈';
      const file = f.tree_xml ? f.tree_xml.split('/').pop() : '未知树';
      return `运行中：${file}`;
    }

    function syncGlobalTopbar() {
      const val = state.validation;
      const errCount = val ? (val.errors.length + val.unsupported.length) : 0;
      const warnCount = val ? val.warnings.length : 0;
      const totalIssues = errCount + warnCount;
      const nameEl = document.getElementById('topbarProjectName');
      if (nameEl) nameEl.textContent = state.draftName || '未命名工程';
      const dirtyEl = document.getElementById('topbarDirtyDot');
      if (dirtyEl) dirtyEl.hidden = !state.dirty;
      const projBtn = document.getElementById('topbarProjectBtn');
      if (projBtn) projBtn.setAttribute('aria-expanded', state.projectMenuOpen ? 'true' : 'false');
      const chkBtn = document.getElementById('topbarCheckBtn');
      if (chkBtn) chkBtn.classList.toggle('has-errors', errCount > 0);
      const chkBadge = document.getElementById('topbarCheckBadge');
      if (chkBadge) {
        chkBadge.hidden = totalIssues === 0;
        chkBadge.textContent = String(totalIssues);
        chkBadge.className = 'topbar-check-badge' + (errCount === 0 && warnCount > 0 ? ' warn' : '');
      }
    }

    function renderProjectMenuPopover() {
      const drafts = loadSavedDrafts();

      const draftInput = el('input', {
        type: 'text',
        value: state.draftName,
        'aria-label': '工程名称',
        placeholder: '工程名称（用于统一导出文件名）',
        onClick: (e) => e.stopPropagation(),
        onChange: (e) => {
          state.draftName = e.target.value.trim() || '未命名草稿';
          persistCurrentDraft(false);
          render();
        },
      });

      const treeIdInput = el('input', {
        type: 'text',
        value: state.doc.mainTreeId || '',
        disabled: state.readOnly,
        'aria-label': 'BehaviorTree ID',
        placeholder: 'main_tree_to_execute',
        onClick: (e) => e.stopPropagation(),
        onChange: (e) => {
          const valId = e.target.value.trim();
          const next = Model.cloneDoc(state.doc);
          next.mainTreeId = valId;
          next.behaviorTreeId = valId;
          commitDoc(next, { status: `已更新主树 ID 为 ${valId}。` });
        },
      });

      const closeMenuThen = (fn) => (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        state.projectMenuOpen = false;
        fn();
      };

      return el('div', {
        className: 'bt-project-popover-anchor',
        hidden: !state.projectMenuOpen,
        onClick: (e) => e.stopPropagation(),
      }, [
        el('div', { className: 'bt-menu-popover', role: 'menu', 'aria-label': '工程菜单' }, [
          el('div', { className: 'bt-menu-meta-box' }, [
            el('label', { textContent: '工程名称' }),
            draftInput,
            el('label', { textContent: '主树 ID (BehaviorTree ID)' }),
            treeIdInput,
          ]),
          el('div', { className: 'bt-menu-section', textContent: '新建 / 模板' }),
          el('button', { type: 'button', className: 'bt-menu-item', textContent: '空白树', onClick: closeMenuThen(() => guardManualXml('新建空白树', openNewBlank)) }),
          el('button', { type: 'button', className: 'bt-menu-item', textContent: '从 PVP 复制', onClick: closeMenuThen(() => guardManualXml('从 PVP 复制', () => openFromSeed('pvp'))) }),
          el('button', { type: 'button', className: 'bt-menu-item', textContent: '从中心树复制', onClick: closeMenuThen(() => guardManualXml('从中心树复制', () => openFromSeed('center'))) }),
          el('div', { className: 'bt-menu-divider' }),
          el('div', { className: 'bt-menu-section', textContent: '工程与草稿' }),
          el('button', { type: 'button', className: 'bt-menu-item', textContent: '导入 XML', onClick: closeMenuThen(() => triggerFileImport('xml')) }),
          el('button', { type: 'button', className: 'bt-menu-item', textContent: '导入工程', onClick: closeMenuThen(() => triggerFileImport('json')) }),
          el('button', {
            type: 'button',
            className: 'bt-menu-item',
            textContent: `草稿箱 (${drafts.length})`,
            onClick: closeMenuThen(() => { state.showDrafts = !state.showDrafts; render(); }),
          }),
          el('button', {
            type: 'button',
            className: 'bt-menu-item',
            textContent: '保存副本',
            onClick: closeMenuThen(() => {
              guardManualXml('保存本地副本', () => {
                const res = persistCurrentDraft(true);
                setStatus(res.ok ? `已另存本地副本「${res.env.draftName}」。` : state.storageError, !res.ok);
                render();
              });
            }),
          }),
          el('button', {
            type: 'button',
            className: 'bt-menu-item',
            textContent: '版本对比',
            onClick: closeMenuThen(() => { state.dockTab = 'diff'; state.dockExpanded = true; render(); }),
          }),
          el('div', { className: 'bt-menu-divider' }),
          el('div', { className: 'bt-menu-section', textContent: '导出与工作区' }),
          el('button', { type: 'button', className: 'bt-menu-item', textContent: state.readOnly ? '下载原始 XML' : '导出 XML', onClick: closeMenuThen(handleExportXml) }),
          el('button', { type: 'button', className: 'bt-menu-item', textContent: '下载工程 JSON', onClick: closeMenuThen(handleExportProjectJson) }),
          Project ? el('button', {
            type: 'button',
            className: 'bt-menu-item',
            dataset: { studioSubtab: 'project' },
            textContent: '导出与部署抽屉',
            onClick: closeMenuThen(() => { state.deployDrawerOpen = true; render(); }),
          }) : null,
          Params ? el('button', {
            type: 'button',
            className: 'bt-menu-item',
            dataset: { studioSubtab: 'params' },
            textContent: '参数配置 (YAML)',
            onClick: closeMenuThen(() => openConfigureTab('params')),
          }) : null,
          Csv ? el('button', {
            type: 'button',
            className: 'bt-menu-item',
            dataset: { studioSubtab: 'csv' },
            textContent: `巡逻路线 (CSV · ${state.waypoints.length})`,
            onClick: closeMenuThen(() => openConfigureTab('csv')),
          }) : null,
        ]),
      ]);
    }

    function renderCriticalAlerts() {
      const alerts = [];
      if (state.storageError) {
        alerts.push(el('div', { className: 'bt-readonly-banner', role: 'alert' }, [
          el('div', {}, [
            el('strong', { textContent: '本地草稿保存失败：' }),
            el('span', { textContent: state.storageError }),
          ]),
          el('button', {
            type: 'button',
            className: 'bt-btn primary compact',
            textContent: '立即下载工程 JSON 备份',
            onClick: () => {
              const env = buildDraftEnvelope(state.draftId, state.draftName);
              downloadText(safeFilename(state.draftName, '.qygbt.json'), JSON.stringify(env, null, 2), 'application/json;charset=utf-8');
              setStatus(
                state.xmlDirtyManual
                  ? '已下载紧急工程 JSON 备份（已完整包含未应用的手动 XML 缓冲区）。'
                  : '已下载紧急工程 JSON 备份。',
                false
              );
              render();
            },
          }),
        ]));
      }

      if (state.xmlDirtyManual) {
        alerts.push(el('div', { className: 'bt-live-guard', role: 'alert', dataset: { xmlDirtyGuard: 'true' } }, [
          el('div', {}, [
            el('strong', { textContent: state.pendingXmlGuard ? `已暂停「${state.pendingXmlGuard.actionLabel}」：` : '存在未应用的手动 XML 修改：' }),
            el('span', { textContent: '请先应用到画布或显式放弃手动 XML。' }),
          ]),
          el('div', { className: 'bt-bar-actions' }, [
            el('button', { type: 'button', className: 'bt-btn compact primary', textContent: '应用到画布', onClick: applyManualXml }),
            el('button', {
              type: 'button',
              className: 'bt-btn compact danger',
              textContent: state.pendingXmlGuard ? `放弃手动 XML 并继续「${state.pendingXmlGuard.actionLabel}」` : '放弃手动 XML 修改',
              onClick: discardManualXmlAndProceed,
            }),
          ]),
        ]));
      }

      if (state.readOnly) {
        alerts.push(el('div', { className: 'bt-readonly-banner', role: 'alert' }, [
          el('div', {}, [
            el('strong', { textContent: '只读查看模式：' }),
            el('span', { textContent: state.unsupportedReasons.join('；') }),
          ]),
          el('button', {
            type: 'button',
            className: 'bt-btn compact',
            textContent: '下载未改动原文',
            onClick: () => downloadText(safeFilename(state.draftName, '_原文.xml'), state.originalXml, 'application/xml;charset=utf-8'),
          }),
        ]));
      }

      if (state.statusMessage) {
        alerts.push(el('div', {
          className: 'bt-toast-line' + (state.statusError ? ' error' : ''),
          role: 'status',
        }, [
          el('span', { textContent: state.statusMessage }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact ghost',
            'aria-label': '关闭提示',
            textContent: '✕',
            onClick: () => { state.statusMessage = ''; render(); },
          }),
        ]));
      }

      if (!alerts.length) return null;
      return el('div', { className: 'bt-alert-stack' }, alerts);
    }

    function renderDraftDrawer() {
      const drafts = loadSavedDrafts();
      return el('section', { className: 'bt-draft-drawer', 'aria-label': '浏览器本地草稿箱' }, [
        el('div', { className: 'bt-studio-bar-row' }, [
          el('strong', { textContent: `浏览器本地草稿（${drafts.length} 份，仅离线保存，不改变当前运行树）` }),
          el('button', { type: 'button', className: 'bt-btn compact', textContent: '收起', onClick: () => { state.showDrafts = false; render(); } }),
        ]),
        drafts.length === 0
          ? el('p', { className: 'subtle', textContent: '暂无本地草稿。编辑画布会自动保存草稿。' })
          : el('div', { className: 'bt-draft-list' }, drafts.map((d) =>
            el('div', { className: 'bt-draft-item' + (d.id === state.draftId ? ' active' : '') }, [
              el('strong', { textContent: d.draftName || '未命名草稿' }),
              el('small', { className: 'subtle', textContent: `来源：${d.sourceLabel || '未知'} · ${Model.countNodes(d.doc)} 节点 · ${d.readOnly ? '只读' : '可编辑'}` }),
              el('small', { className: 'subtle', textContent: `更新：${formatTime(d.updatedAt)}` }),
              el('div', { className: 'bt-bar-actions' }, [
                el('button', {
                  type: 'button',
                  className: 'bt-btn compact primary',
                  textContent: '打开',
                  onClick: () => {
                    guardManualXml('切换草稿', () => {
                      restoreDraftEnvelope(d);
                      state.showDrafts = false;
                      setStatus(`已恢复本地草稿「${d.draftName}」。`, false);
                      render();
                    });
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'bt-btn compact danger',
                  textContent: '删除',
                  onClick: () => {
                    const next = loadSavedDrafts().filter((x) => x.id !== d.id);
                    writeSavedDrafts(next);
                    render();
                  },
                }),
              ]),
            ])
          )),
      ]);
    }

    function renderPalette() {
      const q = state.paletteSearch.trim().toLowerCase();
      const bodyChildren = [];

      const toggleGroup = (gid) => {
        if (state.collapsedGroups.has(gid)) state.collapsedGroups.delete(gid);
        else state.collapsedGroups.add(gid);
        render();
      };

      // 分类节点库（极简线性图标 + 折叠分组，对齐设计预览）
      for (const cat of Model.CATEGORY_META) {
        const items = Object.values(Model.NODE_CATALOG).filter((spec) => {
          if (!spec.paletteVisible || spec.category !== cat.id) return false;
          if (!q) return true;
          return spec.type.toLowerCase().includes(q) || spec.zhName.toLowerCase().includes(q) || spec.summary.toLowerCase().includes(q);
        });
        if (!items.length) continue;
        const isCollapsed = !q && state.collapsedGroups.has(cat.id);

        bodyChildren.push(el('div', { className: 'bt-palette-group' + (isCollapsed ? ' collapsed' : '') }, [
          el('button', {
            type: 'button',
            className: 'bt-palette-group-title',
            onClick: () => toggleGroup(cat.id),
          }, [
            makeIcon('chevron', 'bt-group-chev'),
            el('span', { textContent: cat.label }),
          ]),
          el('div', { className: 'bt-palette-list' }, items.map((spec) =>
            el('div', {
              className: 'bt-palette-item',
              draggable: !state.readOnly,
              dataset: { cat: spec.category, nodeType: spec.type },
              title: `${spec.zhName} (${spec.type})\n${spec.summary}\n拖到画布槽位，或点击添加到当前选中容器节点内`,
              onDragstart: (e) => {
                if (state.readOnly) { e.preventDefault(); return; }
                state.dragPayload = { kind: 'palette', type: spec.type };
                e.dataTransfer.effectAllowed = 'copy';
                e.dataTransfer.setData('text/plain', spec.type);
                rootEl.querySelector('.bt-canvas-viewport')?.classList.add('drag-active');
              },
              onDragend: () => {
                state.dragPayload = null;
                rootEl.querySelector('.bt-canvas-viewport')?.classList.remove('drag-active');
              },
              onClick: () => {
                if (state.readOnly) {
                  setStatus('当前文档只读，无法添加节点。', true);
                  render();
                  return;
                }
                const target = state.selectedId || state.doc.rootId;
                const res = Model.insertNewNode(state.doc, spec.type, target);
                if (!res.ok) {
                  setStatus(`无法添加到当前节点：${res.error}（可拖到目标容器的槽位中）`, true);
                  render();
                  return;
                }
                commitDoc(res.doc, { selectedId: res.insertedId, status: `已添加 ${spec.zhName} (${spec.type})。` });
              },
            }, [
              el('span', { className: 'bt-palette-ico', 'aria-hidden': 'true' }, [makeIcon(iconKeyForNode(spec.type, spec.category))]),
              el('div', { className: 'bt-palette-text' }, [
                el('strong', { textContent: spec.zhName }),
              ]),
            ])
          )),
        ]));
      }

      // 常用行为组合（从真实 center.xml / pvp.xml 派生）
      const matchedCombos = state.combos.filter((c) => !q || c.label.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q));
      const comboCollapsed = !q && state.collapsedGroups.has('combos');
      bodyChildren.push(el('div', { className: 'bt-palette-group' + (comboCollapsed ? ' collapsed' : '') }, [
        el('button', {
          type: 'button',
          className: 'bt-palette-group-title',
          onClick: () => toggleGroup('combos'),
        }, [
          makeIcon('chevron', 'bt-group-chev'),
          el('span', { textContent: '常用组合' }),
        ]),
        matchedCombos.length === 0
          ? el('p', { className: 'subtle', style: 'padding:0 8px;', textContent: state.seeds.error || '导入本地 XML 后自动解锁组合' })
          : el('div', { className: 'bt-palette-list' }, matchedCombos.map((combo) =>
            el('div', {
              className: 'bt-palette-item',
              draggable: !state.readOnly,
              dataset: { cat: 'combo', comboId: combo.id },
              title: `${combo.label}（${combo.source} · ${Object.keys(combo.fragment.nodes).length} 节点）\n${combo.desc}`,
              onDragstart: (e) => {
                if (state.readOnly) { e.preventDefault(); return; }
                state.dragPayload = { kind: 'combo', comboId: combo.id };
                e.dataTransfer.effectAllowed = 'copy';
                e.dataTransfer.setData('text/plain', combo.id);
                rootEl.querySelector('.bt-canvas-viewport')?.classList.add('drag-active');
              },
              onDragend: () => {
                state.dragPayload = null;
                rootEl.querySelector('.bt-canvas-viewport')?.classList.remove('drag-active');
              },
              onClick: () => {
                if (state.readOnly) return;
                const target = state.selectedId || state.doc.rootId;
                const res = Model.insertFragment(state.doc, combo.fragment, target);
                if (!res.ok) {
                  setStatus(`无法添加到当前节点：${res.error}（请先选中控制节点，或直接拖拽到槽位）`, true);
                  render();
                  return;
                }
                commitDoc(res.doc, { selectedId: res.insertedId, status: `已插入「${combo.label}」组合。` });
              },
            }, [
              el('span', { className: 'bt-palette-ico', 'aria-hidden': 'true' }, [makeIcon('combo')]),
              el('div', { className: 'bt-palette-text' }, [
                el('strong', { textContent: combo.label }),
                el('small', { textContent: `${Object.keys(combo.fragment.nodes).length} 节点` }),
              ]),
            ])
          )),
      ]));

      // 待开发备注（不可拖入可执行树）
      const matchedPlanned = Model.PLANNED_NODE_NOTES.filter((p) => !q || p.zhName.toLowerCase().includes(q) || p.summary.toLowerCase().includes(q));
      if (matchedPlanned.length) {
        const plannedCollapsed = !q && state.collapsedGroups.has('planned');
        bodyChildren.push(el('div', { className: 'bt-palette-group' + (plannedCollapsed ? ' collapsed' : '') }, [
          el('button', {
            type: 'button',
            className: 'bt-palette-group-title',
            onClick: () => toggleGroup('planned'),
          }, [
            makeIcon('chevron', 'bt-group-chev'),
            el('span', { textContent: '待开发（只读）' }),
          ]),
          el('div', { className: 'bt-palette-list' }, matchedPlanned.map((note) =>
            el('div', {
              className: 'bt-palette-item planned',
              title: `${note.zhName} (${note.type})\n${note.summary}`,
              onClick: () => {
                setStatus(`${note.zhName}：${note.reason}`, true);
                render();
              },
            }, [
              el('span', { className: 'bt-palette-ico', 'aria-hidden': 'true' }, [makeIcon('unknown')]),
              el('div', { className: 'bt-palette-text' }, [
                el('strong', { textContent: note.zhName }),
              ]),
            ])
          )),
        ]));
      }

      const searchInput = el('input', {
        type: 'search',
        className: 'bt-search-input',
        placeholder: '搜索节点',
        value: state.paletteSearch,
        'aria-label': '搜索节点库',
        onInput: (e) => {
          state.paletteSearch = e.target.value;
          render();
          const refreshed = rootEl.querySelector('.bt-search-input');
          if (refreshed) {
            refreshed.focus();
            refreshed.setSelectionRange(state.paletteSearch.length, state.paletteSearch.length);
          }
        },
      });

      return el('aside', { className: 'bt-palette', 'aria-label': '分类节点库' }, [
        el('div', { className: 'bt-palette-top' }, [
          el('h3', { textContent: '节点库' }),
          el('button', {
            type: 'button',
            className: 'bt-icon-ghost',
            title: '折叠节点库',
            'aria-label': '折叠节点库',
            onClick: () => { state.hideLeft = true; render(); },
          }, [makeIcon('sidebar')]),
        ]),
        el('div', { className: 'bt-search-wrap' }, [
          makeIcon('search', 'bt-search-ico'),
          searchInput,
        ]),
        el('div', { className: 'bt-pane-body' }, bodyChildren),
      ]);
    }

    function renderCanvas() {
      const layout = Model.computeTreeLayout(state.doc, state.collapsed);
      const { parents } = Model.buildParentMap(state.doc);

      const nodeDiags = {};
      for (const iss of state.validation.issues) {
        if (!iss.nodeId) continue;
        if (!nodeDiags[iss.nodeId]) nodeDiags[iss.nodeId] = { error: 0, unsupported: 0, warning: 0 };
        nodeDiags[iss.nodeId][iss.level] += 1;
      }

      const finalPos = {};
      for (const [id, p] of Object.entries(layout.positions)) {
        const off = state.visualOffsets[id] || { dx: 0, dy: 0 };
        const n = state.doc.nodes[id];
        const hasPorts = Object.values(n?.ports || {}).some((v) => v !== '');
        finalPos[id] = { x: p.x + off.dx, y: p.y + off.dy, w: p.w, h: hasPorts ? 104 : 78 };
      }

      const svg = svgEl('svg', {
        class: 'bt-canvas-svg',
        width: layout.width + 400,
        height: layout.height + 400,
      });

      const parentDots = new Map();
      const childDots = new Map();

      for (const edge of layout.edges) {
        const from = finalPos[edge.from];
        const to = finalPos[edge.to];
        if (!from || !to) continue;
        const x1 = from.x + from.w / 2;
        const y1 = from.y + from.h;
        const x2 = to.x + to.w / 2;
        const y2 = to.y;
        const midY = (y1 + y2) / 2;
        const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
        const isSel = edge.from === state.selectedId || edge.to === state.selectedId;
        svg.append(svgEl('path', { class: 'bt-edge-path' + (isSel ? ' selected' : ''), d }));

        const fromCat = Model.NODE_CATALOG[state.doc.nodes[edge.from]?.type]?.category || '';
        parentDots.set(edge.from, { x: x1, y: y1, selected: edge.from === state.selectedId, decorator: fromCat === 'decorator' });
        childDots.set(edge.to, { x: x2, y: y2, selected: edge.to === state.selectedId, decorator: false });
      }

      // 圆形端口锚点（对齐预览设计）
      for (const dot of parentDots.values()) {
        const cls = 'bt-port-dot' + (dot.selected ? ' selected' : (dot.decorator ? ' decorator' : ''));
        svg.append(svgEl('circle', { class: cls, cx: dot.x, cy: dot.y, r: 4 }));
      }
      for (const dot of childDots.values()) {
        const cls = 'bt-port-dot' + (dot.selected ? ' selected' : '');
        svg.append(svgEl('circle', { class: cls, cx: dot.x, cy: dot.y, r: 3.5 }));
      }

      const stage = el('div', {
        className: 'bt-canvas-stage',
        style: `width:${layout.width}px;height:${layout.height}px;transform:translate(${state.pan.x}px,${state.pan.y}px) scale(${state.zoom});`,
      }, [svg]);

      for (const [id, p] of Object.entries(finalPos)) {
        const node = state.doc.nodes[id];
        const spec = Model.NODE_CATALOG[node.type];
        const diags = nodeDiags[id] || { error: 0, unsupported: 0, warning: 0 };
        const kids = node.children || [];
        const isCollapsed = state.collapsed.has(id);

        const usesHighlightedBb = Boolean(state.highlightBbKey) && (
          Object.values(node.ports || {}).some((v) => Model.extractBlackboardKey(v) === state.highlightBbKey) ||
          (spec && (spec.implicitReads.includes(state.highlightBbKey) || spec.implicitWrites.includes(state.highlightBbKey)))
        );

        let cls = 'bt-node';
        if (id === state.selectedId) cls += ' selected';
        if (diags.error > 0) cls += ' has-error';
        if (diags.unsupported > 0) cls += ' has-unsupported';
        if (diags.warning > 0) cls += ' has-warning';
        if (usesHighlightedBb) cls += ' bb-highlight';

        const portEntries = Object.entries(node.ports || {}).filter(([, v]) => v !== '');
        const portPills = portEntries.slice(0, 2).map(([k, v]) =>
          el('span', {
            className: 'bt-port-pill' + (Model.isBlackboardRef(v) ? ' bb' : ''),
            textContent: `${k}=${v}`,
          })
        );
        if (portEntries.length > 2) {
          portPills.push(el('span', { className: 'bt-port-pill', textContent: `+${portEntries.length - 2}` }));
        }

        const errTotal = diags.error + diags.unsupported;
        const statusIcon = errTotal > 0
          ? el('span', { className: 'bt-node-status-ico error', title: `${errTotal} 项错误或不支持`, textContent: `✕${errTotal}` })
          : (diags.warning > 0
            ? el('span', { className: 'bt-node-status-ico warning', title: `${diags.warning} 项风险提醒`, textContent: `!${diags.warning}` })
            : null);

        const reorderHandle = !state.readOnly && id !== state.doc.rootId
          ? el('span', {
            className: 'bt-reorder-handle',
            draggable: true,
            title: '拖拽此手柄到目标槽位，修改执行顺序或父节点',
            textContent: '⋮⋮',
            onDragstart: (e) => {
              e.stopPropagation();
              state.dragPayload = { kind: 'node', nodeId: id };
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', id);
              card.classList.add('dragging');
              rootEl.querySelector('.bt-canvas-viewport')?.classList.add('drag-active');
            },
            onDragend: () => {
              state.dragPayload = null;
              card.classList.remove('dragging');
              rootEl.querySelector('.bt-canvas-viewport')?.classList.remove('drag-active');
            },
            onClick: (e) => e.stopPropagation(),
          })
          : null;

        const collapseBtn = kids.length > 0 && isCollapsed
          ? el('button', {
            type: 'button',
            className: 'bt-collapse-btn',
            title: '展开子树',
            textContent: `+${Model.collectSubtreeIds(state.doc, id).length - 1}`,
            onClick: (e) => {
              e.stopPropagation();
              state.collapsed.delete(id);
              render();
            },
          })
          : null;

        const makeSlot = (pos, label) => {
          const slot = el('div', {
            className: `bt-drop-slot slot-${pos}`,
            textContent: label,
            onDragenter: (e) => {
              if (canDropAt(state.dragPayload, id, pos)) {
                e.preventDefault();
                slot.classList.add('over');
                slot.classList.remove('invalid');
              }
            },
            onDragover: (e) => {
              const valid = canDropAt(state.dragPayload, id, pos);
              if (valid) {
                e.preventDefault();
                if (e.dataTransfer) {
                  e.dataTransfer.dropEffect = state.dragPayload?.kind === 'node' ? 'move' : 'copy';
                }
                slot.classList.add('over');
                slot.classList.remove('invalid');
              } else {
                slot.classList.add('invalid');
                slot.classList.remove('over');
              }
            },
            onDragleave: () => {
              slot.classList.remove('over', 'invalid');
            },
            onDrop: (e) => {
              e.preventDefault();
              e.stopPropagation();
              slot.classList.remove('over', 'invalid');
              rootEl.querySelector('.bt-canvas-viewport')?.classList.remove('drag-active');
              const payload = state.dragPayload;
              state.dragPayload = null;
              executeDrop(payload, id, pos);
            },
          });
          return slot;
        };

        const slots = [];
        if (id !== state.doc.rootId) {
          slots.push(makeSlot('before', '之前'));
          slots.push(makeSlot('after', '之后'));
        }
        if (spec && spec.maxChildren > 0) {
          slots.push(makeSlot('inside', '放入内部作为子节点'));
        }

        const card = el('div', {
          className: cls,
          dataset: { nodeId: id, cat: spec ? spec.category : 'unknown' },
          style: `left:${p.x}px;top:${p.y}px;`,
          onClick: (e) => {
            e.stopPropagation();
            state.selectedId = id;
            state.focusedPort = null;
            state.inspectorOpen = true;
            state.hideRight = false;
            render();
          },
          onDblclick: (e) => {
            if (kids.length > 0) {
              e.stopPropagation();
              if (state.collapsed.has(id)) state.collapsed.delete(id);
              else state.collapsed.add(id);
              render();
            }
          },
        }, [
          el('div', { className: 'bt-node-main' }, [
            el('span', {
              className: 'bt-node-icon-tile',
              title: spec ? spec.badge : '未注册节点',
              'aria-hidden': 'true',
            }, [makeIcon(iconKeyForNode(node.type, spec ? spec.category : 'unknown'))]),
            el('div', { className: 'bt-node-info' }, [
              el('div', { className: 'bt-node-title', textContent: node.name || (spec ? spec.zhName : node.type) }),
              el('div', { className: 'bt-node-type', textContent: node.type }),
            ]),
          ]),
          (statusIcon || reorderHandle || collapseBtn)
            ? el('div', { className: 'bt-node-corner' }, [statusIcon, collapseBtn, reorderHandle])
            : null,
          portPills.length ? el('div', { className: 'bt-node-ports' }, portPills) : null,
          el('div', { className: 'bt-drop-slots' }, slots),
        ]);

        // 拖动卡片本体仅做视觉布局微调（不修改执行顺序）
        card.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          if (e.target.closest('.bt-reorder-handle, .bt-collapse-btn, .bt-drop-slot')) return;
          e.stopPropagation();
          const startX = e.clientX;
          const startY = e.clientY;
          const orig = state.visualOffsets[id] || { dx: 0, dy: 0 };
          let moved = false;
          const onMove = (ev) => {
            const dx = (ev.clientX - startX) / state.zoom;
            const dy = (ev.clientY - startY) / state.zoom;
            if (!moved && Math.hypot(dx, dy) < 5) return;
            moved = true;
            state.visualOffsets[id] = { dx: orig.dx + dx, dy: orig.dy + dy };
            card.style.left = (layout.positions[id].x + orig.dx + dx) + 'px';
            card.style.top = (layout.positions[id].y + orig.dy + dy) + 'px';
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            if (moved) render();
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });

        stage.append(card);
      }

      const viewport = el('div', { className: 'bt-canvas-viewport', tabindex: 0, 'aria-label': '行为树有序画布' }, [stage]);

      viewport.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.target.closest('.bt-node')) return;
        viewport.classList.add('panning');
        const sx = e.clientX;
        const sy = e.clientY;
        const ox = state.pan.x;
        const oy = state.pan.y;
        const onMove = (ev) => {
          state.pan = { x: ox + (ev.clientX - sx), y: oy + (ev.clientY - sy) };
          stage.style.transform = `translate(${state.pan.x}px,${state.pan.y}px) scale(${state.zoom})`;
        };
        const onUp = () => {
          viewport.classList.remove('panning');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });

      viewport.addEventListener('wheel', (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        state.zoom = Number(Math.min(1.8, Math.max(0.4, state.zoom * factor)).toFixed(2));
        render();
      }, { passive: false });

      return el('section', { className: 'bt-canvas-pane', 'aria-label': '行为树画布区' }, [
        // 悬浮左上胶囊：撤销 / 重做 | 自动布局（对齐预览 1）
        el('div', { className: 'bt-canvas-float-tl' }, [
          state.hideLeft ? el('div', { className: 'bt-float-pill' }, [
            el('button', {
              type: 'button',
              className: 'bt-float-btn',
              title: '展开左侧节点库',
              'aria-label': '展开左侧节点库',
              onClick: () => { state.hideLeft = false; state.focusMode = false; render(); },
            }, [makeIcon('sidebar')]),
          ]) : null,
          el('div', { className: 'bt-float-pill', role: 'toolbar', 'aria-label': '画布快捷操作' }, [
            el('button', {
              type: 'button',
              className: 'bt-float-btn',
              disabled: !state.history.length || state.readOnly,
              title: `撤销 (Ctrl+Z · 剩余 ${state.history.length})`,
              onClick: undo,
            }, [makeIcon('undo'), el('span', { className: 'sr-only', textContent: '撤销' })]),
            el('button', {
              type: 'button',
              className: 'bt-float-btn',
              disabled: !state.future.length || state.readOnly,
              title: `重做 (Ctrl+Shift+Z · 剩余 ${state.future.length})`,
              onClick: redo,
            }, [makeIcon('redo'), el('span', { className: 'sr-only', textContent: '重做' })]),
            el('span', { className: 'bt-float-sep', 'aria-hidden': 'true' }),
            el('button', {
              type: 'button',
              className: 'bt-float-btn',
              title: '自动布局（按执行顺序排布画布，不改变优先级）',
              onClick: autoLayout,
            }, [makeIcon('layout'), el('span', { className: 'sr-only', textContent: '自动布局' })]),
          ]),
        ]),

        // 悬浮右上按钮：专注模式（全屏画布）
        el('div', { className: 'bt-canvas-float-tr' }, [
          el('div', { className: 'bt-float-pill' }, [
            el('button', {
              type: 'button',
              className: 'bt-float-btn' + (state.focusMode ? ' active' : ''),
              title: state.focusMode ? '退出专注模式' : '专注模式（收起侧栏最大化画布）',
              'aria-label': state.focusMode ? '退出专注模式' : '专注模式',
              onClick: () => {
                state.focusMode = !state.focusMode;
                if (state.focusMode) {
                  state.hideLeft = true;
                  state.inspectorOpen = false;
                  state.dockExpanded = false;
                } else {
                  state.hideLeft = false;
                }
                render();
                fitCanvas();
                render();
              },
            }, [makeIcon('expand')]),
          ]),
        ]),

        viewport,

        // 悬浮右下缩放胶囊：− 100% + | 适应画布（对齐预览 1）
        el('div', { className: 'bt-float-pill bt-canvas-float-br', 'aria-label': '画布缩放控制' }, [
          el('button', { type: 'button', className: 'bt-float-btn', textContent: '−', title: '缩小', onClick: () => { state.zoom = Math.max(0.45, Number((state.zoom - 0.1).toFixed(2))); render(); } }),
          el('span', { className: 'bt-zoom-readout', textContent: Math.round(state.zoom * 100) + '%' }),
          el('button', { type: 'button', className: 'bt-float-btn', textContent: '+', title: '放大', onClick: () => { state.zoom = Math.min(1.8, Number((state.zoom + 0.1).toFixed(2))); render(); } }),
          el('span', { className: 'bt-float-sep', 'aria-hidden': 'true' }),
          el('button', {
            type: 'button',
            className: 'bt-float-btn',
            title: '适应画布 (快捷键 0)',
            onClick: () => { fitCanvas(); render(); },
          }, [makeIcon('fit'), el('span', { className: 'sr-only', textContent: '适应画布' })]),
        ]),
      ]);
    }

    function renderInspector() {
      const tabs = el('div', { className: 'bt-tabs', role: 'tablist' }, [
        el('button', {
          type: 'button',
          className: 'bt-tab-btn' + (state.inspectorTab === 'props' ? ' active' : ''),
          textContent: '节点属性',
          onClick: () => { state.inspectorTab = 'props'; render(); },
        }),
        el('button', {
          type: 'button',
          className: 'bt-tab-btn' + (state.inspectorTab === 'bb' ? ' active' : ''),
          textContent: '黑板',
          onClick: () => { state.inspectorTab = 'bb'; render(); },
        }),
      ]);
      const vw = typeof globalScope.innerWidth === 'number' ? globalScope.innerWidth : 1920;
      const overlayMode = !state.inspectorPinned || vw <= 1420;

      return el('aside', {
        className: 'bt-inspector' + (overlayMode ? ' overlay-mode' : ''),
        'aria-label': '属性与黑板面板',
      }, [
        el('div', { className: 'bt-pane-head' }, [
          tabs,
          vw > 1420 ? el('button', {
            type: 'button',
            className: 'bt-btn compact ghost' + (state.inspectorPinned ? ' active' : ''),
            title: state.inspectorPinned ? '取消固定（改为浮层抽屉）' : '固定到画布右侧',
            textContent: state.inspectorPinned ? '已固定' : '固定',
            onClick: () => { state.inspectorPinned = !state.inspectorPinned; render(); },
          }) : null,
          el('button', {
            type: 'button',
            className: 'bt-btn compact ghost',
            title: '关闭属性栏',
            'aria-label': '关闭属性栏',
            textContent: '✕',
            onClick: () => { state.inspectorOpen = false; render(); },
          }),
        ]),
        el('div', { className: 'bt-pane-body' }, [
          state.inspectorTab === 'props' ? renderNodeProps() : renderBlackboardPanel(),
        ]),
      ]);
    }

    function renderNodeProps() {
      const id = state.selectedId;
      const node = state.doc.nodes[id];
      if (!node) return el('p', { className: 'subtle', textContent: '在画布中点击任意节点查看与编辑属性。' });
      const spec = Model.NODE_CATALOG[node.type];
      const { parents } = Model.buildParentMap(state.doc);
      const parentId = parents[id];
      const siblings = parentId ? (state.doc.nodes[parentId]?.children || []) : [];
      const siblingIdx = siblings.indexOf(id);

      const sections = [];

      // 1. 基本信息与快捷操作
      const nameInput = el('input', {
        type: 'text',
        value: node.name || '',
        disabled: state.readOnly,
        placeholder: '输入中文用途说明（对应 XML name 属性）',
        onChange: (e) => {
          const res = Model.updateNode(state.doc, id, { name: e.target.value });
          if (res.ok) commitDoc(res.doc, { selectedId: id });
        },
      });

      sections.push(el('div', { className: 'bt-prop-section' }, [
        el('h4', { textContent: '节点标识与顺序' }),
        el('label', { textContent: '中文用途（name）' }),
        nameInput,
        el('div', { className: 'message-info', textContent: `真实注册类型：${node.type}\n类别：${spec ? spec.badge : '未注册节点'}\n说明：${spec ? spec.summary : '当前项目 C++ 未注册此节点。'}` }),
        !state.readOnly ? el('div', { className: 'bt-bar-actions' }, [
          el('button', {
            type: 'button',
            className: 'bt-btn compact',
            disabled: siblingIdx <= 0,
            textContent: '← 前移(更高优先)',
            title: 'Alt+←',
            onClick: () => {
              const res = Model.shiftSibling(state.doc, id, -1);
              if (res.ok) commitDoc(res.doc, { selectedId: id, status: '已将节点前移一位（提高执行优先级）。' });
            },
          }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact',
            disabled: siblingIdx < 0 || siblingIdx >= siblings.length - 1,
            textContent: '→ 后移(更低优先)',
            title: 'Alt+→',
            onClick: () => {
              const res = Model.shiftSibling(state.doc, id, +1);
              if (res.ok) commitDoc(res.doc, { selectedId: id, status: '已将节点后移一位（降低执行优先级）。' });
            },
          }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact',
            disabled: id === state.doc.rootId,
            textContent: '复制整支',
            onClick: () => {
              const res = Model.duplicateSubtree(state.doc, id);
              if (res.ok) commitDoc(res.doc, { selectedId: res.insertedId, status: '已复制整条子树分支。' });
              else { setStatus(res.error, true); render(); }
            },
          }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact danger',
            disabled: id === state.doc.rootId,
            textContent: '删除分支',
            onClick: () => {
              const res = Model.deleteSubtree(state.doc, id);
              if (res.ok) commitDoc(res.doc, { selectedId: res.nextSelectedId, status: `已删除分支（共 ${res.removedIds.length} 个节点）。` });
              else { setStatus(res.error, true); render(); }
            },
          }),
        ]) : null,
      ]));

      // 2. 端口绑定编辑
      if (spec && spec.ports.length > 0) {
        const portCards = spec.ports.map((pSpec) => {
          const curVal = Object.prototype.hasOwnProperty.call(node.ports || {}, pSpec.name) ? String(node.ports[pSpec.name]) : '';
          const isBb = Model.isBlackboardRef(curVal);
          const lockedToBb = pSpec.direction === 'out' || Boolean(pSpec.blackboardOnly);
          const modeBb = lockedToBb || isBb;
          const compatibleKeys = Object.values(Model.BLACKBOARD_KEYS).filter((k) => {
            if (k.type !== pSpec.type) return false;
            return pSpec.direction === 'out' ? k.bindableOut : k.bindableIn;
          });

          const setPort = (val) => {
            const res = Model.updateNode(state.doc, id, { portName: pSpec.name, portValue: val });
            if (res.ok) commitDoc(res.doc, { selectedId: id });
          };

          let controlEl;
          if (modeBb) {
            const select = el('select', {
              disabled: state.readOnly,
              'aria-label': `${pSpec.name} 黑板键`,
              onChange: (e) => {
                if (e.target.value === '__clear__') setPort(null);
                else setPort(e.target.value);
              },
            });
            select.add(new Option(pSpec.required ? '— 请选择黑板键 —' : '— 不填写（使用默认值）—', '__clear__'));
            for (const k of compatibleKeys) {
              select.add(new Option(`{${k.key}}  · ${k.origin === 'decorator' ? '巡逻输出' : '参数初始化'}`, `{${k.key}}`));
            }
            if (curVal && !compatibleKeys.some((k) => `{${k.key}}` === curVal)) {
              select.add(new Option(`${curVal}（当前值）`, curVal));
            }
            select.value = curVal || '__clear__';
            controlEl = select;
          } else if (pSpec.type === 'bool') {
            const select = el('select', {
              disabled: state.readOnly,
              onChange: (e) => setPort(e.target.value === '__clear__' ? null : e.target.value),
            });
            select.add(new Option(`默认 (${pSpec.defaultValue || '未填'})`, '__clear__'));
            select.add(new Option('true', 'true'));
            select.add(new Option('false', 'false'));
            select.value = (curVal === 'true' || curVal === 'false') ? curVal : '__clear__';
            controlEl = select;
          } else {
            controlEl = el('input', {
              type: pSpec.type === 'double' ? 'number' : 'text',
              step: pSpec.type === 'double' ? 'any' : undefined,
              value: curVal,
              disabled: state.readOnly,
              placeholder: pSpec.defaultValue ? `默认 ${pSpec.defaultValue}` : `输入 ${pSpec.type} 常量`,
              onChange: (e) => setPort(e.target.value.trim() || null),
            });
          }

          const boundKey = Model.extractBlackboardKey(curVal);
          const bbMeta = boundKey ? Model.BLACKBOARD_KEYS[boundKey] : null;

          return el('div', { className: 'bt-port-card' + (state.focusedPort === pSpec.name ? ' focused' : '') }, [
            el('div', { className: 'bt-port-head' }, [
              el('code', { textContent: `${pSpec.name} (${pSpec.direction.toUpperCase()} · ${pSpec.type})` }),
              el('span', { className: 'subtle', textContent: pSpec.required ? '必填' : `默认 ${pSpec.defaultValue || '空'}` }),
            ]),
            !lockedToBb ? el('div', { className: 'bt-port-mode-row' }, [
              el('button', {
                type: 'button',
                className: 'bt-btn compact' + (modeBb ? ' active' : ''),
                disabled: state.readOnly,
                textContent: '黑板键 {key}',
                onClick: () => {
                  const fallback = pSpec.recommendedBinding && Model.isBlackboardRef(pSpec.recommendedBinding)
                    ? pSpec.recommendedBinding
                    : (compatibleKeys[0] ? `{${compatibleKeys[0].key}}` : '');
                  if (fallback) setPort(fallback);
                },
              }),
              el('button', {
                type: 'button',
                className: 'bt-btn compact' + (!modeBb ? ' active' : ''),
                disabled: state.readOnly,
                textContent: '常量',
                onClick: () => setPort(pSpec.defaultValue || (pSpec.type === 'double' ? '0.2' : 'navigation')),
              }),
            ]) : el('div', { className: 'bt-port-meta', textContent: pSpec.direction === 'out' ? '输出端口只能绑定黑板键 {key}' : 'PoseStamped 端口只能绑定已有位姿黑板键' }),
            controlEl,
            el('div', { className: 'bt-port-meta', textContent: pSpec.desc }),
            bbMeta ? el('div', {
              className: 'bt-port-meta',
              textContent: `写入者：${bbMeta.writers.join('；')} ｜ 范围：${bbMeta.scope}`,
            }) : null,
          ]);
        });

        sections.push(el('div', { className: 'bt-prop-section' }, [
          el('h4', { textContent: '端口与黑板绑定' }),
          ...portCards,
        ]));
      }

      // 未知端口清理支持
      const declaredSet = new Set((spec?.ports || []).map((p) => p.name));
      const extraPorts = Object.entries(node.ports || {}).filter(([k]) => !declaredSet.has(k));
      if (extraPorts.length) {
        sections.push(el('div', { className: 'bt-prop-section' }, [
          el('h4', { textContent: '未声明端口' }),
          ...extraPorts.map(([k, v]) => el('div', { className: 'bt-port-card' }, [
            el('div', { className: 'bt-port-head' }, [
              el('code', { textContent: `${k}="${v}"` }),
              !state.readOnly ? el('button', {
                type: 'button',
                className: 'bt-btn compact danger',
                textContent: '移除',
                onClick: () => {
                  const res = Model.updateNode(state.doc, id, { portName: k, portValue: null });
                  if (res.ok) commitDoc(res.doc, { selectedId: id });
                },
              }) : null,
            ]),
          ])),
        ]));
      }

      // 3. C++ 隐式黑板读写与运行注意事项
      if (spec) {
        sections.push(el('div', { className: 'bt-prop-section' }, [
          el('h4', { textContent: 'C++ 实现约束与隐式黑板' }),
          el('p', { className: 'subtle', textContent: spec.notes }),
          spec.implicitReads.length ? el('div', { className: 'bt-port-meta', textContent: '隐式读：' + spec.implicitReads.join('、') }) : null,
          spec.implicitWrites.length ? el('div', { className: 'bt-port-meta', textContent: '隐式写：' + spec.implicitWrites.join('、') }) : null,
        ]));
      }

      return el('div', {}, sections);
    }

    function renderBlackboardPanel() {
      // 扫描当前树里所有显式/隐式使用情况
      const readersByKey = {};
      const writersByKey = {};
      for (const id of Model.collectSubtreeIds(state.doc, state.doc.rootId)) {
        const n = state.doc.nodes[id];
        const spec = Model.NODE_CATALOG[n.type];
        const label = n.name || n.type;
        if (spec) {
          for (const p of spec.ports) {
            const val = n.ports?.[p.name];
            const k = Model.extractBlackboardKey(val);
            if (!k) continue;
            const bucket = p.direction === 'out' ? writersByKey : readersByKey;
            if (!bucket[k]) bucket[k] = [];
            bucket[k].push({ id, label });
          }
          for (const k of spec.implicitReads) {
            if (!readersByKey[k]) readersByKey[k] = [];
            readersByKey[k].push({ id, label: label + '(隐式)' });
          }
          for (const k of spec.implicitWrites) {
            if (!writersByKey[k]) writersByKey[k] = [];
            writersByKey[k].push({ id, label: label + '(隐式)' });
          }
        }
      }

      const cards = Object.values(Model.BLACKBOARD_KEYS).map((meta) => {
        const readers = readersByKey[meta.key] || [];
        const treeWriters = writersByKey[meta.key] || [];
        const active = state.highlightBbKey === meta.key;
        return el('div', {
          className: 'bt-bb-card',
          style: active ? 'border-color:var(--orange);' : '',
          onClick: () => {
            state.highlightBbKey = active ? null : meta.key;
            if (!active && (readers[0] || treeWriters[0])) {
              state.selectedId = (readers[0] || treeWriters[0]).id;
            }
            render();
          },
        }, [
          el('div', { className: 'bt-bb-card-head' }, [
            el('code', { textContent: `{${meta.key}}` }),
            el('span', { className: 'subtle', textContent: `${meta.type} · ${meta.readonly ? '只读' : '树内可写'}` }),
          ]),
          el('p', { textContent: `写入者：${meta.writers.join('；')}${treeWriters.length ? ' ｜ 本树：' + treeWriters.map((x) => x.label).join('、') : ''}` }),
          el('p', { textContent: `本树读取：${readers.length ? readers.map((x) => x.label).join('、') : '当前树未读取'}` }),
          el('p', { textContent: `可用范围：${meta.scope}` }),
        ]);
      });

      return el('div', { className: 'bt-bb-list' }, [
        el('p', { className: 'subtle', textContent: '点击任意黑板键可在画布高亮相关读写节点。来自 ROS 参数或回调的键为只读。' }),
        ...cards,
      ]);
    }

    function renderBottomDock() {
      const val = state.validation;
      const totalIssues = val.issues.length;
      const tabs = [
        { id: 'xml', icon: 'code', label: state.xmlDirtyManual ? 'XML 实时预览 •' : 'XML 实时预览' },
        { id: 'issues', icon: 'list', label: totalIssues > 0 ? `结构检查 (${totalIssues})` : '结构检查' },
        { id: 'diff', icon: null, label: '差异' },
        { id: 'feedback', icon: null, label: '运行反馈' },
      ];

      // 5 态精简验证状态与连接状态（对齐预览 1 & 2 底部 32px 状态栏）
      const factorySig = currentFactoryVerificationSignature();
      const deploySig = currentVerificationSignature();
      const v = state.cppVerify;
      let cppText = '';
      let cppCls = '';
      if (v && v.attempted) {
        const factoryFresh = Boolean((v.factorySignature ? v.factorySignature === factorySig : v.signature === deploySig) && !state.xmlDirtyManual);
        const deployFresh = Boolean(v.signature === deploySig && !state.xmlDirtyManual);
        if (v.tool_available === false || v.verification_level === 'tool_unbuilt') {
          cppText = 'C++ 未构建';
          cppCls = 'warn';
        } else if (!factoryFresh) {
          cppText = 'C++ 已失效';
          cppCls = 'warn';
        } else if (v.ok && !deployFresh) {
          cppText = 'C++ 通过 · 参数已改';
          cppCls = 'warn';
        } else if (v.ok) {
          cppText = 'C++ 验证通过';
          cppCls = 'ok';
        } else {
          cppText = 'C++ 验证失败';
          cppCls = 'err';
        }
      }

      const realRef = state.workbenchState?.mode?.input_source === 'referee';
      const connLabel = state.workbenchConnected
        ? (realRef ? 'ROS 在线 · 真实裁判只读' : 'ROS 在线 · Web 模拟')
        : '离线预览 · 未连接 ROS';

      const showBody = Boolean(state.dockExpanded || state.xmlDirtyManual);
      let bodyContent = null;
      if (showBody) {
        if (state.dockTab === 'issues') bodyContent = renderIssuesTab();
        else if (state.dockTab === 'xml') bodyContent = renderXmlTab();
        else if (state.dockTab === 'diff') bodyContent = renderDiffTab();
        else bodyContent = renderFeedbackTab();
      }

      return el('section', { className: 'bt-dock', 'aria-label': '底部状态栏与展开面板' }, [
        showBody ? el('div', { className: 'bt-dock-body' }, [bodyContent]) : null,
        el('div', { className: 'bt-dock-statusbar' }, [
          el('div', { className: 'bt-dock-left', role: 'tablist' }, [
            ...tabs.map((t) =>
              el('button', {
                type: 'button',
                className: 'bt-dock-tab' + (showBody && state.dockTab === t.id ? ' active' : ''),
                onClick: () => {
                  if (state.dockExpanded && state.dockTab === t.id && !state.xmlDirtyManual) {
                    state.dockExpanded = false;
                  } else {
                    state.dockTab = t.id;
                    state.dockExpanded = true;
                  }
                  render();
                },
              }, [
                t.icon ? makeIcon(t.icon) : null,
                el('span', { textContent: t.label }),
              ])
            ),
            el('span', { className: 'bt-dock-sep', 'aria-hidden': 'true' }),
            el('span', { className: 'bt-dock-nodes-count', textContent: `${Model.countNodes(state.doc)} 个节点` }),
          ]),
          el('div', { className: 'bt-dock-right' }, [
            state.storageError ? el('span', { className: 'bt-status-pill err', textContent: '草稿保存失败' }) : null,
            cppText ? el('span', { className: 'bt-status-pill ' + cppCls, textContent: cppText }) : null,
            el('span', {}, [
              el('span', { className: 'bt-conn-dot' + (state.workbenchConnected ? ' online' : ''), 'aria-hidden': 'true' }),
              el('span', { textContent: connLabel }),
            ]),
          ]),
        ]),
      ]);
    }

    function renderIssuesTab() {
      const val = state.validation;
      const levelLabel = { error: '结构/类型错误（阻止导出可执行 XML）', unsupported: '当前项目不支持（C++ 约束）', warning: '任务/环境风险（需核实）' };
      return el('div', {}, [
        el('div', { className: 'bt-diag-summary', textContent: val.verdictText }),
        val.issues.length === 0
          ? el('p', { className: 'subtle', textContent: '当前无结构错误或风险提示。导出后请在隔离 ROS 域用真实 C++ 节点加载验证。' })
          : el('div', { className: 'bt-diag-list' }, val.issues.map((iss) =>
            el('button', {
              type: 'button',
              className: 'bt-diag-item ' + iss.level,
              onClick: () => {
                if (iss.nodeId) focusNode(iss.nodeId, iss.port);
              },
            }, [
              el('strong', { textContent: `[${levelLabel[iss.level]}] ${iss.title}` }),
              el('small', { textContent: `后果：${iss.impact}` }),
              el('small', { textContent: `建议：${iss.suggestion}` }),
            ])
          )),
      ]);
    }

    function renderXmlTab() {
      const textarea = el('textarea', {
        className: 'bt-xml-textarea',
        spellcheck: 'false',
        'aria-label': 'BehaviorTree.CPP v3 XML 编辑与预览',
        onInput: (e) => {
          state.xmlBuffer = e.target.value;
          if (!state.xmlDirtyManual) {
            state.xmlDirtyManual = true;
            const xmlTabBtn = rootEl.querySelector('.bt-dock-tab.active');
            const labelEl = xmlTabBtn ? (xmlTabBtn.querySelector('span') || xmlTabBtn) : null;
            if (labelEl) labelEl.textContent = 'XML 实时预览 •';
          }
          // 绝不在此处自动回写画布，避免双向监听循环覆盖
        },
      });
      textarea.value = state.xmlBuffer;

      return el('div', {}, [
        el('div', { className: 'bt-xml-bar' }, [
          el('span', {
            className: 'subtle',
            textContent: state.readOnly
              ? '只读模式：显示导入时的原始 XML；不静默删减未知节点或注释。'
              : '图改动会自动更新此 XML；手工修改后需点击「应用到画布」才会解析更新画布。',
          }),
          el('div', { className: 'bt-bar-actions' }, [
            !state.readOnly ? el('button', {
              type: 'button',
              className: 'bt-btn compact primary',
              textContent: '应用到画布',
              onClick: applyManualXml,
            }) : null,
            el('button', {
              type: 'button',
              className: 'bt-btn compact',
              textContent: '还原画布 XML',
              onClick: () => {
                state.pendingXmlGuard = null;
                state.xmlBuffer = currentExportXml();
                state.xmlDirtyManual = false;
                state.xmlApplyError = '';
                render();
              },
            }),
            el('button', {
              type: 'button',
              className: 'bt-btn compact',
              textContent: '复制 XML',
              onClick: () => {
                if (navigator.clipboard?.writeText) {
                  navigator.clipboard.writeText(state.xmlBuffer).then(() => {
                    setStatus('已复制 XML 到剪贴板。', false);
                    render();
                  }).catch(() => {});
                }
              },
            }),
          ]),
        ]),
        textarea,
        state.xmlApplyError ? el('div', { className: 'bt-xml-error', role: 'alert', textContent: state.xmlApplyError }) : null,
      ]);
    }

    function renderDiffTab() {
      const curXml = currentExportXml();
      const diff = Xml.compareDocs(state.baseDoc, state.doc, state.baseXml, curXml);
      const prioCards = diff.currentPriorities.map((p) =>
        el('div', { className: 'bt-diff-prio-card' }, [
          el('div', { textContent: `选择器「${p.selectorName}」当前优先级：${p.orderText}` }),
          p.interaction ? el('div', { style: 'margin-top:4px;font-weight:700;', textContent: p.interaction }) : null,
        ])
      );

      return el('div', {}, [
        el('div', { className: 'bt-diff-summary' }, [
          el('div', {
            className: 'bt-diag-summary',
            textContent: `相对基线（${state.sourceLabel}）：节点数 ${diff.baseCount} → ${diff.curCount}（${diff.deltaCount >= 0 ? '+' : ''}${diff.deltaCount}）｜ XML 行变更 +${diff.addedLines} / -${diff.deletedLines}`,
          }),
          ...prioCards,
        ]),
        !diff.changed
          ? el('p', { className: 'subtle', textContent: '当前相对基线无 XML 文本改动；无改动下载将保留原文。' })
          : el('div', { className: 'bt-diff-lines' }, diff.lineOps.map((op) =>
            el('div', {
              className: 'bt-diff-line ' + op.type,
              textContent: (op.type === 'add' ? '+ ' : op.type === 'del' ? '- ' : '  ') + op.text,
            })
          )),
      ]);
    }

    function renderFeedbackTab() {
      const ws = state.workbenchState;
      const f = ws?.feedback;
      if (!state.workbenchConnected || !f) {
        return el('p', {
          className: 'subtle',
          textContent: '当前未收到运行中的 /qyg/decision/status 反馈。编辑器支持完全离线编辑与导出；启动 qyg_bt 后此处仅显示运行节点摘要（绝不冒充草稿运行结果）。',
        });
      }
      const rs = f.robot_status;
      return el('div', {}, [
        el('div', {
          className: 'bt-diag-summary',
          textContent: `当前运行节点摘要（树：${f.tree_xml || '未知'} · 非当前草稿模拟 · 现有 v1 反馈不能证明单个叶子返回 SUCCESS）`,
        }),
        el('div', { className: 'facts telemetry-cards' }, [
          el('div', { className: 'tele-card' }, [
            el('small', { textContent: '运行任务 / 导航状态' }),
            el('strong', { textContent: `${f.task || '—'} · ${f.navigation_state || '—'}` }),
            el('span', { className: 'tele-sub', textContent: f.reason || '—' }),
          ]),
          el('div', { className: 'tele-card' }, [
            el('small', { textContent: '决策收到血量' }),
            el('strong', { textContent: rs ? `${rs.current_hp} / ${rs.maximum_hp}` : '—' }),
            el('span', { className: 'tele-sub', textContent: `输入来源：${f.input_source || '—'}` }),
          ]),
          el('div', { className: 'tele-card' }, [
            el('small', { textContent: '视觉 / 巡逻摘要' }),
            el('strong', { textContent: f.vision_received ? (f.vision_valid ? '有效目标' : '参考无效') : '未收到视觉' }),
            el('span', { className: 'tele-sub', textContent: f.patrol ? `巡逻点 ${f.patrol.current_point || '—'} / ${f.patrol.count}` : '无巡逻摘要' }),
          ]),
        ]),
      ]);
    }

    function openConfigureTab(kind) {
      if (kind === 'csv') {
        state.activeSubTab = 'csv';
        state.configCategory = 'csv';
      } else {
        state.activeSubTab = 'params';
        if (state.configCategory === 'csv' || !['match', 'vision', 'center', 'supply', 'nav'].includes(state.configCategory)) {
          state.configCategory = state.oldVenueUnconfirmed.center ? 'center' : (state.oldVenueUnconfirmed.supply ? 'supply' : 'match');
        } else if (state.oldVenueUnconfirmed.center) {
          state.configCategory = 'center';
        }
      }
      render();
    }

    function renderDeployDrawer() {
      if (!state.deployDrawerOpen || !Project) return null;
      const bodyEl = Project.renderProjectPanel(el, {
        getContext: () => ({
          draftName: state.draftName,
          createdAt: state.createdAt,
          sourceLabel: state.sourceLabel,
          doc: state.doc,
          baseDoc: state.baseDoc,
          baseXml: state.baseXml,
          currentXml: currentExportXml(),
          xmlDirtyManual: state.xmlDirtyManual,
          validation: state.validation,
          params: state.params,
          baseParams: state.baseParams,
          oldVenueUnconfirmed: state.oldVenueUnconfirmed,
          externalCsvConfirmedPath: state.externalCsvConfirmedPath,
          waypoints: state.waypoints,
          baseCsvText: state.baseCsvText,
          nodeModelSync: state.nodeModelSync,
          cppVerify: state.cppVerify,
          cppVerifyBusy: state.cppVerifyBusy,
          lastExport: state.lastExport,
          workbenchState: state.workbenchState,
          workbenchConnected: state.workbenchConnected,
        }),
        getLaunchConfig: () => state.launchConfig,
        updateLaunchConfig: (patch) => {
          state.launchConfig = Object.assign({}, state.launchConfig, patch);
          if (state.launchConfig.launchFile === 'center.launch.py') {
            state.launchConfig.inputSource = 'web';
            if (Params && state.params.input_source === 'referee') {
              state.params = Object.assign({}, state.params, { input_source: 'web' });
              setStatus('已切换为 center.launch.py，已自动将 YAML 参数 input_source 对齐为 web。', false);
            }
          }
          persistCurrentDraft(false);
          render();
        },
        syncPatrolCsvPath: (csvPath) => {
          if (!Params) return;
          state.params = Object.assign({}, state.params, { patrol_csv: csvPath });
          state.externalCsvConfirmedPath = '';
          const saved = persistCurrentDraft(false);
          setStatus(saved.ok ? `已将 YAML 的 patrol_csv 同步为 ${csvPath}。` : state.storageError, !saved.ok);
          render();
        },
        confirmExternalCsv: (csvPath) => {
          state.externalCsvConfirmedPath = String(csvPath || '').trim();
          const saved = persistCurrentDraft(false);
          setStatus(
            saved.ok
              ? (state.externalCsvConfirmedPath ? `已显式确认使用外部 CSV：${state.externalCsvConfirmedPath}。` : '已撤销外部 CSV 确认。')
              : state.storageError,
            !saved.ok
          );
          render();
        },
        focusTreeNode: (nodeId, portName) => {
          state.activeSubTab = 'canvas';
          state.deployDrawerOpen = false;
          if (globalScope.QygWorkbench?.setView) globalScope.QygWorkbench.setView('design');
          focusNode(nodeId, portName);
        },
        formatTime,
        newProject: () => guardManualXml('新建空白工程', () => { state.deployDrawerOpen = false; openNewBlank(); }),
        importProject: () => triggerFileImport('json'),
        saveCopy: () => guardManualXml('保存本地副本', () => {
          const res = persistCurrentDraft(true);
          setStatus(res.ok ? `已另存本地副本「${res.env.draftName}」。` : state.storageError, !res.ok);
          render();
        }),
        exportProjectJson: handleExportProjectJson,
        exportXml: handleExportXml,
        exportYaml: handleExportYaml,
        exportCsv: handleExportCsv,
        runCppVerify: runCppFactoryVerify,
        copyText: copyToClipboard,
      });

      const drawer = el('aside', { className: 'bt-deploy-drawer', role: 'dialog', 'aria-label': '导出与部署抽屉', onClick: (e) => e.stopPropagation() }, [
        el('div', { className: 'bt-drawer-head' }, [
          el('strong', { textContent: '导出与部署' }),
          el('button', {
            type: 'button',
            className: 'bt-btn compact ghost',
            'aria-label': '关闭导出与部署抽屉',
            textContent: '✕ 关闭',
            onClick: () => { state.deployDrawerOpen = false; render(); },
          }),
        ]),
        bodyEl,
      ]);

      return el('div', {
        className: 'bt-drawer-backdrop',
        onClick: () => { state.deployDrawerOpen = false; render(); },
      }, [drawer]);
    }

    function renderConfigureView() {
      const cats = [
        { id: 'csv', icon: 'route', label: '巡逻路线' },
        { id: 'vision', icon: 'eye', label: '视觉参数' },
        { id: 'match', icon: 'flag', label: '比赛参数' },
        { id: 'center', icon: 'target', label: '中心点', warn: state.oldVenueUnconfirmed.center && state.params.center_goal_configured },
        { id: 'supply', icon: 'shield', label: '补给区', warn: state.oldVenueUnconfirmed.supply && state.params.supply_goal_configured },
        { id: 'nav', icon: 'sliders', label: '高级设置' },
      ];

      const nav = el('aside', { className: 'bt-config-nav', 'aria-label': '配置分类' }, cats.map((c) => el('button', {
        type: 'button',
        className: 'bt-config-cat-btn' + (state.configCategory === c.id ? ' active' : ''),
        dataset: { configCat: c.id, studioSubtab: c.id === 'csv' ? 'csv' : (c.id === 'center' ? 'params' : undefined) },
        onClick: () => {
          state.configCategory = c.id;
          state.activeSubTab = c.id === 'csv' ? 'csv' : 'params';
          render();
        },
      }, [
        el('span', { className: 'bt-config-cat-left' }, [
          makeIcon(c.icon),
          el('span', { textContent: c.label }),
        ]),
        c.warn ? el('span', { className: 'bt-config-cat-warn', title: '含未核对旧场地坐标' }) : null,
      ])));

      let mainContent;
      if (state.configCategory === 'csv' && Csv) {
        mainContent = Csv.renderCsvPanel(el, svgEl, {
          getWaypoints: () => state.waypoints,
          getMapFrame: () => (state.params && state.params.map_frame) || 'map',
          getShowAdvanced: () => state.csvShowAdvanced,
          toggleAdvanced: () => { state.csvShowAdvanced = !state.csvShowAdvanced; render(); },
          setWaypoints: (nextList, msg) => {
            state.waypoints = Csv.cloneWaypoints(nextList);
            const saved = persistCurrentDraft(false);
            if (!saved.ok) setStatus(state.storageError, true);
            else if (msg) setStatus(msg, false);
            render();
          },
          addWaypoint: () => {
            const idx = state.waypoints.length + 1;
            const last = state.waypoints[state.waypoints.length - 1];
            const wp = Csv.createWaypoint({
              id: `wp_${idx}`,
              pose_x: last && typeof last.pose_x === 'number' && Number.isFinite(last.pose_x) ? Number((last.pose_x + 1.0).toFixed(2)) : 0.0,
              pose_y: last && typeof last.pose_y === 'number' && Number.isFinite(last.pose_y) ? last.pose_y : 0.0,
              pose_z: 0.0,
              yaw_deg: 0.0,
              wait_sec: 0.0,
            });
            state.waypoints = [...Csv.cloneWaypoints(state.waypoints), wp];
            const saved = persistCurrentDraft(false);
            setStatus(saved.ok ? `已新增航点 ${wp.id}。` : state.storageError, !saved.ok);
            render();
          },
          importCsv: () => triggerYamlOrCsvImport('csv'),
          exportCsv: handleExportCsv,
        });
      } else if (Params) {
        mainContent = Params.renderParamsPanel(el, {
          getParams: () => state.params,
          getBaseParams: () => state.baseParams,
          getActiveGroup: () => state.configCategory === 'csv' ? 'match' : state.configCategory,
          getLaunchFile: () => state.launchConfig.launchFile,
          getOldVenueUnconfirmed: () => state.oldVenueUnconfirmed,
          getTreeContext: () => Project ? Project.inspectTreeUsage(state.doc) : {},
          confirmOldVenueTarget: (target) => {
            if (target !== 'center' && target !== 'supply') return;
            state.oldVenueUnconfirmed = Object.assign({}, state.oldVenueUnconfirmed, { [target]: false });
            const saved = persistCurrentDraft(false);
            setStatus(saved.ok ? `已确认${target === 'center' ? '中心点' : '补给区'}坐标核对完成。` : state.storageError, !saved.ok);
            render();
          },
          updateParam: (key, val) => {
            state.params = Object.assign({}, state.params, { [key]: val });
            if (key === 'center_x' || key === 'center_y' || key === 'center_yaw_deg' || (key === 'center_goal_configured' && !val)) {
              state.oldVenueUnconfirmed = Object.assign({}, state.oldVenueUnconfirmed, { center: false });
            }
            if (key === 'supply_x' || key === 'supply_y' || key === 'supply_yaw_deg' || (key === 'supply_goal_configured' && !val)) {
              state.oldVenueUnconfirmed = Object.assign({}, state.oldVenueUnconfirmed, { supply: false });
            }
            if (key === 'patrol_csv') state.externalCsvConfirmedPath = '';
            persistCurrentDraft(false);
            render();
          },
          updateParamsBatch: (patch) => {
            state.params = Object.assign({}, state.params, patch);
            const nextOld = Object.assign({}, state.oldVenueUnconfirmed);
            if (Object.prototype.hasOwnProperty.call(patch, 'center_goal_configured') && !patch.center_goal_configured) nextOld.center = false;
            if (Object.prototype.hasOwnProperty.call(patch, 'supply_goal_configured') && !patch.supply_goal_configured) nextOld.supply = false;
            state.oldVenueUnconfirmed = nextOld;
            if (Object.prototype.hasOwnProperty.call(patch, 'patrol_csv')) state.externalCsvConfirmedPath = '';
            const saved = persistCurrentDraft(false);
            setStatus(saved.ok ? '已更新参数配置。' : state.storageError, !saved.ok);
            render();
          },
          loadPreset: async (kind) => {
            if (!state.seeds[kind + 'Yaml']) await loadBuiltinTemplates();
            const raw = state.seeds[kind + 'Yaml'];
            if (!raw) { setStatus(`后端离线，无法读取内置 ${kind}.yaml，请点击「导入 YAML」。`, true); render(); return; }
            const parsed = Params.parseParamsYaml(raw);
            if (!parsed.ok) { setStatus('内置 YAML 解析失败：' + parsed.error, true); render(); return; }
            state.params = parsed.params;
            if (state.launchConfig.launchFile === 'center.launch.py') state.params.input_source = 'web';
            state.baseParams = Params.cloneParams(state.params);
            state.oldVenueUnconfirmed = kind === 'center'
              ? { center: Boolean(state.params.center_goal_configured), supply: Boolean(state.params.supply_goal_configured) }
              : { center: false, supply: false };
            state.externalCsvConfirmedPath = '';
            const saved = persistCurrentDraft(false);
            setStatus(saved.ok ? `已载入内置 ${kind}.yaml 参数副本（不修改原文件）。` : state.storageError, !saved.ok);
            render();
          },
          resetDefaults: () => {
            state.params = Params.createDefaultParams();
            state.oldVenueUnconfirmed = { center: false, supply: false };
            state.externalCsvConfirmedPath = '';
            const saved = persistCurrentDraft(false);
            setStatus(saved.ok ? '已恢复全部 ROS 2 参数默认值。' : state.storageError, !saved.ok);
            render();
          },
          importYaml: () => triggerYamlOrCsvImport('yaml'),
          exportYaml: handleExportYaml,
        });
      }

      return el('div', { className: 'bt-config-scroll' }, [
        el('div', { className: 'bt-config-shell' }, [
          nav,
          el('div', { className: 'bt-config-main' }, [mainContent]),
        ]),
      ]);
    }

    function render() {
      syncDerived(false);
      syncGlobalTopbar();
      const children = [];
      const alerts = renderCriticalAlerts();

      children.push(renderProjectMenuPopover());
      if (alerts) children.push(alerts);
      if (state.showDrafts) children.push(renderDraftDrawer());

      if ((state.activeSubTab === 'params' || state.activeSubTab === 'csv') && Params && Csv) {
        children.push(renderConfigureView(), renderBottomDock());
        const drawer = renderDeployDrawer();
        if (drawer) children.push(drawer);
        rootEl.replaceChildren(...children);
        return;
      }

      let wsCls = 'bt-workspace';
      if (state.hideLeft) wsCls += ' hide-left';
      if (!state.inspectorOpen) wsCls += ' hide-right';

      const workspace = el('div', { className: wsCls }, [
        renderPalette(),
        renderCanvas(),
        state.inspectorOpen ? renderInspector() : null,
      ]);

      children.push(workspace, renderBottomDock());
      const drawer = renderDeployDrawer();
      if (drawer) children.push(drawer);
      rootEl.replaceChildren(...children);
    }

    // ---------- Keyboard Shortcuts (Design workspace) ----------
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (state.deployDrawerOpen || state.projectMenuOpen || state.showDrafts) {
          state.deployDrawerOpen = false;
          state.projectMenuOpen = false;
          state.showDrafts = false;
          render();
          return;
        }
      }
      const view = document.body.dataset.view;
      if (view !== 'design' && view !== 'editor') return;
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      if (['input', 'textarea', 'select'].includes(tag)) return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((mod && e.key.toLowerCase() === 'z' && e.shiftKey) || (mod && e.key.toLowerCase() === 'y')) {
        e.preventDefault();
        redo();
      } else if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (state.selectedId && state.selectedId !== state.doc.rootId) {
          const res = Model.duplicateSubtree(state.doc, state.selectedId);
          if (res.ok) commitDoc(res.doc, { selectedId: res.insertedId, status: '已复制选中分支。' });
        }
      } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const res = Model.shiftSibling(state.doc, state.selectedId, -1);
        if (res.ok) commitDoc(res.doc, { selectedId: state.selectedId, status: '已前移节点优先级。' });
      } else if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const res = Model.shiftSibling(state.doc, state.selectedId, +1);
        if (res.ok) commitDoc(res.doc, { selectedId: state.selectedId, status: '已后移节点优先级。' });
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedId && state.selectedId !== state.doc.rootId) {
        e.preventDefault();
        const res = Model.deleteSubtree(state.doc, state.selectedId);
        if (res.ok) commitDoc(res.doc, { selectedId: res.nextSelectedId, status: '已删除选中分支。' });
      } else if (e.key === '0') {
        fitCanvas();
        render();
      }
    });

    // 点击空白关闭工程下拉菜单
    window.addEventListener('click', () => {
      if (state.projectMenuOpen) {
        state.projectMenuOpen = false;
        render();
      }
    });

    // 初始化：若有最近草稿自动恢复，否则保持空白骨架；同时异步加载包内真实 XML 模板种子
    const existingDrafts = loadSavedDrafts();
    if (existingDrafts.length > 0 && restoreDraftEnvelope(existingDrafts[0])) {
      setStatus(`已恢复上次本地草稿「${state.draftName}」。`, false);
    } else {
      syncDerived(true);
    }
    render();
    loadBuiltinTemplates();

    let lastWorkbenchSig = '';

    function computeWorkbenchSig(wbState, connected) {
      const f = wbState?.feedback;
      const pub = activePublishSummary();
      const rs = f?.robot_status;
      return JSON.stringify([
        Boolean(connected),
        pub.count,
        pub.labels,
        wbState?.mode?.input_source || '',
        wbState?.mode?.vision_topic || '',
        f?.tree_xml || '',
        f?.task || '',
        f?.navigation_state || '',
        f?.reason || '',
        rs?.current_hp ?? null,
        f?.vision_received ?? null,
        f?.vision_valid ?? null,
        f?.patrol?.current_point ?? null,
      ]);
    }

    function isInteractingInsideStudio() {
      if (state.dragPayload || state.xmlDirtyManual || state.projectMenuOpen) return true;
      const active = document.activeElement;
      if (!active || !rootEl.contains(active)) return false;
      const tag = (active.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select';
    }

    return {
      onWorkbenchState(wbState, connected) {
        state.workbenchState = wbState;
        state.workbenchConnected = Boolean(connected);
        const sig = computeWorkbenchSig(wbState, connected);
        if (sig === lastWorkbenchSig) return;
        lastWorkbenchSig = sig;
        const view = document.body.dataset.view;
        if ((view === 'design' || view === 'configure' || view === 'editor') && !isInteractingInsideStudio()) {
          render();
        }
      },
      onActivated() {
        if (state.activeSubTab === 'canvas') fitCanvas();
        render();
      },
      openSubTab(tab) {
        if (tab === 'project') {
          state.deployDrawerOpen = true;
          render();
          return;
        }
        if (tab === 'configure') {
          const usage = Project ? Project.inspectTreeUsage(state.doc) : {};
          const wantCsv = Boolean(usage.treeUsesPatrol && !state.oldVenueUnconfirmed.center && !state.oldVenueUnconfirmed.supply);
          openConfigureTab(wantCsv ? 'csv' : 'params');
          return;
        }
        if (tab === 'params' || tab === 'csv') {
          openConfigureTab(tab);
          return;
        }
        if (tab === 'canvas') {
          state.activeSubTab = 'canvas';
          render();
          fitCanvas();
          render();
        }
      },
      toggleDeployDrawer(open) {
        state.deployDrawerOpen = open === undefined ? !state.deployDrawerOpen : Boolean(open);
        render();
      },
      toggleProjectMenu(open) {
        state.projectMenuOpen = open === undefined ? !state.projectMenuOpen : Boolean(open);
        render();
      },
      openIssuesDock() {
        syncDerived(false);
        state.dockTab = 'issues';
        state.dockExpanded = true;
        setStatus(state.validation.verdictText, !state.validation.canExportExecutable);
        render();
      },
      openDraftById(id) {
        const found = loadSavedDrafts().find((d) => d.id === id);
        if (found) {
          guardManualXml('切换草稿', () => {
            restoreDraftEnvelope(found);
            state.activeSubTab = 'canvas';
            render();
          });
        }
      },
      getState: () => state,
    };
  }

  document.addEventListener('DOMContentLoaded', () => {
    const rootEl = document.getElementById('btStudioRoot');
    if (!rootEl || !Model || !Xml || !Validator) return;
    globalScope.QygBtStudio = createStudio(rootEl);
  });
})(typeof window !== 'undefined' ? window : globalThis);
