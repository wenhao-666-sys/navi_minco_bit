#include <fstream>
#include <sstream>
#include <string>

#include <gtest/gtest.h>

#include "qyg_bt/node_registry.hpp"

namespace
{
std::string readFile(const std::string & path)
{
  std::ifstream in(path);
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

const std::string kSourceDir = QYG_BT_SOURCE_DIR;
}  // namespace

TEST(BtRegistryAndVerifierTest, ExportsManifestAndTreeNodesModelXml)
{
  BT::BehaviorTreeFactory factory;
  QygBT::registerQygNodes(factory, nullptr);

  const std::string xml = QygBT::exportTreeNodesModelXml(factory);
  EXPECT_NE(xml.find("NavigateToGoal"), std::string::npos);
  EXPECT_NE(xml.find("PatrolPoints"), std::string::npos);
  EXPECT_NE(xml.find("NavigateCenter"), std::string::npos);

  const std::string json = QygBT::exportNodeManifestJson(factory);
  EXPECT_NE(json.find("\"source\":\"cpp_factory\""), std::string::npos);
  EXPECT_NE(json.find("\"PauseNavigationForVision\""), std::string::npos);
  EXPECT_NE(json.find("\"manifest_hash\""), std::string::npos);
}

TEST(BtRegistryAndVerifierTest, VerifiesCenterAndPvpTreesWithoutTicking)
{
  const auto center_res = QygBT::verifyXmlWithFactory(readFile(kSourceDir + "/tree/center.xml"));
  EXPECT_TRUE(center_res.ok);
  EXPECT_EQ(center_res.node_count, 13u);

  const auto pvp_res = QygBT::verifyXmlWithFactory(readFile(kSourceDir + "/tree/pvp.xml"));
  EXPECT_TRUE(pvp_res.ok);
  EXPECT_EQ(pvp_res.node_count, 11u);
}

TEST(BtRegistryAndVerifierTest, VerifiesPvpSupplyAcceptanceTree)
{
  const std::string pvp_supply_xml = R"(
<root main_tree_to_execute="PvpSupplyMission">
  <BehaviorTree ID="PvpSupplyMission">
    <ReactiveSequence name="PVP带补给巡逻">
      <GameReady name="比赛有效"/>
      <RobotHealthReady name="本机存活"/>
      <ReactiveFallback name="补给优先_其次视觉暂停_最后巡逻">
        <ReactiveSequence name="低血返回补给区">
          <NeedsSupply name="低血触发"/>
          <NavigateToGoal name="前往补给区" goal="{supply_goal}" goal_configured="{supply_goal_configured}" task="supply" keep_running="true"/>
        </ReactiveSequence>
        <ReactiveSequence name="视觉暂停">
          <Fallback name="视觉条件">
            <HasValidTarget name="有效目标" timeout_sec="{vision_timeout_sec}"/>
            <VisionPauseRequired name="保持暂停" timeout_sec="{vision_timeout_sec}"/>
          </Fallback>
          <PauseNavigationForVision name="执行暂停" timeout_sec="{vision_timeout_sec}" lost_delay_sec="{vision_lost_delay_sec}"/>
        </ReactiveSequence>
        <PatrolPoints name="CSV巡逻" goal="{patrol_goal}" goal_configured="{patrol_goal_configured}" task="{patrol_task}">
          <NavigateToGoal name="前往当前点" goal="{patrol_goal}" goal_configured="{patrol_goal_configured}" task="{patrol_task}" keep_running="false"/>
        </PatrolPoints>
      </ReactiveFallback>
    </ReactiveSequence>
  </BehaviorTree>
</root>)";
  const auto res = QygBT::verifyXmlWithFactory(pvp_supply_xml);
  EXPECT_TRUE(res.ok);
  EXPECT_EQ(res.node_count, 14u);
}

TEST(BtRegistryAndVerifierTest, RejectsUnregisteredNodeAndInvalidPatrolKeepRunning)
{
  const auto sentry_res = QygBT::verifyXmlWithFactory(readFile(kSourceDir + "/tree/sentry_main.xml"));
  EXPECT_FALSE(sentry_res.ok);
  EXPECT_FALSE(sentry_res.errors.empty());

  const std::string bad_patrol = R"(
<root main_tree_to_execute="BadPatrol">
  <BehaviorTree ID="BadPatrol">
    <PatrolPoints name="坏巡逻" goal="{patrol_goal}" goal_configured="{patrol_goal_configured}" task="{patrol_task}">
      <NavigateToGoal name="卡死导航" goal="{patrol_goal}" goal_configured="{patrol_goal_configured}" task="{patrol_task}" keep_running="true"/>
    </PatrolPoints>
  </BehaviorTree>
</root>)";
  const auto bad_res = QygBT::verifyXmlWithFactory(bad_patrol);
  EXPECT_FALSE(bad_res.ok);

  // P2-9: Missing required ports must be caught (NavigateToGoal.goal, HasValidTarget.timeout_sec, PauseNavigationForVision.lost_delay_sec)
  const std::string missing_goal = R"(
<root main_tree_to_execute="MissingGoal">
  <BehaviorTree ID="MissingGoal">
    <NavigateToGoal name="缺目标"/>
  </BehaviorTree>
</root>)";
  EXPECT_FALSE(QygBT::verifyXmlWithFactory(missing_goal).ok);

  const std::string missing_timeout = R"(
<root main_tree_to_execute="MissingTimeout">
  <BehaviorTree ID="MissingTimeout">
    <HasValidTarget name="缺超时"/>
  </BehaviorTree>
</root>)";
  EXPECT_FALSE(QygBT::verifyXmlWithFactory(missing_timeout).ok);

  // P2-8: Out-of-scope patrol blackboard key outside PatrolPoints must be rejected
  const std::string out_of_scope_patrol_key = R"(
<root main_tree_to_execute="BadScope">
  <BehaviorTree ID="BadScope">
    <ReactiveFallback name="越界读取巡逻键">
      <NavigateToGoal name="越界导航" goal="{patrol_goal}" goal_configured="{patrol_goal_configured}" task="{patrol_task}"/>
      <PatrolPoints name="巡逻" goal="{patrol_goal}" goal_configured="{patrol_goal_configured}" task="{patrol_task}">
        <NavigateToGoal name="子导航" goal="{patrol_goal}" goal_configured="{patrol_goal_configured}" task="{patrol_task}" keep_running="false"/>
      </PatrolPoints>
    </ReactiveFallback>
  </BehaviorTree>
</root>)";
  EXPECT_FALSE(QygBT::verifyXmlWithFactory(out_of_scope_patrol_key).ok);
}
