import unittest
import json
from pathlib import Path
import tempfile

from sentry_simulation.dynamic_test_report import analyze_fault, analyze_filter, compare, percentile


class ReportEvidenceTest(unittest.TestCase):
    def row(self, variant, curve, field=None, safe=True):
        times = dict(curve=curve, motion=curve+1, reference_conflict=3.)
        if field is not None:
            times['prediction_field'] = field
        return dict(scenario='single', seed=0, variant=variant,
                    target_speed=1.2,
                    safe_arrival=safe, event_sec_after_target=times)

    def test_curve_before_prediction_is_not_attributed(self):
        pair = compare([self.row('current', 2.), self.row('prediction', 1., 1.2)])[0]
        self.assertEqual(pair['curve_advance_sec'], 1.)
        self.assertFalse(pair['early_benefit_qualified'])

    def test_safe_arrival_and_period_are_required(self):
        for predicted in (self.row('prediction', 1., .8, False),
                          self.row('prediction', 1.98, .8)):
            self.assertFalse(compare([self.row('current', 2.), predicted])[0]['early_benefit_qualified'])
        self.assertTrue(compare([self.row('current', 2.), self.row('prediction', 1., .8)])[0]
                        ['early_benefit_qualified'])

    def test_duplicates_and_missing_data(self):
        self.assertIsNone(compare([self.row('current', 2.)])[0]['curve_advance_sec'])
        with self.assertRaises(ValueError):
            compare([self.row('current', 2.), self.row('current', 3.)])
        self.assertIsNone(percentile([], .95))
        self.assertEqual(percentile([1, 2, float('nan'), 3, 4], .95), 4)

    def test_zero_command_does_not_prove_physical_stop(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path/'fault.json').write_text(json.dumps(dict(node='test', completion='resumed',
                events=[dict(kind='suspended', ros_time=1.), dict(kind='resumed', ros_time=3.)])))
            rows = [dict(kind='robot', sensor_time=t, position=[t, 0.], velocity=[v, 0.])
                    for t, v in ((.99, 1.), (1.2, 0.), (1.5, 1.), (2., .5), (2.9, 0.))]
            rows.append(dict(kind='cmd_vel_mpc', receipt_ros=1.1, velocity=[0.,0.,0.]))
            (path/'events.jsonl').write_text('\n'.join(json.dumps(row) for row in rows))
            report = analyze_fault(path)
            self.assertAlmostEqual(report['first_zero_delay_sec'], .1)
            self.assertIsNone(report['settled_stop_delay_sec'])
            self.assertGreater(report['max_displacement_during_hold_m'], 1.)

    def test_filter_terminal_balance_exposes_pending_frames(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path/'filter.csv').write_text('event,queue_wait_wall_ms,filter_ms\n'
                'received,0,0\nreceived,0,0\npublished,5,2\n')
            (path/'map.csv').write_text('stamp_ros,cloud_callback_count,valid_cloud_count\n1,1,1\n')
            report = analyze_filter(path, dict(counts={}))
            self.assertEqual(report['received_terminal_balance'], 1)
            self.assertEqual(report['filter_compute_ms']['0.99'], 2)
            self.assertEqual(report['mapper_final_counts']['cloud_callback_count'], 1)

    def test_different_experiment_conditions_are_never_paired(self):
        current, predicted = self.row('current', 2.), self.row('prediction', 1., .8)
        predicted['target_speed'] = 2.
        self.assertEqual(len(compare([current, predicted])), 2)
        predicted['target_speed'] = 1.2
        predicted['conditions'] = dict(cloud_reliable=True)
        self.assertEqual(len(compare([current, predicted])), 2)
