# Converter coverage

Conversion coverage for the Assetto Corsa importers, measured on one player's library in November 2026: 645 car folders and 259 circuit folders covering Kunos's own content and several hundred mods. Every car and circuit ran through the full launcher import pipeline. For cars, that means reading data, selecting a base model, generating and test-driving the physics patch (top speed, braking, and two autopilot laps of RISE), and converting the body, liveries, sound, and driver. Every car also ran through physics-only checks (skipping the lap) to produce the physics tables below. Use this report to see where the converter stands, what to improve next, and what mod quirks to avoid. See [Measuring your own library](#measuring-your-own-library) to run the same survey locally.

## At a glance

| Category | Folders | Convert | Don't |
|---|---|---|---|
| Cars | 645 | **637 (99%)** | 6 are not cars, 1 has no model, 1 has wheels merged into its body |
| Circuits | 259 | **239 (92%)** | 17 are add-ons or updates for separately installed circuits, 2 are region maps too large to build, 1 has no AI lane and no closed road loop |

Before this round of importer work (on the same library the day before), 305 of the 645 car folders passed the physics checks: Kunos's own cars were rejected, 75 cars failed their test drive, and cars with locked data or models in external folders failed.

## Cars

### What stops a car

| Folders | What the import says | What it means |
|---|---|---|
| 4 | this folder holds only a sound folder (`sfx/`), not a car | Left over from a removed car. Nothing to convert. |
| 1 | this folder holds only liveries (`skins/`), not a car | A skin pack whose folder name does not match its car. Copy the skins into the car's `skins/` folder. |
| 1 | this folder is a single livery, not a car | Belongs inside a car's `skins/` folder. |
| 1 | no `.kn5` model in the folder | Incomplete mod. |
| 1 | nothing is drawn under any of its `WHEEL_` nodes | Wheels are merged into the body mesh and cannot rotate. The converter requires each wheel as a separate model. |

Every converted car includes its own body, liveries, and engine sound (7,387 liveries in total). A full car import takes a median of 43 s (90% under 75 s, longest 5 minutes) and produces a median package size of 18 MB (90% under 36 MB).

### Whose physics a car drives

| Physics | Cars |
|---|---|
| Car's own physics, on the base model chosen for its class | 604 |
| Car's own physics, on a fallback base (slid on the test lap on the first base, moved to the next base with the same driven wheels) | 28 |
| Base model's unmodified physics (car's own physics slid on every base tried) | 3 |
| Base model's unmodified physics (author locked the data via Content Manager or an extension) | 2 |

The test drive is two autopilot laps of RISE. A car fails if its slip angle exceeds 25° for 0.1 s continuously; a brief slide caught immediately by the autopilot does not count as a spin.

When a car's brake balance spins it under heavy braking or on the lap, the importer shifts bias forward (up to 75% front) to the first value that drives cleanly and logs the change. Ten cars needed this adjustment, including Kunos's 911 GT3 Cup 2017 (shifted from 62% to 70% front).

The AI and HUD build a speed plan for each car from its mass, power, drag, downforce, and grip. The 2026 F1 car (`f12026-car`) is the only base without its own plan, relying instead on the circuit's built-in braking guide calibrated for 2026 F1 cornering speeds. Before the importer generated per-car speed plans on that base, every car assigned to it was driven at 2026 F1 speeds and 58 open-wheelers slid off during their test lap. With generated plans, 38 of them now pass on `f12026-car`, including Kunos's Lotus 72D, Lotus 98T, Ferrari 312T, both Maserati 250Fs, the Tatuus FA01, and two hybrid-era F1 mods that previously passed on no base.

Of the 28 cars moved to a fallback base, 20 are open-wheelers now running on the 2007 F1 car (`f1-2007`): all 17 cars in a 1991 Formula 1 pack plus Kunos's Lotus 25, Lotus 49, and Ferrari 312/67. On the 2026 base, the 1991 cars understeer under braking into one of RISE's braking zones, causing the autopilot to ease off the brake to turn and run wide; the three 1960s cars spin under power on a straight. The base's hybrid system is not responsible: the importer strips it from non-hybrid cars, and stripping the remainder from a 1991 car produces the same behaviour. The other 8 fallback cars are road and racing cars that slid on the Porsche 934, AMG GT3, Liana, or MTR 496R and pass on the M1 Procar or R33.

The 3 cars falling back to the base model's unmodified physics are a 1906 Renault with no front brakes, a shifter kart, and a drift car.

### Base models

The importer assigns each car's physics to a built-in base model based on drivetrain, class, tags, year, mass, and power. The table below shows initial base assignments (28 cars later move to a fallback base, as noted above):

| Base model | Cars |
|---|---|
| `vw-scirocco-gtx` (road cars, front-wheel drive) | 26% |
| `f12026-car` (open-wheelers) | 21% |
| `amg-gt3` (modern GTs) | 16% |
| `nissan-r32-jtcc` (four-wheel drive) | 8% |
| `bmw-m1-procar` (classic racers) | 7% |
| `mtr-496r`, `lc-lmdh` (prototypes) | 11% |
| `liana` (light road cars) | 6% |
| `porsche-934-rsr`, `nissan-r33-jgtc`, `f1-2007` | 5% |

### Physics the game's model doesn't carry

The share of the 634 surveyed cars setting each parameter that the converter omits or simplifies (the importer lists these per car). The most common entries highlight where extending the physics model would benefit the most cars.

| Assetto Corsa value | Cars | What the conversion does |
|---|---|---|
| Aero elements' angle and ground-height tables (`aero.ini [WING_n]`) | 72–79% | Evaluated once at static ride height; downforce does not vary with pitch or ride height. |
| A second turbo (`engine.ini [TURBO_1]`) | 34% | Boost is baked into the power curve; lag uses the first turbo's values. |
| Tyre compounds beyond the base's slots | 26–34% | Omitted. |
| Rear brakes, on a base whose rear brakes are by wire | 21% | Uses the base model's rear brake-by-wire, blended with engine braking. |
| Aero fins (side force in yaw) | 19% | Not modelled. |
| Suspension of another type than the base's (double wishbone, strut, solid axle) | 6–16% | Keeps the base model's suspension geometry. |
| A turbo's boost controller that boosts the same in every gear (`ctrl_turbo`) | 14% | Evaluated once at full throttle. |
| Camber-change tables, heave springs' progression, braking stiffness (`DCAMBER_LUT`, `PROGRESSIVE_SPRING_RATE`, `BRAKE_DX_MOD`) | 6–8% | Not supported by the base model. |
| A DRS flap (`drs.ini [WING_n]`) | 12% | Carried on the F1 bases since December 2026 (below). On the others the flap stays shut. |

Since the initial measurement, the converter also imports (with the share of surveyed cars using each): launch RPM (94%), separate rear tyre parameters (78%), slip-dependent rolling resistance (73%), engine altitude sensitivity (47%), bump stops and packers (47%), tyre growth with speed (46%), pressure effects on rolling resistance (37%), fuel tank position (36%), progressive springs (27%), turbo lag (21%), tyre wear (21%), handbrake (15%), four-wheel-drive centre coupling (4.5%) and per-gear AWD controllers (2%), and per-gear boost (1%).

**Added 29 November 2026 (after the initial survey): hybrid and electric drivetrains.** In the library, 94 cars have electric motors (88 via `ers.ini` and 6 KERS cars via `kers.ini`), and all 94 convert and pass their test lap. The 54 open-wheelers assigned to the 2026 F1 base use its built-in ERS rules. The other 40 use their own drivetrain: gearbox motor, electric front axle (20 cars), one mode per delivery controller, and per-lap energy ration. Battery accounting matches Assetto Corsa as a fraction of full charge: each motor's `DISCHARGE_TIME` drains it at full output, braking and engine overrun recharge it via `CHARGE_K`, rear brakes ease off by `BRAKE_REAR_CORRECTION`, turbo heat charges via `HEAT_CHARGE_K`, the boost button commands full output where `HAS_BUTTON_OVERRIDE` allows, the pit limiter cuts deployment, and pit stops recharge to full. Front-axle torque vectoring splits torque by wheel load as in Assetto Corsa. KERS cars (Kunos's Ferrari F138 and LaFerrari, plus four mods) deploy via their controller or boost button (which the AI presses away from corners) and charge under braking only. Over two autopilot laps of RISE, 38 of the 40 finish each lap with at least 60% battery; KERS F1 cars spend nearly all of it per lap and recover it under braking. Under Assetto Corsa's rules, three cars lose net charge lap by lap (20%, 11%, and 5% per lap). The Koenigsegg CC850's front motors drain the battery in 7 s, finishing each lap near half charge and dipping to 9%. Pure electric cars authored in Assetto Corsa's format (an empty engine curve with the motor in `[KINETIC]`, such as the Tesla Model S P100D) run on their own motor: the P100D hits 0–100 km/h in 2.6 s against a 2.5 s claim.

**Added 30 November 2026: previously rejected patch values.** In 171 of the 645 cars, part of the converted patch had been rejected by validation and fell back to the base value: 125 cars on turbocharged bases lost Assetto Corsa's throttle-in-boost law, 38 cars on the Liana lost load-scaled tyre wear, turbos missing `LAG_UP`/`LAG_DN` or with `REFERENCE_RPM` of `0` or a negative gauge cap were rejected whole on non-turbo bases, and secondary bump stops set closer than the primary were rejected. Now base turbos and tyre wear accept optional fields omitted by the base, missing `LAG_UP`/`LAG_DN` default to `0` (no lag, assumed to match Assetto Corsa's missing-key behaviour, unchecked for `engine.ini`), `REFERENCE_RPM` of `0` yields full boost at any RPM, and the outer bump stop clamps to at least the inner stop's distance. Across the 202 affected cars, only two still have a rejected value: a kart lighter than its four wheels, and a car using an extension's `COSMIC` suspension (which the converter does not read). No car's pass/fail outcome or base model changed. Median 0–100 km/h time is 1% slower now that boost tracks part throttle as in Assetto Corsa, and no car newly misses its claimed speed or acceleration. The MPG R5 3E drift car, whose `REFERENCE_RPM` of `0` previously invalidated its power curve and left it on the base engine, now runs on its own engine and hits 275 km/h against a 265 km/h claim.

**Added 25 December 2026: DRS.** Of the 76 cars whose `drs.ini` names one of their wings, the 52 on the 2026 F1 base with a flap that cuts drag now open it. On the test pad their top speed rises by 6 to 31 km/h, and an autopilot lap of RISE with free use of the flap is 0.2 to 0.9 s quicker; none became unstable. In 10 more (one pack), opening the flap adds drag in the car's own data, so it stays shut. The other 14 are on bases without flaps.

**Added 25 December 2026: converted cars drive on their own physics in Physics V4.** V4 had been given a converted car's base model: against each car's own data, its top speed was off by a median of 29 km/h, and by more than 110 km/h for one car in ten. It now gets the car's own physics, and measures the car's grip, power and brakes for its own driver (the Autopilot and the cool-down lap) to plan on. All 637 converted cars were driven on it:

- On the test pad, V4 is close to the simulation the importer tests on: at the median, `1.00 ×` its top speed and `1.05 ×` its 0–100 km/h time (556 cars), and `1.04 ×` its braking (all 637). The other 81, all rear-wheel-drive cars without traction control, spun in V4 under a pedal held flat from a standstill, so their acceleration wasn't compared.
- Two cars stand out: V4's Ford Transit brakes at 0.34 g against the importer's 0.53 g (its pads fade early in its own data), and its Ferrari 312/67 reaches 296 km/h against 252 km/h.
- 635 of the 637 drive two clean autopilot laps of Losail. The 1906 Renault without front brakes slides off, and a city bus runs 1.2 m wide. These laps were in the dry.
- With traction control on, the 2022–2025 F1 cars take 1 to 1.5 s longer to 100 km/h than in the importer's test: V4's traction control cuts deep on their torque in first gear. At its lightest level they match the game's own 2026 car (2.7 s). With it off (the Pro preset), hybrid F1 cars such as the 2020 and 2022 Mercedes spin under a flat pedal in first or second gear, as the game's own McLaren MP4/13 does and its 2026 car does not.

V4 also heats each brake disc by its size, which no Assetto Corsa file gives. On the discs of the base they are built on, most often the Scirocco, 18 fast road cars lost up to half their braking to heat by the second lap and ran wide. The importer now sizes the discs of a car on a base that states its own (here `vw-scirocco-gtx`, `liana` and `nissan-r32-jtcc`: 251 cars) for the car's weight, top speed and brake balance, up to what its rims have room for. An F40 gets 338 × 32.5 mm at the front, a Mazda MX-5 keeps 256 × 20 mm.

### Driven against the mod's claims

Each converted car runs flat out on the test pad to compare its top speed and 0–100 km/h time against `ui_car.json`. Each cell shows the median of `measured ÷ claimed`, followed by the middle 80% range in brackets (`1.00` matches the claim; a 0–100 ratio above `1` is slower off the line than claimed). Acceleration runs start as the car spawns in-game: tyres at ambient temperature, with tyre blankets only on cars that race with them.

| Cars | Top speed ÷ claim | 0–100 time ÷ claim | 0–100 before this round |
|---|---|---|---|
| All | 0.99 (0.86–1.10) | 1.10 (0.85–1.37) | 1.28 |
| Kunos's own (claims from the real car) | 1.00 (0.90–1.09) | 1.12 (0.91–1.33) | 1.26 |
| Rear-wheel drive | 0.99 (0.86–1.10) | 1.11 (0.89–1.36) | 1.28 |
| Four-wheel drive | 0.99 (0.92–1.12) | 0.86 (0.70–1.26) | 1.08 |
| Front-wheel drive | 0.99 (0.88–1.05) | 1.12 (0.92–1.36) | 1.20 |

Top speed matches closely, showing that power, gearing, and drag convert accurately. Standstill acceleration was previously about 25% slower than claimed and is now roughly 10% slower after fixing the test harness (which had been launching from idle and lifting off after the first shift). On Kunos's own cars, whose claims match the real vehicles, the remaining gap breaks down as:

- Assetto Corsa's own data matches the claim: an ideal launch with no drag or rolling resistance reaches 100 km/h in `1.00 ×` the claimed time.
- Drag, rolling resistance, and shift points cost about 4.5%, as in the real car.
- The launch costs about 6%: 4% for rear-wheel drive, 7% for front-wheel drive, and 23% for four-wheel-drive cars whose centre coupling sends torque to the front axle only after rear slip (like the Nissan R32).
- Cold tyres cost another 3–4%, as in Assetto Corsa: on warm tyres, Kunos's cars reach `1.08 ×` the claim.

## Circuits

Of the 259 circuit folders, 239 convert, including all 21 of Kunos's own circuits. Across them, 697 of 711 layouts convert (8 share the same road and models as another layout and are built once).

### What stops a circuit

| Folders | What the import says | What it means |
|---|---|---|
| 7 | not a whole circuit: it has no 3D models, only the layout's AI lane and settings | An update for a circuit installed separately (check its readme for the base track). Convert that circuit's folder instead. |
| 7 | not a whole circuit: it has no 3D models and no AI lane, only settings, cameras or extension configs | An add-on for a circuit installed separately. |
| 3 | not a whole circuit: the models its models INI names are not in its folder | An update referencing models from another circuit. |
| 2 | its course spreads over 13 by 15 km or more, a whole region's map: too large to convert as one circuit | Building it would exceed the converter's ~12 GB memory cap. |
| 1 | it has no AI lane, and the road in its models doesn't close into a loop to drive | No lane or closed road loop tells the converter where the course runs. |

Within convertible circuits, 6 individual layouts fail: 3 point-to-point runs without enough space around the road to close them into a loop, and 3 layouts of one region map (Targa Florio) that are too large to build.

### How layouts get their course

Most layouts use their own AI lane (`ai/fast_lane.ai`). Of the rest:

- 27 are point-to-point and convert as start-to-finish runs, listed as hill climbs.
- 23 lack a usable lane and trace their course along the road geometry; the importer warns you to test-drive and verify the route.
- 19 lack their own lane and borrow another layout's lane along the same road (reversing it where needed).
- 9 have a lane crossing non-road surfaces (run-off, gravel), which are promoted to drivable road.

### Models

Models repositioned or rotated by `models_<layout>.ini` are drawn at each configured placement and treated as drivable surfaces where marked as physics geometry: 49 circuits place models this way, and one (Siracusa) places its road mesh. Dynamic moving and animated objects are omitted (844 models across 70 circuits), and 214 models across 13 circuits are referenced in their INI but missing from the folder.

### Values the mods didn't say

Fields the importer had to guess across the 723 layouts scanned (the easiest metadata for modders to supply):

| Value | Layouts | Where a mod sets it |
|---|---|---|
| Description | 65% | `ui_track.json` `description` (more than the circuit's name) |
| Author | 32% | `ui_track.json` `author` |
| Layout name | 23% | the layout's `ui_track.json` `name` |
| Country | 6% | `ui_track.json` `country` |
| City | 4% | `ui_track.json` `city` |
| Kerbs and lane width | 3% | derived from the models when the AI lane cannot supply them |

### Size and time

Import time without the racing-line optimiser: median 70 s, 90% under 5 minutes, longest 30 minutes (the Nordschleife's many layouts). Package size: median 57 MB, 90% under 274 MB.

## Measuring your own library

The survey reads an Assetto Corsa `content` folder without modifying it. Do not commit its output to the repository, as the rows list your local mods. Run it from a clone:

```bash
# Full car import: physics with test lap, body, liveries, and sound (~1 minute per car)
npx tsx scripts/verify/ac-corpus.ts full cars <content>/cars --out cars-full.jsonl [--shard 0/4]

# Car physics only (skips test lap): base models, omitted values, and claims (seconds per car)
npx tsx scripts/verify/ac-corpus.ts cars <content>/cars --out cars.jsonl [--shard 0/4]

# Full circuit conversion without the racing-line optimiser (1–2 minutes per circuit)
npx tsx scripts/verify/ac-corpus.ts full tracks <content>/tracks --out tracks.jsonl [--shard 0/3]

# Generate this page's tables (use --before to diff against an earlier run)
npx tsx scripts/verify/ac-corpus-report.ts cars.jsonl tracks.jsonl [--before old-cars.jsonl,old-tracks.jsonl] --out coverage.md
```

`--shard i/n` splits a run across parallel jobs. Re-running specific folders with `--only a,b` replaces their rows from an earlier run. Generate reports for full imports and physics-only runs separately: both key cars by folder name, so combining them into one report lets the later file overwrite the earlier one. Pass `--before` after a converter change to list any regressions first.
