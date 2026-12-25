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
| Wheelbase / track | 2.70 m / 1.70 m front, 1.69 m rear |
| Wheels and tyres | 18 in centre-lock; GT3 slicks 315 front, 325 rear |
| Electronics | 12-position ABS, traction control on engine output (three dials); no stability control |

Physics: `src/lib/sim/gt3/LcGt3Config.ts`, `src/lib/sim/gt3/LcGt3Sim.ts`. Body: `scripts/cars/build_lc_gt3_v3.py`.
Liveries: `src/lib/cars/lc-gt3-skins.ts`. Its files are hosted in `public/cars/lc-gt3-r3/` (model, liveries, audio).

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
- **The wheel above the hub centreline must not be visible in plan or front view** (Art. 1102.1): the 1.70 m front
  and 1.69 m rear tracks put the tyres' outer faces at 1.0075 m a side on both axles, inside the body's 1.024 m
  half-width. The model is built on the same tracks (`TRACK` in `scripts/cars/lc_gt3_v3/game_file.py`).
- **Rain light within 10 cm of the centreline, at least 35 cm above the reference plane and 45 cm behind the rear wheel
  centreline** (Art. 503.3.c): on the centre line in the end of the crash structure, 0.46 m up and 0.80 m behind the
  rear axle. The headlamps are at the nose's corners, with no extra lamps (Art. 503.1).
- **Side exhausts** may have bodywork protection up to 370 mm rearward (Art. 314); the noise limit is 110 dB(A).
- **Refuelling filler at least 300 mm behind the rearmost exhaust exit** (Art. 401): the quick-fill couplings sit on
  the rear haunches, 0.54 m behind the side exits.
- **Overall width at most 2.05 m** without the mirrors: the body is 2.048 m wide.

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

## Class reference

The car's numbers were checked against the front-engined GT3s in Assetto Corsa (BMW Z4 GT3, Mercedes SLS AMG GT3,
Mercedes-AMG GT3, Nissan GT-R GT3 and a Lexus RC F GT3 mod) for where the class sits. Only their numbers were read;
nothing of theirs is used. Their files share much of one template (the same dampers, gear lists and brake torque), and
AC's units for the diff, the inertia box and the bars differ from this sim's, so they bound the class rather than set
values.

| | Reference range | LC-GT3 |
|---|---|---|
| Mass with driver, no fuel | 1305–1375 kg | 1365 kg |
| Front weight | 48–55.5 % | 47.5 % (front-mid V8 and rear transaxle, as the two Mercedes at 48 %) |
| Wheelbase | 2.51–2.78 m | 2.70 m |
| Track front / rear | 1.62–1.75 m / 1.64–1.72 m | 1.70 m / 1.69 m (was 1.76 / 1.735, wider than all five) |
| Tyres front / rear | 300–330 / 310–330 mm, 0.340–0.355 m radius, 18 in | 315 / 325 mm, 0.340 / 0.3525 m |
| Limiter | 7000–8750 rpm (the NA V8s: 7700 and 8750) | 8000 rpm |
| Engine + gearbox inertia | 0.130–0.135 + 0.018 kg·m² | 0.118 + 0.017 kg·m² (flat-plane crank) |
| Brake front share | 0.60–0.72 | 0.635 |
| Minimum ride height | 50–55 mm | 55 mm front, 70 mm rear static |

Narrowing the tracks cost under 0.5 % of steady lateral g (1.966 → 1.961 g at 162 km/h on the flat pad) and left the
understeer gradient unchanged (1.58 °/g), so the anti-roll bars were left as they were: rescaling them to hold each
axle's roll stiffness (front 71 → 88 kN/m, rear 37.5 → 46.6 kN/m) measured the same.

## Body

This is the car's third body. It keeps the design's marks (long bonnet, cabin well back, wide oval grille, slim lamps, a
ring of light round the mesh at the back) and is drawn as a current GT3 is made: from panels with shut lines, flanges
and fasteners, with air that comes in somewhere, goes through something and leaves somewhere. Everything is written as
code; nothing was taken from another model.

![Front three-quarter, in the game](lc-gt3/renders/front34.jpg)
![Rear three-quarter, in the game](lc-gt3/renders/rear34.jpg)
![Side, in the studio](lc-gt3/renders/side.jpg)
![The cabin through the open door, with the driver belted in](lc-gt3/renders/cockpit.jpg)
![Details: the engine bay, the empty seat, wheel and brake (in the studio), the driver's view](lc-gt3/renders/details.jpg)

### Building it

```
Blender -b --factory-startup --threads 2 --python scripts/cars/build_lc_gt3_v3.py -- --out car.glb
python3 scripts/cars/lc_gt3_v3/game_file.py car.glb lc-gt3.glb        # needs numpy and Pillow
node scripts/cars/compress-car-glb.mjs lc-gt3.glb
```

The first step takes 5 to 40 minutes, depending on what else the machine does. The last file goes to
`public/cars/lc-gt3-r3/model/lc-gt3.glb` (hosted like every car's files). `studio.py` renders a build through fixed cameras,
`check.py` measures it against the rules above, and `cabin_check.py` casts rays from the game's cockpit camera: no line of
sight may leave the cabin except through glass, and displays and shift lights have to show past the wheel. The model has
469 383 triangles and takes 8.9 MB; its limit is 470 000.

### How it's put together

The modules are in `scripts/cars/lc_gt3_v3/`; each says at its top what it makes.

- **Form** (`form.py`): the body is one solid written as a function, negative inside the car and positive outside, drawn
  in three views as height fields on a few stations, with blends whose radius is chosen place by place. A line is as crisp
  or as soft as it's asked to be, and the highlights run over it unbroken.
- **Panels** (`panels.py`, `skin.py`): a shut line is drawn once and both panels that meet there use it, so the gap is
  even all the way. Every panel has thickness, a rolled edge and a flange. Bonnet, doors, wiper and the parts that go
  with them are nodes of their own on their hinges; the controls Extra switch A and B (keys 1 and 2 by default) open and
  shut them with the car at rest.
- **Aero and openings** (`front.py`, `splitter.py`, `sides.py`, `tail.py`, `wing.py`, `diffuser.py`, `underbody.py`):
  splitter, dive planes, ducts, louvres, floor, diffuser and a wing on two swan necks.
- **Lamps** (`lamps.py`, `rear_lamp.py`): a light bar and three projectors behind a clear cover in front; at the back the
  ring, with brake blocks that glow a little with the lights on and seven times as brightly under braking.
- **Engine bay** (`bay_*.py`): the car's own V8, low and behind the front axle, its airbox, exhausts, coolers and ducts.
  The light that reaches each point is worked out once and stored in the model.
- **Wheels** (`wheels.py`, `tyres.py`, `brakes.py`): 18 inch forged centre-lock rims, slicks with sidewall lettering,
  ventilated discs and calipers.
- **Cabin** (`cabin_*.py`, `steering.py`, `screens.py`): cage, dash, switch panel, pedal box, nets, extinguisher, seat and
  belts. The steering wheel's display and the dash's are drawn live by the game
  (`src/lib/render/lc-gt3-displays.ts`): the wheel shows what the driver needs in the corner, the dash the car and the
  stint, and no number stands on both. Shift lights are single nodes in the model; `game_file.py` joins each row and gives
  every light a field on one small picture, where the game lights it by its own rule for the car's rev range
  (`src/lib/render/ported-wheel-dash.ts`).
- **Draw calls** (`game_file.py`): what never moves or opens by itself is joined by material, and the parts in one plain
  colour (trim, bare metal, rims, wheel nuts, calipers, cage) share one picture with a field for each colour and finish.
  The built model keeps its single parts and materials.
- **What nobody can see is left out** (`sight.py`): rays from everywhere around the car and from the driver's head find
  the triangles that never show.

**The seat's insert** (`cabin_seat.py`, `INSERT`) is a block of foam covered in cloth, moulded to the driver whom the game
seats in the player's car (`src/lib/render/shared-driver-hands.ts`), so that back and thighs rest on it within a few
millimetres. Its numbers were measured on that figure as it sits in this car: if the figure or its pose changes, they have
to be measured again. The same goes for the belts, which the model has twice: `BELTS_WORN`, pulled tight over the figure,
and `BELTS_LOOSE`, dropped in the empty seat. The game shows one of them (`src/lib/ported-car-model.ts`).

The scripts of the first two bodies (`build_lc_gt3_body.py`, `build_lc_gt3_v2.py`) and the drawings they followed
(`docs/cars/lc-gt3/concepts/`) are still there; nothing in the game uses them.

## Paint and liveries

The body has a paint map: every painted panel unfolded flat onto one square picture, to one scale (1 mm a pixel at 4096),
never mirrored (`paint_map.py`). A livery is a picture of its colours and one of its finish (lacquer in red, roughness in
green, metal in blue), and a line can run on over the shut lines. The game puts them on in
`src/lib/render/paint-map-livery.ts`: at 4096 for the player's car, 2048 for the others and 1024 where cars are kept light,
the finish at half of that.

![The paint map's checker on the car](../livery-templates/lc-gt3/lc-gt3-map-preview.webp)

To paint one by hand, take [the template](../livery-templates/lc-gt3/lc-gt3-map-template.png) and
[the overlay](../livery-templates/lc-gt3/lc-gt3-map-overlay.png). The start number on the roof reads from behind the car, the
one on the bonnet from ahead.

The game's own ten are drawn by code: `scripts/cars/build_lc_gt3_liveries.py`, each livery in a `livery_*.py` of its own
under `scripts/cars/lc_gt3_v3/`, with the tools in `paint_canvas.py`, `paint_lines.py` and `paint_type.py`.
Apart from LibreCorsa and Alp Yalay, the drivers, teams and partners named on them are invented.

| No. | Livery | Id | Picture |
|---|---|---|---|
| 3 | LibreCorsa Factory, the car's first livery | `lc_gt3_factory` | `handover` |
| 4 | LibreCorsa Crest | `lc_gt3_works_alt` | `crest` |
| 5 | LibreCorsa Echo | `lc_gt3_echo` | `echo` |
| 24 | Alp Yalay | `lc_gt3_alp` | `alp_green` |
| 24 | Alp Yalay Dark | `lc_gt3_alp_dark` | `alp_dark` |
| 17 | Svalbrik Racing | `lc_gt3_nord_cobalt` | `svalbrik` |
| 28 | Roscorvo GT | `lc_gt3_vermilion` | `roscorvo` |
| 44 | Halvorn Endurance | `lc_gt3_halvorn_dusk` | `halvorn` |
| 62 | Keldberg GT | `lc_gt3_pine_heritage` | `keldberg` |
| 88 | Dornvek Carbon | `lc_gt3_obsidian_volt` | `dornvek_violet` |

The pictures are hosted beside the model (`public/cars/lc-gt3-r3/liveries/`, 6.8 MB for all ten) and aren't in the
repository. If a panel's outline or its place on the map changes, every livery has to be drawn again.

## Sound

The game plays voice B (below, "Voice B, chosen"): recordings of two modders' engines, timed to the car's own simulated
engine, which is not heard. What follows is how that simulated engine and the bank it drives are made.

The engine is simulated, not recorded: `scripts/audio/engine-sim/lc_gt3_v8.mr` defines the car's own 5.4 L flat-plane
V8 for [Engine Simulator](https://github.com/ange-yaghi/engine-sim) (AngeTheGreat, MIT), and
[engine-sim-unity-audio](https://github.com/Vangardo/engine-sim-unity-audio) (MIT) holds it on the dynamometer at each
rpm and throttle and writes seamless loops. `scripts/audio/import_engine_sim_bank.py` turns those into the game's
bank: the full-load loops are the `on` layer, closed throttle the `off` layer, the recording is the outside view and
the cockpit view is it through the cabin's filter; the transaxle's layers, the coast's exhaust-flow noise and the
gear one-shots are added. Like every car's
files the bank is hosted, not committed (`public/cars/` is ignored).

1. Build engine-sim-unity-audio with `scripts/audio/engine-sim/runtime-patches/` (its README has the macOS build).
   The patches matter on Windows too: stock, the generator clamps every rpm to 0.96 x redline (the top row would
   come out at 7680 rpm, under the 8000 limiter), and Engine Simulator's output leveler stays on whatever the tools
   ask, which flattens the loops to within 2 dB of each other from idle to full load and fills in the ignition cut.
2. Copy `lc_gt3_v8.mr` into `Presets/` and render the bank with the README's generator command: rows at 1900, 2047
   (the physics' idle), 2150, 2400, 2700, 3000, then every 500 rpm to 8000, loads 0, 0.45 and 1, 2.6 s loops, synth
   volume 0.0015.
3. `npx tsx scripts/physics/lc-gt3-drive-trace.ts scripts/audio/engine-sim/lc-gt3-drive.csv --idle 10` writes the
   drive (the car's own gearbox and shift points); `DriveRecorder --csv <it> --hold --cut-s 0.07
   --blip 0.73,0.01,0.1,0.13 --volume 0.0015` records Engine Simulator along it at the physics' revs, with the
   physics' 70 ms ignition cut on each up-shift. `DriveRecorder --free-idle 14 --idle-throttle 0.0155 --volume
   0.0015` records the idle running free (2057 rpm on average).
4. `python3 -P scripts/audio/import_engine_sim_bank.py <GeneratedBanks>/lc-gt3 --drive <the take>.wav --idle-take
   <the idle>.wav --coast-air -6 --transaxle --cockpit-transaxle --thud -4 4` (with numpy and scipy) writes the bank
   to `public/cars/lc-gt3/audio`. On a bank built without `--cockpit-transaxle`,
   `python3 -P scripts/audio/synth_lc_gt3_bank.py --cockpit-transaxle-into public/cars/lc-gt3/audio` adds the
   cockpit's transaxle alone (see "Cockpit and transaxle").
5. The idle's two loops (`engine_ext_off_2047.ogg`, `engine_int_off_2047.ogg`) come from a second take, with each
   cylinder's level wandering (see "Idle"). Apply `runtime-patches/dry-takes.patch` and render the dry takes as its
   README says, then mix them outside the simulator through Engine Simulator's own responses and run the importer on
   the mix with step 4's flags:
   `python3 -P scripts/audio/engine_sim_dry_mix.py --out <mix> --dry-volume 0.05 --es-irs
   <engine-sim-runtime>/es/sound-library/new --bank <near bank> <far bank> --take race-hold <near>.wav <far>.wav
   --cylinder-take free-idle 0.2 <free-idle-c0>.wav ... <free-idle-c7>.wav --wander 4 0.06 1 --wander-about
   1.0,0.68,1.3,0.8,1.25,0.72,0.6,1.1`, then `import_engine_sim_bank.py <mix>/bank --drive <mix>/race-hold.wav
   --idle-take <mix>/free-idle.wav --coast-air -6 --transaxle --thud -4 4 --out <dir>`, and copy only those two
   files from `<dir>` into the bank.
6. `npx tsx scripts/audio/render-bank-drive.ts --car lc-gt3 --bank public/cars/lc-gt3/audio --csv
   scripts/audio/engine-sim/lc-gt3-drive.csv --view int --out <wav>` plays the bank along the drive through the game's
   own player, to listen before uploading; `--car amg-gt3` or `bmw-m6-gt3` with their banks and traces compares.
   `--scenario hairpin` on the trace script is a second drive on the paddles, with down-shifts from 3750 to 6550 rpm.
7. `npm run upload-hosted`

### Mixed with recordings

23 December 2026, at the owner's request: the engine above is the voice, and recorded engines are laid under it
(`scripts/audio/mix_lc_gt3_bank.py`; the bank stays hosted, never in the repository). Against the recorded cars'
banks, played through the game's own player at steady revs, ours had three faults: the cockpit was 15-35 dB darker over
1.5 kHz, nearly all of a loop sat in one or two orders, and on load its level moved by 0.4-0.8 dB where theirs move by
0.7-2.6. It also had no skid, wind, tyre, bodywork or traction control recording.

- **Locked to our crank.** Every recorded loop is read in the crank's domain, its revs' wobble taken out, and played back
  at our cycle rate and in phase with our firing, so nothing beats like a second engine. The Ligier's six sounds only its
  1.5th, 3rd, 4.5th and 6th orders; at 4/3 the speed they are a flat-plane V8's 2nd, 4th, 6th and 8th. The Euro NASCAR's
  cross-plane V8 brings the half orders and its overrun's gurgle.
- **Not either car.** Cycles are taken out of order, the two cars are pitched and weighted differently from their own banks,
  our own harmonics carry the top end on load, and every loop is brought most of the way to a spectrum of its own
  (`TARGET`). The orders' balance is evened along the revs.
- **Off throttle.** The made flow noise gives way to the recorded one, and a lift plays one burst of recorded overrun
  bangs (ten a view, each cut from both cars) through the player's `backfire` gate, in place of the short pops.
- **Added:** skid, wind, tyre rolling, bodywork and traction control loops, and recorded gear changes under our own.

The loudness along both drives stays within 0.4 LU of the old bank's. `scripts/audio/render-bank-node.ts` renders a bank
through the game's player without a browser. Not blind-tested against the old bank yet. The skid and the tyre rolling
recordings are the same in both mods, so they come from Assetto Corsa and not from either author.

### Voice B, chosen (24 December 2026)

`scripts/audio/mix_lc_gt3_voice.py --voice B`, on top of the mixed bank, makes the recordings the only thing heard: the
simulated engine's loops just time them. It is stereo, a bank of cylinders a side, with formants, balance, resonances,
drive, overrun and gear changes of its own; it reads slower recordings (deeper), brings up the NASCAR's cross-plane
rumble and drives harder. The gearbox and final-drive whine are cut from a transmission recording in the Euro NASCAR's
bank (`TRANNY_MED_ON`) and pitched by the gearing, in place of the synthesized loops of the sections below. No
recording that unrelated authors' banks share (compared by content across the mod banks on hand: the base game's) is in
it: the skid, wind and tyre rolling loops are left out, and the game plays its own squeal, wind and road noise. Voice A
(closer to the mixed bank) stays in the script. The mixed bank it is built from (`mix_lc_gt3_bank.py`) still carries
those shared recordings and is not for shipping. Against the Ligier's and the NASCAR's banks the third-octave shape differs by 5-9 dB RMS on
average, and no loop steps at its wrap. Through the gears, played in stereo, it sits within about 1.5 dB of the AMG GT3
and the BMW M4.

### Engine script

Every number is tagged: [sourced] from published engine data or engineering texts, [calibrated] set so the
dynamometer torque and the free idle match the physics (`LcGt3Config.ts`), [design] my own choice.

| | Value | Basis |
|---|---|---|
| Bore x stroke, firing order | 94 x 97.3 mm, 1-5-3-7-4-8-2-6 | [design] the car's engine |
| Compression | 12.5:1 (59 cc chamber) | [sourced] 12.0-12.5:1 on production flat-plane V8s of this bore |
| Piston with pin and rings | 500 g | [sourced] 94 mm forged race pistons, about 380 g bare plus 100-135 g pin and rings |
| Rod | 156 mm, 480 g, rod/stroke 1.60 | [sourced range] 145-151 mm and 1.54-1.81 on this class of V8; titanium 364 g to steel H-beam 605 g |
| Crank, clutch | 16.5 kg flat-plane crank, 2.3 kg 140 mm multi-plate carbon clutch | [sourced] 14.5-16.8 kg flat-plane cranks; race clutch catalogue |
| Rotating inertia | 0.105 kg m2 crank, flywheel and gear train, about 0.118 with the pistons and rods | [calibrated] the physics' engine inertia (0.118) |
| Cams | 276 / 268 deg at 0.050 in, 14.0 / 13.2 mm lift, centres 110 / 112 deg | [sourced range] lift and centres; duration [calibrated] to put peak torque at 6500 rpm |
| Spark advance | 14 deg to 3000 rpm, 24 at 5000, 30 from 7000 | [sourced range] knock-limited low down, 28-35 deg at high revs on high-compression engines (Heywood, ch. 9); [calibrated] |
| Burn efficiency | 0.76 | [calibrated] with the spark curve: the full-load torque within 5 % of the physics |
| Burn spread | each slow, diluted burn (idle, low revs, overrun) at 0-0.9 of its best, was 0.3-0.6 | [calibrated] same mean, so the torque moves under 3 %; [sourced] 10-20 % and more cycle-to-cycle IMEP variation at idle with high cam overlap |
| Intake | individual throttles, 120 mm runners onto the airbox | [sourced] the class's own layout; Engine Simulator has no volume ahead of a throttle, so the airbox is open air |
| Idle throttle opening | 0.9957 | [calibrated] free idle 1990 rpm, against the physics' 1900 and 2000 +/- 100 rpm in published GT3 manuals; the idle take opens it a little more (`--idle-throttle 0.0155`) for the physics' 2047 |
| Primaries | 760 mm, about 50 mm, equal length, four-into-one per bank | [sourced] 660-810 mm and 44.5-50.8 mm for an 8000 rpm flat-plane V8 (Blair's wave formula) |
| Silencer | Engine Simulator's own race-silencer responses: the near bank's 1500 mm pipe into one, the far bank's 1900 mm, 4.4 dB quieter, into another | [design] the class's 110 dB(A) static limit means a real silencer, not open pipes; the two banks apart, see "Banks" |
| Air noise, timing jitter | 0.2, 0.05 (were 1.0, 0.5) | [calibrated] by ear and spectrum: at the old values the loops were a tone under a flat 2-8 kHz hiss |
| Each cylinder's exhaust level | 1.0, 0.68, 1.3, 0.8 on the near bank, 1.25, 0.72, 0.6, 1.1 on the far (were all within 4 % of 1) | [design] the sound only, the torque the same to the newton-metre; see "Banks" |

Full-load torque at the crank against the physics (N m; the physics' shaft power cap holds the top end lower in the
car):

| rpm | 1900 | 4000 | 5000 | 6000 | 6500 | 7000 | 7500 | 8000 |
|---|---|---|---|---|---|---|---|---|
| Engine Simulator | 336 | 488 | 538 | 558 | 566 | 555 | 516 | 490 |
| Physics | 334 | 490 | 527 | 550 | 557 | 548 | 527 | 496 |

The part-load column (0.45) is rendered too, though the player blends only the on and off layers. With the throttles
shut, Engine Simulator's engine brakes with 250 N m at 8000 rpm against the physics' 95 N m: its pumping loss across
eight closed throttles is larger than the physics assumes. The overrun loops come from that state; their level is set
by the importer (`OFF_RMS`), 4.5-5.5 dB under the on loops.

### Banks

A flat-plane V8 is two four-cylinder engines a quarter turn apart: each bank fires every 180 degrees, so each bank's
exhaust beats at the 2nd order and the two together at the 4th. When the banks' pipes are alike, their 2nd and 6th
orders arrive in opposition and cancel, and what is left is the 4th order's family alone: one narrow, clean note. That
was the first banks: the 4th order held 60 % of the sound and the 2nd sat 19 dB under it on a full-load pull, 28 dB at
idle. Real cars' banks are never alike (one pipe runs further round the gearbox, the silencers differ, you hear one side
of the car), so the far bank's pipe is now 400 mm longer, 4.4 dB quieter and through Engine Simulator's second silencer
response. The 2nd order is back to 4 dB under the 4th on the pull and 12 at idle, with the 6th to match, and the full-load
torque is unchanged.

Blind tests on 8 Dec 2026 (two independent runs, against the round-two bank, two other pipe splits and the AMG GT3 and
BMW M6 GT3 banks): this split was the most convincing LC-GT3 in every set. Over all ten clips (idle, braking, a single
down-shift, a pull and a lift-off, both views) it then beat the round-two bank in every set of both runs. It still
trails the AMG in every set, and the M6 in all but the idle, where it came above the M6 in three runs of six outside and
one of four in the cockpit.

Even with the banks apart, the cylinders within each bank sounded alike, so the half orders a flat-plane V8 has when
its cylinders differ (0.5 and 1.5 times the crank speed, under the 2nd and 4th) were all but missing: at 4000 rpm on
full load the 1.5 order sat 19 dB under the 4th, at idle the half order 47 dB under. A real engine's cylinders never
sound alike (their runners join the collector at different places, and no two burn the same), so each cylinder's
exhaust pulse now has its own level, from 0.6 to 1.3 (`sound_attenuation`, which only the sound reads: the
dynamometer torque is the same on all 48 rows). The half orders come up 8-18 dB (the 1.5 order to 1 dB under the 4th
at 4000 rpm, the half order to 36 dB under at idle) and the 2nd and 4th stay where they were. Through the player that
is the low end the judges kept asking for: 80-200 Hz went from 2.9 to 14.4 % of the cockpit pull's energy, and from
1.1 to 5.4 % outside. In the blind tests on 8 Dec 2026 (round 13, on its own) it beat the round-3 bank in all eight
sets of both runs, and the round-4 bank with it (round 14, with the coast noise and the transaxle) beat the round-3
bank in nine sets of ten in one run and all ten in the other. At idle the bank without it is the round-3 bank until
the car moves off, so what the idle gained is this alone. The price is a fixed pattern: the same cylinder is always
the loud one, so the idle's level now beats at the half and 1st orders (17 and 34 Hz), 5-9 dB more than before, which
one judge heard as "a steady ~34 Hz flutter". At idle that pattern now wanders (see "Idle").

### Idle

The physics idles at 2047 rpm in every mode, so the bank has a row there. Its on-load loop is the dynamometer's, but
its overrun loop, the one heard at idle, is a 10 s loop of the engine running free (DriveRecorder `--free-idle`): it
hunts by about 50 rpm either way and no two combustions burn alike, with the wider burn spread above. Held on the
dynamometer, the same engine repeats one cycle, and the first bank's idle was three harmonics standing 35-37 dB above
everything else. On the round-3 bank the firing note (137 Hz) stood 30 dB above the floor outside, and with the banks
apart the 2nd order (68 Hz) was nearly as strong, 29 dB, and the next line 24 (measured before the cylinders' own
levels, see "Banks").

With each cylinder at its own fixed level, the same cylinder was always the loud one, and the idle's level beat at
17 and 34 Hz. The idle loops therefore come from a take in which every cylinder was rendered on its own
(`runtime-patches/dry-takes.patch`) and mixed outside the simulator (`engine_sim_dry_mix.py --wander`): each
cylinder's level drifts by up to 4 dB about the cylinders' mean, changing about once an engine cycle (0.06 s; a cycle
at 2047 rpm is 0.059 s), so no two cycles have the same loud cylinder. A slower drift (0.15 s or more) left the beat
where it was, since any pattern that holds for several cycles beats at the cycle's rate. The gains come after the
simulation, so the torque cannot move. Through the player, the 200-2000 Hz envelope's 17 Hz line fell from +9.9 to
+2.1 dB outside and from +5.5 to +1.2 in the cockpit, and the 34 Hz line from +10.6 to +6.2 and from +7.2 to +6.1
(with every cylinder at one level the take gives +0.5 and -0.9 at 17 Hz). In the blind tests on 9 Dec
2026 it won both idle sets in both runs, alone (round 15) and on the shipped bank (round 16), where one judge heard the
old idle as "a stiff, fixed rhythmic chugging pattern ... strong ~34 Hz amplitude pulsing" and the new one as "less
rigidly looped".

The rest of the bank stays on the first take. Rebuilt whole from the dry takes, it lost the braking in both views in
both runs of round 16: in the cockpit its down-shift blips stand 2-3 dB lower over the braking than the first take's
(4.2 against 7.3 dB on the single down-shift, 50 ms windows), heard as "softer blip peaks".

### Shifts

The up-shift one-shots are cut from the DriveRecorder take: the 70 ms cut, the dip and the re-firing crack, one per
gear change and view, over my own synthesised dog engagement as the cut ends: the dog faces meeting (a metal knock at
1.6-6 kHz, a few ms), the case and shafts taking the torque (a clunk at 250-600 Hz, about 25 ms) and the body rocking
on the step in torque (30-55 Hz, and the cabin's boom at 90-140 Hz, 60-90 ms). The cockpit, on the same tub as the
transaxle, hears mostly the body and the clunk (+4 dB over the full-load loops at the top); outside, mostly the knock
(-4 dB). The manifest's
shift is `throttleCut`, so the player shuts the throttle through the cut and plays the recording as it is, with no dip
of its own.

The down-shift one-shots hold no engine. The loops play the blip, at the physics' revs: the manifest's blip lifts them
onto the on-load layer, half open over 40 ms, held to 90 ms and shut by 130 ms (published blips run 80-250 ms at 20-70 %
opening, a drive-by-wire throttle needs about 50 ms to open that far). The one-shots carry the same dog engagement as
the clutch comes home (115-160 ms after the paddle, where the physics' clutch is back) and, on half of them, one to
three exhaust pops on the blip's trailing edge. Until 8 Dec 2026 they also held the blip's bark from the take, which
the loops played as well: the blip sounded twice, at two pitches whenever the shift came at other revs than the take's,
and stood 8-13 dB over the braking sound against 2-6 dB in the AMG and the M6. On the round-3 bank it was 2-9 dB
(measured before the dog engagement and the cylinders' own levels).

A blip recorded with the crank free (`DriveRecorder --free`) is no use as a one-shot: Engine Simulator's engine, light
and with an instant throttle, gains 28,000 rpm/s in the blip against the physics' 5,000-16,000 (10,500-16,300 on the
hairpin's braking down-shifts, at the 10,000-25,000 rpm/s a 1000-2000 rpm step in 60-120 ms needs), so its flare is
over before the game's has begun.

### Cockpit and transaxle

The cockpit view is the loop through a cabin filter (bulkhead and tunnel modes, a high-frequency loss). It was opened
up on 8 Dec 2026: with the throttle shut it tilted the sound 39 dB down at 4 kHz against 125 Hz, now 18 dB. The cockpit
idle is still darker than the outside one, which is the trade for a cabin that doesn't sound like the exhaust itself.

The transaxle is its own, one layer per gear pair (`gearMesh` in the manifest, which `src/lib/sim/lc26-audio.ts`
plays; the round-3 bank had one whine loop pitched per gear). Each straight-cut pair's mesh is built tooth by tooth at
an input shaft speed of 100 rev/s: every tooth contact is a stiffness pulse, every tooth of either gear has its own
small spacing and profile error, and either shaft runs out once a turn, so the whine carries sidebands at both shafts'
turn and repeats only once per hunting-tooth period. The drive and coast flanks are different faces of the same
teeth, with different errors and a rougher coast flank; the player blends them by the driveshafts' torque. The input
gears have 15, 18, 21, 23, 25 and 27 teeth for 1st to 6th, so every gear has its own note that saws with the revs.
The 37:10 spiral-bevel final drive is recorded at five road speeds (60-300 km/h), since its colour changes with speed,
and plays on the driveshafts. The whole transaxle is heard through fixed peaks for the case and the tunnel's panel
(420 Hz, 1.25 and 2.35 kHz). In the blind tests on 8 Dec 2026 (round 12) this beat the single whine in five of six
sets in both runs, the cockpit pull and braking included.

From 9 Dec 2026 the cockpit has its own transaxle (`gearMeshInt`), and `gearMesh` plays outside only. After the first
drive, the whine was too loud and too high, and the cockpit had a "radio interference" sound. Both came from the
same layer. The cockpit's engine goes through the cabin filter, but the meshes played raw at 0.55 (0.12 outside), so
above 2 kHz the cockpit was the transaxle alone: 18-40 dB over the engine there, its level pulsing at the input
shaft's turn (80-125 Hz on the hairpin) with the impacts' gated noise. In the cockpit the same pairs now turn behind a
15:23 step-down at the box's input, so 1st to 6th mesh at 9.8 to 17.6 times the engine's speed (1300-2350 Hz at 8000
rpm, against 2000-3600 Hz before). Their teeth errors and runout are 0.3 of the outside's, they have no impact noise,
and after the case's peaks a fixed two-pole low-pass at 2.5 kHz stands for the path through the tub. They play at
0.15 and the final drive at 0.2 in the cockpit (0.45 before). `synth_lc_gt3_bank.py --cockpit-transaxle-into <bank>`
adds this to a bank (12 `mesh_<gear>_<flank>_int.ogg` files and the manifest's `gearMeshInt`), and the outside is
unchanged, file for file.

### Overrun

Off throttle, Engine Simulator's closed-throttle loops are clean: every firing of the overrun burns alike, and with
the throttles shut there is almost no flow noise, so a lift was one steady note (the user's word after driving the
round-3 bank: "off throttle is a single note"). The importer now adds my own exhaust-flow noise to every overrun loop
(`--coast-air -6`): white noise coloured like the loop's own spectrum (smoothed over a third of an octave, tilted 3 dB
per octave brighter, 80 Hz to 10 kHz), gated by the loop's firing pulses (its envelope above 120 Hz), 6 dB under the
loop. Each pulse carries a burst that no two cycles share, and it is circular, so the loop still closes. Blind-tested
on 8 Dec 2026 (round 10, against three other treatments) it was the only one to beat the round-3 coast in three of
four sets in both runs; 3 dB louder, or with each firing also varied in level and timing, it did no better (round
11).

### Rev sweeps, tried and not used

The importer can also carry the engine as rev sweeps for the player's granular engine (`granular-engine.ts`, which the
LC26 uses): `--granular on.wav off.wav` takes two DriveRecorder `--sweep` takes (1900 to 8150 rpm over 20 s at full
load, and back down with the throttle shut) and the free idle, cuts them into engine cycles at the crank angle the
recorder logs, moves the overrun's and the idle's cycles to line up with the on-load ones, and writes a `granular`
section with `lockstep` on, so a blip or a lift is one engine changing load rather than two loops crossfading. In blind
tests on 8 Dec 2026 (three rounds, two runs each) it won the outside idle in five runs of six, but the loops won the
cockpit idle, the outside braking, the outside pull and the outside lift-off in both runs of the last round, so the
bank ships without it. The sweeps would also hold the idle's pitch at the physics' flat 2047 rpm (about 7 rpm of
wander left, against 19 in the loop).

### Round 4, tried and not used

Each was blind-tested on 8 Dec 2026 against the bank as it stood, by two independent judges, against the AMG GT3 and
BMW M6 GT3 banks, with the bar for adoption written down before any clip was cut (above the bank in three quarters of
the sets it touches, in both runs, and below it in no set in both runs). The importer keeps each as an opt-in option.

- **Backfires of my own** (`--backfires`): 16 variants a view, bursts through Engine Simulator's silencer responses,
  gated as the player's backfire block gates them (a lift from 75 % pedal or more to 35 % or less, from 4500 rpm, the
  level falling as the pedal comes back, a random pitch and level per shot). Below the bank in every set of both runs:
  63 % of a burst's energy sat at 3-8 kHz, heard as "detached firecracker snaps" apart from the engine, and the
  variants were too alike.
- **A part-load layer**: the 0.45 column as a third layer between the overrun and full load (an opt-in in the
  player, not on this branch). Above the bank in three and two sets of four, and below it on the cockpit braking in
  both runs.
- **A softer blip** (0.3 of full throttle in place of 0.5): heard as a weaker, flatter down-shift, below the bank in
  every set.
- **A lopier cam**: more overlap, recalibrated so the full-load torque stays within 4 % of the physics, but the idle's
  lope rose only to 0.83 dB against the 2 dB set as its gate before listening, so it was not judged.
- **Other coast treatments**: the overrun's diluted burns left uneven, two more closed-throttle takes layered under
  each loop, the part-load column low-passed under the coast, the exhaust-flow noise 3 dB louder, and each overrun
  firing at its own level and timing (`--coast`, `--coast-layers`, `--coast-mid`, `--coast-vary`). None beat the
  noise above.
- **A cockpit rendered on its own** (`--cockpit`, `--cockpit-takes`, with `runtime-patches/audio-source-taps.patch`):
  the intake runners' and the cylinders' own pressure as takes of the same runs, cut at the exhaust loops' windows, the
  intake through the firewall (over 1.6 kHz gone, a panel mode at 300 Hz) and the block's low end (under 320 Hz, the
  tub's modes at 45 and 115 Hz) added to the cabin's exhaust. Above the bank only on the cockpit lift-off; elsewhere
  heard as "muffled, narrow-band, filtered exhaust" with a boomy 90-150 Hz hum.
- **The valvetrain** (`--valvetrain`, `--ridge-cut`): sixteen valves seating every cycle (2.4-6 kHz rings), and the
  full-load loops' 1.15 kHz ridge taken down at the top. It helped a little under load but was heard at idle as
  "detached ticking" and lost both idle sets in both runs.

### Round 5, tried and not used

Blind-tested on 9 Dec 2026 the same way (round 15, two runs, the bar written first). Each stays an opt-in option.

- **Gear meshes by the gearbox's input speed** (`--mesh-speed 6`, the manifest's `gearMesh.speedLevel` and each
  pair's `ratio`, opt-in in the player): a mesh's level falls 6 dB per halving of the input shaft's speed under 6000
  rpm, and while the clutch slips the shaft turns with the driveshafts, not the engine. The pull-away's 2.5-8 kHz came
  down 7 dB, to the round-3 bank's level, and that won all four idle sets, but the rest was heard as the bank itself:
  above it in 4 and 5 sets of 10. With the option off, the player renders the six cars of round 4 and both LC-GT3
  banks to within 4e-6 of the old player.
- **Exhaust-flow noise on the full-load loops** (`--load-air -6`, the coast's noise by the same rule): the full-load
  loops are one periodic note, their strongest line 43-52 dB over the floor against the AMG's 25-35 and the M6's
  22-33. With the noise it is 35-36 dB, and the level's 50 ms spread rises from 0.2-0.5 to 0.7-1.4 dB. Above the bank
  in 8 and 9 sets of 10, but below it on the cockpit down-shift in both runs, where its blip is fuller at 250-600 Hz
  and the high whine stands out more, so it fails the bar by that set.
- **My own exhaust responses** (`scripts/audio/exhaust_response.py`, `scripts/audio/engine-sim/lc-gt3-exhaust.json`):
  each bank's down-pipe, straight-through silencer and tail pipe as a chain of one-dimensional acoustic elements,
  in place of Engine Simulator's two library responses. Outside, the 400-1600 Hz third-octave spread is already the
  AMG's and the M6's (4.5 dB against 3.8 and 4.8); what is off is how much of the sound sits in 350-2000 Hz at high
  revs on load, 75 % at 7000 rpm against 31-37 %. My responses take that to 53 % but raise the 3000 rpm share from 14
  to 34 % (the references 1-5 %), and the spread stays at 4.5 dB outside and 6.3 in the cockpit (6.2 before): the
  comb is the engine's own, in the exhaust before any silencer, so a response can tilt it but not reshape it. Not
  judged.
- **A stereo cockpit** (`--stereo-int`, through `engine_sim_dry_mix.py --stereo`): the near bank to one ear and the far
  bank to the other above 250 Hz. On load the two banks' sound is the same periodic note, so the channels stay
  coherent (0.86-0.96 above 250 Hz; under 0.8 was the gate) and only the idle separates (0.60). Not judged.

`scripts/audio/synth_lc_gt3_bank.py` is a fully procedural fallback that needs no Engine Simulator build.

## Platform

Tyres, damper and kinematic calibration, aero maps and the electronics tables start from the GT3 platform calibration
in `AmgGt3Config.ts`, which was fitted to reference GT3 telemetry and describes the class rather than that car's shape.
The LC-GT3's own values are its engine, gearing, weight distribution, wheelbase and tracks, CG height, inertia, roll
stiffness split, differential and brake balance.
