//! The V4 suspension: the closed-form wishbones over their travel and the rack's sweep, the heave inerter in the
//! axle's mass matrix, the corner dampers' knees and the bump rubbers' implicit damping, the chassis's torsional
//! flex over a one-sided kerb, and the setup sliders, the whole car's heap and its determinism.
//!
//! The allocation count is per thread (the test harness runs the tests side by side), so only the counted cars' own
//! steps are seen.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::kernels::inerter::{AxleState, CornerParams, Damper4Way, HeaveAxle, Packer};
use lc_sim::kernels::kinematics::DoubleWishbone;
use lc_sim::kernels::kinematics::samples::F1_FRONT;
use lc_sim::suspension_kinematics::{AxleKinematicsState, CornerKinematicsState};
use lc_sim::v4::suspension_v4::{HubAxleStep, WishboneAxleV4, corner_damper, damper_knee_scale, heave_inertance_kg, step_hub_axle};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};
use sha2::{Digest, Sha256};

struct Counting;

thread_local! {
    static ALLOCS: Cell<usize> = const { Cell::new(0) };
}

// SAFETY: forwards every call to the system allocator unchanged; only counts, in a const-initialised thread-local
// that itself never allocates.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
        // SAFETY: as above.
        unsafe { System.realloc(ptr, layout, new_size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: as above.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

fn allocs() -> usize {
    ALLOCS.with(Cell::get)
}

const DT: f64 = 0.002;
const G: f64 = 9.80665;

type CarCase = (&'static str, fn() -> CarPhysicsConfig);
const CARS: [CarCase; 2] = [("LC26", CarPhysicsConfig::lc26_tuned), ("AMG GT3", CarPhysicsConfig::amg_gt3)];

fn car(config: CarPhysicsConfig, model: PhysicsModel, v0: f64, ground: &dyn GroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, v0, false, ground, None);
    c
}

/// Forward speed (m/s).
fn speed(c: &VehiclePhysics) -> f64 {
    c.velocity.x * c.ez.x + c.velocity.y * c.ez.y + c.velocity.z * c.ez.z
}

/// Holds `target` m/s down the +z axis: throttle on speed, steer on the lateral offset and heading.
fn hold_line(c: &VehiclePhysics, target: f64) -> VehicleInputs {
    let throttle = (0.3 + 0.5 * (target - speed(c))).clamp(0.0, 1.0);
    let steer = (0.15 * c.position.x + 1.0 * c.ez.x + 0.1 * c.angular_velocity.y).clamp(-0.1, 0.1);
    VehicleInputs { throttle, steer, ..Default::default() }
}

fn all_finite(c: &VehiclePhysics) -> bool {
    [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z, c.theta_flex_rad()].iter().all(|v| v.is_finite())
        && c.wheels.iter().all(|w| [w.fz, w.fx, w.fy, w.hub_y, w.hub_vy, w.compression, w.compression_vel].iter().all(|v| v.is_finite()))
}

/// Kerbs 50 mm high and 3 m long every `period_m`, across the road where `x` passes `edge_x` (−∞: full width), each
/// edge a `ramp_m` slope (0: a square step).
struct Kerbs {
    flat: FlatGroundQuery,
    edge_x: f64,
    period_m: f64,
    ramp_m: f64,
    /// Only the first kerb, at z 5–8 m.
    once: bool,
}

impl GroundQuery for Kerbs {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let hit = self.flat.query(x, z, probe_y, out);
        let zz = if self.once { z } else { z.rem_euclid(self.period_m) };
        if x > self.edge_x && zz > 5.0 && zz < 8.0 {
            let e = (zz - 5.0).min(8.0 - zz);
            out.height += if self.ramp_m > 0.0 { 0.05 * (e / self.ramp_m).min(1.0) } else { 0.05 };
        }
        hit
    }
}

/// A V4 car's wishbone axles, front then rear.
fn axles(c: &VehiclePhysics) -> [WishboneAxleV4; 2] {
    [
        WishboneAxleV4::new(&c.front_susp_hardpoints, true, 0.0).expect("front closes"),
        WishboneAxleV4::new(&c.rear_susp_hardpoints, false, 0.0).expect("rear closes"),
    ]
}

// ---- 1. the closed-form wishbones

#[test]
fn wishbone_zero_iter_residuals_and_ackermann() {
    let flat = FlatGroundQuery::new(0.0);
    for (name, cfg) in CARS {
        let c = car(cfg(), PhysicsModel::V4, 0.0, &flat);
        let [front, rear] = axles(&c);
        let lock_rack = c.max_steer_rad * front.rack_per_rad();
        let mut worst = [0.0f64; 8];
        let mut poses = 0u32;
        let mut out = CornerKinematicsState::default();
        for (axle, ax, racks) in [("front", &front, 20), ("rear", &rear, 0)] {
            for k in -20..=20 {
                let z = f64::from(k) * 0.002;
                for j in -racks..=racks {
                    let rack = if racks == 0 { 0.0 } else { lock_rack * f64::from(j) / f64::from(racks) };
                    for (is_left, rk) in [(true, -rack), (false, rack)] {
                        let pose = ax.solve_corner(z, rk, is_left, 0.33, &mut out).unwrap_or_else(|| panic!("{name} {axle}: open at z {z} rack {rk}"));
                        for (m, r) in worst.iter_mut().zip(ax.wishbone().residuals(&pose, rk)) {
                            *m = m.max(r.abs());
                        }
                        poses += 1;
                    }
                }
            }
        }
        let max_res = worst.iter().copied().fold(0.0, f64::max);
        println!(
            "{name}: {poses} corner solves over ±40 mm and ±{:.1} mm of rack (full lock {:.1}°), max link residual {max_res:.2e} m (per link {})",
            lock_rack * 1e3,
            c.max_steer_rad.to_degrees(),
            worst.iter().map(|r| format!("{r:.0e}")).collect::<Vec<_>>().join(" ")
        );
        assert!(max_res < 1e-12, "{name}: residual {max_res:e}");

        // Camber with bump: each axle's gain over 30 mm (negative = the top leans in)
        let gain = |ax: &WishboneAxleV4| {
            let mut s = CornerKinematicsState::default();
            ax.solve_corner(0.03, 0.0, true, 0.33, &mut s).unwrap();
            let up = s.upright_camber_rad;
            ax.solve_corner(-0.03, 0.0, true, 0.33, &mut s).unwrap();
            (up.to_degrees(), s.upright_camber_rad.to_degrees())
        };
        let (fu, fd) = gain(&front);
        let (ru, rd) = gain(&rear);
        println!("  camber at +30 / −30 mm: front {fu:+.3}° / {fd:+.3}°, rear {ru:+.3}° / {rd:+.3}°");
        // Every axle but the LC26's front gains negative camber in bump; that front's links give a slight positive
        assert!(rd > ru, "{name} rear: {ru} / {rd}");
        if name == "LC26" {
            assert!(fu > 0.0 && fu < 0.5 && fd < 0.0, "{name} front: {fu} / {fd}");
        } else {
            assert!(fu < 0.0 && fd > 0.0, "{name} front: {fu} / {fd}");
        }

        // Steering: a left turn's inner (left) wheel against its outer, and the mirror image turning right
        for share in [0.25, 0.5, 1.0] {
            let d = share * c.max_steer_rad;
            let mut l = AxleKinematicsState::default();
            let mut r = AxleKinematicsState::default();
            front.solve_axle([0.0; 2], d, 1.6, [0.33; 2], &mut l);
            front.solve_axle([0.0; 2], -d, 1.6, [0.33; 2], &mut r);
            let (inner, outer) = (l.left.wheel_steer_rad, l.right.wheel_steer_rad);
            println!(
                "  steer {:4.1}° nominal: inner {:+.3}° outer {:+.3}° (inner − outer {:+.3}°, {}), right turn mirror {:+.3}° / {:+.3}°",
                d.to_degrees(),
                inner.to_degrees(),
                outer.to_degrees(),
                (inner - outer).to_degrees(),
                if inner > outer { "Ackermann" } else { "anti-Ackermann" },
                r.right.wheel_steer_rad.to_degrees(),
                r.left.wheel_steer_rad.to_degrees()
            );
            // Both wheels turn the way the driver steers, and a right turn is a left turn's mirror bit for bit
            assert!(inner > 0.0 && outer > 0.0);
            assert_eq!(r.right.wheel_steer_rad, -l.left.wheel_steer_rad);
            assert_eq!(r.left.wheel_steer_rad, -l.right.wheel_steer_rad);
            assert_eq!(r.right.upright_camber_rad, l.left.upright_camber_rad);
            // These cars' tie rods run ahead of the axle with the outer joint inboard of the kingpin: the links
            // give anti-Ackermann, growing with lock
            assert!(inner < outer && outer - inner < 0.25 * outer, "{name}: {inner} / {outer}");
        }
    }

    // The same solver on a linkage built for Ackermann (the open-wheel sample's rear-mounted tie rod): the inner
    // wheel turns more
    let dw = DoubleWishbone::new(F1_FRONT).unwrap();
    let p0 = dw.solve(0.0, 0.0, 0.33).unwrap();
    let left_in = dw.solve(0.0, -0.03, 0.33).unwrap();
    // (Its tie rod runs behind the axle, so this rack motion turns the car right: the right wheel is the inner one)
    let right_out = dw.solve(0.0, 0.03, 0.33).unwrap();
    // The left wheel's steer with its tie rod moved outboard, the right's with its moved inboard: one turn
    let (sl, sr) = (-(left_in.toe_in_rad - p0.toe_in_rad), right_out.toe_in_rad - p0.toe_in_rad);
    assert!(sl * sr > 0.0);
    let (inner, outer) = if sl > 0.0 { (sl, sr) } else { (-sr, -sl) };
    println!("open-wheel sample, 30 mm of rack: inner {:+.3}° outer {:+.3}° (Ackermann)", inner.to_degrees(), outer.to_degrees());
    assert!(inner > outer && outer > 0.0);
}

// ---- 2. the heave inerter in the mass matrix

/// The LC26's front corner as the inerter kernel sees it, at inertance `b`: hub, wheel rate and half the heave
/// spring, the tyre's vertical rate, the damper at the wheel.
fn lc26_front_axle(c: &VehiclePhysics, b: f64, damper: Damper4Way) -> HeaveAxle {
    let a = &c.axles[0];
    let corner = CornerParams {
        unsprung_kg: a.unsprung_mass,
        spring_k: a.spec.springs.wheel_rate + 0.5 * a.spec.heave.rate,
        tyre_k: c.wheels[0].vertical_rate,
        damper,
        packer: Packer { gap_m: 1.0, k: 0.0, c: 0.0 },
    };
    HeaveAxle { corners: [corner, corner], inertance_kg: b }
}

/// Free oscillation's frequency from up-crossings of corner 0 over `n` steps of `h`.
fn ring_hz(axle: &HeaveAxle, x0: [f64; 2], h: f64, n: u32) -> f64 {
    let mut st = AxleState { x: x0, v: [0.0; 2] };
    let mut prev = st.x[0];
    let mut crossings = 0u32;
    for _ in 0..n {
        axle.step(&mut st, &lc_sim::kernels::inerter::AxleInputs::default(), h);
        if prev < 0.0 && st.x[0] >= 0.0 {
            crossings += 1;
        }
        prev = st.x[0];
    }
    f64::from(crossings) / (f64::from(n) * h)
}

#[test]
fn heave_inerter_mass_matrix_decoupling_and_stability() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 0.0, &flat);
    for _ in 0..200 {
        c.step(DT, &VehicleInputs::default(), &env);
    }
    // The LC26 has heave springs, so a base inertance; +50 % takes the front to 45 kg
    c.set_v4_suspension_setup([50.0, 0.0], [0.0; 2]);
    let b = heave_inertance_kg(30.0, 50.0);
    assert!((b - 45.0).abs() < 1e-12);
    c.step(DT, &VehicleInputs::default(), &env);
    assert!((c.v4_susp.dynamics.inertance_kg[0] - 45.0).abs() < 1e-12, "{:?}", c.v4_susp.dynamics);

    // (a) Pure roll: equal hubs, an antisymmetric state and antisymmetric loads. With a damper that is the same in
    // bump and rebound the step stays pure roll exactly, and the inerter sees nothing. In pure heave it works.
    let base = c.axles[0].dampers.base.clone();
    let knee = c.axles[0].dampers.fast_threshold_ms;
    let even = Damper4Way { rebound_slow: base.slow_bump, rebound_fast: base.fast_bump, ..corner_damper(&base, knee, knee, 1.0, 1.0) };
    let m = c.axles[0].unsprung_mass;
    let mk = |x: [f64; 2], v: [f64; 2], f: [f64; 2], damper: Damper4Way| HubAxleStep {
        hub_kg: [m; 2],
        compression: x,
        compression_vel: v,
        force_n: f,
        damper: [damper; 2],
        packer: [Packer { gap_m: 1.0, k: 0.0, c: 0.0 }; 2],
        inertance_kg: b,
    };
    let inerter_n = |s: &HubAxleStep, v1: [f64; 2], h: f64| -0.5 * s.inertance_kg * 0.5 * ((v1[0] - s.compression_vel[0]) + (v1[1] - s.compression_vel[1])) / h;
    let mut roll_max = 0.0f64;
    let mut heave_min = f64::INFINITY;
    for (x, v, f) in [(0.01, 0.3, 2500.0), (0.004, -1.2, -800.0), (0.02, 2.0, 9000.0)] {
        for h in [0.0005, 0.001] {
            let roll = mk([x, -x], [v, -v], [f, -f], even);
            let v1 = step_hub_axle(&roll, h);
            assert_eq!(v1[0], -v1[1], "roll stayed roll");
            roll_max = roll_max.max(inerter_n(&roll, v1, h).abs());
            let heave = mk([x, x], [v, v], [f, f], even);
            heave_min = heave_min.min(inerter_n(&heave, step_hub_axle(&heave, h), h).abs());
        }
    }
    // The real damper: rebound and bump differ, so a roll step stirs a little heave (the dampers', not the inerter's)
    let real = corner_damper(&base, knee, c.axles[0].dampers.fast_rebound_threshold_ms.unwrap_or(knee), 1.0, 1.0);
    let roll = mk([0.01, -0.01], [0.3, -0.3], [2500.0, -2500.0], real);
    let stirred = inerter_n(&roll, step_hub_axle(&roll, 0.0005), 0.0005);
    println!("pure roll: inerter force {roll_max:.1} N (b = {b} kg); pure heave: at least {heave_min:.0} N; roll with the real bump/rebound damper: {stirred:+.1} N");
    assert_eq!(roll_max, 0.0);
    assert!(heave_min > 10.0);

    // (b) The heave mode slows with the inerter; the roll mode does not
    let undamped = Damper4Way { bump_slow: 0.0, bump_fast: 0.0, bump_knee_ms: 1.0, rebound_slow: 0.0, rebound_fast: 0.0, rebound_knee_ms: 1.0 };
    let (h0, r0) = lc26_front_axle(&c, 0.0, undamped).natural_frequencies_hz();
    let (h45, r45) = lc26_front_axle(&c, 45.0, undamped).natural_frequencies_hz();
    let t0 = ring_hz(&lc26_front_axle(&c, 0.0, undamped), [0.002, 0.002], 0.0005, 40_000);
    let t45 = ring_hz(&lc26_front_axle(&c, 45.0, undamped), [0.002, 0.002], 0.0005, 40_000);
    let tr45 = ring_hz(&lc26_front_axle(&c, 45.0, undamped), [0.002, -0.002], 0.0005, 40_000);
    println!(
        "LC26 front hubs ({m:.1} kg each): heave {h0:.2} Hz -> {h45:.2} Hz with b = 45 kg ({:+.1} %), roll {r0:.2} -> {r45:.2} Hz; \
         time domain at 2 kHz: heave {t0:.2} -> {t45:.2} Hz, roll {tr45:.2} Hz",
        100.0 * (h45 / h0 - 1.0)
    );
    assert!(h45 < 0.85 * h0 && (r45 - r0).abs() < 1e-9);
    assert!(t45 < 0.85 * t0 && (tr45 - r0).abs() < 0.2);

    // (c) 10,000 steps (20 s) over 50 mm kerbs across the road every 30 m (each edge a 0.5 m ramp) at 40 m/s, at
    // 2 kHz and at 1 kHz (AI-lite), at the 45 kg the card names and at twice it: bounded, no acceleration feedback.
    // (Spaced 12 m, square-edged or at 50 m/s, the kerbs pump the body's heave mode until the car leaves the
    // ground and spins, under V3 as under V4.)
    let kerbs = Kerbs { flat: FlatGroundQuery::new(0.0), edge_x: f64::NEG_INFINITY, period_m: 30.0, ramp_m: 0.5, once: false };
    let kenv = VehicleEnv::ground(&kerbs);
    for (model, pct, label) in [(PhysicsModel::V3, 0.0, "V3 reference"), (PhysicsModel::V4, 50.0, "b 45 / 52.5 kg"), (PhysicsModel::V4, 100.0, "b 60 / 70 kg")] {
        for ai_lite in [false, true] {
            let mut c = car(CarPhysicsConfig::lc26_tuned(), model, 40.0, &flat);
            c.ai_lite_physics = ai_lite;
            c.set_v4_suspension_setup([pct, pct], [0.0; 2]);
            let mut peak = [0.0f64; 5];
            for s in 0..10_000u32 {
                let i = hold_line(&c, 40.0);
                c.step(DT, &i, &kenv);
                assert!(all_finite(&c), "{label} ai_lite {ai_lite}: not finite at step {s}");
                for w in &c.wheels {
                    peak[0] = peak[0].max(w.compression.abs());
                    peak[1] = peak[1].max(w.hub_vy.abs());
                }
                peak[2] = peak[2].max(c.v4_susp.dynamics.inerter_force_n[0].abs().max(c.v4_susp.dynamics.inerter_force_n[1].abs()));
                peak[3] = peak[3].max(c.angular_velocity.length());
                peak[4] = peak[4].max(c.position.x.abs());
            }
            println!(
                "  LC26 {label}, {} over 10,000 steps of kerbs at 40 m/s: peak |compression| {:.1} mm, |hub vy| {:.2} m/s, inerter {:.0} N, body |ω| {:.3} rad/s, off line {:.2} m; ends at {:.1} m/s",
                if ai_lite { "1 kHz (AI-lite)" } else { "2 kHz" },
                peak[0] * 1e3,
                peak[1],
                peak[2],
                peak[3],
                peak[4],
                speed(&c)
            );
            assert!(peak[0] < 0.08 && peak[1] < 6.0 && peak[2] < 5_000.0 && peak[3] < 2.0 && peak[4] < 0.5, "{label} ai_lite {ai_lite}: {peak:?}");
            assert!(speed(&c) > 35.0);
        }
    }
}

// ---- 3. the corner dampers' knees and the bump rubbers

#[test]
fn damper_4way_knee_and_packer_se_imp() {
    let flat = FlatGroundQuery::new(0.0);
    let c = car(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 0.0, &flat);
    let d = &c.axles[0].dampers;
    let (knee, rebound_knee) = (d.fast_threshold_ms, d.fast_rebound_threshold_ms.unwrap_or(d.fast_threshold_ms));
    // The knee where the slope changes, found on a 0.1 mm/s grid
    let find_knee = |dm: &Damper4Way, sign: f64| {
        let mut v = 0.0;
        let s0 = dm.force(sign * 1e-4) / (sign * 1e-4);
        loop {
            v += 1e-4;
            let slope = (dm.force(sign * (v + 1e-4)) - dm.force(sign * v)) / (sign * 1e-4);
            if (slope - s0).abs() > 1.0 || v > 1.0 {
                return v;
            }
        }
    };
    let mut prev_fast = 0.0;
    for pct in [-50.0, 0.0, 100.0] {
        let dm = corner_damper(&d.base, knee, rebound_knee, 1.0, damper_knee_scale(pct));
        let (kb, kr) = (find_knee(&dm, 1.0), find_knee(&dm, -1.0));
        let (fb, fr) = (dm.force(0.3), dm.force(-0.3));
        println!(
            "LC26 front damper, knee {pct:+.0} %: bump knee {:.1} mm/s, rebound knee {:.1} mm/s; at 0.3 m/s bump {fb:.0} N, rebound {fr:.0} N",
            kb * 1e3,
            kr * 1e3
        );
        let s = damper_knee_scale(pct);
        assert!((kb - knee * s).abs() < 2e-4 && (kr - rebound_knee * s).abs() < 2e-4, "{kb} {kr}");
        // Digressive: a later knee keeps the steeper slow slope longer, so more force at speed
        assert!(fb > prev_fast);
        prev_fast = fb;
    }
    // The rocker: at motion ratio 1.1 the wheel sees the slopes × 1.21 and the knees ÷ 1.1
    let dm = corner_damper(&d.base, knee, rebound_knee, 1.1, 1.0);
    assert!((dm.bump_slow - 1.21 * d.base.slow_bump).abs() < 1e-9 && (dm.bump_knee_ms - knee / 1.1).abs() < 1e-15);

    // Into the bump rubber: a hub pushed up at 1 m/s against its spring, the rubber's elastic force explicit and its
    // damping implicit, at 2 kHz and at 1 kHz. The engagement settles on the rubber without chatter.
    let a = &c.axles[0];
    let bs = &a.spec.bump_stop;
    let gap = (bs.range - bs.packer_gap.unwrap_or(0.0)).max(0.002);
    let k_spring = a.spec.springs.wheel_rate;
    let m = a.unsprung_mass;
    let push = k_spring * gap + bs.rate * 0.006;
    let settle = |h: f64| {
        let mut x = [gap - 0.01; 2];
        let mut v = [1.0; 2];
        let mut trace = Vec::new();
        let steps = (0.3 / h) as u32;
        for _ in 0..steps {
            let into = x[0] - gap;
            let elastic = k_spring * x[0] + if into > 0.0 { bs.rate * into + bs.progression * into * into } else { 0.0 };
            let damping = if into > 0.0 { bs.damper.unwrap_or(2400.0) + bs.rising_damper.unwrap_or(60_000.0) * into } else { 0.0 };
            let s = HubAxleStep {
                hub_kg: [m; 2],
                compression: x,
                compression_vel: v,
                force_n: [push - elastic; 2],
                damper: [corner_damper(&d.base, knee, rebound_knee, 1.0, 1.0); 2],
                packer: [Packer { gap_m: gap, k: 0.0, c: damping }; 2],
                inertance_kg: 0.0,
            };
            v = step_hub_axle(&s, h);
            x = [x[0] + h * v[0], x[1] + h * v[1]];
            trace.push((x[0], v[0]));
        }
        trace
    };
    let (t2, t1) = (settle(0.0005), settle(0.001));
    for (hz, t) in [("2 kHz", &t2), ("1 kHz", &t1)] {
        let peak = t.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
        let end = t.last().unwrap().0;
        // Reversals of the hub's velocity once it is on the rubber, and the shortest run between two
        let mut reversals = 0u32;
        let mut shortest = usize::MAX;
        let mut last_rev = 0usize;
        for (k, w) in t.windows(2).enumerate() {
            if w[0].0 > gap && w[0].1.signum() != w[1].1.signum() && w[1].1 != 0.0 {
                if reversals > 0 {
                    shortest = shortest.min(k - last_rev);
                }
                reversals += 1;
                last_rev = k;
            }
        }
        println!(
            "  into the bump rubber at {hz}: {:.1} mm past contact at peak, settles {:.2} mm in, {reversals} velocity reversals, shortest run {} steps",
            (peak - gap) * 1e3,
            (end - gap) * 1e3,
            if shortest == usize::MAX { 0 } else { shortest }
        );
        assert!(end > gap && end < peak, "{hz}: the hub settles on the rubber below its peak");
        assert!(reversals <= 3, "{hz}: {reversals} reversals");
        assert!(shortest == usize::MAX || shortest > 10, "{hz}: chatter");
        assert!(t.last().unwrap().1.abs() < 1e-3);
    }
    // 1 kHz follows 2 kHz
    let (p2, p1) = (t2.iter().map(|p| p.0).fold(f64::MIN, f64::max), t1.iter().map(|p| p.0).fold(f64::MIN, f64::max));
    assert!((p2 - p1).abs() < 0.1 * (p2 - gap), "{p2} {p1}");
}

// ---- 4. the chassis's twist over a one-sided kerb

/// Over a single 50 mm kerb under the left wheels at 30 m/s: the peak flex, the flex left a second after the rear
/// wheel came off, and the peak front and rear lateral load differences while the front-left is on it alone.
fn one_kerb(cfg: fn() -> CarPhysicsConfig, stiff: bool) -> [f64; 5] {
    let flat = FlatGroundQuery::new(0.0);
    let mut c = car(cfg(), PhysicsModel::V4, 30.0, &flat);
    if stiff {
        c.torsion_k *= 100.0;
        c.torsion_c *= 10.0;
    }
    let fl_x = c.wheels[0].hardpoint_world.x;
    let kerb = Kerbs { flat: FlatGroundQuery::new(0.0), edge_x: fl_x - 0.15, period_m: 0.0, ramp_m: 0.0, once: true };
    let env = VehicleEnv::ground(&kerb);
    let wheelbase = c.wheels[0].hardpoint.z - c.wheels[2].hardpoint.z;
    let mut out = [0.0f64; 5];
    for _ in 0..1500 {
        let i = hold_line(&c, 30.0);
        c.step(DT, &i, &env);
        assert!(all_finite(&c));
        let z_front = c.wheels[0].hardpoint_world.z;
        out[0] = out[0].max(c.theta_flex_rad().abs());
        // Front-left on the kerb, rear-left not yet
        if z_front > 5.0 && z_front < 8.0 && z_front - wheelbase < 5.0 {
            out[2] = out[2].max((c.wheels[0].fz - c.wheels[1].fz).abs());
            out[3] = out[3].max((c.wheels[2].fz - c.wheels[3].fz).abs());
        }
        // A second after the rear-left came off
        if z_front - wheelbase > 8.0 + 30.0 && out[4] == 0.0 {
            out[1] = c.theta_flex_rad().abs();
            out[4] = 1.0;
        }
    }
    assert!(out[4] == 1.0, "the car never got past the kerb");
    out
}

#[test]
fn torsional_chassis_flex_asymmetric_kerb() {
    for (name, cfg) in CARS {
        let flex = one_kerb(cfg, false);
        let rigid = one_kerb(cfg, true);
        let c = car(cfg(), PhysicsModel::V4, 0.0, &FlatGroundQuery::new(0.0));
        let share = |r: [f64; 5]| r[2] / (r[2] + r[3]);
        println!(
            "{name} ({:.0} N·m/°) over a 50 mm kerb under the left wheels at 30 m/s: peak flex {:.3}° (100× stiffer: {:.4}°), \
             1 s off the kerb {:.4}°; front-left alone on it: |FL−FR| {:.0} N, |RL−RR| {:.0} N, front share {:.3} \
             (100× stiffer: {:.0} / {:.0} N, {:.3})",
            c.torsion_k / (180.0 / core::f64::consts::PI),
            flex[0].to_degrees(),
            rigid[0].to_degrees(),
            flex[1].to_degrees(),
            flex[2],
            flex[3],
            share(flex),
            rigid[2],
            rigid[3],
            share(rigid)
        );
        // It twists, within its stop, and far more than the stiff one
        assert!(flex[0] > 1e-4 && flex[0] < c.torsion_max_rad, "{name}: {}", flex[0]);
        assert!(rigid[0] < 0.2 * flex[0]);
        // Off the kerb the twist dies away
        assert!(flex[1] < 0.1 * flex[0], "{name}: {} of {}", flex[1], flex[0]);
        // The flexing chassis passes less of the kerb's warp to the rear axle
        println!("  rear load difference {:+.2} %, front {:+.2} % against the stiff chassis", 100.0 * (flex[3] / rigid[3] - 1.0), 100.0 * (flex[2] / rigid[2] - 1.0));
        assert!(flex[3] < rigid[3], "{name}: {flex:?} vs {rigid:?}");
    }
}

// ---- 5. the setup, the car, the heap and determinism

/// SHA-256 of every step's body and wheel state over 1,500 steps of a launch, a stop and a weave over one-sided kerbs.
fn digest(c: &mut VehiclePhysics, env: &VehicleEnv<'_>) -> String {
    let mut h = Sha256::new();
    for s in 0..1500u32 {
        let t = f64::from(s) / 500.0;
        let i = VehicleInputs {
            throttle: if t < 1.5 { 1.0 } else { 0.2 },
            brake: if (1.5..2.1).contains(&t) { 0.8 } else { 0.0 },
            steer: 0.1 * det64::sin(t * 6.0),
            ..Default::default()
        };
        c.step(DT, &i, env);
        for v in [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z, c.theta_flex_rad()] {
            h.update(v.to_bits().to_le_bytes());
        }
        for w in &c.wheels {
            for v in [w.fz, w.fy, w.compression, w.hub_vy] {
                h.update(v.to_bits().to_le_bytes());
            }
        }
    }
    format!("{:x}", h.finalize())
}

/// Lateral acceleration (g, + left) averaged over the last half second of a small steer held at `kmh`.
fn steady_lat_g(cfg: fn() -> CarPhysicsConfig, steer: f64, kmh: f64) -> f64 {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(cfg(), PhysicsModel::V4, kmh / 3.6, &flat);
    let mut prev = c.velocity;
    let mut sum = 0.0;
    for k in 0..1500 {
        let throttle = (0.3 + 0.5 * (kmh / 3.6 - speed(&c))).clamp(0.0, 1.0);
        c.step(DT, &VehicleInputs { throttle, steer, ..Default::default() }, &env);
        let v = c.velocity;
        if k >= 1250 {
            sum += ((v.x - prev.x) * c.ex.x + (v.y - prev.y) * c.ex.y + (v.z - prev.z) * c.ex.z) / DT / G;
        }
        prev = v;
    }
    sum / 250.0
}

#[test]
fn v4_suspension_lcs4_and_zero_alloc() {
    let flat = FlatGroundQuery::new(0.0);
    let sliders: [([f64; 2], [f64; 2], &str); 4] = [
        ([50.0, 0.0], [0.0, 0.0], "heave inerter front +50 %"),
        ([0.0, -50.0], [0.0, 0.0], "heave inerter rear −50 %"),
        ([0.0, 0.0], [100.0, 0.0], "damper knee front +100 %"),
        ([0.0, 0.0], [0.0, -50.0], "damper knee rear −50 %"),
    ];
    for (name, cfg) in CARS {
        let probe = car(cfg(), PhysicsModel::V4, 0.0, &flat);
        let kerbs = Kerbs { flat: FlatGroundQuery::new(0.0), edge_x: probe.wheels[0].hardpoint_world.x - 0.15, period_m: 15.0, ramp_m: 0.0, once: false };
        let env = VehicleEnv::ground(&kerbs);
        let run = |model: PhysicsModel, inerter: [f64; 2], knee: [f64; 2]| {
            let mut c = car(cfg(), model, 0.0, &flat);
            c.set_v4_suspension_setup(inerter, knee);
            digest(&mut c, &env)
        };
        let v3 = run(PhysicsModel::V3, [0.0; 2], [0.0; 2]);
        let v4 = run(PhysicsModel::V4, [0.0; 2], [0.0; 2]);
        assert_eq!(v4, run(PhysicsModel::V4, [0.0; 2], [0.0; 2]), "{name}: two V4 runs differ");
        println!("{name}: V3 {v3}\n  V4 {v4}");
        let mut seen = vec![v4];
        for (inerter, knee, label) in sliders {
            let (d3, d4) = (run(PhysicsModel::V3, inerter, knee), run(PhysicsModel::V4, inerter, knee));
            println!("  {label}: V4 {d4}");
            assert_eq!(d3, v3, "{name}: {label} moved the V3 car");
            // An axle without a heave inerter stays without one below 0
            if name == "AMG GT3" && label.starts_with("heave inerter rear") {
                assert_eq!(d4, seen[0]);
                continue;
            }
            assert!(!seen.contains(&d4), "{name}: {label} left the V4 car as it was");
            seen.push(d4);
        }

        // The car: launch, stop, sub-limit steer both ways
        let mut c = car(cfg(), PhysicsModel::V4, 0.0, &flat);
        let fenv = VehicleEnv::ground(&flat);
        let mut accel = 0.0f64;
        for _ in 0..500 {
            let v0 = speed(&c);
            c.step(DT, &VehicleInputs { throttle: 1.0, ..Default::default() }, &fenv);
            accel = accel.max((speed(&c) - v0) / DT / G);
        }
        let mut c = car(cfg(), PhysicsModel::V4, 200.0 / 3.6, &flat);
        let mut brake = 0.0f64;
        for _ in 0..600 {
            let v0 = speed(&c);
            c.step(DT, &VehicleInputs { brake: if v0 > 5.0 { 1.0 } else { 0.0 }, ..Default::default() }, &fenv);
            brake = brake.max((v0 - speed(&c)) / DT / G);
        }
        let (l, r) = (steady_lat_g(cfg, 0.03, 120.0), steady_lat_g(cfg, -0.03, 120.0));
        println!("  V4: accel {accel:.3} g, brake {brake:.3} g, steer ±0.03 at 120 km/h {l:+.4} / {r:+.4} g");
        assert!(accel > 0.3 && brake > 1.0, "{name}: {accel} {brake}");
        assert!(l * r < 0.0 && (l + r).abs() < 0.01 * l.abs(), "{name}: {l} / {r}");
    }

    // No heap in a V4 step: 1,000 steps of both cars, every slider set, over the kerbs
    let probe = car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4, 0.0, &flat);
    let kerbs = Kerbs { flat: FlatGroundQuery::new(0.0), edge_x: probe.wheels[0].hardpoint_world.x - 0.15, period_m: 15.0, ramp_m: 0.0, once: false };
    let env = VehicleEnv::ground(&kerbs);
    let mut cars = [car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4, 30.0, &flat), car(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 50.0, &flat)];
    for c in &mut cars {
        c.set_v4_suspension_setup([40.0, 60.0], [50.0, -25.0]);
        c.step(DT, &VehicleInputs::default(), &env);
    }
    let before = allocs();
    for _ in 0..1000u32 {
        for c in &mut cars {
            let i = hold_line(c, 40.0);
            c.step(DT, &i, &env);
        }
    }
    let n = allocs() - before;
    println!("V4 allocations over 1,000 steps x 2 cars: {n}");
    assert_eq!(n, 0);
    assert!(cars.iter().all(all_finite));
    let mut c = car(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 0.0, &flat);
    c.set_v4_suspension_setup([40.0, 60.0], [50.0, -25.0]);
    let d = digest(&mut c, &env);
    println!("LC26 V4 digest with every slider set ({} build): {d}", if cfg!(debug_assertions) { "debug" } else { "release" });
}

