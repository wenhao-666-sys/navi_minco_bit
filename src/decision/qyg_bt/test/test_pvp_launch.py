"""Startup wiring checks; no ROS node, process, or robot action is launched."""

import csv
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from launch import Action, LaunchContext
from launch.actions import DeclareLaunchArgument
from launch.substitutions import TextSubstitution
from launch.utilities import normalize_to_list_of_substitutions, perform_substitutions
from launch_ros.utilities import evaluate_parameters, normalize_parameters
import yaml


ROOT = Path(__file__).resolve().parents[1]


class CaptureNode(Action):
    def __init__(self, **kwargs):
        super().__init__()
        self.settings = kwargs

    def execute(self, context):
        raise AssertionError("This static test must not execute a ROS node")


class PvpLaunchTest(unittest.TestCase):
    def get_launch(self, source):
        spec = importlib.util.spec_from_file_location("pvp_launch", ROOT / "launch/pvp.launch.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with patch.object(module, "Node", CaptureNode), patch.object(
            module, "FindPackageShare", lambda _: TextSubstitution(text=str(ROOT))
        ):
            description = module.generate_launch_description()
        context = LaunchContext()
        context.launch_configurations["input_source"] = source
        for entity in description.entities:
            if isinstance(entity, DeclareLaunchArgument):
                entity.execute(context)
        nodes = [item for item in description.entities if isinstance(item, CaptureNode)]
        return context, nodes

    def test_sources_are_separate_and_pvp_tree_is_explicit(self):
        for source, prefix in (("web", "/qyg/input"), ("referee", "/qyg/referee")):
            with self.subTest(source=source):
                context, nodes = self.get_launch(source)
                node = nodes[0]
                params = evaluate_parameters(context, normalize_parameters(node.settings["parameters"]))
                overrides = params[1]
                self.assertEqual(overrides["game_status_topic"], prefix + "/game_status")
                self.assertEqual(overrides["input_source"], source)
                self.assertEqual(overrides["tree_xml"], str(ROOT / "tree/pvp.xml"))
                robot_remap = node.settings["remappings"][0]
                self.assertEqual(robot_remap[0], "/qyg/input/robot_status")
                self.assertEqual(perform_substitutions(context,
                    normalize_to_list_of_substitutions(robot_remap[1])), prefix + "/robot_status")
                self.assertEqual(context.launch_configurations["use_web"], "false")
                arguments = [perform_substitutions(context, normalize_to_list_of_substitutions(value))
                             for value in nodes[1].settings["arguments"]]
                self.assertEqual(arguments[arguments.index("--input-source") + 1], source)
                self.assertEqual(arguments[arguments.index("--profile") + 1], "pvp")
                self.assertEqual(arguments[arguments.index("--vision-topic") + 1], "/armor_solver/cmd_gimbal")

    def test_pvp_keeps_gates_and_reuses_navigation_with_completion(self):
        tree = ET.parse(ROOT / "tree/pvp.xml").getroot()
        self.assertEqual(tree.attrib["main_tree_to_execute"], "PvpMission")
        sequence = tree.find("BehaviorTree/ReactiveSequence")
        self.assertEqual([node.tag for node in sequence][:2], ["GameReady", "RobotHealthReady"])
        priority = sequence.find("ReactiveFallback")
        self.assertEqual([node.tag for node in priority], ["ReactiveSequence", "PatrolPoints"])
        patrol = priority.find("PatrolPoints")
        navigation = patrol.find("NavigateToGoal")
        self.assertEqual(len(patrol), 1)
        self.assertEqual(navigation.attrib["keep_running"], "false")
        for port in ("goal", "goal_configured", "task"):
            self.assertEqual(navigation.attrib[port], patrol.attrib[port])
        for excluded in ("NeedsSupply", "PvpFinished", "ChassisPowerReady", "StopNavigation"):
            self.assertIsNone(tree.find(".//" + excluded))

    def test_default_csv_path_and_schema_are_valid(self):
        config = yaml.safe_load((ROOT / "config/pvp.yaml").read_text())["qyg_bt_node"]["ros__parameters"]
        path = ROOT / config["patrol_csv"]
        with path.open(newline="") as stream:
            rows = list(csv.reader(stream))
        self.assertTrue(rows)
        self.assertEqual(rows[0], ["id", "pose_x", "pose_y", "pose_z", "rot_x", "rot_y",
                                   "rot_z", "rot_w", "command", "wait_sec"])
        self.assertEqual(config["expected_game_type"], 4)


if __name__ == "__main__":
    unittest.main()
