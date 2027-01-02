'use strict';

(function (globalScope) {
  const CSV_HEADER = ['id', 'pose_x', 'pose_y', 'pose_z', 'rot_x', 'rot_y', 'rot_z', 'rot_w', 'command', 'wait_sec'];
  const REQUIRED_HEADER = CSV_HEADER.slice(0, 8);
  const NON_PLANAR_EPS = 1e-6;

  // 严格区分合法数字 0 与 null / undefined / '' / NaN / Infinity（绝不把 null 或 '' 静默变成 0）。
  function parseOptionalFiniteNumber(raw) {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? raw : null;
    }
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (!s) return null;
      if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function yawDegToQuat(yawDeg) {
    const yaw = parseOptionalFiniteNumber(yawDeg);
    if (yaw === null) {
      return { rot_x: null, rot_y: null, rot_z: null, rot_w: null };
    }
    const rad = yaw * Math.PI / 180.0;
    const half = rad * 0.5;
    return {
      rot_x: 0.0,
      rot_y: 0.0,
      rot_z: Number(Math.sin(half).toFixed(8)),
      rot_w: Number(Math.cos(half).toFixed(8)),
    };
  }

  function unitQuat(qx, qy, qz, qw) {
    if (![qx, qy, qz, qw].every(isFiniteNum)) return null;
    const norm = Math.hypot(Math.hypot(qx, qy), Math.hypot(qz, qw));
    if (!Number.isFinite(norm) || norm < 1e-12) return null;
    return {
      rot_x: qx / norm,
      rot_y: qy / norm,
      rot_z: qz / norm,
      rot_w: qw / norm,
      norm,
    };
  }

  function normalizeQuat(qx, qy, qz, qw) {
    const u = unitQuat(qx, qy, qz, qw);
    if (!u) return null;
    // 若本身已接近单位四元数（常见小数位四舍五入），保留原始精度，不主动改写或截断非平面 roll/pitch。
    if (Math.abs(u.norm - 1.0) <= 1e-3) {
      return { rot_x: qx, rot_y: qy, rot_z: qz, rot_w: qw, norm: u.norm };
    }
    return u;
  }

  function quatToYawDeg(qx, qy, qz, qw) {
    const q = unitQuat(qx, qy, qz, qw);
    if (!q) return null;
    const yaw = Math.atan2(
      2.0 * (q.rot_w * q.rot_z + q.rot_x * q.rot_y),
      1.0 - 2.0 * (q.rot_y * q.rot_y + q.rot_z * q.rot_z)
    );
    return Number((yaw * 180.0 / Math.PI).toFixed(2));
  }

  function isNonPlanarQuat(qx, qy, qz, qw) {
    const q = unitQuat(qx, qy, qz, qw);
    if (!q) return false;
    return Math.hypot(q.rot_x, q.rot_y) > NON_PLANAR_EPS;
  }

  function createWaypoint(overrides) {
    const o = overrides || {};
    const hasExplicitQuat =
      Object.prototype.hasOwnProperty.call(o, 'rot_x') ||
      Object.prototype.hasOwnProperty.call(o, 'rot_y') ||
      Object.prototype.hasOwnProperty.call(o, 'rot_z') ||
      Object.prototype.hasOwnProperty.call(o, 'rot_w');
    const yawInput = Object.prototype.hasOwnProperty.call(o, 'yaw_deg')
      ? parseOptionalFiniteNumber(o.yaw_deg)
      : 0;
    const q = hasExplicitQuat
      ? {
          rot_x: parseOptionalFiniteNumber(o.rot_x),
          rot_y: parseOptionalFiniteNumber(o.rot_y),
          rot_z: parseOptionalFiniteNumber(o.rot_z),
          rot_w: parseOptionalFiniteNumber(o.rot_w),
        }
      : yawDegToQuat(yawInput);

    const computedYaw = hasExplicitQuat
      ? (Object.prototype.hasOwnProperty.call(o, 'yaw_deg') && parseOptionalFiniteNumber(o.yaw_deg) !== null
          ? parseOptionalFiniteNumber(o.yaw_deg)
          : quatToYawDeg(q.rot_x, q.rot_y, q.rot_z, q.rot_w))
      : yawInput;

    return {
      id: o.id !== undefined && o.id !== null ? String(o.id) : 'wp_1',
      pose_x: Object.prototype.hasOwnProperty.call(o, 'pose_x') ? parseOptionalFiniteNumber(o.pose_x) : 0.0,
      pose_y: Object.prototype.hasOwnProperty.call(o, 'pose_y') ? parseOptionalFiniteNumber(o.pose_y) : 0.0,
      pose_z: Object.prototype.hasOwnProperty.call(o, 'pose_z') ? parseOptionalFiniteNumber(o.pose_z) : 0.0,
      rot_x: q.rot_x,
      rot_y: q.rot_y,
      rot_z: q.rot_z,
      rot_w: q.rot_w,
      yaw_deg: computedYaw,
      nonPlanar: isNonPlanarQuat(q.rot_x, q.rot_y, q.rot_z, q.rot_w),
      command: o.command !== undefined && o.command !== null ? String(o.command) : '',
      wait_sec: Object.prototype.hasOwnProperty.call(o, 'wait_sec') ? parseOptionalFiniteNumber(o.wait_sec) : 0.0,
    };
  }

  function cloneWaypoints(list) {
    return (Array.isArray(list) ? list : []).map((w) => createWaypoint(w));
  }

  function splitCsvColumns(line) {
    return line.split(',').map((s) => s.trim());
  }

  function parsePatrolCsv(csvText, options) {
    const opts = options || {};
    if (typeof csvText !== 'string' || !csvText.trim()) {
      return { ok: false, error: '巡逻 CSV 缺少表头' };
    }
    const rawLines = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    let headerLine = rawLines[0];
    if (headerLine.charCodeAt(0) === 0xfeff) headerLine = headerLine.slice(1);
    const header = splitCsvColumns(headerLine);
    if (header.length < 8 || header.length > 10) {
      return { ok: false, error: '巡逻 CSV 需要 8 至 10 列' };
    }
    for (let i = 0; i < REQUIRED_HEADER.length; i += 1) {
      if (header[i] !== REQUIRED_HEADER[i]) {
        return { ok: false, error: `巡逻 CSV 表头第 ${i + 1} 列不匹配：期望 ${REQUIRED_HEADER[i]}，实际 ${header[i] || '(空)'}` };
      }
    }
    if ((header.length > 8 && header[8] !== '' && header[8] !== 'command') ||
        (header.length > 9 && header[9] !== '' && header[9] !== 'wait_sec')) {
      return { ok: false, error: '巡逻 CSV 可选列应为 command、wait_sec' };
    }

    const waypoints = [];
    for (let idx = 1; idx < rawLines.length; idx += 1) {
      const line = rawLines[idx];
      if (!line.trim()) continue;
      const lineNo = idx + 1;
      const row = splitCsvColumns(line);
      if (row.length < 8 || row.length > 10) {
        return { ok: false, error: `巡逻 CSV 第 ${lineNo} 行：需要 8 至 10 列` };
      }
      const x = parseOptionalFiniteNumber(row[1]);
      const y = parseOptionalFiniteNumber(row[2]);
      const z = parseOptionalFiniteNumber(row[3]);
      const qx = parseOptionalFiniteNumber(row[4]);
      const qy = parseOptionalFiniteNumber(row[5]);
      const qz = parseOptionalFiniteNumber(row[6]);
      const qw = parseOptionalFiniteNumber(row[7]);
      if (![x, y, z, qx, qy, qz, qw].every(isFiniteNum)) {
        return { ok: false, error: `巡逻 CSV 第 ${lineNo} 行：坐标或四元数需要有限数值` };
      }
      const normQ = normalizeQuat(qx, qy, qz, qw);
      if (!normQ) {
        return { ok: false, error: `巡逻 CSV 第 ${lineNo} 行：四元数不能为零` };
      }
      let waitSec = 0.0;
      if (row.length > 9 && row[9] !== '') {
        waitSec = parseOptionalFiniteNumber(row[9]);
        if (!isFiniteNum(waitSec) || waitSec < 0) {
          return { ok: false, error: `巡逻 CSV 第 ${lineNo} 行：等待时间必须为非负有限数值` };
        }
      }
      const nonPlanar = isNonPlanarQuat(normQ.rot_x, normQ.rot_y, normQ.rot_z, normQ.rot_w);
      waypoints.push({
        id: row[0] || `wp_${waypoints.length + 1}`,
        pose_x: x,
        pose_y: y,
        pose_z: z,
        // 完整保留非平面四元数原始精度，不做截断。
        rot_x: normQ.rot_x,
        rot_y: normQ.rot_y,
        rot_z: normQ.rot_z,
        rot_w: normQ.rot_w,
        yaw_deg: quatToYawDeg(normQ.rot_x, normQ.rot_y, normQ.rot_z, normQ.rot_w),
        nonPlanar,
        command: row.length > 8 ? row[8] : '',
        wait_sec: waitSec,
      });
    }

    if (waypoints.length === 0 && opts.requireNonEmpty) {
      return { ok: false, error: '巡逻 CSV 没有点位，请填写真实位姿后重启决策' };
    }
    return { ok: true, waypoints };
  }

  function sanitizeCsvCell(val) {
    return String(val ?? '').replace(/[\r\n,]+/g, '_').trim();
  }

  function formatCsvNumber(n) {
    if (!isFiniteNum(n)) return '';
    return String(n);
  }

  function serializePatrolCsv(waypoints) {
    const lines = [CSV_HEADER.join(',')];
    for (let i = 0; i < (waypoints || []).length; i += 1) {
      const w = waypoints[i];
      const normQ = normalizeQuat(w.rot_x, w.rot_y, w.rot_z, w.rot_w);
      const q = normQ || { rot_x: w.rot_x, rot_y: w.rot_y, rot_z: w.rot_z, rot_w: w.rot_w };
      const row = [
        sanitizeCsvCell(w.id || `wp_${i + 1}`),
        formatCsvNumber(w.pose_x),
        formatCsvNumber(w.pose_y),
        formatCsvNumber(w.pose_z),
        formatCsvNumber(q.rot_x),
        formatCsvNumber(q.rot_y),
        formatCsvNumber(q.rot_z),
        formatCsvNumber(q.rot_w),
        sanitizeCsvCell(w.command || ''),
        formatCsvNumber(w.wait_sec),
      ];
      lines.push(row.join(','));
    }
    return lines.join('\n') + '\n';
  }

  function validateWaypoints(waypoints) {
    const list = Array.isArray(waypoints) ? waypoints : [];
    const errors = [];
    const warnings = [];
    if (list.length === 0) {
      warnings.push({
        index: -1,
        title: '当前巡逻路线为空（仅含表头）',
        fix: 'PatrolPoints 启动时会保持 WAITING_PATROL_POINTS；请添加核对后的航点后再试跑。',
      });
    }
    for (let i = 0; i < list.length; i += 1) {
      const w = list[i];
      const label = `第 ${i + 1} 行 (${w.id || '未命名'})`;
      if (![w.pose_x, w.pose_y, w.pose_z].every(isFiniteNum)) {
        errors.push({ index: i, title: `${label}：X/Y/Z 坐标存在空值或非法数值`, fix: '禁止空值、null、NaN 或 Infinity，绝不会自动补 0。' });
      }
      if (![w.rot_x, w.rot_y, w.rot_z, w.rot_w].every(isFiniteNum)) {
        errors.push({ index: i, title: `${label}：四元数存在空值或非法数值`, fix: '请修正四元数或重设有效 Yaw 角度。' });
      } else if (!normalizeQuat(w.rot_x, w.rot_y, w.rot_z, w.rot_w)) {
        errors.push({ index: i, title: `${label}：四元数模长为 0（零四元数非法）`, fix: 'C++ loadPatrolCsv 会拒绝整份路线；请设置有效四元数或 Yaw。' });
      }
      if (!isFiniteNum(w.wait_sec) || w.wait_sec < 0) {
        errors.push({ index: i, title: `${label}：wait_sec 缺失、为负或非法`, fix: '请填写 >= 0 的有限秒数。' });
      }
      if (w.nonPlanar) {
        warnings.push({
          index: i,
          title: `${label} 含非平面四元数（rot_x=${w.rot_x}, rot_y=${w.rot_y}）`,
          fix: '编辑器已尽量保留原始 roll/pitch 精度；仅当主动修改 Yaw 输入框时才转为平面朝向四元数。',
        });
      }
    }
    return {
      ok: errors.length === 0,
      errors,
      warnings,
    };
  }

  function computeRouteMetrics(waypoints) {
    const list = Array.isArray(waypoints) ? waypoints : [];
    let openLength = 0;
    let totalWait = 0;
    let invalidCount = 0;
    for (let i = 0; i < list.length; i += 1) {
      const w = list[i];
      if (![w.pose_x, w.pose_y, w.pose_z, w.rot_x, w.rot_y, w.rot_z, w.rot_w, w.wait_sec].every(isFiniteNum)) {
        invalidCount += 1;
      }
      if (isFiniteNum(w.wait_sec) && w.wait_sec > 0) totalWait += w.wait_sec;
      if (i > 0) {
        const prev = list[i - 1];
        if (isFiniteNum(w.pose_x) && isFiniteNum(w.pose_y) && isFiniteNum(prev.pose_x) && isFiniteNum(prev.pose_y)) {
          openLength += Math.hypot(w.pose_x - prev.pose_x, w.pose_y - prev.pose_y);
        }
      }
    }
    let loopLength = openLength;
    if (list.length >= 2) {
      const first = list[0];
      const last = list[list.length - 1];
      if (isFiniteNum(first.pose_x) && isFiniteNum(first.pose_y) && isFiniteNum(last.pose_x) && isFiniteNum(last.pose_y)) {
        loopLength += Math.hypot(first.pose_x - last.pose_x, first.pose_y - last.pose_y);
      }
    }
    return {
      count: list.length,
      invalidCount,
      valid: invalidCount === 0,
      openLength: Number(openLength.toFixed(3)),
      loopLength: Number(loopLength.toFixed(3)),
      totalWait: Number(totalWait.toFixed(2)),
    };
  }

  function createIsolatedDemoRoute() {
    // 仅供隔离环境验收示例，绝不写入原有 config/pvp_waypoints.csv。
    return [
      createWaypoint({ id: 'A', pose_x: 1.0, pose_y: 0.5, pose_z: 0.0, yaw_deg: 0, wait_sec: 1.5 }),
      createWaypoint({ id: 'B', pose_x: 3.0, pose_y: 1.5, pose_z: 0.0, yaw_deg: 90, wait_sec: 2.0 }),
      createWaypoint({ id: 'C', pose_x: 1.5, pose_y: 2.8, pose_z: 0.0, yaw_deg: 180, wait_sec: 1.0 }),
    ];
  }

  function reorderWaypoints(list, fromIdx, toIdx) {
    const arr = cloneWaypoints(list);
    if (fromIdx < 0 || fromIdx >= arr.length || toIdx < 0 || toIdx >= arr.length || fromIdx === toIdx) {
      return arr;
    }
    const [item] = arr.splice(fromIdx, 1);
    arr.splice(toIdx, 0, item);
    return arr;
  }

  function renderRouteSvg(svgEl, waypoints) {
    const W = 740;
    const H = 248;
    const PAD_X = 64;
    const PAD_Y = 36;
    const GRID = 28;
    const svg = svgEl('svg', {
      class: 'bt-route-svg',
      viewBox: `0 0 ${W} ${H}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': '二维巡逻航点直线示意预览',
    });

    const validPts = (waypoints || []).filter((w) => isFiniteNum(w.pose_x) && isFiniteNum(w.pose_y));

    for (let x = GRID; x < W; x += GRID) {
      svg.append(svgEl('line', { x1: x, y1: 0, x2: x, y2: H, class: 'bt-route-grid' }));
    }
    for (let y = GRID; y < H; y += GRID) {
      svg.append(svgEl('line', { x1: 0, y1: y, x2: W, y2: y, class: 'bt-route-grid' }));
    }

    if (validPts.length === 0) {
      const txt = svgEl('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'bt-route-empty' });
      txt.textContent = '暂无有效航点 · 点击「新增航点」或「载入隔离示例 A/B/C」预览二维路线';
      svg.append(txt);
      return svg;
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of validPts) {
      minX = Math.min(minX, p.pose_x);
      maxX = Math.max(maxX, p.pose_x);
      minY = Math.min(minY, p.pose_y);
      maxY = Math.max(maxY, p.pose_y);
    }
    const spanX = Math.max(1.0, maxX - minX);
    const spanY = Math.max(1.0, maxY - minY);
    const scale = Math.min((W - PAD_X * 2) / spanX, (H - PAD_Y * 2) / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const mapX = (x) => W / 2 + (x - cx) * scale;
    const mapY = (y) => H / 2 - (y - cy) * scale;

    for (let i = 1; i < validPts.length; i += 1) {
      svg.append(svgEl('line', {
        x1: mapX(validPts[i - 1].pose_x).toFixed(1),
        y1: mapY(validPts[i - 1].pose_y).toFixed(1),
        x2: mapX(validPts[i].pose_x).toFixed(1),
        y2: mapY(validPts[i].pose_y).toFixed(1),
        class: 'bt-route-seg',
      }));
    }
    if (validPts.length >= 2) {
      const first = validPts[0];
      const last = validPts[validPts.length - 1];
      svg.append(svgEl('line', {
        x1: mapX(last.pose_x).toFixed(1),
        y1: mapY(last.pose_y).toFixed(1),
        x2: mapX(first.pose_x).toFixed(1),
        y2: mapY(first.pose_y).toFixed(1),
        class: 'bt-route-loop',
      }));
    }

    validPts.forEach((p, idx) => {
      const px = mapX(p.pose_x);
      const py = mapY(p.pose_y);
      const yawDeg = quatToYawDeg(p.rot_x, p.rot_y, p.rot_z, p.rot_w);
      if (yawDeg !== null) {
        const rad = (yawDeg * Math.PI) / 180.0;
        const ax = px + Math.cos(rad) * 22;
        const ay = py - Math.sin(rad) * 22;
        svg.append(svgEl('line', { x1: px.toFixed(1), y1: py.toFixed(1), x2: ax.toFixed(1), y2: ay.toFixed(1), class: 'bt-route-heading' }));
      }
      svg.append(svgEl('circle', { cx: px.toFixed(1), cy: py.toFixed(1), r: 14, class: 'bt-route-node-bg' }));
      const label = svgEl('text', { x: px.toFixed(1), y: py.toFixed(1), class: 'bt-route-node-txt' });
      const shortId = String(p.id || idx + 1).slice(0, 3);
      label.textContent = shortId;
      svg.append(label);
    });

    return svg;
  }

  function renderCsvPanel(el, svgEl, api) {
    const waypoints = api.getWaypoints();
    const val = validateWaypoints(waypoints);
    const metrics = computeRouteMetrics(waypoints);
    const showAdvanced = Boolean(api.getShowAdvanced?.());
    const mapFrame = (api.getMapFrame && api.getMapFrame()) || 'map';
    const csvText = val.ok
      ? serializePatrolCsv(waypoints)
      : '# 航点存在空值或非法数值（如缺失坐标、零四元数或负等待时间），修复前禁止导出可部署 CSV。';
    let dragFromIndex = -1;

    const wrap = el('div', { className: 'bt-subview-wrap' });
    const card = el('section', { className: 'bt-clean-card', 'aria-label': 'CSV 巡逻路线配置' });

    const metaText = metrics.count === 0
      ? `空路线 · ${mapFrame}`
      : (metrics.valid
        ? `${metrics.count} 点 · ${metrics.loopLength} m · ${mapFrame}`
        : `${metrics.invalidCount} 点坐标无效 · ${mapFrame}`);

    card.append(el('div', { className: 'bt-clean-card-head' }, [
      el('h2', { className: 'bt-clean-card-title', textContent: '巡逻路线' }),
      el('div', { className: 'bt-clean-card-meta' }, [
        el('span', { textContent: metaText }),
        !val.ok ? el('span', { className: 'badge danger', textContent: `${val.errors.length} 错误` }) : null,
      ]),
    ]));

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
          el('strong', { textContent: `[提示] ${warn.title}` }),
          el('small', { textContent: warn.fix }),
        ]));
      }
      card.append(box);
    }

    card.append(el('div', { className: 'bt-route-canvas-frame' }, [
      renderRouteSvg(svgEl, waypoints),
    ]));

    card.append(el('div', { className: 'bt-wp-section-head' }, [
      el('h3', { textContent: '航点' }),
      el('span', { className: 'subtle', textContent: '直线示意 · 未经 Nav2 规划' }),
    ]));

    if (waypoints.length === 0) {
      card.append(el('p', { className: 'subtle', textContent: '当前为空路线（仅表头）。点击下方「新增航点」「载入隔离示例 A/B/C」或「导入 CSV」。' }));
    } else {
      const tableEl = el('div', { className: 'bt-wp-table' }, [
        el('div', { className: 'bt-wp-thead', 'aria-hidden': 'true' }, [
          el('span', {}),
          el('span', { textContent: '顺序' }),
          el('span', { textContent: 'X (m)' }),
          el('span', { textContent: 'Y (m)' }),
          el('span', { textContent: 'Yaw (°)' }),
          el('span', { textContent: '等待 (s)' }),
          el('span', {}),
        ]),
      ]);

      waypoints.forEach((wp, idx) => {
        const row = el('div', {
          className: 'bt-wp-row',
          dataset: { wpIndex: String(idx) },
          onDragenter: (e) => { e.preventDefault(); row.classList.add('drag-over'); },
          onDragover: (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'; },
          onDragleave: () => { row.classList.remove('drag-over'); },
          onDrop: (e) => {
            e.preventDefault();
            row.classList.remove('drag-over');
            if (dragFromIndex >= 0 && dragFromIndex !== idx) {
              api.setWaypoints(reorderWaypoints(waypoints, dragFromIndex, idx), `已将航点 #${dragFromIndex + 1} 移动到第 ${idx + 1} 位。`);
            }
            dragFromIndex = -1;
          },
        });

        const handle = el('span', {
          className: 'bt-wp-drag-handle',
          draggable: true,
          title: '拖动调整航点执行顺序',
          textContent: '⋮⋮',
          onDragstart: (e) => {
            dragFromIndex = idx;
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(idx));
            }
          },
          onDragend: () => { dragFromIndex = -1; },
        });

        const updateField = (patch) => {
          const next = cloneWaypoints(waypoints);
          next[idx] = Object.assign({}, next[idx], patch);
          api.setWaypoints(next);
        };

        const mainNumInput = (ariaLabel, fieldKey, valNum, onVal) => el('input', {
          type: 'number',
          step: 'any',
          className: 'bt-wp-num-input',
          value: isFiniteNum(valNum) ? String(valNum) : '',
          placeholder: '必填',
          'aria-label': `航点 ${wp.id || idx + 1} ${ariaLabel}`,
          dataset: { wpField: fieldKey },
          onChange: (e) => onVal(parseOptionalFiniteNumber(e.target.value)),
        });

        const advNumField = (label, fieldKey, valNum, onVal) => el('label', { className: 'bt-wp-cell' }, [
          el('span', { textContent: label }),
          el('input', {
            type: 'number',
            step: 'any',
            value: isFiniteNum(valNum) ? String(valNum) : '',
            placeholder: '必填',
            dataset: { wpField: fieldKey },
            onChange: (e) => onVal(parseOptionalFiniteNumber(e.target.value)),
          }),
        ]);

        const mainRow = el('div', { className: 'bt-wp-main-grid' }, [
          handle,
          el('input', {
            type: 'text',
            className: 'bt-wp-id-input',
            value: wp.id,
            title: wp.nonPlanar ? '含非平面四元数（已保留 roll/pitch 精度）' : '航点标识',
            'aria-label': `航点 ${idx + 1} 标识`,
            onChange: (e) => updateField({ id: e.target.value.trim() || `wp_${idx + 1}` }),
          }),
          mainNumInput('X (m)', 'pose_x', wp.pose_x, (v) => updateField({ pose_x: v })),
          mainNumInput('Y (m)', 'pose_y', wp.pose_y, (v) => updateField({ pose_y: v })),
          mainNumInput('Yaw (°)', 'yaw_deg', wp.yaw_deg, (v) => {
            if (v === null) {
              updateField({ yaw_deg: null, rot_x: null, rot_y: null, rot_z: null, rot_w: null, nonPlanar: false });
              return;
            }
            const q = yawDegToQuat(v);
            updateField({ yaw_deg: v, rot_x: q.rot_x, rot_y: q.rot_y, rot_z: q.rot_z, rot_w: q.rot_w, nonPlanar: false });
          }),
          mainNumInput('等待 (s)', 'wait_sec', wp.wait_sec, (v) => updateField({ wait_sec: v })),
          el('div', { className: 'bt-wp-row-ops' }, [
            el('button', { type: 'button', className: 'bt-btn compact ghost', disabled: idx === 0, textContent: '↑', title: '上移', onClick: () => api.setWaypoints(reorderWaypoints(waypoints, idx, idx - 1)) }),
            el('button', { type: 'button', className: 'bt-btn compact ghost', disabled: idx === waypoints.length - 1, textContent: '↓', title: '下移', onClick: () => api.setWaypoints(reorderWaypoints(waypoints, idx, idx + 1)) }),
            el('button', { type: 'button', className: 'bt-btn compact ghost', textContent: '复制', title: '复制航点', onClick: () => {
              const next = cloneWaypoints(waypoints);
              next.splice(idx + 1, 0, Object.assign({}, wp, { id: (wp.id || `wp_${idx + 1}`) + '_copy' }));
              api.setWaypoints(next, `已复制航点 ${wp.id}。`);
            } }),
            el('button', { type: 'button', className: 'bt-btn compact ghost', textContent: '✕', title: '删除航点', 'aria-label': '删除航点', onClick: () => {
              const next = cloneWaypoints(waypoints);
              next.splice(idx, 1);
              api.setWaypoints(next, `已删除航点 ${wp.id}。`);
            } }),
          ]),
        ]);

        row.append(mainRow);

        if (showAdvanced || wp.nonPlanar) {
          const advRow = el('div', { className: 'bt-wp-adv-grid' }, [
            advNumField('Z (m)', 'pose_z', wp.pose_z, (v) => updateField({ pose_z: v })),
            advNumField('qx', 'rot_x', wp.rot_x, (v) => updateField({ rot_x: v, yaw_deg: quatToYawDeg(v, wp.rot_y, wp.rot_z, wp.rot_w), nonPlanar: isNonPlanarQuat(v, wp.rot_y, wp.rot_z, wp.rot_w) })),
            advNumField('qy', 'rot_y', wp.rot_y, (v) => updateField({ rot_y: v, yaw_deg: quatToYawDeg(wp.rot_x, v, wp.rot_z, wp.rot_w), nonPlanar: isNonPlanarQuat(wp.rot_x, v, wp.rot_z, wp.rot_w) })),
            advNumField('qz', 'rot_z', wp.rot_z, (v) => updateField({ rot_z: v, yaw_deg: quatToYawDeg(wp.rot_x, wp.rot_y, v, wp.rot_w), nonPlanar: isNonPlanarQuat(wp.rot_x, wp.rot_y, v, wp.rot_w) })),
            advNumField('qw', 'rot_w', wp.rot_w, (v) => updateField({ rot_w: v, yaw_deg: quatToYawDeg(wp.rot_x, wp.rot_y, wp.rot_z, v), nonPlanar: isNonPlanarQuat(wp.rot_x, wp.rot_y, wp.rot_z, v) })),
            el('label', { className: 'bt-wp-cell' }, [
              el('span', { textContent: 'command（预留）' }),
              el('input', {
                type: 'text',
                value: wp.command || '',
                placeholder: '保留列',
                onChange: (e) => updateField({ command: e.target.value }),
              }),
            ]),
          ]);
          row.append(advRow);
        }

        tableEl.append(row);
      });
      card.append(tableEl);
    }

    card.append(el('div', { className: 'bt-card-actions-bar' }, [
      el('div', { className: 'bt-bar-actions' }, [
        el('button', { type: 'button', className: 'bt-btn', textContent: '新增航点', onClick: () => api.addWaypoint() }),
        el('button', { type: 'button', className: 'bt-btn', textContent: '载入隔离示例 A/B/C', onClick: () => api.setWaypoints(createIsolatedDemoRoute(), '已载入隔离测试示例路线 A/B/C（非实车场地坐标）。') }),
        el('button', {
          type: 'button',
          className: 'bt-btn' + (showAdvanced ? ' active' : ''),
          textContent: showAdvanced ? '收起高级列' : '高级列 (Z/四元数)',
          onClick: () => api.toggleAdvanced?.(),
        }),
      ]),
      el('div', { className: 'bt-bar-actions' }, [
        el('button', { type: 'button', className: 'bt-btn ghost', textContent: '清空路线', onClick: () => api.setWaypoints([], '已新建空巡逻路线（仅含表头）。') }),
        el('button', { type: 'button', className: 'bt-btn', textContent: '导入 CSV', onClick: () => api.importCsv() }),
        el('button', { type: 'button', className: 'bt-btn primary', disabled: !val.ok, textContent: '导出 CSV', onClick: () => api.exportCsv() }),
      ]),
    ]));

    wrap.append(card);

    wrap.append(el('details', { className: 'bt-disclosure' }, [
      el('summary', {}, [
        el('span', { textContent: 'CSV 源码预览（10 列标准格式）' }),
        el('span', { className: 'subtle', textContent: '展开查看' }),
      ]),
      el('div', { className: 'bt-disclosure-body' }, [
        el('pre', { className: 'bt-code-preview', textContent: csvText }),
      ]),
    ]));

    return wrap;
  }

  const api = {
    CSV_HEADER,
    parseOptionalFiniteNumber,
    yawDegToQuat,
    normalizeQuat,
    quatToYawDeg,
    isNonPlanarQuat,
    createWaypoint,
    cloneWaypoints,
    parsePatrolCsv,
    serializePatrolCsv,
    validateWaypoints,
    computeRouteMetrics,
    createIsolatedDemoRoute,
    reorderWaypoints,
    renderCsvPanel,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.QygBtStudioCsv = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
