//! The pure helpers and constants of `VehiclePhysics.ts` (lines 239–1554):
//! spring, damper and bump-rubber laws, the tyre's runtime tables and peak and
//! slip laws, wear cliffs, the ride-height aero map. Trigonometry, `exp` and
//! `pow` run on `lc_math::det64`; `Math.max` / `Math.min` / `Math.hypot` /
//! `Math.round` on the crate's `js` helpers, so NaN and `-0` behave as in V8.

use alloc::vec::Vec;
use core::f64::consts::PI;

use lc_math::det64;
use lc_track::patch_load::compute_contact_band_load_shares;
pub use lc_track::patch_load::STRIP_CAMBER_SHIFT;
use serde_json::Value;

use super::config_ext::DEFAULT_FRICTION_LIMIT_ANGLE_DEG;
use crate::brake_hydraulics::{brush_peak_brake_slip_ratio, brush_peak_drive_slip_ratio};
use crate::brush_tyre::{create_brush_tyre, BrushTyre};
use crate::config::{
    AeroRideHeightMap, BumpStopSettingsUnits, DamperSettingsUnits, PerformanceModeData, RimGasCavityThermalDataPartial,
    SuspensionSettingUnits, TyreCurve, TyresCompoundData, TyresModelData, TyresPressureData, TyresThermalPatchData,
};
use crate::js;
use crate::lut::Lut;
use crate::tyre_aux::{flat_spot_vibration_nm, wear_grip_multiplier};
use crate::tyre_flash_thermal::dry_overheat_sensitivity_for_compound;
use crate::tyre_pressure::tyre_cold_pressure_for_gas;

/// `G`: gravity (m/s²).
pub const G: f64 = 9.81;
/// `DEG2RAD`.
pub const DEG2RAD: f64 = PI / 180.0;
/// `RAD2DEG`.
pub const RAD2DEG: f64 = 180.0 / PI;
pub const MIN_ROLLING_RADIUS_M: f64 = 0.1;
/// `RPM2RADS`: rpm to rad/s.
pub const RPM2RADS: f64 = PI / 30.0;
/// `RADS2RPM`: rad/s to rpm.
pub const RADS2RPM: f64 = 30.0 / PI;
pub const SOLVER_ITERATIONS: usize = 8;
/// Auto box: hold a new gear this long after an upshift before an off-brake downshift (s)
pub const AUTO_DOWNSHIFT_HOLD_S: f64 = 1.0;
/// Auto box: under this share of the downshift point the engine lugs, and the box shifts down whatever the pedals
pub const AUTO_LUG_SHARE: f64 = 0.65;
/// Auto box: brake pedal that counts as braking into a corner, and the least time between its downshifts (s)
pub const AUTO_BRAKE_DOWNSHIFT_PEDAL: f64 = 0.3;
/// Auto box: brake pedal that counts as braking into a corner, and the least time between its downshifts (s)
pub const AUTO_BRAKE_DOWNSHIFT_GAP_S: f64 = 0.25;
/// V4's auto box: a gear below is taken only once it lands at this share of the redline or less, or at the car's own
/// brake downshift point where that is lower, pedals or no pedals (the driver's lift downshift only on the brake, in a
/// corner or a slide, or after one; the AI kickdown never). [derived], between two ends: F1 2026 qualifying drivers'
/// downshifts land at a median 82 % of the lap's highest rpm (<https://api.openf1.org/v1/car_data>); GT-type racers of
/// the 1960s shifted by hand land at 58-67 % (Revs Vehicle Dynamics Database, ODC-By 1.0:
/// <https://purl.stanford.edu/hd122pw0365>, <https://purl.stanford.edu/yf219gg2055>,
/// <https://purl.stanford.edu/tt103jr6546>). No GT3 downshift rpm is published.
pub const V4_AUTO_DOWNSHIFT_LAND: f64 = 0.80;
/// V4's auto box: first goes in only once second is under this share of the redline, or would lug. [derived]: first
/// then lands at this share times the car's first-to-second step, 61-76 % of the redline on most of the fleet. Real GT3
/// drivers take first in the slowest hairpins and hold second above them
/// (<https://www.redbullring.com/en/news/track-guide-to-the-red-bull-ring-pedal-to-metal-for-the-perfect-lap/>).
pub const V4_AUTO_FIRST_GEAR_BELOW: f64 = 0.50;
/// AI kickdown (`aiKickdown`): off the brakes with the throttle at least this open, the box goes down a gear where the
/// lower one gives this much more engine power and lands under this share of the upshift point, no sooner than this
/// after an upshift or a downshift (s)
pub const AI_KICKDOWN_THROTTLE: f64 = 0.6;
/// AI kickdown (`aiKickdown`): off the brakes with the throttle at least this open, the box goes down a gear where the
/// lower one gives this much more engine power and lands under this share of the upshift point, no sooner than this
/// after an upshift or a downshift (s)
pub const AI_KICKDOWN_POWER_GAIN: f64 = 1.2;
/// AI kickdown (`aiKickdown`): off the brakes with the throttle at least this open, the box goes down a gear where the
/// lower one gives this much more engine power and lands under this share of the upshift point, no sooner than this
/// after an upshift or a downshift (s)
pub const AI_KICKDOWN_RPM_SHARE: f64 = 0.8;
/// AI kickdown (`aiKickdown`): off the brakes with the throttle at least this open, the box goes down a gear where the
/// lower one gives this much more engine power and lands under this share of the upshift point, no sooner than this
/// after an upshift or a downshift (s)
pub const AI_KICKDOWN_AFTER_UPSHIFT_S: f64 = 1.5;
/// AI kickdown (`aiKickdown`): off the brakes with the throttle at least this open, the box goes down a gear where the
/// lower one gives this much more engine power and lands under this share of the upshift point, no sooner than this
/// after an upshift or a downshift (s)
pub const AI_KICKDOWN_AFTER_DOWNSHIFT_S: f64 = 0.5;
/// Near a standstill (m/s): only under it does a downshift take first gear out into neutral, or put reverse in, so a
/// downshift mashed into a hairpin stays in first and reverse never goes in on the move. Over it out of neutral, either
/// paddle puts in the gear that fits the road speed
pub const STANDSTILL_MS: f64 = 2.0;
/// A motorcycle's gearbox (`GearBoxData.pattern` 'motorcycle'): under this road speed (m/s, 5 km/h) a press finds
/// neutral without the clutch, and the brake takes a down press from neutral to reverse
pub const MOTO_WALKING_MS: f64 = 5.0 / 3.6;
/// ...the brake pedal past this, at walking pace, takes a down press from neutral to reverse
pub const MOTO_REVERSE_BRAKE: f64 = 0.1;
/// ...the clutch pedal past this counts as pulled: up from first or down from second finds neutral at any speed
pub const MOTO_CLUTCH_PULLED: f64 = 0.5;
/// ...after a shift among reverse, neutral, first and second, a press waits this long (s) before it is made
pub const MOTO_LOCKOUT_S: f64 = 0.25;
/// Probe start above the suspension hardpoint (m)
pub const GROUND_PROBE_UP_M: f64 = 0.6;
/// Least half-length of the contact patch the ground is sampled over (m): the 0.15 m patch rFactor 2 / LMU / iRacing
/// sample, kept by a lightly loaded tyre whose deflection chord would be shorter (see `ContactPatch.ts`)
pub const CONTACT_PATCH_MIN_HALF_LENGTH_M: f64 = 0.075;
/// The tread's edges, as a share of the section width each side of centre (as ac-tyre's `sample5PointContactPatch`)
pub const TREAD_HALF_WIDTH_SHARE: f64 = 0.42;
/// Placement: the ground under each tyre is looked for at most this far above the ground under the CG (m)
pub const ROAD_ATTITUDE_PROBE_UP_M: f64 = 1.5;
/// Placement: steepest grade or camber the car is seated on (rad, ≈34°: Daytona's 31° turn banking)
pub const ROAD_ATTITUDE_MAX_RAD: f64 = 0.6;
/// A car on the rail: the share of its cornering force its tyres drag back (`railPowerShare`)
pub const RAIL_SCRUB_SHARE: f64 = 0.06;
/// Engine speed (share of the redline) a car on the rail in top gear counts as on its limiter (`railPowerShare`)
pub const RAIL_LIMITER_SHARE: f64 = 0.97;
/// `CONTACT_MAX_SLOPE = Math.tan(ROAD_ATTITUDE_MAX_RAD)`, as V8 rounds it at load (pinned by the oracle).
pub const CONTACT_MAX_SLOPE: f64 = f64::from_bits(0x3fe5_e472_e03a_280c);
/// Past these the integration has blown up rather than the car crashed: 200 m/s is 720 km/h, and 40 rad/s is over six
/// turns a second (a barrel roll or a spin at speed stays under ≈15 rad/s)
pub const BLOWN_UP_SPEED_MS: f64 = 200.0;
/// Past these the integration has blown up rather than the car crashed: 200 m/s is 720 km/h, and 40 rad/s is over six
/// turns a second (a barrel roll or a spin at speed stays under ≈15 rad/s)
pub const BLOWN_UP_SPIN_RADS: f64 = 40.0;
/// Least climb per step over an abrupt rise (m), so a car at rest still settles onto a raised surface
pub const STEP_CLIMB_MIN_M: f64 = 0.0005;
/// Droop limiter stiffness / damping (N/m, Ns/m)
pub const DROOP_STOP_RATE: f64 = 1_000_000.0;
/// Droop limiter stiffness / damping (N/m, Ns/m)
pub const DROOP_STOP_DAMP: f64 = 3000.0;
/// Low-speed contact damping (N per m/s per N of grip), faded out by LOW_SPEED_FADE_MS
pub const LOW_SPEED_DAMPING: f64 = 0.3;
/// Low-speed contact damping (N per m/s per N of grip), faded out by LOW_SPEED_FADE_MS
pub const LOW_SPEED_FADE_MS: f64 = 4.0;
/// Contact-patch / track-surface conductance while loaded (W/K)
pub const ROAD_CONDUCTANCE: f64 = 30.0;
/// Heat conducted between neighbouring tyre bands (inner / middle / outer), through the tread and through the carcass (W/K)
pub const BAND_TREAD_CONDUCTANCE: f64 = 2.0;
/// Heat conducted between neighbouring tyre bands (inner / middle / outer), through the tread and through the carcass (W/K)
pub const BAND_CARCASS_CONDUCTANCE: f64 = 10.0;
/// The rolling (hysteresis) heat's fall with the carcass's temperature above the grip window's centre: a tread
/// compound's loss factor tan δ falls with temperature above its glass transition (dynamic mechanical analysis), a
/// racing compound's more gently (Fina 2016); e-fold over this many kelvin [est]. The floor: the rubbery plateau's loss,
/// which stays however hot the rubber gets
pub const ROLL_LOSS_FALL_K: f64 = 70.0;
/// The rolling (hysteresis) heat's fall with the carcass's temperature above the grip window's centre: a tread
/// compound's loss factor tan δ falls with temperature above its glass transition (dynamic mechanical analysis), a
/// racing compound's more gently (Fina 2016); e-fold over this many kelvin [est]. The floor: the rubbery plateau's loss,
/// which stays however hot the rubber gets
pub const ROLL_LOSS_MIN: f64 = 0.4;
/// `WEAR_PER_C_LN = Math.log(1.02)`, as V8 rounds it at load (pinned by the oracle).
pub const WEAR_PER_C_LN: f64 = f64::from_bits(0x3f94_4723_d272_a7f6);
/// Tread wear's rise with the rubber's temperature: "roughly 2 % per degree Celsius" (Veith 1973, via Zhang, Unrau,
/// Gießler & Gauterin 2025, Tribology International 210), as ln(1.02) per °C; held between half and three times the
/// window's rate (35 °C under, 55 °C over its centre)
pub const WEAR_TEMP_FACTOR_MIN: f64 = 0.5;
/// Tread wear's rise with the rubber's temperature: "roughly 2 % per degree Celsius" (Veith 1973, via Zhang, Unrau,
/// Gießler & Gauterin 2025, Tribology International 210), as ln(1.02) per °C; held between half and three times the
/// window's rate (35 °C under, 55 °C over its centre)
pub const WEAR_TEMP_FACTOR_MAX: f64 = 3.0;
/// Heat history: the grip a tyre's rubber loses for good per √(1000 K·s) run over its grip window's top, and the most
/// it can lose. Rubber held hot keeps curing, irreversibly and the faster the hotter (post-cure); rFactor 2's tyre model
/// keeps the same K·s history. No published figure pins the strength (Pirelli: "less peak" after a heat cycle), so it is
/// set gentle: a GT3 soft run 5–10 °C over its window a whole 20-lap stint loses about 1 %, a tyre kept in its window
/// nothing. rFactor 2's own F1 table (≈ 0.0099, from 12 °C under its window's top) would cost such a GT3 8 %, and a
/// blanket-heated tyre (80 °C for 2 h, which Michelin allows) 7 %
pub const HEAT_HISTORY_LOSS_PER_SQRT_KKS: f64 = 0.0025;
/// Heat history: the grip a tyre's rubber loses for good per √(1000 K·s) run over its grip window's top, and the most
/// it can lose. Rubber held hot keeps curing, irreversibly and the faster the hotter (post-cure); rFactor 2's tyre model
/// keeps the same K·s history. No published figure pins the strength (Pirelli: "less peak" after a heat cycle), so it is
/// set gentle: a GT3 soft run 5–10 °C over its window a whole 20-lap stint loses about 1 %, a tyre kept in its window
/// nothing. rFactor 2's own F1 table (≈ 0.0099, from 12 °C under its window's top) would cost such a GT3 8 %, and a
/// blanket-heated tyre (80 °C for 2 h, which Michelin allows) 7 %
pub const HEAT_HISTORY_MAX_LOSS: f64 = 0.08;
/// A brush tyre's graining / blistering per unit of (slip^gamma × grip × metres rolled × gain × °C outside the grip
/// curve's peak), and the graining worn off per unit of (grip × metres rolled × gain, × slip^gamma where the tread wears
/// it off only as it slides): full graining takes tens of minutes of hard work on a cold tyre
pub const TREAD_CONDITION_RATE: f64 = 1e-6;
/// A brush tyre's graining / blistering per unit of (slip^gamma × grip × metres rolled × gain × °C outside the grip
/// curve's peak), and the graining worn off per unit of (grip × metres rolled × gain, × slip^gamma where the tread wears
/// it off only as it slides): full graining takes tens of minutes of hard work on a cold tyre
pub const GRAIN_WEAR_OFF_RATE: f64 = 5e-7;
/// Rolling speed from which a brush tyre's camber thrust is in full (m/s)
pub const CAMBER_THRUST_FULL_MS: f64 = 3.0;
/// Effective slip angle clamp strictly below ±π/2 (rad, ≈85.9°) so camber thrust cannot push Math.tan across its pole
pub const MAX_EFF_SLIP_ANGLE_RAD: f64 = 1.5;
/// Rack torque that maps to full FFB output: the sum of both front tyres' moments about their kingpin axes (Nm). The
/// column sees it divided by the steering ratio (≈ 48 Nm on 12.6:1). A car may set its own (chassis `ffbReferenceNm`)
pub const FFB_REFERENCE_NM: f64 = 600.0;
/// Backward push at the contact patch per newton of a kerb's load hit (`kerb-hits.ts`): a tyre meeting an edge is pushed
/// back as well as up. Felt in the rack through the front tyres' scrub radius (`kingpinMomentNm`), as a kerb kicks a real
/// steering wheel
pub const KERB_STRIKE_FX_PER_N: f64 = 0.35;
/// Diff map blending: the pedal travel over which the brake hands the diff to its entry map and the throttle to its exit
/// map (a touch of brake is corner entry; power is committed from ≈ 40 % pedal), the road-wheel angle over which the lock
/// keeps a light pedal on the mid map (a fast corner's ≈ 1° to a medium-speed apex's ≈ 6°), and the speed band (km/h)
/// either side of the high-speed switch [est]
pub const DIFF_BRAKE_PHASE: [f64; 2] = [0.02, 0.2];
/// Diff map blending: the pedal travel over which the brake hands the diff to its entry map and the throttle to its exit
/// map (a touch of brake is corner entry; power is committed from ≈ 40 % pedal), the road-wheel angle over which the lock
/// keeps a light pedal on the mid map (a fast corner's ≈ 1° to a medium-speed apex's ≈ 6°), and the speed band (km/h)
/// either side of the high-speed switch [est]
pub const DIFF_POWER_PHASE: [f64; 2] = [0.1, 0.4];
/// Diff map blending: the pedal travel over which the brake hands the diff to its entry map and the throttle to its exit
/// map (a touch of brake is corner entry; power is committed from ≈ 40 % pedal), the road-wheel angle over which the lock
/// keeps a light pedal on the mid map (a fast corner's ≈ 1° to a medium-speed apex's ≈ 6°), and the speed band (km/h)
/// either side of the high-speed switch [est]
pub const DIFF_TURNED_IN_DEG: [f64; 2] = [1.0, 6.0];
/// Diff map blending: the pedal travel over which the brake hands the diff to its entry map and the throttle to its exit
/// map (a touch of brake is corner entry; power is committed from ≈ 40 % pedal), the road-wheel angle over which the lock
/// keeps a light pedal on the mid map (a fast corner's ≈ 1° to a medium-speed apex's ≈ 6°), and the speed band (km/h)
/// either side of the high-speed switch [est]
pub const DIFF_HISPD_BLEND_KMH: f64 = 20.0;
/// The rev limiter's band, as a share of the limiter's rpm: the combustion torque (and a motor's drive) tapers from all
/// of it this far under the limiter to none at it, so flat out the engine settles inside the band on the torque the road
/// takes, and past the limiter the engine's overrun drag comes in over the same band. 0.3 %: within 1 km/h of the
/// limiter's speed at 300 km/h, under every car's gap from its up-shift point to its limiter (1 % at the least) and
/// inside the 60 rpm the limiter's sound listens under it (scripts/verify/verify-rev-limiter.ts)
pub const REV_LIMITER_BAND: f64 = 0.003;
/// Throttle pedal over which a four-wheel-drive car's centre coupling comes in: open off the throttle
pub const AWD_THROTTLE_ENGAGE: f64 = 0.05;
/// Brake pedal by which the centre coupling has let go: an electronic coupling releases on the brakes (ABS)
pub const AWD_BRAKE_RELEASE: f64 = 0.1;
/// The electric axle's battery charge (share of full) below which its torque fades to none
pub const E_AXLE_FADE_CHARGE: f64 = 0.02;
/// The charge a hybrid's mode that holds it keeps the battery at, where the mode doesn't say (`ElectricDriveMode.holdCharge`)
pub const ED_HOLD_CHARGE: f64 = 0.8;
/// How far below its hold charge such a mode's motors have eased off to nothing (0..1 of the battery)
pub const ED_HOLD_BAND: f64 = 0.5;
/// Share of the power the motors take as generators that reaches the electric axle's battery
pub const E_AXLE_CHARGE_EFFICIENCY: f64 = 0.9;
/// Deceleration the motors brake the car with as generators at most (g): Porsche's figure for the 918 Spyder
pub const E_AXLE_REGEN_MAX_G: f64 = 0.5;
/// Brake pedal above which the engine stops charging the electric axle's battery (the motors regenerate instead)
pub const E_AXLE_ENGINE_CHARGE_BRAKE: f64 = 0.05;
/// The recovery share an imported-accounting battery runs at where its data gives none (`ElectricDriveAccounting.recovery`)
pub const AC_RECOVERY: f64 = 0.5;
/// A delivery stage's filtered value takes its table's value at once from this close (`DeliveryStage.filterS`)
pub const DELIVERY_FILTER_SNAP: f64 = 0.001;
/// Outer-step FFB samples kept per frame for the 500 Hz bridge (≈ one 60 Hz frame; the newest are kept)
pub const FFB_SUBFRAME_MAX: usize = 8;
/// Caster (mechanical) trail when the chassis data has none: keeps the wheel weighted once the pneumatic trail collapses
pub const DEFAULT_FFB_MECHANICAL_TRAIL_M: f64 = 0.012;
/// Time constant of the steering-compliance angle (s)
pub const STEER_COMPLIANCE_TAU_S: f64 = 0.015;
/// Time constant for unloaded / airborne tyre carcass slip relaxation (s): matches the original 500 Hz `0.9` per
/// 0.002 s step (`−0.002 / ln 0.9 ≈ 19 ms`) while staying step-size invariant across 500 Hz, 1 kHz, 2 kHz and 4 kHz
/// so brief road-texture micro-hops do not wipe out carcass slip 4× faster at 2 kHz.
pub const AIR_SLIP_DECAY_TAU_S: f64 = 0.019;
/// Plank / skid-block contact: stiffness (N/m), damping (Ns/m), sliding friction
pub const PLANK_RATE: f64 = 2_000_000.0;
/// Plank / skid-block contact: stiffness (N/m), damping (Ns/m), sliding friction
pub const PLANK_DAMP: f64 = 20_000.0;
/// Plank / skid-block contact: stiffness (N/m), damping (Ns/m), sliding friction
pub const PLANK_FRICTION: f64 = 0.35;
/// The plank looks for its ground at most this far above itself (m): deeper than this it is meeting a step face, not riding on a surface
pub const PLANK_PROBE_UP_M: f64 = 0.05;
/// The road texture under a point of the plank's outline, as a contact this long each way feels it (m) [est: a skid's half-length]
pub const PLANK_OUTLINE_TEXTURE_HALF_LENGTH_M: f64 = 0.05;
/// The motor's largest share of the drive the spark-first cut reckons with (the rest is always the engine's)
pub const SPARK_FIRST_MAX_MOTOR_SHARE: f64 = 0.25;
/// Share of the engine's crank power that goes into its coolant [est]
pub const COOLANT_HEAT_SHARE: f64 = 0.6;
/// Radiator conductance per garage step of opening, against the baseline [est]
pub const COOLANT_RADIATOR_STEP: f64 = 0.12;
/// Coolant and block heat capacity as seconds of the baseline radiator's conductance: its warm-up time constant [est]
pub const COOLANT_CAPACITY_S: f64 = 85.0;
/// Coolant and block heat capacity as seconds of the baseline radiator's conductance: its warm-up time constant [est]
pub const COOLANT_DERATE_FROM_C: f64 = 112.0;
/// V4: the coolant's rise over the air at full delivered power with the radiator at speed (K). A racing engine holds its
/// coolant at 80–105 °C in normal running, so a GT3 at race pace on a 35 °C day settles near 90–95 °C, under the
/// derate; a taped-up radiator or a long tow still takes it past [`COOLANT_DERATE_FROM_C`]. V3 keeps the TS's 80 K,
/// sized on the power curve's peak
pub const COOLANT_V4_DESIGN_RISE_K: f64 = 50.0;
/// Half the skid block's width, for its four contact corners (m)
pub const PLANK_HALF_WIDTH_M: f64 = 0.15;
/// The exponential part of a skid's stiffness stops growing past this penetration (m), so a crash stays bounded
pub const PLANK_EXP_CAP_M: f64 = 0.025;
/// Barrier contact: restitution, the most rebound a hit can give (m/s: the barrier and the crash structure soak up
/// the rest, so a 300 km/h hit bounces the car back onto the track side, not across it), wall friction
pub const WALL_RESTITUTION: f64 = 0.2;
/// Barrier contact: restitution, the most rebound a hit can give (m/s: the barrier and the crash structure soak up
/// the rest, so a 300 km/h hit bounces the car back onto the track side, not across it), wall friction
pub const WALL_MAX_REBOUND_MS: f64 = 5.0;
/// Barrier contact: restitution, the most rebound a hit can give (m/s: the barrier and the crash structure soak up
/// the rest, so a 300 km/h hit bounces the car back onto the track side, not across it), wall friction
pub const WALL_FRICTION: f64 = 0.5;
/// Wall ends and corners inside the outline resolved per sub-step (two posts met at once, one each)
pub const WALL_END_PASSES: usize = 2;
/// Clearance a barrier contact is resolved to, so the next step starts strictly on the near side (m)
pub const WALL_SKIN_M: f64 = 0.001;
/// The most the barrier contacts move the car in a sub-step (m/s × the sub-step): more than the outline can go into a
/// wall in one (100 m/s). A contact is only deeper when the wall was not there a moment before (one whose height band
/// the car has just come into on a slope, a placement on it): that overlap is let out over a few sub-steps, not in a jump
pub const WALL_MAX_PUSH_MS: f64 = 100.0;
/// Height band around a wall segment's own height range that still counts as touching it (m)
pub const WALL_Y_SLACK_M: f64 = 0.3;
/// Impact speed (m/s) that raises a `WALL_IMPACT` event
pub const WALL_IMPACT_EVENT_MS: f64 = 2.0;
/// A hit this much harder than the step's hardest so far, while already touching, is a new impact (m/s)
pub const WALL_IMPACT_HARDER_MS: f64 = 4.0;
/// `WHEEL_NAMES`: the corners in index order.
pub const WHEEL_NAMES: [&str; 4] = ["LF", "RF", "LR", "RR"];
/// Load sensitivity of a contact strip's grip: μ ∝ Fz^this, against the strip's share of an even load
pub const STRIP_LOAD_SENSITIVITY: f64 = -0.085;
pub const ENGINE_MAP_TORQUE_SCALE: [f64; 5] = [1.0, 0.985, 0.96, 0.925, 0.87];

/// A tread's grip cliff, read off its grip-against-wear curve: the cliff starts at the first point where the tread has
/// lost `WEAR_CLIFF_MIN_LOSS` of its best grip, the curve onward loses grip `WEAR_CLIFF_RATE_RATIO` times as fast as it
/// did on average from its best to there (the steady wear gives way), and at least `WEAR_CLIFF_MIN_LOSS` more is still
/// to lose (a cliff, not the last percent of a long, gentle tread). A curve with no such point wears gradually to its
/// end, and gives the stop call worn tyres always had, at `WEAR_NO_CLIFF_SHARE`. Either way the call comes no later than
/// where the tread has lost `WEAR_STOP_MAX_LOSS` of its best grip: a short-lived tyre that loses its grip steadily (the
/// Audi R8 Hypercar's qualifier, 20 % gone by a third of its tread) has no cliff, and at 70 % it has a quarter of its
/// grip left
pub const WEAR_CLIFF_RATE_RATIO: f64 = 3.0;
/// A tread's grip cliff, read off its grip-against-wear curve: the cliff starts at the first point where the tread has
/// lost `WEAR_CLIFF_MIN_LOSS` of its best grip, the curve onward loses grip `WEAR_CLIFF_RATE_RATIO` times as fast as it
/// did on average from its best to there (the steady wear gives way), and at least `WEAR_CLIFF_MIN_LOSS` more is still
/// to lose (a cliff, not the last percent of a long, gentle tread). A curve with no such point wears gradually to its
/// end, and gives the stop call worn tyres always had, at `WEAR_NO_CLIFF_SHARE`. Either way the call comes no later than
/// where the tread has lost `WEAR_STOP_MAX_LOSS` of its best grip: a short-lived tyre that loses its grip steadily (the
/// Audi R8 Hypercar's qualifier, 20 % gone by a third of its tread) has no cliff, and at 70 % it has a quarter of its
/// grip left
pub const WEAR_CLIFF_MIN_LOSS: f64 = 0.03;
/// A tread's grip cliff, read off its grip-against-wear curve: the cliff starts at the first point where the tread has
/// lost `WEAR_CLIFF_MIN_LOSS` of its best grip, the curve onward loses grip `WEAR_CLIFF_RATE_RATIO` times as fast as it
/// did on average from its best to there (the steady wear gives way), and at least `WEAR_CLIFF_MIN_LOSS` more is still
/// to lose (a cliff, not the last percent of a long, gentle tread). A curve with no such point wears gradually to its
/// end, and gives the stop call worn tyres always had, at `WEAR_NO_CLIFF_SHARE`. Either way the call comes no later than
/// where the tread has lost `WEAR_STOP_MAX_LOSS` of its best grip: a short-lived tyre that loses its grip steadily (the
/// Audi R8 Hypercar's qualifier, 20 % gone by a third of its tread) has no cliff, and at 70 % it has a quarter of its
/// grip left
pub const WEAR_NO_CLIFF_SHARE: f64 = 0.7;
/// A tread's grip cliff, read off its grip-against-wear curve: the cliff starts at the first point where the tread has
/// lost `WEAR_CLIFF_MIN_LOSS` of its best grip, the curve onward loses grip `WEAR_CLIFF_RATE_RATIO` times as fast as it
/// did on average from its best to there (the steady wear gives way), and at least `WEAR_CLIFF_MIN_LOSS` more is still
/// to lose (a cliff, not the last percent of a long, gentle tread). A curve with no such point wears gradually to its
/// end, and gives the stop call worn tyres always had, at `WEAR_NO_CLIFF_SHARE`. Either way the call comes no later than
/// where the tread has lost `WEAR_STOP_MAX_LOSS` of its best grip: a short-lived tyre that loses its grip steadily (the
/// Audi R8 Hypercar's qualifier, 20 % gone by a third of its tread) has no cliff, and at 70 % it has a quarter of its
/// grip left
pub const WEAR_STOP_MAX_LOSS: f64 = 0.2;
/// Load (as a share of Fz0) below which the load laws are held, so they stay finite as a wheel unloads
pub const MIN_LOAD_RATIO: f64 = 0.05;
/// Share of the tread surface's temperature in the temperature a brush tyre's grip curve is read at (the rest: its carcass)
pub const GRIP_TEMP_SURFACE_SHARE: f64 = 0.3;
/// Spin past which a tyre's radius grows no further (rad/s): a wheel spun up off the ground does not balloon
pub const MAX_GROWTH_SPIN_RADS: f64 = 350.0;
/// The scrub term of rolling resistance: the slip (over the peak slip) it stops growing at, and the spin it is whole from
pub const SCRUB_MAX_SLIP: f64 = 3.0;
/// The scrub term of rolling resistance: the slip (over the peak slip) it stops growing at, and the spin it is whole from
pub const SCRUB_FULL_SPIN_RADS: f64 = 20.0;
pub const STEFAN_BOLTZMANN: f64 = 5.670374419e-8;
pub const KELVIN: f64 = 273.15;
/// Wet spray's cooling of the rim against the wet-environment conductance of `rimWetEnvironmentCoolingWK` [est]
pub const RIM_WET_SPRAY_SCALE: f64 = 10.0;
/// Stretches of the lap the 2026 energy management keeps its record of the braking harvest in
pub const ERS_LAP_BINS: usize = 64;
/// How far (m) a rear wheel's compression or loaded radius may move before an AI car's cached rear solve is redone
pub const REAR_KIN_CACHE_M: f64 = 0.0005;

/// `BUMP_RUBBER_DEFAULTS`: bump-rubber damping at contact and per metre
/// squeezed, and its rebound shares, where the car's data gives none.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BumpRubberDefaults {
    pub damper: f64,
    pub rising_damper: f64,
    pub rebound_elastic_share: f64,
    pub rebound_damper_share: f64,
}

/// `BUMP_RUBBER_DEFAULTS`.
pub const BUMP_RUBBER_DEFAULTS: BumpRubberDefaults =
    BumpRubberDefaults { damper: 2400.0, rising_damper: 60_000.0, rebound_elastic_share: 0.55, rebound_damper_share: 0.15 };

/// `Required<RimGasCavityThermalData>`: a wheel's rim and tyre-cavity heat data.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RimGas {
    pub rim_heat_capacity_jk: f64,
    pub rim_brake_overlap_area_m2: f64,
    pub disc_to_rim_emissivity: f64,
    pub disc_to_rim_convection_wk: [f64; 2],
    pub rim_to_ambient_convection_wk: [f64; 2],
    pub rim_to_gas_conductance_wk: f64,
    pub carcass_to_gas_conductance_wk: f64,
    pub gas_heat_capacity_jk: f64,
    pub carcass_volume_stretch_per_psi: f64,
}

/// `RIM_GAS_DEFAULTS`: a racing wheel and tyre cavity where a car's data gives none [est].
pub const RIM_GAS_DEFAULTS: RimGas = RimGas {
    rim_heat_capacity_jk: 4600.0,
    rim_brake_overlap_area_m2: 0.07,
    disc_to_rim_emissivity: 0.58,
    disc_to_rim_convection_wk: [2.8, 0.08],
    rim_to_ambient_convection_wk: [6.5, 0.52],
    rim_to_gas_conductance_wk: 16.5,
    carcass_to_gas_conductance_wk: 22.0,
    gas_heat_capacity_jk: 52.0,
    carcass_volume_stretch_per_psi: 0.0018,
};

impl RimGas {
    /// `{ ...this, ...p }`: the fields `p` gives, over these.
    #[must_use]
    pub fn merged(self, p: Option<&RimGasCavityThermalDataPartial>) -> Self {
        let Some(p) = p else { return self };
        Self {
            rim_heat_capacity_jk: p.rim_heat_capacity_jk.unwrap_or(self.rim_heat_capacity_jk),
            rim_brake_overlap_area_m2: p.rim_brake_overlap_area_m2.unwrap_or(self.rim_brake_overlap_area_m2),
            disc_to_rim_emissivity: p.disc_to_rim_emissivity.unwrap_or(self.disc_to_rim_emissivity),
            disc_to_rim_convection_wk: p.disc_to_rim_convection_wk.unwrap_or(self.disc_to_rim_convection_wk),
            rim_to_ambient_convection_wk: p.rim_to_ambient_convection_wk.unwrap_or(self.rim_to_ambient_convection_wk),
            rim_to_gas_conductance_wk: p.rim_to_gas_conductance_wk.unwrap_or(self.rim_to_gas_conductance_wk),
            carcass_to_gas_conductance_wk: p.carcass_to_gas_conductance_wk.unwrap_or(self.carcass_to_gas_conductance_wk),
            gas_heat_capacity_jk: p.gas_heat_capacity_jk.unwrap_or(self.gas_heat_capacity_jk),
            carcass_volume_stretch_per_psi: p.carcass_volume_stretch_per_psi.unwrap_or(self.carcass_volume_stretch_per_psi),
        }
    }
}

/// `AI_LITE_LEVERS`: the cheaper paths an AI car may take.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AiLiteLevers {
    pub kinematics_once_per_step: bool,
    pub rear_kinematics_cache: bool,
    pub skip_road_texture: bool,
    pub plank_probe_once_per_step: bool,
    pub far_substeps: u32,
    pub far_distance_m: f64,
    pub rail_distance_m: f64,
    pub rail_exit_distance_m: f64,
    pub rail_dwell_s: f64,
    pub battle_promote_m: f64,
    pub tier2_autopilot_div: u32,
    pub tier3_kinematic: bool,
    pub rail_pace_factor: f64,
}

/// `AI_LITE_LEVERS`.
pub const AI_LITE_LEVERS: AiLiteLevers = AiLiteLevers {
    kinematics_once_per_step: false,
    rear_kinematics_cache: true,
    skip_road_texture: false,
    plank_probe_once_per_step: true,
    far_substeps: 1,
    far_distance_m: 300.0,
    rail_distance_m: 600.0,
    rail_exit_distance_m: 500.0,
    rail_dwell_s: 1.5,
    battle_promote_m: 60.0,
    tier2_autopilot_div: 2,
    tier3_kinematic: true,
    rail_pace_factor: 0.992,
};

/// `clamp`, in the TS's comparison form (`x < lo ? lo : x > hi ? hi : x`: NaN passes through).
#[inline]
#[must_use]
pub fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

/// `lerp`.
#[inline]
#[must_use]
pub fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// `smoothstep`: 0 at `min`, 1 at `max`, cubic between.
#[inline]
#[must_use]
pub fn smoothstep(x: f64, min: f64, max: f64) -> f64 {
    if x <= min {
        return 0.0;
    }
    if x >= max {
        return 1.0;
    }
    let t = (x - min) / (max - min);
    t * t * (3.0 - 2.0 * t)
}

/// `underShaftLimit`: engine and motor crank torque (Nm) under a regulated
/// shaft-power limit `cap_nm`: the engine gives way to the motor, then the
/// motor to the limit; with `motor_gives_way` the motor gives way first.
#[must_use]
pub fn under_shaft_limit(ice: f64, motor: f64, cap_nm: f64, motor_gives_way: bool) -> (f64, f64) {
    let (mut ice, mut motor) = (ice, motor);
    if ice + motor > cap_nm {
        if motor_gives_way && motor > 0.0 {
            motor = js::max(0.0, js::min(motor, cap_nm - js::max(0.0, ice)));
        }
        ice = js::max(js::min(ice, 0.0), cap_nm - motor);
        motor = js::min(motor, cap_nm - ice);
    }
    (ice, motor)
}

/// `rollingHeatLoss`: rolling-heat share left at tread temperature `temp_c`.
#[must_use]
pub fn rolling_heat_loss(temp_c: f64, ref_c: f64) -> f64 {
    clamp(det64::exp((ref_c - temp_c) / ROLL_LOSS_FALL_K), ROLL_LOSS_MIN, 1.0)
}

/// `wearTemperatureFactor`: wear-rate scale at temperature `t_star_c`.
#[must_use]
pub fn wear_temperature_factor(t_star_c: f64, ref_c: f64) -> f64 {
    clamp(det64::exp(WEAR_PER_C_LN * (t_star_c - ref_c)), WEAR_TEMP_FACTOR_MIN, WEAR_TEMP_FACTOR_MAX)
}

/// `heatHistoryGrip`: grip left after `h_ks` kK·s of overheating.
#[must_use]
pub fn heat_history_grip(h_ks: f64, loss_per_sqrt_kks: f64) -> f64 {
    1.0 - js::min(HEAT_HISTORY_MAX_LOSS, loss_per_sqrt_kks * (js::max(0.0, h_ks) / 1000.0).sqrt())
}

/// `flatSpotThumpNm`: the flat spot's once-a-turn thump at the rim (Nm).
#[must_use]
pub fn flat_spot_thump_nm(severity: f64, rotation_rad: f64, omega: f64, fz: f64, sector_wear: &[f64]) -> f64 {
    if severity <= 0.005 {
        return 0.0;
    }
    let n = sector_wear.len();
    let mut flat = 0;
    for i in 1..n {
        if sector_wear[i] > sector_wear[flat] {
            flat = i;
        }
    }
    let flat_rad = ((flat as f64 + 0.5) / n as f64) * 2.0 * PI;
    flat_spot_vibration_nm(severity, PI / 4.0, omega, fz, 3500.0) * det64::cos(rotation_rad - flat_rad)
}

/// `tyreLayers` (`TyreLayers`): the three layers of a compound's thermal data.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TyreLayers {
    pub c_surf: f64,
    pub c_sub: f64,
    pub c_core: f64,
    pub g12: f64,
    pub g23: f64,
    pub fric_to_sub: f64,
    pub roll_to_sub: f64,
}

/// `tyreLayers`: the tread's bulk added over the carcass liner, by default.
#[must_use]
pub fn tyre_layers(th: &TyresThermalPatchData) -> TyreLayers {
    TyreLayers {
        c_surf: th.surface_heat_capacity,
        c_sub: th.subsurface_heat_capacity.unwrap_or(0.62 * th.core_heat_capacity),
        c_core: th.core_heat_capacity,
        g12: th.surface_to_subsurface_transfer.unwrap_or(2.2 * th.surface_to_core),
        g23: th.subsurface_to_core_transfer.unwrap_or(1.4 * th.surface_to_core),
        fric_to_sub: th.friction_heat_to_subsurface.unwrap_or(0.22),
        roll_to_sub: th.rolling_heat_to_subsurface.unwrap_or(0.6),
    }
}

/// A JS-truthy `progressiveRate`: present, not 0, not NaN.
fn progressive(s: &SuspensionSettingUnits) -> Option<f64> {
    s.progressive_rate.filter(|p| *p != 0.0 && !p.is_nan())
}

/// `springForce`: a main spring in series with a helper that goes coil-bound
/// after `helper_range`, or a progressive one.
#[must_use]
pub fn spring_force(deflection: f64, s: &SuspensionSettingUnits) -> f64 {
    if deflection <= 0.0 {
        return 0.0;
    }
    let km = s.wheel_rate;
    let kh = s.helper_rate;
    if kh <= 0.0 || s.helper_range <= 0.0 {
        return match progressive(s) {
            Some(p) => (km + p * deflection) * deflection,
            None => km * deflection,
        };
    }
    let ks = (km * kh) / (km + kh);
    let bound = (s.helper_range * kh) / ks;
    if deflection <= bound { ks * deflection } else { ks * bound + km * (deflection - bound) }
}

/// `springDeflectionFor`: the deflection that gives `force` (`springForce`'s inverse).
#[must_use]
pub fn spring_deflection_for(force: f64, s: &SuspensionSettingUnits) -> f64 {
    if force <= 0.0 {
        return 0.0;
    }
    let km = s.wheel_rate;
    let kh = s.helper_rate;
    if kh <= 0.0 || s.helper_range <= 0.0 {
        return match progressive(s) {
            Some(p) => (2.0 * force) / (km + (km * km + 4.0 * p * force).sqrt()),
            None => force / km,
        };
    }
    let ks = (km * kh) / (km + kh);
    let bound = (s.helper_range * kh) / ks;
    if force <= ks * bound { force / ks } else { bound + (force - ks * bound) / km }
}

/// `damperForce`: slow rate up to the knee, fast beyond (`v` + = bump).
#[must_use]
pub fn damper_force(d: &DamperSettingsUnits, v: f64, knee: f64, rebound_knee: f64) -> f64 {
    if v >= 0.0 {
        return d.slow_bump * js::min(v, knee) + d.fast_bump * js::max(0.0, v - knee);
    }
    -(d.slow_rebound * js::min(-v, rebound_knee) + d.fast_rebound * js::max(0.0, -v - rebound_knee))
}

/// `stripLoadGrip`: grip of a patch whose strips carry `sh` of its load,
/// against an even load.
#[must_use]
pub fn strip_load_grip(sh: &[f64; 3], g0: f64, g1: f64, g2: f64, thermal_raw: f64) -> f64 {
    if thermal_raw <= 0.0 {
        return 1.0;
    }
    let e = STRIP_LOAD_SENSITIVITY;
    let sum = sh[0] * g0 * js::pow(3.0 * sh[0], e) + sh[1] * g1 * js::pow(3.0 * sh[1], e) + sh[2] * g2 * js::pow(3.0 * sh[2], e);
    sum / thermal_raw
}

/// `computeBandLoadShares`: the inner / middle / outer strips' shares of a
/// patch's load (pass [`STRIP_CAMBER_SHIFT`] and 0 for the TS defaults).
#[allow(clippy::too_many_arguments)]
pub fn compute_band_load_shares(
    out: &mut [f64; 3],
    camber_in_rad: f64,
    pressure_psi: f64,
    optimal_psi: f64,
    crown_gain: f64,
    growth_m: f64,
    camber_shift: f64,
    fy_in_over_fz: f64,
) {
    compute_contact_band_load_shares(out, camber_in_rad, pressure_psi, optimal_psi, crown_gain, growth_m, camber_shift, fy_in_over_fz);
}

/// `cot` of a diff ramp angle (deg), the ramp held to 5° at least.
#[must_use]
pub fn cot(deg: f64) -> f64 {
    1.0 / det64::tan(js::max(5.0, deg) * DEG2RAD)
}

/// `diffDialLevel`: a three-phase diff dial (1–12) as its lock share 0–1.
#[must_use]
pub fn diff_dial_level(dial: f64) -> f64 {
    (clamp(dial, 1.0, 12.0) - 1.0) / 11.0
}

/// `rampDiffDial`: a ramp diff's dial (1–12) as a scale on its lock, 0.65–1.35.
#[must_use]
pub fn ramp_diff_dial(level: f64) -> f64 {
    0.65 + ((clamp(level, 1.0, 12.0) - 1.0) / 11.0) * 0.7
}

/// `aeroLag`: a first-order lag's step share over `h` at time constant `tau`.
#[must_use]
pub fn aero_lag(h: f64, tau: f64) -> f64 {
    if tau > 0.0 { js::min(1.0, h / tau) } else { 1.0 }
}

/// `bumpRubberForce`: a bump rubber squeezed `into` metres at wheel speed `v`
/// (N at the wheel, + = up on the body), never pulling.
#[must_use]
pub fn bump_rubber_force(bs: &BumpStopSettingsUnits, into: f64, v: f64, damp_max: f64) -> f64 {
    let d = BUMP_RUBBER_DEFAULTS;
    let el = bs.rate * into + bs.progression * into * into;
    let c = js::min(damp_max, bs.damper.unwrap_or(d.damper) + bs.rising_damper.unwrap_or(d.rising_damper) * into);
    let load = el + c * v;
    if v >= 0.0 {
        return load;
    }
    let eta_el = bs.rebound_elastic_share.unwrap_or(d.rebound_elastic_share);
    let eta_c = bs.rebound_damper_share.unwrap_or(d.rebound_damper_share);
    let unload = js::max(0.0, eta_el * el + eta_c * c * v);
    let band = js::max(0.005, (1.5 * ((1.0 - eta_el) * el + (1.0 - eta_c) * c * 0.5)) / js::max(1.0, damp_max - c));
    let u = js::min(1.0, -v / band);
    js::max(0.0, load + (unload - load) * u * u * (3.0 - 2.0 * u))
}

/// `fitMagicFormula`: (B, C) so sin(C·atan(B·s)), B = tan(π/2C), falls to
/// `falloff` at s = 3 (60 bisection steps).
#[must_use]
pub fn fit_magic_formula(falloff: f64) -> (f64, f64) {
    let at3 = |c: f64| det64::sin(c * det64::atan(3.0 * det64::tan(PI / (2.0 * c))));
    let mut lo = 1.0001;
    let mut hi = 1.99;
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        if at3(mid) > falloff {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let c = 0.5 * (lo + hi);
    (det64::tan(PI / (2.0 * c)), c)
}

/// `evalRhMap`'s output.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RhOut {
    pub cl: f64,
    pub cd: f64,
    pub balance: f64,
}

/// A ride height's two neighbours in `axis` and the share between them.
fn rh_cell(axis: &[f64], x: f64) -> (usize, usize, f64) {
    let n = axis.len();
    if x <= axis[0] {
        return (0, 0, 0.0);
    }
    if x >= axis[n - 1] {
        return (n - 1, n - 1, 0.0);
    }
    let mut i = 0;
    while i < n - 2 && x > axis[i + 1] {
        i += 1;
    }
    let span = axis[i + 1] - axis[i];
    (i, i + 1, if span > 0.0 { (x - axis[i]) / span } else { 0.0 })
}

/// `evalRhMap`: bilinear CL, CD and balance of a ride-height map at the front
/// and rear ride heights.
#[must_use]
pub fn eval_rh_map(map: &AeroRideHeightMap, front: f64, rear: f64) -> RhOut {
    let (r0, r1, tr) = rh_cell(&map.rear_rh, rear);
    let (c0, c1, tc) = rh_cell(&map.front_rh, front);
    let bilinear = |t: &[Vec<f64>]| {
        let (a, b) = (&t[r0], &t[r1]);
        let top = a[c0] + (a[c1] - a[c0]) * tc;
        let bot = b[c0] + (b[c1] - b[c0]) * tc;
        top + (bot - top) * tr
    };
    RhOut { cl: bilinear(&map.cl), cd: bilinear(&map.cd), balance: bilinear(&map.balance) }
}

/// `inLapWindow`: `p` inside [start, end] of a lap, wrapping past the line.
#[must_use]
pub fn in_lap_window(p: f64, start: f64, end: f64) -> bool {
    if start <= end { p >= start && p <= end } else { p >= start || p <= end }
}

/// `TyreRuntime.grain`: the grain and blister thresholds (°C).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GrainThresholds {
    pub grain_below: f64,
    pub heal_from: f64,
    pub heal_to: f64,
    pub blister_above: f64,
}

/// `TyreRuntime`: one axle's compound, its tables and the values derived from it.
#[derive(Clone, Debug, PartialEq)]
pub struct TyreRuntime {
    /// The compound, the rear's override merged in.
    pub data: TyresCompoundData,
    pub thermal: Lut,
    pub camber_lut: Option<Lut>,
    pub pressure_spring: Lut,
    pub tan_peak_angle: f64,
    pub p_ky2: f64,
    pub peak_force_y0: f64,
    pub peak_slip_ratio: f64,
    pub nominal_peak_brake_slip: f64,
    pub nominal_peak_drive_slip: f64,
    pub b: f64,
    pub c: f64,
    pub use_falloff: bool,
    pub falloff_level: f64,
    pub falloff_slope: f64,
    pub camber_thrust_limit: f64,
    pub fz0: f64,
    pub dy_curve: Option<Lut>,
    pub dx_curve: Option<Lut>,
    pub brake_dx_mod: f64,
    pub grain: GrainThresholds,
    pub brush: Option<BrushTyre>,
    pub peak_window_c: [f64; 2],
    pub dry_overheat_sensitivity: f64,
    /// This axle's tyre over the front's (tread width × radius).
    pub thermal_size: f64,
    pub wear_curve: Option<Lut>,
    pub wear_out_km: f64,
    pub wear_cliff: f64,
    pub heat_history_loss: f64,
    /// V4: what the compound grips with once it slides, on a dry road.
    pub v4_slide: crate::v4::slide_v4::Slide,
    /// V4: the compound's curing (the default law unless the car gives its own).
    pub v4_cure: crate::v4::thermal_v4::CureParams,
    pub layers: TyreLayers,
    pub rim_gas: RimGas,
}

/// A validated config's table; the TS's `new Lut` throws on the same input.
fn lut(points: &[[f64; 2]]) -> Lut {
    Lut::new(points).expect("a config table is a valid Lut")
}

/// `{ ...base, ...over }` for a config struct and its `Partial`: the keys
/// `over` gives replace `base`'s (a JSON config has no `undefined` keys, so
/// absent and `null` are the same).
fn spread<T, P>(base: &T, over: Option<&P>) -> T
where
    T: Clone + serde::Serialize + serde::de::DeserializeOwned,
    P: serde::Serialize,
{
    let Some(over) = over else { return base.clone() };
    let (Ok(Value::Object(mut b)), Ok(Value::Object(o))) = (serde_json::to_value(base), serde_json::to_value(over)) else {
        unreachable!("config structs serialize to JSON objects")
    };
    for (k, v) in o {
        if !v.is_null() {
            b.insert(k, v);
        }
    }
    serde_json::from_value(Value::Object(b)).expect("a Partial's keys are its struct's")
}

/// `createTyreRuntime`: the runtime for one axle. The rear merges the
/// compound's `rearOverride`.
#[must_use]
pub fn create_tyre_runtime(compound: &TyresCompoundData, rear: bool) -> TyreRuntime {
    let o = if rear { compound.rear_override.as_ref() } else { None };
    let data = match o {
        Some(o) => {
            let mut d = compound.clone();
            d.model_data = spread(&compound.model_data, o.model_data.as_ref());
            d.camber_data = spread(&compound.camber_data, o.camber_data.as_ref());
            d.pressure_data = spread(&compound.pressure_data, o.pressure_data.as_ref());
            d.thermal_data = spread(&compound.thermal_data, o.thermal_data.as_ref());
            d.wear = o.wear.clone().or_else(|| compound.wear.clone());
            d
        }
        None => compound.clone(),
    };
    let model = &data.model_data;
    let own_fz0 = o.and_then(|o| o.model_data.as_ref()).and_then(|m| m.fz0).is_some();
    let fz0 = if rear && !own_fz0 { model.fz0 * (data.rear.width / data.front.width) } else { model.fz0 };
    let (b, c) = fit_magic_formula(model.falloff_level);
    let cam = &data.camber_data;
    let fla = match model.friction_limit_angle {
        Some(a) if a > 0.0 => a,
        _ => DEFAULT_FRICTION_LIMIT_ANGLE_DEG,
    };
    let tan_peak_angle = det64::tan(fla * DEG2RAD);
    let brush = (model.curve == Some(TyreCurve::Brush)).then(|| create_brush_tyre(model, tan_peak_angle, fz0));
    let dy_curve = model.dy_curve.as_deref().map(lut);
    let (nominal_peak_brake_slip, nominal_peak_drive_slip) = match &brush {
        Some(br) => (
            brush_peak_brake_slip_ratio(br.tan_peak0, br.long_stiffness_mult),
            brush_peak_drive_slip_ratio(br.tan_peak0, br.long_stiffness_mult),
        ),
        None => (model.slip_ratio_limit, model.slip_ratio_limit),
    };
    let wear_curve = data.wear.as_ref().map(|w| {
        let pts: Vec<[f64; 2]> = w.curve.iter().map(|&[km, pct]| [km, pct / 100.0]).collect();
        lut(&pts)
    });
    TyreRuntime {
        thermal: lut(&data.thermal_data.thermal_performance_curve),
        camber_lut: cam.dcamber_lut.as_deref().map(lut),
        pressure_spring: lut(&data.pressure_data.pressure_spring_curve),
        tan_peak_angle,
        p_ky2: model.p_ky2,
        peak_force_y0: dy_curve.as_ref().map_or(model.dy0, |l| l.evaluate(fz0)) * fz0,
        peak_slip_ratio: model.slip_ratio_limit,
        nominal_peak_brake_slip,
        nominal_peak_drive_slip,
        b,
        c,
        use_falloff: model.use_slip_falloff,
        falloff_level: model.falloff_level,
        falloff_slope: js::max(0.0, model.falloff_slope),
        camber_thrust_limit: if cam.contact_camber_c2 > 0.0 {
            (cam.contact_camber_c1 / (3.0 * cam.contact_camber_c2)).sqrt()
        } else {
            f64::INFINITY
        },
        fz0,
        dy_curve,
        dx_curve: model.dx_curve.as_deref().map(lut),
        brake_dx_mod: model.brake_dx_mod.unwrap_or(0.0),
        grain: tyre_grain_thresholds_c(data.thermal_data.optimal_temp_c),
        brush,
        peak_window_c: grip_curve_peak_window_c(&data.thermal_data.thermal_performance_curve),
        dry_overheat_sensitivity: dry_overheat_sensitivity_for_compound(&data),
        thermal_size: if rear {
            (compound.rear.width * compound.rear.radius) / (compound.front.width * compound.front.radius)
        } else {
            1.0
        },
        wear_curve,
        wear_out_km: data.wear.as_ref().map_or(0.0, |w| w.curve[w.curve.len() - 1][0]),
        wear_cliff: wear_cliff_share(data.wear.as_ref().map(|w| w.curve.as_slice())),
        heat_history_loss: data.thermal_data.heat_history_loss.unwrap_or(HEAT_HISTORY_LOSS_PER_SQRT_KKS),
        v4_slide: crate::v4::slide_v4::Slide::dry(&data),
        v4_cure: crate::v4::thermal_v4::CureParams::default(),
        layers: tyre_layers(&data.thermal_data),
        rim_gas: RIM_GAS_DEFAULTS.merged(data.thermal_data.rim_gas.as_ref()),
        data,
    }
}

/// `wearCliffShare`: the share of its tread a band has worn where the
/// compound's grip cliff starts; `curve` is grip (% of new) against km slid,
/// without one the generic wear law's.
#[must_use]
pub fn wear_cliff_share(curve: Option<&[[f64; 2]]>) -> f64 {
    let pts: Vec<[f64; 2]> = match curve {
        Some(c) if c.len() > 1 => {
            let end = c[c.len() - 1][0];
            c.iter().map(|&[km, pct]| [km / end, pct / 100.0]).collect()
        }
        _ => (0..=100).map(|i| [f64::from(i) / 100.0, wear_grip_multiplier(f64::from(i) / 100.0)]).collect(),
    };
    js::min(grip_cliff_share(&pts), grip_loss_share(&pts, WEAR_STOP_MAX_LOSS))
}

/// `gripLossShare`: where a grip-against-wear curve first falls `loss` below
/// its best so far; 1: never.
fn grip_loss_share(pts: &[[f64; 2]], loss: f64) -> f64 {
    let mut best = 0.0;
    for i in 0..pts.len() {
        let [x, g] = pts[i];
        let floor = best * (1.0 - loss);
        if i > 0 && g < floor {
            let [x0, g0] = pts[i - 1];
            return x0 + ((g0 - floor) / js::max(1e-9, g0 - g)) * (x - x0);
        }
        best = js::max(best, g);
    }
    1.0
}

/// `gripCliffShare`.
fn grip_cliff_share(pts: &[[f64; 2]]) -> f64 {
    let mut best = 0.0;
    let mut best_at = 0.0;
    let last = pts[pts.len() - 1][1];
    for i in 0..pts.len().saturating_sub(1) {
        let [x, g] = pts[i];
        if g >= best {
            best = g;
            best_at = x;
            continue;
        }
        let lost = 1.0 - g / best;
        let left = (g - last) / best;
        let rate = (g - pts[i + 1][1]) / best / (pts[i + 1][0] - x);
        if lost >= WEAR_CLIFF_MIN_LOSS && left >= WEAR_CLIFF_MIN_LOSS && rate >= (WEAR_CLIFF_RATE_RATIO * lost) / (x - best_at) {
            return x;
        }
    }
    WEAR_NO_CLIFF_SHARE
}

/// `gripCurvePeakWindowC`: first and last temperature (°C) at which a
/// grip-against-temperature curve is at its peak.
#[must_use]
pub fn grip_curve_peak_window_c(curve: &[[f64; 2]]) -> [f64; 2] {
    let mut peak = 0.0;
    for &[_, grip] in curve {
        peak = js::max(peak, grip);
    }
    let at = |p: &&[f64; 2]| p[1] >= peak - 1e-6;
    let first = curve.iter().find(at).map_or(f64::NAN, |p| p[0]);
    let last = curve.iter().rev().find(at).map_or(f64::NAN, |p| p[0]);
    [first, last]
}

/// `tyrePeakMu`'s axis.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TyreAxis {
    X,
    Y,
}

/// `tyrePeakMu`: peak friction coefficient at load `fz` (N) along `axis`,
/// before temperature, pressure, camber, wear and water.
#[must_use]
pub fn tyre_peak_mu(t: &TyreRuntime, fz: f64, axis: TyreAxis) -> f64 {
    let curve = match axis {
        TyreAxis::Y => t.dy_curve.as_ref(),
        TyreAxis::X => t.dx_curve.as_ref(),
    };
    if let Some(c) = curve {
        return c.evaluate(fz);
    }
    let m = &t.data.model_data;
    let load_ref = js::max(MIN_LOAD_RATIO, fz / t.fz0);
    match axis {
        TyreAxis::Y => m.dy0 * js::pow(load_ref, m.ls_exp_y - 1.0),
        TyreAxis::X => m.dx0 * js::pow(load_ref, m.ls_exp_x - 1.0),
    }
}

/// `tyreCorneringStiffnessLoadFactor`.
#[must_use]
pub fn tyre_cornering_stiffness_load_factor(t: &TyreRuntime, fz: f64) -> f64 {
    let x = js::max(MIN_LOAD_RATIO, fz / t.fz0);
    let p2 = t.p_ky2 * t.p_ky2;
    (x * (p2 + 1.0)) / (p2 + x * x)
}

/// `tyrePeakSlipTan`: tan of the peak slip angle at load `fz`.
#[must_use]
pub fn tyre_peak_slip_tan(t: &TyreRuntime, fz: f64) -> f64 {
    let fz_l = js::max(fz, MIN_LOAD_RATIO * t.fz0);
    (t.tan_peak_angle * tyre_peak_mu(t, fz_l, TyreAxis::Y) * fz_l) / (t.peak_force_y0 * tyre_cornering_stiffness_load_factor(t, fz_l))
}

/// `tyreCarcassStiffnessFactor`: vertical stiffness scale at carcass temperature.
#[must_use]
pub fn tyre_carcass_stiffness_factor(th: &TyresThermalPatchData, carcass_c: f64) -> f64 {
    js::max(0.7, 1.0 + th.thermal_vertical_k * (carcass_c - th.thermal_vertical_ref_c))
}

/// `tyreGrainThresholdsC`.
#[must_use]
pub fn tyre_grain_thresholds_c(optimal_temp_c: [f64; 2]) -> GrainThresholds {
    let [low, high] = optimal_temp_c;
    GrainThresholds { grain_below: low - 17.0, heal_from: low - 17.0, heal_to: high + 5.0, blister_above: high + 13.0 }
}

/// `tyrePressureGrip`: grip scale at `psi`.
#[must_use]
pub fn tyre_pressure_grip(p: &TyresPressureData, psi: f64) -> f64 {
    if let Some(loss) = p.pressure_grip_loss_per_psi {
        return js::max(0.5, 1.0 / (1.0 + loss * (psi - p.optimal_psi).abs()));
    }
    let dp = (psi - p.optimal_psi) / p.optimal_psi;
    js::max(0.5, 1.0 - p.pressure_grip_sensitivity * dp * dp)
}

/// `tyreSlipCurve`: normalised force at normalised slip `s`.
#[must_use]
pub fn tyre_slip_curve(t: &TyreRuntime, s: f64) -> f64 {
    if t.use_falloff && s > 1.0 {
        let d = s - 1.0;
        return t.falloff_level + (1.0 - t.falloff_level) * det64::exp(-t.falloff_slope * d * d);
    }
    det64::sin(t.c * det64::atan(t.b * s))
}

/// `slipCurveOverS`.
fn slip_curve_over_s(t: &TyreRuntime, s: f64) -> f64 {
    if s > 1e-6 { tyre_slip_curve(t, s) / s } else { t.b * t.c }
}

/// `combinedSlipForces`'s output.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CombinedSlip {
    pub fx: f64,
    pub fy: f64,
    pub sx: f64,
    pub sy: f64,
}

/// `combinedSlipForces`: normalised forces of combined slip (`sx`, `sy`).
pub fn combined_slip_forces(t: &TyreRuntime, model: &TyresModelData, sx: f64, sy: f64, out: &mut CombinedSlip) {
    let mut sxm = sx;
    let mut sym = sy;
    if model.new_combined {
        sxm = sx * (1.0 - model.fx_scale_sa * js::min(1.0, sy.abs())) + model.fx_shift_sa * sy;
        sym = sy * (1.0 - model.fy_scale_sr * js::min(1.0, sx.abs())) + model.fy_shift_sr * sx;
    }
    let f_over_s = slip_curve_over_s(t, js::hypot(sxm, sym));
    out.fx = sxm * f_over_s;
    out.fy = sym * f_over_s;
    out.sx = sxm;
    out.sy = sym;
}

/// `defaultColdPressurePsi`: the set pressure, else the cold pressure that
/// brings the gas to the optimum at the working window's centre (0.1 psi).
#[must_use]
pub fn default_cold_pressure_psi(t: &TyresCompoundData) -> f64 {
    let p = &t.pressure_data;
    if let Some(set) = p.set_psi {
        return set;
    }
    let target_gas_c = 0.5 * (t.thermal_data.optimal_temp_c[0] + t.thermal_data.optimal_temp_c[1]);
    let stretch = t
        .thermal_data
        .rim_gas
        .as_ref()
        .and_then(|r| r.carcass_volume_stretch_per_psi)
        .unwrap_or(RIM_GAS_DEFAULTS.carcass_volume_stretch_per_psi);
    js::round(tyre_cold_pressure_for_gas(p.optimal_psi, p.cold_ref_c, target_gas_c, stretch) * 10.0) / 10.0
}

/// `ManagementLuts`: a performance mode's energy-management tables.
#[derive(Clone, Debug, PartialEq)]
pub struct ManagementLuts {
    pub deploy_above: Lut,
    pub superclip_below: Lut,
}

/// `managementLuts`.
#[must_use]
pub fn management_luts(m: &PerformanceModeData) -> Option<ManagementLuts> {
    m.energy_management
        .as_ref()
        .map(|em| ManagementLuts { deploy_above: lut(&em.deploy_above_s_per_mj), superclip_below: lut(&em.superclip_below_s_per_mj) })
}
