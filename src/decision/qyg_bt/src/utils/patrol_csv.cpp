#include "qyg_bt/utils/patrol_csv.hpp"

#include <array>
#include <cmath>
#include <fstream>
#include <sstream>
#include <stdexcept>

namespace QygBT
{
namespace
{
std::string trim(const std::string & text)
{
  const auto first = text.find_first_not_of(" \t\r\n");
  return first == std::string::npos ? "" :
    text.substr(first, text.find_last_not_of(" \t\r\n") - first + 1);
}

std::vector<std::string> columns(const std::string & line)
{
  std::vector<std::string> result;
  std::istringstream stream(line);
  std::string field;
  while (std::getline(stream, field, ',')) {
    result.push_back(trim(field));
  }
  if (!line.empty() && line.back() == ',') {
    result.emplace_back();
  }
  return result;
}

double number(const std::string & text)
{
  size_t used = 0;
  const double value = std::stod(text, &used);
  if (used != text.size() || !std::isfinite(value)) {
    throw std::invalid_argument("需要有限数值");
  }
  return value;
}
}  // namespace

std::vector<PatrolWaypoint> loadPatrolCsv(const std::string & path, const std::string & frame)
{
  if (path.empty() || frame.empty()) {
    throw std::invalid_argument("CSV路径和坐标系不能为空");
  }
  std::ifstream stream(path);
  if (!stream) {
    throw std::invalid_argument("无法打开巡逻CSV：" + path);
  }
  std::string line;
  if (!std::getline(stream, line)) {
    throw std::invalid_argument("巡逻CSV缺少表头");
  }
  if (line.compare(0, 3, "\xEF\xBB\xBF") == 0) {
    line.erase(0, 3);
  }
  const auto header = columns(line);
  const std::array<std::string, 8> required{
    "id", "pose_x", "pose_y", "pose_z", "rot_x", "rot_y", "rot_z", "rot_w"};
  if (header.size() < 8 || header.size() > 10) {
    throw std::invalid_argument("巡逻CSV需要8至10列");
  }
  for (size_t i = 0; i < required.size(); ++i) {
    if (header[i] != required[i]) {
      throw std::invalid_argument("巡逻CSV表头不匹配：" + required[i]);
    }
  }
  if ((header.size() > 8 && !header[8].empty() && header[8] != "command") ||
    (header.size() > 9 && !header[9].empty() && header[9] != "wait_sec"))
  {
    throw std::invalid_argument("巡逻CSV可选列应为command、wait_sec");
  }

  std::vector<PatrolWaypoint> points;
  size_t line_number = 1;
  while (std::getline(stream, line)) {
    ++line_number;
    if (trim(line).empty()) {
      continue;
    }
    try {
      const auto row = columns(line);
      if (row.size() < 8 || row.size() > 10) {
        throw std::invalid_argument("需要8至10列");
      }
      PatrolWaypoint point;
      point.goal.header.frame_id = frame;
      auto & pose = point.goal.pose;
      pose.position.x = number(row[1]);
      pose.position.y = number(row[2]);
      pose.position.z = number(row[3]);
      auto & q = pose.orientation;
      q.x = number(row[4]);
      q.y = number(row[5]);
      q.z = number(row[6]);
      q.w = number(row[7]);
      const double norm = std::hypot(std::hypot(q.x, q.y), std::hypot(q.z, q.w));
      if (!std::isfinite(norm) || norm < 1e-12) {
        throw std::invalid_argument("四元数不能为零");
      }
      q.x /= norm;
      q.y /= norm;
      q.z /= norm;
      q.w /= norm;
      if (row.size() > 9 && !row[9].empty()) {
        point.wait_sec = number(row[9]);
        if (point.wait_sec < 0.0) {
          throw std::invalid_argument("等待时间不能为负数");
        }
      }
      // id is a label. command is reserved, not a firing or chassis command.
      points.push_back(point);
    } catch (const std::exception & error) {
      throw std::invalid_argument("巡逻CSV第" + std::to_string(line_number) + "行：" + error.what());
    }
  }
  if (stream.bad()) {
    throw std::invalid_argument("读取巡逻CSV失败");
  }
  if (points.empty()) {
    throw std::invalid_argument("巡逻CSV没有点位，请填写真实位姿后重启决策");
  }
  return points;
}
}  // namespace QygBT
