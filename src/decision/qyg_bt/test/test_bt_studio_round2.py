"""Round-2 QYG Decision Studio acceptance & regression tests (pure stdlib + ast.parse + node, no build/py_compile)."""

import ast
import http.client
import importlib.util
import json
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import threading
import types
import unittest
from http.server import ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = ROOT / "web"
TREE_DIR = ROOT / "tree"
CONFIG_DIR = ROOT / "config"
SCRIPTS_DIR = ROOT / "scripts"


def load_decision_web_with_stubs():
    """Import scripts/decision_web.py without requiring ROS 2 runtime packages."""
    fake_modules = {}

    def make_pkg(name):
        mod = types.ModuleType(name)
        fake_modules[name] = mod
        return mod

    qyg_if = make_pkg("qyg_interfaces")
    qyg_if_msg = make_pkg("qyg_interfaces.msg")
    qyg_if.msg = qyg_if_msg
    rclpy_mod = make_pkg("rclpy")
    rclpy_mod.ok = lambda: True
    rclpy_clock = make_pkg("rclpy.clock")
    rclpy_clock.Clock = object
    rclpy_clock.ClockType = types.SimpleNamespace(STEADY_TIME=1)
    rclpy_exec = make_pkg("rclpy.executors")
    rclpy_exec.SingleThreadedExecutor = object
    rclpy_node = make_pkg("rclpy.node")
    rclpy_node.Node = object
    rclpy_qos = make_pkg("rclpy.qos")
    rclpy_qos.qos_profile_sensor_data = object()
    rm_if = make_pkg("rm_interfaces")
    rm_if_msg = make_pkg("rm_interfaces.msg")
    rm_if_msg.GimbalCmd = object
    rm_if.msg = rm_if_msg
    std_msgs = make_pkg("std_msgs")
    std_msgs_msg = make_pkg("std_msgs.msg")
    std_msgs_msg.String = object
    std_msgs.msg = std_msgs_msg

    saved = {k: sys.modules.get(k) for k in fake_modules}
    sys.modules.update(fake_modules)
    try:
        spec = importlib.util.spec_from_file_location("decision_web_r2_stub", SCRIPTS_DIR / "decision_web.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        for k, prev in saved.items():
            if prev is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = prev


class FakePanel:
    def __init__(self):
        self.schema = {}
        self.settings = {"input_source": "web", "vision_topic": "/qyg/input/vision_target", "profile": "pvp"}
        self.context = types.SimpleNamespace(get_domain_id=lambda: 87)

    def snapshot(self):
        return {
            "groups": {},
            "vision": {"enabled": False, "reference_valid": False, "topic": "/qyg/input/vision_target", "rate_hz": 20, "last_sent_age_sec": None},
            "feedback": None,
            "mode": dict(self.settings, referee_publish=True, vision_publish=True, source_mismatch=False, vision_mismatch=False),
            "feedback_age_sec": None,
            "events": [],
            "ros_ok": True,
        }


class BtStudioRound2Test(unittest.TestCase):
    def test_js_and_python_syntax_all_round2_files(self):
        for js_name in (
            "app.js",
            "bt_studio_model.js",
            "bt_studio_xml.js",
            "bt_studio_validator.js",
            "bt_studio_params.js",
            "bt_studio_csv.js",
            "bt_studio_project.js",
            "bt_studio.js",
        ):
            proc = subprocess.run(["node", "--check", str(WEB_DIR / js_name)], capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, f"{js_name} syntax failed: {proc.stderr}")

        # Strictly use ast.parse (never py_compile)
        for py_path in (
            SCRIPTS_DIR / "studio_backend.py",
            SCRIPTS_DIR / "decision_web.py",
            ROOT / "launch" / "center.launch.py",
            ROOT / "launch" / "pvp.launch.py",
            ROOT / "test" / "test_bt_studio.py",
            ROOT / "test" / "test_bt_studio_round2.py",
        ):
            src = py_path.read_text(encoding="utf-8")
            ast.parse(src, filename=str(py_path))

    def test_round2_http_routes_node_model_and_cpp_verify_security(self):
        web = load_decision_web_with_stubs()
        panel = FakePanel()
        token = "round2-secret-token"
        server = ThreadingHTTPServer(
            ("127.0.0.1", 0),
            web.handler_for(
                panel,
                WEB_DIR,
                token,
                tree_dir=TREE_DIR,
                config_dir=CONFIG_DIR,
                tool_override=str(ROOT / "nonexistent_qyg_bt_tool"),
            ),
        )
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_port
            for route in (
                "/bt_studio_params.js",
                "/bt_studio_csv.js",
                "/bt_studio_project.js",
                "/api/editor/configs/center",
                "/api/editor/configs/pvp",
                "/api/editor/csv/pvp",
                "/api/editor/node-model",
            ):
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                conn.request("GET", route)
                resp = conn.getresponse()
                body = resp.read()
                conn.close()
                self.assertEqual(resp.status, 200, f"Expected 200 for {route}, got {resp.status}")
                self.assertTrue(len(body) > 0)
                if route == "/api/editor/node-model":
                    payload = json.loads(body.decode("utf-8"))
                    self.assertTrue(payload["ok"])
                    self.assertFalse(payload["verified_binary"])
                    self.assertTrue(payload["build_required"])
                    self.assertIn("NavigateToGoal", payload["manifest"]["nodes"])

            for bad in ("/api/editor/configs/../../etc/passwd", "/api/editor/csv/secret"):
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                conn.request("GET", bad)
                resp = conn.getresponse()
                resp.read()
                conn.close()
                self.assertEqual(resp.status, 404)

            # POST /api/editor/verify-cpp requires X-QYG-Token
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            conn.request("POST", "/api/editor/verify-cpp", body=json.dumps({"xml": "<root/>"}), headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            resp.read()
            conn.close()
            self.assertEqual(resp.status, 403)

            # Unbuilt tool returns tool_unbuilt (never faking cpp_verified=True)
            pvp_xml = (TREE_DIR / "pvp.xml").read_text(encoding="utf-8")
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            conn.request(
                "POST",
                "/api/editor/verify-cpp",
                body=json.dumps({"xml": pvp_xml}),
                headers={"Content-Type": "application/json", "X-QYG-Token": token},
            )
            resp = conn.getresponse()
            data = json.loads(resp.read().decode("utf-8"))
            conn.close()
            self.assertEqual(resp.status, 200)
            self.assertFalse(data["ok"])
            self.assertFalse(data["cpp_verified"])
            self.assertFalse(data["tool_available"])
            self.assertEqual(data["verification_level"], "tool_unbuilt")
            # 未执行子进程时无法确定 ticked，绝不伪造 false
            self.assertEqual(data["ticked"], "unknown")
        finally:
            server.shutdown()
            server.server_close()

    def test_cpp_tool_subprocess_contract_and_contradiction_rejection(self):
        """Regression #6 (P1-4 C): verify exit code, boolean types, ticked=true rejection, CSV failure, contradictions."""
        if str(SCRIPTS_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPTS_DIR))
        import studio_backend

        def make_script(tmp_dir, name, code):
            p = Path(tmp_dir) / name
            p.write_text("#!/usr/bin/env python3\n" + code, encoding="utf-8")
            p.chmod(p.stat().st_mode | stat.S_IEXEC)
            return str(p)

        with tempfile.TemporaryDirectory() as tmp:
            # 1) Valid XML + CSV tool
            ok_tool = make_script(
                tmp, "ok_tool",
                "import json, sys\n"
                "if sys.argv[1] == '--export-model-json':\n"
                "    print(json.dumps({'schema_version':1,'source':'cpp_factory','bt_cpp_version':'3.8.7','manifest_hash':'abcd1234','nodes':{'GameReady':{'id':'GameReady','node_type':'Condition','builtin':False,'ports':[]}}}))\n"
                "    sys.exit(0)\n"
                "has_csv = '--csv' in sys.argv\n"
                "print(json.dumps({'ok':True,'xml_factory_ok':True,'cpp_verified':True,'ticked':False,'node_count':14,'csv_checked':has_csv,'csv_ok':True,'csv_point_count':3 if has_csv else 0,'errors':[],'csv_errors':[],'warnings':[]}))\n"
                "sys.exit(0)\n"
            )
            res = studio_backend.verify_xml_with_cpp_tool(
                "<root/>", csv_text="id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec\nA,1,2,0,0,0,0,1,,1\n",
                map_frame="map", package_root=ROOT, tool_override=ok_tool
            )
            self.assertTrue(res["ok"])
            self.assertTrue(res["xml_factory_ok"])
            self.assertTrue(res["csv_ok"])
            self.assertFalse(res["ticked"])

            # 2) XML factory ok, CSV fails -> ok=False, verification_level='csv_failed', xml_factory_ok=True preserved
            csv_fail_tool = make_script(
                tmp, "csv_fail_tool",
                "import json, sys\n"
                "print(json.dumps({'ok':False,'xml_factory_ok':True,'cpp_verified':True,'ticked':False,'node_count':14,'csv_checked':True,'csv_ok':False,'errors':[],'csv_errors':['zero quat'],'warnings':[]}))\n"
                "sys.exit(1)\n"
            )
            res_csv_fail = studio_backend.verify_xml_with_cpp_tool(
                "<root/>", csv_text="id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec\nA,1,2,0,0,0,0,0,,0\n",
                map_frame="map", package_root=ROOT, tool_override=csv_fail_tool
            )
            self.assertFalse(res_csv_fail["ok"])
            self.assertTrue(res_csv_fail["xml_factory_ok"])
            self.assertFalse(res_csv_fail["csv_ok"])
            self.assertEqual(res_csv_fail["verification_level"], "csv_failed")

            # 3) Non-zero exit code claiming ok=True MUST be rejected
            contradict_exit = make_script(
                tmp, "contradict_exit",
                "import json, sys\n"
                "print(json.dumps({'ok':True,'xml_factory_ok':True,'cpp_verified':True,'ticked':False,'errors':[],'csv_errors':[],'warnings':[]}))\n"
                "sys.exit(2)\n"
            )
            res_ce = studio_backend.verify_xml_with_cpp_tool("<root/>", package_root=ROOT, tool_override=contradict_exit)
            self.assertFalse(res_ce["ok"])
            self.assertFalse(res_ce["cpp_verified"])

            # 4) ticked=True MUST fail AND preserve actual ticked=True evidence (never overwritten to False!)
            ticked_true = make_script(
                tmp, "ticked_true",
                "import json, sys\n"
                "print(json.dumps({'ok':True,'xml_factory_ok':True,'cpp_verified':True,'ticked':True,'errors':[],'csv_errors':[],'warnings':[]}))\n"
                "sys.exit(0)\n"
            )
            res_tt = studio_backend.verify_xml_with_cpp_tool("<root/>", package_root=ROOT, tool_override=ticked_true)
            self.assertFalse(res_tt["ok"])
            self.assertFalse(res_tt["cpp_verified"])
            self.assertIs(res_tt["ticked"], True)

            # 5) Non-boolean 'ok': 'true' MUST fail!
            bad_bool = make_script(
                tmp, "bad_bool",
                "import json, sys\n"
                "print(json.dumps({'ok':'true','cpp_verified':1,'ticked':False,'errors':[],'csv_errors':[],'warnings':[]}))\n"
                "sys.exit(0)\n"
            )
            res_bb = studio_backend.verify_xml_with_cpp_tool("<root/>", package_root=ROOT, tool_override=bad_bool)
            self.assertFalse(res_bb["ok"])
            self.assertIs(res_bb["ticked"], False)

            # 6) Signal termination MUST refuse preserving xml_factory_ok=True and mark ticked='unknown'
            sig_tool = make_script(
                tmp, "sig_tool",
                "import json, os, signal\n"
                "print(json.dumps({'ok':False,'xml_factory_ok':True,'cpp_verified':True,'ticked':False,'csv_checked':True,'csv_ok':False,'errors':[],'csv_errors':['bad']}), flush=True)\n"
                "os.kill(os.getpid(), signal.SIGKILL)\n"
            )
            res_sig = studio_backend.verify_xml_with_cpp_tool("<root/>", csv_text="id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec\n", package_root=ROOT, tool_override=sig_tool)
            self.assertFalse(res_sig["ok"])
            self.assertFalse(res_sig["xml_factory_ok"])
            self.assertEqual(res_sig["ticked"], "unknown")
            self.assertLess(res_sig.get("returncode", 0), 0)

            # 7) Non-empty XML errors claiming xml_factory_ok=True MUST be rejected
            xml_err_contradict = make_script(
                tmp, "xml_err_contradict",
                "import json, sys\n"
                "print(json.dumps({'ok':False,'xml_factory_ok':True,'cpp_verified':True,'ticked':False,'csv_checked':True,'csv_ok':False,'errors':['bad port'],'csv_errors':['bad csv'],'warnings':[]}))\n"
                "sys.exit(1)\n"
            )
            res_xec = studio_backend.verify_xml_with_cpp_tool("<root/>", csv_text="id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec\n", package_root=ROOT, tool_override=xml_err_contradict)
            self.assertFalse(res_xec["ok"])
            self.assertFalse(res_xec["xml_factory_ok"])

            # 8) Empty stdout on crash MUST fail cleanly with ticked='unknown'
            crash_tool = make_script(tmp, "crash_tool", "import sys\nsys.exit(139)\n")
            res_cr = studio_backend.verify_xml_with_cpp_tool("<root/>", package_root=ROOT, tool_override=crash_tool)
            self.assertFalse(res_cr["ok"])
            self.assertEqual(res_cr["ticked"], "unknown")

    def test_cpp_v387_source_conformance_and_launch_wiring(self):
        # P0-1: Direct BT::VerifyXML(xml_text, node_types) and v3.8.7 PortInfo API ONLY (forbid v4 defaultValueString/typeName!)
        reg_cpp = (ROOT / "src" / "node_registry.cpp").read_text(encoding="utf-8")
        self.assertIn("BT::VerifyXML(xml_text, node_types);", reg_cpp)
        self.assertIn("return info.defaultValue();", reg_cpp)
        self.assertIn("return BT::demangle(info.type());", reg_cpp)
        self.assertNotIn("defaultValueString(", reg_cpp)
        self.assertNotIn("typeName(", reg_cpp)
        self.assertNotIn("invokeVerifyXmlImpl", reg_cpp)
        self.assertNotIn("HasDefaultValueString", reg_cpp)
        # P2-8 & P2-9: scoped verification & required ports
        self.assertIn("verifyTreeNodeScoped", reg_cpp)
        self.assertIn("缺少必填输入端口", reg_cpp)

        # P2-5: bt_manager.cpp resolves relative tree_xml strictly against package share (no CWD ambiguity)
        bt_mgr = (ROOT / "src" / "bt_manager.cpp").read_text(encoding="utf-8")
        self.assertIn("registerQygNodes(factory_, interface)", bt_mgr)
        self.assertIn("if (resolved.is_relative())", bt_mgr)
        self.assertNotIn("resolved.is_relative() && !std::filesystem::is_regular_file(resolved)", bt_mgr)

        # Launch & app.js
        center_launch = (ROOT / "launch" / "center.launch.py").read_text(encoding="utf-8")
        pvp_launch = (ROOT / "launch" / "pvp.launch.py").read_text(encoding="utf-8")
        self.assertIn("DeclareLaunchArgument('tree_xml'", center_launch)
        self.assertIn("DeclareLaunchArgument('tree_xml'", pvp_launch)
        app_js = (WEB_DIR / "app.js").read_text(encoding="utf-8")
        self.assertIn("f.has_patrol", app_js)

    def test_all_round2_review_regressions_in_node(self):
        """Covers all 12 required Round-2 regression items across model, params, csv, project, and studio DOM."""
        script = r"""
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const webDir = process.argv[1];
const treeDir = process.argv[2];
const cfgDir = process.argv[3];

const Model = require(path.join(webDir, 'bt_studio_model.js'));
const Xml = require(path.join(webDir, 'bt_studio_xml.js'));
const Val = require(path.join(webDir, 'bt_studio_validator.js'));
const Params = require(path.join(webDir, 'bt_studio_params.js'));
const Csv = require(path.join(webDir, 'bt_studio_csv.js'));
const Project = require(path.join(webDir, 'bt_studio_project.js'));

const centerRaw = fs.readFileSync(path.join(treeDir, 'center.xml'), 'utf8');
const pvpRaw = fs.readFileSync(path.join(treeDir, 'pvp.xml'), 'utf8');
const centerYaml = fs.readFileSync(path.join(cfgDir, 'center.yaml'), 'utf8');
const pvpYaml = fs.readFileSync(path.join(cfgDir, 'pvp.yaml'), 'utf8');
const pvpParsed = Xml.parseBtXml(pvpRaw);
const centerParsed = Xml.parseBtXml(centerRaw);

// Regression #1 (P0-2): $HOME, ~, ${HOME}, absolute path, share-relative path handling in YAML
for (const badPath of ['$HOME/qyg_projects/a.csv', '${HOME}/a.csv', '~/a.csv', 'config/../evil.csv']) {
  const p = Object.assign(Params.createDefaultParams(), { patrol_csv: badPath });
  const v = Params.validateParams(p);
  assert.strictEqual(v.ok, false, 'Must reject patrol_csv: ' + badPath);
}
assert.strictEqual(Params.validateParams(Object.assign(Params.createDefaultParams(), { patrol_csv: '/opt/qyg_projects/pvp_supply/pvp_supply_waypoints.csv' })).ok, true);
assert.strictEqual(Params.validateParams(Object.assign(Params.createDefaultParams(), { patrol_csv: 'config/pvp_waypoints.csv' })).ok, true);

// Regression #2 (P0-3): NaN / null / '' remain invalid across JSON save -> import -> re-validate (never become 0)
const wpsWithEmpty = Csv.createIsolatedDemoRoute();
wpsWithEmpty[0].pose_x = null; // cleared in UI
assert.strictEqual(Csv.validateWaypoints(wpsWithEmpty).ok, false);
const paramsWithEmpty = Object.assign(Params.createDefaultParams(), { supply_goal_configured: true, supply_x: null, vision_timeout_sec: null });
assert.strictEqual(Params.validateParams(paramsWithEmpty).ok, false);

const brokenEnv = Project.buildProjectEnvelope({
  id: 'p_empty',
  draftName: 'EmptyNumTest',
  sourceKind: 'pvp',
  doc: pvpParsed.doc,
  baseDoc: pvpParsed.doc,
  baseXml: pvpRaw,
  originalXml: pvpRaw,
  dirty: true,
  readOnly: false,
  unsupportedReasons: [],
  params: paramsWithEmpty,
  baseParams: Params.createDefaultParams(),
  waypoints: wpsWithEmpty,
  baseCsvText: Csv.CSV_HEADER.join(',') + '\n',
}, { target: 'local_draft' });

const roundTripEnv = Project.parseProjectEnvelope(JSON.parse(JSON.stringify(brokenEnv)));
assert.strictEqual(roundTripEnv.ok, true);
assert.strictEqual(roundTripEnv.envelope.waypoints[0].pose_x, null);
assert.strictEqual(Csv.validateWaypoints(roundTripEnv.envelope.waypoints).ok, false);
assert.strictEqual(Csv.computeRouteMetrics(roundTripEnv.envelope.waypoints).valid, false);
assert.strictEqual(roundTripEnv.envelope.params.supply_x, null);
assert.strictEqual(roundTripEnv.envelope.params.vision_timeout_sec, null);
assert.strictEqual(Params.validateParams(roundTripEnv.envelope.params).ok, false);
// Legitimate 0 must still be preserved as 0!
const wpZero = Csv.createWaypoint({ id: 'Z', pose_x: 0, pose_y: 0, pose_z: 0, yaw_deg: 0, wait_sec: 0 });
assert.strictEqual(wpZero.pose_x, 0);
assert.strictEqual(Csv.validateWaypoints([wpZero]).ok, true);

// Regression #4 (P1-2): Shared project JSON must NOT leak personal absolute paths
const localParams = Object.assign(Params.createDefaultParams(), { patrol_csv: '/home/test_operator/a.csv' });
const sharedEnv = Project.buildProjectEnvelope({
  id: 'p_share',
  draftName: 'ShareSafe',
  sourceKind: 'pvp',
  sourceLabel: '本地文件 /home/test_operator/secret_dir/my_pvp.xml',
  doc: pvpParsed.doc,
  baseDoc: pvpParsed.doc,
  baseXml: pvpRaw,
  originalXml: pvpRaw,
  dirty: false,
  readOnly: false,
  unsupportedReasons: [],
  params: localParams,
  baseParams: localParams,
  waypoints: Csv.createIsolatedDemoRoute(),
  baseCsvText: Csv.CSV_HEADER.join(',') + '\n',
}, { target: 'shared_export' });
const sharedStr = JSON.stringify(sharedEnv);
assert.strictEqual(sharedStr.includes('/home/test_operator'), false, 'Shared export leaked personal path!');
assert.strictEqual(sharedEnv.params.patrol_csv, '');
assert.ok(sharedEnv.portabilityNotice && sharedEnv.portabilityNotice.length > 0);
// Local draft retains local path
const localEnv = Project.buildProjectEnvelope({
  id: 'p_share',
  draftName: 'ShareSafe',
  sourceKind: 'pvp',
  doc: pvpParsed.doc,
  baseDoc: pvpParsed.doc,
  baseXml: pvpRaw,
  originalXml: pvpRaw,
  dirty: false,
  readOnly: false,
  unsupportedReasons: [],
  params: localParams,
  baseParams: localParams,
  waypoints: Csv.createIsolatedDemoRoute(),
  baseCsvText: Csv.CSV_HEADER.join(',') + '\n',
}, { target: 'local_draft' });
assert.strictEqual(localEnv.params.patrol_csv, '/home/test_operator/a.csv');

// Regression #5 (P1-3): center.launch.py rejects referee source; pvp.launch.py allows both web & referee
const centerRefCmd = Project.buildLaunchCommands({
  projectName: 'my_center',
  deployDir: '/opt/qyg_projects/my_center',
  launchFile: 'center.launch.py',
  inputSource: 'referee',
  useWeb: true,
  visionTopic: '/qyg/input/vision_target',
  rosDomainId: 87,
  hasPatrol: false,
  mapFrame: 'map',
});
assert.strictEqual(centerRefCmd.valid, false);
assert.ok(centerRefCmd.errors.some(e => e.includes('center.launch.py')));

const pvpRefCmd = Project.buildLaunchCommands({
  projectName: 'pvp_supply',
  deployDir: '/opt/qyg_projects/pvp_supply',
  launchFile: 'pvp.launch.py',
  inputSource: 'referee',
  useWeb: true,
  visionTopic: '/armor_solver/cmd_gimbal',
  rosDomainId: 87,
  hasPatrol: true,
  mapFrame: 'map',
});
assert.strictEqual(pvpRefCmd.valid, true);
assert.ok(pvpRefCmd.launchCmd.includes('input_source:=referee'));

// Regression #7 (P1-4 D): Modifying XML, CSV, or map_frame invalidates verification signature
const baseVerifyCtx = {
  currentXml: pvpRaw,
  waypoints: Csv.createIsolatedDemoRoute(),
  params: Object.assign(Params.createDefaultParams(), { map_frame: 'map' }),
  nodeModelSync: { manifestHash: 'h1', source: 'cpp_factory' },
};
const sig0 = Project.computeVerificationSignature(baseVerifyCtx);
const sigXml = Project.computeVerificationSignature(Object.assign({}, baseVerifyCtx, { currentXml: centerRaw }));
const wpMod = Csv.createIsolatedDemoRoute();
wpMod[0].wait_sec = 9.0;
const sigCsv = Project.computeVerificationSignature(Object.assign({}, baseVerifyCtx, { waypoints: wpMod }));
const sigFrame = Project.computeVerificationSignature(Object.assign({}, baseVerifyCtx, { params: Object.assign(Params.createDefaultParams(), { map_frame: 'odom' }) }));
assert.notStrictEqual(sig0, sigXml);
assert.notStrictEqual(sig0, sigCsv);
assert.notStrictEqual(sig0, sigFrame);

// Regression #8 (P1-5): Missing public gate MUST surface in project integrity & disable trialRecommended
const noHealthDoc = Model.cloneDoc(pvpParsed.doc);
const healthId = Object.keys(noHealthDoc.nodes).find(id => noHealthDoc.nodes[id].type === 'RobotHealthReady');
const delHealth = Model.deleteSubtree(noHealthDoc, healthId);
assert.strictEqual(delHealth.ok, true);
const valNoHealth = Val.validateTree(delHealth.doc, { sourceKind: 'pvp' });
assert.strictEqual(valNoHealth.trialRecommended, false);
const integrityNoHealth = Project.checkProjectIntegrity({
  doc: delHealth.doc,
  currentXml: Xml.serializeBtXml(delHealth.doc),
  xmlDirtyManual: false,
  validation: valNoHealth,
  params: Params.createDefaultParams(),
  waypoints: Csv.createIsolatedDemoRoute(),
  nodeModelSync: null,
  cppVerify: null,
});
assert.ok(integrityNoHealth.warnings.some(w => w.code === 'MISSING_PUBLIC_GATES'));
assert.strictEqual(integrityNoHealth.readiness.trialRecommended, false);

// Regression #9 (P1-6): Illegal project names & deploy dirs MUST NOT produce copyable commands; spaces & Chinese work safely quoted
for (const badOpts of [
  { projectName: 'bad;rm -rf /', deployDir: '/opt/qyg_projects/demo' },
  { projectName: 'ok_name', deployDir: '/opt/qyg;whoami' },
  { projectName: 'ok_name', deployDir: '$HOME/qyg_projects/demo' },
  { projectName: 'ok_name', deployDir: '' },
  { projectName: 'ok_name', deployDir: '/opt/qyg/../etc' },
  { projectName: 'ok_name', deployDir: '/opt/qyg/demo', rosDomainId: 999 },
]) {
  const c = Project.buildLaunchCommands(Object.assign({
    launchFile: 'pvp.launch.py',
    inputSource: 'web',
    useWeb: true,
    visionTopic: '/qyg/input/vision_target',
    rosDomainId: 87,
    hasPatrol: true,
    mapFrame: 'map',
  }, badOpts));
  assert.strictEqual(c.valid, false, 'Expected invalid command for ' + JSON.stringify(badOpts));
  assert.strictEqual(c.launchCmd, '');
}
const spaceZhCmd = Project.buildLaunchCommands({
  projectName: '哨兵补给 方案1',
  deployDir: '/opt/qyg projects/场 地',
  launchFile: 'pvp.launch.py',
  inputSource: 'web',
  useWeb: true,
  visionTopic: '/qyg/input/vision_target',
  rosDomainId: 87,
  hasPatrol: true,
  mapFrame: 'map',
});
assert.strictEqual(spaceZhCmd.valid, true);
assert.ok(spaceZhCmd.launchCmd.includes("tree_xml:='/opt/qyg projects/场 地/哨兵补给_方案1.xml'"));

// Regression #10 (P2-3 & P2-4): Multi-node YAML must NOT overwrite qyg_bt_node; duplicate keys rejected
const multiNodeYaml = `
qyg_bt_node:
  ros__parameters:
    expected_game_type: 4
    map_frame: map
other_node:
  ros__parameters:
    expected_game_type: 5
    map_frame: wrong_frame
`;
const parsedMulti = Params.parseParamsYaml(multiNodeYaml);
assert.strictEqual(parsedMulti.ok, true);
assert.strictEqual(parsedMulti.params.expected_game_type, 4);
assert.strictEqual(parsedMulti.params.map_frame, 'map');
assert.deepStrictEqual(parsedMulti.otherNodes, ['other_node']);

const dupKeyYaml = `
qyg_bt_node:
  ros__parameters:
    expected_game_type: 4
    expected_game_type: 5
`;
assert.strictEqual(Params.parseParamsYaml(dupKeyYaml).ok, false);

// Regression #11 (P2-1 & P2-2): Bool default '0'/'1' syncs with 'false'/'true', and node_type mismatch is caught
const boolManifest = {
  source: 'cpp_factory',
  bt_cpp_version: '3.8.7',
  manifest_hash: 'h_bool',
  nodes: Object.fromEntries(Object.entries(Model.NODE_CATALOG).map(([id, spec]) => {
    const typeMap = { control: 'Control', condition: 'Condition', action: 'Action', decorator: 'Decorator' };
    return [id, {
      id,
      node_type: typeMap[spec.category],
      builtin: spec.category === 'control',
      ports: (spec.ports || []).map(p => ({
        name: p.name,
        direction: p.direction,
        type: p.type,
        default_value: p.type === 'bool' ? (p.defaultValue === 'true' ? '1' : (p.defaultValue === 'false' ? '0' : (p.defaultValue || ''))) : (p.defaultValue || ''),
      })),
    }];
  })),
};
const boolSync = Model.compareWithCppManifest(boolManifest);
assert.strictEqual(boolSync.inSync, true, 'Bool 0/1 must match false/true: ' + JSON.stringify(boolSync.mismatches));

const badTypeManifest = JSON.parse(JSON.stringify(boolManifest));
badTypeManifest.nodes.GameReady.node_type = 'Action';
const typeMismatch = Model.compareWithCppManifest(badTypeManifest);
assert.strictEqual(typeMismatch.inSync, false);
assert.ok(typeMismatch.mismatches.some(m => m.kind === 'node_type_mismatch' && m.nodeId === 'GameReady'));

// P2-6: Non-planar quaternion high precision preserved without truncation
const npCsv = 'id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec\nNP,1,2,0.5,0.123456789,0.234567891,0.345678912,0.900134218,,1.5\n';
const parsedNp = Csv.parsePatrolCsv(npCsv);
assert.strictEqual(parsedNp.ok, true);
assert.ok(Math.abs(parsedNp.waypoints[0].rot_x - 0.123456789) < 1e-8);
const serNp = Csv.serializePatrolCsv(parsedNp.waypoints);
assert.ok(serNp.includes('0.123456789'));

// Regression #3 (P1-1) & #12: Full DOM test — New Blank Project after adding 3 waypoints MUST persist 0 waypoints across reload,
// plus v1/v2 & emergency backup restore, plus async verify race guard!
class FakeClassList {
  constructor() { this.set = new Set(); }
  add(...xs) { for (const x of xs) if (x) this.set.add(x); }
  remove(...xs) { for (const x of xs) this.set.delete(x); }
  contains(x) { return this.set.has(x); }
  toggle(x, f) { if (f === undefined) { if (this.set.has(x)) this.set.delete(x); else this.set.add(x); } else if (f) this.set.add(x); else this.set.delete(x); }
}
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.attrs = {}; this.dataset = {}; this.style = {}; this.children = []; this.listeners = {};
    this.classList = new FakeClassList(); this._text = ''; this.value = ''; this.draggable = false;
    this.clientWidth = 1000; this.clientHeight = 600; this.options = [];
  }
  set className(v) { this.classList.set = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return Array.from(this.classList.set).join(' '); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'draggable') this.draggable = (String(v) === 'true'); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  dispatchEvent(ev) { for (const fn of (this.listeners[ev.type] || [])) fn(ev); }
  append(...ns) { for (const n of ns) { if (n && typeof n === 'object') this.children.push(n); else if (typeof n === 'string') this.children.push({ textContent: n, children: [] }); } }
  replaceChildren(...ns) { this.children = []; this._text = ''; this.append(...ns); }
  click() { this.dispatchEvent({ type: 'click', preventDefault(){}, stopPropagation(){} }); }
  remove() {}
  contains(o) { return o === this || this.children.some(c => c instanceof FakeElement && c.contains(o)); }
  closest() { return null; }
  walk(fn) { fn(this); for (const c of this.children) if (c instanceof FakeElement) c.walk(fn); }
  querySelectorAll(sel) {
    const res = [];
    const dm = /^\[data-([a-z0-9-]+)="([^"]+)"\]$/.exec(sel);
    const camel = dm ? dm[1].replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()) : null;
    this.walk(el => {
      if (sel === 'button' && el.tagName === 'BUTTON') res.push(el);
      else if (dm && el.dataset[camel] === dm[2]) res.push(el);
    });
    return res;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

const sharedStore = new Map();
let resolveDelayedVerify = null;

function bootStudioSession(storeMap) {
  const rootEl = new FakeElement('section');
  const docListeners = {};
  const sandbox = {
    console, setTimeout, clearTimeout,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    Blob: class Blob { constructor(parts) { this.text = parts.join(''); } },
    Option: class Option { constructor(t, v) { this.text = t; this.value = v; } },
    localStorage: {
      getItem: (k) => storeMap.has(k) ? storeMap.get(k) : null,
      setItem: (k, v) => storeMap.set(k, String(v)),
    },
    fetch: async (url, init) => {
      if (url.endsWith('/templates/center')) return { ok: true, status: 200, json: async () => ({ xml: centerRaw }) };
      if (url.endsWith('/templates/pvp')) return { ok: true, status: 200, json: async () => ({ xml: pvpRaw }) };
      if (url.endsWith('/configs/center')) return { ok: true, status: 200, json: async () => ({ yaml: centerYaml }) };
      if (url.endsWith('/configs/pvp')) return { ok: true, status: 200, json: async () => ({ yaml: pvpYaml }) };
      if (url.endsWith('/csv/pvp')) return { ok: true, status: 200, json: async () => ({ csv: Csv.CSV_HEADER.join(',') + '\n' }) };
      if (url.endsWith('/node-model')) return { ok: true, status: 200, json: async () => ({ ok: true, source: 'cpp_factory', verified_binary: true, manifest: boolManifest }) };
      if (url.endsWith('/verify-cpp')) {
        return new Promise((resolve) => {
          resolveDelayedVerify = () => resolve({
            ok: true, status: 200,
            json: async () => ({ ok: true, xml_factory_ok: true, cpp_verified: true, ticked: false, node_count: 11, csv_checked: false, csv_ok: true, errors: [], csv_errors: [], warnings: [] }),
          });
        });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    document: {
      body: Object.assign(new FakeElement('body'), { dataset: { view: 'editor' } }),
      activeElement: null,
      getElementById: (id) => id === 'btStudioRoot' ? rootEl : null,
      createElement: (tag) => new FakeElement(tag),
      createElementNS: (_ns, tag) => new FakeElement(tag),
      createTextNode: (t) => ({ textContent: String(t), children: [] }),
      addEventListener: (t, fn) => (docListeners[t] = docListeners[t] || []).push(fn),
    },
    navigator: {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  const ctx = vm.createContext(sandbox);
  for (const f of ['bt_studio_model.js', 'bt_studio_xml.js', 'bt_studio_validator.js', 'bt_studio_params.js', 'bt_studio_csv.js', 'bt_studio_project.js', 'bt_studio.js']) {
    vm.runInContext(fs.readFileSync(path.join(webDir, f), 'utf8'), ctx, { filename: f });
  }
  for (const fn of docListeners.DOMContentLoaded || []) fn();
  return { rootEl, sandbox };
}

(async () => {
  const s1 = bootStudioSession(sharedStore);
  await new Promise(r => setTimeout(r, 30));
  const findBtn = (root, txt) => root.querySelectorAll('button').find(b => b.textContent.trim() === txt);

  // Load 3 waypoints, then click 新建空白工程 in Project tab
  s1.rootEl.querySelector('[data-studio-subtab="csv"]').click();
  findBtn(s1.rootEl, '载入隔离示例 A/B/C').click();
  assert.strictEqual(s1.sandbox.QygBtStudio.getState().waypoints.length, 3);

  s1.rootEl.querySelector('[data-studio-subtab="project"]').click();
  // Trigger delayed C++ verify, then immediately create New Blank Project -> stale verify MUST NOT overwrite new project!
  findBtn(s1.rootEl, '执行真实 C++ 工厂加载验证（不 tick）').click();
  await new Promise(r => setTimeout(r, 10));
  findBtn(s1.rootEl, '新建空白工程').click();
  assert.strictEqual(s1.sandbox.QygBtStudio.getState().waypoints.length, 0);
  if (resolveDelayedVerify) resolveDelayedVerify();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(s1.sandbox.QygBtStudio.getState().cppVerify, null, 'Stale async C++ verify overwrote new project!');

  // Simulate full browser reload reading same localStorage -> MUST stay 0 waypoints!
  const s2 = bootStudioSession(sharedStore);
  await new Promise(r => setTimeout(r, 30));
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().waypoints.length, 0, 'Reload resurrected old waypoints!');

  // Fix #7: Copying from center.xml flags BOTH center & supply unconfirmed; editing center_x clears ONLY center!
  findBtn(s2.rootEl, '从中心树复制').click();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().oldVenueUnconfirmed.center, true);
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().oldVenueUnconfirmed.supply, true);
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().launchConfig.launchFile, 'center.launch.py');
  s2.rootEl.querySelector('[data-studio-subtab="params"]').click();
  const oldBanner1 = s2.rootEl.querySelector('[data-old-venue-banner="true"]');
  assert.ok(oldBanner1);
  assert.strictEqual(oldBanner1.dataset.unconfirmedCenter, 'true');
  assert.strictEqual(oldBanner1.dataset.unconfirmedSupply, 'true');
  // Edit center_x -> center cleared, supply STILL unconfirmed!
  const cxInput = s2.rootEl.querySelector('[data-param-key="center_x"]');
  cxInput.value = '1.5';
  cxInput.dispatchEvent({ type: 'change', target: cxInput });
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().oldVenueUnconfirmed.center, false);
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().oldVenueUnconfirmed.supply, true);
  const oldBanner2 = s2.rootEl.querySelector('[data-old-venue-banner="true"]');
  assert.ok(oldBanner2, 'Old-venue banner disappeared even though supply is still unconfirmed!');
  assert.strictEqual(oldBanner2.dataset.unconfirmedCenter, 'false');
  assert.strictEqual(oldBanner2.dataset.unconfirmedSupply, 'true');
  // Confirm supply -> banner disappears!
  s2.rootEl.querySelector('[data-confirm-old-venue="supply"]').click();
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().oldVenueUnconfirmed.center, false);
  assert.strictEqual(s2.sandbox.QygBtStudio.getState().oldVenueUnconfirmed.supply, false);
  assert.strictEqual(s2.rootEl.querySelector('[data-old-venue-banner="true"]'), null);

  // ---------- Additional Closing Review Regressions (#2, #4, #5, #6, #8, #9) ----------
  // Fix #6: YAML parsing edge cases (quoted other nodes, nested unknown keys, duplicate qyg_bt_node/ros__parameters, map_frame: 123, strict types)
  assert.strictEqual(Params.parseParamsYaml(centerYaml).ok, true);
  assert.strictEqual(Params.parseParamsYaml(pvpYaml).ok, true);
  const quotedOtherYaml = `
"/nav2/controller_server":
  ros__parameters:
    map_frame: wrong_quoted_frame
    expected_game_type: 5
'another_node':
  ros__parameters:
    map_frame: wrong_single_quoted
qyg_bt_node:
  ros__parameters:
    expected_game_type: 4
    map_frame: map
    unknown_nested:
      expected_game_type: 5
      map_frame: nested_overwrite
`;
  const parsedQuoted = Params.parseParamsYaml(quotedOtherYaml);
  assert.strictEqual(parsedQuoted.ok, true, 'Quoted other node / nested unknown failed: ' + parsedQuoted.error);
  assert.strictEqual(parsedQuoted.params.expected_game_type, 4);
  assert.strictEqual(parsedQuoted.params.map_frame, 'map');
  assert.ok(parsedQuoted.otherNodes.includes('/nav2/controller_server'));
  assert.ok(parsedQuoted.otherNodes.includes('another_node'));

  for (const badYaml of [
    // Duplicate qyg_bt_node
    'qyg_bt_node:\n  ros__parameters:\n    map_frame: map\nqyg_bt_node:\n  ros__parameters:\n    map_frame: odom\n',
    // Duplicate ros__parameters
    'qyg_bt_node:\n  ros__parameters:\n    map_frame: map\n  ros__parameters:\n    map_frame: odom\n',
    // Numeric scalar for string param map_frame: 123
    'qyg_bt_node:\n  ros__parameters:\n    map_frame: 123\n',
    // Boolean scalar for string param
    'qyg_bt_node:\n  ros__parameters:\n    map_frame: true\n',
    // Quoted string for bool param
    'qyg_bt_node:\n  ros__parameters:\n    center_goal_configured: "true"\n',
    // Quoted string for int param
    'qyg_bt_node:\n  ros__parameters:\n    expected_game_type: "4"\n',
    // Float for int param
    'qyg_bt_node:\n  ros__parameters:\n    expected_game_type: 4.5\n',
  ]) {
    const r = Params.parseParamsYaml(badYaml);
    assert.strictEqual(r.ok, false, 'Should reject invalid YAML: ' + badYaml);
  }

  // Fix #5: Unified center mode input_source (params + YAML export + deploy)
  const centerBadParams = Object.assign(Params.createDefaultParams(), { input_source: 'referee' });
  assert.strictEqual(Params.validateParams(centerBadParams, { launchFile: 'center.launch.py' }).ok, false);
  assert.strictEqual(Params.validateParams(centerBadParams, { launchFile: 'pvp.launch.py' }).ok, true);
  const centerYamlConflictCmd = Project.buildLaunchCommands({
    projectName: 'my_center',
    deployDir: '/opt/qyg_projects/my_center',
    launchFile: 'center.launch.py',
    inputSource: 'web',
    yamlInputSource: 'referee',
    useWeb: true,
    visionTopic: '/qyg/input/vision_target',
    rosDomainId: 87,
    hasPatrol: false,
    mapFrame: 'map',
  });
  assert.strictEqual(centerYamlConflictCmd.valid, false);

  // Fix #8: Unified filename generation (rejects ':', prevents repeated extension, identical across download & commands)
  assert.strictEqual(Project.validateProjectSlug('test:project').ok, false);
  assert.strictEqual(Project.buildArtifactFilename('test:project', '.xml'), 'test_project.xml');
  const colonCmd = Project.buildLaunchCommands({
    projectName: 'test:project',
    deployDir: '/opt/qyg_projects/demo',
    launchFile: 'pvp.launch.py',
    inputSource: 'web',
    useWeb: true,
    visionTopic: '/qyg/input/vision_target',
    rosDomainId: 87,
    hasPatrol: true,
    mapFrame: 'map',
  });
  assert.strictEqual(colonCmd.valid, false);
  const dedupExt = Project.buildArtifactFilenames('demo.xml');
  assert.strictEqual(dedupExt.xmlFilename, 'demo.xml');
  assert.strictEqual(dedupExt.yamlFilename, 'demo.yaml');
  assert.strictEqual(dedupExt.csvFilename, 'demo_waypoints.csv');
  assert.strictEqual(dedupExt.projectJsonFilename, 'demo.qygbt.json');
  assert.strictEqual(dedupExt.rawXmlFilename, 'demo_原文.xml');

  // Fix #2, #4, #9: Factory failure blocks canDeploy/trialRecommended; 5 states; unconfirmed CSV blocks canDeploy; supply_x/game_timeout_sec invalidates deploy signature
  const valPvpOk = Val.validateTree(pvpParsed.doc, { sourceKind: 'pvp' });
  const wpsOk = Csv.createIsolatedDemoRoute();
  const baseDeployParams = Object.assign(Params.createDefaultParams(), {
    patrol_csv: '/opt/qyg_projects/pvp_supply/pvp_supply_waypoints.csv',
  });
  const baseCheckCtx = {
    draftName: 'pvp_supply',
    doc: pvpParsed.doc,
    currentXml: pvpRaw,
    xmlDirtyManual: false,
    validation: valPvpOk,
    params: baseDeployParams,
    waypoints: wpsOk,
    launchFile: 'pvp.launch.py',
    deployDir: '/opt/qyg_projects/pvp_supply',
    externalCsvConfirmedPath: '',
    nodeModelSync: { available: true, inSync: true, manifestHash: 'h1', source: 'cpp_factory', mismatches: [] },
    cppVerify: null,
  };
  // State 1: not_verified
  const intNotVer = Project.checkProjectIntegrity(baseCheckCtx);
  assert.strictEqual(intNotVer.tiers.cppFactory, 'not_verified');
  assert.strictEqual(intNotVer.readiness.canDeploy, true);
  // State 2: failed -> MUST block canDeploy & trialRecommended!
  const fSig = Project.computeFactoryVerificationSignature(baseCheckCtx);
  const dSig = Project.computeDeployVerificationSignature(baseCheckCtx);
  const intFailed = Project.checkProjectIntegrity(Object.assign({}, baseCheckCtx, {
    cppVerify: { attempted: true, ok: false, xml_factory_ok: false, cpp_verified: false, tool_available: true, ticked: false, errors: ['factory boom'], factorySignature: fSig, signature: dSig },
  }));
  assert.strictEqual(intFailed.tiers.cppFactory, 'failed');
  assert.strictEqual(intFailed.readiness.canDeploy, false, 'Factory failure must block canDeploy!');
  assert.strictEqual(intFailed.readiness.trialRecommended, false, 'Factory failure must block trialRecommended!');
  // State 3: tool_unbuilt
  const intUnbuilt = Project.checkProjectIntegrity(Object.assign({}, baseCheckCtx, {
    cppVerify: { attempted: true, ok: false, xml_factory_ok: false, tool_available: false, verification_level: 'tool_unbuilt', ticked: 'unknown', factorySignature: fSig, signature: dSig },
  }));
  assert.strictEqual(intUnbuilt.tiers.cppFactory, 'tool_unbuilt');
  // State 4: passed, then Fix #9 modifying supply_x or game_timeout_sec invalidates deployVerifyState while preserving factoryVerifyFresh
  const passedVerify = { attempted: true, ok: true, xml_factory_ok: true, cpp_verified: true, tool_available: true, ticked: false, node_count: 11, csv_checked: true, csv_ok: true, csv_point_count: 3, factorySignature: fSig, signature: dSig };
  const intPassed = Project.checkProjectIntegrity(Object.assign({}, baseCheckCtx, { cppVerify: passedVerify }));
  assert.strictEqual(intPassed.tiers.cppFactory, 'passed');
  assert.strictEqual(intPassed.deployVerifyState, 'passed');
  const intParamChanged = Project.checkProjectIntegrity(Object.assign({}, baseCheckCtx, {
    params: Object.assign({}, baseDeployParams, { supply_x: 9.9, game_timeout_sec: 5.5 }),
    cppVerify: passedVerify,
  }));
  assert.strictEqual(intParamChanged.factoryVerifyFresh, true);
  assert.strictEqual(intParamChanged.verifyFresh, false);
  assert.strictEqual(intParamChanged.deployVerifyState, 'stale');
  // State 5: modifying XML makes factory stale too
  const intXmlChanged = Project.checkProjectIntegrity(Object.assign({}, baseCheckCtx, {
    currentXml: centerRaw,
    cppVerify: passedVerify,
  }));
  assert.strictEqual(intXmlChanged.tiers.cppFactory, 'stale');

  // Fix #4: Unconfirmed external patrol_csv blocks canDeploy; explicit confirmation unblocks canDeploy
  const mismatchParams = Object.assign({}, baseDeployParams, { patrol_csv: '/opt/other_dir/custom.csv' });
  const intMismatch = Project.checkProjectIntegrity(Object.assign({}, baseCheckCtx, { params: mismatchParams, externalCsvConfirmedPath: '' }));
  assert.strictEqual(intMismatch.patrolPathReady, false);
  assert.strictEqual(intMismatch.readiness.canDeploy, false, 'Unconfirmed CSV mismatch must block canDeploy!');
  const intConfirmedExt = Project.checkProjectIntegrity(Object.assign({}, baseCheckCtx, { params: mismatchParams, externalCsvConfirmedPath: '/opt/other_dir/custom.csv' }));
  assert.strictEqual(intConfirmedExt.patrolPathReady, true);
  assert.strictEqual(intConfirmedExt.readiness.canDeploy, true);

  console.log('ALL_12_ROUND2_REGRESSIONS_PASSED');
})().catch(err => { console.error(err); process.exit(1); });
"""
        proc = subprocess.run(
            ["node", "-e", script, str(WEB_DIR), str(TREE_DIR), str(CONFIG_DIR)],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"Round-2 regressions failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("ALL_12_ROUND2_REGRESSIONS_PASSED", proc.stdout)

    def test_gitignore_allows_round2_tests(self):
        for rel in ("test/test_bt_studio_round2.py", "test/test_bt_registry_and_verifier.cpp"):
            proc = subprocess.run(
                ["git", "check-ignore", str(ROOT / rel)],
                cwd=str(ROOT.parents[2]),
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(proc.returncode, 0, f"{rel} is still git-ignored: {proc.stdout}")


if __name__ == "__main__":
    unittest.main()
