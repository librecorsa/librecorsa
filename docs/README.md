# LibreCorsa Documentation

LibreCorsa is a free, open-source racing simulator that runs in your browser at [librecorsa.org](https://librecorsa.org/). These pages are maintained alongside the source code in `docs/` and published at [docs.librecorsa.org](https://docs.librecorsa.org/).

## Start here

- **[FAQ](FAQ.md)**: Short answers on what LibreCorsa is, how to play, cars and circuits, and licensing.
- **[Features](FEATURES.md)**: Full feature list covering physics, cars, circuits, race modes, and supported hardware.

## Playing

- **[Controls, controllers, and wheels](CONTROLS.md)**: Keyboard bindings, gamepads, DualSense features, touch controls, wheel calibration, and force feedback.
- **[Driving, setups, weather, and 2026 rules](DRIVING.md)**: Realism levels, tyre thermodynamics and wet grip, track evolution, 2026 active aero and MGU-K rules, Garage setup sheets, race starts and pit stops, and Career mode.
- **[Racing online and lap boards](ONLINE.md)**: Private multiplayer rooms, scheduled open races, leaderboards, ghosts, setup sharing, Time Trials, the weekly challenge, and the public `/stats` page and API.
- **[Telemetry, UDP bridge, and lap files](TELEMETRY.md)**: Streaming 60 Hz JSON telemetry to dashboards, SimHub, bass shakers, and motion rigs, bridge CLI flags, and the exported `.json` lap/ghost file format.
- **[Performance and troubleshooting](PERFORMANCE.md)**: System requirements, graphics presets, automatic quality scaling, offline caching, URL parameters, and fixes for common issues.
- **[Triple screens](SCREENS.md)**: Independent views across three monitors: bezel and angle measurements, true field of view, and performance.
- **[VR headsets](VR.md)**: WebXR on standalone headsets and PCVR: entering VR, head tracking and seat adjustment, cockpit HUD, performance defaults, and known limits.
- **[Desktop and Android apps](DOWNLOADS.md)**: Installing the desktop and Android apps, data and mod folders, offline play, signed auto-updates, official release sources, SHA-256 checksums, and Android signing certificate verification.

## Porting

- **[Porting cars](PORTING-CARS.md)**: Converting car mods or Sketchfab-style GLB models and FMOD audio banks for a local build.
- **[Porting circuits](PORTING-TRACKS.md)**: Converting Assetto Corsa track mods or modelling and exporting an original circuit in Blender.
- **[Porting a circuit from an F1 25 mod](PORTING-F1-MODS.md)**: Extracting `.erp` track archives for personal, local use.
- **[Porting a circuit from an rFactor mod](PORTING-RFACTOR.md)**: Converting an rFactor 1 circuit (`.scn`, `.gmt`, `.aiw`) through the Blender circuit builder.
- **[Porting wheels](PORTING-WHEELS.md)**: Debugging and adding WebHID force feedback support for steering wheel bases.

## Contributing

- **[Get involved](GET-INVOLVED.md)**: Reporting bugs, porting a circuit or car, translating, and contributing code or docs.
- **[Translating](TRANSLATING.md)**: Adding a language, translating strings with an AI model, and adding text to the game.
- **[Self-hosting and the online backend](SELF-HOSTING.md)**: Deploying LibreCorsa as static files or with the optional Cloudflare Worker (D1, R2, Durable Objects, and TURN).

## How it works

- **[How the code fits together](ARCHITECTURE.md)**: Repository layout, worker threads, and compatibility rules for player data.
- **[Physics validation](physics/README.md)**: Tyre model and vehicle dynamics validated against real telemetry and reference data.
- **[Race AI, contact and damage](race-ai.md)**: How AI drivers race, overtake, and handle collisions and damage.

## Modding

- **[Making mods](modding.md)**: Creating, validating, and packaging data-only mods for circuits, cars, liveries, custom sound banks, and physics patches, plus sharing through catalogues.
- **[Painting liveries](LIVERIES.md)**: Templates for the F1 cars, GT3s, and LC-LMDH, how to paint and package them, and how to submit a livery.
- **[Importing mods from other games](importing-mods.md)**: Converting Speed Dreams, Assetto Corsa, and Blender circuits and cars into packages via the desktop app or CLI, and what their licences allow.
- **[Converter coverage](converter-coverage.md)**: What the Assetto Corsa importers convert across a 645-car, 260-circuit library: blockers, fallbacks, omitted physics parameters, and how to measure your own.

## Elsewhere

- **Source code, issues, and releases:** [github.com/librecorsa/librecorsa](https://github.com/librecorsa/librecorsa)
- **Contributing guide:** [CONTRIBUTING.md](../CONTRIBUTING.md)
- **Reporting a security issue:** [SECURITY.md](../SECURITY.md)
