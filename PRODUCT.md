# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Two primary groups, both first-class (confirmed 13 Nov 2026):

- **Newcomers.** Players who open a link on a keyboard, gamepad, or phone. They want to reach the track in seconds and adjust a few essentials (car, circuit, assists, HUD).
- **Sim racers.** Wheel-and-pedal drivers who expect full PC sim controls: force feedback, calibration, bindings, car setup, and telemetry output.

Settings serve both via a Simple / Advanced toggle: Simple surfaces the essentials, Advanced exposes everything.

## Product Purpose

LibreCorsa is a free, open-source browser racing simulator with no install required (plus optional desktop and Android apps). It features 500 Hz vehicle dynamics, a thermal tyre model, 15 cars across five classes (2026, 2025, and 2007 open-wheelers, GT3s, prototypes, classic racers, and road cars), 20 circuits (35 layouts) and two hill climbs, career mode, time trials, AI races with pit stops, ghosts, lap telemetry, replays, peer-to-peer multiplayer, and 12 languages.

## Positioning

A genuine simulator (500 Hz physics, force feedback, car setup) that launches from a URL. Free, open source (AGPL-3.0), built by one developer.

## Operating Context

- Supports keyboard, gamepad, touch screen, and force-feedback wheels. Every screen works across all inputs and displays prompts matching the last active device.
- UI floats over a live 3D scene (title menu, pause menu, and HUD).
- Scales from landscape phones to 32:9 ultrawides, triple-monitor rigs, and WebXR headsets.
- Surfaces: home page, simulator (`/play`: loading, title menu, first-run setup, HUD, pause menu, results), `/about`, `/download`, `/stats`, `/account`, `/press`, `/privacy`, docs (`docs.librecorsa.org`), and admin stats.

## Capabilities and Constraints

- Next.js 16, React 19, Tailwind 4, Three.js. No external component library.
- Fully navigable by gamepad and keyboard alone; Esc pauses a session.
- Settings (decided 13 Nov 2026): one unified Settings screen shared by the title and pause menus, organised into six categories (Driving, Controls, Force feedback, Display, Audio, Profile and data) with sub-tabs. Race rules stay under Race, weather under Conditions, and car setup under Garage.
- Includes master volume and persistent mute, units, UI scale, colour-blind palettes, reset all settings, clear saved data, rerun first-time setup, and per-car force feedback gain.

## Brand Commitments

- Name: LibreCorsa. Independent fan project, unaffiliated with any series, team, manufacturer, or other game; carries none of their marks or branding.
- Visual identity (confirmed 13 Nov 2026): keep the logo design, typography (Chakra Petch, Geist, Geist Mono, Orbitron in the wordmark), and colour tokens from `docs/DESIGN.md`.
- Unified visual family: icons, badges, chips, racing symbols (flags, tyre compounds, car classes, penalties, track types), controller prompts, and logo variants follow one consistent design.
- Voice: first person singular where personal, plain and direct, no em dashes.
- No decorative eyebrow labels above titles or sections that merely repeat their heading.

## Evidence on Hand

- `docs/DESIGN.md`: documented visual system.
- Audit reports of 13 Nov 2026 (brand, symbols, settings inventory, tokens, HUD, pages), stored outside the repo.

## Product Principles

1. The track is the hero: UI overlays the live 3D scene rather than replacing it with flat pages.
2. Every input works everywhere.
3. One pattern per concept: one icon, one badge system, one control per setting.
4. Every setting lives in one place with a clear label, accessible from both the title menu and pause menu when live-editable.
5. Concise by default, comprehensive on demand.

## Accessibility & Inclusion

- Colour never conveys meaning alone.
- Colour-blind palettes (`docs/DESIGN.md`) live in Settings > Display > Interface and swap semantic HUD and UI tokens immediately.
- Minimum 44 px touch targets on phones; minimum 9 px HUD text and 11 px menu labels.
