"""Compare deterministic map histories across raycast thread counts."""
import os
import subprocess
import sys


def run(executable, threads, dynamic, batch, no_rays):
    command = [executable, str(threads), str(dynamic), '0', str(batch), str(no_rays), '1']
    result = subprocess.run(command, text=True, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, timeout=90, check=False)
    if result.returncode:
        raise AssertionError(f'{command}:\n{result.stdout}')
    frames = [line.split()[1:3] for line in result.stdout.splitlines() if line.startswith('FRAME ')]
    assert len(frames) == 48, result.stdout
    wrap = [line for line in result.stdout.splitlines() if line.startswith('CHECK_WRAP ')]
    assert len(wrap) == 1, result.stdout
    return frames, wrap


if __name__ == '__main__':
    os.environ.update(ROS_LOCALHOST_ONLY='1', ROS_DOMAIN_ID='218')
    for dynamic, batch, no_rays in [(0, 1, 0), (1, 1, 0), (0, 2, 0), (0, 1, 1)]:
        serial = run(sys.argv[1], 1, dynamic, batch, no_rays)
        for threads in (2, 4):
            parallel = run(sys.argv[1], threads, dynamic, batch, no_rays)
            assert serial == parallel, (dynamic, batch, no_rays, threads,
                                        [(a, b) for a, b in zip(serial, parallel) if a != b][:3])
    print('PASS: full-state serial/2/4-thread parity, dynamic on/off, batches, sliding, no-ray, positive miss')
