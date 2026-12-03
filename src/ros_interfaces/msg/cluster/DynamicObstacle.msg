int32 id
geometry_msgs/Point centroid
geometry_msgs/Vector3 size
geometry_msgs/Quaternion orientation
geometry_msgs/Vector3 velocity
float32 speed
# All geometry/velocity use DynamicObstacleArray.header.frame_id (m, m/s).
# header.stamp is the represented state time; this is the last real observation.
builtin_interfaces/Time observation_stamp
bool dynamic_confirmed
bool predicted
