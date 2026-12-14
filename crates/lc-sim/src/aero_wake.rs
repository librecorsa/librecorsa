//! The air a car meets behind others and its own roll, ported from
//! `aero-wake.ts`: the tow's drag cut and the dirty air's downforce loss
//! from the cars ahead (summed in quadrature), their spray in the wet, the
//! downforce lost to roll, and the airspeed relative to the wind.

use lc_math::det64;

use crate::js;

/// A car ahead whose wake reaches back (`WakeEmitterCar`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WakeEmitterCar {
    pub s_meters: f64,
    pub lateral_offset_m: f64,
    pub speed_ms: f64,
}

/// `AeroWakeState`; `spray_intensity` is the TS's optional field, 0 where it is absent.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AeroWakeState {
    pub drag_multiplier: f64,
    pub front_downforce_multiplier: f64,
    pub rear_downforce_multiplier: f64,
    pub total_downforce_multiplier: f64,
    pub cop_front_shift_pct: f64,
    pub wake_intensity: f64,
    pub spray_intensity: f64,
}

/// Clean air: no deficit.
pub const CLEAN_AIR_WAKE_STATE: AeroWakeState = AeroWakeState {
    drag_multiplier: 1.0,
    front_downforce_multiplier: 1.0,
    rear_downforce_multiplier: 1.0,
    total_downforce_multiplier: 1.0,
    cop_front_shift_pct: 0.0,
    wake_intensity: 0.0,
    spray_intensity: 0.0,
};

/// `DEFAULT_AERO_WAKE`: clean air.
pub const DEFAULT_AERO_WAKE: AeroWakeState = CLEAN_AIR_WAKE_STATE;

impl Default for AeroWakeState {
    fn default() -> Self {
        CLEAN_AIR_WAKE_STATE
    }
}

pub const TOW_DRAG_CUT: f64 = 0.22;
pub const TOW_DECAY_M: f64 = 46.0;
pub const WAKE_REACH_M: f64 = 130.0;
pub const TOW_HALF_WIDTH_M: f64 = 1.35;
pub const TOW_SPREAD: f64 = 0.03;
const TOW_FADE_FROM_MS: f64 = 10.0;
const TOW_FADE_OVER_MS: f64 = 10.0;

/// `evaluateAeroWakeDeficit`: the wake of `emitters` (all but `skip_index`)
/// on a car at lap distance `my_s` (m), `my_lat_offset_m` across, at
/// `my_speed_ms`, on a lap of `track_length_m`, the road `road_wetness` wet.
/// The TS's unused curvature argument is left out.
#[must_use]
#[allow(clippy::similar_names, reason = "the TS's names")]
pub fn evaluate_aero_wake_deficit(
    my_s: f64,
    my_lat_offset_m: f64,
    my_speed_ms: f64,
    emitters: &[WakeEmitterCar],
    track_length_m: f64,
    skip_index: Option<usize>,
    road_wetness: f64,
) -> AeroWakeState {
    // `!(trackLengthM > 0)` holds for NaN too
    if emitters.is_empty() || my_speed_ms < 8.0 || track_length_m.is_nan() || track_length_m <= 0.0 {
        return CLEAN_AIR_WAKE_STATE;
    }
    let mut total_drag_loss = 0.0;
    let mut total_front_df_loss = 0.0;
    let mut total_rear_df_loss = 0.0;
    let mut peak_intensity = 0.0;
    let mut total_spray_sq = 0.0;

    for (i, lead) in emitters.iter().enumerate() {
        if Some(i) == skip_index {
            continue;
        }
        if lead.speed_ms.is_nan() || lead.speed_ms < 10.0 {
            continue;
        }
        let mut ds = (lead.s_meters - my_s) % track_length_m;
        if ds < 0.0 {
            ds += track_length_m;
        }
        if ds < 2.2 || ds > WAKE_REACH_M {
            continue;
        }
        let d_lat = my_lat_offset_m - lead.lateral_offset_m;
        let d_lat_sq = d_lat * d_lat;

        let wake_half_width_m = 1.05 + 0.026 * ds;
        let lat_gaussian = det64::exp(-d_lat_sq / (2.0 * wake_half_width_m * wake_half_width_m));
        let tow_half_width_m = TOW_HALF_WIDTH_M + TOW_SPREAD * ds;
        let tow_lat = det64::exp(-d_lat_sq / (2.0 * tow_half_width_m * tow_half_width_m));
        if tow_lat < 0.02 {
            continue;
        }
        let speed_scale = js::min(1.15, js::max(0.0, (lead.speed_ms - 10.0) / 50.0));
        let tow_fade = js::min(1.0, js::max(0.0, (lead.speed_ms - TOW_FADE_FROM_MS) / TOW_FADE_OVER_MS));

        let near_envelope = js::min(1.0, (ds - 1.5) / 4.5);
        let drag_decay = det64::exp(-js::max(0.0, ds - 8.0) / TOW_DECAY_M);
        let df_decay = det64::exp(-js::max(0.0, ds - 8.0) / 56.0);
        let spray_decay = det64::exp(-js::max(0.0, ds - 6.0) / 68.0);

        let drag_intensity = near_envelope * drag_decay * tow_lat * tow_fade;
        let df_intensity = if lat_gaussian < 0.02 { 0.0 } else { near_envelope * df_decay * lat_gaussian * speed_scale };
        let spray_plume = if lat_gaussian < 0.02 {
            0.0
        } else {
            near_envelope * spray_decay * lat_gaussian * js::min(1.2, js::max(0.0, (lead.speed_ms - 12.0) / 42.0))
        };

        // `x ** 2` is x·x in V8
        let drag = TOW_DRAG_CUT * drag_intensity;
        let front = 0.28 * df_intensity;
        let rear = 0.16 * df_intensity;
        total_drag_loss += drag * drag;
        total_front_df_loss += front * front;
        total_rear_df_loss += rear * rear;
        total_spray_sq += spray_plume * spray_plume;
        if df_intensity > peak_intensity {
            peak_intensity = df_intensity;
        }
    }

    let drag_deficit = js::min(0.26, total_drag_loss.sqrt());
    let front_df_deficit = js::min(0.32, total_front_df_loss.sqrt());
    let rear_df_deficit = js::min(0.20, total_rear_df_loss.sqrt());
    let wet = js::min(1.0, js::max(0.0, js::finite_or(road_wetness, 0.0)));
    let spray_intensity = if wet > 0.0 { js::min(1.0, total_spray_sq.sqrt() * wet) } else { 0.0 };

    let front_downforce_multiplier = 1.0 - front_df_deficit;
    let rear_downforce_multiplier = 1.0 - rear_df_deficit;
    AeroWakeState {
        drag_multiplier: 1.0 - drag_deficit,
        front_downforce_multiplier,
        rear_downforce_multiplier,
        total_downforce_multiplier: 0.46 * front_downforce_multiplier + 0.54 * rear_downforce_multiplier,
        cop_front_shift_pct: -100.0 * (front_df_deficit - rear_df_deficit) * 0.25,
        wake_intensity: js::min(1.0, peak_intensity),
        spray_intensity,
    }
}

/// `evaluateRollAeroFactor`: the downforce left at roll `roll_rad`.
#[must_use]
pub fn evaluate_roll_aero_factor(roll_rad: f64) -> f64 {
    let r = js::min(0.12, roll_rad.abs());
    js::max(0.86, 1.0 - 1.8 * r * r)
}

/// `RelativeAirspeed`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RelativeAirspeed {
    pub vx_air_ms: f64,
    pub vy_air_ms: f64,
    pub airspeed_ms: f64,
    pub airspeed_sq: f64,
    pub aero_beta_rad: f64,
}

/// `computeRelativeAirspeed`: the body-frame air velocity of a car moving at
/// (`vx_body_ms`, `vy_body_ms`) heading `car_heading_rad` in the world wind.
pub fn compute_relative_airspeed(
    vx_body_ms: f64,
    vy_body_ms: f64,
    car_heading_rad: f64,
    wind_world_x_ms: f64,
    wind_world_z_ms: f64,
    out: &mut RelativeAirspeed,
) {
    let mut vx = vx_body_ms;
    let mut vy = vy_body_ms;
    if wind_world_x_ms != 0.0 || wind_world_z_ms != 0.0 {
        let s = det64::sin(car_heading_rad);
        let c = det64::cos(car_heading_rad);
        vx -= wind_world_x_ms * s + wind_world_z_ms * c;
        vy -= wind_world_x_ms * c - wind_world_z_ms * s;
    }
    let airspeed_sq = vx * vx + vy * vy;
    let airspeed_ms = airspeed_sq.sqrt();
    out.vx_air_ms = vx;
    out.vy_air_ms = vy;
    out.airspeed_ms = airspeed_ms;
    out.airspeed_sq = airspeed_sq;
    out.aero_beta_rad = if airspeed_ms > 1.0 { det64::atan2(vy, vx.abs()) } else { 0.0 };
}
