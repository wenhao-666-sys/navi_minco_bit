'use strict';

(function (globalScope) {
  const Model = (typeof module !== 'undefined' && module.exports)
    ? require('./bt_studio_model.js')
    : globalScope.QygBtStudioModel;

  // 严格拒绝 DTD / 实体声明，并做体积限制，防止 XXE/实体膨胀。
  function checkXmlSafety(xmlText) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
      return { ok: false, error: 'XML 内容为空' };
    }
    const byteLen = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(xmlText).length
      : xmlText.length;
    if (byteLen > Model.MAX_XML_BYTES) {
      return {
        ok: false,
        error: `XML 文件体积 (${byteLen} 字节) 超过上限 (${Model.MAX_XML_BYTES} 字节)`,
      };
    }
    if (/<!\s*DOCTYPE\b/i.test(xmlText) || /<!\s*ENTITY\b/i.test(xmlText)) {
      return { ok: false, error: '出于安全限制，拒绝包含 <!DOCTYPE> 或 <!ENTITY> 的 XML 文档' };
    }
    return { ok: true };
  }

  function isValidXml10CodePoint(cp) {
    return (
      cp === 0x9 ||
      cp === 0xa ||
      cp === 0xd ||
      (cp >= 0x20 && cp <= 0xd7ff) ||
      (cp >= 0xe000 && cp <= 0xfffd) ||
      (cp >= 0x10000 && cp <= 0x10ffff)
    );
  }

  // 单遍扫描解码 XML 实体（属性或文本）：支持 5 种标准命名实体与十/十六进制数字字符引用，
  // 严格拒绝非法裸 "&"、未知实体与无效 XML 1.0 码点，避免二次解码。
  function decodeXmlEntitiesStrict(raw, contextLabel, valStartPos, fail) {
    if (!raw.includes('&')) return raw;
    let out = '';
    let idx = 0;
    while (idx < raw.length) {
      const amp = raw.indexOf('&', idx);
      if (amp < 0) {
        out += raw.slice(idx);
        break;
      }
      out += raw.slice(idx, amp);
      const rest = raw.slice(amp);
      const m = /^&(amp|lt|gt|quot|apos|#([0-9]+)|#x([0-9a-fA-F]+));/.exec(rest);
      if (!m) {
        fail(`${contextLabel}包含未转义的 "&" 或未知实体引用`, valStartPos + amp);
      }
      const token = m[1];
      if (token === 'amp') out += '&';
      else if (token === 'lt') out += '<';
      else if (token === 'gt') out += '>';
      else if (token === 'quot') out += '"';
      else if (token === 'apos') out += "'";
      else {
        const cp = m[2] !== undefined ? parseInt(m[2], 10) : parseInt(m[3], 16);
        if (!Number.isSafeInteger(cp) || !isValidXml10CodePoint(cp)) {
          fail(`${contextLabel}包含非法的 XML 数字字符引用 "${m[0]}"`, valStartPos + amp);
        }
        out += String.fromCodePoint(cp);
      }
      idx = amp + m[0].length;
    }
    return out;
  }

  // 标准 XML 1.0 合法性预检：
  // 1) 在浏览器与 Node 中统一拦截原始非法 XML 1.0 控制字符及孤立代理项（例如 U+0001）；
  // 2) 在浏览器环境下使用标准 DOMParser 做语法预检（在 checkXmlSafety 拦截 DTD/ENTITY 之后执行）。
  function checkXmlWellFormedPrecheck(xmlText) {
    for (let idx = 0; idx < xmlText.length; idx += 1) {
      const cp = xmlText.codePointAt(idx);
      if (!isValidXml10CodePoint(cp)) {
        const loc = offsetToLineCol(xmlText, idx);
        const hex = cp.toString(16).toUpperCase().padStart(4, '0');
        return {
          ok: false,
          error: `XML 包含非法控制字符或无效码点 U+${hex}（第 ${loc.line} 行，第 ${loc.col} 列）`,
          line: loc.line,
          col: loc.col,
        };
      }
      if (cp > 0xffff) idx += 1;
    }

    if (typeof globalScope.DOMParser === 'function') {
      try {
        const domDoc = new globalScope.DOMParser().parseFromString(xmlText, 'application/xml');
        const parserErrors = domDoc && typeof domDoc.getElementsByTagName === 'function'
          ? domDoc.getElementsByTagName('parsererror')
          : null;
        const rootTag = domDoc && domDoc.documentElement ? domDoc.documentElement.nodeName : '';
        if ((parserErrors && parserErrors.length > 0) || rootTag === 'parsererror') {
          const errNode = (parserErrors && parserErrors[0]) || domDoc.documentElement;
          const detail = String(errNode && errNode.textContent ? errNode.textContent : '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 180);
          return {
            ok: false,
            error: detail ? `标准 XML 语法预检未通过：${detail}` : '标准 XML 语法预检未通过',
          };
        }
      } catch (err) {
        return {
          ok: false,
          error: '标准 XML 语法预检异常：' + (err && err.message ? err.message : String(err)),
        };
      }
    }

    return { ok: true };
  }

  function escapeXmlAttr(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
      .replace(/\t/g, '&#9;')
      .replace(/\n/g, '&#10;')
      .replace(/\r/g, '&#13;');
  }

  function offsetToLineCol(text, offset) {
    const slice = text.slice(0, Math.max(0, offset));
    const lines = slice.split(/\r\n|\r|\n/);
    return { line: lines.length, col: lines[lines.length - 1].length + 1 };
  }

  // 轻量零依赖 XML DOM 解析器：在浏览器和 Node.js 中行为完全一致，能精确给出行/列错误并检测注释与全部属性。
  function parseRawXmlTree(xmlText) {
    let i = 0;
    const len = xmlText.length;
    const comments = [];
    let xmlDecl = null;

    function isXmlWs(ch) {
      return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
    }

    function skipWs() {
      while (i < len && isXmlWs(xmlText[i])) i += 1;
    }

    function fail(msg, pos) {
      const loc = offsetToLineCol(xmlText, pos !== undefined ? pos : i);
      const err = new Error(`${msg}（第 ${loc.line} 行，第 ${loc.col} 列）`);
      err.line = loc.line;
      err.col = loc.col;
      throw err;
    }

    function parseName() {
      const start = i;
      if (i >= len || !/[A-Za-z_:]/.test(xmlText[i])) {
        fail('期望有效的 XML 标签或属性名');
      }
      i += 1;
      while (i < len && /[A-Za-z0-9_.:-]/.test(xmlText[i])) i += 1;
      return xmlText.slice(start, i);
    }

    function parseAttributes() {
      const attrs = [];
      const seen = new Set();
      while (i < len) {
        const wsStart = i;
        skipWs();
        const hadWs = i > wsStart;
        if (i >= len) fail('标签未正常闭合');
        if (xmlText[i] === '>' || (xmlText[i] === '/' && xmlText[i + 1] === '>')) {
          break;
        }
        if (!hadWs) {
          fail(attrs.length === 0 ? '标签名与属性之间缺少空格' : '相邻属性之间缺少空格', i);
        }
        const attrStart = i;
        const name = parseName();
        if (seen.has(name)) fail(`重复属性 "${name}"`, attrStart);
        seen.add(name);
        skipWs();
        if (xmlText[i] !== '=') fail(`属性 "${name}" 后缺少 "="`);
        i += 1;
        skipWs();
        const quote = xmlText[i];
        if (quote !== '"' && quote !== "'") fail(`属性 "${name}" 的值缺少引号`);
        i += 1;
        const valStart = i;
        while (i < len && xmlText[i] !== quote) {
          if (xmlText[i] === '<') fail(`属性 "${name}" 值内包含非法字符 "<"`);
          i += 1;
        }
        if (i >= len) fail(`属性 "${name}" 的引号未闭合`, valStart);
        const rawVal = xmlText.slice(valStart, i);
        i += 1;
        attrs.push({ name, value: decodeXmlEntitiesStrict(rawVal, `属性 "${name}" `, valStart, fail) });
      }
      return attrs;
    }

    function parseElement(depth) {
      if (depth > Model.MAX_TREE_DEPTH + 4) {
        fail(`XML 嵌套深度超过上限 (${Model.MAX_TREE_DEPTH})`);
      }
      const startPos = i;
      if (xmlText[i] !== '<') fail('期望 "<"');
      i += 1;
      const tag = parseName();
      const attrs = parseAttributes();
      const elem = {
        tag,
        attrs,
        attrMap: Object.fromEntries(attrs.map((a) => [a.name, a.value])),
        children: [],
        textNodes: [],
        loc: offsetToLineCol(xmlText, startPos),
      };

      if (xmlText[i] === '/' && xmlText[i + 1] === '>') {
        i += 2;
        return elem;
      }
      if (xmlText[i] !== '>') fail(`标签 <${tag}> 缺少闭合 ">"`);
      i += 1;

      while (i < len) {
        if (xmlText[i] === '<') {
          if (xmlText.startsWith('<!--', i)) {
            const cStart = i;
            const end = xmlText.indexOf('-->', i + 4);
            if (end < 0) fail('XML 注释未闭合', cStart);
            const body = xmlText.slice(i + 4, end);
            if (body.includes('--') || body.endsWith('-')) {
              fail('XML 注释内容不能包含 "--"', cStart);
            }
            comments.push({
              text: body.trim(),
              loc: offsetToLineCol(xmlText, cStart),
            });
            i = end + 3;
            continue;
          }
          if (xmlText.startsWith('</', i)) {
            const closeStart = i;
            i += 2;
            const closeTag = parseName();
            skipWs();
            if (xmlText[i] !== '>') fail(`结束标签 </${closeTag}> 缺少 ">"`);
            i += 1;
            if (closeTag !== tag) {
              fail(`结束标签 </${closeTag}> 与开始标签 <${tag}> 不匹配`, closeStart);
            }
            return elem;
          }
          if (xmlText.startsWith('<![CDATA[', i)) {
            fail('不支持 CDATA 片段');
          }
          if (xmlText.startsWith('<?', i)) {
            fail('不支持元素内部的处理指令');
          }
          elem.children.push(parseElement(depth + 1));
        } else {
          const tStart = i;
          while (i < len && xmlText[i] !== '<') i += 1;
          const chunk = xmlText.slice(tStart, i);
          const badCdataEnd = chunk.indexOf(']]>');
          if (badCdataEnd >= 0) {
            fail(`元素 <${tag}> 文本内容包含非法序列 "]]>"`, tStart + badCdataEnd);
          }
          const decodedText = decodeXmlEntitiesStrict(chunk, `元素 <${tag}> 文本内容`, tStart, fail);
          if (chunk.trim() || decodedText.trim()) {
            elem.textNodes.push({
              text: (decodedText.trim() || chunk.trim()),
              loc: offsetToLineCol(xmlText, tStart),
            });
          }
        }
      }
      fail(`标签 <${tag}> 缺少结束标签 </${tag}>`, startPos);
    }

    // 处理 UTF-8 BOM；XML 1.0 规定 XML 声明若存在必须位于文档起始处（BOM 之后不可有前置空白）
    if (xmlText.charCodeAt(0) === 0xfeff) i = 1;
    if (xmlText.startsWith('<?xml', i)) {
      const end = xmlText.indexOf('?>', i + 5);
      if (end < 0) fail('XML 声明未闭合');
      xmlDecl = xmlText.slice(i, end + 2);
      i = end + 2;
    }

    while (i < len) {
      skipWs();
      if (xmlText.startsWith('<!--', i)) {
        const cStart = i;
        const end = xmlText.indexOf('-->', i + 4);
        if (end < 0) fail('XML 注释未闭合', cStart);
        const body = xmlText.slice(i + 4, end);
        if (body.includes('--') || body.endsWith('-')) {
          fail('XML 注释内容不能包含 "--"', cStart);
        }
        comments.push({
          text: body.trim(),
          loc: offsetToLineCol(xmlText, cStart),
        });
        i = end + 3;
      } else {
        break;
      }
    }

    if (i >= len) fail('未找到 XML 根元素');
    const root = parseElement(0);

    while (i < len) {
      skipWs();
      if (i >= len) break;
      if (xmlText.startsWith('<!--', i)) {
        const cStart = i;
        const end = xmlText.indexOf('-->', i + 4);
        if (end < 0) fail('XML 注释未闭合', cStart);
        const body = xmlText.slice(i + 4, end);
        if (body.includes('--') || body.endsWith('-')) {
          fail('XML 注释内容不能包含 "--"', cStart);
        }
        comments.push({
          text: body.trim(),
          loc: offsetToLineCol(xmlText, cStart),
        });
        i = end + 3;
      } else {
        fail('根元素后存在多余内容');
      }
    }

    return { xmlDecl, root, comments };
  }

  function parseBtXml(xmlText) {
    const safe = checkXmlSafety(xmlText);
    if (!safe.ok) {
      return { ok: false, error: safe.error };
    }

    const precheck = checkXmlWellFormedPrecheck(xmlText);
    if (!precheck.ok) {
      return {
        ok: false,
        error: precheck.error,
        line: precheck.line || null,
        col: precheck.col || null,
      };
    }

    let parsed;
    try {
      parsed = parseRawXmlTree(xmlText);
    } catch (err) {
      return {
        ok: false,
        error: err.message || 'XML 语法解析失败',
        line: err.line || null,
        col: err.col || null,
      };
    }

    const { root, comments } = parsed;
    if (root.tag !== 'root') {
      return {
        ok: false,
        error: `根节点必须是 <root>，当前为 <${root.tag}>`,
        line: root.loc.line,
        col: root.loc.col,
      };
    }

    const unsupportedReasons = [];
    const unknownNodes = [];
    const unknownAttrs = [];

    if (root.attrMap.BTCPP_format && root.attrMap.BTCPP_format !== '3') {
      unsupportedReasons.push(`检测到 BTCPP_format="${root.attrMap.BTCPP_format}"（本项目使用 BehaviorTree.CPP v3）`);
    }
    for (const a of root.attrs) {
      if (!['main_tree_to_execute', 'BTCPP_format'].includes(a.name)) {
        unsupportedReasons.push(`<root> 包含未支持属性 ${a.name}="${a.value}"`);
      }
    }
    if (comments.length > 0) {
      unsupportedReasons.push(`包含 ${comments.length} 处 XML 注释，直接回写会丢失注释内容，已保留原文以只读查看`);
    }

    if (root.textNodes.length > 0) {
      const firstText = root.textNodes[0];
      return {
        ok: false,
        error: `<root> 层包含非法的非空文本内容（第 ${firstText.loc.line} 行，第 ${firstText.loc.col} 列）`,
        line: firstText.loc.line,
        col: firstText.loc.col,
      };
    }

    const btElements = [];
    for (const child of root.children) {
      if (child.tag === 'BehaviorTree') {
        btElements.push(child);
      } else if (child.tag === 'include') {
        unsupportedReasons.push(`包含未支持的 <include> 标签（第 ${child.loc.line} 行）`);
      } else if (child.tag === 'TreeNodesModel') {
        unsupportedReasons.push(`包含 <TreeNodesModel> 块，首版不自动重写模型声明`);
      } else {
        unsupportedReasons.push(`<root> 下包含未支持子标签 <${child.tag}>（第 ${child.loc.line} 行）`);
      }
    }

    if (btElements.length === 0) {
      return { ok: false, error: '<root> 中缺少 <BehaviorTree> 定义' };
    }
    if (btElements.length > 1) {
      unsupportedReasons.push(`文件包含 ${btElements.length} 棵 <BehaviorTree>，首版仅支持单树编辑`);
    }

    const mainAttr = root.attrMap.main_tree_to_execute || '';
    let targetBt = btElements.find((b) => b.attrMap.ID === mainAttr) || btElements[0];
    const btId = targetBt.attrMap.ID || '';
    if (!btId) {
      return { ok: false, error: '<BehaviorTree> 缺少 ID 属性', line: targetBt.loc.line, col: targetBt.loc.col };
    }
    if (targetBt.textNodes.length > 0) {
      const firstBtText = targetBt.textNodes[0];
      return {
        ok: false,
        error: `<BehaviorTree ID="${btId}"> 层包含非法的非空文本内容（第 ${firstBtText.loc.line} 行，第 ${firstBtText.loc.col} 列）`,
        line: firstBtText.loc.line,
        col: firstBtText.loc.col,
      };
    }
    if (mainAttr && mainAttr !== btId) {
      unsupportedReasons.push(`main_tree_to_execute="${mainAttr}" 与 BehaviorTree ID="${btId}" 不一致`);
    }
    for (const a of targetBt.attrs) {
      if (a.name !== 'ID') {
        unsupportedReasons.push(`<BehaviorTree> 包含未支持属性 ${a.name}="${a.value}"`);
      }
    }
    if (targetBt.children.length !== 1) {
      return {
        ok: false,
        error: `<BehaviorTree ID="${btId}"> 必须且只能包含 1 个根节点，当前有 ${targetBt.children.length} 个`,
        line: targetBt.loc.line,
        col: targetBt.loc.col,
      };
    }

    const doc = {
      formatVersion: Model.FORMAT_VERSION,
      mainTreeId: mainAttr || btId,
      behaviorTreeId: btId,
      rootId: null,
      nodes: {},
    };
    let seq = 0;

    function visitNode(elem, depth) {
      if (depth > Model.MAX_TREE_DEPTH) {
        throw new Error(`行为树深度超过上限 (${Model.MAX_TREE_DEPTH})`);
      }
      seq += 1;
      if (seq > Model.MAX_NODE_COUNT) {
        throw new Error(`行为树节点总数超过上限 (${Model.MAX_NODE_COUNT})`);
      }
      const id = 'n' + seq;
      const type = elem.tag;
      const spec = Model.NODE_CATALOG[type];

      if (type === 'SubTree' || type === 'SubTreePlus') {
        unsupportedReasons.push(`包含未支持的子树引用 <${type}>（第 ${elem.loc.line} 行）`);
      } else if (type === 'Script' || type === 'ScriptCondition' || type === 'Precondition') {
        unsupportedReasons.push(`包含 BehaviorTree.CPP v4 脚本节点 <${type}>（第 ${elem.loc.line} 行）`);
      } else if (!spec) {
        unknownNodes.push({ id, type, name: elem.attrMap.name || '', line: elem.loc.line });
      }

      if (elem.textNodes.length > 0) {
        unsupportedReasons.push(`节点 <${type}> 包含未支持的文本内容（第 ${elem.loc.line} 行）`);
      }

      const ports = {};
      const allowedPorts = spec ? new Set(spec.ports.map((p) => p.name)) : null;
      for (const a of elem.attrs) {
        if (a.name === 'name') continue;
        if (a.name.startsWith('_')) {
          unsupportedReasons.push(`节点 <${type}> 使用了 v4 脚本/钩子属性 ${a.name}（第 ${elem.loc.line} 行）`);
        } else if (allowedPorts && !allowedPorts.has(a.name)) {
          unknownAttrs.push({ id, type, attr: a.name, value: a.value, line: elem.loc.line });
        }
        ports[a.name] = a.value;
      }

      doc.nodes[id] = {
        type,
        name: elem.attrMap.name || '',
        ports,
        children: [],
      };
      for (const childElem of elem.children) {
        const cid = visitNode(childElem, depth + 1);
        doc.nodes[id].children.push(cid);
      }
      return id;
    }

    try {
      doc.rootId = visitNode(targetBt.children[0], 1);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    if (unknownNodes.length > 0) {
      const uniqueTypes = Array.from(new Set(unknownNodes.map((u) => u.type)));
      unsupportedReasons.push(
        `包含 ${unknownNodes.length} 个未在本项目注册的节点（${uniqueTypes.slice(0, 6).join('、')}${uniqueTypes.length > 6 ? ' 等' : ''}）`
      );
    }
    if (unknownAttrs.length > 0) {
      const sample = unknownAttrs.slice(0, 4).map((u) => `${u.type}.${u.attr}`).join('、');
      unsupportedReasons.push(`包含 ${unknownAttrs.length} 个未在端口模型中声明的属性（${sample}）`);
    }

    const readOnly = unsupportedReasons.length > 0;
    return {
      ok: true,
      doc,
      originalXml: xmlText,
      readOnly,
      unsupportedReasons,
      unknownNodes,
      unknownAttrs,
      comments,
    };
  }

  function formatAttributes(node) {
    const attrs = [];
    if (node.name !== undefined && node.name !== null && node.name !== '') {
      attrs.push(`name="${escapeXmlAttr(node.name)}"`);
    }
    const spec = Model.NODE_CATALOG[node.type];
    const ports = node.ports || {};
    const emitted = new Set();
    if (spec) {
      for (const p of spec.ports) {
        if (Object.prototype.hasOwnProperty.call(ports, p.name) && ports[p.name] !== '' && ports[p.name] !== null && ports[p.name] !== undefined) {
          attrs.push(`${p.name}="${escapeXmlAttr(ports[p.name])}"`);
          emitted.add(p.name);
        }
      }
    }
    for (const key of Object.keys(ports)) {
      if (emitted.has(key)) continue;
      const val = ports[key];
      if (val !== '' && val !== null && val !== undefined) {
        attrs.push(`${key}="${escapeXmlAttr(val)}"`);
      }
    }
    return attrs;
  }

  // 严格按 BehaviorTree.CPP v3 单树紧凑标签格式输出，绝不写入 editorId/坐标/折叠状态。
  function serializeBtXml(doc, options) {
    const opts = options || {};
    if (opts.preserveOriginalIfClean && !opts.dirty && typeof opts.originalXml === 'string' && opts.originalXml.length > 0) {
      return opts.originalXml;
    }
    if (!doc || !doc.rootId || !doc.nodes || !doc.nodes[doc.rootId]) {
      return '';
    }
    const treeId = doc.mainTreeId || doc.behaviorTreeId || 'CustomMission';
    const lines = [];
    lines.push(`<root main_tree_to_execute="${escapeXmlAttr(treeId)}">`);
    lines.push(`  <BehaviorTree ID="${escapeXmlAttr(treeId)}">`);

    const visited = new Set();
    function emitNode(id, indent) {
      if (!id || !doc.nodes[id] || visited.has(id)) return;
      visited.add(id);
      const node = doc.nodes[id];
      const pad = ' '.repeat(indent);
      const attrs = formatAttributes(node);
      const kids = (node.children || []).filter((c) => doc.nodes[c]);
      const attrText = attrs.length ? ' ' + attrs.join(' ') : '';
      if (!kids.length) {
        lines.push(`${pad}<${node.type}${attrText}/>`);
      } else {
        lines.push(`${pad}<${node.type}${attrText}>`);
        for (const cid of kids) emitNode(cid, indent + 2);
        lines.push(`${pad}</${node.type}>`);
      }
    }

    emitNode(doc.rootId, 4);
    lines.push('  </BehaviorTree>');
    lines.push('</root>');
    return lines.join('\n');
  }

  // 提取用于语义比较的签名和关键分支优先级说明
  function summarizePriorities(doc) {
    const notes = [];
    if (!doc || !doc.nodes || !doc.rootId) return notes;
    const ids = Model.collectSubtreeIds(doc, doc.rootId);
    for (const id of ids) {
      const n = doc.nodes[id];
      if (!['ReactiveFallback', 'Fallback'].includes(n.type)) continue;
      const kids = (n.children || []).filter((c) => doc.nodes[c]);
      const branchRoles = kids.map((cid, idx) => {
        const subIds = Model.collectSubtreeIds(doc, cid);
        const types = new Set(subIds.map((sid) => doc.nodes[sid].type));
        let role = doc.nodes[cid].name || doc.nodes[cid].type;
        let kind = 'other';
        if (types.has('NeedsSupply')) {
          role = '低血补给';
          kind = 'supply';
        } else if (types.has('PauseNavigationForVision') || types.has('HasValidTarget')) {
          role = '视觉暂停';
          kind = 'vision';
        } else if (types.has('PatrolPoints')) {
          role = 'CSV 巡逻';
          kind = 'patrol';
        } else if (types.has('NavigateToGoal') || types.has('NavigateCenter')) {
          const navNode = subIds.map((sid) => doc.nodes[sid]).find((x) => x.type === 'NavigateToGoal' || x.type === 'NavigateCenter');
          if (navNode && (navNode.ports?.task === 'center' || navNode.ports?.goal === '{center_goal}')) {
            role = '中心任务';
            kind = 'center';
          } else if (navNode && (navNode.ports?.task === 'supply' || navNode.ports?.goal === '{supply_goal}')) {
            role = '补给导航';
            kind = 'supply';
          }
        }
        return { index: idx + 1, nodeId: cid, role, kind };
      });

      const supplyIdx = branchRoles.findIndex((b) => b.kind === 'supply');
      const visionIdx = branchRoles.findIndex((b) => b.kind === 'vision');
      let interaction = '';
      if (supplyIdx >= 0 && visionIdx >= 0) {
        if (supplyIdx < visionIdx) {
          interaction = '当「低血且同时存在有效视觉目标」时：低血补给先执行，不会被视觉暂停打断。';
        } else {
          interaction = '当「低血且同时存在有效视觉目标」时：视觉暂停先执行，低血补给会被视觉目标或断流阻塞！';
        }
      }
      notes.push({
        selectorId: id,
        selectorName: n.name || n.type,
        orderText: branchRoles.map((b) => `${b.index}. ${b.role}`).join('  >  '),
        interaction,
      });
    }
    return notes;
  }

  // 逐行 LCS Diff，用于变更对比面板
  function computeLineDiff(beforeText, afterText) {
    const a = String(beforeText || '').replace(/\r\n/g, '\n').split('\n');
    const b = String(afterText || '').replace(/\r\n/g, '\n').split('\n');
    const m = a.length;
    const n = b.length;
    if (m * n > 250000) {
      return [
        { type: 'info', text: '文本过大，跳过逐行精细对齐，请查看上方结构与优先级差异。' },
      ];
    }
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ type: 'same', text: a[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', text: a[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', text: b[j] });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ type: 'del', text: a[i] });
      i += 1;
    }
    while (j < n) {
      ops.push({ type: 'add', text: b[j] });
      j += 1;
    }
    return ops;
  }

  function compareDocs(baseDoc, currentDoc, baseXml, currentXml) {
    const baseCount = baseDoc ? Model.countNodes(baseDoc) : 0;
    const curCount = currentDoc ? Model.countNodes(currentDoc) : 0;
    const basePrio = baseDoc ? summarizePriorities(baseDoc) : [];
    const curPrio = currentDoc ? summarizePriorities(currentDoc) : [];
    const lineOps = computeLineDiff(baseXml || '', currentXml || '');
    const addedLines = lineOps.filter((o) => o.type === 'add').length;
    const deletedLines = lineOps.filter((o) => o.type === 'del').length;

    return {
      baseCount,
      curCount,
      deltaCount: curCount - baseCount,
      basePriorities: basePrio,
      currentPriorities: curPrio,
      addedLines,
      deletedLines,
      changed: addedLines > 0 || deletedLines > 0,
      lineOps,
    };
  }

  function normalizeTreeForCompare(doc) {
    if (!doc || !doc.rootId || !doc.nodes || !doc.nodes[doc.rootId]) return null;
    const visited = new Set();
    function dump(id) {
      if (!id || !doc.nodes[id] || visited.has(id)) return null;
      visited.add(id);
      const n = doc.nodes[id];
      const sortedPorts = {};
      for (const k of Object.keys(n.ports || {}).sort()) {
        const v = n.ports[k];
        if (v !== '' && v !== null && v !== undefined) {
          sortedPorts[k] = String(v);
        }
      }
      return {
        type: n.type || '',
        name: n.name || '',
        ports: sortedPorts,
        children: (n.children || []).filter((c) => doc.nodes[c]).map(dump),
      };
    }
    return {
      mainTreeId: doc.mainTreeId || doc.behaviorTreeId || '',
      behaviorTreeId: doc.behaviorTreeId || doc.mainTreeId || '',
      root: dump(doc.rootId),
    };
  }

  function docsEquivalent(docA, docB) {
    const na = normalizeTreeForCompare(docA);
    const nb = normalizeTreeForCompare(docB);
    if (!na || !nb) return false;
    return JSON.stringify(na) === JSON.stringify(nb);
  }

  const api = {
    checkXmlSafety,
    parseBtXml,
    serializeBtXml,
    docsEquivalent,
    summarizePriorities,
    computeLineDiff,
    compareDocs,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.QygBtStudioXml = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
