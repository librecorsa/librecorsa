//! Dynamic track surface evolution on a 256-sector × 5-lane grid: racing-line
//! rubber from tyre shear work, off-line marbles from sliding, rain washout, wet
//! groove inversion and local surface temperature. Port of the
//! `TrackEvolutionState` part of `src/lib/sim/track-evolution.ts` (with
//! `wetGrooveGripEffect` / `wetnessFromWater` from `wet-tyres.ts` and the
//! per-wheel sampling of `track-environment.ts`).
//!
//! `lane_rubber` and `lane_marbles` are `Float32Array`s in the TS: values are
//! computed in f64 and rounded to f32 on every store, here too.

use crate::asphalt_thermal::{AsphaltEnv, AsphaltParams, AsphaltThermalGrid};
use crate::num::{clamp, floor, max, min, min_max};
use lc_math::det64::exp;

/// Sectors along the lap.
pub const TRACK_EVOLUTION_SECTORS: usize = 256;
/// Sector-area scale relative to the original 64-sector grid (per-lap rates stay resolution-invariant).
const SECTOR_DENSITY_SCALE: f64 = TRACK_EVOLUTION_SECTORS as f64 / 64.0;
/// Lateral lanes per sector, centred on the racing line at [-5, -2.5, 0, +2.5, +5] m.
pub const TRACK_EVOLUTION_LANES: usize = 5;
/// Lane spacing (m).
pub const TRACK_EVOLUTION_LANE_SPACING_M: f64 = 2.5;
const CELLS: usize = TRACK_EVOLUTION_SECTORS * TRACK_EVOLUTION_LANES;
const CENTER_LANE: usize = 2;
/// Rubber on a track at its natural level.
pub const BASELINE_RUBBER: f64 = 0.65;
/// [`TrackEvolution::sample_into`]'s dry grip where the road has all the rubber it can take (rubber 1): its highest.
pub const RUBBERED_GRIP: f64 = 1.0 + (0.072 * (1.0 - BASELINE_RUBBER) - 0.015 * (1.0 - BASELINE_RUBBER) * (1.0 - BASELINE_RUBBER));
/// Steps of wetness in [`BEST_GRIP`], and of rubber tried for each.
const BEST_WET_STEPS: usize = 128;
const BEST_RUBBER_STEPS: usize = 200;
/// [`best_grip`] at each step of wetness, dry to wet.
static BEST_GRIP: [f64; BEST_WET_STEPS + 1] = best_grips();
/// Damping of groove accumulation in areas with loose dust / marbles.
pub const GROOVE_DUST_DAMPING: f64 = 0.25;
/// Base track surface temperature (°C).
pub const TRACK_EVOLUTION_BASE_C: f64 = 41.0;
/// Rubber laid per second by a car on the line, before the slip-energy part.
const RUBBER_BASE_RATE_PER_S: f64 = 9.0e-4;
/// Heavy rain rinses the line toward this rubber level with a ~20 min time constant, and the marbles three times as fast.
/// Estimates: no measured rate for rain on a race track's rubber was found. Rubber bonded to a runway comes off only with
/// chemicals or water at high pressure, so rain is slow at it.
const WASHED_RUBBER: f64 = 0.35;
const WASH_RATE_PER_S: f64 = 1.0 / 1200.0;
/// [`TrackEvolution::rain_on`] washes the road once this much rain has gathered (seconds of the heaviest): a step's share
/// is lost in the rounding of an `f32` lane.
const RAIN_LOT_S: f64 = 0.1;
/// Wetness above which the polished racing line turns slicker than the tarmac off it.
pub const GROOVE_WET_TRANSITION_FACTOR: f64 = 0.18;
/// GPU flux sectors (`lc_sim::abi::TRACK_FLUX_SECTORS`).
pub const FLUX_SECTORS: usize = 64;
/// Evolution sectors folded into one flux sector.
const FLUX_FOLD: usize = TRACK_EVOLUTION_SECTORS / FLUX_SECTORS;

/// Starting grip of the road (`SurfaceGripPresetId`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SurfaceGripPreset {
    Green,
    Light,
    Medium,
    Natural,
    Heavy,
    Saturated,
}

impl SurfaceGripPreset {
    /// `SURFACE_GRIP_PRESET_RUBBER`.
    #[must_use]
    pub const fn rubber(self) -> f64 {
        match self {
            Self::Green => 0.08,
            Self::Light => 0.30,
            Self::Medium => 0.50,
            Self::Natural => BASELINE_RUBBER,
            Self::Heavy => 0.80,
            Self::Saturated => 0.95,
        }
    }
}

/// What the road does to a tyre at one point.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrackEvolutionSample {
    /// Surface grip multiplier from rubber vs marbles and wet groove inversion (0.82..1.03).
    pub grip_multiplier: f64,
    /// Off-line marble density at the queried lateral offset (0..1).
    pub marble_level: f64,
    /// Local rubber saturation (0..1).
    pub rubber_level: f64,
    /// Local track surface temperature (°C).
    pub track_temp_c: f64,
    /// Alias of `track_temp_c`.
    pub track_surface_temp_c: f64,
    /// Wet-groove grip penalty on the polished line when wet (≤ 0).
    pub groove_wet_penalty: f64,
    /// Per-wheel grip multipliers, `[FR, FL, RR, RL]`.
    pub wheel_grip_multiplier: [f64; 4],
    /// Per-wheel marble densities, `[FR, FL, RR, RL]`.
    pub wheel_marble_level: [f64; 4],
}

impl Default for TrackEvolutionSample {
    /// `DEFAULT_TRACK_EVOLUTION_SAMPLE`, with the per-wheel arrays a caller starts from.
    fn default() -> Self {
        Self {
            grip_multiplier: 1.0,
            marble_level: 0.0,
            rubber_level: BASELINE_RUBBER,
            track_temp_c: TRACK_EVOLUTION_BASE_C,
            track_surface_temp_c: TRACK_EVOLUTION_BASE_C,
            groove_wet_penalty: 0.0,
            wheel_grip_multiplier: [1.0; 4],
            wheel_marble_level: [0.0; 4],
        }
    }
}

/// One GPU flux sector: 4 consecutive evolution sectors folded together, for the
/// renderer's `TrackSectorEntry` (lc-track does not depend on lc-sim; the caller
/// maps the fields).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SectorFlux64 {
    /// Mean racing-line (centre lane) rubber (0..1).
    pub rubber_line: f32,
    /// Wetness on the racing line (0..1), from the standing water.
    pub wetness_line: f32,
    /// Wetness off the line (0..1), from the standing water.
    pub wetness_offline: f32,
    /// Mean off-line marble peak (0..1).
    pub marbles_offline: f32,
    /// Base temperature plus the mean frictional heating (°C).
    pub track_temp_c: f32,
    /// The standing water passed in (mm).
    pub standing_water_mm: f32,
    /// Reserved: the evolution grid holds no ripple state, so 0.
    pub ripple_energy: f32,
}

#[allow(clippy::neg_cmp_op_on_partial_ord)]
fn smoothstep(a: f64, b: f64, x: f64) -> f64 {
    let t = min(1.0, max(0.0, (x - a) / (b - a)));
    t * t * (3.0 - 2.0 * t)
}

/// `wetnessFromWater`: how wet the surface acts (0 dry … 1 fully wet) for a water film of `water_mm`.
#[must_use]
#[allow(clippy::neg_cmp_op_on_partial_ord)]
pub fn wetness_from_water(water_mm: f64) -> f64 {
    if !(water_mm > 0.0) {
        return 0.0;
    }
    1.0 - exp(-water_mm / 0.4)
}

/// `wetGrooveGripEffect`: grip lost on polished rubber once wet (≤ 0).
#[must_use]
#[allow(clippy::neg_cmp_op_on_partial_ord)]
pub fn wet_groove_grip_effect(rubber_level: f64, wetness: f64, on_line_weight: f64, severity: f64) -> f64 {
    if !(wetness > GROOVE_WET_TRANSITION_FACTOR) || !(rubber_level > 0.0) || !(on_line_weight > 0.0) || !(severity > 0.0) {
        return 0.0;
    }
    let r = min_max(rubber_level, 0.0, 1.0);
    let w = min_max(wetness, 0.0, 1.0);
    let transition = smoothstep(GROOVE_WET_TRANSITION_FACTOR, 0.65, w);
    let linear_loss = -0.055 * r;
    let sqrd_loss = -0.03 * r * r;
    (linear_loss + sqrd_loss) * transition * min_max(on_line_weight, 0.0, 1.0) * min(1.0, severity)
}

/// The most grip [`TrackEvolution::sample_into`] gives a road this wet, whatever its rubber: [`RUBBERED_GRIP`] on a dry
/// one, and on a wet one, where polished rubber is slippery, that of a road with about half of it.
#[must_use]
pub fn best_grip(wetness: f64) -> f64 {
    let x = if wetness > 0.0 { min(1.0, wetness) * BEST_WET_STEPS as f64 } else { return RUBBERED_GRIP };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let i = (floor(x) as usize).min(BEST_WET_STEPS - 1);
    BEST_GRIP[i] + (BEST_GRIP[i + 1] - BEST_GRIP[i]) * (x - i as f64)
}

/// [`BEST_GRIP`]: the same curves as `sample_into`'s, tried at every step of rubber.
const fn best_grips() -> [f64; BEST_WET_STEPS + 1] {
    let mut out = [RUBBERED_GRIP; BEST_WET_STEPS + 1];
    let mut i = 1;
    while i <= BEST_WET_STEPS {
        let wet = i as f64 / BEST_WET_STEPS as f64;
        let t = (wet - GROOVE_WET_TRANSITION_FACTOR) / (0.65 - GROOVE_WET_TRANSITION_FACTOR);
        let t = if t < 0.0 { 0.0 } else if t > 1.0 { 1.0 } else { t };
        let slippery = t * t * (3.0 - 2.0 * t);
        let (mut best, mut j) = (0.0, 0);
        while j <= BEST_RUBBER_STEPS {
            let r = j as f64 / BEST_RUBBER_STEPS as f64;
            let dr = r - BASELINE_RUBBER;
            let polish = (r - 0.5) / 0.45;
            let polish = if polish < 0.0 { 0.0 } else if polish > 1.0 { 1.0 } else { polish };
            let dry = 0.072 * dr - 0.015 * dr * if dr < 0.0 { -dr } else { dr };
            let g = 1.0 + dry * (1.0 - 0.75 * wet) - (0.055 * r + 0.03 * r * r) * slippery * polish;
            if g > best {
                best = g;
            }
            j += 1;
        }
        out[i] = best;
        i += 1;
    }
    out
}

/// Lane coordinate (0..4) of a lateral offset from the racing line, and its two lanes and weight.
fn lane_coord(d_lat: f64) -> (f64, usize, usize, f64) {
    let u_raw = d_lat / TRACK_EVOLUTION_LANE_SPACING_M + CENTER_LANE as f64;
    let last = (TRACK_EVOLUTION_LANES - 1) as f64;
    let u = if u_raw < 0.0 {
        0.0
    } else if u_raw > last {
        last
    } else {
        u_raw
    };
    let l0f = floor(u);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let l0 = l0f as usize;
    let l1 = if l0 < TRACK_EVOLUTION_LANES - 1 { l0 + 1 } else { l0 };
    (u, l0, l1, u - l0f)
}

/// The road's rubber, marbles and temperature over one lap.
#[derive(Clone, Debug, PartialEq)]
pub struct TrackEvolution {
    track_length_m: f64,
    /// Racing-line (centre lane) rubber per sector, mirrored from `lane_rubber`.
    pub racing_line_rubber: [f64; TRACK_EVOLUTION_SECTORS],
    /// Outer off-line marble peak per sector, mirrored from `lane_marbles`.
    pub off_line_marbles: [f64; TRACK_EVOLUTION_SECTORS],
    /// Frictional heating per sector (°C over the base).
    pub sector_temp_delta_c: [f64; TRACK_EVOLUTION_SECTORS],
    /// Rubber saturation, `[sector * 5 + lane]` (f32, as the TS `Float32Array`).
    pub lane_rubber: [f32; CELLS],
    /// Loose marble density, `[sector * 5 + lane]` (f32).
    pub lane_marbles: [f32; CELLS],
    pub base_track_temp_c: f64,
    /// Road evolution rate scale (1 normal, 0 static).
    pub time_scale: f64,
    full_grip_held: bool,
    /// Rain on a V4 road since its last wash (seconds of the heaviest).
    rain_s: f64,
    /// Rubber share of each lane above the baseline (a Gaussian across the groove).
    lane_groove_weight: [f64; TRACK_EVOLUTION_LANES],
    /// The V4 road's two-layer asphalt temperature, once [`Self::step_asphalt_thermal`]
    /// has run. While `None` the temperatures are `base_track_temp_c` plus the
    /// frictional `sector_temp_delta_c`, as before.
    asphalt: Option<AsphaltThermalGrid<TRACK_EVOLUTION_SECTORS>>,
}

/// The TS class name.
pub type TrackEvolutionState = TrackEvolution;

impl TrackEvolution {
    /// A lap of `track_length_m` (at least 100 m) at the natural rubber level.
    #[must_use]
    pub fn new(track_length_m: f64, base_track_temp_c: f64) -> Self {
        let edge = exp(-(5.0 * 5.0) / (2.0 * 2.1 * 2.1));
        let near = exp(-(2.5 * 2.5) / (2.0 * 2.1 * 2.1));
        let mut s = Self {
            track_length_m: max(100.0, track_length_m),
            racing_line_rubber: [0.0; TRACK_EVOLUTION_SECTORS],
            off_line_marbles: [0.0; TRACK_EVOLUTION_SECTORS],
            sector_temp_delta_c: [0.0; TRACK_EVOLUTION_SECTORS],
            lane_rubber: [0.0; CELLS],
            lane_marbles: [0.0; CELLS],
            base_track_temp_c,
            time_scale: 1.0,
            full_grip_held: false,
            rain_s: 0.0,
            lane_groove_weight: [edge, near, 1.0, near, edge],
            asphalt: None,
        };
        s.reset(BASELINE_RUBBER);
        s
    }

    #[must_use]
    pub const fn track_length_m(&self) -> f64 {
        self.track_length_m
    }

    /// Back to an even road at `initial_rubber` (or full grip while held).
    pub fn reset(&mut self, initial_rubber: f64) {
        let raw = if self.full_grip_held { 1.0 } else { initial_rubber };
        let r = min(1.0, max(0.0, raw));
        self.racing_line_rubber = [r; TRACK_EVOLUTION_SECTORS];
        self.off_line_marbles = [0.0; TRACK_EVOLUTION_SECTORS];
        self.sector_temp_delta_c = [0.0; TRACK_EVOLUTION_SECTORS];
        self.lane_marbles = [0.0; CELLS];
        self.rain_s = 0.0;
        for l in 0..TRACK_EVOLUTION_LANES {
            // Above baseline rubber concentrates in the groove; below it the whole width starts even
            let lane_r = if r >= BASELINE_RUBBER { BASELINE_RUBBER + (r - BASELINE_RUBBER) * self.lane_groove_weight[l] } else { r };
            for s in 0..TRACK_EVOLUTION_SECTORS {
                #[allow(clippy::cast_possible_truncation)]
                let v = lane_r as f32;
                self.lane_rubber[s * TRACK_EVOLUTION_LANES + l] = v;
            }
        }
    }

    /// [`Self::reset`] to a preset's rubber.
    pub fn reset_preset(&mut self, preset: SurfaceGripPreset) {
        self.reset(preset.rubber());
    }

    /// Holds the road at full grip (time trial), or lets it go.
    pub fn hold_full_grip(&mut self, on: bool) {
        self.full_grip_held = on;
        if on {
            self.reset(BASELINE_RUBBER);
        }
    }

    #[must_use]
    pub const fn full_grip(&self) -> bool {
        self.full_grip_held
    }

    fn sector_index(&self, s_meters: f64) -> usize {
        let u = (((s_meters / self.track_length_m) % 1.0) + 1.0) % 1.0;
        let i = min((TRACK_EVOLUTION_SECTORS - 1) as f64, floor(u * TRACK_EVOLUTION_SECTORS as f64));
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let i = i as usize;
        i
    }

    #[allow(clippy::cast_possible_truncation)]
    fn deposit_at(&mut self, s_meters: f64, lateral_offset_m: f64, racing_line_lat_m: f64, slip_power_w: f64, dt: f64, single_wheel: bool) {
        // A non-finite input (a car mid-reset) must not poison a sector for the rest of the session
        if !(s_meters + lateral_offset_m + racing_line_lat_m + slip_power_w + dt).is_finite() || dt <= 0.0 {
            return;
        }
        if self.time_scale <= 0.0 || self.full_grip_held {
            return;
        }
        let scaled_dt = dt * self.time_scale;
        let idx = self.sector_index(s_meters);
        let base = idx * TRACK_EVOLUTION_LANES;
        let (u_lane, l0, l1, tl) = lane_coord(lateral_offset_m - racing_line_lat_m);
        let energy_j = max(0.0, slip_power_w) * scaled_dt * SECTOR_DENSITY_SCALE;
        let base_rate = (if single_wheel { RUBBER_BASE_RATE_PER_S * 0.25 } else { RUBBER_BASE_RATE_PER_S }) * SECTOR_DENSITY_SCALE;
        let sweep_rate = (if single_wheel { 3.0e-5 } else { 1.2e-4 }) * SECTOR_DENSITY_SCALE;
        let base_delta = base_rate * scaled_dt + energy_j * 2.2e-9;
        let sweep_delta = sweep_rate * scaled_dt;

        // Lay rubber into the lane(s) driven over and sweep loose marbles away from the path
        let w0 = if l0 == l1 { 1.0 } else { 1.0 - tl };
        let cell0 = base + l0;
        let cur_r0 = f64::from(self.lane_rubber[cell0]);
        let next_r0 = cur_r0 + base_delta * w0 * (1.0 - GROOVE_DUST_DAMPING * f64::from(self.lane_marbles[cell0])) * (1.0 - cur_r0);
        self.lane_rubber[cell0] = if next_r0 < 1.0 { next_r0 as f32 } else { 1.0 };
        let next_m0 = f64::from(self.lane_marbles[cell0]) - sweep_delta * w0;
        self.lane_marbles[cell0] = if next_m0 > 0.0 { next_m0 as f32 } else { 0.0 };
        if l1 != l0 && tl > 0.0 {
            let cell1 = base + l1;
            let cur_r1 = f64::from(self.lane_rubber[cell1]);
            let next_r1 = cur_r1 + base_delta * tl * (1.0 - GROOVE_DUST_DAMPING * f64::from(self.lane_marbles[cell1])) * (1.0 - cur_r1);
            self.lane_rubber[cell1] = if next_r1 < 1.0 { next_r1 as f32 } else { 1.0 };
            let next_m1 = f64::from(self.lane_marbles[cell1]) - sweep_delta * tl;
            self.lane_marbles[cell1] = if next_m1 > 0.0 { next_m1 as f32 } else { 0.0 };
        }

        // High sliding power sheds marbles outward into neighbouring off-path lanes
        let shed_threshold = if single_wheel { 3_000.0 } else { 12_000.0 };
        if slip_power_w > shed_threshold {
            let marble_shed = (slip_power_w - shed_threshold) * scaled_dt * 1.4e-8 * SECTOR_DENSITY_SCALE;
            for m in 0..TRACK_EVOLUTION_LANES {
                let dist_lanes = (m as f64 - u_lane).abs();
                if dist_lanes >= 0.75 {
                    let share = if dist_lanes >= 1.5 { 1.0 } else { 0.45 };
                    let cell = base + m;
                    self.lane_marbles[cell] = min(1.0, f64::from(self.lane_marbles[cell]) + marble_shed * share) as f32;
                }
            }
        }

        // Mirror centre-lane rubber and outer-lane marble peaks onto the per-sector views
        self.mirror_sector(idx);

        if let Some(a) = self.asphalt.as_mut() {
            a.add_friction(idx, max(0.0, slip_power_w) * scaled_dt);
        }

        // Local asphalt frictional heating
        let cool_dt = if single_wheel { scaled_dt * 0.25 } else { scaled_dt };
        let t = self.sector_temp_delta_c[idx];
        self.sector_temp_delta_c[idx] = min(4.5, max(0.0, t + energy_j * 4.0e-9 - 0.008 * cool_dt * t));
    }

    fn mirror_sector(&mut self, idx: usize) {
        let base = idx * TRACK_EVOLUTION_LANES;
        self.racing_line_rubber[idx] = f64::from(self.lane_rubber[base + CENTER_LANE]);
        self.off_line_marbles[idx] = max(f64::from(self.lane_marbles[base]), f64::from(self.lane_marbles[base + TRACK_EVOLUTION_LANES - 1]));
    }

    /// `depositCarPass`: rubber and marbles from a whole car at `(s, lat)`.
    pub fn deposit_car_pass(&mut self, s_meters: f64, lateral_offset_m: f64, racing_line_lat_m: f64, slip_power_w: f64, dt: f64) {
        self.deposit_at(s_meters, lateral_offset_m, racing_line_lat_m, slip_power_w, dt, false);
    }

    /// `depositWheelPass`: rubber and marbles from one wheel at its own `(s, lat)`.
    pub fn deposit_wheel_pass(&mut self, s_meters: f64, lateral_offset_m: f64, racing_line_lat_m: f64, slip_power_w: f64, dt: f64) {
        self.deposit_at(s_meters, lateral_offset_m, racing_line_lat_m, slip_power_w, dt, true);
    }

    /// `weatherWash`: rain rinses the line back toward a green track and sweeps
    /// the marbles away, at a rate set by `rain_intensity` (0..1).
    pub fn weather_wash(&mut self, rain_intensity: f64, dt: f64) {
        self.wash(rain_intensity, dt, false);
    }

    /// V4: `dt` of rain at `rain` (0..1) on the road, at [`Self::weather_wash`]'s rates. It takes rubber off and lays none:
    /// a road with less than rain leaves keeps what it has.
    pub fn rain_on(&mut self, rain: f64, dt: f64) {
        self.rain_s += clamp(rain, 0.0, 1.0) * dt;
        if self.rain_s >= RAIN_LOT_S {
            self.wash(1.0, self.rain_s, true);
            self.rain_s = 0.0;
        }
    }

    #[allow(clippy::neg_cmp_op_on_partial_ord, clippy::cast_possible_truncation)]
    fn wash(&mut self, rain_intensity: f64, dt: f64, only_off: bool) {
        if !(rain_intensity > 0.0) || !(dt > 0.0) || !(rain_intensity + dt).is_finite() {
            return;
        }
        if self.time_scale <= 0.0 || self.full_grip_held {
            return;
        }
        let k = 1.0 - exp(-WASH_RATE_PER_S * min(1.0, rain_intensity) * dt * self.time_scale);
        let keep_marbles = max(0.0, 1.0 - 3.0 * k);
        for i in 0..TRACK_EVOLUTION_SECTORS {
            let base = i * TRACK_EVOLUTION_LANES;
            for cell in base..base + TRACK_EVOLUTION_LANES {
                let r = f64::from(self.lane_rubber[cell]);
                if !only_off || r > WASHED_RUBBER {
                    self.lane_rubber[cell] = (r + (WASHED_RUBBER - r) * k) as f32;
                }
                self.lane_marbles[cell] = (f64::from(self.lane_marbles[cell]) * keep_marbles) as f32;
            }
            self.mirror_sector(i);
            self.sector_temp_delta_c[i] *= keep_marbles;
        }
    }

    /// `sampleInto`: grip, marbles, rubber and temperature at `(s, lat)`, by bilinear
    /// interpolation over the grid. No allocation; `out`'s per-wheel arrays are left alone.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn sample_into(&self, s_meters: f64, lateral_offset_m: f64, racing_line_lat_m: f64, wetness: f64, wet_severity: f64, out: &mut TrackEvolutionSample) {
        if !s_meters.is_finite() || !lateral_offset_m.is_finite() || !racing_line_lat_m.is_finite() {
            out.grip_multiplier = 1.0;
            out.marble_level = 0.0;
            out.rubber_level = BASELINE_RUBBER;
            out.track_temp_c = self.base_track_temp_c;
            out.track_surface_temp_c = self.base_track_temp_c;
            out.groove_wet_penalty = 0.0;
            return;
        }
        let n = TRACK_EVOLUTION_SECTORS as i64;
        let u_norm = (((s_meters / self.track_length_m) % 1.0) + 1.0) % 1.0;
        let f_s = u_norm * TRACK_EVOLUTION_SECTORS as f64 - 0.5;
        let i0f = floor(f_s);
        let i0 = i0f as i64;
        let s0 = (((i0 % n) + n) % n) as usize;
        let s1 = if s0 + 1 < TRACK_EVOLUTION_SECTORS { s0 + 1 } else { 0 };
        let ts = f_s - i0f;
        let ws0 = 1.0 - ts;

        let (_, l0, l1, tl) = lane_coord(lateral_offset_m - racing_line_lat_m);
        let wl0 = 1.0 - tl;

        let b0 = s0 * TRACK_EVOLUTION_LANES;
        let b1 = s1 * TRACK_EVOLUTION_LANES;
        let lr = |c: usize| f64::from(self.lane_rubber[c]);
        let lm = |c: usize| f64::from(self.lane_marbles[c]);
        let r0 = lr(b0 + l0) * wl0 + lr(b0 + l1) * tl;
        let r1 = lr(b1 + l0) * wl0 + lr(b1 + l1) * tl;
        let rubber = r0 * ws0 + r1 * ts;

        let m0 = lm(b0 + l0) * wl0 + lm(b0 + l1) * tl;
        let m1 = lm(b1 + l0) * wl0 + lm(b1 + l1) * tl;
        let marble_level = m0 * ws0 + m1 * ts;

        // Groove grip curve: zero at BASELINE_RUBBER, +2.3 % at 1.0, -4.3 % on green
        let dr = rubber - BASELINE_RUBBER;
        let dry_groove_delta = 0.072 * dr - 0.015 * dr * dr.abs();
        let wet = if wetness.is_finite() { clamp(wetness, 0.0, 1.0) } else { 0.0 };
        let dry_groove_contribution = dry_groove_delta * (1.0 - 0.75 * wet);
        // Polished rubber seals the asphalt's pores and turns slicker than bare asphalt when wet
        let polish_weight = clamp((rubber - 0.5) / 0.45, 0.0, 1.0);
        let groove_wet_penalty = wet_groove_grip_effect(rubber, wet, polish_weight, wet_severity);

        // Loose marbles: up to -7.5 % grip
        let marble_penalty = marble_level * 0.075;
        let raw_grip = 1.0 + dry_groove_contribution + groove_wet_penalty - marble_penalty;
        let grip_multiplier = clamp(raw_grip, 0.82, 1.03);
        let track_temp_c = match &self.asphalt {
            None => self.base_track_temp_c + self.sector_temp_delta_c[s0] * ws0 + self.sector_temp_delta_c[s1] * ts,
            Some(a) => a.cells[s0].skin_c * ws0 + a.cells[s1].skin_c * ts,
        };

        out.grip_multiplier = grip_multiplier;
        out.marble_level = marble_level;
        out.rubber_level = rubber;
        out.track_temp_c = track_temp_c;
        out.track_surface_temp_c = track_temp_c;
        out.groove_wet_penalty = groove_wet_penalty;
    }

    /// `sample`: [`Self::sample_into`] into a fresh sample (pass `wet_severity` 1.0 for the TS default).
    #[must_use]
    pub fn sample(&self, s_meters: f64, lateral_offset_m: f64, racing_line_lat_m: f64, wetness: f64, wet_severity: f64) -> TrackEvolutionSample {
        let mut out = TrackEvolutionSample { track_temp_c: self.base_track_temp_c, track_surface_temp_c: self.base_track_temp_c, ..TrackEvolutionSample::default() };
        self.sample_into(s_meters, lateral_offset_m, racing_line_lat_m, wetness, wet_severity, &mut out);
        out
    }

    /// Per-wheel sampling (track-environment.ts): each wheel at its own `(s, lat)`,
    /// wet from its own water film when it has one, else from `wetness`. Fills
    /// `out.wheel_grip_multiplier` / `out.wheel_marble_level` only.
    #[allow(clippy::too_many_arguments)]
    pub fn sample_wheels_into(
        &self,
        wheel_s: &[f64; 4],
        wheel_lat: &[f64; 4],
        racing_line_lat_m: f64,
        wheel_water_mm: &[f64; 4],
        wetness: f64,
        wet_severity: f64,
        out: &mut TrackEvolutionSample,
    ) {
        let mut tmp = TrackEvolutionSample::default();
        for w in 0..4 {
            let w_wet = if wheel_water_mm[w] > 0.0 { wetness_from_water(wheel_water_mm[w]) } else { wetness };
            self.sample_into(wheel_s[w], wheel_lat[w], racing_line_lat_m, w_wet, wet_severity, &mut tmp);
            out.wheel_grip_multiplier[w] = tmp.grip_multiplier;
            out.wheel_marble_level[w] = tmp.marble_level;
        }
    }

    /// `meanRacingLineRubber`: rubber on the racing line averaged over the lap.
    #[must_use]
    pub fn mean_racing_line_rubber(&self) -> f64 {
        let mut sum = 0.0;
        for r in &self.racing_line_rubber {
            sum += r;
        }
        sum / TRACK_EVOLUTION_SECTORS as f64
    }

    /// Folds the 256 sectors into the renderer's 64, four consecutive sectors each
    /// (sector `g` takes `4g..4g+4`), summed in index order then divided by 4:
    ///
    /// - `rubber_line`: mean of `racing_line_rubber`
    /// - `marbles_offline`: mean of `off_line_marbles`
    /// - `track_temp_c`: `base_track_temp_c` + mean of `sector_temp_delta_c`, or the
    ///   mean asphalt skin temperature once [`Self::step_asphalt_thermal`] has run
    /// - `standing_water_mm`: the argument, in every sector
    /// - `wetness_line`, `wetness_offline`: [`wetness_from_water`] of it (the grid
    ///   holds no water, so the line and off it read the same)
    /// - `ripple_energy`: 0 (no state behind it yet)
    #[allow(clippy::cast_possible_truncation)]
    pub fn downsample_flux_64(&self, standing_water_mm: f32, out: &mut [SectorFlux64; FLUX_SECTORS]) {
        let wetness = wetness_from_water(f64::from(standing_water_mm)) as f32;
        for (g, o) in out.iter_mut().enumerate() {
            let (mut rubber, mut marbles, mut temp) = (0.0, 0.0, 0.0);
            for s in g * FLUX_FOLD..(g + 1) * FLUX_FOLD {
                rubber += self.racing_line_rubber[s];
                marbles += self.off_line_marbles[s];
                temp += self.sector_temp_delta_c[s];
            }
            let fold = FLUX_FOLD as f64;
            let track_temp_c = match &self.asphalt {
                None => self.base_track_temp_c + temp / fold,
                Some(a) => a.mean_skin(g * FLUX_FOLD..(g + 1) * FLUX_FOLD),
            };
            *o = SectorFlux64 {
                rubber_line: (rubber / fold) as f32,
                wetness_line: wetness,
                wetness_offline: wetness,
                marbles_offline: (marbles / fold) as f32,
                track_temp_c: track_temp_c as f32,
                standing_water_mm,
                ripple_energy: 0.0,
            };
        }
    }
}

impl TrackEvolution {
    /// Switches the V4 two-layer asphalt on with `params`, both layers at
    /// `base_track_temp_c` everywhere. From then on the sampled and flux track
    /// temperatures are the asphalt skin's, and tyre sliding heats it.
    pub fn enable_asphalt_thermal(&mut self, params: AsphaltParams) {
        self.asphalt = Some(AsphaltThermalGrid::new(params, self.base_track_temp_c));
    }

    /// The asphalt state, if it is on.
    #[must_use]
    pub const fn asphalt(&self) -> Option<&AsphaltThermalGrid<TRACK_EVOLUTION_SECTORS>> {
        self.asphalt.as_ref()
    }

    /// Mutable asphalt state, if it is on (to seed a session's temperatures).
    pub fn asphalt_mut(&mut self) -> Option<&mut AsphaltThermalGrid<TRACK_EVOLUTION_SECTORS>> {
        self.asphalt.as_mut()
    }

    /// V4: advances the two-layer asphalt of every sector by `dt` under `env`
    /// (switching it on with the default road on the first call), spending the
    /// tyre heat laid since the last call. `time_scale` 0 freezes it.
    pub fn step_asphalt_thermal(&mut self, dt: f64, env: &AsphaltEnv) {
        if self.asphalt.is_none() {
            self.enable_asphalt_thermal(AsphaltParams::default());
        }
        let sector_len = self.track_length_m / TRACK_EVOLUTION_SECTORS as f64;
        let scaled = dt * max(0.0, self.time_scale);
        if let Some(a) = self.asphalt.as_mut() {
            if scaled > 0.0 {
                a.step(scaled, sector_len, env);
            }
        }
    }
}

/// `projectWheelsToTrackSLat`: a car's four wheels (`[FR, FL, RR, RL]`, world XZ)
/// in the track's `(s, lat)` frame around `(car_s, car_lat)`, from the track
/// sample's unit `tangent` and `binormal`. A wheel with no valid position (`None`,
/// non-finite, or implausibly near or far from the car) falls back to the
/// wheelbase and half track.
#[allow(clippy::too_many_arguments)]
pub fn project_wheels_to_track_s_lat(
    car_s: f64,
    car_lat: f64,
    track_length_m: f64,
    car_pos: (f64, f64),
    tangent: (f64, f64),
    binormal: (f64, f64),
    wheels: &[Option<(f64, f64)>; 4],
    wheelbase_m: f64,
    fallback_half_track_m: f64,
    out_s: &mut [f64; 4],
    out_lat: &mut [f64; 4],
) {
    let l = if track_length_m > 1.0 { track_length_m } else { 1000.0 };
    let half_wb = (if wheelbase_m.is_finite() && wheelbase_m > 0.5 { wheelbase_m } else { 3.3 }) * 0.5;
    let half_trk = if fallback_half_track_m.is_finite() && fallback_half_track_m > 0.3 { fallback_half_track_m } else { 0.78 };
    let (tx, tz) = tangent;
    let (bx, bz) = binormal;
    let (cx, cz) = car_pos;
    for w in 0..4 {
        let fallback = (if w < 2 { half_wb } else { -half_wb }, if w % 2 == 0 { half_trk } else { -half_trk });
        let (ds, d_lat) = match wheels[w] {
            Some((wx, wz)) if (wx + wz).is_finite() && (cx + cz).is_finite() => {
                let dx = wx - cx;
                let dz = wz - cz;
                let d_sq = dx * dx + dz * dz;
                if d_sq > 0.1 && d_sq < 25.0 { (dx * tx + dz * tz, dx * bx + dz * bz) } else { fallback }
            }
            _ => fallback,
        };
        let raw_s = car_s + ds;
        out_s[w] = ((raw_s % l) + l) % l;
        out_lat[w] = car_lat + d_lat;
    }
}
