"""Trial cleanup must stop only owned descendants, including new sessions."""
import subprocess
import sys
import unittest
from unittest.mock import patch
from pathlib import Path

from sentry_simulation.dynamic_test_suite import stop_owned
from sentry_simulation.dynamic_test_fault import signal_if_same


class TrialCleanupTest(unittest.TestCase):
    def test_fault_cannot_signal_a_recycled_pid(self):
        with patch('sentry_simulation.dynamic_test_fault.process_table', return_value={123: (1, 'new')}), \
                patch('sentry_simulation.dynamic_test_fault.os.kill') as kill:
            self.assertFalse(signal_if_same(123, 'old', 19))
            kill.assert_not_called()

    def test_child_session_stopped_and_unrelated_process_preserved(self):
        unrelated = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
        root = subprocess.Popen([sys.executable, '-c',
            'import subprocess,sys,time; '
            'p=subprocess.Popen([sys.executable,"-c","import time; time.sleep(60)"], start_new_session=True); '
            'print(p.pid,flush=True); time.sleep(60)'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, start_new_session=True)
        child = None
        try:
            child = int(root.stdout.readline())
            stop_owned(root)
            self.assertIsNotNone(root.poll())
            stat = Path(f'/proc/{child}/stat')
            self.assertTrue(not stat.exists() or stat.read_text().rpartition(')')[2].split()[0] == 'Z')
            self.assertIsNone(unrelated.poll(), 'cleanup signalled an unrelated process')
        finally:
            if root.poll() is None:
                stop_owned(root)
            unrelated.terminate()
            unrelated.wait(timeout=3)


if __name__ == '__main__':
    unittest.main()
