//! V4 aerodynamics: a four-dimensional map over front ride height, rear ride height, yaw and roll, read by
//! quadrilinear interpolation between its 16 surrounding knots.
//!
//! The map is sampled once, when the car is built, from the car's own aero data: every element's angle-of-attack
//! and ground-height tables (the angle moving with the rake the two ride heights make), its yaw table, the floor's
//! loss to roll, the bodywork lift and drag, and the side force a yawed body makes with its weathercock moment. Each
//! knot keeps the closed-flap values and what opening the front and the rear flaps adds (the 2026 Z and X modes),
//! so the flap blend is applied at run time; wake, damage and the cooling openings stay outside the map, as they
//! change on their own clocks.
//!
//! **Floor stall.** A floor element whose ground-height table peaks above its lowest knot already stalls in its
//! own table: its stall height `rh_stall_m` is that peak, and below it the downforce falls as the table says. A
//! floor whose table only rises as it nears the road has no stall in its data; for it the map synthesises one at
//! [`STALL_SYNTH_M`], the downforce falling smoothly to [`STALL_KEEP`] of its value over [`STALL_WIDTH_M`] below
//! (the venturi throat choking as the flow separates). A floor element whose table is flat has no ground effect, so
//! no throat to choke, and gets none: such entries carry bodywork lift or downforce that does not change with height,
//! and a stall synthesised on one that lifts would add downforce as the car nears the road. `floor_stall_fraction` is
//! the share of the floors' unstalled downforce lost at a knot.
//!
//! **Wing trim.** The setup turns every front-wing element and every rear-wing element by a trim (°): the aero
//! package's angle plus the wing clicks × the car's click size ([`V4AeroState::trim_deg`]; [`WING_CLICK_DEG`] for a
//! car given none). [`AeroMap4D::set_trim_deg`] resamples the map in place (no allocation).

use alloc::boxed::Box;
use alloc::sync::Arc;
use alloc::vec;
use alloc::vec::Vec;

use lc_math::det64;

use crate::aero_road_frame::resolve_aero_side_force_params;
use crate::aero_wake::evaluate_roll_aero_factor;
use crate::config::{CarPhysicsConfig, HeightRef, WingName};
use crate::js;
use crate::lut::Lut;
use crate::vehicle::helpers::smoothstep;

/// Knots along each ride-height axis.
pub const RH_KNOTS: usize = 21;
/// Knots along the yaw axis.
pub const YAW_KNOTS: usize = 7;
/// Knots along the roll axis.
pub const ROLL_KNOTS: usize = 5;
/// The lowest ride height the map covers (m): below the road, as the plank wears or rides a kerb.
pub const RH_MIN_M: f64 = -0.01;
/// The ride height the map covers above each axle's static height (m), and its least top.
pub const RH_ABOVE_STATIC_M: f64 = 0.09;
pub const RH_MIN_TOP_M: f64 = 0.14;
/// Yaw covered either side (rad): 15°.
pub const YAW_MAX_RAD: f64 = 15.0 * core::f64::consts::PI / 180.0;
/// Roll covered either side (rad).
pub const ROLL_MAX_RAD: f64 = 0.12;
/// A wing click (°): front wing, rear wing.
pub const WING_CLICK_DEG: [f64; 2] = [0.5, 1.0];
/// The synthesised stall of a floor whose table has none: its height (m), the band it collapses over (m), and the
/// share of its downforce left once stalled.
pub const STALL_SYNTH_M: f64 = 0.012;
pub const STALL_WIDTH_M: f64 = 0.008;
pub const STALL_KEEP: f64 = 0.45;

const RAD2DEG: f64 = 180.0 / core::f64::consts::PI;

/// Values a knot keeps (f32, as the map is large).
const OUT_CL_F: usize = 0;
const OUT_CL_R: usize = 1;
const OUT_CD: usize = 2;
const OUT_CD_Y: usize = 3;
const OUT_CY: usize = 4;
const OUT_CM: usize = 5;
const OUT_STALL: usize = 6;
/// The front flap opened: Δ front, Δ rear downforce area, Δ drag area; then the rear flap's.
const OUT_FRONT_FLAP: usize = 7;
const OUT_REAR_FLAP: usize = 10;
const N_OUT: usize = 13;

/// One read of the map (m² except where noted; downforce areas positive down).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AeroSample4D {
    pub cl_a_front: f64,
    pub cl_a_rear: f64,
    pub cd_a: f64,
    /// Σ drag area × its height (m³): the drag's centre is `cd_a_y / cd_a`.
    pub cd_a_y: f64,
    /// Side force area (+ toward the body's +x), and its yaw moment area about the centre of gravity (m³).
    pub cy_a_side: f64,
    pub cm_yaw_a: f64,
    /// Share of the floors' unstalled downforce lost to stall, 0..1.
    pub floor_stall_fraction: f64,
    /// What opening the front flap adds: front and rear downforce area, drag area.
    pub front_flap: [f64; 3],
    /// What opening the rear flap adds.
    pub rear_flap: [f64; 3],
}

/// A uniform axis.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Axis {
    pub lo: f64,
    pub step: f64,
    pub n: usize,
}

impl Axis {
    fn new(lo: f64, hi: f64, n: usize) -> Self {
        #[allow(clippy::cast_precision_loss)]
        let step = (hi - lo) / (n - 1) as f64;
        Self { lo, step, n }
    }

    /// The knot `i`.
    #[must_use]
    pub fn at(&self, i: usize) -> f64 {
        #[allow(clippy::cast_precision_loss)]
        let fi = i as f64;
        self.lo + self.step * fi
    }

    /// The cell below `x` and the fraction across it (`x` clamped to the axis).
    #[inline]
    fn locate(&self, x: f64) -> (usize, f64) {
        #[allow(clippy::cast_precision_loss)]
        let top = (self.n - 1) as f64;
        let t = js::min(top, js::max(0.0, js::finite_or((x - self.lo) / self.step, 0.0)));
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let i = (t as usize).min(self.n - 2);
        #[allow(clippy::cast_precision_loss)]
        let f = t - i as f64;
        (i, f)
    }
}

/// One element's tables, kept for resampling.
#[derive(Clone, Debug, PartialEq)]
struct ElementV4 {
    name: WingName,
    height_ref: HeightRef,
    area: f64,
    position_z: f64,
    angle_deg: f64,
    drag_y: f64,
    aoa_cl: Lut,
    aoa_cd: Lut,
    gh_cl: Lut,
    gh_cd: Lut,
    yaw_cl: Option<Lut>,
    yaw_cd: Option<Lut>,
    /// The flap's multipliers on CL and CD, when it has one.
    drs: Option<(f64, f64)>,
    /// A floor's stall height (m), and whether the map synthesises its collapse.
    rh_stall_m: f64,
    synth_stall: bool,
}

/// The car's 4D aero map.
#[derive(Clone, Debug, PartialEq)]
pub struct AeroMap4D {
    pub rh_front: Axis,
    pub rh_rear: Axis,
    pub yaw: Axis,
    pub roll: Axis,
    nodes: Box<[[f32; N_OUT]]>,
    elements: Vec<ElementV4>,
    /// The front and rear wings' trim the map was sampled at (°).
    trim_deg: [f64; 2],
    /// The static ride heights (front, rear) the map was sampled for (m).
    targets: [f64; 2],
    wheelbase_m: f64,
    cg_to_rear_m: f64,
    static_rake_deg: f64,
    body_front_cl_a: f64,
    body_rear_cl_a: f64,
    body_cd_a: f64,
    body_drag_y: f64,
    side_slope_area: f64,
    side_pos_z: f64,
}

fn lut(points: &[[f64; 2]]) -> Lut {
    Lut::new(points).expect("a config table is a valid Lut")
}

/// The knot where a ground-height table peaks (its first, if several): `(x, rises_to_the_road)`, the second true
/// when the peak is the lowest knot of a table that is not flat (the table only rises as it nears the road).
fn table_peak(points: &[[f64; 2]]) -> (f64, bool) {
    let mut best = 0;
    for (i, p) in points.iter().enumerate() {
        if p[1] > points[best][1] {
            best = i;
        }
    }
    let rises = best == 0 && points.iter().any(|p| p[1] < points[0][1]);
    (points.get(best).map_or(0.0, |p| p[0]), rises)
}

impl AeroMap4D {
    /// Samples the map from the car's aero data, its wings untrimmed. Allocates (once, when the car is built).
    ///
    /// # Panics
    /// If a table of the config is not a valid LUT (the V3 car would not build either).
    #[must_use]
    pub fn from_config(cfg: &CarPhysicsConfig) -> Self {
        let aero = &cfg.aero;
        let ch = &cfg.chassis;
        let wheelbase_m = ch.wheelbase;
        let cg_to_rear_m = ch.wheelbase * ch.front_weight_fraction;
        let static_rake_deg = det64::asin((aero.rear_target_height - aero.front_target_height) / wheelbase_m) * RAD2DEG;
        let body_drag_y = aero.drag_centre_y.unwrap_or(0.0);
        let elements = aero
            .wings
            .iter()
            .map(|w| {
                let (peak, lowest) = table_peak(&w.lut_gh_cl_mult);
                let floor = w.name == WingName::VenturiFloor;
                ElementV4 {
                    name: w.name,
                    height_ref: w.height_ref,
                    area: w.area,
                    position_z: w.position_z,
                    angle_deg: w.angle_deg,
                    drag_y: w.drag_y.unwrap_or(body_drag_y),
                    aoa_cl: lut(&w.lut_aoa_cl),
                    aoa_cd: lut(&w.lut_aoa_cd),
                    gh_cl: lut(&w.lut_gh_cl_mult),
                    gh_cd: lut(&w.lut_gh_cd_mult),
                    yaw_cl: w.lut_yaw_cl_mult.as_deref().map(lut),
                    yaw_cd: w.lut_yaw_cd_mult.as_deref().map(lut),
                    drs: w.drs.as_ref().map(|d| (d.cl_mult, d.cd_mult)),
                    rh_stall_m: if floor && lowest { STALL_SYNTH_M } else { peak },
                    synth_stall: floor && lowest,
                }
            })
            .collect();
        let side = resolve_aero_side_force_params(aero, ch);
        let rh_front = Axis::new(RH_MIN_M, js::max(RH_MIN_TOP_M, aero.front_target_height + RH_ABOVE_STATIC_M), RH_KNOTS);
        let rh_rear = Axis::new(RH_MIN_M, js::max(RH_MIN_TOP_M, aero.rear_target_height + RH_ABOVE_STATIC_M), RH_KNOTS);
        let mut map = Self {
            rh_front,
            rh_rear,
            yaw: Axis::new(-YAW_MAX_RAD, YAW_MAX_RAD, YAW_KNOTS),
            roll: Axis::new(-ROLL_MAX_RAD, ROLL_MAX_RAD, ROLL_KNOTS),
            nodes: vec![[0.0f32; N_OUT]; RH_KNOTS * RH_KNOTS * YAW_KNOTS * ROLL_KNOTS].into_boxed_slice(),
            elements,
            trim_deg: [0.0; 2],
            targets: [aero.front_target_height, aero.rear_target_height],
            wheelbase_m,
            cg_to_rear_m,
            static_rake_deg,
            body_front_cl_a: aero.front_lift,
            body_rear_cl_a: aero.rear_lift,
            body_cd_a: aero.drag,
            body_drag_y,
            side_slope_area: side.slope_area,
            side_pos_z: side.pos_z,
        };
        map.resample();
        map
    }

    /// Resamples the map in place for new static ride heights (a setup's), when they differ from those it was
    /// sampled for: the static rake and both ride-height axes move with them. No allocation.
    /// Whether [`Self::retarget`] to these heights would resample the map.
    #[must_use]
    #[allow(clippy::float_cmp)]
    pub fn retargets(&self, front_target_m: f64, rear_target_m: f64) -> bool {
        front_target_m != self.targets[0] || rear_target_m != self.targets[1]
    }

    /// Whether [`Self::set_trim_deg`] to this trim would resample the map.
    #[must_use]
    #[allow(clippy::float_cmp)]
    pub fn retrims(&self, trim_deg: [f64; 2]) -> bool {
        [js::finite_or(trim_deg[0], 0.0), js::finite_or(trim_deg[1], 0.0)] != self.trim_deg
    }

    pub fn retarget(&mut self, front_target_m: f64, rear_target_m: f64) {
        #[allow(clippy::float_cmp)]
        if front_target_m == self.targets[0] && rear_target_m == self.targets[1] {
            return;
        }
        self.targets = [front_target_m, rear_target_m];
        self.static_rake_deg = det64::asin((rear_target_m - front_target_m) / self.wheelbase_m) * RAD2DEG;
        self.rh_front = Axis::new(RH_MIN_M, js::max(RH_MIN_TOP_M, front_target_m + RH_ABOVE_STATIC_M), RH_KNOTS);
        self.rh_rear = Axis::new(RH_MIN_M, js::max(RH_MIN_TOP_M, rear_target_m + RH_ABOVE_STATIC_M), RH_KNOTS);
        self.resample();
    }

    /// The front and rear wings' trim the map was sampled at (°).
    #[must_use]
    pub const fn trim_deg(&self) -> [f64; 2] {
        self.trim_deg
    }

    /// The floors' stall heights (m), in element order (`None` for a wing), and whether each is synthesised.
    pub fn floor_stall_heights(&self) -> impl Iterator<Item = (f64, bool)> + '_ {
        self.elements.iter().filter(|e| e.name == WingName::VenturiFloor).map(|e| (e.rh_stall_m, e.synth_stall))
    }

    /// Resamples the map at a new wing trim (°, front, rear); nothing happens when it is the map's already. No
    /// allocation.
    pub fn set_trim_deg(&mut self, trim_deg: [f64; 2]) {
        let c = [js::finite_or(trim_deg[0], 0.0), js::finite_or(trim_deg[1], 0.0)];
        #[allow(clippy::float_cmp)]
        if c == self.trim_deg {
            return;
        }
        self.trim_deg = c;
        self.resample();
    }

    #[inline]
    fn index(iy: usize, ir: usize, jf: usize, jr: usize) -> usize {
        ((jf * RH_KNOTS + jr) * YAW_KNOTS + iy) * ROLL_KNOTS + ir
    }

    fn resample(&mut self) {
        for jf in 0..RH_KNOTS {
            for jr in 0..RH_KNOTS {
                for iy in 0..YAW_KNOTS {
                    for ir in 0..ROLL_KNOTS {
                        let s = self.evaluate_exact(self.rh_front.at(jf), self.rh_rear.at(jr), self.yaw.at(iy), self.roll.at(ir));
                        let mut out = [0.0f32; N_OUT];
                        let vals = [
                            s.cl_a_front,
                            s.cl_a_rear,
                            s.cd_a,
                            s.cd_a_y,
                            s.cy_a_side,
                            s.cm_yaw_a,
                            s.floor_stall_fraction,
                            s.front_flap[0],
                            s.front_flap[1],
                            s.front_flap[2],
                            s.rear_flap[0],
                            s.rear_flap[1],
                            s.rear_flap[2],
                        ];
                        for k in 0..N_OUT {
                            #[allow(clippy::cast_possible_truncation)]
                            let v = vals[k] as f32;
                            out[k] = v;
                        }
                        self.nodes[Self::index(iy, ir, jf, jr)] = out;
                    }
                }
            }
        }
    }

    /// The car's aero at one point, straight from its tables (what a knot keeps).
    #[must_use]
    pub fn evaluate_exact(&self, rh_f: f64, rh_r: f64, yaw_rad: f64, roll_rad: f64) -> AeroSample4D {
        let l = self.wheelbase_m;
        let b = self.cg_to_rear_m;
        let h_mean = 0.5 * (rh_f + rh_r);
        let rake_deg = det64::atan2(rh_r - rh_f, l) * RAD2DEG;
        let pitch_delta = rake_deg - self.static_rake_deg;
        let roll_mult = evaluate_roll_aero_factor(roll_rad);
        let yaw_deg = yaw_rad.abs() * RAD2DEG;
        let mut s = AeroSample4D {
            cl_a_front: self.body_front_cl_a,
            cl_a_rear: self.body_rear_cl_a,
            cd_a: self.body_cd_a,
            cd_a_y: self.body_cd_a * self.body_drag_y,
            ..AeroSample4D::default()
        };
        let mut floor_kept = 0.0;
        let mut floor_full = 0.0;
        for e in &self.elements {
            let rh = match e.height_ref {
                HeightRef::Front => rh_f,
                HeightRef::Rear => rh_r,
                HeightRef::Mean => h_mean,
            };
            let floor = e.name == WingName::VenturiFloor;
            let click = match e.name {
                WingName::FrontWing => self.trim_deg[0],
                WingName::RearWing => self.trim_deg[1],
                WingName::VenturiFloor => 0.0,
            };
            let aoa = if floor { rake_deg } else { e.angle_deg + click + pitch_delta };
            let aoa_cl = e.aoa_cl.evaluate(aoa);
            let mut cl = aoa_cl * e.gh_cl.evaluate(rh);
            let mut cd = e.aoa_cd.evaluate(aoa) * e.gh_cd.evaluate(rh);
            if floor {
                cl *= roll_mult;
                // The floor's stall: its own table's fall below its peak, or the synthesised collapse
                let unstalled = if e.synth_stall || rh >= e.rh_stall_m { cl } else { aoa_cl * roll_mult * e.gh_cl.evaluate(e.rh_stall_m) };
                if e.synth_stall {
                    cl *= STALL_KEEP + (1.0 - STALL_KEEP) * smoothstep(rh, e.rh_stall_m - STALL_WIDTH_M, e.rh_stall_m);
                }
                floor_full += (e.area * unstalled).abs();
                floor_kept += (e.area * cl).abs();
            }
            if let Some(y) = &e.yaw_cl {
                cl *= y.evaluate(yaw_deg);
            }
            if let Some(y) = &e.yaw_cd {
                cd *= y.evaluate(yaw_deg);
            }
            let share = (e.position_z + b) / l;
            let cl_a = cl * e.area;
            let cd_a = cd * e.area;
            s.cl_a_front += cl_a * share;
            s.cl_a_rear += cl_a * (1.0 - share);
            s.cd_a += cd_a;
            s.cd_a_y += cd_a * e.drag_y;
            if let Some((cl_mult, cd_mult)) = e.drs {
                let d = [cl_a * (cl_mult - 1.0) * share, cl_a * (cl_mult - 1.0) * (1.0 - share), cd_a * (cd_mult - 1.0)];
                let flap = if e.name == WingName::FrontWing { &mut s.front_flap } else { &mut s.rear_flap };
                for k in 0..3 {
                    flap[k] += d[k];
                }
            }
        }
        s.floor_stall_fraction = if floor_full > 0.0 { js::min(1.0, js::max(0.0, 1.0 - floor_kept / floor_full)) } else { 0.0 };
        s.cy_a_side = -self.side_slope_area * det64::sin(yaw_rad);
        s.cm_yaw_a = s.cy_a_side * self.side_pos_z;
        s
    }

    /// Quadrilinear read of the map: the 16 knots round the point, each weighted by the product of its four
    /// fractions. Outside the map the point is clamped to its edge.
    #[must_use]
    pub fn sample(&self, rh_f: f64, rh_r: f64, yaw_rad: f64, roll_rad: f64) -> AeroSample4D {
        let (jf, ff) = self.rh_front.locate(rh_f);
        let (jr, fr) = self.rh_rear.locate(rh_r);
        let (iy, fy) = self.yaw.locate(yaw_rad);
        let (ir, fo) = self.roll.locate(roll_rad);
        let wf = [1.0 - ff, ff];
        let wr = [1.0 - fr, fr];
        let wy = [1.0 - fy, fy];
        let wo = [1.0 - fo, fo];
        let mut acc = [0.0f64; N_OUT];
        for c in 0..16usize {
            let (a, bb, cc, d) = (c >> 3 & 1, c >> 2 & 1, c >> 1 & 1, c & 1);
            let w = wf[a] * wr[bb] * wy[cc] * wo[d];
            let node = &self.nodes[Self::index(iy + cc, ir + d, jf + a, jr + bb)];
            for k in 0..N_OUT {
                acc[k] += w * f64::from(node[k]);
            }
        }
        AeroSample4D {
            cl_a_front: acc[OUT_CL_F],
            cl_a_rear: acc[OUT_CL_R],
            cd_a: acc[OUT_CD],
            cd_a_y: acc[OUT_CD_Y],
            cy_a_side: acc[OUT_CY],
            cm_yaw_a: acc[OUT_CM],
            floor_stall_fraction: acc[OUT_STALL],
            front_flap: [acc[OUT_FRONT_FLAP], acc[OUT_FRONT_FLAP + 1], acc[OUT_FRONT_FLAP + 2]],
            rear_flap: [acc[OUT_REAR_FLAP], acc[OUT_REAR_FLAP + 1], acc[OUT_REAR_FLAP + 2]],
        }
    }
}

/// The V4 aero's own state on a car.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct V4AeroState {
    /// The map, built the first time the car runs V4 aero. Shared, copied on write: a world's clone (a flashback
    /// snapshot) does not copy its 0.8 MB; only a new trim or new static ride heights resample it.
    pub map: Option<Arc<AeroMap4D>>,
    /// Wing clicks asked for (front, rear).
    pub clicks: [f64; 2],
    /// The car's own click size (°, front, rear: its garage's `WING_CLICK_DEG`); `None`, [`WING_CLICK_DEG`].
    pub click_deg: Option<[f64; 2]>,
    /// The aero package's wing angles (°, front, rear: the profile's `aeroPackagesDeg` of the preset on).
    pub package_deg: [f64; 2],
    /// Lagged front and rear downforce areas, drag area and drag moment area, and whether they have started.
    pub lag: [f64; 4],
    pub lag_started: bool,
    /// The rear ride height last sub-step (m), for the diffuser's speed.
    pub rh_rear_prev: f64,
    pub rh_rear_valid: bool,
    /// Telemetry: the floors' stall share and the diffuser's vertical speed (m/s, + rising).
    pub floor_stall_fraction: f64,
    pub diffuser_vel_ms: f64,
    /// The side force (N) and its yaw moment (N·m) last applied.
    pub side_n: f64,
    pub yaw_moment_nm: f64,
}

impl V4AeroState {
    /// The wings' trim (°, front, rear): the package's angles plus the clicks × the click size (the TS's `aeroPreset`
    /// setter: `aeroPackagesDeg[preset] + clicks × WING_CLICK_DEG[car]`).
    #[must_use]
    pub fn trim_deg(&self) -> [f64; 2] {
        let click = self.click_deg.unwrap_or(WING_CLICK_DEG);
        [self.package_deg[0] + self.clicks[0] * click[0], self.package_deg[1] + self.clicks[1] * click[1]]
    }

    /// Forgets the lag and the diffuser's last height (a reset), keeping the map and the trim.
    pub fn clear_dynamic(&mut self) {
        self.lag = [0.0; 4];
        self.lag_started = false;
        self.rh_rear_valid = false;
        self.floor_stall_fraction = 0.0;
        self.diffuser_vel_ms = 0.0;
        self.side_n = 0.0;
        self.yaw_moment_nm = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knots_are_exact_and_cells_continuous() {
        let cfg = CarPhysicsConfig::lc26_tuned();
        let m = AeroMap4D::from_config(&cfg);
        let (f, r, y, o) = (m.rh_front.at(4), m.rh_rear.at(9), m.yaw.at(2), m.roll.at(1));
        let a = m.sample(f, r, y, o);
        let e = m.evaluate_exact(f, r, y, o);
        assert!((a.cl_a_front - e.cl_a_front).abs() < 1e-5 && (a.cd_a - e.cd_a).abs() < 1e-5, "{a:?} {e:?}");
        // Either side of a knot the read agrees to the knot
        let eps = 1e-9;
        let lo = m.sample(f - eps, r, y, o);
        let hi = m.sample(f + eps, r, y, o);
        assert!((lo.cl_a_front - hi.cl_a_front).abs() < 1e-6);
    }

    #[test]
    fn only_a_floor_table_rising_to_the_road_gets_a_synthesised_stall() {
        assert_eq!(table_peak(&[[0.0, 1.3], [0.02, 1.1], [0.05, 1.0]]), (0.0, true));
        assert_eq!(table_peak(&[[0.0, 0.0], [0.005, 1.2], [0.05, 1.0]]), (0.005, false));
        // Flat: no ground effect, no throat to choke
        assert_eq!(table_peak(&[[-10.0, 1.0], [10.0, 1.0]]), (-10.0, false));
    }
}
