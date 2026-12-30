# Features

A complete overview of LibreCorsa: physics, cars, circuits, race modes, and hardware support. For a brief summary, see the [README](../README.md).

## Physics
- **500 Hz fixed-step integration** (4 × 2 kHz sub-steps), with each wheel tracking the true 3D circuit mesh. Every car runs on a 6-DOF rigid body with spinning-wheel gyroscopic coupling. A 3 × 5 patch of ground samples under each tyre resolves contact-patch height and slope so seams and kerb steps roll smoothly rather than spiking at a point, over a fine ISO 8608 road texture (about 0.5 mm RMS).
- **Tyres**: a brush model of three tread strips (inner, middle, outer), whose load shifts with camber and inflation, on a sprung tread band with six degrees of freedom. It works out combined slip and load sensitivity, and pneumatic trail comes out of the contact patch. Each strip has its own surface and bulk temperatures over a shared carcass and grips from its own load and temperature. Brakes heat the rims, rims and carcass heat the inflation gas, and gas pressure sets how stiff the sidewall is. Includes tyre wear and five compound types: soft, medium, and hard slicks, plus intermediates and full wets that clear water up to a depth limit before aquaplaning.
- **Chassis**: hardpoint-driven double-wishbone suspension with springs, dampers, bump stops, anti-roll bars, and heave elements. The solver computes upright camber, Ackermann geometry, and bump steer, resolving tyre forces through the links for roll-centre jacking, anti-dive, anti-squat, anti-lift, and full load transfer. Race cars use a preload / power / coast limited-slip differential, the R32 JTCC drives all four wheels through a centre coupling, the LC26 Prototype and GT3s model compliant halfshafts, and every car has thermal brakes with temperature-dependent pad friction.
- **Steering**: rack torque is computed from front-tyre moments around the kingpin axes: longitudinal force at the scrub radius, lateral force across caster and pneumatic trail, steered-wheel weight jacking, and gyroscopic torque. Static tyres wind up against the road rather than turning freely, and road texture reaches the rim purely through tyre forces. The LC26 Prototype and GT3s model hydraulic power steering (speed-sensitive on the GT3s) and steering compliance under cornering load.
- **Aero**: ride-height-sensitive wings and floor, altitude-corrected air density, and dirty air behind other cars. 2026 active aero switches between Z-mode (cornering) and X-mode (straights); the 2025 LC25 Prototype uses rear-wing DRS.
- **Surfaces**: unified surface table for road, kerb, sausage kerb, run-off, pit lane, grass, and gravel, defining dry and wet friction, rolling resistance, wheel-felt bump ripple, vibration, and track-limit status (all overridable per circuit). Kerbs feature a 32 mm crown with a 2 mm ripple.
- **Weather and time of day**: clear, overcast, light rain, heavy rain, drying, and dynamic weather. Water accumulates and drains in puddles and standing water, cars dry the racing line first, rain beads on closed-cockpit windscreens (with working wipers), and wet tyres throw lit spray. Eight times of day with time acceleration up to 60×. On Medium and High graphics, a physically based sky with volumetric clouds follows the weather and wet asphalt reflects trackside scenery and lights.
- **Evolving track**: the racing line rubbers in as you drive.
- **Assists**: friction-circle traction control, ABS, and a slip-angle-limited steering assist for keyboards and gamepads (S-curve key ramp, self-aligning, and slide catch) plus keyboard pedal modulation. Every assist is tunable, and all except keyboard steering assist can be disabled.

## Cars
| Car | Model | Notes |
| :-- | :-- | :-- |
| **LC26 Prototype** (default) | 6-DOF rigid body on the track colliders | 1.6 L V6 turbo + 350 kW MGU-K, 4 MJ battery, Boost (usable any time), and Overtake Mode (earned within 1 s at the detection point in races, +0.5 MJ recharge); exhaust-driven turbo boost with MGU-K lag fill; Z/X-mode Straight Mode active aero; live telemetry channels |
| **LC25 Prototype** | 6-DOF rigid body | 2025-spec Formula car: 1.6 L V6 turbo + 120 kW MGU-K and MGU-H, 4 MJ battery under 2025 energy-flow rules, rear-wing DRS, ride-height-mapped ground-effect aero |
| **F1 2007** | 6-DOF rigid body | 2007-spec Formula grid (11 fictionalised teams and 26 driver liveries, each with its team chassis, V8 audio, animated steering driver, and helmet, plus an early-season body for one team): 2.4 L NA V8 to 19,000 rpm, 7-speed gearbox, grooved tyres, TC, no ABS, no ERS or DRS. Models, sounds, and physics from Cimmerian Iter's mod, used with permission |
| **Mercedes-AMG GT3 Evo** | 6-DOF rigid body | 6.2 L NA V8, 6-speed sequential, multi-stage ABS / TC, dedicated braking-point model. Shared physics with the BMW M4 GT3 Evo |
| **MTRacing 496R** | 6-DOF rigid body | 2025 prototype: 4.0 L NA V8, rear-wheel drive, 6-speed paddle shift, heave springs, splitter / diffuser / rear-wing aero, TC, three slicks, 20 liveries, live wheel display, and shift lights. Model, sound, and physics from munyuturbo's mod, used with permission |
| **LC-LMDH** | 6-DOF rigid body | LMDh prototype: twin-turbo V8 with spec hybrid on a 7-speed gearbox, rear-wheel drive, driveshaft power capped per class regulations, TC, no ABS |
| **Nissan Skyline GT-R R33 JGTC** | 6-DOF rigid body | 1998 GT500: twin-turbo straight six, rear-wheel drive, 6-speed sequential, ride-height aero map. Model, sound, and physics from gregsediting's mod, used with permission |
| **Nissan Skyline GT-R R32 JTCC** | 6-DOF rigid body | 1993 Group A: twin-turbo straight six, four-wheel drive via centre coupling. Model, sound, and physics from gregsediting's mod, used with permission |
| **Suzuki Liana 1.6** | 6-DOF rigid body | 2002 road car: 1.6 L four, front-wheel drive with open differential, 5-speed manual, ABS, TC, single street tyre. Physics from alekabul's mod, used with permission |
| **BMW M1 Procar** | 6-DOF rigid body | 1979 Procar: mid-mounted 3.5 L straight six, 5-speed manual, rear-wheel drive. Model, sound, and physics from Pfalzdriver's mod, used with permission |
| **Volkswagen Scirocco GTX 16V** | 6-DOF rigid body | 1985 road car: 1.8 L 16-valve four, front-wheel drive, 5-speed manual, single street tyre. Model, sound, and physics from Pfalzdriver's mod, used with permission |
| **Chaparral 2D** | 6-DOF rigid body | 1966 sports prototype: 5.4 L V8, 2-speed torque-converter transmission, rear-wheel drive. Model, sound, and physics from NPanic's mod, used with permission |
| **Chaparral 2D 427** | 6-DOF rigid body | 1967 sports prototype: 7.0 L V8, 3-speed torque-converter transmission, rear-wheel drive. From the same mod by NPanic, used with permission |
| **Porsche 934 Turbo RSR** | 6-DOF rigid body | 1976 Group 4: 3.0 L turbo flat six, 4-speed gearbox, rear-wheel drive, slicks or original Group 4 tyres. Model, sound, and physics from Pfalzdriver's mod, used with permission |

Each car has its own cockpit, steering wheel, and shift lights, plus a multi-layer sound bank (engine, turbo, transmission, shifts, backfires, limiter, tyre skid, and TC cut). Interior and exterior audio switches automatically with the camera.

## Circuits
| Circuit | Country | Length |
| :-- | :-- | --: |
| **RISE Motordrome** (default; short / Grand Prix lap) | Rwanda | 5.34 / 5.89 km |
| Chang International Circuit | Thailand | 4.57 km |
| Okayama International Circuit (GP / Piper / Formula Drift) | Japan | 3.71 / 1.97 / 1.97 km |
| Red Bull Ring, Spielberg (GP / South / Inner skill course) | Austria | 4.31 / 2.34 / 0.93 km |
| Automotodrom Grobnik | Croatia | 4.17 km |
| Motorsport Arena Oschersleben | Germany | 3.69 km |
| Circuit de Monaco | Monaco | 3.31 km |
| Istanbul Park | Turkey | 5.32 km |
| Dunsfold Aerodrome | United Kingdom | 2.88 km |
| Barbagallo Raceway | Australia | 2.39 km |
| Virginia International Raceway (Full / North / South / Grand East / Grand West / Patriot, both ways) | United States | 5.25 / 3.66 / 2.61 / 6.46 / 6.64 / 1.57 km |
| Sachsenring (GP / short course) | Germany | 3.66 / 1.52 km |
| Norisring | Germany | 2.16 km |
| Circuit de la Sarthe, 1982 | France | 13.65 km |
| Bridgehampton Race Circuit | United States | 4.54 km |
| SpeedVegas | United States | 1.84 km |
| Riverside International Raceway (Long / Short / NASCAR course) | United States | 5.23 / 4.03 / 4.15 km |
| Watkins Glen International (Grand Prix / Short course) | United States | 5.46 / 3.93 km |
| Willow Springs International Raceway (Big Willow) | United States | 3.94 km |
| Qiddiya Speed Park | Saudi Arabia | 8.16 km |
| Las Vegas Strip Circuit | United States | 6.17 km |
| Jeddah Corniche Circuit | Saudi Arabia | 6.20 km |
| Valencia Street Circuit | Spain | 5.41 km |
| Road America (Full circuit / Motorcycle course) | United States | 6.44 / 6.49 km |
| Sebring International Raceway | United States | 5.84 km |
| Daytona International Speedway (Road course / Oval) | United States | 5.75 / 4.00 km |
| Lusail International Circuit | Qatar | 5.36 km |
| Korea International Circuit (Grand Prix / National / Short Grand Prix) | South Korea | 5.62 / 3.08 / 3.32 km |
| Hokkaido SpeedWorld (Grand Prix / East / West; fictional) | Japan | 5.47 / 2.91 / 2.54 km |

RISE Motordrome is my interpretation of the circuit planned beside Lake Kidogo at Bugesera (roughly 1,400 m above sea level), traced from the designers' aerial renders and built in Blender on the site's terrain. Two anticlockwise layouts share one model: the short lap (5.34 km, 14 corners, default) and the Grand Prix lap (5.89 km, 17 corners, 191 m climbed per lap).

Chang, Okayama, Spielberg (Red Bull Ring), Grobnik, Oschersleben, and Monaco are Assetto Corsa circuits by **Mitja Bonca** (used with permission), converted via `scripts/tracks/port_ac_track.py` with their 3D/2D trees, dynamic tyre grooves, skidmarks, starting lights and trackside semaphores, AI fast and pit lanes, kerbs, surface tables, section names, DRS zones, and TV cameras. Converted the same way with permission: Barbagallo and VIR by **dazzyb2k3**; Sachsenring, Norisring, Le Mans 1982, and both hill climbs by **gunnar333**; Watkins Glen, Bridgehampton, and Riverside by **LilSki**; Road America by **LilSki** and **Johnr777**; SpeedVegas by **Gogol**; Willow Springs, Las Vegas Strip Circuit, and Jeddah Corniche Circuit by **Nukedrop** (UI and sections by **Fanapryde**, helicopters by **Mascot**); and Istanbul Park by **Enver Bozkaya** (SRTR). Valencia Street Circuit is by **gonzaluigi** (used with permission, extracted from rFactor via `scripts/tracks/extract_rf1_track.py`). Qiddiya Speed Park is by **Maxim555** (circuit) and **Zhenix** (scenery), used with permission. Sebring is by **MadBrain**, Daytona by **joaozinfilipin373**, and Lusail, the Korea International Circuit and Hokkaido SpeedWorld (designed by **Browners055**) by **chilenaoexiste** (Lusail also by **Lucho** (LFT), Korea also by **macci dESIGN**), all used with permission. Dunsfold Aerodrome is by **ACU**.

Every circuit is meshopt-compressed (`npm run compress-tracks`) with bit-exact hidden physics meshes and a lap-time-optimal racing line per car class (the hill climbs and Le Mans currently use a geometric line). Launch with `?colliders=1` to inspect the physics surfaces overlaid on the circuit.

## Hill climbs
| Hill climb | Country | Run | Climb |
| :-- | :-- | --: | --: |
| Goodwood (Festival of Speed) | United Kingdom | 1.89 km | 94 m |
| Borgloh (Osnabrück hill climb) | Germany | 2.02 km | 76 m |

Each hill climb is a single timed run from start to finish, one car at a time, with no AI or online races.

## Racing
- **Career mode**: regional and historic ladders with seasons, rivals, promotions, and pre-season test days, progressing from Club Cup (Suzuki Liana) and Coupé Cup (VW Scirocco) through Touring, Classic GT, Prototype Cup, GT3, Endurance Prototypes, and Grand Prix, alongside Procar, Group 4 Classic, and Can-Am Legends, with a TV-style pre-race show before each round. In a series with several cars, your rivals share them out and keep the same car all season.
- **Time trials**: three a week, all new every Monday: race cars, Classics (classic, touring and road cars) and a Special stage (hill climbs, the Nordschleife and short layouts), each with fixed assists and setup on a dry track. Gold, Silver and Bronze target times sit 3, 5 and 10 % off the week's fastest lap, so anyone can reach them, and the three fastest win the week's medals. The permanent Middle Gear Lap Board (Suzuki Liana at Dunsfold) stays beside them, with Hall of Fame podium records and `S.T.I.G.` and `GOAT` badges.
- **Race the AI**: up to 11 AI opponents (five by default, default skill 95) with optional qualifying, standing or rolling starts (formation speed limiter, live pace bar, and 3-2-1 countdown), pit stops using each circuit's real pit lane and boxes (with pit speed limiter and required stops), yellow and blue flags, Virtual Safety Car, traffic and side-by-side racing, plus a cool-down lap, full-screen podium, and results screen. AI skill ranges from Rookie to Alien and can be changed from the pause menu. **AI cars** in the race setup puts the AI in your car (**Same car**, the default) or in a mix of cars of its class (**Same class**: GT3, GTE, GT1, hypercars, Can-Am or stock cars), each at its own pace. In rain, AI fits intermediates or full wets and adapts corner speeds and braking to wet grip. An optional voice spotter (off by default under **Settings → Audio**, three Kokoro-82M voices with an optional pit-radio filter) calls nearby cars.
- **Split gaps**: live time gaps to the cars ahead and behind at every sector split.
- **Guided lap**: offered after the first-run setup and in the main menu from then on. It teaches one corner of your circuit step by step, with your own car and controls (throttle, brake where the racing line turns red, turn in, back on the power, and the way back after going off), puts you back before the corner when it goes wrong, and ends with one timed lap against an easy target. One press skips it at any point. On a hill climb, a free-roam map or a very long circuit it uses the game's first circuit and gives yours back after.
- **Hot lap tools**: one target lap to chase (the next place up on the board), lap and sector timing, live delta, lap telemetry analysis (speed, throttle, brake, gear, and steering traces, driving line map, and corner observations), local best-lap ghost (exportable and importable), flashback rewind, optional damage, up to 20 minutes of instant replay with free cameras, and shareable car setups.
- **Broadcast replays**: each circuit's own trackside TV cameras with the sound heard from where they stand, a TV director that cuts to the fights, passes and pit stops, TV graphics in Grand Prix, Endurance and Sprint looks, smoke, spray and sparks as they happened, and a camera desk to place your own cameras or open [CamTool](https://github.com/tmeedend/camtool) files.
- **Multiplayer**: peer-to-peer WebRTC private rooms with qualifying, full race rules, car class and spec locks, live livery sync, and car-to-car collisions on by default (with safety guards and a ghost toggle). Host a room and share the link or 6-character code, use manual offer/answer copy-paste with no server at all, or race across browser tabs on the same machine. On librecorsa.org, the room server handles signalling and provides relay servers when direct links are blocked; standalone builds fall back to the public PeerJS broker. Remote cars update at 60 Hz and are predicted forward from their latest packet using the lowest measured round-trip time so contact matches what you see. Contact is soft and disables when packets go stale; a silent car coasts for 1 s, fades translucent after 0.5 s, and hides after 2 s until updates resume. Everyone in a room needs the same game version (and matching mod hashes when racing mods).
- **Open races**: three races run round the clock under Multiplayer, each with one car and circuit for everyone. Race A starts every 15 minutes and takes about 8 minutes, Race B every half hour and takes about 20, and Race C every two hours: 45 minutes, one required pit stop, your own setup and a clock that runs five times as fast. Race A has a random circuit and car at every start, B changes every day and C every Monday, and what comes next is shown. Race B and C each have their own qualifying board: one clean lap counts for every start until the race changes. Race A has no qualifying: your best lap on the leaderboard sets your place on the grid. You can enter ahead and play anything; the game calls you five minutes before the lights. Cars are ghosted on lap 1, and after lap 1 any stopped, wrong-way, rejoining, ramming, or finished car turns transparent to prevent collisions. Nobody else there? You race the AI.
- **Race results and championship**: the race server (or room host) records one official result for everyone. Every finisher of an open race scores points for the week's championship (25 for winning Race A, 50 for Race B, 100 for Race C), a driver's ten best results count, and the top three win medals on Monday. Results count under your name once claimed with a leaderboard lap, and a profile shows how many of their races a driver finishes.
- **Leagues**: a private room can be run like a league race. Race directors issue penalties, full-course yellows, virtual safety cars, red and chequered flags. Up to 4 spectators watch live or on a delay, and a broadcast link gives a clean feed for OBS. Cars carry the host's numbers and teams, can be made to pit, and a driver whose game reloads gets back into the race. The results file builds championship standings on the site, and results and standings can be posted to the league's Discord. It all runs in the players' browsers; see [LEAGUES.md](LEAGUES.md).
- **Online leaderboard, profiles and accounts**: one board per circuit and car, listing each driver's fastest lap with setup, assists, surface, and input icon (keyboard, controller, wheel, or touch), filterable to no-assist or wet laps (and by realism on the boards from before Physics V4). New personal bests post automatically, any lap can be raced as a ghost, and clicking a driver opens their profile and career totals. Optional accounts (Discord, Google, Steam, or passkey) sync driver names, settings, setups, race history, and best laps across devices; without an online backend, the board shows your local personal bests.
- **Usage counter and public stats**: after each drive, the game reports the circuit, car, mode, minutes driven, and laps completed to anonymous daily country totals shown on the public [stats page](https://librecorsa.org/stats). Input device, screen category, wet/dry condition, assists, and game version are counted independently. No player ID, cookie, or IP address is stored, and sessions are never linked. Details are on the [privacy page](https://librecorsa.org/privacy).
- **HUD and languages**: 17 HUD layouts (Blade by default) with a live layout editor (move, resize, and toggle panels per layout), colour-blind palettes, and 14 languages (English plus 13 translations, including right-to-left Arabic menus).
- **Cameras**: broadcast T-Cam (default), cockpit eye-point with live mirrors and steering-wheel display, dash and shoulder views, chase presets, trackside TV cameras (`F8`) that pan, zoom, and cut between corners, and a free-flying camera (`F7`).

The online backend (rooms, leaderboards, scheduled races) is an optional Cloudflare Worker in [`cloudflare/`](../cloudflare/README.md). Without it, LibreCorsa still supports peer-to-peer rooms and local lap times.

## Hardware
- **Wheels**: browser input for steering, pedals, and buttons on any wheel (including 8-way POV hat-switch D-pad navigation and automatic presets for bundles such as the MOZA R3). Direct WebHID force feedback works in Chromium browsers for standard HID PID bases, classic/HID++ Logitech wheels, and listed Thrustmaster bases, with a local Windows bridge for other bases. See [Supported wheels](CONTROLS.md#supported-wheels) for tested hardware.
- **Gamepads**: Xbox and PlayStation controllers with standard and trigger rumble. A DualSense over WebHID (Chrome or Edge) adds adaptive triggers, haptics, and lightbar support; DualSense and DualShock 4 support WebHID gyro tilt steering.
- **Touch**: on-screen pedals and steering (including a four-button layout) or tilt steering. On phones and tablets, the title screen prompts to install LibreCorsa so it opens full screen from the Home Screen.
- **Telemetry out**: 60 Hz UDP JSON via the local bridge for dashboards and motion rigs on Windows, macOS, and Linux, with or without a wheel connected. The packet schema is `TelemetryOutPacket` in `src/lib/input/telemetry-out.ts`.
- **Setup wizard**: detects your device, sets your driver profile, and calibrates steering, pedals, and force feedback on first launch.
- **Triple screens**: three independent off-axis viewports under **Settings → Display → Screens**, calculated from physical monitor width, viewing distance, bezel width, side angle, and eye height for true field of view. Menus and HUD stay on the centre screen, with optional side-screen resolution scaling (not yet tested on a physical triple-monitor rig).
- **VR (work in progress)**: WebXR support for standalone headsets (Meta Quest, Pico, Wolvic) and PCVR (Chrome with SteamVR or OpenXR), accessible from the pause menu or **Settings → Display → Graphics**. Includes live wing mirrors, in-cockpit HUD plates, an in-headset pause panel, and controller mapping. Standalone headset fixes were verified in an emulated Quest 3 and are not yet confirmed on real hardware.
