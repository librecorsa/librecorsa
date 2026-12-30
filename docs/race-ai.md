# Race AI, contact, and damage

LibreCorsa's AI cars are driven by the same V4 physics as the player, layered with racecraft planning, human-like reaction delays after collisions, zone-based damage, and automated race control. The driving, contact and damage are Rust (`crates/lc-ai`); the page's field (`AiOpponentField`, `src/lib/sim/v4-ai-field.ts`) runs the lights, timing, racecraft, pit strategy, race control and results. All numeric thresholds below are tuning constants validated in headless race simulations rather than regulatory figures.

## Architecture layers

| Layer | Source files | Responsibility |
| :-- | :-- | :-- |
| **Line and speed** | `v4-field-link.ts` (the racing line), `crates/lc-ai/src/planner.rs`, `lock_line.rs` | Plans each car's speeds along its racing line from its measured limits, scaled by skill. The line is the one the quickest players drive (`player-lines.ts`) wherever the car laps better on it than on the circuit's own, at the share of its grip it stayed on the road with, alone and in races (`scripts/ai/player-line-grips.ts`). Where the line turns tighter than a car's full lock, that car takes a wider way round; where the road is too narrow for one (Monaco's hairpin, for the Audi R8 of 2001), the AI's car gets the extra lock it needs there. The player's car never does |
| **Vehicle control** | `crates/lc-ai/src/driver.rs` | Pure-pursuit steering and pedals on the full V4 vehicle model |
| **Driver reaction** | `crates/lc-ai/src/control.rs` | Post-impact reaction latency, catch-or-spin logic, braking to a stop, waiting for a safe gap, rejoining, and marshal recovery |
| **Racecraft** | `ai-racecraft.ts`, `AiOpponentField.planTraffic` | Chooses lateral lane offsets and speed caps based on surrounding traffic and flags |
| **Contact solver** | `crates/lc-ai/src/obb.rs`, `contact_box.rs` | Oriented-bounding-box impulses between cars, with off-centre yaw torque and impact-scaled caps |
| **Damage** | `crates/lc-ai/src/damage.rs` | Per-zone structural damage from impact normal velocity and contact point: aero loss, toe bend, grip loss, punctures, and retirements |
| **Race control** | `race-incidents.ts` | Fault attribution, time penalties, warnings, local yellow flags, and HUD steward notifications |

## Racecraft rules

- **Safe following:** Caps closing speed behind traffic ahead so a car can always brake cleanly into corners: `v ≤ v_ahead + √(2·6·(gap − 2.5))`, preventing pack pile-ups in heavy braking zones.
- **Overtaking:** Attackers stay in the slipstream until nose-to-tail distance drops to `3 + (0.9 + t)·closing` metres (where `t` is lateral lane-change time, plus `6 m` when approaching a corner), then pull out to pass. Once started, the move holds even after leaving the tow. The car commits to a side approaching the braking zone and pushes slightly harder once alongside. `passFeasible` cancels speculative lunges that cannot get alongside before turn-in plus part of the braking zone.
- **Corner ownership:** An inside car with its nose at least level with the outside car's midpoint owns the corner. The outside car yields only if it does not hold ownership.
- **Defending:** Limited to one defensive move per straight while on throttle: never against a car already alongside, never against a lapping car, and never under yellow flags. A car on a drive plan defends within `0.5 m` of its line so it does not linger on the inside while its own line swings out for the corner and the attacker cuts back to the apex.
- **Blue flags:** Cars about to be lapped concede the inside line at the upcoming corner.
- **Hazards and local yellows:** Spinning, stopped, crawling, and retired cars are treated as obstacles rather than cars to draft: AI steers toward clear space and slows through tight gaps. Each hazard projects a yellow-flag zone from `350 m` before to `40 m` after the incident, where AI drivers lift and hold position. Only a car behind a stopped one waits for it: one level with it or already past it goes on at a walk (`2.5 m/s`), however little room is left beside it.
- **Barriers in the road:** Where a barrier stands inside the width the track data gives (Monaco's chicane has one 3.3 m in), the road ends `0.2 m` short of it for AI cars and for the marshals who put a car back, eased in and out over about `20 m` (`AiTrack::keep_off_barriers`, V4 only). The player's road doesn't change.
- **Quick changes of direction:** A car's speeds are planned as if it cornered steadily at every point of its line. Where one bend flicks into the next faster than a car can turn (Goodwood's right-left before the flint wall), the circuit's drivers, the Autopilot key's included, plan on a smaller share of their grip (`V4_PLAN_GRIP_STRETCHES` in `src/lib/sim/v4-plan-grip.ts`, V4 only).
- **Side-by-side clearance:** Cars leave roughly `0.9 m` of daylight between bodies (`2.9 m` centre-to-centre). The gap is measured along the racing line, so two cars stay apart where the line crosses the road from one corner to the next, and a car gives way early when the one beside it moves over (`page_fence` in `driver.rs`).
- **Speeds off the line:** A car held off its line to pass, defend or leave room drives a path beside it, with speeds and braking points planned for that path (`1.5`, `3`, `4.5` and `6 m` either side, `crates/lc-ai/src/beside.rs`).
- **Several cars of a class:** With **AI cars** on **Same class**, and in a career season in a series with several cars, the AI cars are a mix of the player's car and its classmates (`src/lib/cars/race-groups.ts`), as many of each as fit, two models at most on a phone. Each runs on its own V4 physics, limits and tyres with no pace balancing; qualifying laps and the grid count each car's own lap time on the circuit (`v4LapRatio`). The whole field drives one line, because the racecraft measures gaps and lanes from it: the quickest players' line for the player's car where the AI drives better on it in every car of the field, or the player's car has at least the usual share of its grip there (`0.97`), else the circuit's own. A car with no share of its own on the players' line plans on the lower of that line's and the circuit's.
- **Default AI skill:** Offline races default to skill `95` (almost Alien), and new career seasons default to **Expert**.
- **Audited career drive plans** (measured on the earlier physics, V3): Road, classic, and prototype drive plans are A/B-tested against each car's own driver over full career race distances on both Medium and High AI levels (`scripts/ai/career-plan-audit.ts`). A drive plan is enabled only when it beats the car's own line on mean flying-lap pace without raising spins, offs, wall hits, contacts, or DNFs (currently 19 passing combos across the Liana, R32, Scirocco, and classics/prototypes); all other combos race on their own lines.
- **Pit stops and wet tyres:** On circuits with a pit lane (`src/lib/sim/pit/ai-pit.ts`, `ai-weather-tyres.ts`), AI cars pit for intermediates (`> 0.2 mm` racing-line water), full wets (`> 1.15 mm`), and back to slicks (`< 0.13 mm`), as well as for mandatory race stops and damage repairs.
- **Virtual Safety Car:** When a retired car on track or a persistent double-yellow hazard triggers a VSC (`src/lib/sim/vsc.ts`), every car paces to ~`65%` of its racing speed (`65`–`216 km/h`), no quicker than its own VSC reference (the pace the player's delta is judged by), with overtaking locked out until green resumes `10`–`15 s` after `"VSC ending"`. Each car holds station at least `0.5 s` behind the nearest car up the road, wherever that car is across it (`vscHold`); a stopped, spun or crawling car, a retired car, a car in the pit lane or past the flag can still be passed, as can the player's car by a car it owes a place back to.

## Contact and driver reaction

A raw autopilot has zero reaction latency and catches almost every slide immediately. For realistic incidents, LibreCorsa inserts a human reaction layer whenever a car takes a significant knock (yaw-rate delta `> 0.18 rad/s`, lateral velocity delta `> 0.9 m/s`, or a barrier impact `> 4 m/s`):

1. **Reaction hold:** Steering freezes and the throttle lifts for a skill-dependent reaction window of `0.17`–`0.36 s`.
2. **Catch or spin:** Once the window expires, the autopilot recovers only if body slip angle and yaw error remain within the driver's catch envelope.
3. **Recovery and rejoin:** Outside that limit, the car locks all four brakes and spins to a halt, waits for oncoming traffic to clear, rotates back onto the track direction if facing the wrong way, and rejoins at walking pace. Track marshals relocate a car only if it is permanently stranded.

## Damage model

Structural damage scales with closing speed along the contact normal, with barrier impacts weighted `1.25×` heavier than car-to-car contact.

| Component / outcome | Reduced damage | Full damage |
| :-- | :-- | :-- |
| Aero bodywork (`2` → `20 m/s`) | 50% scale | 100% scale |
| Suspension near a wheel (from `6 m/s`) | 50% scale | 100% scale |
| Tyre puncture chance on wheel impact (from `4 m/s`) | Enabled | Enabled |
| Single-impact terminal retirement | `34 m/s` | `24 m/s` |

On the `f12026-car` rigid-body engine (also used by the LC26), damage degrades downforce and drag multipliers, individual wheel grip and toe alignment, and engine torque output. On the legacy LC26 engine, damage applies aerodynamic loss only.

## Race control

Glancing contacts below `1.5 m/s` are ignored. Harder collisions are classified from the cars' relative geometry at impact:

- **Rear-end:** Trailing car is inline and not yet alongside → trailing car is at fault.
- **Side-to-side:** Cars are already alongside → whichever car moved laterally into the other is at fault.
- **All other cases:** Recorded as a racing incident with no blame assigned.

Stewards wait **3 seconds** to assess consequences:

- If the innocent car spun, took damage, or retired, the at-fault driver receives a **causing a collision** penalty: `+5 s`, or `+10 s` if the victim retired.
- If no lasting consequence occurred, an at-fault human driver receives a warning.
- An at-fault AI driver drives more conservatively for the next `20 s`.

## Running the verification suites

```bash
# Contact physics, spins, rejoins, stopped cars, barriers, and damage-off checks
npx tsx scripts/verify/verify-race-contact.ts

# Steward decisions, grid behaviour, duels, and stopped-car avoidance
npx tsx scripts/verify/verify-race-craft.ts

# Full headless race benchmark with results summary
npm run race:headless -- --track rwanda_official_short --car f12026-car --laps 3 --cars 8 --grid qualifying --damage full

# Full-distance career drive-plan A/B audit (plan vs. own driver)
npx tsx scripts/ai/career-plan-audit.ts --combos combos.json --levels medium,high --races 8 --jobs 9 --out audit.jsonl
```
