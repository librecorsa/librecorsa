#!/usr/bin/env bash
# The car check (crates/lc-ai/tests/car_check.rs): the physics checks every converted or re-calibrated car gets on V4.
# See docs/PORTING-CARS.md, "Checking a car's physics".
#
# usage: scripts/car-check.sh <car id | config.json> [--ref ref.json] [--circuit track_data.json lctg lctw]
#                             [--circuit-json circuit.json] [--line ro|roGt3] [--laps N] [--id car-id] [--json out.json]
#
# A car id is read from the exported fleet (target/lc-sim-oracle/fleet); a path is your own car's config, or an
# envelope {config, carId}. Exits non-zero when any check fails.
set -euo pipefail

if [ $# -lt 1 ]; then
  sed -n '4,9p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi
abspath() { case "$1" in /*) printf '%s' "$1" ;; *) printf '%s/%s' "$PWD" "$1" ;; esac; }

car="$1"
shift
[ -f "$car" ] && car="$(abspath "$car")"
export LC_CAR_CHECK="$car"
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) export LC_CAR_CHECK_REF="$(abspath "$2")"; shift 2 ;;
    --circuit) export LC_CAR_CHECK_CIRCUIT="$(abspath "$2"),$(abspath "$3"),$(abspath "$4")"; shift 4 ;;
    --circuit-json) export LC_CAR_CHECK_CIRCUIT_JSON="$(abspath "$2")"; shift 2 ;;
    --line) export LC_CAR_CHECK_LINE="$2"; shift 2 ;;
    --laps) export LC_CAR_CHECK_LAPS="$2"; shift 2 ;;
    --id) export LC_CAR_CHECK_ID="$2"; shift 2 ;;
    --json) export LC_CAR_CHECK_JSON="$(abspath "$2")"; shift 2 ;;
    *) echo "car-check: unknown option $1" >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")/.."
exec cargo test -p lc-ai --release --test car_check -- --ignored --nocapture --test-threads 1 car_check
