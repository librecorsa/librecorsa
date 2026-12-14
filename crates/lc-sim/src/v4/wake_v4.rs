//! V4 wake: each car leaves a trail of [`WAKE_NODES`] parcels of disturbed air, one dropped every
//! [`WAKE_EMIT_STEPS`] steps where the car was (so 40 cover 2 s, 80 to 180 m behind a car at 40 to 90 m/s). Each
//! parcel drifts with the wind and widens as it ages; it remembers the heading and speed it was shed at and the
//! drag and downforce areas of the car that shed it.
//!
//! A follower reads each car's trail as a polyline from that car's present pose back through its parcels, taking
//! the point of the line nearest to it: the distance along the trail to that point sets how far the wake has decayed,
//! the distance across sets how much of it the follower sits in, against the wake's radius there. One car's trail
//! gives one deficit; several combine in quadrature, as the V3 wake's do (`aero_wake.rs`), with the same strengths
//! and caps: the tow cuts the drag, the dirty air takes downforce, more at the front than the rear, and starves
//! the brake ducts and the radiator ([`WakeSampleV4::cooling_airflow_multiplier`]). A crosswind carries the trail
//! downwind, so the slipstream sits off the line the leader drove.
//!
//! Trails are fixed arrays (no allocation) and are read in car-index order.

use lc_math::det64;

use crate::js;

/// Parcels in a trail.
pub const WAKE_NODES: usize = 40;
/// Steps between parcels (0.05 s at 500 Hz).
pub const WAKE_EMIT_STEPS: u32 = 25;
/// A car that moves further than this in one step has been placed, not driven: its trail starts again (m).
pub const WAKE_TELEPORT_M: f64 = 25.0;
/// The wake's radius when shed (m), and its growth per metre of trail (the V3 wake's spread).
pub const WAKE_RADIUS_M: f64 = 1.05;
pub const WAKE_SPREAD: f64 = 0.026;
/// The tow's narrower core.
pub const TOW_RADIUS_M: f64 = 1.35;
pub const TOW_SPREAD: f64 = 0.03;
/// Decay lengths along the trail (m): tow, downforce, spray.
pub const TOW_DECAY_M: f64 = 46.0;
pub const DF_DECAY_M: f64 = 56.0;
pub const SPRAY_DECAY_M: f64 = 68.0;
/// The deficits at full intensity and their caps (the V3 wake's).
pub const TOW_DRAG_CUT: f64 = 0.22;
pub const FRONT_DF_LOSS: f64 = 0.28;
pub const REAR_DF_LOSS: f64 = 0.16;
pub const DRAG_DEFICIT_CAP: f64 = 0.26;
pub const FRONT_DF_CAP: f64 = 0.32;
pub const REAR_DF_CAP: f64 = 0.20;
/// The cooling air lost at full dirty-air intensity, and the least share left.
pub const COOLING_LOSS: f64 = 0.40;
pub const COOLING_FLOOR: f64 = 0.65;
/// The leader's drag and downforce areas its wake is quoted at (m²).
pub const CD_A_REF: f64 = 1.3;
pub const CL_A_REF: f64 = 4.0;
/// No wake felt nearer than this behind the leader (m).
pub const WAKE_MIN_GAP_M: f64 = 2.2;

/// A car as its trail sees it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WakeEmitterV4 {
    pub x: f64,
    pub z: f64,
    /// Unit heading in the ground plane.
    pub fwd_x: f64,
    pub fwd_z: f64,
    pub speed_ms: f64,
    /// Drag and downforce areas (m²).
    pub cd_a: f64,
    pub cl_a: f64,
}

/// One parcel of wake.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WakeParcel {
    pub x: f64,
    pub z: f64,
    pub fwd_x: f64,
    pub fwd_z: f64,
    pub speed_ms: f64,
    pub age_s: f64,
    /// The wake's radius (m).
    pub r_m: f64,
    pub cd_a: f64,
    pub cl_a: f64,
}

/// A car's trail.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LagrangianWakeTrail {
    /// Parcels, newest at `nodes[(head + WAKE_NODES - 1) % WAKE_NODES]`.
    pub nodes: [WakeParcel; WAKE_NODES],
    /// Where the next parcel goes.
    pub head: usize,
    pub count: usize,
    /// Steps since the trail started.
    pub steps: u32,
    /// The car's present pose, the trail's start.
    pub emitter: WakeEmitterV4,
    pub live: bool,
}

impl Default for LagrangianWakeTrail {
    fn default() -> Self {
        Self { nodes: [WakeParcel::default(); WAKE_NODES], head: 0, count: 0, steps: 0, emitter: WakeEmitterV4::default(), live: false }
    }
}

impl LagrangianWakeTrail {
    /// Empties the trail (a reset or a respawn).
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// The `k`-th newest parcel (0 newest).
    #[must_use]
    pub fn parcel(&self, k: usize) -> &WakeParcel {
        &self.nodes[(self.head + 2 * WAKE_NODES - 1 - k) % WAKE_NODES]
    }

    /// One step of `dt`: the parcels drift with `wind` (m/s, world x and z) and age, and every
    /// [`WAKE_EMIT_STEPS`]-th step the car sheds a new one where it is.
    pub fn step(&mut self, e: &WakeEmitterV4, wind: [f64; 2], dt: f64) {
        if self.live {
            let dx = e.x - self.emitter.x;
            let dz = e.z - self.emitter.z;
            if dx * dx + dz * dz > WAKE_TELEPORT_M * WAKE_TELEPORT_M {
                self.clear();
            }
        }
        let (wx, wz) = (js::finite_or(wind[0], 0.0), js::finite_or(wind[1], 0.0));
        for k in 0..self.count {
            let i = (self.head + 2 * WAKE_NODES - 1 - k) % WAKE_NODES;
            let p = &mut self.nodes[i];
            p.x += wx * dt;
            p.z += wz * dt;
            p.age_s += dt;
            p.r_m = WAKE_RADIUS_M + WAKE_SPREAD * p.speed_ms * p.age_s;
        }
        self.emitter = *e;
        self.live = true;
        if self.steps % WAKE_EMIT_STEPS == 0 {
            self.nodes[self.head] = WakeParcel {
                x: e.x,
                z: e.z,
                fwd_x: e.fwd_x,
                fwd_z: e.fwd_z,
                speed_ms: e.speed_ms,
                age_s: 0.0,
                r_m: WAKE_RADIUS_M,
                cd_a: e.cd_a,
                cl_a: e.cl_a,
            };
            self.head = (self.head + 1) % WAKE_NODES;
            self.count = (self.count + 1).min(WAKE_NODES);
        }
        self.steps = self.steps.wrapping_add(1);
    }
}

/// The wake a car meets.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WakeSampleV4 {
    pub drag_multiplier: f64,
    pub front_downforce_multiplier: f64,
    pub rear_downforce_multiplier: f64,
    /// Share of clean air's cooling flow through the brake ducts and the radiator.
    pub cooling_airflow_multiplier: f64,
    pub wake_intensity: f64,
    pub spray_intensity: f64,
}

/// Clean air.
pub const CLEAN_AIR_V4: WakeSampleV4 = WakeSampleV4 {
    drag_multiplier: 1.0,
    front_downforce_multiplier: 1.0,
    rear_downforce_multiplier: 1.0,
    cooling_airflow_multiplier: 1.0,
    wake_intensity: 0.0,
    spray_intensity: 0.0,
};

impl Default for WakeSampleV4 {
    fn default() -> Self {
        CLEAN_AIR_V4
    }
}

/// One trail's strongest tow, dirty air and spray at a point, and the trail distance where the dirty air peaks.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TrailHit {
    pub tow: f64,
    pub df: f64,
    pub spray: f64,
    pub ds_m: f64,
    pub lateral_m: f64,
}

/// How a trail's wake reaches `p` (world x, z): the strongest point along it.
#[must_use]
pub fn trail_hit(t: &LagrangianWakeTrail, p: [f64; 2]) -> TrailHit {
    let mut best = TrailHit::default();
    if !t.live || t.count == 0 {
        return best;
    }
    let e = &t.emitter;
    // Behind the leader only
    if (p[0] - e.x) * e.fwd_x + (p[1] - e.z) * e.fwd_z > -WAKE_MIN_GAP_M {
        return best;
    }
    // The trail from the car's present pose back through its parcels
    let mut a = WakeParcel { x: e.x, z: e.z, fwd_x: e.fwd_x, fwd_z: e.fwd_z, speed_ms: e.speed_ms, age_s: 0.0, r_m: WAKE_RADIUS_M, cd_a: e.cd_a, cl_a: e.cl_a };
    let mut along = 0.0;
    for k in 0..t.count {
        let b = *t.parcel(k);
        let (sx, sz) = (b.x - a.x, b.z - a.z);
        let len_sq = sx * sx + sz * sz;
        let len = det64::sqrt(len_sq);
        let u = if len_sq > 1e-12 { js::min(1.0, js::max(0.0, ((p[0] - a.x) * sx + (p[1] - a.z) * sz) / len_sq)) } else { 0.0 };
        let (cx, cz) = (a.x + u * sx, a.z + u * sz);
        let (dx, dz) = (p[0] - cx, p[1] - cz);
        let d_sq = dx * dx + dz * dz;
        let ds = along + u * len;
        let r = a.r_m + u * (b.r_m - a.r_m);
        let speed = a.speed_ms + u * (b.speed_ms - a.speed_ms);
        along += len;
        if ds < WAKE_MIN_GAP_M || speed < 10.0 {
            a = b;
            continue;
        }
        let near = js::min(1.0, (ds - 1.5) / 4.5);
        let tow_r = TOW_RADIUS_M + TOW_SPREAD * ds;
        let tow_lat = det64::exp(-d_sq / (2.0 * tow_r * tow_r));
        let df_lat = det64::exp(-d_sq / (2.0 * r * r));
        let tow_fade = js::min(1.0, js::max(0.0, (speed - 10.0) / 10.0));
        let speed_scale = js::min(1.15, js::max(0.0, (speed - 10.0) / 50.0));
        let tow_sig = js::min(1.3, js::max(0.5, a.cd_a / CD_A_REF));
        let df_sig = js::min(1.3, js::max(0.4, a.cl_a / CL_A_REF));
        let tow = near * det64::exp(-js::max(0.0, ds - 8.0) / TOW_DECAY_M) * tow_lat * tow_fade * tow_sig;
        let df = near * det64::exp(-js::max(0.0, ds - 8.0) / DF_DECAY_M) * df_lat * speed_scale * df_sig;
        let spray = near * det64::exp(-js::max(0.0, ds - 6.0) / SPRAY_DECAY_M) * df_lat * js::min(1.2, js::max(0.0, (speed - 12.0) / 42.0));
        if tow > best.tow {
            best.tow = tow;
        }
        if df > best.df {
            best.df = df;
            best.ds_m = ds;
            best.lateral_m = det64::sqrt(d_sq);
        }
        if spray > best.spray {
            best.spray = spray;
        }
        a = b;
    }
    best
}

/// The wake car `car_idx` meets at `pos_xz`, heading `fwd_xz` at `speed_ms`, from the trails of cars
/// `0..count` (its own skipped), the road `wetness` wet.
#[must_use]
pub fn sample_wake_field(
    car_idx: usize,
    pos_xz: [f64; 2],
    fwd_xz: [f64; 2],
    speed_ms: f64,
    trails: &[LagrangianWakeTrail],
    count: usize,
    wetness: f64,
) -> WakeSampleV4 {
    if speed_ms.is_nan() || speed_ms < 8.0 {
        return CLEAN_AIR_V4;
    }
    let mut drag_sq = 0.0;
    let mut front_sq = 0.0;
    let mut rear_sq = 0.0;
    let mut spray_sq = 0.0;
    let mut df_sq = 0.0;
    let mut peak = 0.0f64;
    for (j, t) in trails.iter().enumerate().take(count) {
        if j == car_idx || !t.live {
            continue;
        }
        // Cars driving the same way only
        if t.emitter.fwd_x * fwd_xz[0] + t.emitter.fwd_z * fwd_xz[1] <= 0.0 {
            continue;
        }
        let h = trail_hit(t, pos_xz);
        let drag = TOW_DRAG_CUT * h.tow;
        let front = FRONT_DF_LOSS * h.df;
        let rear = REAR_DF_LOSS * h.df;
        drag_sq += drag * drag;
        front_sq += front * front;
        rear_sq += rear * rear;
        df_sq += h.df * h.df;
        spray_sq += h.spray * h.spray;
        peak = peak.max(h.df);
    }
    let wet = js::min(1.0, js::max(0.0, js::finite_or(wetness, 0.0)));
    WakeSampleV4 {
        drag_multiplier: 1.0 - js::min(DRAG_DEFICIT_CAP, det64::sqrt(drag_sq)),
        front_downforce_multiplier: 1.0 - js::min(FRONT_DF_CAP, det64::sqrt(front_sq)),
        rear_downforce_multiplier: 1.0 - js::min(REAR_DF_CAP, det64::sqrt(rear_sq)),
        cooling_airflow_multiplier: js::max(COOLING_FLOOR, 1.0 - COOLING_LOSS * det64::sqrt(df_sq)),
        wake_intensity: js::min(1.0, peak),
        spray_intensity: if wet > 0.0 { js::min(1.0, det64::sqrt(spray_sq) * wet) } else { 0.0 },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(wind_x: f64) -> [LagrangianWakeTrail; 2] {
        let mut trails = [LagrangianWakeTrail::default(); 2];
        let v = 60.0;
        for n in 0..1500u32 {
            let z = v * f64::from(n) * 0.002;
            let e = WakeEmitterV4 { x: 0.0, z, fwd_x: 0.0, fwd_z: 1.0, speed_ms: v, cd_a: 1.3, cl_a: 4.0 };
            trails[0].step(&e, [wind_x, 0.0], 0.002);
        }
        trails
    }

    #[test]
    fn a_trail_fills_and_its_tow_follows_the_wind() {
        let calm = run(0.0);
        assert_eq!(calm[0].count, WAKE_NODES);
        let lead_z = calm[0].emitter.z;
        let at = |t: &[LagrangianWakeTrail; 2], x: f64| sample_wake_field(1, [x, lead_z - 30.0], [0.0, 1.0], 60.0, t, 2, 0.0);
        let c0 = at(&calm, 0.0);
        assert!(c0.drag_multiplier < 0.9 && c0.front_downforce_multiplier < c0.rear_downforce_multiplier, "{c0:?}");
        let windy = run(6.0);
        // 30 m back the air left the leader 0.5 s ago: 3 m downwind
        let w0 = at(&windy, 0.0);
        let w3 = at(&windy, 3.0);
        assert!(w3.drag_multiplier < w0.drag_multiplier, "{w0:?} {w3:?}");
        // Nothing ahead of the leader, nothing from its own trail
        assert_eq!(sample_wake_field(1, [0.0, lead_z + 5.0], [0.0, 1.0], 60.0, &calm, 2, 0.0), CLEAN_AIR_V4);
        assert_eq!(sample_wake_field(0, [0.0, lead_z - 30.0], [0.0, 1.0], 60.0, &calm, 2, 0.0), CLEAN_AIR_V4);
    }
}
