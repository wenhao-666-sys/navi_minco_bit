"""Panel policy/data tests with fake publishers: no DDS, HTTP server or robot nodes."""

import copy
import importlib.util
import json
from pathlib import Path
import queue
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from builtin_interfaces.msg import Time
from std_msgs.msg import String


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("decision_web", ROOT / "scripts/decision_web.py")
web = importlib.util.module_from_spec(spec)
spec.loader.exec_module(web)


class Publisher:
    def __init__(self):
        self.messages = []

    def publish(self, message):
        self.messages.append(message)


def panel(source="web", vision=web.VISION_TOPIC):
    result = web.TestPanel.__new__(web.TestPanel)
    result.settings = dict(input_source=source, vision_topic=vision, profile="pvp")
    result.lock = threading.RLock()
    result.jobs = queue.Queue()
    result.feedback = result.feedback_at = None
    result.events = []
    result.browser_seen = 100.0
    result.schema, result.groups, result.publishers_by_message = {}, {}, {}
    for name, (command, label, suffix, rate) in web.MESSAGES.items():
        cls = getattr(web.interfaces, name)
        fields = cls.get_fields_and_field_types()
        values = {field: getattr(cls(), field) for field in fields}
        result.schema[name] = dict(fields=fields, topic="/qyg/input/" + suffix)
        result.groups[name] = dict(values=values, enabled=False, rate_hz=rate or 1.0,
                                  countdown=False, updated_at=100.0, next_at=100.0, last_sent=None)
        result.publishers_by_message[name] = Publisher()
    result.vision = dict(enabled=False, reference_valid=False, next_at=100.0, last_sent=None)
    result.vision_pub = Publisher() if vision == web.VISION_TOPIC else None
    result.get_clock = lambda: SimpleNamespace(now=lambda: SimpleNamespace(to_msg=lambda: Time(sec=1)))
    return result


def feedback(**values):
    return String(data=json.dumps(dict(schema_version=1, task="PATROL_WAIT", reason="测试反馈", **values)))


class WebModesTest(unittest.TestCase):
    def setUp(self):
        self.clock = patch.object(web.time, "monotonic", return_value=100.0)
        self.now = self.clock.start()
        self.addCleanup(self.clock.stop)

    def test_web_mode_keeps_existing_publish(self):
        p = panel()
        values = copy.deepcopy(p.groups["RobotStatus"]["values"])
        values.update(current_hp=400, maximum_hp=400)
        p.apply(dict(operation="once", message="RobotStatus", values=values))
        self.assertEqual(p.publishers_by_message["RobotStatus"].messages[0].current_hp, 400)

    def test_referee_mode_rejects_publish_at_backend(self):
        p = panel("referee")
        for operation in ("once", "start"):
            with self.assertRaises(ValueError):
                p.apply(dict(operation=operation, message="RobotStatus",
                             values=p.groups["RobotStatus"]["values"]))
        with self.assertRaises(ValueError):
            p.send("RobotStatus", 100.0)
        p.apply(dict(operation="stop_all"))
        self.assertFalse(p.publishers_by_message["RobotStatus"].messages)

    def test_real_referee_can_use_independent_web_vision(self):
        p = panel("referee", web.VISION_TOPIC)
        p.receive_feedback(feedback(input_source="referee", vision_topic=web.VISION_TOPIC))
        p.apply(dict(operation="vision", state="valid"))
        self.assertTrue(p.vision_pub.messages[0].reference_valid)
        self.assertFalse(p.vision_pub.messages[0].fire_advice)
        self.assertFalse(p.capabilities(100.0)["referee_publish"])

    def test_real_vision_blocks_mock_and_allows_stop(self):
        p = panel("web", "/armor_solver/cmd_gimbal")
        for state in ("valid", "invalid"):
            with self.assertRaises(ValueError):
                p.apply(dict(operation="vision", state=state))
        p.apply(dict(operation="vision", state="stop"))
        self.assertTrue(p.capabilities(100.0)["referee_publish"])
        self.assertIsNone(p.vision_pub)

    def test_feedback_mismatch_stops_already_enabled_publish(self):
        p = panel()
        p.groups["RobotStatus"]["enabled"] = True
        p.vision["enabled"] = True
        p.receive_feedback(feedback(input_source="referee", vision_topic="/armor_solver/cmd_gimbal"))
        p.tick()
        self.assertFalse(p.groups["RobotStatus"]["enabled"])
        self.assertFalse(p.vision["enabled"])
        self.assertFalse(p.publishers_by_message["RobotStatus"].messages)
        self.assertFalse(p.vision_pub.messages)

    def test_referee_unknown_data_is_not_displayed_as_zero(self):
        p = panel("referee")
        group = p.snapshot()["groups"]["RobotStatus"]
        self.assertFalse(group["observed"])
        self.assertTrue(all(value is None for value in group["values"].values()))

    def test_observed_robot_values_and_age_come_from_decision(self):
        p = panel("referee")
        p.receive_feedback(feedback(input_source="referee", robot_received=True, robot_age_sec=0.2,
                                   robot_timeout_sec=1.0, robot_status=dict(current_hp=250, maximum_hp=400)))
        self.now.return_value = 100.5
        group = p.snapshot()["groups"]["RobotStatus"]
        self.assertEqual(group["values"]["current_hp"], 250)
        self.assertAlmostEqual(group["source_age_sec"], 0.7)
        self.assertTrue(group["source_fresh"])
        self.now.return_value = 102.0
        self.assertFalse(p.snapshot()["groups"]["RobotStatus"]["source_fresh"])

    def test_uint64_is_preserved_as_text(self):
        p = panel("referee")
        stamp = "18446744073709551615"
        p.receive_feedback(feedback(game_received=True, game_age_sec=0.0,
                                   game_status=dict(sync_time_stamp=stamp)))
        self.assertEqual(p.snapshot()["groups"]["GameStatus"]["values"]["sync_time_stamp"], stamp)

    def test_malformed_timeout_does_not_break_readonly_snapshot(self):
        p = panel("referee")
        p.receive_feedback(feedback(robot_received=True, robot_age_sec=0.0,
                                   robot_timeout_sec=None, robot_status=dict(current_hp=100)))
        self.assertFalse(p.snapshot()["groups"]["RobotStatus"]["source_fresh"])


if __name__ == "__main__":
    unittest.main()
