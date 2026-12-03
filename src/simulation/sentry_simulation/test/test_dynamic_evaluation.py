"""Geometry used to reject unsafe simulation results, independent of planner."""
import math
import unittest
from sentry_simulation.dynamic_evaluation import planar_clearance, point_route_distance, match_observations


class EvaluationGeometryTest(unittest.TestCase):
    def test_one_to_one_fragment_and_crossing_association(self):
        truth = {0: [(1.,0.,0.,1.,0.)], 1: [(1.,.6,0.,-1.,0.)]}
        observations = [dict(time=1., id=i, dynamic=True, position=p, velocity=v)
                        for i,p,v in ((10,[0.,0.],[1.,0.]), (11,[.2,0.],[1.,0.]),
                                      (12,[.6,0.],[-1.,0.]))]
        matches = match_observations(observations, truth)
        self.assertEqual({r['target']:r['id'] for r in matches}, {0:10, 1:12})
        self.assertTrue(all(r['error'] == [0.,0.,0.] for r in matches))

    def test_wheel_clearance_and_translation(self):
        # The wheels protrude beyond the 0.4m chassis. A chassis-only test would
        # report a gap while this actual sphere intersects the target box.
        self.assertLess(planar_clearance([0, 0], 0, [.5, .22]), 0)
        self.assertAlmostEqual(planar_clearance([0, 0], 0, [2, 0]), 1.404)
        for yaw in (0, math.pi/4, math.pi/2):
            self.assertAlmostEqual(planar_clearance([0,0], yaw, [2,0]),
                                   planar_clearance([5,-3], yaw, [7,-3]))

    def test_rotation_and_route_distance(self):
        self.assertLess(planar_clearance([0,0], math.pi/4, [.4,0]), 0)
        self.assertGreater(planar_clearance([0,0], math.pi/4, [1,0]), 0)
        self.assertAlmostEqual(point_route_distance([1,.2], [[0,0],[2,0]]), .2)
        self.assertIsNone(point_route_distance([0,0], []))
        self.assertIsNone(point_route_distance([3,.2], [[0,0],[2,0]], clip_end=True))
        self.assertAlmostEqual(point_route_distance([1,.2], [[0,0],[2,0]], clip_end=True), .2)


if __name__ == '__main__':
    unittest.main()
