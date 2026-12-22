//! What water on the road leaves of the limits a V4 car's AI driver plans on: its measured dry g-g-v table times the
//! grip its tyres have on that water against the grip of the slicks the table was measured on, speed by speed. Each
//! factor is the V4 tyre's own on water ([`lc_sim::v4::wet_v4`], [`lc_sim::wet_tyres`]), none tuned to a lap:
//!
//! - the compound's own peak grip against the measured slick's, cornering and braking (a rain tyre's is lower);
//! - the water film's, the deep water's and a slick's boundary loss (`film_grip`);
//! - the share of its load a tyre keeps on the road before it planes, which falls with speed (`grip_load_share`).
//!
//! The weaker axle's, at each speed. How much of that a driver uses is this model's own (`driven_share`). The rest of
//! what a wet tyre does is read as the car drives, not planned: its heat, pressure and wear as on a dry road, and its
//! tread rubber's grip at its temperature on the water it is on ([`rubber_grip`]).
//!
//! On a dry road a car on one of its own dry tyres, a slick or a road tyre with a tread, has no wet plan: its driver
//! runs the plan it was given, bit for bit.

use std::sync::Arc;

use lc_sim::config::{CompoundSlot, PhysicsTyreCompound, WetTyreTraits};
use lc_sim::tyre_aux::tyre_centrifugal_growth_m;
use lc_sim::v4::wet_v4::{WetV4Input, film_grip, wet_v4};
use lc_sim::vehicle::{STRIP_CAMBER_SHIFT, TyreAxis, TyreRuntime, VehiclePhysics, compute_band_load_shares, create_tyre_runtime, tyre_peak_mu};
use lc_sim::wet_tyres::{SLICK_TRAITS, evaluate_wlf_grip_multiplier};

use crate::js;
use crate::planner::{CarLimits, DrivePlan, G, GgvTable, interp};

/// The speeds the shares are worked out at: every this much (m/s) from standing.
const SHARE_STEP_MS: f64 = 10.0;
const SHARE_POINTS: usize = 11;
/// The slip speed (m/s) at a tyre's peak grip the tread rubber's grip is read at (this model's own: about 6 % slip
/// where these cars corner and brake; the grip moves by about 1 % from 1 to 5 m/s).
const PEAK_SLIP_SPEED_MS: f64 = 2.0;
/// A plan is never made on less than this share of the dry limits (a car on slicks on standing water has less at
/// speed: it keeps moving), nor on more than the dry ones.
const SHARE_MIN: f64 = 0.08;

/// The share of a car's dry limits its tyres have on the water, by speed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WetShare {
    lateral: [f64; SHARE_POINTS],
    braking: [f64; SHARE_POINTS],
}

/// Linear between the points, held past the last.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
fn at(share: &[f64; SHARE_POINTS], v: f64) -> f64 {
    let x = js::clamp(v / SHARE_STEP_MS, 0.0, (SHARE_POINTS - 1) as f64);
    let i = (x as usize).min(SHARE_POINTS - 2);
    share[i] + (share[i + 1] - share[i]) * (x - i as f64)
}

impl WetShare {
    /// The share of the dry cornering at `v` (m/s).
    #[must_use]
    pub fn lateral(&self, v: f64) -> f64 {
        at(&self.lateral, v)
    }

    /// The share of the dry braking at `v` (m/s).
    #[must_use]
    pub fn braking(&self, v: f64) -> f64 {
        at(&self.braking, v)
    }

    /// `share` of it.
    #[must_use]
    pub fn of_it(self, share: f64) -> Self {
        Self { lateral: self.lateral.map(|x| x * share), braking: self.braking.map(|x| x * share) }
    }

    /// What `water_mm` of water leaves of the grip `table` was measured with to the tyres `v` has on, `wear` of their
    /// tread gone. Of the car's build and tyres alone, not the state it is in, so cars of one model on one compound
    /// share one plan.
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn of(v: &VehiclePhysics, table: &GgvTable, water_mm: f64, wear: f64) -> Self {
        let axles = [WetAxle::of(v, false, water_mm, wear), WetAxle::of(v, true, water_mm, wear)];
        let ch = &v.config.chassis;
        let weight = (v.total_mass_kg - v.fuel_mass_kg()) * G;
        let ahead = v.cg_to_front_m / js::max(0.1, v.wheelbase_m);
        let half_track = 0.25 * js::max(0.4, ch.track_width_front + ch.track_width_rear);
        let mut out = Self { lateral: [1.0; SHARE_POINTS], braking: [1.0; SHARE_POINTS] };
        for i in 0..SHARE_POINTS {
            let speed = SHARE_STEP_MS * i as f64;
            let (lat_g, brake_g) = (interp(table.speeds_ms, table.lat_g, speed, false), interp(table.speeds_ms, table.brake_g, speed, false));
            // The axles' loads as the downforce grows: the table's own cornering, less what its tyres lose to load
            let exp = js::clamp(axles[0].tyre.data.model_data.ls_exp_y, 0.5, 1.0);
            let load = weight * js::pow(js::max(1.0, lat_g / js::max(0.1, table.lat_g[0])), 1.0 / exp);
            let axle_n = [load * (1.0 - ahead), load * ahead];
            // Cornering at the share, its outer wheels carry more and plane later: the weaker axle's grip over its load.
            // Braking, its front wheels do, and both axles brake. Each is worked out at the pull its own share gives
            let (mut lat, mut brake) = (axles[0].film, axles[0].film);
            for _ in 0..4 {
                let x = js::min(0.9, lat * lat_g * ch.cg_height / half_track * weight / load);
                lat = axles.iter().zip(axle_n).fold(f64::INFINITY, |m, (a, n)| {
                    let (outer, inner) = (0.5 * n * (1.0 + x), 0.5 * n * (1.0 - x));
                    js::min(m, a.own(outer, || TyreAxis::Y) * (outer * a.kept(outer, speed) + inner * a.kept(inner, speed)) / n)
                });
                let shift = js::min(0.9 * axle_n[1], brake * brake_g * weight * ch.cg_height / js::max(0.1, v.wheelbase_m));
                let wheel = [0.5 * (axle_n[0] + shift), 0.5 * (axle_n[1] - shift)];
                brake = axles.iter().zip(wheel).map(|(a, n)| 2.0 * n * a.own(n, || TyreAxis::X) * a.kept(n, speed)).sum::<f64>() / load;
            }
            out.lateral[i] = js::clamp(lat, SHARE_MIN, 1.0);
            out.braking[i] = js::clamp(brake, SHARE_MIN, 1.0);
        }
        out
    }
}

/// One axle's tyres on the water a [`WetShare`] is worked out for.
struct WetAxle<'a> {
    tyre: &'a TyreRuntime,
    /// The slick the car's table was measured on: the one V4 starts the car on.
    measured: Option<TyreRuntime>,
    traits: &'a WetTyreTraits,
    psi: f64,
    /// Radius and width (m), and vertical rate at its best pressure (N/m).
    size: [f64; 2],
    rate: f64,
    water_mm: f64,
    wear: f64,
    severity: f64,
    /// Inward lean at rest (rad): it loads the inner strips, which plane last.
    lean_rad: f64,
    /// The film's grip (no lift).
    film: f64,
}

impl<'a> WetAxle<'a> {
    fn of(v: &'a VehiclePhysics, rear: bool, water_mm: f64, wear: f64) -> Self {
        let tyre = v.tyre(usize::from(rear));
        let geo = if rear { &tyre.data.rear } else { &tyre.data.front };
        let traits = tyre.data.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
        let psi = tyre.data.pressure_data.optimal_psi;
        let severity = v.realism.wet_severity;
        Self {
            tyre,
            measured: v.config.compound_data(v.config.compound_for_slot(v.config.v4_start_slot())).map(|d| create_tyre_runtime(d, rear)),
            traits,
            psi,
            size: [geo.radius, geo.width],
            rate: js::max(1.0, tyre.pressure_spring.evaluate(psi) * geo.vertical_rate_scale),
            water_mm,
            wear,
            severity,
            lean_rad: -v.axles[usize::from(rear)].spec.static_camber * (core::f64::consts::PI / 180.0),
            film: film_grip(traits, water_mm, severity),
        }
    }

    /// Its own peak grip at `fz` against the measured slick's.
    fn own(&self, fz: f64, axis: fn() -> TyreAxis) -> f64 {
        self.measured.as_ref().map_or(1.0, |m| tyre_peak_mu(self.tyre, fz, axis()) / js::max(0.1, tyre_peak_mu(m, fz, axis())))
    }

    /// The share of its grip a tyre carrying `fz` keeps on the water at `speed_ms`: the film's, on the load still on
    /// the road.
    fn kept(&self, fz: f64, speed_ms: f64) -> f64 {
        let td = &self.tyre.data;
        let mut shares = [1.0 / 3.0; 3];
        compute_band_load_shares(
            &mut shares,
            self.lean_rad,
            self.psi,
            self.psi,
            td.thermal_data.pressure_heat.as_ref().map_or(0.0, |p| p.crown_gain),
            tyre_centrifugal_growth_m(speed_ms / js::max(0.1, self.size[0])),
            td.thermal_data.strip_camber_shift.unwrap_or(STRIP_CAMBER_SHIFT),
            0.0,
        );
        let o = wet_v4(
            self.traits,
            &WetV4Input {
                fz,
                shares,
                half_length_m: lc_track::enveloping::patch_half_length_m(self.size[0], fz / self.rate),
                width_m: self.size[1],
                pressure_psi: self.psi,
                water_mm: self.water_mm,
                speed_ms,
                wear: self.wear,
                severity: self.severity,
            },
        );
        self.film * o.grip_load_share
    }
}

/// The water (mm) a driver plans on goes in these steps, each planned on at its own depth, so no more water than it is
/// planned for: about 4 % of the tyres' grip apart on a film, a tenth of a millimetre and more on deeper water. Coarser,
/// its speeds step where the water changes; finer, a field plans again for nothing.
const LEVELS_MM: [f64; 28] = [
    0.0, 0.03, 0.06, 0.1, 0.14, 0.18, 0.23, 0.28, 0.34, 0.41, 0.49, 0.58, 0.68, 0.8, 0.95, 1.1, 1.25, 1.4, 1.6, 1.8, 2.0, 2.2, 2.4, 2.6, 2.8, 3.1, 3.6, 5.0,
];
/// How much of its tyres' grip on the water a driver plans on (this model's own): the table's, and none of what it was
/// found to have over that on a dry road; on full wets, and on any tyre in standing water (from the second depth, mm; all
/// of it up to the first), this share of it. There the rears of a car set up for the dry let go first, and what a slide
/// costs is a spin. Lone AMG GT3s at Spielberg: on intermediates in 0.45 mm on the road, and still faster, up to 1.10 of
/// the table, off it at 1.15; on wets in 2.3 mm no faster at 0.97 of it than at 0.93, and at 1.0 five spins in three laps.
const WETS_SHARE: f64 = 0.93;
const FILM_MM: f64 = 1.2;
const STANDING_MM: f64 = 2.4;
/// Full wets have more tread than this (mm); intermediates are cut to 2.5, full wets to 5.5 and more.
const FULL_WETS_TREAD_MM: f64 = 3.5;

/// The share of `grip_scale` (the driver's on a dry road) it plans on, on tyres of `traits` in `water_mm` of water, for a
/// car whose driver can hold `most` of its table.
fn driven_share(traits: Option<&WetTyreTraits>, water_mm: f64, grip_scale: f64, most: f64) -> f64 {
    let full_wets = traits.and_then(|t| t.tread_depth_mm).unwrap_or(0.0) > FULL_WETS_TREAD_MM;
    let standing = if full_wets { 1.0 } else { js::clamp((water_mm - FILM_MM) / (STANDING_MM - FILM_MM), 0.0, 1.0) };
    (1.0 - (1.0 - WETS_SHARE) * standing) * js::min(1.0, most / js::max(0.1, grip_scale))
}

/// A driver's sense of the water: up to more of it in this time constant (s), back to less in the longer one, so it
/// holds the wettest part of a lap round the lap (this model's own).
const WETTER_S: f64 = 4.0;
const DRIER_S: f64 = 40.0;

/// What a V4 AI driver plans on: the water it has felt, and the plan it was given ([`AiDriverState::plan`] is that one,
/// or its line at the speeds the water leaves).
///
/// [`AiDriverState::plan`]: crate::driver::AiDriverState::plan
#[derive(Clone, Debug, Default)]
pub struct WaterWatch {
    /// The water under its tyres (mm), as it senses it; `None` on a dry road.
    felt_mm: Option<f64>,
    /// What its plan is made for: the level, the compound and the quarters of its tread gone. `None` on its given plan.
    pub(crate) on: Option<WetKey>,
    /// The plan it was given, kept while it drives a wet one.
    pub(crate) given: Option<Arc<DrivePlan>>,
}

/// What a wet plan is made for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WetKey {
    pub(crate) level: u8,
    compound: PhysicsTyreCompound,
    worn_quarters: u8,
}

impl WetKey {
    fn water_mm(self) -> f64 {
        LEVELS_MM[usize::from(self.level)]
    }

    fn wear(self) -> f64 {
        0.25 * f64::from(self.worn_quarters)
    }

    /// How many levels of water it is from `other`; `None` on other tyres.
    pub(crate) fn levels_from(self, other: Self) -> Option<u8> {
        (self.compound == other.compound && self.worn_quarters == other.worn_quarters).then(|| self.level.abs_diff(other.level))
    }

    /// The limits it leaves `v` of `dry`, for a car whose driver can hold `most` of its table.
    pub(crate) fn limits(self, v: &VehiclePhysics, dry: &CarLimits, most: f64) -> CarLimits {
        let share = driven_share(v.tyre(0).data.wet_traits.as_ref(), self.water_mm(), dry.grip_scale, most);
        dry.on_water(WetShare::of(v, dry.table, self.water_mm(), self.wear()).of_it(share))
    }
}

impl WaterWatch {
    /// Its car's water as it stands now, `dt` after it last looked: what it should plan on; `None` its given plan (a dry
    /// road on one of its car's dry tyres).
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub(crate) fn look(&mut self, v: &VehiclePhysics, dt: f64) -> Option<WetKey> {
        let mean = 0.25 * (0..4).map(|i| v.wheel_water_depth_mm(i)).sum::<f64>();
        let now = if mean > 0.0 { mean } else { 0.0 };
        // A tread alone is no rain tyre: a car raced on road tyres has one on its dry tyres, and its limits were measured
        // on them
        let own_dry = [CompoundSlot::Supersoft, CompoundSlot::Soft, CompoundSlot::Medium, CompoundSlot::Hard].iter().any(|&s| v.config.compound_for_slot(s) == v.compound);
        let rain_tyre = !own_dry && v.tyre(0).data.wet_traits.as_ref().and_then(|t| t.tread_depth_mm).unwrap_or(0.0) > 0.0;
        if now == 0.0 && self.felt_mm.is_none() && !rain_tyre {
            return None;
        }
        let felt = match self.felt_mm {
            Some(was) => was + (now - was) * js::min(1.0, dt / if now > was { WETTER_S } else { DRIER_S }),
            None => now,
        };
        // Its level: up with the water, down once it is half a step under the one below
        let up = LEVELS_MM.iter().position(|&l| felt <= l).unwrap_or(LEVELS_MM.len() - 1);
        let mut level = up;
        if let Some(k) = self.on {
            let on = usize::from(k.level);
            if up < on && (up + 1 < on || felt > 0.5 * (LEVELS_MM[on - 1] + LEVELS_MM[on.saturating_sub(2)])) {
                level = if up + 1 < on { up + 1 } else { on };
            }
        }
        // Nothing left to feel: the road is dry again
        if now == 0.0 && felt < LEVELS_MM[1] {
            self.felt_mm = None;
            level = 0;
        } else {
            self.felt_mm = Some(felt);
        }
        if level == 0 && !rain_tyre {
            return None;
        }
        let worn = v.wheels.iter().fold(0.0, |m, w| js::max(m, w.wear));
        Some(WetKey { level: level as u8, compound: v.compound, worn_quarters: js::clamp((4.0 * worn).ceil(), 0.0, 4.0) as u8 })
    }
}

/// The tread rubber's grip at its temperature on the water under it, each axle's two wheels weighted by their load, the
/// weaker axle's; 1 on a dry road or with an axle off the ground.
#[must_use]
pub fn rubber_grip(v: &VehiclePhysics) -> f64 {
    let w = &v.wheels;
    let axle = |a: usize, b: usize| {
        let traits = v.tyre(usize::from(a >= 2)).data.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
        let of = |i: usize| w[i].fz * evaluate_wlf_grip_multiplier(traits, w[i].surface_temp_c, PEAK_SLIP_SPEED_MS, w[i].fz, v.wheel_wetness(i));
        let fz = w[a].fz + w[b].fz;
        if fz > 1.0 { (of(a) + of(b)) / fz } else { 1.0 }
    };
    let g = js::min(axle(0, 1), axle(2, 3));
    if g.is_finite() && g > 0.0 { js::min(1.0, g) } else { 1.0 }
}
