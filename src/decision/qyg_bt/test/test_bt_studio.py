"""Round-1 acceptance tests for QYG Web Behavior Tree Studio (HTTP routes + JS XML/validator)."""

import importlib.util
import io
import json
import subprocess
import sys
import types
import unittest
from pathlib import Path
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = ROOT / "web"
TREE_DIR = ROOT / "tree"


def load_decision_web():
    # Allow running pure HTTP/whitelist tests even when ROS 2 Python packages are not on sys.path.
    injected = []
    if importlib.util.find_spec("rclpy") is None:
        def stub_mod(name, **attrs):
            m = types.ModuleType(name)
            for k, v in attrs.items():
                setattr(m, k, v)
            sys.modules[name] = m
            injected.append(name)
            return m

        stub_mod("qyg_interfaces")
        stub_mod("qyg_interfaces.msg")
        stub_mod("rclpy", ok=lambda: True)
        stub_mod("rclpy.clock", Clock=object, ClockType=SimpleNamespace(STEADY_TIME=1))
        stub_mod("rclpy.executors", SingleThreadedExecutor=object)
        stub_mod("rclpy.node", Node=object)
        stub_mod("rclpy.qos", qos_profile_sensor_data=object())
        stub_mod("rm_interfaces")
        stub_mod("rm_interfaces.msg", GimbalCmd=object)
        stub_mod("std_msgs")
        stub_mod("std_msgs.msg", String=object)
    try:
        spec = importlib.util.spec_from_file_location("decision_web", ROOT / "scripts/decision_web.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        for name in injected:
            sys.modules.pop(name, None)


def fake_http_get(handler_cls, path):
    out = io.BytesIO()
    status_box = {}
    headers_box = {}

    class FakeHandler(handler_cls):
        def __init__(self):
            self.path = path
            self.headers = {}
            self.wfile = out

        def send_response(self, code, message=None):
            status_box["code"] = code

        def send_header(self, k, v):
            headers_box[k.lower()] = v

        def end_headers(self):
            pass

    h = FakeHandler()
    h.do_GET()
    return status_box["code"], headers_box, out.getvalue()


class BtStudioAcceptanceTest(unittest.TestCase):
    def test_js_syntax_all_frontend_files(self):
        for name in ("app.js", "bt_studio_model.js", "bt_studio_xml.js", "bt_studio_validator.js", "bt_studio.js"):
            proc = subprocess.run(["node", "--check", str(WEB_DIR / name)], capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, f"{name} syntax error: {proc.stderr}")

    def test_http_static_whitelist_and_readonly_templates(self):
        web = load_decision_web()
        dummy_panel = SimpleNamespace(
            schema={},
            settings={"input_source": "web"},
            context=SimpleNamespace(get_domain_id=lambda: 0),
            snapshot=lambda: {"ok": True},
        )
        handler_cls = web.handler_for(dummy_panel, WEB_DIR, "tok", tree_dir=TREE_DIR)

        for route in (
            "/",
            "/app.js",
            "/style.css",
            "/bt_studio.css",
            "/bt_studio_model.js",
            "/bt_studio_xml.js",
            "/bt_studio_validator.js",
            "/bt_studio.js",
        ):
            code, headers, body = fake_http_get(handler_cls, route)
            self.assertEqual(code, 200, f"route {route} failed")
            self.assertGreater(len(body), 10)

        for kind, expected_id in (("center", "CenterMission"), ("pvp", "PvpMission")):
            code, headers, body = fake_http_get(handler_cls, f"/api/editor/templates/{kind}")
            self.assertEqual(code, 200)
            payload = json.loads(body.decode("utf-8"))
            self.assertEqual(payload["id"], kind)
            self.assertIn(expected_id, payload["xml"])
            self.assertEqual(payload["xml"], (TREE_DIR / f"{kind}.xml").read_text(encoding="utf-8"))

        # Reject arbitrary file paths and non-whitelisted routes
        for forbidden in (
            "/api/editor/templates/sentry_main",
            "/api/editor/templates/../config/center.yaml",
            "/../CMakeLists.txt",
            "/tree/center.xml",
            "/nonexistent.js",
        ):
            code, _, _ = fake_http_get(handler_cls, forbidden)
            self.assertEqual(code, 404, f"forbidden route {forbidden} must return 404")

    def test_round1_xml_roundtrip_pvp_supply_and_validators(self):
        script = r"""
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const webDir = process.argv[1];
const treeDir = process.argv[2];
const Model = require(path.join(webDir, 'bt_studio_model.js'));
const Xml = require(path.join(webDir, 'bt_studio_xml.js'));
const Val = require(path.join(webDir, 'bt_studio_validator.js'));

const centerRaw = fs.readFileSync(path.join(treeDir, 'center.xml'), 'utf8');
const pvpRaw = fs.readFileSync(path.join(treeDir, 'pvp.xml'), 'utf8');
const draftRaw = fs.readFileSync(path.join(treeDir, 'sentry_main.xml'), 'utf8');

// 1. Real center.xml (13 nodes) & pvp.xml (11 nodes) round-trip + original preservation
function normalizeTree(doc) {
  function dump(id) {
    const n = doc.nodes[id];
    const sortedPorts = {};
    for (const k of Object.keys(n.ports || {}).sort()) sortedPorts[k] = n.ports[k];
    return { type: n.type, name: n.name, ports: sortedPorts, children: (n.children || []).map(dump) };
  }
  return { mainTreeId: doc.mainTreeId, root: dump(doc.rootId) };
}

const c1 = Xml.parseBtXml(centerRaw);
assert.strictEqual(c1.ok, true);
assert.strictEqual(c1.readOnly, false);
assert.strictEqual(Model.countNodes(c1.doc), 13);
assert.strictEqual(Xml.serializeBtXml(c1.doc, { preserveOriginalIfClean: true, dirty: false, originalXml: centerRaw }), centerRaw);
const cRe = Xml.parseBtXml(Xml.serializeBtXml(c1.doc));
assert.strictEqual(cRe.ok, true);
assert.deepStrictEqual(normalizeTree(cRe.doc), normalizeTree(c1.doc));
assert.strictEqual(Val.validateTree(c1.doc, { sourceKind: 'center' }).canExportExecutable, true);

const p1 = Xml.parseBtXml(pvpRaw);
assert.strictEqual(p1.ok, true);
assert.strictEqual(p1.readOnly, false);
assert.strictEqual(Model.countNodes(p1.doc), 11);
assert.strictEqual(Xml.serializeBtXml(p1.doc, { preserveOriginalIfClean: true, dirty: false, originalXml: pvpRaw }), pvpRaw);
const pRe = Xml.parseBtXml(Xml.serializeBtXml(p1.doc));
assert.strictEqual(pRe.ok, true);
assert.deepStrictEqual(normalizeTree(pRe.doc), normalizeTree(p1.doc));
assert.strictEqual(Val.validateTree(p1.doc, { sourceKind: 'pvp' }).canExportExecutable, true);

// Draft sentry_main.xml must be read-only, flag unregistered nodes, preserve original XML
const d1 = Xml.parseBtXml(draftRaw);
assert.strictEqual(d1.ok, true);
assert.strictEqual(d1.readOnly, true);
assert.ok(d1.unknownNodes.length > 10);
assert.strictEqual(d1.originalXml, draftRaw);
const dVal = Val.validateTree(d1.doc, { readOnly: d1.readOnly, unsupportedReasons: d1.unsupportedReasons });
assert.strictEqual(dVal.canExportExecutable, false);

// 2. Acceptance scenario: PVP + low-HP supply combo (3 nodes -> 14 nodes), move before/after vision
const combos = Model.buildComboTemplatesFromSeeds(c1.doc, p1.doc);
assert.strictEqual(combos.length, 5);
const supplyCombo = combos.find(c => c.id === 'combo_low_hp_supply');
assert.ok(supplyCombo);
assert.strictEqual(Object.keys(supplyCombo.fragment.nodes).length, 3);

const fallbackId = Object.keys(p1.doc.nodes).find(id => p1.doc.nodes[id].type === 'ReactiveFallback');
const inserted = Model.insertFragment(p1.doc, supplyCombo.fragment, fallbackId, 0);
assert.strictEqual(inserted.ok, true);
assert.strictEqual(Model.countNodes(inserted.doc), 14);
const supplyRootId = inserted.insertedId;

const valBefore = Val.validateTree(inserted.doc, { sourceKind: 'pvp' });
assert.strictEqual(valBefore.canExportExecutable, true);
assert.ok(valBefore.warnings.some(w => w.code === 'PVP_SUPPLY_CONFIG_MISSING' && w.impact.includes('WAITING_GOAL')));
assert.ok(!valBefore.warnings.some(w => w.code === 'VISION_BEFORE_SUPPLY'));
const diffBefore = Xml.compareDocs(p1.doc, inserted.doc, pvpRaw, Xml.serializeBtXml(inserted.doc));
assert.ok(diffBefore.currentPriorities[0].interaction.includes('低血补给先执行'));

const movedAfter = Model.shiftSibling(inserted.doc, supplyRootId, +1);
assert.strictEqual(movedAfter.ok, true);
const valAfter = Val.validateTree(movedAfter.doc, { sourceKind: 'pvp' });
assert.ok(valAfter.warnings.some(w => w.code === 'VISION_BEFORE_SUPPLY'));
const diffAfter = Xml.compareDocs(p1.doc, movedAfter.doc, pvpRaw, Xml.serializeBtXml(movedAfter.doc));
assert.ok(diffAfter.currentPriorities[0].interaction.includes('视觉暂停先执行'));

// Export pvp_supply.xml and re-import cleanly
const exportedXml = Xml.serializeBtXml(inserted.doc);
assert.ok(!exportedXml.includes('editorId') && !exportedXml.includes('collapsed'));
const reImported = Xml.parseBtXml(exportedXml);
assert.strictEqual(reImported.ok, true);
assert.strictEqual(Model.countNodes(reImported.doc), 14);
assert.deepStrictEqual(normalizeTree(reImported.doc), normalizeTree(inserted.doc));

// 3. Negative checks: keep_running=true under PatrolPoints, wrong BB type, duplicate PatrolPoints, cycle, XXE/broken XML
const patrolNavId = Object.keys(p1.doc.nodes).find(id => p1.doc.nodes[id].type === 'NavigateToGoal');
const badKeep = Model.updateNode(p1.doc, patrolNavId, { portName: 'keep_running', portValue: 'true' });
const valKeep = Val.validateTree(badKeep.doc, { sourceKind: 'pvp' });
assert.strictEqual(valKeep.canExportExecutable, false);
assert.ok(valKeep.unsupported.some(i => i.code === 'PATROL_KEEP_RUNNING' && i.impact.includes('RUNNING')));

const badType = Model.updateNode(p1.doc, patrolNavId, { portName: 'goal', portValue: '{vision_timeout_sec}' });
const valType = Val.validateTree(badType.doc, { sourceKind: 'pvp' });
assert.strictEqual(valType.canExportExecutable, false);
assert.ok(valType.errors.some(i => i.code === 'BB_TYPE_MISMATCH'));

const patrolId = Object.keys(p1.doc.nodes).find(id => p1.doc.nodes[id].type === 'PatrolPoints');
const badOutConst = Model.updateNode(p1.doc, patrolId, { portName: 'goal', portValue: 'const_pose' });
assert.ok(Val.validateTree(badOutConst.doc, { sourceKind: 'pvp' }).errors.some(i => i.code === 'OUTPUT_PORT_CONSTANT'));

const dupPatrol = Model.duplicateSubtree(p1.doc, patrolId);
assert.strictEqual(dupPatrol.ok, true);
const valDup = Val.validateTree(dupPatrol.doc, { sourceKind: 'pvp' });
assert.strictEqual(valDup.canExportExecutable, false);
assert.ok(valDup.unsupported.some(i => i.code === 'DUPLICATE_PATROL_POINTS'));

const cycleAttempt = Model.moveNode(p1.doc, fallbackId, patrolId, 0);
assert.strictEqual(cycleAttempt.ok, false);
assert.ok(cycleAttempt.error.includes('环'));

assert.strictEqual(Xml.parseBtXml('<!DOCTYPE foo [<!ENTITY xxe "bar">]><root/>').ok, false);
assert.strictEqual(Xml.parseBtXml('<root><BehaviorTree ID="A"><ReactiveSequence></root>').ok, false);

// 4. Regression P1 #3: Public gates must actually gate actions in execution order inside ReactiveSequence
const wrongOrderXml = `
<root main_tree_to_execute="BadOrder">
  <BehaviorTree ID="BadOrder">
    <ReactiveSequence name="门控排在动作后">
      <NavigateToGoal name="先导航" goal="{center_goal}" goal_configured="{center_goal_configured}" task="center"/>
      <GameReady name="比赛"/>
      <RobotHealthReady name="血量"/>
    </ReactiveSequence>
  </BehaviorTree>
</root>`;
const wrongOrderParsed = Xml.parseBtXml(wrongOrderXml);
assert.strictEqual(wrongOrderParsed.ok, true);
assert.ok(Val.validateTree(wrongOrderParsed.doc).warnings.some(w => w.code === 'MISSING_PUBLIC_GATES'));

const fallbackGateXml = `
<root main_tree_to_execute="FallbackGate">
  <BehaviorTree ID="FallbackGate">
    <ReactiveFallback name="错误使用Fallback装门控">
      <GameReady name="比赛"/>
      <RobotHealthReady name="血量"/>
      <NavigateToGoal name="无保护导航" goal="{center_goal}" goal_configured="{center_goal_configured}" task="center"/>
    </ReactiveFallback>
  </BehaviorTree>
</root>`;
const fallbackGateParsed = Xml.parseBtXml(fallbackGateXml);
assert.strictEqual(fallbackGateParsed.ok, true);
assert.ok(Val.validateTree(fallbackGateParsed.doc).warnings.some(w => w.code === 'MISSING_PUBLIC_GATES'));

// 5. Regression P1 #4: PatrolPoints 3 required outputs, child input match, and keep_running anti-bypass
const missingPatrolOut = Model.updateNode(p1.doc, patrolId, { portName: 'task', portValue: null });
const valMissingOut = Val.validateTree(missingPatrolOut.doc, { sourceKind: 'pvp' });
assert.strictEqual(valMissingOut.canExportExecutable, false);
assert.ok(valMissingOut.errors.some(e => e.code === 'MISSING_REQUIRED_PORT' && e.port === 'task'));

const mismatchChild = Model.updateNode(p1.doc, patrolNavId, { portName: 'goal', portValue: '{center_goal}' });
const valMismatch = Val.validateTree(mismatchChild.doc, { sourceKind: 'pvp' });
assert.strictEqual(valMismatch.canExportExecutable, false);
assert.ok(valMismatch.unsupported.some(u => u.code === 'PATROL_PORT_MISMATCH' && u.port === 'goal'));

const bypassKr = Model.updateNode(p1.doc, patrolNavId, { portName: 'keep_running', portValue: '{patrol_goal_configured}' });
const valBypassKr = Val.validateTree(bypassKr.doc, { sourceKind: 'pvp' });
assert.strictEqual(valBypassKr.canExportExecutable, false);
assert.ok(valBypassKr.unsupported.some(u => u.code === 'PATROL_KEEP_RUNNING_DYNAMIC' && u.port === 'keep_running'));

// 6. Regression P1 #7: XML entities, bare &, numeric char refs, and round-trip consistency
assert.strictEqual(Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="A&B"/></BehaviorTree></root>').ok, false);
assert.strictEqual(Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="A&unknown;"/></BehaviorTree></root>').ok, false);
assert.strictEqual(Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="&#0;"/></BehaviorTree></root>').ok, false);
assert.strictEqual(Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="&#xD800;"/></BehaviorTree></root>').ok, false);

const entityXml = '<root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="A &amp; B &amp;lt; &#20013;&#x6587; &apos;ok&apos;&#10;line2"/></BehaviorTree></root>';
const entParsed = Xml.parseBtXml(entityXml);
assert.strictEqual(entParsed.ok, true);
const expectedName = "A & B &lt; 中文 'ok'\nline2";
assert.strictEqual(entParsed.doc.nodes[entParsed.doc.rootId].name, expectedName);
const entRoundTrip = Xml.parseBtXml(Xml.serializeBtXml(entParsed.doc));
assert.strictEqual(entRoundTrip.ok, true);
assert.strictEqual(entRoundTrip.doc.nodes[entRoundTrip.doc.rootId].name, expectedName);

// 7. Regression Round-1 closing #2: Standard XML well-formedness precheck (Node + simulated DOMParser)
// 7a. Raw illegal XML 1.0 control characters (e.g. U+0001)
const ctrlAttrRes = Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="A\u0001B"/></BehaviorTree></root>');
assert.strictEqual(ctrlAttrRes.ok, false);
assert.ok(ctrlAttrRes.error.includes('U+0001'));
const ctrlTextRes = Xml.parseBtXml('<root main_tree_to_execute="T">\u0001<BehaviorTree ID="T"><GameReady name="ok"/></BehaviorTree></root>');
assert.strictEqual(ctrlTextRes.ok, false);

// 7b. Missing whitespace between adjacent attributes
const noSpaceAttr1 = Xml.parseBtXml('<root main_tree_to_execute="T"BTCPP_format="3"><BehaviorTree ID="T"><GameReady name="ok"/></BehaviorTree></root>');
assert.strictEqual(noSpaceAttr1.ok, false);
const noSpaceAttr2 = Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T"><NavigateToGoal name="n"goal="{center_goal}"/></BehaviorTree></root>');
assert.strictEqual(noSpaceAttr2.ok, false);

// 7c. Non-empty illegal text or bare & at <root> / <BehaviorTree> / node text level
const rootStrayText = Xml.parseBtXml('<root main_tree_to_execute="T">illegal root text<BehaviorTree ID="T"><GameReady name="ok"/></BehaviorTree></root>');
assert.strictEqual(rootStrayText.ok, false);
const rootBareAmp = Xml.parseBtXml('<root main_tree_to_execute="T">a & b<BehaviorTree ID="T"><GameReady name="ok"/></BehaviorTree></root>');
assert.strictEqual(rootBareAmp.ok, false);
const btStrayText = Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T">illegal bt text<GameReady name="ok"/></BehaviorTree></root>');
assert.strictEqual(btStrayText.ok, false);
const nodeBareAmp = Xml.parseBtXml('<root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="ok">bad & text</GameReady></BehaviorTree></root>');
assert.strictEqual(nodeBareAmp.ok, false);
const leadingWsDecl = Xml.parseBtXml('  <?xml version="1.0"?><root main_tree_to_execute="T"><BehaviorTree ID="T"><GameReady name="ok"/></BehaviorTree></root>');
assert.strictEqual(leadingWsDecl.ok, false);

// 7d. Browser DOMParser precheck integration (rejects parsererror while preserving DTD check & unknown-node readonly)
const vm = require('vm');
let domParserCalls = 0;
let forceDomError = false;
const xmlSandbox = {
  TextEncoder,
  QygBtStudioModel: Model,
  DOMParser: class MockDOMParser {
    parseFromString(str) {
      domParserCalls += 1;
      if (forceDomError) {
        return {
          documentElement: { nodeName: 'parsererror', textContent: 'mock parsererror' },
          getElementsByTagName: (tag) => tag === 'parsererror' ? [{ textContent: 'mock parsererror' }] : [],
        };
      }
      return {
        documentElement: { nodeName: 'root', textContent: '' },
        getElementsByTagName: () => [],
      };
    }
  },
};
xmlSandbox.window = xmlSandbox;
xmlSandbox.globalThis = xmlSandbox;
vm.runInNewContext(fs.readFileSync(path.join(webDir, 'bt_studio_xml.js'), 'utf8'), xmlSandbox);
const BrowserXml = xmlSandbox.QygBtStudioXml;
// DTD must be rejected BEFORE DOMParser runs
domParserCalls = 0;
assert.strictEqual(BrowserXml.parseBtXml('<!DOCTYPE a><root/>').ok, false);
assert.strictEqual(domParserCalls, 0);
// DOMParser parsererror rejects input
forceDomError = true;
const domErrRes = BrowserXml.parseBtXml(pvpRaw);
assert.strictEqual(domErrRes.ok, false);
assert.ok(domErrRes.error.includes('mock parsererror'));
// Valid sentry_main.xml still passes DOMParser precheck and stays read-only with original XML preserved
forceDomError = false;
const domSentryRes = BrowserXml.parseBtXml(draftRaw);
assert.strictEqual(domSentryRes.ok, true);
assert.strictEqual(domSentryRes.readOnly, true);
assert.strictEqual(BrowserXml.serializeBtXml(domSentryRes.doc, { preserveOriginalIfClean: true, dirty: false, originalXml: draftRaw }), draftRaw);

console.log('ALL_JS_ACCEPTANCE_TESTS_PASSED');
"""
        proc = subprocess.run(
            ["node", "-e", script, str(WEB_DIR), str(TREE_DIR)],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"JS acceptance failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("ALL_JS_ACCEPTANCE_TESTS_PASSED", proc.stdout)

    def test_app_js_no_undefined_data_in_field_renderers(self):
        app_js = (WEB_DIR / "app.js").read_text(encoding="utf-8")
        # Regression P0 #1: onWorkbenchState(data, true) must only appear inside display(data),
        # never inside syncFieldsInPlace() or renderFields() where `data` is undefined.
        self.assertEqual(app_js.count("onWorkbenchState?.(data, true)"), 1)
        idx_sync = app_js.index("function syncFieldsInPlace()")
        idx_req = app_js.index("async function request(")
        self.assertNotIn("onWorkbenchState", app_js[idx_sync:idx_req])

    def test_gitignore_does_not_ignore_bt_studio_test(self):
        proc = subprocess.run(
            ["git", "check-ignore", str(ROOT / "test/test_bt_studio.py")],
            cwd=str(ROOT.parents[2]),
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(proc.returncode, 0, f"test_bt_studio.py is still git-ignored: {proc.stdout}")

    def test_studio_dom_draggable_dnd_xml_guard_and_storage_failure(self):
        script = r"""
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const webDir = process.argv[1];
const treeDir = process.argv[2];
const centerXml = fs.readFileSync(path.join(treeDir, 'center.xml'), 'utf8');
const pvpXml = fs.readFileSync(path.join(treeDir, 'pvp.xml'), 'utf8');

class FakeClassList {
  constructor(owner) { this.owner = owner; this.set = new Set(); }
  add(...xs) { for (const x of xs) if (x) this.set.add(x); }
  remove(...xs) { for (const x of xs) this.set.delete(x); }
  contains(x) { return this.set.has(x); }
  toggle(x, f) { if (f === undefined) { if (this.set.has(x)) this.set.delete(x); else this.set.add(x); } else if (f) this.set.add(x); else this.set.delete(x); }
}

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.classList = new FakeClassList(this);
    this._text = '';
    this.value = '';
    this.draggable = false;
    this.clientWidth = 1000;
    this.clientHeight = 600;
    this.options = [];
  }
  set className(v) { this.classList.set = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return Array.from(this.classList.set).join(' '); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'draggable') this.draggable = (String(v) === 'true');
  }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  dispatchEvent(ev) {
    const list = this.listeners[ev.type] || [];
    for (const fn of list) fn(ev);
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n && typeof n === 'object') { n.parentNode = this; this.children.push(n); }
      else if (typeof n === 'string') this.children.push({ textContent: n, children: [] });
    }
  }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
  add(opt) { this.options.push(opt); }
  click() { this.dispatchEvent({ type: 'click', preventDefault(){}, stopPropagation(){} }); }
  remove() {}
  contains(other) {
    if (other === this) return true;
    return this.children.some(c => c instanceof FakeElement && c.contains(other));
  }
  closest() { return null; }
  walk(fn) { fn(this); for (const c of this.children) if (c instanceof FakeElement) c.walk(fn); }
  querySelectorAll(sel) {
    const res = [];
    this.walk(el => {
      if (sel === '.bt-palette-item' && el.classList.contains('bt-palette-item')) res.push(el);
      else if (sel === '.bt-reorder-handle' && el.classList.contains('bt-reorder-handle')) res.push(el);
      else if (sel === '.bt-node' && el.classList.contains('bt-node')) res.push(el);
      else if (sel === '.bt-drop-slot' && el.classList.contains('bt-drop-slot')) res.push(el);
      else if (sel === 'button' && el.tagName === 'BUTTON') res.push(el);
      else if (sel === '[data-xml-dirty-guard="true"]' && el.dataset.xmlDirtyGuard === 'true') res.push(el);
      else if (sel === '.bt-readonly-banner' && el.classList.contains('bt-readonly-banner')) res.push(el);
      else if (sel === '.bt-xml-textarea' && el.classList.contains('bt-xml-textarea')) res.push(el);
    });
    return res;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

const rootEl = new FakeElement('section');
rootEl.attrs.id = 'btStudioRoot';
const docListeners = {};
const winListeners = {};
let storageThrow = false;
const store = new Map();
let downloads = [];
const blobUrlMap = new Map();
let blobSeq = 0;
let nextImportFile = null;

const sandbox = {
  console, setTimeout, clearTimeout,
  URL: {
    createObjectURL: (blob) => {
      const id = 'blob:mock_' + (++blobSeq);
      blobUrlMap.set(id, blob.text);
      return id;
    },
    revokeObjectURL() {},
  },
  Blob: class Blob { constructor(parts) { this.text = parts.join(''); } },
  FileReader: class FileReader {
    readAsText(file) {
      this.result = file.text;
      if (typeof this.onload === 'function') this.onload();
    }
  },
  Option: class Option { constructor(t, v) { this.text = t; this.value = v; } },
  localStorage: {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => { if (storageThrow) throw new Error('QuotaExceededError'); store.set(k, String(v)); },
  },
  fetch: async (url) => {
    if (url.endsWith('/center')) return { ok: true, status: 200, json: async () => ({ id: 'center', filename: 'center.xml', xml: centerXml }) };
    if (url.endsWith('/pvp')) return { ok: true, status: 200, json: async () => ({ id: 'pvp', filename: 'pvp.xml', xml: pvpXml }) };
    return { ok: false, status: 404, json: async () => ({}) };
  },
  document: {
    body: Object.assign(new FakeElement('body'), { dataset: { view: 'editor' } }),
    activeElement: null,
    getElementById: (id) => id === 'btStudioRoot' ? rootEl : null,
    createElement: (tag) => {
      const e = new FakeElement(tag);
      if (tag === 'a') e.click = () => downloads.push({ filename: e.download, text: blobUrlMap.get(e.href) || '' });
      if (tag === 'input') {
        e.click = () => {
          if (nextImportFile) {
            e.files = [nextImportFile];
            if (typeof e.onchange === 'function') e.onchange();
          }
        };
      }
      return e;
    },
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (t) => ({ textContent: String(t), children: [] }),
    addEventListener: (t, fn) => (docListeners[t] = docListeners[t] || []).push(fn),
  },
  navigator: {},
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.addEventListener = (t, fn) => (winListeners[t] = winListeners[t] || []).push(fn);
sandbox.removeEventListener = () => {};

const ctx = vm.createContext(sandbox);
for (const file of ['bt_studio_model.js', 'bt_studio_xml.js', 'bt_studio_validator.js', 'bt_studio.js']) {
  vm.runInContext(fs.readFileSync(path.join(webDir, file), 'utf8'), ctx, { filename: file });
}

(async () => {
  for (const fn of docListeners.DOMContentLoaded || []) fn();
  await new Promise(r => setTimeout(r, 20));

  const findBtn = (text) => rootEl.querySelectorAll('button').find(b => b.textContent.trim() === text);
  findBtn('从 PVP 复制').click();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(rootEl.querySelectorAll('.bt-node').length, 11);

  // 1) Regression P0 #2: HTMLElement.draggable === true & attribute === 'true'
  const paletteItems = rootEl.querySelectorAll('.bt-palette-item').filter(x => !x.classList.contains('planned'));
  assert.ok(paletteItems.length >= 15);
  for (const item of paletteItems) {
    assert.strictEqual(item.draggable, true);
    assert.strictEqual(item.getAttribute('draggable'), 'true');
  }
  const handles = rootEl.querySelectorAll('.bt-reorder-handle');
  assert.strictEqual(handles.length, 10);
  for (const h of handles) {
    assert.strictEqual(h.draggable, true);
    assert.strictEqual(h.getAttribute('draggable'), 'true');
  }

  // 2) Real dragstart -> dragenter -> dragover -> drop for combo_low_hp_supply onto vision branch's before slot
  const supplyComboEl = paletteItems.find(x => x.dataset.comboId === 'combo_low_hp_supply');
  assert.ok(supplyComboEl);
  const dt = { effectAllowed: '', dropEffect: '', setData() {} };
  supplyComboEl.dispatchEvent({ type: 'dragstart', dataTransfer: dt, preventDefault(){}, stopPropagation(){} });
  const visionCard = rootEl.querySelectorAll('.bt-node').find(n => n.textContent.includes('发现目标暂停导航'));
  const beforeSlot = visionCard.querySelectorAll('.bt-drop-slot').find(s => s.classList.contains('slot-before'));
  let prevented = false;
  beforeSlot.dispatchEvent({ type: 'dragenter', dataTransfer: dt, preventDefault(){ prevented = true; } });
  assert.strictEqual(prevented, true);
  beforeSlot.dispatchEvent({ type: 'dragover', dataTransfer: dt, preventDefault(){} });
  beforeSlot.dispatchEvent({ type: 'drop', dataTransfer: dt, preventDefault(){}, stopPropagation(){} });
  assert.strictEqual(rootEl.querySelectorAll('.bt-node').length, 14);

  // 3) Reorder drag of supply branch handle onto vision branch's after slot
  const supplyCard = rootEl.querySelectorAll('.bt-node').find(n => n.textContent.includes('低血返回补给区'));
  const supplyHandle = supplyCard.querySelector('.bt-reorder-handle');
  supplyHandle.dispatchEvent({ type: 'dragstart', dataTransfer: dt, preventDefault(){}, stopPropagation(){} });
  const visionCard2 = rootEl.querySelectorAll('.bt-node').find(n => n.textContent.includes('发现目标暂停导航'));
  const afterSlot = visionCard2.querySelectorAll('.bt-drop-slot').find(s => s.classList.contains('slot-after'));
  afterSlot.dispatchEvent({ type: 'dragover', dataTransfer: dt, preventDefault(){} });
  afterSlot.dispatchEvent({ type: 'drop', dataTransfer: dt, preventDefault(){}, stopPropagation(){} });
  const st = sandbox.QygBtStudio.getState();
  assert.ok(st.validation.warnings.some(w => w.code === 'VISION_BEFORE_SUPPLY'));

  // 4) Regression P1 #5: Manual XML unapplied edits block export, undo, canvas edit & draft switch without losing text
  const xmlTabBtn = rootEl.querySelectorAll('button').find(b => b.textContent.includes('XML 实时预览'));
  xmlTabBtn.click();
  const ta = rootEl.querySelector('.bt-xml-textarea');
  const editedText = ta.value + '\n<!-- manual_unsaved_marker -->';
  ta.value = editedText;
  ta.dispatchEvent({ type: 'input', target: ta });

  downloads = [];
  findBtn('导出 XML').click();
  assert.strictEqual(downloads.length, 0);
  assert.ok(rootEl.querySelector('[data-xml-dirty-guard="true"]'));
  assert.strictEqual(rootEl.querySelector('.bt-xml-textarea').value, editedText);

  const histBefore = st.history.length;
  rootEl.querySelectorAll('button').find(b => b.textContent.startsWith('撤销')).click();
  assert.strictEqual(st.history.length, histBefore);
  assert.strictEqual(rootEl.querySelector('.bt-xml-textarea').value, editedText);

  // Canvas mutation attempt while manual XML is dirty must also be intercepted
  findBtn('空白树').click();
  assert.strictEqual(rootEl.querySelectorAll('.bt-node').length, 14);
  assert.strictEqual(rootEl.querySelector('.bt-xml-textarea').value, editedText);

  // Discard manual XML and proceed clears guard
  rootEl.querySelectorAll('button').find(b => b.textContent.includes('放弃手动 XML')).click();
  assert.strictEqual(st.xmlDirtyManual, false);

  // 5) Regression P1 #6 + Round-1 closing #1: localStorage failure + emergency JSON backup preserves unapplied manual XML (valid & unparseable) and restores cleanly
  findBtn('从 PVP 复制').click();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(rootEl.querySelectorAll('.bt-node').length, 11);
  storageThrow = true;
  findBtn('保存副本').click();
  assert.ok(st.storageError.includes('localStorage'));
  assert.ok(rootEl.textContent.includes('本地草稿保存失败'));
  assert.ok(rootEl.querySelectorAll('button').some(b => b.textContent.includes('立即下载工程 JSON 备份')));
  assert.ok(!rootEl.textContent.includes('已另存本地副本'));

  // 5a. Modify manual XML (PvpMission -> ReviewDemo42) while storage is failing, do NOT apply, then click emergency backup
  rootEl.querySelectorAll('button').find(b => b.textContent.includes('XML 实时预览')).click();
  const ta2 = rootEl.querySelector('.bt-xml-textarea');
  assert.ok(ta2.value.includes('PvpMission'));
  const reviewXml = ta2.value.replace(/PvpMission/g, 'ReviewDemo42');
  ta2.value = reviewXml;
  ta2.dispatchEvent({ type: 'input', target: ta2 });
  downloads = [];
  rootEl.querySelectorAll('button').find(b => b.textContent.includes('立即下载工程 JSON 备份')).click();
  assert.strictEqual(downloads.length, 1);
  const reviewBackup = JSON.parse(downloads[0].text);
  assert.strictEqual(reviewBackup.xmlDirtyManual, true);
  assert.strictEqual(reviewBackup.xmlBuffer, reviewXml);
  assert.ok(downloads[0].text.includes('ReviewDemo42'));

  // 5b. Even syntactically broken/unparseable manual XML must be backed up cleanly during storage failure
  const brokenXml = '<root main_tree_to_execute="BrokenDraft"><BehaviorTree ID="BrokenDraft"><GameReady name="unclosed & broken';
  const ta3 = rootEl.querySelector('.bt-xml-textarea');
  ta3.value = brokenXml;
  ta3.dispatchEvent({ type: 'input', target: ta3 });
  // Attempt apply so xmlApplyError is also populated
  rootEl.querySelectorAll('button').find(b => b.textContent.trim() === '应用到画布').click();
  assert.strictEqual(st.xmlDirtyManual, true);
  assert.ok(st.xmlApplyError.length > 0);
  downloads = [];
  rootEl.querySelectorAll('button').find(b => b.textContent.includes('立即下载工程 JSON 备份')).click();
  assert.strictEqual(downloads.length, 1);
  const brokenBackupText = downloads[0].text;
  const brokenBackup = JSON.parse(brokenBackupText);
  assert.strictEqual(brokenBackup.xmlDirtyManual, true);
  assert.strictEqual(brokenBackup.xmlBuffer, brokenXml);
  assert.ok(brokenBackup.xmlApplyError && brokenBackup.xmlApplyError.length > 0);

  // 5c. Restore emergency backup JSON: must restore xmlBuffer + xmlDirtyManual + guard banner
  storageThrow = false;
  rootEl.querySelectorAll('button').find(b => b.textContent.includes('放弃手动 XML')).click();
  assert.strictEqual(st.xmlDirtyManual, false);
  nextImportFile = { name: 'emergency_backup.qygbt.json', size: brokenBackupText.length, text: brokenBackupText };
  findBtn('导入工程').click();
  assert.strictEqual(st.xmlDirtyManual, true);
  assert.strictEqual(st.xmlBuffer, brokenXml);
  assert.strictEqual(rootEl.querySelector('.bt-xml-textarea').value, brokenXml);
  assert.ok(rootEl.querySelector('[data-xml-dirty-guard="true"]'));

  // 5d. Backward compatibility: legacy project JSON without xmlDirtyManual/xmlBuffer restores cleanly and exports valid originalXml
  rootEl.querySelectorAll('button').find(b => b.textContent.includes('放弃手动 XML')).click();
  const legacyObj = Object.assign({}, reviewBackup);
  delete legacyObj.xmlDirtyManual;
  delete legacyObj.xmlBuffer;
  delete legacyObj.xmlApplyError;
  legacyObj.dirty = false;
  legacyObj.originalXml = pvpXml;
  const legacyText = JSON.stringify(legacyObj);
  nextImportFile = { name: 'legacy_project.qygbt.json', size: legacyText.length, text: legacyText };
  findBtn('导入工程').click();
  assert.strictEqual(st.xmlDirtyManual, false);
  assert.strictEqual(rootEl.querySelectorAll('.bt-node').length, 11);
  assert.ok(!st.xmlBuffer.includes('BrokenDraft'));
  downloads = [];
  findBtn('导出 XML').click();
  assert.strictEqual(downloads.length, 1);
  assert.strictEqual(downloads[0].text, pvpXml);

  // 6) Regression: Legacy project JSON with valid doc + dirty=false + illegal or mismatched originalXml MUST be blocked on final XML export
  const tamperedOriginals = [
    '<root main_tree_to_execute="PvpMission"><BehaviorTree ID="PvpMission"><GameReady name="A\u0001B"/></BehaviorTree></root>',
    '<root main_tree_to_execute="PvpMission"BTCPP_format="3"><BehaviorTree ID="PvpMission"><GameReady name="ok"/></BehaviorTree></root>',
    '<root main_tree_to_execute="PvpMission">illegal root text<BehaviorTree ID="PvpMission"><GameReady name="ok"/></BehaviorTree></root>',
    '<root main_tree_to_execute="PvpMission">a & b<BehaviorTree ID="PvpMission"><GameReady name="ok"/></BehaviorTree></root>',
    centerXml, // syntactically valid XML, but does NOT match PvpMission doc
  ];
  for (const badOrig of tamperedOriginals) {
    const tampered = Object.assign({}, legacyObj, { dirty: false, readOnly: false, originalXml: badOrig });
    const tamperedText = JSON.stringify(tampered);
    nextImportFile = { name: 'tampered_legacy.qygbt.json', size: tamperedText.length, text: tamperedText };
    findBtn('导入工程').click();
    assert.strictEqual(st.dirty, false);
    assert.strictEqual(st.readOnly, false);
    downloads = [];
    findBtn('导出 XML').click();
    assert.strictEqual(downloads.length, 0, 'Must block export for tampered originalXml: ' + badOrig.slice(0, 60));
    assert.ok(st.statusError && st.statusMessage.includes('核验未通过'));
  }

  // 6b. Read-only original XML download MUST still work
  const sentryXml = fs.readFileSync(path.join(treeDir, 'sentry_main.xml'), 'utf8');
  nextImportFile = { name: 'sentry_main.xml', size: sentryXml.length, text: sentryXml };
  findBtn('导入 XML').click();
  assert.strictEqual(st.readOnly, true);
  downloads = [];
  findBtn('下载原始 XML').click();
  assert.strictEqual(downloads.length, 1);
  assert.strictEqual(downloads[0].text, sentryXml);

  console.log('ALL_DOM_REGRESSION_TESTS_PASSED');
})().catch(err => { console.error(err); process.exit(1); });
"""
        proc = subprocess.run(
            ["node", "-e", script, str(WEB_DIR), str(TREE_DIR)],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"DOM regression failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("ALL_DOM_REGRESSION_TESTS_PASSED", proc.stdout)


if __name__ == "__main__":
    unittest.main()
