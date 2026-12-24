# Audi RS 5 DTM

The Class 1 touring car of the 2019 and 2020 DTM seasons: a carbon monocoque under a road car's outline, a two-litre
turbo four, no driving aids. The model, its livery, the parameters and the display are the project's own work, built
from the published regulations, data sheets and photographs. It is not an Audi product, and the car isn't in the
registry: this page says what is here and what is left to connect.

| | 2019 | 2020 |
|---|---|---|
| Engine | 2.0 l inline four, one turbo, 3.5 bar absolute, 9500 rpm | the same |
| Fuel flow limit | 95 kg/h | 90 kg/h |
| Power | 612 PS (published: more than 610) | 580 PS (published: 580) |
| With push-to-pass, 100 kg/h | 644 PS (published: 640) | 644 PS (published: 640) |
| Push-to-pass | 12 uses a race, 5 s each | 24 uses, one a lap, not for the leader |
| Weight | 1070 kg with driver, no fuel | the same |
| Driving aids | none: no ABS, no traction control | none |

Files:

- Model: `scripts/cars/build_audi_rs5_dtm.py` and `scripts/cars/audi_rs5_dtm/`
- Parameters: `scripts/cars/audi_rs5_dtm/physics.toml`, checked by `check_physics.py` beside it
- Display: `src/lib/render/ddu10/`, checked by `scripts/verify/verify-ddu10.ts`
- Suspension arms: `src/lib/render/suspension-arms.ts`, checked by `scripts/verify/verify-suspension-arms.ts`

![Front three-quarter](audi-rs5-dtm/renders/front34.jpg)
![Rear three-quarter](audi-rs5-dtm/renders/rear34.jpg)
![Side](audi-rs5-dtm/renders/side.jpg)
![The driver's view](audi-rs5-dtm/renders/cockpit.jpg)

## Build the model

```bash
pip install bpy numpy pillow
```

```bash
python3 scripts/cars/build_audi_rs5_dtm.py --renders artifacts/audi-rs5-dtm/renders
```

This writes `public/cars/audi-rs5-dtm/model/audi-rs5-dtm.glb`, which stays out of git like every car model. About
288 000 triangles, 11 MB; 4.9 MB after `scripts/cars/compress-car-glb.mjs`. The first run takes two or three minutes,
because it meshes the body; later runs reuse that shell from the system's temporary folder.

- **Body**: 4.958 m long, 1.950 m wide, on a 2.750 m wheelbase, inside the regulations' volumes: splitter, dive
  planes, side channels, diffuser, and the single-plane rear wing.
- **Wheels**: 300/680 front and 320/710 rear slicks on 18 inch centre-lock rims.
- **Livery**: an original design without sponsors or a driver's name. The four-ring badges are Audi's trademark. They
  are two nodes, `BADGE_RINGS_FRONT` and `BADGE_RINGS_REAR`, and `--no-badges` builds the car without them.
- **Cockpit**: laid out after photographs of the BMW M4 DTM and Audi RS 5 DTM: monocoque sides, cage, the wheel with
  only the controls article 10.12 allows on it, the brake balance dial, keypad and switch console, and the rear-view monitor.

## What moves

The parts are nodes of their own in the model, and the game's code for ported cars (`src/lib/ported-car-model.ts`) moves
them once the car is registered:

| Part | Nodes | Moved by |
|---|---|---|
| Wheels, tyres, discs | `WHEEL_*` | spin, steering, travel and tyre squash |
| Uprights, callipers, brake ducts | `HUB_*` | steering and travel, without the spin |
| Wishbones, track rods, toe links, pushrods, drive shafts | `ARM_*` | the wheel's travel and steering (player's car; opponents' stay still) |
| Rear wing | `WING` | DRS: 17° in 0.15 s, about the axis in the regulations' drawing. The rules allow 18° at most and no less than -8°; the time is an estimate |
| Brake lights | `lc_brake_light_led` | the brake pedal. They flash, as article 8.3 requires; the rate, 4 Hz, is an estimate |
| Rain light, headlights, tail lights | `lc_rain_light_led`, `lc_headlight_*`, `lc_taillight_ring` | rain and the lights switch |
| Wiper | `WIPER` | the windscreen's rain effect, with the entry given under "Connect it to the game" |
| Steering wheel, shift lights, display, mirrors | `STEER`, `REVLED_*`, `MIRROR_*` | steering, engine speed, the display's code, the mirror cameras |

![Suspension without the wheels, and the wing with DRS shut and open](audi-rs5-dtm/renders/moving.jpg)

The suspension is drawn on the points in `physics.toml`, so a physics engine that uses them moves the wheels the way the
arms allow. The wheels go straight up and down in the game's rig: camber and toe change with travel in `physics.toml`'s tables,
but not on screen.

**What doesn't move**: doors, bonnet, pedals, shift paddles, and the rockers and dampers inside the body, which aren't
modelled.

## Parameters

`physics.toml` holds the car in SI units, with the unit in each name, and no game code. Every value is marked:

- `[spec]`: from the regulations, a data sheet or a manufacturer's statement
- `[derived]`: worked out from those
- `[est]`: an engineering estimate
- `[measured]`: heard in recordings of the 2019 car (see [Sound](#sound))

**What is estimated**: tyre curves, downforce and drag, spring, bar and damper rates, inertias, the balance and the shape
of the torque curve were never published. They are set so that the whole car reaches the published figures, so tune them
first if you find better data.

The torque is the smaller of what the boost and the fuel flow allow. That gives the real car's character: torque
peaks at about 6000 rpm, and from 6500 rpm the power is nearly flat.

```bash
python3 scripts/cars/audi_rs5_dtm/check_physics.py
```

This checks the tables, solves the suspension points and drives the car through a small model of its own, not the game's
physics:

| | Model | Real car |
|---|---|---|
| 0–100 km/h | 2.6 s | 2.8 s |
| Top speed, DRS shut / push-to-pass and DRS | 291 / 306 km/h | about 300 km/h |
| Hockenheim GP, qualifying, 2020 | 1:30.0 | 1:28.405 (Rast, pole) |
| Hockenheim GP, race, 2019 | 1:31.4 | 1:30.927 (fastest lap) |

The two laps need `--lap` and OpenStreetMap data (© OpenStreetMap contributors); the script's help says where to get it. The
laps are a quasi-static estimate on a flat road with the least bent line, so they show the pace is right to about 2 %, not more.

## Display

The car's Bosch DDU 10 is rebuilt from its operation manual: 800 × 480 pixels, ten LEDs above and five on each side,
up to twelve pages, alarms, conditional colours, page and LED priorities, and the menu. The race page follows a photograph
of a car's display. The other pages, the alarm limits and all lettering are LibreCorsa's own; no Bosch artwork is used.

```bash
npx tsx scripts/cars/render-ddu10.ts artifacts/ddu10
```

This writes pictures of every page and `ddu10-demo.html`, a stand-alone page to try the display in.

![The display's pages](audi-rs5-dtm/renders/ddu10.jpg)

## Sound

The sound bank is cut from three recordings of the real 2019 car. Nothing in it is synthesised: the recordings are cut, filtered,
levelled, crossfaded, layered and played faster or slower, and in the cockpit neighbouring engine cycles are averaged to quieten wind and road noise.

**The bank isn't in the repository.** The recordings belong to their makers, and nobody has given permission to share them, so
neither the recordings nor the bank may be committed or put on a public server ([CONTRIBUTING.md](../../CONTRIBUTING.md)).
Ask the owners first. The repository has the script and the cut list, which rebuild the bank from the recordings:

| Name | Recording | Used for |
|---|---|---|
| `zolder` | [Zolder 2019, race 2, René Rast's onboard](https://www.youtube.com/watch?v=PZy4mnuSnE4), a 750-second cut of it | everything in the cockpit |
| `dyno` | [Turbo 610 HP Engine Sound, track, onboard and dyno test](https://www.youtube.com/watch?v=W8408csZ4WA) | outside at high revs |
| `shakedown` | [2019 Audi RS5 DTM Shakedown](https://www.youtube.com/watch?v=cU69DAigwfo) | outside: drive-bys, low revs, idle, backfires |

The cut list's times fit those exact files, so another cut of the Zolder video needs its times moved.

```bash
uv run --python 3.14 --no-project --with numpy --with scipy python3 -P scripts/audio/build_rs5_dtm_bank.py \
  --zolder zolder.webm --dyno dyno.webm --shakedown shakedown.webm --out public/cars/audi-rs5-dtm/audio
```

| Part | Files | |
|---|---|---|
| Engine sweeps | 4 | cockpit and outside, on and off the throttle: 204 s, which the game plays engine cycle by engine cycle |
| Engine loops | 40 | ten engine speeds from 2400 to 8900 rpm for each of the four, for the other cars and older browsers |
| Gear whine | 5 | three under power, two coasting |
| Gear shifts | 17 | nine up, eight down |
| Backfires | 14 | six in the cockpit, eight outside |

**What the recordings show**

- It idles at 2490 rpm and shifts up at about 8540. The limiter holds 8800 in first gear and the pit limiter 3870.
- Off the throttle the anti-lag turns the engine's note into a roar almost as loud as full power.
- The faint whistle at 6 to 9 kHz in the cockpit isn't the turbo. It follows the road speed, and its pitch fits a gear with 20 teeth on the
  gearbox's output shaft in every gear it can be heard in. The regulations allow one drop gear like that, 20:28.
- From outside at full revs the engine's note is about 290 Hz, as for any four-cylinder at 8800 rpm. Close to the car the second
  note, near 580 Hz, is about as loud, which makes it sound higher.

**What it lacks**

- No turbo or blow-off sound of its own: neither can be told apart in the recordings. Averaged over 81 lifts of the throttle there is no
  blow-off, only the anti-lag.
- The limiter from outside wasn't recorded. There the bank plays the dyno's highest revs 3 to 4.5 % faster.
- The dyno's recording is duller and steadier than the car on a track. It is filtered to the balance of the close drive-bys, and real
  drive-bys at the same revs are layered over it.
- The recordings hold only about a third of a second from outside under power between 3900 and 4700 rpm. The revs on either side fill that
  range, played up to 14 % slower or 20 % faster. The cockpit's cuts below about 6400 rpm and the outside's overrun below about 5600 get
  extra copies in the same way, by up to 20 %. In the cockpit the idle and slow rolling stand in for light throttle.
- Outside, the engine speeds given to the anti-lag cuts are estimates, because the roar has no clear note. The levels between the dyno and the
  trackside recordings, and the whine's level (raised above the recording's), are set by design.

`AUDI_RS5_DTM_SOUND` (`src/lib/sim/rs5-dtm-sound.ts`) declares the bank. To hear it along a drive without starting the game,
`scripts/audio/render-bank-drive.ts --car audi-rs5-dtm` plays it through the game's own sound code.

## Connect it to the game

1. **Physics**: read `physics.toml`. Its header gives the axes and the origin, and each formula stands beside its table.
2. **Display**: when the model has loaded, and every frame after:

   ```ts
   const device = new Ddu10(RS5_DTM_DDU10);
   const screen = Ddu10ModelScreen.attach(root, device); // null if the model has no such screen
   screen?.update({ rpm, gear, speedKmh, lapCount, lapTimeMs, lapFraction }, nowMs, buttons);
   ```

   Those six channels are enough; `Ddu10Channels` lists the rest, and a page shows dashes for one that is missing.
   Call `dispose()` when the car goes. `PortedWheelDash` can stay on: it also finds the lights through the `CAR` node's
   `revLeds`, but the display's own colours win. Dispose of the two in the reverse order you made them.
3. **Cameras**: the `CAR` node carries them. A car in the registry also needs an entry in `OVER_WHEEL`
   (`src/lib/render/onboard-views.ts`); `{ fromEye: [0, 0, 0.74], pitchDeg: -4, fovDeg: 58 }` clears the wheel by the
   model's measures but hasn't been tried in the game.
4. **Mirrors**: `MIRROR_0` is the rear-view monitor, `MIRROR_1` and `MIRROR_2` the door mirrors. The game draws on all three.
5. **DRS**: the wing opens while the telemetry's `activeAeroMode` is `"X_MODE"`.
6. **Wiper**: add this under the car's id in `WIPER_OVERRIDES` (`src/lib/render/windscreen-water.ts`). It is measured on the
   model, and the rubber stays on the glass over the whole sweep. The angle is an estimate:

   ```ts
   { pivots: [[0.5, -0.051]], inner: 0.147, outer: 0.735, parkDeg: 89, sweepDeg: 62, modelWiper: true, centred: true }
   ```

7. **Wheels and body**: hand the rig each wheel's `hubInCar` and `spinRad` (`TyreVisualState`) and the arms, uprights and
   tyres follow. The tyres clear the arches from 60 mm of droop to 45 mm of bump at the front and 55 mm at the rear, at full lock too;
   at full bump and full lock together the front ones only just do.
8. **Shift points**: `upshift_rpm` in `physics.toml` and `RS5_DTM_SHIFT_RPM` in `rs5-dtm-pages.ts` must agree;
   `verify-ddu10.ts` checks it.

9. **Sound**: put the bank in `public/cars/audi-rs5-dtm/audio/` (git ignores that folder) and give the car's registry entry
   `AUDI_RS5_DTM_SOUND`. Without the bank the car is silent. `verify-car-sounds.ts` then needs an entry for it, with `maxIdleRpm: 2600`.

The car hasn't been driven in the game: its movements were tried in the game's own rig code, and its sound in the game's own player,
outside a session.

## Sources

- [2019 DTM Technical Regulations](https://res.cloudinary.com/adacmkv/image/upload/2019_DTM_Technical-Regulations.en.pdf) (DMSB / ITR)
- Audi: [2019 car](https://audi-mediacenter.com/en/audi-in-the-2019-dtm-11408/audi-rs-5-dtm-more-power-revised-aerodynamics-11494),
  [2019 engine](https://www.audi.com/en/press-releases/lightweight-efficient-powerful-the-new-audi-turbo-engine-for-the-dtm-11412),
  [2020 car](https://www.audi-mediacenter.com/en/audi-in-the-2020-dtm-12651/audi-rs-5-dtm-master-of-its-class-12653),
  [2020 data sheet](https://www.audi-mediacenter.com/system/production/uploaded_files/16557/file/04bfb284965196159fb34fbfcb26a5730b139d0e/Technische_Daten_Audi_RS_5_DTM_2020_GB.pdf).
  Read as search extracts, because the pages themselves no longer opened
- Torque, 0–100 km/h and top speed: [CAR magazine](https://www.carmag.co.za/news/audi-builds-20-litre-four-cylinder-worth-450-kw/)
- [BMW on the Class 1 M4 DTM](https://newsroom.bmwgroup.com/global/stage-set-for-the-class-1-era-a-detailed-look-at-the-new-bmw-m4-dtm-for-the-most-powerful-dtm-ever)
- Push-to-pass and DRS: [2019](https://au.motorsport.com/dtm/news/push-to-pass-drs-2019/4324723/), [2020](https://au.motorsport.com/dtm/news/overtaking-aids-drs-increase-2020/4616904/)
- Lap times: [2020 pole](https://us.motorsport.com/dtm/news/hockenheim-rast-pole-muller-qualifying/4905112/), [2019 race](https://en.wikipedia.org/wiki/2019_2nd_Hockenheim_DTM_round)
- [Tyre pressures](https://www.touringcartimes.com/2018/09/07/dtm-hankok-introduce-minimum-tyre-pressure-level-safety-reasons/)
- Bosch DDU 10: [data sheet](https://www.bosch-motorsport.com/content/downloads/Raceparts/Resources/pdf/Data%20Sheet_70827659_Display_DDU_10.pdf),
  [operation manual](https://www.bosch-motorsport.com/content/downloads/Raceparts/Resources/pdf/Operation%20Manual_70834315_Display_DDU_10.pdf)
