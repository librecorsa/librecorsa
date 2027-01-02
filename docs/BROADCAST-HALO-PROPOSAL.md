# Proposal for an optional Broadcast Halo HUD

PITWALL proposes a second cockpit display alongside Grand Prix Halo. Drivers
would select Broadcast Halo in the existing HUD picker. Existing selections,
controls and race rules would stay unchanged.

## What drivers would see

- A translucent curved strip with speed in the centre, a gear highlight and
  RPM scale on the right, and a battery gauge below the speed readout.
- Separate indicators for pedal inputs and energy flow. A driver lifting off
  the throttle could see regeneration even with zero brake pressure.
- A directional arrow and corner number where the track provides reliable
  turn data. On a straight the arrow clears.
- Independent Boost and Overtake indicators. Earning eligibility leaves
  Overtake neutral until activation is permitted. Pressing Boost alone
  never turns Overtake green.
- Race-control cues that clear when their source flags expire.

## Integration and review

Use LibreCorsa's existing telemetry, flag priority, translations and fonts.
Hide unsupported energy indicators on cars without ERS. Keep the HUD usable
with the default artwork when any separately hosted artwork is absent.

Before merging an implementation, compare both HUD styles on the same
telemetry trace. Check a left-right corner sequence, a yellow returning to
green, Boost alone, Overtake eligibility and activation, and a non-ERS car.
Verify that switching styles preserves the driver's other settings.

## Proposed contribution terms

All contributed code, including rendering logic, would follow
AGPL-3.0-or-later. Any separate artwork would need an individual rights
review and a written asset list before inclusion.

For independently distributable original artwork owned by PITWALL, the
proposal is to reserve all rights except for a free, non-exclusive,
worldwide licence for LibreCorsa to use, adapt and distribute those assets
on its official website and in official clients, with PITWALL credited in
CREDITS.md. This proposal grants no rights to third-party material and adds
no restrictions to the code. The asset licence would be agreed separately.
