# V4 acceptance: overtaking

The fixed classifier for V4's "real overtaking" bar, the page probe whose output it reads, and the run script.

- `diag.js`: a page init script. On each animation frame it logs the AI field (`window.__lcSim.session.race.field`, the V4 field or the TS one when it runs on the page):
  - the order every 0.5 s of the race clock, with the cars in the pit lane;
  - contact episodes and impacts;
  - spells more than 1 m past the kerb-inclusive track limit, and retirements.
- `cleanpass.py <stem|…-diag.json> …`: the passes, from those dumps.
  - **Launch passes:** swaps in the first 20 s after lights out. Reported, not counted.
  - **Racecraft passes:** after the launch window, a swap held ≥ 10 s.
    - **Clean** when there was no contact between the two in the 2 s before, neither car was in the pit lane, and neither was more than 1 m off the road.
    - **Other** for the rest, by first reason.
  - A place gained through a retirement is no swap: retired cars leave the order.
- `run-overtaking.sh`: each circuit's weekly race on fixed seeds and a fixed weekly slot, on one physics. Usage is in its header.

## The bar (18 Dec 2026)

- At least 1 clean racecraft pass per weekly race on every rotation circuit, averaged over the seeds, and never zero on any circuit.
- On circuits where the TS sim's racecraft count is above 0, V4 must also reach at least 70 % of it.

## What stays local

The run script drives the page with a local driver (`rp3.mjs`, a synthetic gamepad, in `DRIVER`).
- The AI field's seed comes from `?aiseed=<n>`, a committed hook (drive-session.ts).
- The fixed weekly slot comes from the local driver alone: its `soloWeekly({ trackId, vehicle, slot })` page probe, under `?profile`, is never committed. The run script passes `SLOT` to it.
- The driver's other `?profile` probes stay local too.

## Runs and their slots

To repeat a run, use the same slot, seeds, car and laps. The slot is the 15-minute slot index (`Date.now() / 900000`) from which the next weekly race is raced.

| Date | Physics | Circuits | Seeds | Slot | Car, laps |
| --- | --- | --- | --- | --- | --- |
| 18 Dec 2026 | TS | spielberg, daytona, okayama | 1001, 1002 | 1997358 (W51) | amg-gt3, 4 |

The circuits and cars are hosted content (docs/HOSTED-CONTENT.md): run against a local copy, keep the output local.
