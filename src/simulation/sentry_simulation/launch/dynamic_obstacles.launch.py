#!/usr/bin/env python3
"""Dedicated, opt-in dynamic-obstacle simulation; baseline launch stays intact."""
import copy
import math
import os
from pathlib import Path
import random
import tempfile
import xml.etree.ElementTree as ET

import yaml
from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument, IncludeLaunchDescription, OpaqueFunction, RegisterEventHandler, TimerAction
from launch.event_handlers import OnShutdown
from launch.launch_description_sources import PythonLaunchDescriptionSource
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def merge(base, overlay):
    result = copy.deepcopy(base)
    for key, value in overlay.items():
        result[key] = merge(result.get(key, {}), value) if isinstance(value, dict) else copy.deepcopy(value)
    return result


def target_sdf(name, x, y, dx, dy, speed, stop_go=False, travel_distance=4.0,
               random_walk=False, seed=0):
    root = ET.Element("sdf", version="1.7")
    model = ET.SubElement(root, "model", name=name)
    ET.SubElement(model, "pose").text = f"{x} {y} -5 0 0 0"
    ET.SubElement(model, "static").text = "false"
    link = ET.SubElement(model, "link", name="body")
    ET.SubElement(link, "kinematic").text = "true"
    ET.SubElement(link, "gravity").text = "false"
    inertia = ET.SubElement(link, "inertial")
    ET.SubElement(inertia, "mass").text = "100"
    tensor = ET.SubElement(inertia, "inertia")
    for key in ("ixx", "iyy", "izz"):
        ET.SubElement(tensor, key).text = "10"
    for key in ("ixy", "ixz", "iyz"):
        ET.SubElement(tensor, key).text = "0"
    for kind in ("visual", "collision"):
        element = ET.SubElement(link, kind, name=kind)
        box = ET.SubElement(ET.SubElement(element, "geometry"), "box")
        ET.SubElement(box, "size").text = "0.6 0.6 0.8"
        if kind == "visual":
            material = ET.SubElement(element, "material")
            ET.SubElement(material, "ambient").text = "0.9 0.3 0.05 1"
            ET.SubElement(material, "diffuse").text = "0.9 0.3 0.05 1"
    plugin = ET.SubElement(model, "plugin", filename="libDynamicObstacleMotion.so", name="sentry_simulation::DynamicObstacleMotion")
    for key, value in dict(x=x, y=y, z=0.4, dx=dx, dy=dy, speed=speed, travel_distance=travel_distance,
                           stop_go=str(stop_go).lower(), random_walk=str(random_walk).lower(),
                           seed=seed, truth_topic=f"/sim/dynamic_truth/{name}").items():
        ET.SubElement(plugin, key).text = str(value)
    return ET.tostring(root, encoding="unicode")


def robot_description(share):
    """Reuse SDF visual geometry. Extra fixed frames are display-only, prefixed."""
    robot = ET.Element("robot", name="sentry_dynamic_view")
    ET.SubElement(robot, "link", name="base_link")
    model = ET.parse(share / "resource/models/sentry_omni/model.sdf").getroot().find("model")
    for source in model.findall("link"):
        if not source.findall("visual"):
            continue
        name = "sim_visual_" + source.get("name")
        link = ET.SubElement(robot, "link", name=name)
        pose = [float(x) for x in source.findtext("pose", "0 0 0 0 0 0").split()]
        pose[2] -= .3  # Navigation base_link shares the virtual lidar's height.
        joint = ET.SubElement(robot, "joint", name=name + "_fixed", type="fixed")
        ET.SubElement(joint, "parent", link="base_link")
        ET.SubElement(joint, "child", link=name)
        ET.SubElement(joint, "origin", xyz=" ".join(map(str, pose[:3])), rpy=" ".join(map(str, pose[3:])))
        for visual in source.findall("visual"):
            target = ET.SubElement(link, "visual")
            pose = visual.findtext("pose", "0 0 0 0 0 0").split()
            ET.SubElement(target, "origin", xyz=" ".join(pose[:3]), rpy=" ".join(pose[3:]))
            geometry = ET.SubElement(target, "geometry")
            shape = list(visual.find("geometry"))[0]
            if shape.tag == "mesh":
                uri = shape.findtext("uri").replace("model://", "package://sentry_simulation/resource/models/")
                ET.SubElement(geometry, "mesh", filename=uri, scale=shape.findtext("scale", "1 1 1"))
            elif shape.tag == "box":
                ET.SubElement(geometry, "box", size=shape.findtext("size"))
            elif shape.tag == "cylinder":
                ET.SubElement(geometry, "cylinder", radius=shape.findtext("radius"), length=shape.findtext("length"))
            elif shape.tag == "sphere":
                ET.SubElement(geometry, "sphere", radius=shape.findtext("radius"))
            material = ET.SubElement(target, "material", name="sim_gray")
            ET.SubElement(material, "color", rgba="0.65 0.65 0.65 1")
    return ET.tostring(robot, encoding="unicode")


def flat_arena(world, output):
    """Physical flat calibration arena and a matching 5cm occupancy map."""
    for model in list(world.findall("model")):
        world.remove(model)
    boxes = [("floor", 6, 8, -.1, 12, 16, .2),
             ("west", .1, 8, 1, .2, 16, 2), ("east", 11.9, 8, 1, .2, 16, 2),
             ("south", 6, .1, 1, 12, .2, 2), ("north", 6, 15.9, 1, 12, .2, 2)]
    for name, x, y, z, sx, sy, sz in boxes:
        model = ET.SubElement(world, "model", name=name)
        ET.SubElement(model, "static").text = "true"
        ET.SubElement(model, "pose").text = f"{x} {y} {z} 0 0 0"
        link = ET.SubElement(model, "link", name="body")
        for tag in ("visual", "collision"):
            shape = ET.SubElement(link, tag, name=tag)
            ET.SubElement(ET.SubElement(ET.SubElement(shape, "geometry"), "box"), "size").text = f"{sx} {sy} {sz}"
    pixels = bytearray()
    for py in range(320):
        y = (319 - py + .5) * .05
        for px in range(240):
            x = (px + .5) * .05
            pixels.append(0 if x <= .2 or x >= 11.8 or y <= .2 or y >= 15.8 else 254)
    (output / "arena.pgm").write_bytes(b"P5\n240 320\n255\n" + pixels)
    path = output / "arena.yaml"
    path.write_text(yaml.safe_dump(dict(image="arena.pgm", resolution=.05, origin=[0., 0., 0.],
        negate=0, occupied_thresh=.65, free_thresh=.25, mode="trinary")))
    return str(path)


def setup(context):
    share = Path(os.environ.get("SENTRY_SIMULATION_SHARE", get_package_share_directory("sentry_simulation")))
    value = lambda name: LaunchConfiguration(name).perform(context)
    enabled = lambda name: value(name).lower() in ("true", "1", "yes")
    scenario, variant = value("scenario"), value("variant")
    environment = value("environment")
    drive_profile = LaunchConfiguration("drive_profile", default="baseline").perform(context)
    if drive_profile not in ("baseline", "responsive"):
        raise ValueError("drive_profile must be baseline or responsive")
    if drive_profile == "responsive" and environment != "flat_arena":
        raise ValueError("responsive drive is an uncalibrated flat_arena profile only")
    if environment not in ("rmuc_2025", "flat_arena"):
        raise ValueError("environment must be rmuc_2025 or flat_arena")
    if scenario not in ("static", "single", "crossing", "head_on", "stop_go", "blocked", "random"):
        raise ValueError("invalid dynamic test scenario")
    if scenario == "random" and environment != "flat_arena":
        raise ValueError("random roaming is supported only in flat_arena")
    if variant not in ("original", "current", "prediction"):
        raise ValueError("variant must be original, current or prediction")
    speed = float(value("target_speed"))
    horizon = float(value("prediction_horizon"))
    if not math.isfinite(horizon) or not 0.0 <= horizon <= 1.0:
        raise ValueError("prediction_horizon must be in [0,1] seconds")
    travel_distance = float(value("target_distance"))
    target_x, target_y = float(value("target_x")), float(value("target_y"))
    if not all(math.isfinite(v) for v in (target_x, target_y)):
        raise ValueError("target_x/target_y must be finite map coordinates")
    if scenario == "random" and not (2.02 <= target_x <= 9.98 and 3.0 <= target_y <= 12.0):
        raise ValueError("random target start must lie inside x=[2.02,9.98], y=[3,12] m")
    seed = int(value("seed"))
    if scenario == "random" and not 0 <= seed < 4294967295:
        raise ValueError("seed must be an unsigned 32-bit integer with room for target1")
    # A 2m/s measurement needs more than 8m to leave a full 2s window
    # after 2s warm-up. The extended straight is limited to the flat arena.
    max_distance = 12.0 if environment == "flat_arena" and scenario == "single" else 8.0
    if not math.isfinite(travel_distance) or not 0.0 < travel_distance <= max_distance:
        raise ValueError(f"target_distance must be in (0,{max_distance}] m")
    if travel_distance > 8 and not (.6 <= target_x <= 11.4 and
                                    .6 <= target_y and target_y + travel_distance <= 15.4):
        raise ValueError("extended measurement route must keep the target inside flat_arena walls")
    if not math.isfinite(speed) or not 0.0 < speed <= 2.0:
        raise ValueError("target_speed must be in (0,2] m/s")
    base = yaml.safe_load((share / "config/nav2_sim.yaml").read_text())
    overlay = yaml.safe_load((share / "config/dynamic_obstacles.yaml").read_text())
    params = merge(base, overlay)
    planner = params["planner_server"]["ros__parameters"]["MincoPlanner"]
    planner["dynamic_prediction_soft_only"] = enabled("prediction_soft_only") and variant != "original"
    planner["rog_map"]["ros_callback"]["cloud_reliable"] = enabled("cloud_reliable")
    planner["rog_map"]["dynamic"]["enable"] = variant != "original"
    planner["rog_map"]["dynamic"]["prediction"]["enable"] = variant == "prediction" and enabled("prediction")
    planner["rog_map"]["dynamic"]["prediction"]["horizon_sec"] = horizon
    # Performance capture uses existing bounded/CSV infrastructure.
    output = Path(value("output_dir")).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    model_file = ""
    if drive_profile == "responsive":
        robot = ET.parse(share / "resource/models/sentry_omni/model.sdf")
        drive = robot.getroot().find("model/plugin[@name='ignition::gazebo::systems::MecanumDrive2']")
        for key, number in dict(linear_x_gain=1000., linear_y_gain=1000.,
                                linear_x_force_limit=180., linear_y_force_limit=180.).items():
            ET.SubElement(drive, key).text = str(number)
        model_file = str(output / "robot.sdf")
        robot.write(model_file, encoding="unicode")
    factor = float(value("real_time_factor"))
    if not math.isfinite(factor) or not 0.0 < factor <= 1.0:
        raise ValueError("real_time_factor must be in (0,1]")
    world = ET.parse(share / "resource/worlds/rmuc_2025_world.sdf")
    map_file = flat_arena(world.getroot().find("world"), output) if environment == "flat_arena" else ""
    rviz_config = share / "config/dynamic_obstacles.rviz"
    if scenario == "random":
        # Keep the diagnostic view available for other scenarios. For manual
        # driving, dense distance fields and debug labels obscure speed text.
        view = yaml.safe_load(rviz_config.read_text())
        hidden = {"TF", "RecoverBehavior", "Control Points", "Backup Path", "Astar Path",
                  "VoxelGrid", "STVL_Layer", "Trajectories"}
        for display in view["Visualization Manager"]["Displays"]:
            for item in [display, *display.get("Displays", [])]:
                if item.get("Name") in hidden or item.get("Name", "").startswith((
                    "Geometry distance:", "Planning distance:", "Dynamic candidates:",
                    "Current dynamic occupancy", "Prediction occupancy:", "Fused planning occupancy",
                    "Admitted prediction cells")):
                    item.update(Enabled=False, Value=False)
        view["Visualization Manager"]["Views"]["Current"]["Distance"] = 26
        rviz_config = output / "manual.rviz"
        rviz_config.write_text(yaml.safe_dump(view, sort_keys=False))
    physics = ET.SubElement(world.getroot().find("world"), "physics", name="dynamic_test", type="ignored")
    ET.SubElement(physics, "max_step_size").text = "0.001"
    ET.SubElement(physics, "real_time_factor").text = str(factor)
    world_file = output / "world.sdf"
    world.write(world_file, encoding="unicode")
    for config in (planner.setdefault("performance", {}), planner["rog_map"].setdefault("performance", {})):
        config.update(enable=True, print_enable=False, detailed_csv_enable=True,
                      scenario=scenario, variant=variant, run_id=output.name)
    planner["performance"]["minco_csv_path"] = str(output / "planner.csv")
    planner["rog_map"]["performance"]["detailed_csv_path"] = str(output / "map.csv")
    with tempfile.NamedTemporaryFile("w", prefix="sentry_dynamic_", suffix=".yaml", delete=False) as stream:
        yaml.safe_dump(params, stream)
        parameter_path = stream.name

    def cleanup(_context):
        Path(parameter_path).unlink(missing_ok=True)
        return []

    actions = [
        RegisterEventHandler(OnShutdown(on_shutdown=[OpaqueFunction(function=cleanup)])),
        IncludeLaunchDescription(PythonLaunchDescriptionSource(str(share / "launch/simulation.launch.py")),
            launch_arguments=dict(world="rmuc_2025", chassis_type="omni", headless=value("headless"),
                rviz=value("rviz"), nav2_params=parameter_path,
                self_filter_tf_timeout=value("self_filter_tf_timeout"),
                self_filter_performance_csv=str(output / "filter.csv"),
                self_filter_reliable=value("cloud_reliable"),
                container_threads=value("container_threads"),
                world_file=str(world_file),
                model_file=model_file,
                map_file=map_file, use_icp="false" if environment == "flat_arena" else "true",
                rviz_config=str(rviz_config)).items()),
        Node(package="sentry_simulation", executable="sentry_dynamic_test_control",
             parameters=[{"use_sim_time": True, "start_running": scenario == "random"}], output="screen"),
        Node(package="robot_state_publisher", executable="robot_state_publisher",
             parameters=[{"use_sim_time": True, "robot_description": robot_description(share)}], output="screen"),
    ]
    if variant != "original" and enabled("tracker"):
        tracker_share = Path(get_package_share_directory("dbscan_cluster"))
        actions.append(Node(package="dbscan_cluster", executable="dbscan_cluster_node",
            name="dbscan_cluster_node", parameters=[str(tracker_share / "config/dynamic_sim.params.yaml"),
                {"tracker.cv.performance_csv": str(output / "tracker.csv")}], output="screen"))
    # Seed controls a small, explicit transverse lane offset, held constant in A/B.
    offset = random.Random(seed).uniform(-0.02, 0.02)
    targets = []
    if scenario != "static":
        targets.append(("target0", target_x + offset, target_y, 0.0, 1.0))
    if scenario == "crossing":
        # Keep both the start and the crossing lane clear of the stationary
        # robot at (4.234, 7.3). With distance=8, default target0 and target1
        # meet at (6, 9.3) before either reverses, rather than spawning in it.
        targets.append(("target1", 2.0, 9.3 + offset, 1.0, 0.0))
    if scenario in ("head_on", "blocked"):
        targets = [("target0", 8.0, 7.3 + offset, -1.0, 0.0)]
    if scenario == "random":
        targets.append(("target1", 8.5, 10.0, 1.0, 0.0))
    bridge_args = ["/sim/dynamic_test/run@std_msgs/msg/Bool]ignition.msgs.Boolean"]
    for index, (name, x, y, dx, dy) in enumerate(targets):
        xml = target_sdf(name, x, y, dx, dy, speed, scenario == "stop_go", travel_distance,
                         random_walk=scenario == "random", seed=seed + index if scenario == "random" else 0)
        actions.append(TimerAction(period=8.0, actions=[Node(package="ros_gz_sim", executable="create",
            arguments=["-string", xml, "-name", name], output="screen")]))
        bridge_args.append(f"/sim/dynamic_truth/{name}@nav_msgs/msg/Odometry[ignition.msgs.Odometry")
    if scenario == "blocked":
        # Physical scan-visible walls; inside corridor width is 0.9 m.
        for i, y in enumerate((6.75, 7.85)):
            sdf = f'<sdf version="1.7"><model name="test_wall{i}"><static>true</static><pose>7 {y} .5 0 0 0</pose><link name="wall">'
            for tag in ("collision", "visual"):
                sdf += f'<{tag} name="{tag}"><geometry><box><size>10 .2 1</size></box></geometry></{tag}>'
            sdf += '</link></model></sdf>'
            actions.append(TimerAction(period=8.0, actions=[Node(package="ros_gz_sim", executable="create",
                arguments=["-string", sdf, "-name", f"test_wall{i}"], output="screen")]))
    actions.append(Node(package="ros_gz_bridge", executable="parameter_bridge", name="dynamic_test_bridge",
                        arguments=bridge_args, parameters=[{"use_sim_time": True}], output="screen"))
    (output / "run.yaml").write_text(yaml.safe_dump(dict(scenario=scenario, variant=variant,
        speed=speed, target_distance=travel_distance, target_x=target_x, target_y=target_y,
        seed=seed, lane_offset=offset, real_time_factor=factor, environment=environment,
        targets_start_running=scenario == "random",
        random_bounds=[2.0, 10.0, 3.0, 12.0] if scenario == "random" else None,
        random_speed_range=[min(.5, speed), speed] if scenario == "random" else None,
        drive_profile=drive_profile,
        prediction=planner["rog_map"]["dynamic"]["prediction"]["enable"],
        cloud_reliable=enabled("cloud_reliable"),
        prediction_horizon=horizon,
        prediction_soft_only=planner["dynamic_prediction_soft_only"],
        tracker=variant != "original" and enabled("tracker"), parameters=params)))
    return actions


def generate_launch_description():
    return LaunchDescription([
        DeclareLaunchArgument("scenario", default_value="single"),
        DeclareLaunchArgument("drive_profile", default_value="baseline"),
        DeclareLaunchArgument("environment", default_value="rmuc_2025"),
        DeclareLaunchArgument("variant", default_value="prediction"),
        DeclareLaunchArgument("target_speed", default_value="1.2"),
        DeclareLaunchArgument("target_distance", default_value="4.0"),
        DeclareLaunchArgument("target_x", default_value="6.0"),
        DeclareLaunchArgument("target_y", default_value="5.3"),
        DeclareLaunchArgument("seed", default_value="0"),
        DeclareLaunchArgument("real_time_factor", default_value="0.25"),
        DeclareLaunchArgument("tracker", default_value="true"),
        DeclareLaunchArgument("prediction", default_value="true"),
        DeclareLaunchArgument("prediction_horizon", default_value="0.5"),
        DeclareLaunchArgument("prediction_soft_only", default_value="false"),
        DeclareLaunchArgument("headless", default_value="false"),
        DeclareLaunchArgument("self_filter_tf_timeout", default_value="0.2"),
        DeclareLaunchArgument("cloud_reliable", default_value="false"),
        DeclareLaunchArgument("container_threads", default_value="4"),
        DeclareLaunchArgument("rviz", default_value="true"),
        DeclareLaunchArgument("output_dir", default_value="/tmp/sentry_dynamic/latest"),
        OpaqueFunction(function=setup),
    ])
