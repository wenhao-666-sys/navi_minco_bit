#!/usr/bin/env bash
set -euo pipefail
# Preferred real-robot baseline. Do not source the dynamic-development workspace.
stable_launch=/home/robomaster/2027-sentry-navi_baseline_2314d3e/scripts/start_real_baseline.bash
if [[ ! -f "$stable_launch" ]]; then
  echo "Stable baseline launch is missing: $stable_launch" >&2
  exit 1
fi
exec bash "$stable_launch" "$@"
