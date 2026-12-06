# LC-GT3

LibreCorsa's own GT3 car: an original design that is not modelled on, and carries no branding from, any real car.

| | |
|---|---|
| Class | GT3 (FIA Appendix J, Art. 257A and the GT3 homologation regulations) |
| Layout | Front-mid engine (behind the front axle line), rear-wheel drive, rear transaxle |
| Engine | 5.4 L naturally aspirated flat-plane V8, dry sump, 8000 rpm limiter |
| Power | ≈ 408 kW (547 hp) at the crank on the BoP restrictors; 354 kW (475 hp) at the driveshafts under the BoP cap |
| Gearbox | Six-speed sequential, paddle shift; sprint and low-drag ratio sets |
| Weight | 1365 kg with driver, no fuel (the endurance BoP weight); 47.5 % front |
| Wheelbase / track | 2.70 m / 1.76 m front, 1.735 m rear |
| Wheels and tyres | 18 in centre-lock; GT3 slicks 315 front, 325 rear |
| Electronics | 12-position ABS, traction control on engine output (three dials); no stability control |

Physics: `src/lib/sim/gt3/LcGt3Config.ts`, `src/lib/sim/gt3/LcGt3Sim.ts`. Body: `scripts/cars/build_lc_gt3_v2.py` (on
`scripts/cars/build_lc_gt3_body.py`'s parts, cockpit and rig).
The car is in the registry as a preview (`preview: true`, reached by `?car=lc-gt3`) until its liveries are in.

## What the GT3 rules fix, and how the car meets them

Art. 257A governs how a homologated GT3 car is raced and checked; its numeric limits that bear on a simulated car:

- **Minimum weight and power are set by the balance of performance** (Art. 201, Art. 005): the LC-GT3 runs the same
  1365 kg and 354 kW driveshaft cap as the game's other GT3s.
- **Naturally aspirated engines pass the air-box depression test** (Art. 313.3): the engine is NA, with a sealed
  air box fed from the bonnet.
- **Stability control is forbidden; traction control may act on engine output only** (Art. 505): the car has ABS and
  an engine-side TC, no ESC.
- **Complete wheels at most 14 in wide and 28 in in diameter** (Art. 901): 18 in rims on 315/325 slicks
  (≈ 27 in diameter).
- **Ground clearance at least 50 mm** at any time (Art. 1200.1): static ride heights 55 mm front, 70 mm rear.
- **The wheel above the hub centreline must not be visible in plan or front view** (Art. 1102.1): the arches cover
  it but for the tyres' outer shoulders, which stand up to 3 cm proud of them from above (open: the 1.76 m track puts
  the tyres' outer faces at 1.04 m a side, past the 1.02 m arches; narrowing the track to ≈ 1.70 m would clear it).
- **Rain light within 10 cm of the centreline, at least 35 cm above the reference plane and 45 cm behind the rear wheel
  centreline** (Art. 503.3.c): on the centre line under the tail lozenge, 0.45 m up and 0.55 m behind the rear axle.
  The headlamps sit behind the grille's mesh at the ends of its light ring, with no extra lamps (Art. 503.1).
- **Side exhausts** may have bodywork protection up to 370 mm rearward (Art. 314); the noise limit is 110 dB(A).
- **Refuelling filler at least 300 mm behind the rearmost exhaust exit** (Art. 401): the quick-fill coupling sits in
  the right rear quarter, 0.42 m behind the side exits.
- **Overall width at most 2.05 m** without the mirrors: 2.04 m over the arches, and the dive planes and sills stay
  inside it.

Source: FIA Appendix J, Art. 257A, 2026 edition (WMSC 23.06.2026),
<https://api.fia.com/system/files/documents/257a_2026_wmsc_2026.06.23_lg-mr.pdf>.

## Balance-of-performance check

`npx tsx scripts/physics/lc-gt3-straight.ts` (flat pad, auto gearbox, GT3 aids):

| Car | 0–100 km/h | 0–200 km/h | Standing km | Top speed |
|---|---|---|---|---|
| Mercedes-AMG GT3 | 3.82 s | 10.44 s | 20.61 s @ 256 km/h | 282 km/h |
| BMW M6 GT3 | 3.65 s | 10.13 s | 20.48 s @ 254 km/h | 275 km/h |
| LC-GT3 | 3.95 s | 10.46 s | 20.69 s @ 257 km/h | 283 km/h |

Cornering, braking and traction against speed (`scripts/ai/measure-ggv.ts --car lc-gt3`) are within ≈ 2 % of the
AMG's: its rearward weight and longer wheelbase corner a little better, and it brakes and pulls as the AMG does.

## Body

The body is concept 03 (`docs/cars/lc-gt3/concepts/03-front.png`, `03-rear.png`) built to match the two images:
`scripts/cars/build_lc_gt3_v2.py` makes the shell, its graphics and its aero parts from what was measured off the
concept, and takes the wheels, cockpit, rig and export from `scripts/cars/build_lc_gt3_body.py`.

```
pip install bpy        # or inside Blender (exec the file with sys.argv set), as it was built on a desktop
python3 scripts/cars/build_lc_gt3_v2.py --compare artifacts/lc-gt3/compare.png --renders artifacts/lc-gt3/renders
```

writes `public/cars/lc-gt3/model/lc-gt3.glb` (hosted like every car's files: `npm run upload-hosted`); `--compare`
puts the concept beside renders through its matched cameras, `--renders` adds studio stills (`--gpu` renders with
OptiX).

![The concept (left) beside the model through the same cameras (right)](lc-gt3/renders/v2-compare.jpg)
![Front three-quarter](lc-gt3/renders/front34.jpg)
![Rear three-quarter](lc-gt3/renders/rear34.jpg)

- **Matched cameras** (`lc_gt3_v2/cameras.json`): each concept image's camera solved from its wheels (wheel centres and
  tyre tops and bottoms on the 2.70 m wheelbase), so the model can be laid over the images.
- **Shell** (`lc_gt3_v2/lc_gt3_shell.py`, `lines.json`): sections lofted along the car from fitted side, top and plan
  lines; the lines were fitted until the shell's silhouette through the matched cameras covered the concept's (97 % and
  98 % overlap, front and rear), then smoothed. A few sculpt passes add the door scallop, the sill and the bonnet bulge.
- **From the images**: the grille and tail light rings, the bonnet vents, the windows and the dark panels are traced
  on the concept and cast through its cameras onto the shell (`rings.json`, `vent_loops.json`, `windows.json`,
  `dark_loops.json`).
- **Graphics** (`lc_gt3_v2/lc_gt3_regions.py`): the teal (nose and bonnet edges, the shoulder line round the quarter
  glass and over the haunch, the L low on the doors, the tail's surround) and the carbon under the grille are regions
  drawn on the body: closed loops of points placed from the side, above, the front or behind, traced over the concept's
  teal cast onto the body, cut into the shell and filled.
- **Parts** (`lc_gt3_v2/lc_gt3_v2.py`): a splitter following the bumper's plan with strakes and fences, dive planes,
  carbon sills, the diffuser, the single-element wing on two swan necks, teal mirrors, side exhausts ahead of the rear
  wheels, the quick-fill coupling and the rain light.
- **Cockpit and rig** as before: left-hand drive, the game's ported-car layout (`CAR`, `BODY`, `STEER`, `WHEEL_xx` with
  `_RIM` and `_TYRE`, `HUB_xx`). About 75 000 triangles; the materials' names give the game's shaders.

Still short of the concept: its wheels are dished black discs (the model's are five-spoke), its grille corners carry
separate intakes with louvres where the model has plain dark recesses, and its bonnet vents have slats.

## Sound

The engine is simulated, not recorded: `scripts/audio/engine-sim/lc_gt3_v8.mr` defines the car's own 5.4 L flat-plane
V8 for [Engine Simulator](https://github.com/ange-yaghi/engine-sim) (AngeTheGreat, MIT), and
[engine-sim-unity-audio](https://github.com/Vangardo/engine-sim-unity-audio) (MIT, Windows) holds it on the
dynamometer at each rpm and throttle and writes seamless loops. `scripts/audio/import_engine_sim_bank.py` turns those
into the game's bank: the full-load loops are the `on` layer, closed throttle the `off` layer, the recording is the
outside view and the cockpit view is it through the cabin's filter; transaxle whine and shift and pop one-shots are
added. Like every car's files the bank is hosted, not committed (`public/cars/` is ignored).

1. In engine-sim-unity-audio: copy `lc_gt3_v8.mr` into `Presets/` and add to `engine-banks.json`:
   `{ "moduleId": "lc-gt3", "displayName": "LC-GT3 5.4 V8", "preset": "Presets/lc_gt3_v8.mr", "entry": "lc_gt3_v8",
   "idleRpm": 1900, "rpms": [1900, 3000, 4000, 5000, 6000, 7000, 8000] }`, then `.\Build-Generator.ps1` and
   `.\Generate-All.ps1`.
2. `python3 -P scripts/audio/import_engine_sim_bank.py <GeneratedBanks>/lc-gt3 --preview <dir>`
3. With a driving recording of the sim along `scripts/audio/engine-sim/lc-gt3-drive.csv`
   (`scripts/physics/lc-gt3-drive-trace.ts` writes it): `python3 -P scripts/audio/engine_sim_drive_tools.py shifts
   <drive.wav> <drive.csv> --bank public/cars/lc-gt3/audio` swaps in shift one-shots cut from it, and `... layers
   <drive.wav> <drive.csv> --bank ... --out <mix.wav>` previews the drive with the gear whine and final drive.
4. `npm run upload-hosted`

The transaxle is its own: each straight-cut pair whines at the engine's speed times its input gear's teeth (15, 18, 21,
23, 25, 27 for 1st to 6th: `gearWhine` in the manifest, which `src/lib/sim/lc26-audio.ts` plays), so every gear has
its own note that saws with the revs, and the 37:10 spiral-bevel final drive hums with the driveshafts.

`scripts/audio/synth_lc_gt3_bank.py` is a fully procedural fallback that needs no Windows tools.

## Platform

Tyres, damper and kinematic calibration, aero maps and the electronics tables start from the GT3 platform calibration
in `AmgGt3Config.ts`, which was fitted to reference GT3 telemetry and describes the class rather than that car's shape.
The LC-GT3's own values are its engine, gearing, weight distribution, wheelbase and tracks, CG height, inertia, roll
stiffness split, differential and brake balance.
