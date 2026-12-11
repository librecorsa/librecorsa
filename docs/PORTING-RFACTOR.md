# Porting a circuit from an rFactor mod

`scripts/tracks/extract_rf1_track.py` converts an rFactor 1 circuit mod into an uncompressed `.glb` and settings `.json`, which `scripts/tracks/build_blender_track.py` builds into a playable circuit using the pipeline in [Porting circuits](PORTING-TRACKS.md).

Valencia Street Circuit (`valencia`) was the first circuit ported this way, from gonzaluigi's [Valencia Street Circuit Revival](https://www.overtake.gg/downloads/valencia-street-circuit-revival.60374/) mod (used with permission), and serves as the worked example below.

## What the converter reads

rFactor 1 circuits use ISI's gMotor 2 format. `extract_rf1_track.py` reads the loose files in a layout folder and translates them into the named surface meshes and helper splines expected by `build_blender_track.py` (see the module docstring in [`scripts/tracks/extract_rf1_track.py`](../scripts/tracks/extract_rf1_track.py) for binary layout details):

- **Scene file (`<layout>.scn`):** Lists each mesh instance and its flags. `HATTarget` marks surfaces the tyres stand on, `CollTarget` marks geometry a car can hit, `Moveable` marks objects that can be knocked over (such as trackside signs), and `Render=False` marks invisible posts and rFactor trigger gates (`xfinish`, `xsector*`, `xpitin`, `xpitout`), which are skipped.
- **Meshes (`.gmt`):** Loose mesh files holding vertex positions, normals, vertex colours, UVs, triangle indices, and materials with their diffuse texture names and alpha-test or double-sided flags. rFactor is left-handed while glTF is right-handed, so every position, normal, and waypoint is mirrored in `z` while keeping triangle winding intact.
- **Waypoints (`<layout>.aiw`):** Provides the lap path (`wp_branchID` 0), the pit lane path (`wp_branchID` 1), track widths and perpendicular vectors used to move the lap waypoints onto the middle of the road (`Track_Centreline`), the starting grid positions in `[GRID]`, and each team's pit stall (`PitPos`) in `[PITS]`.
- **Textures (`.dds`, `.png`, `.tga`, `.jpg`, `.bmp`):** Looked up by filename (without extension) inside the layout folder. Tiny or uniform maps (such as rFactor's flat colour textures) become plain material colours instead of image files.
- **Track info (`<layout>.gdb`):** Not read by the extractor, but useful to check manually for venue metadata and the pit lane speed limit (`RacePitKPH` or `NormalPitKPH`).
- **`.mas` archives:** Not read by the extractor. Release mods normally ship the same `.gmt` and texture files loose in the layout folder, and LibreCorsa supplies its own sky. A mod that ships only `.mas` archives is unpacked first with `scripts/tracks/unpack_rf1_mas.py` (see [Common issues](#common-issues)).

## Prerequisites

- Everything listed in [Porting circuits](PORTING-TRACKS.md#prerequisites): **Node.js** with `npm install` completed (for the racing-line optimiser, verification scripts, and meshopt compression) and **[uv](https://docs.astral.sh/uv/)**, which runs **Python 3.14** with the packages pinned in `scripts/tracks/requirements.txt`.
- The mod's venue folder containing the layout subfolder with loose `.scn`, `.aiw`, `.gdb`, `.gmt`, and texture files. You do not need rFactor installed.

## Step by step

### 1. Find the layout folder

Find the mod's venue folder (the directory under `GameData/Locations/<venue>/` in rFactor) and the layout subfolder holding `<layout>.scn`, `<layout>.aiw`, `<layout>.gdb`, and loose `.gmt` and `.dds` files.

For Valencia, the venue folder was `~/Downloads/ValenciaF1` and the layout folder was `2025`, containing `2025.scn`, `2025.aiw`, `2025.gdb`, and the loose meshes and textures.

### 2. Add an `RF1_TRACKS` entry

Open `scripts/tracks/extract_rf1_track.py` and add an entry to `RF1_TRACKS` modelled on `valencia`:

- `folder`: Venue folder name (for reference).
- `layout`: Layout subfolder name, matching the stem of `<layout>.scn` and `<layout>.aiw`.
- `roles`: Ordered list of `(role, regex)` pairs classifying diffuse texture names (see [Surface roles and texture rules](#surface-roles-and-texture-rules)).
- `startLineTexture` (optional): Upper-cased texture stem of the painted start/finish line when you want `Track_Start` snapped to the painted line instead of the first waypoint.
- `pitOffLapRoad` (optional): Set to `True` when the AIW's pit path crosses the racing surface on its way to the pit lane. Road faces within the lap's own road (half the lap waypoints' widths either side of the centreline) then stay `Road` instead of being split off into `PitLane` (see [Common issues](#common-issues)).
- `offLapRunoff` (optional): A regex of upper-cased texture stems. Road faces of those maps outside the lap's own road (by the AIW's widths, as for `pitOffLapRoad`) become paved `Runoff`: still drivable, but no longer the road the edges and racing line are built from (see [Common issues](#common-issues)).
- `settings`: Metadata object written to `<id>.json` (`name`, `layout`, `country`, `city`, `type`, `baseAltitudeM`, `pitboxes`, `description`, and `credit`, plus any builder overrides).

### 3. Run the extractor

```bash
uv run --python 3.14 --no-project --with-requirements scripts/tracks/requirements.txt \
  python -P scripts/tracks/extract_rf1_track.py valencia --src ~/Downloads/ValenciaF1 --out-dir <dir>
```

This writes `<dir>/valencia.glb` and `<dir>/valencia.json`. Check the printed face counts by role and any missing mesh or texture messages before building.

### 4. Run the circuit builder

```bash
uv run --python 3.14 --no-project --with-requirements scripts/tracks/requirements.txt \
  python -P scripts/tracks/build_blender_track.py valencia --glb <dir>/valencia.glb
```

The builder loads `<dir>/valencia.json` alongside the GLB, writes `public/tracks/valencia/track_data.json` and `public/tracks/valencia/valencia.glb`, registers the circuit in `public/tracks/index.json`, optimises the F1 and GT3 racing lines, and meshopt-compresses the GLB. See [Running the Blender builder](PORTING-TRACKS.md#running-the-blender-builder) for flags (`--no-line-opt`, `--no-glb`, `--no-compress`, `--no-register`).

### 5. Verify and list it locally

```bash
npx tsx scripts/tracks/verify-tracks.ts valencia
NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-pit-lanes.ts valencia
NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-pit-guide.ts valencia
NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-ai-pit-stops.ts --track valencia
npm run home-outlines
```

See [Verification and compression](PORTING-TRACKS.md#verification-and-compression) for checking colliders in the browser with `?colliders=1`, and [Listing the circuit in a local clone](PORTING-TRACKS.md#listing-the-circuit-in-a-local-clone) for showing the circuit in a local build without committing local-only `index.json` entries.

## Surface roles and texture rules

Start by listing the texture filenames in the layout folder to see how the mod names its road, kerb, run-off, pit lane, grass, gravel, and painted markings.

For each material, `extract_rf1_track.py` upper-cases the first (diffuse) texture's stem without its extension and matches it against `roles` in order. The first match wins; unmatched textures fall back to `paint`.

- **`skip`:** Drops faces completely (for example, lit start-light lenses that should not stay permanently glowing).
- **`pit`, `kerb`, `road`, `runoff`, `grass`, `gravel`:** Drivable surface roles. Gently sloped upward-facing triangles (`|normal y| > 0.5`) on `HATTarget` meshes are emitted as `PitLane`, `Kerb`, `Road`, `Runoff`, `Grass`, or `Gravel` meshes for `build_blender_track.py`.
- **`paint`:** Non-drivable textures on `HATTarget` meshes (painted lines, logos, kerbing details). Drawn with a `depthOffset` so they do not Z-fight with the asphalt underneath. Flat `paint` faces beside the lap (at least `5.5 m` from the lap centreline) are emitted as `Runoff` with `depthOffset`, because in rFactor mods they are often pieces of the ground mesh itself rather than overlays.
- **Walls and scenery:** Steep faces of non-drivable, non-`Moveable` `CollTarget` or `HATTarget` meshes near driven ground and taller than `0.15 m` become `Wall`. Everything else becomes `Scenery`, merged by texture.

Valencia's role table in `scripts/tracks/extract_rf1_track.py` shows the pattern:

```python
VALENCIA_ROLES = [
    ('skip', r'^(RD|GRN)GLOW\d*$'),
    ('pit', r'PITLANE'),
    ('kerb', r'RIPPLE|^RMBL'),
    ('road', r'^PISTA_VALENCIA(_PARRILLA|_META|_SOLALINEA)?$'),
    ('runoff', r'^ASFALTO'),
    ('grass', r'GRASS'),
    ('gravel', r'SAND|GRAVEL'),
    ('paint', r''),
]
```

## Pit lane and pit limit

The extractor chains the AIW branch 1 waypoints (`wp_branchID` 1) into `Track_PitLane`. It applies light smoothing first (`PIT_SMOOTH_WAYPOINTS`) so metre-scale jogs in the AI waypoints do not create kinks in the player's pit guide line (on Valencia, the smoothed path stays within `1.6 m` of the raw waypoints). The builder then thins the lane to points at most `3 m` apart within `5 cm` of the smoothed path. Because rFactor mods often pave most of the pit lane with the main road texture, the extractor also splits any `road`-textured faces within `7 m` of the pit lane path (and at least `2 m` closer to the pit lane than to the lap centreline) into `PitLane`.

The pit speed limit comes from `RacePitKPH` or `NormalPitKPH` in `<layout>.gdb`, and the speed-limit zone runs between the `xpitin` and `xpitout` gates. Add both to `PIT_LIMIT_LINES` in `src/lib/sim/pit/pit-lane.ts` as `{ kmh, start: [x, z], end: [x, z] }` in track-frame coordinates.

Pit boxes come from the mod's own stalls: `PitPos` entries in `[PITS]` (one per team, where the car stops for service; `GarPos` is the garage bay behind it) are written to `<id>.json` as `pitBoxes`, and the builder places them along the pit lane facing down the lane. Teammates share a box, as in rFactor. Without `pitBoxes`, LibreCorsa lays out its own boxes along the lane.

Because `build_blender_track.py` centres the circuit when writing `track_data.json`, track-frame coordinates equal GLB-frame coordinates minus that centring offset. Read `start` and `end` back from the built `track_data.json` pit lane (or subtract the same offset) rather than copying raw GMT positions. Then run `NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-pit-lanes.ts <id>` to check the limit zone, pit boxes, and entry/exit colliders, `verify-pit-guide.ts` for the pit guide line, and `verify-ai-pit-stops.ts` for a race where every AI car pits.

## Starting grid and start line

Starting grid positions come from `[GRID]` in `<layout>.aiw`. The extractor mirrors each position into glTF space, aligns a box to the local lap direction, and writes the list to `<id>.json` as `gridBoxes` so `build_blender_track.py` places each car on its original grid slot.

`Track_Start` defaults to the first lap waypoint. If the painted finish line sits elsewhere on the lap, set `startLineTexture` in `RF1_TRACKS` to that texture's upper-cased stem (`'PISTA_VALENCIA_META'` on Valencia). The extractor locates `HATTarget` vertices using that texture and snaps `Track_Start` to the nearest point on the centreline.

## Common issues

These notes come from the Valencia port. For builder settings shared with Blender and Assetto Corsa ports (such as `depthOffset`, `crestMinRadiusM`, or `gridBoxes`), see [Common issues and fixes](PORTING-TRACKS.md#common-issues-and-fixes).

- **Grid doubled to 40 slots:** rFactor `.aiw` files contain `GridIndex` lines in both `[GRID]` and `[TELEPORT]`. Only `[GRID]` gives race starting positions; reading both doubled Valencia's 20-car grid to 40. The extractor reads `[GRID]` only.
- **Holes in the road on the grid or start line:** Many mods split the racing surface across separate textures for the grid, start line, and plain tarmac (`PISTA_VALENCIA_PARRILLA`, `PISTA_VALENCIA_META`, and `PISTA_VALENCIA_SOLALINEA` on Valencia). Leaving them in `paint` punches holes in the road collider, so include all of them in the `road` role regex.
- **Pit lane paved with the road texture:** On Valencia, the main racing-surface texture covers most of the pit lane. The extractor splits faces near AIW branch 1 waypoints off into `PitLane`; if `verify-pit-lanes.ts` still reports gaps, check that dedicated pit textures match `pit` and that the AIW branch 1 waypoints stay over the lane.
- **Holes in run-off under painted ground:** Flat painted ground on `HATTarget` meshes beside the lap (team markings, painted strips) replaces the ground mesh beneath it rather than floating above it. The extractor emits these faces as `Runoff` with `depthOffset` so they remain drivable without Z-fighting.
- **Kerb sides or signs turning into walls:** Only steep faces of non-drivable, non-`Moveable` `CollTarget` or `HATTarget` meshes that rise more than `0.15 m` count as `Wall`. That stops kerb sides and moveable signs from acting as solid barriers. If a real wall is missing, check its `CollTarget`, `HATTarget`, and `Moveable` flags in the `.scn`.
- **Timing gate offset from the painted finish line:** `Render=False` instances (`xfinish`, `xsector*`, `xpitin`, `xpitout`) are rFactor trigger gates and are not drawn. On Valencia, `xfinish` sat roughly `128 m` before the painted finish line, mid-grid; setting `startLineTexture` snapped the start/finish line to the paint.
- **Pit limit lines shifted from raw GMT coordinates:** `PIT_LIMIT_LINES` in `src/lib/sim/pit/pit-lane.ts` uses track-frame `x` and `z`, which is the GLB frame minus the builder's centring offset. Always read the zone ends back from the built `track_data.json` pit lane instead of raw GMT geometry.
- **The road narrows where the pit lane leaves it:** The pit-lane split takes `road` faces near the AIW's pit path, even where that path is still on the racing surface. On Daytona's tri-oval the AI's pit path leaves the lap from the outside wall and crosses the road for about 300 m, so a strip of the racing surface became `PitLane` and the built road shrank from 12.5 m to 8.9 m wide, which made the racing line brake on a flat-out bend. Set `pitOffLapRoad: True` in the circuit's entry to keep faces within the lap's own road (by the AIW's widths) as `Road`.
- **The racing line runs on an oval's apron or on paving beside the road:** The road is built from every `road` face, and an oval's flat apron below its banking has the same map as the banking, as do the oval's own turns and straights past a road course that uses part of it. On Daytona the built road took in the apron, and its racing line ran down there (2.8 km of the lap outside the AIW's corridor). In the infield, a lighter paving and an orange paved area beside the asphalt were `road` too, and the line crossed grass between them before the slow left-hander onto the banking. Set `offLapRunoff` to the maps that run on past the course (Daytona: `^ROAD_TARMAC|^ROAD_LIGHT$`): faces of those maps outside the AIW's lap corridor become paved run-off. Leave out an infield asphalt map whose edges the AIW's widths don't follow (Daytona's `ROAD1`: its corridor sits up to 4 m to one side of the drawn asphalt), and check side roads that join the course (`sideRoadWidths` in [PORTING-TRACKS.md](PORTING-TRACKS.md#common-issues-and-fixes)). The oval layout (`daytona_oval`) adds the infield's own asphalt and rough patches (`^ROAD1$|^ROAD_ROUGH$`): its lap is the banking, the tri-oval and the back straight, and every road map off it is paved run-off. Its inside edge is the painted double yellow line, not the AIW's widths (`edgeLines` in [PORTING-TRACKS.md](PORTING-TRACKS.md#common-issues-and-fixes)).
- **A road course's kerbs on another layout:** The scanned kerbs are the mod's kerb triangles within 5 m of the lap's edge. On Daytona's oval that took in the Bus Stop's rumble strip a few metres inside the back straight's edge, and made a road-course kerb off the oval's lap count as track. Set `scanKerbs: False` and `cornerKerbs: False` in its `settings` (corner kerbs are built whenever scanned ones are not): the strip is then paved run-off with the rest of the infield.
- **Elbow in the pit guide at pit entry:** Valencia's pit lane exits the lap on the outside of a hairpin, and the raw waypoints gave the guide line a 16–23 degree kink where it joined the lane (`verify-pit-guide.ts` allows up to 14). Smoothing by `1.5` waypoints on each side reduced it to 11.7 degrees. Increase `PIT_SMOOTH_WAYPOINTS` slightly for a tighter entry, and verify the lane stays on the paved pit road.
- **Mod ships only `.mas` archives:** `extract_rf1_track.py` does not read `.mas` files. Release mods normally ship the same files loose in the layout folder; if yours does not, unpack the venue's main archive with `python3 -I scripts/tracks/unpack_rf1_mas.py <venue>/<venue>.mas <dir>` and put its files beside the layout's `.scn`, `.aiw` and `.gdb` (symbolic links work). The sky archive (`<venue>SKY.mas`) is not needed. Daytona's mod ships everything in `Daytona.mas`.
- **Barriers on a banking taken for scenery:** A wall face is steep against the ground under it, not against the vertical, so a barrier standing on top of a 31° banking, which leans with it, still counts as a wall.
- **Grey patches on lights:** gMotor's animated materials (caution and start lights) are longer records than the GMT reader knows, so the materials after them in the same GMT read as noise. The extractor leaves those faces out and logs how many.
- **Flat mods and turn numbering:** The Valencia mod has no elevation, and automatic turn detection found `22` corners against the real `25`. When you have a reliable numbered corner map, use `turnMergeGapM`, `turnSplitAtM`, `notTurnsAtM`, or `turns_override` in the circuit's `settings` block to match the numbering.

## Licences and permission

I only ship a ported rFactor circuit in LibreCorsa with the modder's permission and credit (for Valencia, gonzaluigi and [Valencia Street Circuit Revival](https://www.overtake.gg/downloads/valencia-street-circuit-revival.60374/)). Anything converted without permission or a redistributable licence is strictly for local use on your own machine.

All rules in [Licences](PORTING-TRACKS.md#licences) also apply to rFactor ports.
