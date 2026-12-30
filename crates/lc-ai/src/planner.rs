//! What a car can do and the speeds it plans with along its line: `ggv.ts` (the car's limits against speed and
//! effective vertical gravity), `speed-plan.ts` (the quasi-steady cornering, braking and traction passes) and
//! `drive-plan.ts` (the line, its speeds and its curvature, which the driver tracks).
//!
//! The limits are the cars' measured g-g-v tables, as the TS plans on: measured on each car's own physics (warm tyres,
//! half fuel, default setup), not a separate hand-set model. The full-lock curvature comes from the car's own config
//! where one is given.

use std::ops::Range;
use std::sync::Arc;

use lc_math::det64;

use crate::js;
use crate::spline::AiTrack;
use crate::wet_plan::WetShare;
use lc_sim::config::CarPhysicsConfig;

/// `G`.
pub const G: f64 = 9.81;

/// `GgvTable`: steady cornering, braking (with the AI's ABS) and traction (with TC) against speed, on level ground.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GgvTable {
    pub speeds_ms: &'static [f64],
    pub lat_g: &'static [f64],
    pub brake_g: &'static [f64],
    pub accel_g: &'static [f64],
    /// Share of the extra grip μ·(g̃ − g) a compression gives (crests always cost the full loss).
    pub compression_gain: f64,
    /// Road-wheel lock (deg) and wheelbase (m) the table's full-lock curvature is `tan(lock) / wheelbase` of.
    pub lock_road_deg: f64,
    pub wheelbase_m: f64,
}

/// `GGV_TABLES.lc26` (measured 2026-12-08 on the tuned car).
pub const GGV_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.799, 2.11, 2.456, 2.931, 3.482, 4.069, 4.676, 5.118],
    brake_g: &[2.027, 2.201, 2.482, 2.941, 3.318, 3.755, 4.252, 4.645],
    accel_g: &[0.875, 1.107, 1.365, 1.211, 0.92, 0.647, 0.375, 0.109],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `GGV_TABLES['amg-gt3']` (measured 2026-11-18 on the endurance trim).
pub const GGV_AMG_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.63, 1.711, 1.803, 1.937, 2.083, 2.247, 2.408, 2.487],
    brake_g: &[1.68, 1.757, 1.86, 1.985, 2.129, 2.266, 2.337, 2.411],
    accel_g: &[0.805, 0.718, 0.551, 0.403, 0.272, 0.157, 0.046, -0.397],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

impl GgvTable {
    /// The measured table of a car by its model id ([`crate::ggv_tables`]); `None` for a car with none of its own.
    #[must_use]
    pub fn for_model(model_id: &str) -> Option<&'static Self> {
        crate::ggv_tables::has_ggv_table(model_id).then(|| crate::ggv_tables::ggv_table(model_id))
    }
}

/// `interp`: piecewise linear in `xs`, held at the ends (or extrapolated past the last on the last segment's slope).
pub(crate) fn interp(xs: &[f64], ys: &[f64], x: f64, extrapolate_tail: bool) -> f64 {
    let n = xs.len();
    if x <= xs[0] {
        return ys[0];
    }
    if x >= xs[n - 1] {
        if !extrapolate_tail {
            return ys[n - 1];
        }
        let slope = (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]);
        return ys[n - 1] + slope * (x - xs[n - 1]);
    }
    let mut i = 1;
    while xs[i] < x {
        i += 1;
    }
    let t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
    ys[i - 1] + (ys[i] - ys[i - 1]) * t
}

/// `CarLimits`: a car's limits as functions of speed (m/s) and effective vertical gravity g̃ (m/s²), in m/s².
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CarLimits {
    pub table: &'static GgvTable,
    /// Share of the measured limits planned on (the driver's margin).
    pub grip_scale: f64,
    mu_lat: f64,
    mu_brake: f64,
    /// Full-lock path curvature, `tan(lock) / wheelbase` (1/m); a plan's is the one its line needs, the car's own or more
    /// ([`crate::lock_line::LockLine`]).
    pub lock_kappa: f64,
    /// What the water on the road leaves of the table's grip ([`crate::wet_plan`]); `None` on a dry road.
    pub wet: Option<WetShare>,
    /// Out of a corner on a dry road the engine pulls with all it has until the driven tyres' grip left over from the
    /// cornering is less than that ([`Self::drive_out`]); off, the corner takes its share of the engine's pull too.
    pub full_pull_out: bool,
}

impl CarLimits {
    /// `new CarLimits(table, gripScale)`.
    #[must_use]
    pub fn new(table: &'static GgvTable, grip_scale: f64) -> Self {
        let lock_kappa = det64::tan(table.lock_road_deg * (core::f64::consts::PI / 180.0)) / table.wheelbase_m;
        Self { table, grip_scale, mu_lat: table.lat_g[0], mu_brake: table.brake_g[0], lock_kappa, wet: None, full_pull_out: false }
    }

    /// The limits of `config` driving as model `model_id` (`None` for a car with no measured table): the measured
    /// table, with the full lock from the config's own road-wheel lock and wheelbase.
    #[must_use]
    pub fn for_config(config: &CarPhysicsConfig, model_id: &str, grip_scale: f64) -> Option<Self> {
        Some(Self::new(GgvTable::for_model(model_id)?, grip_scale).with_lock_of(config))
    }

    /// These limits with the full lock from `config`'s own road-wheel lock and wheelbase, where it gives them.
    #[must_use]
    pub fn with_lock_of(mut self, config: &CarPhysicsConfig) -> Self {
        let ch = &config.chassis;
        if ch.max_road_wheel_deg > 0.0 && ch.wheelbase > 0.0 {
            self.lock_kappa = det64::tan(ch.max_road_wheel_deg * (core::f64::consts::PI / 180.0)) / ch.wheelbase;
        }
        self
    }

    /// `maxKappa`: the tightest curvature a line may ask of the car.
    #[must_use]
    pub fn max_kappa(&self) -> f64 {
        self.lock_kappa * 0.85
    }

    fn extra_load(&self, g_eff: f64) -> f64 {
        let d = g_eff - G;
        if d > 0.0 { d * self.table.compression_gain } else { d }
    }

    /// `lateral(v, gEff)`.
    #[must_use]
    pub fn lateral(&self, v: f64, g_eff: f64) -> f64 {
        let dry = js::max(0.5, interp(self.table.speeds_ms, self.table.lat_g, v, false) * G + self.mu_lat * self.extra_load(g_eff)) * self.grip_scale;
        self.wet.as_ref().map_or(dry, |w| dry * w.lateral(v))
    }

    /// `braking(v, gEff)`.
    #[must_use]
    pub fn braking(&self, v: f64, g_eff: f64) -> f64 {
        let dry = js::max(0.5, interp(self.table.speeds_ms, self.table.brake_g, v, false) * G + self.mu_brake * self.extra_load(g_eff)) * self.grip_scale;
        self.wet.as_ref().map_or(dry, |w| dry * w.braking(v))
    }

    /// `traction(v)`: forward acceleration at full throttle on level ground; 0 at top speed.
    #[must_use]
    pub fn traction(&self, v: f64) -> f64 {
        let mut base = js::max(0.0, interp(self.table.speeds_ms, self.table.accel_g, v, true) * G);
        if let Some(w) = self.wet.as_ref() {
            base = js::min(base, w.braking(v) * self.dry_traction_grip(v));
        }
        if self.grip_scale < 1.0 { base * js::pow(js::max(0.25, self.grip_scale), 0.75) } else { base }
    }

    /// What the driven tyres could put down at `v` on a dry road with the power to spin them (m/s²), for a wet one's
    /// share of it: at the table's lowest speed the car's own drive (its tyres' limit in most cars, its engine's in the
    /// rest, so never more than they have), grown with its braking as its downforce is; and never under half its
    /// braking, the driven axle's part of a car's weight.
    fn dry_traction_grip(&self, v: f64) -> f64 {
        let t = self.table;
        let brake = interp(t.speeds_ms, t.brake_g, v, false);
        js::max(t.accel_g[0] * brake / js::max(0.1, t.brake_g[0]), 0.5 * brake) * G
    }

    /// Forward acceleration at full throttle on level ground with `share` of the tyres' grip left along the road.
    ///
    /// Most cars run out of engine long before their tyres above 90 km/h. V3's plan (`speed-plan.ts`) takes the
    /// cornering's share off the engine's pull all the same, and its driver holds the throttle to that: an AMG GT3 at
    /// 80 % of its cornering grip plans 0.22 g. The quickest players' V4 laps have the throttle wide open there in 96 of
    /// 100 places and pull 0.31 g; at 95 %, 0.27 g against the plan's 0.09 (11 circuits, 29 cars alike, 28 Dec 2026).
    fn drive_out(&self, v: f64, share: f64) -> f64 {
        let pull = self.traction(v);
        if self.full_pull_out && self.wet.is_none() { js::min(pull, self.dry_traction_grip(v) * self.grip_scale * share) } else { pull * share }
    }

    /// These limits with the engine's whole pull out of a corner while the tyres hold it ([`Self::full_pull_out`]).
    #[must_use]
    pub fn with_full_pull_out(self, on: bool) -> Self {
        Self { full_pull_out: on, ..self }
    }

    /// These limits on the water that leaves `wet` of their grip.
    #[must_use]
    pub fn on_water(self, wet: WetShare) -> Self {
        Self { wet: Some(wet), ..self }
    }

    /// These limits on a dry road: what the pedals are measured against, wet or dry (the brakes' and the engine's
    /// torque goes with the pedal, not with the road).
    #[must_use]
    pub fn dry(&self) -> Self {
        Self { wet: None, ..*self }
    }

    /// `topSpeedMs`: where traction falls to 0 on level ground.
    #[must_use]
    pub fn top_speed_ms(&self) -> f64 {
        let mut v = self.table.speeds_ms[0];
        while v < 120.0 && self.traction(v) > 0.05 {
            v += 0.5;
        }
        v
    }
}

/// `PathGeometry`: a line's own horizontal curvature (1/m, + right) and the length of each grid step along it (m).
#[derive(Clone, Debug, PartialEq)]
pub struct PathGeometry {
    pub kappa: Vec<f64>,
    pub seg: Vec<f64>,
}

/// The curvature of the circle through `a`, `b` and `c` (1/m, + right), `b` at grid point `i`.
pub(crate) fn turn_through(t: &AiTrack, i: usize, a: (f64, f64), b: (f64, f64), c: (f64, f64)) -> f64 {
    turn_on(t, i, a, b, c, js::hypot(b.0 - a.0, b.1 - a.1), js::hypot(c.0 - b.0, c.1 - b.1))
}

/// [`turn_through`] with the distances from `a` to `b` (`d1`) and from `b` to `c` (`d2`) known.
pub(crate) fn turn_on(t: &AiTrack, i: usize, (ax, az): (f64, f64), (bx, bz): (f64, f64), (cx, cz): (f64, f64), d1: f64, d2: f64) -> f64 {
    let cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    let d3 = js::hypot(cx - ax, cz - az);
    let kk = (2.0 * cross.abs()) / js::max(1e-6, d1 * d2 * d3);
    let (mx, mz) = (0.5 * (ax + cx), 0.5 * (az + cz));
    let side = (mx - bx) * t.rx[i] + (mz - bz) * t.rz[i];
    if side >= 0.0 { kk } else { -kk }
}

/// `pathGeometry` (span 3): Menger curvature of (i − 3, i, i + 3), signed by the side the turn goes, lightly smoothed.
#[must_use]
pub fn path_geometry(t: &AiTrack, offsets: &[f64]) -> PathGeometry {
    let n = t.n;
    let px: Vec<f64> = (0..n).map(|i| t.x[i] + t.rx[i] * offsets[i]).collect();
    let pz: Vec<f64> = (0..n).map(|i| t.z[i] + t.rz[i] * offsets[i]).collect();
    let seg: Vec<f64> = (0..n)
        .map(|i| {
            let j = (i + 1) % n;
            js::hypot(px[j] - px[i], pz[j] - pz[i])
        })
        .collect();
    let k = 3;
    let raw: Vec<f64> = (0..n)
        .map(|i| {
            let (a, b) = ((i + n - k) % n, (i + k) % n);
            turn_through(t, i, (px[a], pz[a]), (px[i], pz[i]), (px[b], pz[b]))
        })
        .collect();
    let kappa = (0..n).map(|i| (raw[(i + n - 1) % n] + raw[i] + raw[(i + 1) % n]) / 3.0).collect();
    PathGeometry { kappa, seg }
}

/// `SpeedPlan`.
#[derive(Clone, Debug, PartialEq)]
pub struct SpeedPlan {
    /// Planned speed per grid point, traction included (m/s).
    pub v: Vec<f64>,
    /// The cornering and braking limits only: what the car may carry.
    pub v_limit: Vec<f64>,
    /// `v_limit` with no top speed in it (the corners and braking zones its only limits).
    pub v_open: Vec<f64>,
    /// Lap time along the path (s).
    pub lap_s: f64,
    pub geometry: PathGeometry,
}

const OPEN_TOP_SHARE: f64 = 1.2;

/// `longShare`: grip left along the road while `a_lat_used` of `a_lat_max` corners (friction ellipse, the exponent
/// `COMBINED_EXP` 2: a square and a root give a correctly rounded `pow`'s bits).
fn long_share(a_lat_used: f64, a_lat_max: f64) -> f64 {
    let r = js::min(1.0, a_lat_used.abs() / js::max(1e-6, a_lat_max));
    js::max(0.0, 1.0 - r * r).sqrt()
}

/// Gravity's part into the road at each point, along it (+ uphill), and across it: + where it is banked into the turn
/// (m/s²). Once per point: the passes read each of them dozens of times.
#[derive(Clone, Debug, Default)]
struct RoadGravity {
    into: Vec<f64>,
    along: Vec<f64>,
    across: Vec<f64>,
}

impl RoadGravity {
    /// Adds the points `at`, the next ones.
    fn read(&mut self, t: &AiTrack, kappa: &[f64], at: Range<usize>) {
        for i in at {
            self.into.push(G * det64::cos(t.slope[i]) * det64::cos(t.bank[i]));
            self.along.push(G * det64::sin(t.slope[i]));
            self.across.push(G * det64::sin(t.bank[i]) * if kappa[i] < 0.0 { -1.0 } else { 1.0 });
        }
    }
}

struct PlanCtx<'a> {
    t: &'a AiTrack,
    l: &'a CarLimits,
    kappa: &'a [f64],
    seg: &'a [f64],
    g: &'a RoadGravity,
}

impl PlanCtx<'_> {
    fn g_eff(&self, i: usize, v: f64) -> f64 {
        self.g.into[i] + v * v * self.t.vcurv[i]
    }

    /// The cornering limit at point `i` on the share of its grip planned on there, banking apart (m/s²).
    fn lateral(&self, i: usize, v: f64) -> f64 {
        self.l.lateral(v, self.g_eff(i, v)) * self.t.plan_grip[i]
    }

    /// Banking's lateral gravity, + where the road is banked into the turn.
    fn bank_help(&self, i: usize) -> f64 {
        self.g.across[i]
    }

    fn corner_limit(&self, i: usize, v_max: f64) -> f64 {
        let k = self.kappa[i].abs();
        if k < 1e-5 {
            return v_max;
        }
        let (mut lo, mut hi) = (1.0, v_max);
        for _ in 0..30 {
            let v = 0.5 * (lo + hi);
            if v * v * k <= self.lateral(i, v) + self.bank_help(i) {
                lo = v;
            } else {
                hi = v;
            }
        }
        lo
    }

    /// The `steps` of a braking pass, twice round the lap against its direction: `0..2 * n` is a whole one.
    fn backward(&self, v: &mut [f64], steps: Range<usize>) {
        let n = v.len();
        for step in steps {
            let i = (2 * n - 1 - step) % n;
            let j = (i + 1) % n;
            let vj = v[j];
            let a_lat_max = self.lateral(j, vj) + self.bank_help(j);
            let a_brake = self.l.braking(vj, self.g_eff(j, vj)) * self.t.plan_grip[j] * long_share(vj * vj * self.kappa[j], a_lat_max) + self.g.along[i];
            let v_max = (vj * vj + 2.0 * js::max(0.5, a_brake) * self.seg[i]).sqrt();
            if v_max < v[i] {
                v[i] = v_max;
            }
        }
    }

    /// The `steps` of a traction pass, twice round the lap: `0..2 * n` is a whole one.
    fn forward(&self, v: &mut [f64], steps: Range<usize>) {
        let n = v.len();
        for step in steps {
            let i = step % n;
            let j = (i + 1) % n;
            let vi = v[i];
            let a_lat_max = self.lateral(i, vi) + self.bank_help(i);
            let a_acc = self.l.drive_out(vi, long_share(vi * vi * self.kappa[i], a_lat_max)) - self.g.along[i];
            let v_max = js::max(0.0, vi * vi + 2.0 * a_acc * self.seg[i]).sqrt();
            if v_max < v[j] {
                v[j] = js::max(v_max, 1.0);
            }
        }
    }
}

/// `planSpeeds(track, offsets, limits, geometry, withOpen = true)`: the cornering limit per point, then braking
/// passes (and with them the open envelope), then two rounds of traction and braking, twice round the lap each.
#[must_use]
pub fn plan_speeds(t: &AiTrack, limits: &CarLimits, geometry: PathGeometry) -> SpeedPlan {
    let n = t.n;
    let mut g = RoadGravity::default();
    g.read(t, &geometry.kappa, 0..n);
    let ctx = PlanCtx { t, l: limits, kappa: &geometry.kappa, seg: &geometry.seg, g: &g };
    let v_top = limits.top_speed_ms();
    let v_lat: Vec<f64> = (0..n).map(|i| ctx.corner_limit(i, v_top)).collect();
    let mut v_limit = v_lat.clone();
    ctx.backward(&mut v_limit, 0..2 * n);
    ctx.backward(&mut v_limit, 0..2 * n);
    let v_ceil = OPEN_TOP_SHARE * v_top;
    let mut v_open: Vec<f64> = (0..n).map(|i| if v_lat[i] < v_top - 0.01 { v_lat[i] } else { ctx.corner_limit(i, v_ceil) }).collect();
    ctx.backward(&mut v_open, 0..2 * n);
    ctx.backward(&mut v_open, 0..2 * n);
    let mut v = v_limit.clone();
    for _ in 0..2 {
        ctx.forward(&mut v, 0..2 * n);
        ctx.backward(&mut v, 0..2 * n);
    }
    let lap_s = lap_time(&geometry.seg, &v);
    SpeedPlan { v, v_limit, v_open, lap_s, geometry }
}

/// The speeds the corners and braking zones of the path `geometry` leave a car on `limits`: [`SpeedPlan::v_open`] alone.
#[must_use]
pub fn open_speeds(t: &AiTrack, limits: &CarLimits, geometry: &PathGeometry) -> Vec<f64> {
    let mut g = RoadGravity::default();
    g.read(t, &geometry.kappa, 0..t.n);
    let ctx = PlanCtx { t, l: limits, kappa: &geometry.kappa, seg: &geometry.seg, g: &g };
    let v_ceil = OPEN_TOP_SHARE * limits.top_speed_ms();
    let mut v: Vec<f64> = (0..t.n).map(|i| ctx.corner_limit(i, v_ceil)).collect();
    ctx.backward(&mut v, 0..2 * t.n);
    ctx.backward(&mut v, 0..2 * t.n);
    v
}

/// The time (s) round the lap at `v`, its steps `seg` long.
fn lap_time(seg: &[f64], v: &[f64]) -> f64 {
    let n = seg.len();
    let mut lap_s = 0.0;
    for i in 0..n {
        lap_s += seg[i] / js::max(1.0, 0.5 * (v[i] + v[(i + 1) % n]));
    }
    lap_s
}

/// `AiDrivePlan`: what an AI car is asked to drive, per AI grid point.
#[derive(Clone, Debug, PartialEq)]
pub struct DrivePlan {
    /// Lateral offset (m, + right).
    pub n: Vec<f64>,
    /// The speed the car may carry (the cornering and braking limit, m/s).
    pub v: Vec<f64>,
    /// `v` with no top speed in it (a car in a tow runs past its top speed and brakes from there on this).
    pub v_open: Vec<f64>,
    /// The full plan's speeds, traction included.
    pub v_expected: Vec<f64>,
    /// Path curvature (1/m, + right) and dn/ds.
    pub kappa: Vec<f64>,
    pub dnds: Vec<f64>,
    pub limits: CarLimits,
    pub lap_s: f64,
    /// The grid it is on (the track's `ds` and `length_m`).
    pub ds: f64,
    pub length_m: f64,
}

impl DrivePlan {
    /// `makeDrivePlan`: the line `offsets` (one per grid point of `t`) and its speeds on `limits`.
    ///
    /// # Panics
    /// When `offsets` is not one per grid point.
    #[must_use]
    pub fn new(t: &AiTrack, offsets: &[f64], limits: CarLimits) -> Self {
        assert_eq!(offsets.len(), t.n, "one offset per grid point");
        let n = t.n;
        let dnds = (0..n).map(|i| (offsets[(i + 1) % n] - offsets[(i + n - 1) % n]) / (2.0 * t.ds)).collect();
        let plan = plan_speeds(t, &limits, path_geometry(t, offsets));
        Self {
            n: offsets.to_vec(),
            v: plan.v_limit,
            v_open: plan.v_open,
            v_expected: plan.v,
            kappa: plan.geometry.kappa,
            dnds,
            limits,
            lap_s: plan.lap_s,
            ds: t.ds,
            length_m: t.length_m,
        }
    }
}

/// [`DrivePlan::new`] for the line of a plan already made, on other limits, a little at a time, so a race that plans
/// again as it rains never waits for it. The plan comes out the same to the bit.
#[derive(Clone, Debug)]
pub struct PlanWork {
    /// The plan whose line it is.
    pub(crate) line: Arc<DrivePlan>,
    limits: CarLimits,
    v_top: f64,
    seg: Vec<f64>,
    g: RoadGravity,
    v_lat: Vec<f64>,
    v_limit: Vec<f64>,
    v_open: Vec<f64>,
    v: Vec<f64>,
    /// Where it is: which part ([`Self::go_on`]), and how far through it.
    part: u8,
    at: usize,
}

impl PlanWork {
    #[must_use]
    pub fn new(line: &Arc<DrivePlan>, limits: CarLimits) -> Self {
        let empty = Vec::new;
        let (seg, v_lat, v_limit, v_open, v) = (empty(), empty(), empty(), empty(), empty());
        Self { line: Arc::clone(line), limits, v_top: limits.top_speed_ms(), seg, g: RoadGravity::default(), v_lat, v_limit, v_open, v, part: 0, at: 0 }
    }

    /// Goes on with it for about `readings` of the car's limits (1000 are some 0.05 ms on a laptop); the plan, once it is
    /// done. `t` is the track its line is on.
    pub fn go_on(&mut self, t: &AiTrack, mut readings: usize) -> Option<DrivePlan> {
        let Self { line, limits, v_top, seg, g, v_lat, v_limit, v_open, v, part, at } = self;
        let (n, v_top) = (t.n, *v_top);
        while *part < 11 {
            if readings == 0 {
                return None;
            }
            let (len, each) = match *part {
                0 => (n, 4),
                1 | 4 => (n, 30),
                _ => (2 * n, 2),
            };
            let now = *at..len.min(*at + (readings / each).max(1));
            readings = readings.saturating_sub(now.len() * each);
            *at = now.end;
            if *part == 0 {
                let p = |i: usize| (t.x[i] + t.rx[i] * line.n[i], t.z[i] + t.rz[i] * line.n[i]);
                seg.extend(now.clone().map(|i| {
                    let (a, b) = (p(i), p((i + 1) % n));
                    js::hypot(b.0 - a.0, b.1 - a.1)
                }));
                g.read(t, &line.kappa, now);
            } else {
                let ctx = PlanCtx { t, l: limits, kappa: &line.kappa, seg, g };
                match *part {
                    1 => v_lat.extend(now.map(|i| ctx.corner_limit(i, v_top))),
                    2 | 3 => ctx.backward(v_limit, now),
                    4 => v_open.extend(now.map(|i| if v_lat[i] < v_top - 0.01 { v_lat[i] } else { ctx.corner_limit(i, OPEN_TOP_SHARE * v_top) })),
                    5 | 6 => ctx.backward(v_open, now),
                    7 | 9 => ctx.forward(v, now),
                    _ => ctx.backward(v, now),
                }
            }
            if *at == len {
                (*part, *at) = (*part + 1, 0);
                match *part {
                    2 => v_limit.clone_from(v_lat),
                    7 => v.clone_from(v_limit),
                    _ => {}
                }
            }
        }
        Some(DrivePlan {
            n: line.n.clone(),
            v: core::mem::take(v_limit),
            v_open: core::mem::take(v_open),
            lap_s: lap_time(seg, v),
            v_expected: core::mem::take(v),
            kappa: line.kappa.clone(),
            dnds: line.dnds.clone(),
            limits: *limits,
            ds: line.ds,
            length_m: line.length_m,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spline::CenterlineSample;

    #[test]
    fn the_friction_ellipse_is_the_same_to_the_bit_as_its_powers() {
        for k in 0..200_000 {
            let used = f64::from(k) * 7.3e-5 + 1e-7;
            let r = js::min(1.0, used / 14.2);
            assert_eq!(long_share(-used, 14.2).to_bits(), js::pow(js::max(0.0, 1.0 - js::pow(r, 2.0)), 0.5).to_bits(), "{used}");
        }
    }

    #[test]
    fn limits_read_the_tables() {
        let l = CarLimits::new(&GGV_AMG_GT3, 1.0);
        assert!((l.lateral(15.0, G) - 1.63 * G).abs() < 1e-12);
        assert!((l.lateral(40.0, G) - 0.5 * (1.803 + 1.937) * G).abs() < 1e-12);
        // Past 85 m/s the traction row runs on downhill: the GT3 tops out between 75 and 85 m/s
        let top = l.top_speed_ms();
        assert!(top > 75.0 && top < 85.0, "{top}");
        // A crest costs the full loss; a compression gives the table's share
        assert!(l.lateral(30.0, G - 2.0) < l.lateral(30.0, G));
        let f1 = CarLimits::new(&GGV_LC26, 1.0);
        assert!((f1.lateral(30.0, G + 2.0) - f1.lateral(30.0, G) - 1.799 * 2.0 * 0.15).abs() < 1e-9);
    }

    #[test]
    fn the_engine_pulls_with_all_it_has_while_the_tyres_hold_it() {
        let v3 = CarLimits::new(&GGV_AMG_GT3, 0.97);
        let v4 = v3.with_full_pull_out(true);
        for k in 0..=20 {
            let share = f64::from(k) / 20.0;
            for v in [10.0, 25.0, 40.0, 55.0, 70.0] {
                let (pull, out) = (v4.traction(v), v4.drive_out(v, share));
                assert_eq!(v3.drive_out(v, share).to_bits(), (pull * share).to_bits());
                assert!(out <= pull, "{v} m/s, {share}: {out} of {pull}");
            }
        }
        // Fast, the engine is the limit until the corner takes nearly all of the grip; slow, the tyres are
        assert_eq!(v4.drive_out(50.0, 0.6).to_bits(), v4.traction(50.0).to_bits());
        assert!(v4.drive_out(50.0, 0.05) < v4.traction(50.0));
        assert!(v4.drive_out(10.0, 0.6) < v4.traction(10.0));
        assert!(v4.drive_out(50.0, 0.0).abs() < 1e-12);
    }

    #[test]
    #[allow(clippy::cast_precision_loss)]
    fn an_oval_brakes_before_its_bends() {
        // A 1 km stadium: two 200 m straights, two 100 m-radius half circles, driven on the centreline
        let r = 100.0;
        let straight = 200.0;
        let len = 2.0 * straight + 2.0 * core::f64::consts::PI * r;
        let m = 1000;
        let samples: Vec<CenterlineSample> = (0..m)
            .map(|i| {
                let s = len * i as f64 / m as f64;
                let half = core::f64::consts::PI * r;
                let (x, z) = if s < straight {
                    (0.0, s)
                } else if s < straight + half {
                    let a = (s - straight) / r;
                    (r - r * det64::cos(a), straight + r * det64::sin(a))
                } else if s < 2.0 * straight + half {
                    (2.0 * r, straight - (s - straight - half))
                } else {
                    let a = (s - 2.0 * straight - half) / r;
                    (r + r * det64::cos(a), -r * det64::sin(a))
                };
                CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
            })
            .collect();
        let t = AiTrack::from_centerline(&samples, len).unwrap();
        let limits = CarLimits::new(&GGV_AMG_GT3, 0.97);
        let plan = DrivePlan::new(&t, &vec![0.0; t.n], limits);
        let mid_bend = sample(&plan.v, &t, straight + 0.5 * core::f64::consts::PI * r);
        let mid_straight = sample(&plan.v, &t, 0.5 * straight);
        // A 100 m bend at ≈ 1.75 g: about 41 m/s; the straight carries more, and the expected lap is slower than the limit
        assert!(mid_bend > 36.0 && mid_bend < 46.0, "{mid_bend}");
        assert!(mid_straight > mid_bend + 3.0, "{mid_straight}");
        assert!(plan.lap_s > len / 80.0 && plan.lap_s < len / 30.0, "{}", plan.lap_s);
        for i in 0..t.n {
            assert!(plan.v_expected[i] <= plan.v[i] + 1e-9 && plan.v[i] <= plan.v_open[i] + 1e-9);
        }
        // With the engine's whole pull out of the bends the lap is quicker, on the same speeds in and through them
        let pulled = DrivePlan::new(&t, &vec![0.0; t.n], limits.with_full_pull_out(true));
        assert!(pulled.lap_s < plan.lap_s - 0.02, "{} against {}", pulled.lap_s, plan.lap_s);
        assert_eq!((&pulled.v, &pulled.v_open), (&plan.v, &plan.v_open));
    }

    #[test]
    fn a_plan_is_slower_where_the_track_holds_it_back() {
        // A 100 m ring, a quarter of it held to 0.7 of the grip
        let samples: Vec<CenterlineSample> = (0..400)
            .map(|i| {
                let a = core::f64::consts::TAU * f64::from(i) / 400.0;
                CenterlineSample { x: 100.0 * det64::cos(a), y: 0.0, z: 100.0 * det64::sin(a), width: 12.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
            })
            .collect();
        let free = AiTrack::from_centerline(&samples, core::f64::consts::TAU * 100.0).unwrap();
        let mut held = free.clone();
        let (from, to) = (free.n / 4, free.n / 2);
        held.plan_grip[from..to].fill(0.7);
        let line = vec![0.0; free.n];
        let limits = CarLimits::new(&GGV_AMG_GT3, 0.97);
        let (a, b) = (DrivePlan::new(&free, &line, limits), DrivePlan::new(&held, &line, limits));
        // What the held cornering allows, v² for v²: the table's own rise with speed takes it a little below 0.7
        let mid = usize::midpoint(from, to);
        let share = b.v[mid] * b.v[mid] / (a.v[mid] * a.v[mid]);
        assert!((0.62..=0.7 + 1e-9).contains(&share), "{share}");
        // It brakes for the stretch before it, and takes the far side of the ring as it was
        assert!(b.v[from - 3] < a.v[from - 3] - 1.0, "{} against {}", b.v[from - 3], a.v[from - 3]);
        assert_eq!(b.v[free.n * 7 / 8].to_bits(), a.v[free.n * 7 / 8].to_bits());
        assert!(b.lap_s > a.lap_s);
    }

    #[test]
    fn a_plan_made_a_little_at_a_time_is_the_same_to_the_bit() {
        // A lumpy, banked ring with a dip: every part of the plan has something to do
        #[allow(clippy::cast_precision_loss)]
        let samples: Vec<CenterlineSample> = (0..700)
            .map(|i| {
                let a = core::f64::consts::TAU * f64::from(i) / 700.0;
                let r = 220.0 + 90.0 * det64::cos(3.0 * a) + 25.0 * det64::sin(7.0 * a);
                CenterlineSample { x: r * det64::cos(a), y: 6.0 * det64::sin(2.0 * a), z: r * det64::sin(a), width: 12.0, bank_rad: 0.05 * det64::sin(5.0 * a), kerb_l: false, kerb_r: false }
            })
            .collect();
        let len = 1900.0;
        let t = AiTrack::from_centerline(&samples, len).unwrap();
        #[allow(clippy::cast_precision_loss)]
        let line: Vec<f64> = (0..t.n).map(|i| 2.0 * det64::sin(i as f64 * 0.05)).collect();
        let dry = Arc::new(DrivePlan::new(&t, &line, CarLimits::new(&GGV_AMG_GT3, 1.08)));
        let limits = CarLimits::new(&GGV_AMG_GT3, 0.71);
        let whole = DrivePlan::new(&t, &line, limits);
        for readings in [1, 37, 1000, usize::MAX] {
            let mut work = PlanWork::new(&dry, limits);
            let mut goes = 0;
            let made = loop {
                goes += 1;
                if let Some(plan) = work.go_on(&t, readings) {
                    break plan;
                }
            };
            assert_eq!(made, whole, "{readings} readings at a time");
            // 4 a point for the road, 30 for each corner limit, 2 for each step of eight passes twice round
            assert!(readings != 1000 || (96 * t.n / 1000..=96 * t.n / 1000 + 11).contains(&goes), "{readings} readings at a time took {goes} goes");
        }
    }

    fn sample(a: &[f64], t: &AiTrack, s: f64) -> f64 {
        crate::spline::sample_grid(a, s, t.ds)
    }
}
