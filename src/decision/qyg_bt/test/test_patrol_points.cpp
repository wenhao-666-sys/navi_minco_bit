#include <chrono>
#include <filesystem>
#include <fstream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#include <behaviortree_cpp_v3/action_node.h>
#include <gtest/gtest.h>
#include <rclcpp/rclcpp.hpp>

#include "qyg_bt/decorator/patrol_points.hpp"
#include "qyg_bt/utils/patrol_csv.hpp"

namespace
{
const std::string header = "id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,wait_sec\n";
const std::string route = "A,1,2,0,0,0,0,1,,0\nB,3,4,0,0,0,0,1,,0\n";

class FakeNavigation : public BT::StatefulActionNode
{
public:
  explicit FakeNavigation(const BT::NodeConfiguration & config)
  : BT::StatefulActionNode("fake_navigation", config) {}
  BT::NodeStatus result{BT::NodeStatus::SUCCESS};
  int halts{0};
  std::vector<geometry_msgs::msg::PoseStamped> goals;

  BT::NodeStatus onStart() override { return run(); }
  BT::NodeStatus onRunning() override { return run(); }
  void onHalted() override { ++halts; }

private:
  BT::NodeStatus run()
  {
    goals.push_back(config().blackboard->get<geometry_msgs::msg::PoseStamped>("patrol_goal"));
    return result;
  }
};

class PatrolTest : public ::testing::Test
{
protected:
  static void SetUpTestSuite()
  {
    int argc = 0;
    char ** argv = nullptr;
    rclcpp::init(argc, argv);
  }
  static void TearDownTestSuite() { rclcpp::shutdown(); }

  void SetUp() override
  {
    path_ = std::filesystem::temp_directory_path() /
      ("qyg_patrol_" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + ".csv");
    write(header + route);
    blackboard_ = BT::Blackboard::create();
    blackboard_->set("match_generation", uint64_t{1});
    config_.blackboard = blackboard_;
    config_.output_ports["goal"] = "{patrol_goal}";
    config_.output_ports["goal_configured"] = "{patrol_goal_configured}";
    config_.output_ports["task"] = "{patrol_task}";
    rclcpp::NodeOptions options;
    options.parameter_overrides({rclcpp::Parameter("patrol_csv", path_.string())});
    node_ = std::make_shared<rclcpp::Node>("patrol_test", options);
    node_->declare_parameter<std::string>("map_frame", "map");
  }
  void TearDown() override
  {
    std::error_code error;
    std::filesystem::remove(path_, error);
  }
  void write(const std::string & contents) { std::ofstream(path_) << contents; }
  std::unique_ptr<QygBT::PatrolPoints> makePatrol(FakeNavigation & child)
  {
    auto patrol = std::make_unique<QygBT::PatrolPoints>("patrol", config_, node_);
    patrol->setChild(&child);
    return patrol;
  }

  std::filesystem::path path_;
  BT::Blackboard::Ptr blackboard_;
  BT::NodeConfiguration config_;
  std::shared_ptr<rclcpp::Node> node_;
};

TEST_F(PatrolTest, CsvParsesWaitAndNormalizesQuaternion)
{
  write(header + "A,1,2,0,0,0,0,2,,3\nB,3,4,0,0,0,0,1,,0\n");
  const auto points = QygBT::loadPatrolCsv(path_.string(), "map");
  ASSERT_EQ(points.size(), 2u);
  EXPECT_DOUBLE_EQ(points[0].goal.pose.position.x, 1.0);
  EXPECT_DOUBLE_EQ(points[0].goal.pose.orientation.w, 1.0);
  EXPECT_DOUBLE_EQ(points[0].wait_sec, 3.0);
  EXPECT_EQ(points[0].goal.header.frame_id, "map");
}

TEST_F(PatrolTest, AcceptsCodEditorTrailingEmptyColumns)
{
  write("id,pose_x,pose_y,pose_z,rot_x,rot_y,rot_z,rot_w,command,\n"
        "0,1,2,0,0,0,0,1,\n");
  const auto points = QygBT::loadPatrolCsv(path_.string(), "map");
  ASSERT_EQ(points.size(), 1u);
  EXPECT_DOUBLE_EQ(points[0].wait_sec, 0.0);
}

TEST_F(PatrolTest, RejectsWholeRouteIfAnyRowIsInvalid)
{
  for (const auto & row : std::vector<std::string>{
      "B,nan,4,0,0,0,0,1,,0\n", "B,3,4,0,0,0,0,0,,0\n",
      "B,3,4,0,0,0,0,1,,-1\n", "B,3junk,4,0,0,0,0,1,,0\n", "B,3,4\n"})
  {
    write(header + "A,1,2,0,0,0,0,1,,0\n" + row);
    EXPECT_THROW(QygBT::loadPatrolCsv(path_.string(), "map"), std::invalid_argument);
  }
}

TEST_F(PatrolTest, HeaderOnlyWaitsWithoutTickingNavigation)
{
  write(header);
  FakeNavigation child(config_);
  auto patrol = makePatrol(child);
  EXPECT_EQ(patrol->executeTick(), BT::NodeStatus::RUNNING);
  EXPECT_TRUE(child.goals.empty());
  EXPECT_FALSE(blackboard_->get<bool>("patrol_goal_configured"));
  EXPECT_EQ(blackboard_->get<std::string>("current_task"), "WAITING_PATROL_POINTS");
}

TEST_F(PatrolTest, SuccessfulNavigationCyclesThroughCsvPoints)
{
  FakeNavigation child(config_);
  auto patrol = makePatrol(child);
  for (int i = 0; i < 3; ++i) {
    EXPECT_EQ(patrol->executeTick(), BT::NodeStatus::RUNNING);
  }
  ASSERT_EQ(child.goals.size(), 3u);
  EXPECT_DOUBLE_EQ(child.goals[0].pose.position.x, 1.0);
  EXPECT_DOUBLE_EQ(child.goals[1].pose.position.x, 3.0);
  EXPECT_DOUBLE_EQ(child.goals[2].pose.position.x, 1.0);
}

TEST_F(PatrolTest, HaltDuringNavigationResumesTheSamePoint)
{
  FakeNavigation child(config_);
  auto patrol = makePatrol(child);
  patrol->executeTick();  // A reached.
  child.result = BT::NodeStatus::RUNNING;
  patrol->executeTick();  // Going to B.
  patrol->halt();
  EXPECT_EQ(child.halts, 1);
  patrol->executeTick();
  ASSERT_EQ(child.goals.size(), 3u);
  EXPECT_DOUBLE_EQ(child.goals[1].pose.position.x, 3.0);
  EXPECT_DOUBLE_EQ(child.goals[2].pose.position.x, 3.0);
  EXPECT_EQ(blackboard_->get<int>("patrol_index"), 1);
}

TEST_F(PatrolTest, HaltDuringWaitDoesNotRestartRouteOrRetickNavigation)
{
  write(header + "A,1,2,0,0,0,0,1,,0\nB,3,4,0,0,0,0,1,,60\n");
  FakeNavigation child(config_);
  auto patrol = makePatrol(child);
  patrol->executeTick();
  patrol->executeTick();  // Waiting at B.
  patrol->halt();
  patrol->executeTick();
  EXPECT_EQ(child.goals.size(), 2u);
  EXPECT_EQ(blackboard_->get<int>("patrol_index"), 1);
  EXPECT_EQ(blackboard_->get<std::string>("current_task"), "PATROL_WAIT");
}

TEST_F(PatrolTest, FailureDoesNotSkipAndOnlyNewMatchResetsLatch)
{
  FakeNavigation child(config_);
  child.result = BT::NodeStatus::FAILURE;
  auto patrol = makePatrol(child);
  patrol->executeTick();
  patrol->halt();
  patrol->executeTick();
  EXPECT_EQ(child.goals.size(), 1u);
  EXPECT_EQ(blackboard_->get<int>("patrol_index"), 0);
  EXPECT_EQ(blackboard_->get<std::string>("current_task"), "PATROL_NAV_FAILED");
  blackboard_->set("match_generation", uint64_t{2});
  child.result = BT::NodeStatus::SUCCESS;
  patrol->executeTick();
  EXPECT_EQ(child.goals.size(), 2u);
  EXPECT_DOUBLE_EQ(child.goals.back().pose.position.x, 1.0);
}

TEST_F(PatrolTest, EditingCsvAfterStartupDoesNotChangeLoadedRoute)
{
  FakeNavigation child(config_);
  auto patrol = makePatrol(child);
  write(header + "C,8,9,0,0,0,0,1,,0\n");
  patrol->executeTick();
  ASSERT_EQ(child.goals.size(), 1u);
  EXPECT_DOUBLE_EQ(child.goals[0].pose.position.x, 1.0);
}
}  // namespace
