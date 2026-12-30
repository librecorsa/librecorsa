# Driving, setups, weather, and 2026 rules

LibreCorsa models tyre thermodynamics, standing water and aquaplaning, evolving track rubber, FIA 2026 active aerodynamics and hybrid deployment, and class-specific garage setups on top of its 500 Hz rigid-body simulation.

## What is always simulated

There are no realism levels: tyre wear, flat spots, tyre temperatures and rain are always simulated in full. To make a car easier, use the driving aids: the assist level, traction control, and ABS under **Settings > Driving**.

Cars without tyre blankets in their regulations leave the garage on cold tyres and cold brakes. Standing and rolling race starts follow a formation lap, so tyres and brakes start warm on the grid.

All races are sprints. Cars carry their chosen fuel load as fixed ballast, unless a race has **Fuel use** on: then every car starts with fuel for the distance plus one lap and gets lighter as it burns it.

## Tyres, temperatures, and wet grip

Each tyre computes grip across three lateral tread strips (inner, middle, outer) from vertical load, tread surface/bulk/carcass temperature, hot inflation pressure, camber, wear, and water film depth.

**Steering feel at the limit:** Self-aligning torque in your wheel comes from each front tyre's pneumatic trail. Through normal cornering it builds steadily; near the limit it falls away like a brush tyre (as the trailing edge of the contact patch begins to slide), lightening the wheel just before peak front grip. This changes only wheel feedback, not car handling or lap times. For a side-by-side comparison, load `/play?ffbtrail=linear` to restore the earlier linear trail fade.

### Compounds and water-clearing capacity

| Compound | Dry grip (vs. slick) | Wet film grip | Water cleared at 200 km/h | Initial groove depth | Working window shift | Dry wear / heat penalty |
| :-- | --: | --: | --: | --: | --: | :-- |
| **Slicks** (Soft / Medium / Hard) | `100%` | `54%` | `0.42 mm` | `0 mm` | Baseline | `1.0×` wear · `1.0×` heat |
| **Intermediate** | `90%` | `78%` | `1.25 mm` | `2.5 mm` | `-30 °C` (F1 peak `75 °C`) | `3.0×` wear · `1.35×` heat |
| **Full wet** | `82%` | `79%` | `2.65 mm` | `5.5 mm` | `-42 °C` (F1 peak `70 °C`) | `4.0×` wear · `1.50×` heat |

Wet-tyre behaviour on track:

- **Water thresholds:** Track state shifts from **Damp** (`> 0.08 mm`) to **Wet** (`> 0.5 mm`) to **Standing water** (`> 1.5 mm`). As a rule of thumb, the game's tyre calls switch to intermediates above `0.2 mm` on the racing line and full wets above `1.15 mm`.
- **Aquaplaning and tread wear:** Every tyre clears more water at lower speed (giving the contact patch more time to drain) and less as speed rises. Once water depth exceeds a tyre's clearing capacity, it rides up onto the film and loses up to 80% of its grip. Worn rain grooves lose up to 55% of their clearing capacity.
- **Steering feel in standing water:** Before full aquaplaning, a water wedge builds at the leading edge of the contact patch, shortening pneumatic trail and lightening self-aligning torque. Above `0.6 mm` of water, puddle drag also pulls the car asymmetrically when one side hits deeper water.
- **Dry-track penalty on rain tyres:** Running intermediates or full wets on drying asphalt overheats the soft silica blocks and accelerates tread wear (`3×`–`4×`) until you cool them on damp off-line patches or pit for slicks.
- **Tyre blankets:** Cars that race with blankets pre-heat tyres (up to `80 °C`, depending on compound) before leaving the garage. Toggle **Tyre blankets** in the Garage's **Tyres** tab.

## Weather and dynamic track evolution

### Weather and time of day

- **Weather presets:** `Clear`, `Overcast`, `Light rain`, `Heavy rain`, `Drying`, and `Dynamic` (seeded deterministically so multiplayer clients experience identical transitions). Sessions also support 5-node scripted weather schedules (`Start`, `25%`, `50%`, `75%`, `Finish`) across 11 sky-cover states from `Clear` to `Overcast storm`, with ambient temperature, humidity, and 8-point compass wind.
- **Time of day:** Eight presets (`Dawn`, `Morning`, `Noon`, `Midday`, `Afternoon`, `Golden hour`, `Dusk`, and `Night`) with clock speeds of `0×` (frozen sun; weather still advances in real time), `1×`, `5×`, `15×`, and `60×`. Sessions default to `Midday` (14:00), except night venues (such as Qiddiya Speed Park), which start at night unless you choose another time.

### Surface grip, marbles, and the wet line

The road surface is tracked across 64 sectors per lap:

- **Starting rubber presets:** `Green` (`8%` rubber), `Light` (`30%`), `Medium` (`50%`), `Natural` (`65%`, default), `Heavy` (`80%`), and `Saturated` (`95%`), with progression rates of `0×` (static), `0.5×`, `1×`, `2×`, and `5×`. Time trials and the weekly challenge lock the track to fully rubbered-in dry grip with no marbles or wash-off.
- **Rubber buildup and marbles:** Cars on-line lay rubber into the racing groove to boost dry grip while shedding marbles off-line that reduce grip and briefly coat tyres when you run wide.
- **Rain wash-off and drying line:** Heavy rain rinses rubber back down toward `35%`. As rain eases, cars clear water from the racing line first, forming a visibly darker, higher-grip dry ribbon before the rest of the track drains.
- **Wet groove inversion ("the wet line"):** Above `0.18` wetness, polished rubber on the dry racing line seals the asphalt pores and becomes *slicker* than unrubbered tarmac beside it, rewarding wider wet-line entries and exits.

## 2026 F1-style active aero and hybrid rules

Open-wheel cars follow era-appropriate overtaking rules by model year:

- **2026 onward (`straight-mode-2026`):** Active aero **Straight Mode** and **Overtake Mode** hybrid deployment (`lc26`, `f12026-car`).
- **2011–2025 (`drs-rear`):** Rear-flap DRS inside DRS zones only (`lc25`, which also models 2025 MGU-H and ground-effect ride-height maps): unrestricted in practice, and in races limited to cars within `1.0 s` at the detection point after the leader completes 2 laps.
- **Pre-2011 (`none`):** Fixed wings; flaps stay closed (for example, **F1 2007**: 2.4 L naturally aspirated V8 to 19,000 rpm, grooved tyres, traction control, no ABS, no ERS or DRS, with 11 teams and 26 driver liveries).

### Active aero: Z-Mode and X-Mode (Straight Mode)

On 2026 cars, pressing **Active aero** (`X` on keyboard, `Y` / `△` on controller) switches between **Z-Mode** (high downforce for corners) and **X-Mode** (low-drag Straight Mode):

- **Where flaps open:** Both front and rear flaps open on every designated straight at least `250 m` long (radius `≥ 800 m`, bridging gentle kinks up to `100 m` long with radius `≥ 500 m`) with **no gap requirement** to the car ahead.
- **Pre-queueing:** A HUD notice appears `150 m` before a Straight Mode zone. Pressing the flap button up to `250 m` before the zone queues activation (held for up to `12 s`) and opens the flaps as you cross the activation line.
- **Low Grip Conditions and wet lockout:** Above `0.2 mm` of racing-line water, race control declares **Low Grip Conditions** (cleared below `0.08 mm`). Under Low Grip Conditions, rear flaps lock out above `0.25` wetness, only the **front flaps** open, and activation zones shift `50 m` down the straight. Under open-wheel race rules, local yellow-flag zones also lock out flaps and Overtake Mode.

### 350 kW MGU-K, 4 MJ battery, and Overtake Mode

The 2026 power unit pairs a 1.6 L V6 turbo with a `350 kW` MGU-K, a `4 MJ` usable battery window, and an `8.5 MJ` per-lap harvest limit (with full-throttle superclipping up to `350 kW` at the end of long straights). From a standing start, MGU-K deployment unlocks at `50 km/h` and follows the FIA 2026 speed taper:

- **Standard deployment:** Up to `350 kW` through `290 km/h`, tapering linearly to `100 kW` at `340 km/h` and `0 kW` at `345 km/h`. On circuits with `250 kW` power-limited race sectors, electrical output caps at `250 kW` up to `310 km/h` before tapering to `0 kW` at `345 km/h`.
- **Overtake Mode (`Z` on keyboard; Automatic Overtake on by default):** Holds full `350 kW` to `337.5 km/h` before tapering to `0 kW` at `355 km/h`, and raises the lap's energy harvest allowance by **`+0.5 MJ`** (to `9.0 MJ`).
- **Boost (`Space` / `Shift` hold, or `B` latch):** Overrides automatic energy-management cuts and superclipping to deploy or hold MGU-K power on demand. In a race, Boost caps at your current power at activation or `150 kW` (whichever is higher); under **Low Grip Conditions**, Boost only holds current deployment.
- **Low-speed street circuits (Rev 1 curves, e.g., Monaco):** Standard deployment tapers from `350 kW` at `200 km/h` to `0 kW` at `300 km/h`; Overtake Mode tapers from `200 km/h` to `150 kW` at `300 km/h` and `0 kW` at `310 km/h`.
- **Earning Overtake Mode in a race:** Cross the Overtake Detection Line within `1.0 s` of the car directly ahead on track (including lapped cars) to unlock Overtake Mode from the Activation Line through the entire next lap. In practice and qualifying, it is always available.

## Garage and car setups

Open **Garage** from the menu or pause screen to tune your car, save setups, or exchange them via `LC1-` share codes and `.json` files (see [Sharing a car setup](ONLINE.md#sharing-a-car-setup)). Each car uses one of two class setup sheets anchored to its physical baseline:

### F1 setup sheet (`lc26`, `lc25`, `f1-2007`, `f12026-car`, and F1 mods)

| Tab | Adjustable parameters |
| :-- | :-- |
| **Aerodynamics** | Aero package selector, front wing (`0`–`50`), rear wing (`0`–`50`) |
| **Transmission** | On-throttle diff (`1`–`12`), off-throttle diff (`1`–`12`), engine braking (`50%`–`100%`) |
| **Suspension geometry** | Front & rear camber, front toe (`-0.50°` to `+0.30°`), rear toe (`-0.10°` to `+0.50°`) |
| **Suspension** | Front & rear springs (`1`–`41`), front & rear anti-roll bars (`1`–`21`), front & rear ride height (mm) |
| **Dampers** | Slow & fast bump and rebound dampers (front & rear) |
| **Brakes** | Brake pressure (`80%`–`100%`), front brake bias (`50%`–`70%`), brake migration (`0%`–`6%`) |
| **Tyres** | Compound selector, live tyre readouts, tyre blankets toggle, cold tyre pressures (psi) |
| **Electronics** | Starting assists and electronic tuning dials |
| **Fuel** | Starting fuel ballast (kg) |

### GT3 and closed-wheel setup sheet (GT3, prototypes, classics, road cars)

Closed-wheel cars share a unified sheet that shows only the hardware each car has (wings and aero packages only on winged cars, third/heave springs only on prototypes fitted with them, and gear sets only on cars with selectable ratios):

| Tab | Adjustable parameters |
| :-- | :-- |
| **Tyres** | Compound selector, live tyre readouts, tyre blankets toggle, cold pressures (psi), front & rear toe, front & rear camber |
| **Electronics** | Starting ABS, TC, and slip-angle traction dials (where fitted) |
| **Mechanical grip** | Front & rear ARBs (`1`–`21`, plus `0` = Detached where supported), brake power (`80%`–`100%`), brake bias, brake-by-wire migration (where fitted), engine braking (where fitted), steering ratio, wheel rates (N/mm), bump-stop rates & ranges, corner packers (mm), diff preload (Nm), and gear ratio set (where fitted) |
| **Third elements** *(prototypes with heave springs)* | Front & rear third springs, third packers (mm), and slow/fast third bump & rebound dampers |
| **Dampers** | Slow & fast bump and rebound dampers (front & rear) |
| **Aero** | Aero package & rear wing clicks (`0`–`10`, winged cars only), front & rear ride height (mm), front & rear brake ducts (`0`–`6`), radiator opening (`1`–`7`, where fitted) |
| **Fuel** | Starting fuel ballast (litres and kg) |

You can also adjust live in-car dials on track, such as brake bias and differential `entry`, `mid`, and `exit` settings, from the **MFD**'s **Car** tab (`O` to toggle, `Enter` or `I` for the next tab and the arrow keys to move by default, or your own keys from **Controls > Keyboard**; on a controller, tap `B` / `○` for the next tab and hold to open or close). Up and down pick a dial, left and right change it; the **Info** tab shows relative timing, standings, tyres, and battery energy where fitted.

## Race starts, pit stops, and Virtual Safety Car

- **Standing starts:** **Assisted** launch holds the car on the grid until lights out. **Manual** launch requires holding the clutch and target revs until lights out; reaction time is measured, and moving early triggers a `+5 s` or `+10 s` jump-start penalty.
- **Rolling starts:** An automatic formation limiter holds pace (~`65 km/h`) while preserving full braking, paired with a live pace bar on every HUD (`slow` / `hold` / `fast`), a `"GET READY"` notice, and a `3-2-1` countdown approaching the start/finish line.
- **Pit stops:** Circuits with a pit lane support pit stops in practice, AI races, and Career mode. The pit speed limiter (`\`) engages automatically inside the speed-limit zone (speeding draws a `+5 s` penalty). Use the MFD **Pit** tab (`O` / `I` on keyboard, or controller D-pad) to pick a stop plan, next tyre compound, and damage repairs; a plan sets tyres and repairs together. Stopping on the same compound still fits fresh tyres, and mandatory pit stops can be required in race setup and career series. Selecting **Box this lap** draws a blue guide line from the racing line into pit entry and down to your pit box (with chevrons over the final metres), even with the racing line off; it clears once you stop or cancel the call, and can be turned off under **Settings > Driving > Pit guide**.
- **Race length:** AI races run by lap count or time (10 to 60 minutes). When time expires, the leader finishes their current lap and everyone else finishes theirs, as after any chequered flag. The AI plans fuel and pit stops from an estimated lap count.
- **Virtual Safety Car (VSC):** In AI races, retired cars on track or persistent double-yellow hazards trigger a VSC. Cars pace to ~`65%` of their racing speed (`65`–`216 km/h`) against a live delta with overtaking and aero/overtake aids locked out. The AI cars hold station behind the car ahead, so keeping a positive delta never costs you a place (unless you stop or crawl). Sustained speeding draws a `+5 s` penalty, and green resumes `10`–`15 s` after `"VSC ending"`.

## Career mode

Career mode is a merit-based championship ladder across two disciplines, each with regional calendars, persistent AI rivals, test days, bonus objectives, and season-by-season promotion. There is no currency, budget, or contract system: finishing inside a series' promotion places unlocks the next tier directly.

### Disciplines and progression ladders

Every series runs on circuits with pit lanes. In two-car series (**GT3** and **Can-Am Legends**), you choose your car in pre-season and the AI field races the same model. Regional tiers offer **Americas**, **Europe**, and **Asia-Pacific** calendars.

#### Road ladder

| Tier | Series | Region | Car(s) | Default grid | Full distance | Promotion cutoff | Mandatory pit stops |
| :-- | :-- | :-- | :-- | --: | --: | :-- | :-- |
| **0** | **Club Cup** | Americas / Europe / Asia-Pacific | Suzuki Liana 1.6 | 8 | 40 km | Top 3 | None |
| **0** | **Coupé Cup** | Americas / Europe / Asia-Pacific | VW Scirocco GTX 16V | 8 | 40 km | Top 3 | None |
| **1** | **Touring Cup** | Americas / Europe / Asia-Pacific | Nissan R32 JTCC | 8 | 60 km | Top 3 | None |
| **2** | **Classic GT** | Global | Nissan R33 JGTC | 10 | 90 km | Top 4 | 1 stop on Long / Full |
| **2** | **Prototype Cup** | Global | MTRacing 496R | 10 | 80 km | Top 4 | 1 stop on Long / Full |
| **3** | **GT3** | Americas / Europe / Asia-Pacific | BMW M4 GT3 Evo or Mercedes-AMG GT3 Evo | 10 | 120 km | Top 4 | 1 stop on Medium / Long / Full |
| **4** | **Endurance Prototypes** | Global | LC-LMDH | 10 | 240 km | Top 4 | 1 stop on Short / Medium; 2 on Long / Full |
| **5** *(Final)* | **Grand Prix** | Global | LC26 Prototype | 12 | 305 km | Top 3 | 1 stop on Medium / Long / Full |

Both **Club Cup** and **Coupé Cup** promote into **Touring Cup**, which branches into **Classic GT** (leading to **GT3**) or **Prototype Cup** (opening both **GT3** and direct entry to **Endurance Prototypes**).

#### Historic ladder

| Tier | Series | Car(s) | Default grid | Full distance | Promotion cutoff | Mandatory pit stops |
| :-- | :-- | :-- | --: | --: | :-- | :-- |
| **0** | **Procar Series** | BMW M1 Procar | 8 | 60 km | Top 3 | None |
| **1** | **Group 4 Classic** | Porsche 934 Turbo RSR | 10 | 100 km | Top 4 | 1 stop on Long / Full |
| **2** *(Final)* | **Can-Am Legends** | Chaparral 2D or Chaparral 2D 427 | 10 | 150 km | Top 3 | 1 stop on Long / Full |

Mandatory pit stops are capped by lap count so the field can spread its stops: a race needs at least **5 laps** for 1 mandatory stop and **8 laps** for 2.

### Season setup, race settings, and weather

Each season starts in **pre-season**. Until you start the season, you can switch freely among unlocked series at your current tier (for instance, changing region or switching between Club Cup and Coupé Cup at Tier 0) and configure the settings that lock once round 1 opens:

- **Locked at season start:** Series, car (in two-car series), **Season length** (`Short` 40%, `Medium` 60% default, `Long` 80%, `Full` 100% of the calendar, minimum 3 rounds), custom circuit picks from the series calendar, **Grid size** (`4`–`12`, up to the series default), and **Mulligans** (`0`–`6`, default `3`).
- **Adjustable before any round:**
  - **Race length:** `Short` (`25%`, default), `Medium` (`50%`), `Long` (`75%`), or `Full` (`100%`) of the series' full race distance (clamped to `3`–`60` laps).
  - **AI level:** `Low` (`-16` skill), `Medium` (`-8`), `High` (series baseline), or **`Expert`** (`+7`, default for new careers).
  - **Damage:** `Off`, `Reduced` (default), or `Full`.
  - **Qualifying:** `Off`, `3`, `5` (default), or `10` minutes, with free flying-lap restarts and **End qualifying** in the pause menu. With qualifying off, you start from the back of the grid.

Round weather and time of day are seeded deterministically from your career seed so re-running a round keeps identical conditions. Most rounds are clear daytime sessions; **Touring Cup**, **GT3**, **Endurance Prototypes**, and **Grand Prix** also include occasional overcast or light-rain rounds, and night circuits always run at night. Road, classic, and prototype AI opponents run race-length-audited drive plans (with faster 3600°/s plan steering and 0.5 m defensive reach) where those plans improve pace cleanly, and drive their own lines elsewhere (see [Race AI, contact, and damage](race-ai.md)).

### Test days

Before starting a season (on round 1's circuit) or before any upcoming round, you can run an optional **Test day** in that season's car. Test days track total laps and your best clean lap against a **promotion-pace target lap**, computed from the qualifying pace of the AI rival holding the last promotion spot at your current AI level. Results stay saved on the season per circuit and car.

### Points, persistent rivals, and promotion

- **Championship points:** Top-10 F1 scale (`25, 18, 15, 12, 10, 8, 6, 4, 2, 1`; DNFs and disqualifications score `0`). Ties break by wins, then podiums, then best single race finish.
- **Mixed grids:** In a series with several cars (GT3, GTE, GT1, hypercars, Can-Am, stock cars), the rivals are spread over the series' cars as the season starts, as many in each as fit, and keep them all season. Each car laps at its own pace, in qualifying and in the race. A season that started before this came stays in one car to its end. On a phone or tablet a race has two car models at most.
- **Persistent rivals:** Starting a career generates **48 fictional AI drivers**, each with their own pace rating, aggression, consistency, race number, and three-letter code (never clashing with yours). When you earn promotion, up to **3 top-finishing rivals** move up with you.
- **Promotion, retries, and career end:** Promotion places scale proportionally if you reduce grid size. Finishing inside the cutoff unlocks the next tier; earning promotion in the final series (**Grand Prix** or **Can-Am Legends**) completes the career. Missing promotion starts another attempt in the same series (up to **3 attempts** total); missing three times in one series ends the career.

### Mulligans, bonus objectives, and career score

- **Mulligans:** Restarting a round or retiring early spends a mulligan to re-run the round without recording a result. Leaving an active career round (including closing the tab mid-race) settles it on your next visit as a mulligan if one remains, or as a DNF (last place, `0` points, with the field simulated) if none remain. Allowing fewer mulligans earns a season score bonus (`(6 − allowed) × 300`).
- **Bonus objectives:** Starting a season draws **3 objectives** from distinct categories (qualifying pace, finishing/consistency, leading laps or fastest lap, and clean races or ≥ 90% lap completion; qualifying objectives are excluded when qualifying is off).
- **Career score:** Each race awards points for finishing position, grid spot, laps led, lap completion, clean driving (`0 s` penalty full bonus; `≤ 3 s` partial), and podiums, multiplied by a challenge multiplier combining **AI level** (`8` / `14` / `20` / `26`), **Damage** (`0` / `1` / `3`), and **Race length** (`0` / `2` / `4` / `6`). At season end, championship position, points, completed bonus objectives (`2,000` each), first-attempt promotion bonus (`10,000`), and mulligan bonus are summed and multiplied by the attempt multiplier (`6×` on attempt 1, `5×` on attempt 2, `4×` on attempt 3).

### Saving and resuming

You can maintain multiple active careers across both Road and Historic ladders. Progress saves automatically in your browser (`librecorsa.career`) after every setting change, test day, round start, and race finish, and syncs across devices when signed in to an optional [account](ONLINE.md#accounts). Completed seasons live in your career's **History** tab with full round results, standings, objectives, and score breakdowns.

## Hill climb weekend

A weekend for one car, or for four, on any hill climb circuit: Goodwood (where it is called the Festival Weekend), Borgloh, and hill climbs from mods. Open it from the title menu. It saves after every run, so you can stop at any time and go on later.

### Classes and entries

Cars are timed in six classes, sorted by pace: road cars, classics, touring cars, GT, prototypes and formula cars. Each class has 12 entries. A mod car runs in the class of the car whose physics it uses.

- **One car:** your current car runs for its class trophy, in about 10 minutes.
- **Full festival:** one car in each of four places (road and touring, historic, GT, prototype and formula). Each class has its own trophy, and points from every shootout (`10-8-6-5-4-3-2-1`) decide the **Driver of the Festival**. Five rivals enter the same classes as you, and each is stronger in some than in others.

### The three days

- **Friday, practice:** as many runs as you like, on a green road. You can skip it.
- **Saturday, qualifying:** two timed runs per car. Your best clean run counts, and the best eight go through.
- **Sunday, shootout:** one run each, slowest qualifier first. The other runs are shown as on television: each rival's car is filmed at the start, both gates and the finish, with the order, the gaps and the clock on the picture. The cameras stay with a car that may take the lead. Go on to the next run or skip to your own at any time.
  - **Your turn:** you wait in your car behind the one before you, watch it leave, see its whole run on the TV cameras, and roll up to the line for the marshal's count. **Go to the start** skips it. If that car stops on the way, you wait until the road is clear. A hill with no road behind its start line has no queue.
  - **Leading:** while your time is the best, the cameras come back to you and your car by the finish after each run, until it is beaten or you have won.
  - With reduced motion, where a car's model can't be loaded, or on Ultra before your first run since opening the game, the times appear without the film, the queue and the shots of you.

The road rubbers in over the weekend, and the light goes from Friday morning to Sunday evening. Three weather choices: **Classic** (mostly dry), **Dry**, and **Changeable** (showers and a drying road). The paddock shows the chance of rain for the days to come. Between runs you can change the setup and tyres freely, and the car is repaired.

### Runs

- The marshal holds the car at the line, counts `3-2-1` and shows the green light. Leaving before it means the run has no time.
- A run has no time once all four wheels leave the track or the car touches a barrier. A car that is wrecked or left before the finish has none either.
- Flashbacks work in practice only, and ghosts in practice and qualifying. Damage is **Reduced** by default.
- **Mulligans** (0 by default, up to 6) take back a qualifying or shootout run.
- After the finish, brake to a stop on the run-off. The camera then circles the car, and the finish card offers the paddock, the next run where one is left today, and **Watch the run**, a replay from the start on the TV cameras.
- People stand along the road on Medium graphics and up, and cheer cars away and home. You hear them on any setting, through the game's volume.
- Clean runs also count for your best times and the online leaderboard, like any other run.
- The weekend sets the weather, time of day and grip for its own runs. Your own settings come back when you leave.

### Rivals

The rivals don't drive on the road with you: their times are calculated for each car, on the same road as yours, from the car's grip and power, the gradient, and the quickest laps players have driven.

- **Adaptive** (default): the best rival in your class is about 0.5 % quicker than your best run, and the eighth about 2.5 % behind that rival. Your record in the car counts too, and more running can only make the rivals quicker, so holding back on Friday gains next to nothing. Sunday's times are fixed before the first run.
- **Rookie** to **Alien**: a fixed level. At Alien, the best rival in each car is as quick as the quickest clean lap players have driven in it, or as the calculated time where hardly anyone has.

The weekend, trophies and class records are saved in your browser (`librecorsa.hillclimb`) and sync with an optional [account](ONLINE.md#accounts).

## Cameras, HUD, replay, and voice spotter

- **Cameras:** The default driving camera is **T-Cam (`tv_pod`)**. Press `C` to cycle driving views (`F7` for free camera, `F8` for trackside TV camera), or hold `C` (or press `Alt` + arrow keys) to adjust cockpit seating. On a controller, the right stick looks around in in-car views.
- **Head movement:** **Locked** by default under **Settings > Display > Camera** (the driver's eye stays fixed to the car). **Natural** lets the head move with pitch and roll and turn slightly into corners.
- **Helmet cam:** Off by default under **Settings > Display > Camera** (head motion can cause motion sickness for some players). With **Head movement** on **Natural**, the driver's head responds to g-forces (forward and down under braking, back under acceleration, outward in corners, and downward over bumps), and in open-wheelers shakes in the wind at high speed like onboard helmet footage. **Helmet cam strength** scales the effect. Never used in VR.
- **Halo pillar:** On the LC26 and LC25 you can hide the halo's middle pillar from the driver's view: **Settings > Display > Camera > Halo pillar**, or hold `C`. It only changes what you see from the cockpit; other cars and the outside cameras keep it.
- **HUD layouts:** 17 layouts ship out of the box with **Blade** as the default (including a bottom-left live input trace when no force-feedback wheel is active), plus a layout editor to move, resize, or hide widgets and touch controls. On phones, an optional tyre temperature and wear panel can be enabled in the editor. Career pre-race shows, offline AI full-screen podiums, and broadcast event cards can each be toggled under **Settings > HUD > Race messages**.
- **Instant replay and Flashback:** Press `T` to open instant replay. In offline sessions, press `F` (or click **Flashback**) inside replay to rewind and resume driving from that moment (invalidating the current lap in practice and time trials).
- **TV coverage in replays:** A race replay watched from its start is directed like a broadcast. **TV director**, at the top of the replay's camera list, picks the car and the camera; picking a view or a car yourself takes over. **TV graphics** adds a timing tower, driver cards and a race clock in one of three looks (**Grand Prix**, **Endurance** and **Sprint**), or none. Exported clips include both.
- **Your own TV cameras:** **Camera desk** (the camera button on the replay bar) opens the editor. Fly the free camera to a spot, then press **New camera**: it goes on air from where the car is and turns with it. **Pin this view** sets its place, angle and lens at another point on the lap, and **Record a path** makes it follow the way you fly. Your cameras are kept per circuit on this device. **Save file** and **Open file** use [CamTool](https://github.com/tmeedend/camtool)'s format, so files made in CamTool 2 or 3 for the same circuit open here.
- **Voice spotter:** Off by default under **Settings > Audio**. When enabled, it calls nearby cars (`"car left"`, `"car right"`, `"three wide"`, `"still there"`, `"clear"`) using three **Kokoro-82M** (Apache-2.0) voices (**George**, **Emma**, and **Adam**) with an optional pit-wall radio filter.
