#!/usr/bin/env bash
# Builds the Shanghai International Circuit, from the repository's root:
#   scripts/shanghai/v2/build_v2.sh [--lines] [--fast] [--draft] [--layout <key>] [--skip-roads] [--from-lines]
#     --lines: work out the racing lines; without them the builder's first guess stays, which the check's cars can't hold
#              at Turn 14, so the 3-car check is skipped too
#     --fast: skip the 3-car check
#     --draft: the quickest build to look at: like --fast, keeps the scenery files that are there and skips the pit-lane check
#     --layout <key>: another layout (v2/layouts.json, e.g. westlong) as its own track id; default: the Grand Prix circuit
#     --skip-roads: reuse out/roads2d.json and the heights (they are the same for every layout)
#     --from-lines: keep the built model; run only the racing lines (with --lines), turns / grid / pit lane and the checks
#   scripts/shanghai/v2/build_v2.sh --venue-split
#     after every layout is built: one shared model + one small file per layout (scripts/tracks/split-venue-model.mjs),
#     installed next to each layout, and the build's name in src/lib/venue-models.ts
set -euo pipefail
PY=${PYTHON:-python3}
V2=scripts/shanghai/v2
OUT=${V2_OUT:-$V2/out/model}
has() { case " $ARGS " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
ARGS="$*"

if [ "${1:-}" = "--venue-split" ]; then
  IDS=$($PY -c "import json; print(' '.join(['shanghai'] + [l['id'] for l in json.load(open('$V2/layouts.json'))['layouts'].values()]))")
  SPLIT=$(mktemp -d)
  node scripts/tracks/split-venue-model.mjs --venue shanghai --out "$SPLIT" --install public/tracks $IDS | tee "$SPLIT/log"
  ENTRY=$(grep '{ venue: "shanghai"' "$SPLIT/log" | sed 's/^ *//')
  $PY - "$ENTRY" <<'PY'
import re, sys

p = "src/lib/venue-models.ts"
s = open(p).read()
s = re.sub(r'\n  \{ venue: "shanghai".*', "", s)  # the previous build's line
s = s.replace("\n];\n\n/** A layout's two files", "\n  " + sys.argv[1] + "\n];\n\n/** A layout's two files", 1)
open(p, "w").write(s)
print("venue-models.ts:", sys.argv[1])
PY
  BUILD=$(echo "$ENTRY" | sed 's/.*build: "\([0-9a-f]*\)".*/\1/')
  for id in $IDS; do ls public/tracks/$id/*.layout.*.glb | grep -v "$BUILD" | xargs -r rm -v || true; done # the previous builds' files
  ls public/tracks/shanghai/shanghai.shared.*.glb | grep -v "$BUILD" | xargs -r rm -v || true
  $PY $V2/tidy_glb.py public/tracks/shanghai/shanghai.shared.*.glb $(for id in $IDS; do ls public/tracks/$id/*.layout.*.glb; done)
  for id in $IDS; do npx tsx scripts/verify/verify-pit-lanes.ts $id >/dev/null || exit 1; done
  echo "pit lanes OK on the split"
  rm -rf "$SPLIT" /tmp/glb-geometry-*.glb
  exit 0
fi

export PYTHONUNBUFFERED=1
T0=$SECONDS
took() { echo "-- $1: $((SECONDS - T0)) s"; T0=$SECONDS; }
LAYOUT=""
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  if [ "${args[$i]}" = "--layout" ]; then LAYOUT="${args[$((i + 1))]}"; fi
done
if [ -n "$LAYOUT" ]; then
  ID=$($PY -c "import json,sys; print(json.load(open('$V2/layouts.json'))['layouts'][sys.argv[1]]['id'])" "$LAYOUT")
else
  ID=shanghai
fi
export LAYOUT
echo "== building $ID${LAYOUT:+ (layout $LAYOUT)}"

if ! has --skip-roads && ! has --from-lines; then
  R2=$V2/out/roads2d.json
  if [ -f $R2 ]; then cp -p $R2 $R2.before; fi
  $PY $V2/roads2d.py
  if [ -f $R2.before ]; then # the same roads keep their date: the heights made from them stay good
    if cmp -s $R2 $R2.before; then touch -r $R2.before $R2; fi
    rm -f $R2.before
  fi
  took roads
  (cd $V2 && { $PY heights_fresh.py || $PY heights.py; })
  took heights
fi

if ! has --from-lines; then
  # a new model makes the venue split stale: the game loads the full models until --venue-split runs again
  $PY - <<'PY'
import re

p = "src/lib/venue-models.ts"
s = open(p).read()
t = re.sub(r'\n  \{ venue: "shanghai".*', "", s)
open(p, "w").write(t)
if t != s:
    print("venue split dropped: run build_v2.sh --venue-split after the layouts are built")
PY
  mkdir -p "$OUT"
  [ $V2/out/brand/lc_lockup_bandnavy.png -nt $V2/brand_kit.py ] || $PY $V2/brand_kit.py # the boards' artwork
  $PY $V2/build3d.py "$OUT/$ID.glb"
  took model
  $PY $V2/start_line.py $ID # a circuit that wasn't built here before: the racing line to start from
  $PY -P $V2/track_data_fast.py $ID --glb "$OUT/$ID.glb" --no-line-opt --no-compress
  took "track data"
  $PY $V2/physics_post.py public/tracks/$ID/$ID.glb # our tagged surfaces are the physics: drop the builder's lap bands
  $PY $V2/slim.py public/tracks/$ID/$ID.glb         # no numbers nobody reads (under 30 MB)
  took physics
  node scripts/tracks/compress-track-glb.mjs public/tracks/$ID/$ID.glb
  $PY $V2/tidy_glb.py public/tracks/$ID/$ID.glb
  took compress
  mkdir -p public/tracks/$ID/scenery
fi

if has --lines; then
  # --margin -30: the planner reads walls without their height, so the tunnel's walls under the start straight would count as
  # walls on the road; the test laps still count every hit. The optimiser exits 1 when it finds no quicker clean line (it keeps
  # the current one): not a failure of the build.
  line() { npx tsx scripts/ai/optimize-lines.ts --track $ID --margin -30 --jobs ${LINE_JOBS:-4} --write "$@" || echo "racing line ($*): kept the current one"; }
  line --car f1
  line --car gt3
  if [ $ID = shanghai_west_short ]; then line --car f1 --edge 0.8 --replace; fi # its tight corners: a line further from the edges
  # line_fixes.json: stretches of those lines that V4's driver can't follow, smoothed; --lock keeps them as they come
  $PY $V2/line_fixes.py $ID $V2/out/$ID.f1.json $V2/out/$ID.gt3.json
  for l in f1 gt3; do
    if [ -f $V2/out/$ID.$l.json ]; then line --car $l --no-mintime --seed $V2/out/$ID.$l.json --lock 0:99999; fi
  done
  took lines
fi

SC=public/tracks/$ID/scenery
if has --draft && ls $SC/{buildings,backdrop,trees,props}.glb >/dev/null 2>&1; then
  echo "draft: scenery kept as it was"
else
  # one after another: side by side they run a PC out of memory
  for m in buildings backdrop trees props; do
    (cd $V2 && $PY $m.py ../../../$SC/$m.glb ../../../public/tracks/$ID/track_data.json)
  done
  node $V2/pack_scenery.mjs $SC/{buildings,backdrop}.glb
  $PY $V2/tidy_glb.py $SC/{buildings,backdrop,trees}.glb
  node $V2/pack_trees.mjs $SC/trees.glb
  took scenery
fi

cp $V2/TRACK_LICENSE.md public/tracks/$ID/LICENSE.md
$PY $V2/track_data_post.py $ID # turns, sectors, painted grid, pit lane
if has --fast || has --draft; then
  echo "3-car check skipped (--fast)"
elif ! grep -q physicsAiLapS public/tracks/$ID/track_data.json; then
  echo "3-car check skipped: no racing lines yet (add --lines)"
else
  npx tsx scripts/tracks/verify-tracks.ts $ID
fi
if ! has --draft; then npx tsx scripts/verify/verify-pit-lanes.ts $ID; fi
took checks
rm -f /tmp/glb-geometry-*.glb # the repository's decode cache, 130 MB a build
