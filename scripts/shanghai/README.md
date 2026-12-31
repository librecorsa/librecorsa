# Shanghai International Circuit (procedural)

Builds the Shanghai International Circuit and its eight other layouts into `public/tracks/shanghai*/` with Python and a
few Node scripts. The input is in this folder (38 MB): nothing is downloaded, and nothing comes from a game or a mod.
Sources and licences: *Shanghai International Circuit* in [`CREDITS.md`](../../CREDITS.md).

## Build

From the repository's root, after `npm ci`:

```bash
python3 -m venv scripts/shanghai/.cache/venv && . scripts/shanghai/.cache/venv/bin/activate
pip install -r scripts/shanghai/requirements.txt

scripts/shanghai/v2/build_v2.sh --lines                              # the Grand Prix circuit, with its racing lines
for k in westlong moto_westlong west_short intermediate moto_gp east1 east2 east3; do
  scripts/shanghai/v2/build_v2.sh --layout $k --skip-roads --lines   # the other layouts
done
scripts/shanghai/v2/build_v2.sh --venue-split                        # one shared model + a small file per layout
```

- Build the Grand Prix circuit first: the layouts reuse its roads and heights (`--skip-roads`).
- `--lines` works out the racing lines with the repository's optimiser (it needs [`uv`](https://docs.astral.sh/uv/)). It
  is the slow part, but the circuit needs it: the builder's first guess is too wide for the AI cars at Turn 14. Without it
  the three-car check is skipped. `--from-lines --lines` runs only the lines and the checks on a model that is already
  built.
- `--fast` always skips the three-car check (`verify-tracks.ts`).
- One build needs up to 5 GB of memory: run them one after another. What didn't change since the last build is taken from
  `~/.cache/librecorsa-shanghai` (`V2_MEMO=0` switches that off).
- `--venue-split` writes the build's name into `src/lib/venue-models.ts`. Building any layout again takes it out, and
  the game loads the full models until the next split.
- `PYTHON=/path/to/python` picks another Python.
- To list the circuits in a local copy, put their ids in `.env.local`:
  `NEXT_PUBLIC_LOCAL_TRACK_IDS=shanghai,shanghai_westlong,…` (see `src/lib/hosted-content.ts`).

## What is where

`v2/` is the generator; everything it writes besides the circuits goes to `v2/out/` (ignored by git).

| File | What it holds |
| :--- | :--- |
| `v2/roads.json` | every road: the lap, the layouts' links, the pit lane, the service roads |
| `v2/layouts.json`, `layout_local.json` | the eight other layouts, and the ground that differs between them |
| `v2/ground_final.json.gz` | the ground: every lawn, gravel trap, run-off, yard and lake as a finished drawing |
| `v2/ground.json` | the bands and lanes along the lap that walls, humps and marshal posts are set out from |
| `v2/mounds.json`, `lowland.json`, `bankfoot.json`, `inner.json` | the banks and the lower land: crests, feet, slopes |
| `v2/kerbs.json`, `kerbs_extra.json` | kerbs of the lap, and of the layouts' own roads |
| `v2/barriers.json` | walls, fences, tyre and TecPro barriers |
| `v2/start_lines.json` | the racing line East Handling 1 starts from: the builder's first guess is too rough there |
| `v2/line_fixes.json` | stretches of the racing lines that `line_fixes.py` smooths, because the AI drivers ran wide there |
| `v2/lines.json`, `bank.json` | road markings; the road's sideways tilt |
| `v2/brand_words.json`, `brand_zh_outline.json` | the wording on the boards, and the circuit's Chinese name as outlines |
| `v2/parts/` | finished pictures and small models the build uses as they are |
| `data/` | measurements and map data (each file's `about` says where it comes from) |

The main steps, in the order `build_v2.sh` runs them:

1. `roads2d.py`, `heights.py`: the road network as flat shapes, then a height for every road and the ground beside it.
2. `build3d.py`: the 3D model (roads, ground, kerbs, walls, boards, gantries, colliders), then the repository's own
   `scripts/tracks/build_blender_track.py`.
3. `physics_post.py`, `slim.py`, `compress-track-glb.mjs`, `tidy_glb.py`: the surfaces the cars drive on, then packing.
4. `buildings.py`, `backdrop.py`, `trees.py`: the scenery files.
5. `track_data_post.py`: turns, sectors, grid and pit lane; then the repository's checks.

Positions along the lap (`s`) are metres from the start line. They are fixed labels (`data/gp_s.json`), so correcting
the road's shape in one corner doesn't move what stands further round.

**The ground is a drawing.** `build3d.py` uses the shapes in `ground_final.json.gz` exactly as they are (outer ring and holes,
in metres, one list per surface). They were set out as straights, arcs and even strips with tools that aren't in the
repository. To change a place, edit its rings there; roads, kerbs and lines are cut out of it on every build.

## Where the measurements come from

- **The lap:** the centre line and widths began as TUM's `Shanghai.csv`; every edge was then measured again on satellite
  pictures. The built lap is 5,460.3 m; the official length is 5,451 m.
- **Heights:** the median car height in public timing data (OpenF1) of 60 qualifying laps, 7.1 m from lowest to highest
  (published: 7.4 m). The road's sideways tilt in T13 was worked out from onboard video.
- **Other layouts and service roads:** OpenStreetMap's lines, drawn again as straights and arcs, with widths measured on
  satellite pictures.
- **Kerbs, run-offs, walls, boards, gantries, stands:** set out by hand from public photos and videos of the 2024 and 2026 race
  weekends (track walk, onboards, helicopter shots) and distances read off satellite pictures. Colours follow 2024.
- **Turns, sectors, grid, pit lane, marshal posts:** the FIA's published 2026 event documents.
- **Buildings, water, rail, power lines, tree rows:** OpenStreetMap. Where trees grow further out: ESA WorldCover.

The satellite pictures were Google's 2025 imagery and Planet's SkySat. They were used to read off distances; nothing was traced.
None of the pictures, videos or documents is in this folder, only numbers.
Codes such as `pe_041` or `walk 482 s` in the comments are the frame or the moment a number was read from.

## Making the parts again

The build doesn't need this. `v2/parts/` was made by the scripts below from CC0 scans, which aren't in the repository.
Put the 2K JPG downloads in `v2/out/scans/polyhaven/<name>/` and `v2/out/scans/ambientcg/<name>/` (or point
`SHANGHAI_SCANS` at another folder with those two in it).

| Part | Script |
| :--- | :--- |
| `parts/ground/` | `ground_tex.py`, `yard_tile.py`, `runway_tile.py`, `paver_tile.py`, `slab_tile.py`, `rubble_tile.py`; the kerbs: `kerb_texture.py`, from the 4K scan |
| `parts/kit_tex/` | `kit_tex.py` |
| `parts/kit_modules/` | `kit_modules.py`, run in Blender 4.5 |
| `parts/shade.npz` | `shade.py`, after a build (needs `pip install embreex`) |

## Licence

The circuit, its data in this folder and the pictures the scripts draw: CC BY-NC-SA 4.0
([`v2/TRACK_LICENSE.md`](v2/TRACK_LICENSE.md)). The code: the repository's own licence.
