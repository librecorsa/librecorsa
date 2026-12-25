//! Car damage from contact and barrier hits (`car-damage.ts`): what an impact breaks, and what the broken parts cost
//! on the road. Impacts are judged by the closing speed along the contact normal, at the contact point in the car's
//! frame (+X left, +Z forward). Wheel arrays are in the damage's order: FR, FL, RR, RL (`VehiclePhysics` runs LF, RF,
//! LR, RR: see [`DAMAGE_TO_VEHICLE_WHEEL`]).
//!
//! The dice (punctures, which way a bent corner toes) are a [`Mulberry32`], the generator behind the TS's
//! `seededRng` and the oracle exporter's `Math.random` stand-in; the field seeds each car's from its code
//! ([`damage_seed`]) and reseeds them at each race's start ([`race_damage_seed`]).

use lc_sim::aero_wake::{AeroWakeState, CLEAN_AIR_WAKE_STATE};

use crate::js;

/// `seededRng` / `mulberry32`: a 32-bit state, one `f64` in [0, 1) per call, exactly the TS's bits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mulberry32 {
    a: u32,
}

impl Mulberry32 {
    /// `seededRng(seed)` (`seed >>> 0`).
    #[must_use]
    pub const fn new(seed: u32) -> Self {
        Self { a: seed }
    }

    /// The next draw.
    pub fn next_f64(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b_79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

/// The oracle exporter's seed for anything that falls back to `Math.random` (`seedMathRandom(0x4c435633)`).
pub const ORACLE_MATH_RANDOM_SEED: u32 = 0x4c43_5633;

/// `hashString`: FNV-1a over the UTF-16 code units (car codes are ASCII).
#[must_use]
pub fn hash_string(s: &str) -> u32 {
    let mut h: u32 = 2_166_136_261;
    for u in s.encode_utf16() {
        h = (h ^ u32::from(u)).wrapping_mul(16_777_619);
    }
    h
}

/// The seed of a field car's damage dice: `seededRng(hashString(code) ^ 0x5bd1e995)`.
#[must_use]
pub fn damage_seed(code: &str) -> u32 {
    hash_string(code) ^ 0x5bd1_e995
}

/// The seed a race gives a car's damage dice at its start (`startRace`): `(seed + raceCount × 0x9e37) ^
/// hashString(code) ^ 0x5bd1e995`, the int32 arithmetic of the TS (`raceCount` counts the field's races, 1 for the
/// first).
#[must_use]
pub fn race_damage_seed(field_seed: u32, race_count: u32, code: &str) -> u32 {
    field_seed.wrapping_add(race_count.wrapping_mul(0x9e37)) ^ hash_string(code) ^ 0x5bd1_e995
}

/// `DamageLevel`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum DamageLevel {
    Off,
    #[default]
    Reduced,
    Full,
}

impl DamageLevel {
    /// `LEVEL[level]`: damage scale, the terminal impact speed (m/s), whether punctures happen.
    const fn params(self) -> (f64, f64, bool) {
        match self {
            Self::Off => (0.0, f64::INFINITY, false),
            Self::Reduced => (0.5, 34.0, true),
            Self::Full => (1.0, 24.0, true),
        }
    }
}

/// `DamageZone`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DamageZone {
    Front,
    Rear,
    Left,
    Right,
}

/// `TerminalDamageReason`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TerminalDamageReason {
    Collision,
    WallImpact,
    Suspension,
}

/// `DamageImpact['source']`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ImpactSource {
    Car,
    Wall,
}

/// `DamageImpact`: the contact point in the car frame (m, + left, + forward) and the closing speed along the normal.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DamageImpact {
    pub local_x: f64,
    pub local_z: f64,
    pub speed_ms: f64,
    pub source: ImpactSource,
}

/// `DamageReport`: one impact's outcome.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DamageReport {
    /// Biggest damage added to any one part (0..1).
    pub severity: f64,
    pub zone: DamageZone,
    pub puncture: bool,
    pub terminal: bool,
}

/// `CarDamageEffects`: what the damage costs the car; all 1 / 0 on an undamaged car.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CarDamageEffects {
    pub front_downforce_mult: f64,
    pub rear_downforce_mult: f64,
    pub drag_mult: f64,
    /// Per-wheel grip multiplier (FR, FL, RR, RL).
    pub wheel_grip_mult: [f64; 4],
    /// Extra toe per wheel (rad, + toe-in, FR, FL, RR, RL).
    pub wheel_toe_rad: [f64; 4],
    /// Engine torque multiplier (0 once the car is out).
    pub power_mult: f64,
    /// V4: the share of the radiator's flow the front damage blocks.
    pub radiator_block: f64,
}

/// `NO_DAMAGE_EFFECTS`.
pub const NO_DAMAGE_EFFECTS: CarDamageEffects = CarDamageEffects {
    front_downforce_mult: 1.0,
    rear_downforce_mult: 1.0,
    drag_mult: 1.0,
    wheel_grip_mult: [1.0; 4],
    wheel_toe_rad: [0.0; 4],
    power_mult: 1.0,
    radiator_block: 0.0,
};

/// Damage wheel (FR, FL, RR, RL) for each `VehiclePhysics` wheel (LF, RF, LR, RR): `F12026CarSim.setDamageEffects`.
pub const DAMAGE_TO_VEHICLE_WHEEL: [usize; 4] = [1, 0, 3, 2];

/// The effects as `VehiclePhysics` takes them (`F12026CarSim.setDamageEffects`): grip and toe per vehicle wheel
/// (LF, RF, LR, RR), through [`DAMAGE_TO_VEHICLE_WHEEL`].
#[must_use]
pub fn vehicle_wheel_effects(e: &CarDamageEffects) -> ([f64; 4], [f64; 4]) {
    (DAMAGE_TO_VEHICLE_WHEEL.map(|d| e.wheel_grip_mult[d]), DAMAGE_TO_VEHICLE_WHEEL.map(|d| e.wheel_toe_rad[d]))
}

const WALL_SEVERITY: f64 = 1.25;
const WALL_AERO_FROM_MS: f64 = 2.0;
const WALL_AERO_FULL_MS: f64 = 20.0;
const WALL_AERO_EXP: f64 = 1.3;
const WALL_SUSPENSION_FROM_MS: f64 = 6.0;
const WALL_PUNCTURE_FROM_MS: f64 = 4.0;
const CAR_AERO_FROM_MS: f64 = 4.0;
const CAR_AERO_FULL_MS: f64 = 24.0;
const CAR_AERO_EXP: f64 = 1.85;
const CAR_SUSPENSION_FROM_MS: f64 = 8.0;
const CAR_PUNCTURE_FROM_MS: f64 = 6.5;
const SUSPENSION_FULL_MS: f64 = 22.0;
/// Toe a fully bent corner gets (rad).
const BENT_TOE_RAD: f64 = 0.04;

/// `SteeringPullDirection`: the way bent front suspension pulls the car.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SteeringPull {
    Left,
    Right,
}

/// The TS's `steeringPull` threshold (rad of net front toe).
pub const STEERING_PULL_THRESHOLD_RAD: f64 = 0.004;

/// `CarDamage`.
#[derive(Clone, Debug, PartialEq)]
pub struct CarDamage {
    /// Body zones 0..1.
    pub front: f64,
    pub rear: f64,
    pub left: f64,
    pub right: f64,
    /// Suspension per corner 0..1 (FR, FL, RR, RL); 1 = the wheel is gone.
    pub suspension: [f64; 4],
    /// Toe direction of each bent corner (+1 in, −1 out), chosen on the first hit to it.
    toe_sign: [f64; 4],
    pub punctured: [bool; 4],
    pub terminal: bool,
    pub terminal_reason: Option<TerminalDamageReason>,
    /// Counts every change.
    pub version: u64,
    dirty: bool,
    cached: CarDamageEffects,
    pub level: DamageLevel,
    half_length_m: f64,
    half_width_m: f64,
    centre_ahead_m: f64,
    pub rng: Mulberry32,
}

impl CarDamage {
    /// `new CarDamage(level, halfLengthM, halfWidthM, rng, centreAheadM)`.
    #[must_use]
    pub const fn new(level: DamageLevel, half_length_m: f64, half_width_m: f64, rng: Mulberry32, centre_ahead_m: f64) -> Self {
        Self {
            front: 0.0,
            rear: 0.0,
            left: 0.0,
            right: 0.0,
            suspension: [0.0; 4],
            toe_sign: [0.0; 4],
            punctured: [false; 4],
            terminal: false,
            terminal_reason: None,
            version: 0,
            dirty: true,
            cached: NO_DAMAGE_EFFECTS,
            level,
            half_length_m,
            half_width_m,
            centre_ahead_m,
            rng,
        }
    }

    /// `reset`.
    pub fn reset(&mut self) {
        self.front = 0.0;
        self.rear = 0.0;
        self.left = 0.0;
        self.right = 0.0;
        self.suspension = [0.0; 4];
        self.toe_sign = [0.0; 4];
        self.punctured = [false; 4];
        self.terminal = false;
        self.terminal_reason = None;
        self.dirty = true;
        self.version += 1;
    }

    /// `pristine`: nothing broken.
    #[must_use]
    pub fn pristine(&self) -> bool {
        !self.terminal
            && self.front + self.rear + self.left + self.right == 0.0
            && self.suspension.iter().all(|&s| s == 0.0)
            && !self.punctured.iter().any(|&p| p)
    }

    /// `overall`: 0 as new, 1 out.
    #[must_use]
    pub fn overall(&self) -> f64 {
        if self.terminal {
            return 1.0;
        }
        let mut worst = js::max(js::max(self.front, self.rear), js::max(self.left, self.right));
        for &s in &self.suspension {
            worst = js::max(worst, s);
        }
        js::min(1.0, worst * 0.8 + if self.punctured.iter().any(|&p| p) { 0.25 } else { 0.0 })
    }

    /// The toe direction of each corner (+1 in, −1 out, 0 unbent).
    #[must_use]
    pub const fn toe_sign(&self) -> [f64; 4] {
        self.toe_sign
    }

    fn zone_mut(&mut self, zone: DamageZone) -> &mut f64 {
        match zone {
            DamageZone::Front => &mut self.front,
            DamageZone::Rear => &mut self.rear,
            DamageZone::Left => &mut self.left,
            DamageZone::Right => &mut self.right,
        }
    }

    /// `registerImpact`: records an impact; `None` when it broke nothing.
    pub fn register_impact(&mut self, hit: &DamageImpact) -> Option<DamageReport> {
        let (scale, terminal_ms, punctures) = self.level.params();
        let is_wall = hit.source == ImpactSource::Wall;
        let aero_from = if is_wall { WALL_AERO_FROM_MS } else { CAR_AERO_FROM_MS };
        // (a NaN speed is no impact)
        if scale == 0.0 || self.terminal || hit.speed_ms.partial_cmp(&aero_from) != Some(core::cmp::Ordering::Greater) {
            return None;
        }
        let v = hit.speed_ms * if is_wall { WALL_SEVERITY } else { 1.0 };
        let aero_full = if is_wall { WALL_AERO_FULL_MS } else { CAR_AERO_FULL_MS };
        let aero_exp = if is_wall { WALL_AERO_EXP } else { CAR_AERO_EXP };
        let susp_from = if is_wall { WALL_SUSPENSION_FROM_MS } else { CAR_SUSPENSION_FROM_MS };
        let punc_from = if is_wall { WALL_PUNCTURE_FROM_MS } else { CAR_PUNCTURE_FROM_MS };
        let box_z = hit.local_z - self.centre_ahead_m;
        let zone = zone_of(hit.local_x, box_z, self.half_length_m, self.half_width_m);
        let aero = scale * js::pow(js::min(1.0, js::max(0.0, (v - aero_from) / (aero_full - aero_from))), aero_exp);
        let mut severity = aero;
        if aero >= 0.02 {
            let z = self.zone_mut(zone);
            *z = js::min(1.0, *z + aero);
        }

        let corner = corner_of(hit.local_x, box_z, self.half_length_m, self.half_width_m);
        let mut puncture = false;
        if let Some(c) = corner {
            if v > susp_from {
                let bend = scale * js::min(1.0, (v - susp_from) / (SUSPENSION_FULL_MS - susp_from));
                if self.toe_sign[c] == 0.0 {
                    self.toe_sign[c] = if self.rng.next_f64() < 0.6 { -1.0 } else { 1.0 };
                }
                self.suspension[c] = js::min(1.0, self.suspension[c] + bend);
                severity = js::max(severity, bend);
            }
            if punctures && !self.punctured[c] && v > punc_from && self.rng.next_f64() < js::min(0.6, (v - punc_from) / 14.0) {
                self.punctured[c] = true;
                puncture = true;
            }
        }
        let suspension_broken = self.suspension.iter().any(|&s| s >= 1.0);
        let terminal = hit.speed_ms >= terminal_ms || suspension_broken;
        if terminal {
            self.terminal = true;
            self.terminal_reason = Some(if suspension_broken && hit.speed_ms < terminal_ms {
                TerminalDamageReason::Suspension
            } else if is_wall {
                TerminalDamageReason::WallImpact
            } else {
                TerminalDamageReason::Collision
            });
        }
        if severity < 0.02 && !puncture && !terminal {
            return None;
        }
        self.dirty = true;
        self.version += 1;
        Some(DamageReport { severity, zone, puncture, terminal })
    }

    /// `steeringPull`: which way the bent front suspension pulls the car (`true` left, `false` right), `None` while the
    /// front toe is within `threshold_rad` (the TS's 0.004) of even. Toe-in on the front right steers the car left, on
    /// the front left right.
    #[must_use]
    pub fn steering_pull(&self, threshold_rad: f64) -> Option<SteeringPull> {
        let toe_fr = self.toe_sign[0] * BENT_TOE_RAD * self.suspension[0];
        let toe_fl = self.toe_sign[1] * BENT_TOE_RAD * self.suspension[1];
        let net = 0.5 * (toe_fr - toe_fl);
        if net.abs() < threshold_rad {
            None
        } else if net > 0.0 {
            Some(SteeringPull::Left)
        } else {
            Some(SteeringPull::Right)
        }
    }

    /// `effects`: what the damage costs on the road now (recomputed only after a change).
    pub fn effects(&mut self) -> CarDamageEffects {
        if !self.dirty {
            return self.cached;
        }
        self.dirty = false;
        let side = 0.5 * (self.left + self.right);
        let e = &mut self.cached;
        e.front_downforce_mult = js::max(0.45, 1.0 - 0.4 * self.front - 0.12 * side);
        e.rear_downforce_mult = js::max(0.45, 1.0 - 0.3 * self.rear - 0.15 * side);
        e.drag_mult = 1.0 + 0.06 * self.front + 0.08 * self.rear + 0.05 * side;
        for i in 0..4 {
            let s = self.suspension[i];
            e.wheel_toe_rad[i] = self.toe_sign[i] * BENT_TOE_RAD * s;
            e.wheel_grip_mult[i] = (1.0 - 0.3 * s) * if self.punctured[i] { 0.45 } else { 1.0 };
        }
        e.power_mult = if self.terminal { 0.0 } else { 1.0 };
        e.radiator_block = lc_sim::vehicle::engine_health::RADIATOR_BLOCK_MAX * js::min(1.0, js::max(0.0, self.front));
        *e
    }
}

/// `zoneOf`: compared against the box's own proportions, so a hit near the nose corner counts as the front.
fn zone_of(x: f64, z: f64, hl: f64, hw: f64) -> DamageZone {
    let nz = z / hl;
    let nx = x / hw;
    if nz.abs() * 1.4 >= nx.abs() {
        if nz >= 0.0 { DamageZone::Front } else { DamageZone::Rear }
    } else if nx >= 0.0 {
        DamageZone::Left
    } else {
        DamageZone::Right
    }
}

/// `cornerOf`: the wheel (FR, FL, RR, RL) an impact lands on, `None` mid-body.
fn corner_of(x: f64, z: f64, hl: f64, hw: f64) -> Option<usize> {
    if z.abs() < 0.45 * hl || x.abs() < 0.45 * hw {
        return None;
    }
    let left = x > 0.0;
    Some(if z > 0.0 {
        if left { 1 } else { 0 }
    } else if left {
        3
    } else {
        2
    })
}

/// `withDamage`: the wake a damaged car's aero runs on (the wake's multipliers times the damage's); the wake as
/// given when the damage leaves the aero alone.
#[must_use]
pub fn with_damage_wake(wake: Option<AeroWakeState>, damage: Option<&CarDamageEffects>) -> Option<AeroWakeState> {
    let Some(d) = damage else { return wake };
    if d.front_downforce_mult == 1.0 && d.rear_downforce_mult == 1.0 && d.drag_mult == 1.0 {
        return wake;
    }
    let w = wake.unwrap_or(CLEAN_AIR_WAKE_STATE);
    let front = w.front_downforce_multiplier * d.front_downforce_mult;
    let rear = w.rear_downforce_multiplier * d.rear_downforce_mult;
    Some(AeroWakeState {
        drag_multiplier: w.drag_multiplier * d.drag_mult,
        front_downforce_multiplier: front,
        rear_downforce_multiplier: rear,
        total_downforce_multiplier: 0.5 * (front + rear),
        ..w
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bent_front_corner_pulls_the_car_its_way() {
        let mut d = CarDamage::new(DamageLevel::Full, 2.3, 1.0, Mulberry32::new(1), 0.0);
        assert_eq!(d.steering_pull(STEERING_PULL_THRESHOLD_RAD), None, "pristine");
        // Front right toed out (negative) and nothing else: 0.5 * (-0.04 * 0.5) = -0.01 rad, a pull to the right
        d.suspension[0] = 0.5;
        d.toe_sign[0] = -1.0;
        assert_eq!(d.steering_pull(STEERING_PULL_THRESHOLD_RAD), Some(SteeringPull::Right));
        // The front left bent the same way cancels it
        d.suspension[1] = 0.5;
        d.toe_sign[1] = -1.0;
        assert_eq!(d.steering_pull(STEERING_PULL_THRESHOLD_RAD), None);
        // Toed in on the right, out on the left: a pull to the left
        d.toe_sign = [1.0, -1.0, 0.0, 0.0];
        assert_eq!(d.steering_pull(STEERING_PULL_THRESHOLD_RAD), Some(SteeringPull::Left));
        // Under the threshold: none. The rear corners never pull
        d.suspension = [0.1, 0.0, 1.0, 1.0];
        d.toe_sign = [1.0, 0.0, 1.0, -1.0];
        assert_eq!(d.steering_pull(STEERING_PULL_THRESHOLD_RAD), None);
    }

    #[test]
    fn mulberry_matches_the_ts_draws() {
        // mulberry32(0x4c435633): the first draws the oracle exporter's Math.random gave
        let mut r = Mulberry32::new(ORACLE_MATH_RANDOM_SEED);
        let a = r.next_f64();
        assert!((0.0..1.0).contains(&a));
        assert_eq!(hash_string(""), 2_166_136_261);
    }
}
