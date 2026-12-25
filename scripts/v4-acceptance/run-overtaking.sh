#!/bin/zsh
# The overtaking runs for V4's "real overtaking" bar: each circuit's weekly race on fixed seeds, on one physics, the diag
# probe (diag.js) logging the field's order; then cleanpass.py splits the passes. See README.md.
#
#   BASE=http://localhost:3091 OUT=<dir> DRIVER=<dir with rp3.mjs> PHYS=ts|v4 \
#   CIRCUITS="spielberg okayama" SEEDS="1001 1002" SLOT=1997358 [CAR=amg-gt3] [LAPS=4] [LOAD_MAX=8] \
#   scripts/v4-acceptance/run-overtaking.sh
#
# PHYS=ts runs the TS field on the page (&sim=main, where diag.js reads it); PHYS=v4 the V4 field (?sim=v4&v4field=1).
# Each run waits for the 5-minute load average to fall under LOAD_MAX and runs niced.
set -u
: "${BASE:?}" "${OUT:?}" "${DRIVER:?}" "${PHYS:?}" "${CIRCUITS:?}" "${SEEDS:?}" "${SLOT:?}"
CAR=${CAR:-amg-gt3}
LAPS=${LAPS:-4}
LOAD_MAX=${LOAD_MAX:-8}
HERE=${0:A:h}
mkdir -p "$OUT"
cp "$HERE/diag.js" "$DRIVER/diag.js"
gate() { while true; do l=$(sysctl -n vm.loadavg | awk '{print $2}'); (( l < LOAD_MAX )) && break; sleep 30; done; }
extra="&aiseed=%s"
[[ $PHYS == ts ]] && extra="$extra&sim=main"
for c in ${=CIRCUITS}; do
  for s in ${=SEEDS}; do
    tag="$PHYS-$c-$s"
    gate
    echo "== $tag $(date +%T) $(uptime | sed 's/.*load/load/')" >> "$OUT/runs.log"
    (cd "$DRIVER" && nice -n 10 env DIAG=1 GHOST=1 CAREER=1 WEEKLY=1 TO_FLAG=1 EVERY=15000 OPP=9 VMAX=110 \
      PAIR="$c:$CAR" LAPS="$LAPS" SLOT="$SLOT" EXTRA="$(printf "$extra" "$s")" \
      node rp3.mjs "$BASE" "$CAR" "$c" 1800 "$OUT/$tag.json" "$PHYS" > "$OUT/$tag.log" 2>&1)
    echo "$tag exit $? end $(date +%T)" >> "$OUT/runs.log"
  done
done
python3 -I "$HERE/cleanpass.py" "$OUT"/*-diag.json | tee "$OUT/passes.txt"
