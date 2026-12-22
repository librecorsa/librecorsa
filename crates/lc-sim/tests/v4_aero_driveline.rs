//! The V4 aero map, wake trails and driveline: the 4D map's continuity, floor stall, yaw and clicks; two cars in
//! each other's 40-parcel wake with and without a crosswind, and what the dirty air does to the follower's brakes
//! and radiator; the driveline's Crank-Nicolson shafts and Salisbury lock at 2 kHz and 1 kHz; and the whole V4 car,
//! its setup sliders and its heap.
//!
//! The multi-car world across 1, 2, 4 and 8 threads is checked in `lc-ai` (`world.rs`), which this crate cannot
//! reach.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::aero_wake::AeroWakeState;
use lc_sim::config::{ActiveAero, AeroRideHeightMap, CarPhysicsConfig};
use lc_sim::kernels::driveline::DiffMode;
use lc_sim::v4::aero_v4::{AeroMap4D, RH_KNOTS, ROLL_KNOTS, STALL_KEEP, YAW_KNOTS};
use lc_sim::v4::driveline_v4::{DrivelineV4Input, DrivelineV4Params, DrivelineV4State, solve, torsion_frequency_hz};
use lc_sim::v4::wake_v4::{LagrangianWakeTrail, WAKE_NODES, WakeEmitterV4, WakeSampleV4, sample_wake_field};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{Vec3, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundQuery};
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
const RHO: f64 = 1.2;

type CarCase = (&'static str, fn() -> CarPhysicsConfig);
const CARS: [CarCase; 2] = [("LC26", CarPhysicsConfig::lc26_tuned), ("AMG GT3", CarPhysicsConfig::amg_gt3)];

fn car_at(config: CarPhysicsConfig, model: PhysicsModel, x: f64, z: f64, v0: f64, ground: &dyn GroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(RHO);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.reset(x, z, 0.0, v0, false, ground, None);
    c
}

fn car(config: CarPhysicsConfig, model: PhysicsModel, v0: f64, ground: &dyn GroundQuery) -> VehiclePhysics {
    car_at(config, model, 0.0, 0.0, v0, ground)
}

/// Forward speed (m/s).
fn speed(c: &VehiclePhysics) -> f64 {
    c.velocity.x * c.ez.x + c.velocity.y * c.ez.y + c.velocity.z * c.ez.z
}

/// Steer back to the +z axis at x = 0.
fn steer_to_line(c: &VehiclePhysics) -> f64 {
    (0.15 * c.position.x + 1.0 * c.ez.x + 0.1 * c.angular_velocity.y).clamp(-0.1, 0.1)
}

fn all_finite(c: &VehiclePhysics) -> bool {
    [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z, c.engine_omega].iter().all(|v| v.is_finite())
        && c.wheels.iter().all(|w| [w.fz, w.fx, w.fy, w.omega, w.drive_torque_nm].iter().all(|v| v.is_finite()))
}

// ---- 1. the 4D aero map

#[test]
fn aero_4d_map_stall_yaw_and_clicks() {
    for (name, cfg) in CARS {
        let c = cfg();
        let map = AeroMap4D::from_config(&c);
        let (tf, tr) = (c.aero.front_target_height, c.aero.rear_target_height);

        // Knots read back their exact values; every cell face is continuous along each axis
        let mut knot_err = 0.0f64;
        let mut face_jump = 0.0f64;
        let axes = [map.rh_front, map.rh_rear, map.yaw, map.roll];
        for jf in (0..RH_KNOTS).step_by(3) {
            for jr in (0..RH_KNOTS).step_by(4) {
                for iy in 0..YAW_KNOTS {
                    for ir in 0..ROLL_KNOTS {
                        let p = [axes[0].at(jf), axes[1].at(jr), axes[2].at(iy), axes[3].at(ir)];
                        let a = map.sample(p[0], p[1], p[2], p[3]);
                        let e = map.evaluate_exact(p[0], p[1], p[2], p[3]);
                        knot_err = knot_err.max((a.cl_a_front - e.cl_a_front).abs()).max((a.cl_a_rear - e.cl_a_rear).abs()).max((a.cd_a - e.cd_a).abs());
                        for ax in 0..4 {
                            let mut lo = p;
                            let mut hi = p;
                            lo[ax] -= 1e-9 * axes[ax].step;
                            hi[ax] += 1e-9 * axes[ax].step;
                            let (l, h) = (map.sample(lo[0], lo[1], lo[2], lo[3]), map.sample(hi[0], hi[1], hi[2], hi[3]));
                            face_jump = face_jump.max((l.cl_a_front - h.cl_a_front).abs()).max((l.cl_a_rear - h.cl_a_rear).abs()).max((l.cd_a - h.cd_a).abs());
                        }
                    }
                }
            }
        }
        // Between knots the read is the 16-corner blend: midway along every axis, the mean of the 16 knots
        let mid = map.sample(
            0.5 * (axes[0].at(6) + axes[0].at(7)),
            0.5 * (axes[1].at(8) + axes[1].at(9)),
            0.5 * (axes[2].at(3) + axes[2].at(4)),
            0.5 * (axes[3].at(2) + axes[3].at(3)),
        );
        let mut mean = 0.0;
        for c16 in 0..16usize {
            let s = map.evaluate_exact(axes[0].at(6 + (c16 >> 3 & 1)), axes[1].at(8 + (c16 >> 2 & 1)), axes[2].at(3 + (c16 >> 1 & 1)), axes[3].at(2 + (c16 & 1)));
            mean += s.cl_a_front / 16.0;
        }
        println!("{name}: map {RH_KNOTS}x{RH_KNOTS}x{YAW_KNOTS}x{ROLL_KNOTS}; knot error {knot_err:.2e} m², largest jump across a cell face {face_jump:.2e} m², midpoint vs 16-knot mean {:.2e}", (mid.cl_a_front - mean).abs());
        assert!(knot_err < 1e-5 && face_jump < 1e-6 && (mid.cl_a_front - mean).abs() < 1e-5);

        // The floor: lower the car at its static rake, find the downforce's peak, then the stall below it
        let stalls: Vec<(f64, bool)> = map.floor_stall_heights().collect();
        let mut peak = (0.0f64, 0.0f64);
        let mut lowest = (0.0, 0.0, 0.0);
        for k in 0..=80 {
            let d = f64::from(k) * 0.001;
            let (f, r) = (tf - d * tf / tr.max(1e-9), tr - d);
            if r < 0.0 || f < -0.005 {
                break;
            }
            let s = map.sample(f, r, 0.0, 0.0);
            let down = s.cl_a_front + s.cl_a_rear;
            if down > peak.0 {
                peak = (down, r);
            }
            lowest = (down, r, s.floor_stall_fraction);
        }
        let collapse = 1.0 - lowest.0 / peak.0;
        println!(
            "  floors' stall heights {stalls:?} (true = synthesised, collapsing to {STALL_KEEP} below); downforce peak {:.3} m² at rear {:.1} mm, {:.3} m² at rear {:.1} mm: {:.1} % lost, floor stall fraction {:.3}",
            peak.0,
            peak.1 * 1000.0,
            lowest.0,
            lowest.1 * 1000.0,
            100.0 * collapse,
            lowest.2
        );
        assert!(peak.1 > lowest.1 && collapse > 0.02 && lowest.2 > 0.05, "{name}: no stall below the peak");

        // Yaw 5°: side force and its yaw moment at 50 m/s, both signs mirrored
        let q = 0.5 * RHO * 50.0 * 50.0;
        let y = 5.0f64.to_radians();
        let (sp, sn, s0) = (map.sample(tf, tr, y, 0.0), map.sample(tf, tr, -y, 0.0), map.sample(tf, tr, 0.0, 0.0));
        println!(
            "  yaw 5° at 50 m/s: side force {:+.0} N, yaw moment {:+.0} N·m (centre of pressure {:+.2} m); downforce {:.3} → {:.3} m²",
            q * sp.cy_a_side,
            q * sp.cm_yaw_a,
            sp.cm_yaw_a / sp.cy_a_side,
            s0.cl_a_front + s0.cl_a_rear,
            sp.cl_a_front + sp.cl_a_rear
        );
        assert!(sp.cy_a_side < 0.0 && (sp.cy_a_side + sn.cy_a_side).abs() < 1e-6 && (sp.cm_yaw_a + sn.cm_yaw_a).abs() < 1e-6);
        assert!(q * sp.cy_a_side.abs() > 100.0 && sp.cm_yaw_a != 0.0);
        assert!(sp.cl_a_front + sp.cl_a_rear < s0.cl_a_front + s0.cl_a_rear);

        // The flaps (Z closed, X open): what opening them changes
        let open_down = s0.front_flap[0] + s0.front_flap[1] + s0.rear_flap[0] + s0.rear_flap[1];
        let open_drag = s0.front_flap[2] + s0.rear_flap[2];
        println!(
            "  X mode (both flaps open): downforce {:+.3} m² ({:+.1} %), drag {:+.3} m² ({:+.1} %)",
            open_down,
            100.0 * open_down / (s0.cl_a_front + s0.cl_a_rear),
            open_drag,
            100.0 * open_drag / s0.cd_a
        );
        if c.aero.wings.iter().any(|w| w.drs.is_some()) {
            assert!(open_down < 0.0 && open_drag < 0.0);
        } else {
            assert!(open_down == 0.0 && open_drag == 0.0);
        }

        // Wing clicks shift the balance: +5 front clicks load the front, +5 rear clicks the rear
        let mut m = map.clone();
        let click = lc_sim::v4::aero_v4::WING_CLICK_DEG;
        m.set_trim_deg([5.0 * click[0], 0.0]);
        let f5 = m.sample(tf, tr, 0.0, 0.0);
        m.set_trim_deg([0.0, 5.0 * click[1]]);
        let r5 = m.sample(tf, tr, 0.0, 0.0);
        let bal = |s: &lc_sim::v4::aero_v4::AeroSample4D| 100.0 * s.cl_a_front / (s.cl_a_front + s.cl_a_rear);
        println!(
            "  clicks: front +5 → front {:+.3} m², balance {:.1} → {:.1} %; rear +5 → rear {:+.3} m², drag {:+.3} m², balance {:.1} %",
            f5.cl_a_front - s0.cl_a_front,
            bal(&s0),
            bal(&f5),
            r5.cl_a_rear - s0.cl_a_rear,
            r5.cd_a - s0.cd_a,
            bal(&r5)
        );
        // A click turns the element; whether that adds or sheds load is its own lift curve's (the GT3's splitter
        // is past its peak), so the front clicks must move the front and the rear clicks load the rear
        assert!((f5.cl_a_front - s0.cl_a_front).abs() > 0.01 && (bal(&f5) - bal(&s0)).abs() > 0.2, "{name}: front clicks");
        assert!(bal(&r5) < bal(&s0) && r5.cl_a_rear > s0.cl_a_rear, "{name}: rear clicks");
        // The front element's lift against its clicks, and its angle against the car's lift table
        let sweep: Vec<String> = [-6.0, -4.0, -2.0, 0.0, 2.0, 4.0, 6.0]
            .iter()
            .map(|&k| {
                m.set_trim_deg([k * click[0], 0.0]);
                format!("{k:+.0}: {:.3}", m.sample(tf, tr, 0.0, 0.0).cl_a_front)
            })
            .collect();
        let fw = c.aero.wings.iter().find(|w| matches!(w.name, lc_sim::config::WingName::FrontWing)).map(|w| w.angle_deg);
        println!("  front downforce by front clicks (front wing at {fw:?}°, {}° a click): {}", lc_sim::v4::aero_v4::WING_CLICK_DEG[0], sweep.join(", "));
    }

    // On the car: the floor's stall share and the diffuser's speed come out of a V4 step
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 70.0, &flat);
    let mut dv = 0.0f64;
    for _ in 0..500 {
        c.step(DT, &VehicleInputs { throttle: 0.6, steer: steer_to_line(&c), ..Default::default() }, &env);
        dv = dv.max(c.diffuser_vel_ms().abs());
    }
    println!("LC26 V4 at {:.0} m/s: floor stall fraction {:.3}, diffuser |speed| up to {:.3} m/s, downforce {:.0} N", speed(&c), c.floor_stall_fraction(), dv, c.aero_down_n);
    assert!(c.floor_stall_fraction().is_finite() && dv > 0.0 && c.aero_down_n > 1000.0);
}

// ---- 2. the wake trails

fn emitter_of(c: &VehiclePhysics) -> WakeEmitterV4 {
    let speed = c.speed_ms();
    let len = det64::sqrt(c.ez.x * c.ez.x + c.ez.z * c.ez.z).max(1e-9);
    let q = 0.5 * c.air_density * (speed * speed).max(1.0);
    WakeEmitterV4 { x: c.position.x, z: c.position.z, fwd_x: c.ez.x / len, fwd_z: c.ez.z / len, speed_ms: speed, cd_a: c.aero_drag_n / q, cl_a: c.aero_down_n / q, dirty_air: None }
}

fn to_aero_wake(w: &WakeSampleV4) -> AeroWakeState {
    let (f, r) = (w.front_downforce_multiplier, w.rear_downforce_multiplier);
    AeroWakeState {
        drag_multiplier: w.drag_multiplier,
        front_downforce_multiplier: f,
        rear_downforce_multiplier: r,
        total_downforce_multiplier: 0.46 * f + 0.54 * r,
        cop_front_shift_pct: -100.0 * ((1.0 - f) - (1.0 - r)) * 0.25,
        wake_intensity: w.wake_intensity,
        spray_intensity: w.spray_intensity,
    }
}

/// What the follower met and how hot it ran.
#[derive(Debug, Default)]
struct WakeRun {
    drag: f64,
    front: f64,
    rear: f64,
    cooling: f64,
    gap: f64,
    disc_c: f64,
    coolant_c: f64,
    /// Where across the road (m) the tow is strongest 20 m and 40 m behind the leader at the end.
    tow_x: [f64; 2],
    trail_nodes: usize,
}

/// Two cars down the +z axis at 55 m/s, the follower 18 m behind, both braking for 0.5 s every 3 s, in a crosswind
/// of `wind_x` m/s; `cooling` false gives the follower clean air's cooling in the same wake.
fn wake_run(cfg: fn() -> CarPhysicsConfig, wind_x: f64, cooling: bool) -> WakeRun {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut cars = [car_at(cfg(), PhysicsModel::V4, 0.0, 18.0, 55.0, &flat), car_at(cfg(), PhysicsModel::V4, 0.0, 0.0, 55.0, &flat)];
    for c in &mut cars {
        c.wind_world = Vec3::new(wind_x, 0.0, 0.0);
        // The LC26 has no cooling data, so its radiator model is off by default: run it here (the GT3's is on)
        c.coolant_model = true;
    }
    let mut trails = [LagrangianWakeTrail::default(); 2];
    let mut r = WakeRun::default();
    let steps = 4500u32;
    let mut n_avg = 0.0;
    for s in 0..steps {
        let t = f64::from(s) * DT;
        for (k, c) in cars.iter().enumerate() {
            trails[k].step(&emitter_of(c), [wind_x, 0.0], DT);
        }
        for k in 0..2 {
            let c = &cars[k];
            let w = sample_wake_field(k, [c.position.x, c.position.z], [c.ez.x, c.ez.z], c.speed_ms(), &trails, 2, 0.0);
            let c = &mut cars[k];
            c.set_aero_wake_state(Some(to_aero_wake(&w)), None, 1.0);
            c.set_v4_wake(if cooling { w } else { WakeSampleV4 { cooling_airflow_multiplier: 1.0, ..w } });
            if k == 1 && t > 1.0 {
                r.drag += w.drag_multiplier;
                r.front += w.front_downforce_multiplier;
                r.rear += w.rear_downforce_multiplier;
                r.cooling += w.cooling_airflow_multiplier;
                r.gap += cars[0].position.z - cars[1].position.z;
                n_avg += 1.0;
            }
        }
        let braking = (t % 3.0) > 2.0 && (t % 3.0) < 2.5;
        let gap = cars[0].position.z - cars[1].position.z;
        let lead = VehicleInputs {
            throttle: if braking { 0.0 } else { (0.3 + 0.5 * (55.0 - speed(&cars[0]))).clamp(0.0, 1.0) },
            brake: if braking { 0.7 } else { 0.0 },
            steer: steer_to_line(&cars[0]),
            ..Default::default()
        };
        let follow = VehicleInputs {
            throttle: if braking { 0.0 } else { (0.3 + 0.5 * (speed(&cars[0]) - speed(&cars[1])) + 0.08 * (gap - 18.0)).clamp(0.0, 1.0) },
            brake: if braking { 0.7 } else { 0.0 },
            steer: steer_to_line(&cars[1]),
            ..Default::default()
        };
        cars[0].step(DT, &lead, &env);
        cars[1].step(DT, &follow, &env);
        assert!(cars.iter().all(all_finite));
    }
    for x in [&mut r.drag, &mut r.front, &mut r.rear, &mut r.cooling, &mut r.gap] {
        *x /= n_avg;
    }
    let f = &cars[1];
    r.disc_c = f.wheels.iter().map(|w| w.brake_disc.core_temp_c).sum::<f64>() / 4.0;
    r.coolant_c = f.coolant_temp_c;
    r.trail_nodes = trails[0].count;
    // The tow across the road behind the leader
    let lead = &cars[0];
    for (k, back) in [20.0, 40.0].into_iter().enumerate() {
        let mut best = (f64::INFINITY, 0.0);
        for i in 0..=120 {
            let x = -4.0 + 0.1 * f64::from(i);
            let w = sample_wake_field(1, [x, lead.position.z - back], [0.0, 1.0], 55.0, &trails[..1], 1, 0.0);
            if w.drag_multiplier < best.0 {
                best = (w.drag_multiplier, x);
            }
        }
        r.tow_x[k] = best.1;
    }
    r
}

#[test]
fn lagrangian_wake_40node_crosswind_and_cooling() {
    let lc26 = CarPhysicsConfig::lc26_tuned;
    let calm = wake_run(lc26, 0.0, true);
    let calm_clean_cooling = wake_run(lc26, 0.0, false);
    let windy = wake_run(lc26, 6.0, true);
    for (label, r) in [("calm", &calm), ("calm, clean-air cooling", &calm_clean_cooling), ("6 m/s crosswind", &windy)] {
        println!(
            "{label}: gap {:.1} m; follower's drag ×{:.3}, front downforce ×{:.3}, rear ×{:.3}, cooling air ×{:.3}; discs {:.2} °C, coolant {:.3} °C; strongest tow 20 m back at x {:+.1} m, 40 m back at {:+.1} m ({} parcels)",
            r.gap, r.drag, r.front, r.rear, r.cooling, r.disc_c, r.coolant_c, r.tow_x[0], r.tow_x[1], r.trail_nodes
        );
    }
    assert_eq!(calm.trail_nodes, WAKE_NODES);
    // In the tow: less drag, more downforce lost at the front than the rear, the ducts and radiator starved
    assert!(calm.drag < 0.97 && calm.front < calm.rear && calm.rear < 1.0 && calm.cooling < 0.90, "{calm:?}");
    // The crosswind carries the wake downwind, further the further back; the follower on the line meets less of it
    assert!(calm.tow_x[0].abs() <= 0.2 && calm.tow_x[1].abs() <= 0.2, "{calm:?}");
    assert!(windy.tow_x[0] > 1.0 && windy.tow_x[1] > windy.tow_x[0], "{windy:?}");
    assert!(windy.drag > calm.drag && windy.cooling > calm.cooling);
    // The starved air runs the follower's brakes and coolant hotter than clean air's cooling in the same wake
    println!(
        "cooling penalty: discs {:+.2} K, coolant {:+.3} K",
        calm.disc_c - calm_clean_cooling.disc_c,
        calm.coolant_c - calm_clean_cooling.coolant_c
    );
    assert!(calm.disc_c > calm_clean_cooling.disc_c + 0.5 && calm.coolant_c > calm_clean_cooling.coolant_c);
    // The GT3 carries its own radiator data, so its coolant model runs without being switched on
    assert!(car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4, 0.0, &FlatGroundQuery::new(0.0)).coolant_model);
    let (gt3, gt3_clean) = (wake_run(CarPhysicsConfig::amg_gt3, 0.0, true), wake_run(CarPhysicsConfig::amg_gt3, 0.0, false));
    println!(
        "AMG GT3 follower: cooling air ×{:.3}; discs {:+.2} K, coolant {:+.3} K against clean air's cooling",
        gt3.cooling,
        gt3.disc_c - gt3_clean.disc_c,
        gt3.coolant_c - gt3_clean.coolant_c
    );
    assert!(gt3.cooling < 0.90 && gt3.disc_c > gt3_clean.disc_c && gt3.coolant_c > gt3_clean.coolant_c);
}

// ---- 3. the driveline

/// A pure driveline in gear on a car held still: the half-shafts' ring-down after a twist (Hz, peak ratio per
/// cycle).
fn half_shaft_ring(p: &DrivelineV4Params, ratio: f64, h: f64) -> (f64, f64) {
    let mut st = DrivelineV4State::default();
    let iw = 1.55 - p.i_flange;
    let mut inp = DrivelineV4Input {
        h,
        omega_eng: 0.0,
        t_eng: 0.0,
        ratio,
        clutch_cap_nm: 1e6,
        driven: [2, 3],
        wheel_omega: [0.0; 4],
        wheel_free: [0.0; 4],
        wheel_inertia: [1.35, 1.35, iw, iw],
        brake_nm: [0.0; 4],
        t_active_clamp: 0.0,
    };
    let diff = p.salisbury(1e5, 0.0, 0.0, 1.0, 45.0, 45.0);
    let _ = solve(p, &mut st, &inp, &diff);
    st.twist_half = [0.02, 0.02];
    let mut prev = st.twist_half[0];
    let mut crossings = Vec::new();
    let mut peaks: Vec<f64> = Vec::new();
    let mut rising = false;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let n = (1.0 / h) as u32;
    for k in 0..n {
        let out = solve(p, &mut st, &inp, &diff);
        inp.omega_eng = out.omega_eng;
        inp.wheel_omega = out.wheel_omega;
        inp.wheel_free = out.wheel_omega;
        let th = st.twist_half[0];
        assert!(th.is_finite() && st.twist_eg.is_finite());
        if prev < 0.0 && th >= 0.0 {
            crossings.push(f64::from(k) * h);
        }
        if rising && th < prev && prev > 0.0 {
            peaks.push(prev);
        }
        rising = th > prev;
        prev = th;
    }
    let hz = if crossings.len() > 2 { (crossings.len() - 1) as f64 / (crossings[crossings.len() - 1] - crossings[0]) } else { 0.0 };
    let decay = if peaks.len() > 2 { peaks[1] / peaks[0] } else { 0.0 };
    // Every peak below the last: the wind-up only dies away
    assert!(peaks.windows(2).all(|w| w[1] < w[0]), "{peaks:?}");
    (hz, decay)
}

/// What a V4 car's driveline did over a launch through the gears, a hard stop on the brakes (MGU-K regen, down-
/// shifts) and a part-throttle run.
#[derive(Debug, Default)]
struct DriveRun {
    max_shaft_nm: f64,
    max_half_nm: f64,
    max_twist_eg: f64,
    max_half_twist: f64,
    locked_steps: u32,
    lock_mismatch: u32,
    sign_flips: u32,
    alternations: u32,
    /// The weave (on the throttle, then coasting, steering through zero): steps the diff slipped, its changes
    /// between locked and slipping, and those that flipped straight back the next step.
    weave_slipping: u32,
    weave_transitions: u32,
    weave_toggles: u32,
    /// Flips straight back on two steps running: sustained chatter.
    weave_chatter: u32,
    gears_seen: [bool; 9],
    upshifts: u32,
    downshifts: u32,
    mean_lock_power: f64,
    mean_lock_coast: f64,
    regen_kw: f64,
    top_kmh: f64,
}

fn drive_run(cfg: fn() -> CarPhysicsConfig, one_khz: bool, ramps: [f64; 2]) -> DriveRun {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(cfg(), PhysicsModel::V4, 0.0, &flat);
    c.ai_lite_physics = one_khz;
    c.set_v4_driveline_setup(ramps[0], ramps[1]);
    let mut r = DriveRun::default();
    let mut last_gear = c.gear;
    // Δω's sign (−1, 0, +1) and the diff's mode over the last two steps
    let mut sgn_hist = [0i8; 2];
    let mut mode_hist = [DiffMode::Locked; 2];
    let mut last_toggle = u32::MAX;
    let (mut np, mut nc) = (0.0f64, 0.0f64);
    for s in 0..6500u32 {
        let t = f64::from(s) * DT;
        let weave = t >= 8.5;
        let (throttle, brake) = if t < 6.0 {
            (1.0, 0.0)
        } else if t < 8.5 {
            (0.0, if speed(&c) > 8.0 { 0.9 } else { 0.0 })
        } else if t < 11.0 {
            (0.6, 0.0)
        } else {
            (0.0, 0.0)
        };
        let steer = if weave { 0.12 * det64::sin(5.0 * t) } else { steer_to_line(&c) };
        c.step(DT, &VehicleInputs { throttle, brake, steer, ..Default::default() }, &env);
        assert!(all_finite(&c), "t {t}");
        let st = c.v4_drive.state;
        r.max_shaft_nm = r.max_shaft_nm.max(st.shaft_torque_nm.abs());
        r.max_half_nm = r.max_half_nm.max(st.half_torque_nm[0].abs()).max(st.half_torque_nm[1].abs());
        r.max_twist_eg = r.max_twist_eg.max(st.twist_eg.abs());
        r.max_half_twist = r.max_half_twist.max(st.twist_half[0].abs()).max(st.twist_half[1].abs());
        if st.mode == DiffMode::Locked {
            r.locked_steps += 1;
            #[allow(clippy::float_cmp)]
            if st.omega_flange[0] != st.omega_flange[1] {
                r.lock_mismatch += 1;
            }
        }
        let dw = st.omega_flange[0] - st.omega_flange[1];
        let sgn: i8 = if dw > 0.0 { 1 } else if dw < 0.0 { -1 } else { 0 };
        if sgn != 0 && sgn_hist[1] == -sgn {
            r.sign_flips += 1;
        }
        // Chatter: Δω +, −, + (or −, +, −) on three steps running
        if sgn != 0 && sgn_hist[0] == sgn && sgn_hist[1] == -sgn {
            r.alternations += 1;
        }
        if weave {
            if st.mode == DiffMode::Slipping {
                r.weave_slipping += 1;
            }
            if st.mode != mode_hist[1] {
                r.weave_transitions += 1;
                if st.mode == mode_hist[0] {
                    r.weave_toggles += 1;
                    if last_toggle.wrapping_add(1) == s {
                        r.weave_chatter += 1;
                    }
                    last_toggle = s;
                }
            }
        }
        sgn_hist = [sgn_hist[1], sgn];
        mode_hist = [mode_hist[1], st.mode];
        if c.gear > last_gear && last_gear > 0 {
            r.upshifts += 1;
        } else if c.gear < last_gear && c.gear > 0 {
            r.downshifts += 1;
        }
        last_gear = c.gear;
        if (0..=8).contains(&c.gear) {
            #[allow(clippy::cast_sign_loss)]
            {
                r.gears_seen[c.gear as usize] = true;
            }
        }
        if t > 1.0 && t < 6.0 {
            r.mean_lock_power += st.capacity_nm;
            np += 1.0;
        }
        if t > 6.2 && t < 8.0 && speed(&c) > 15.0 {
            r.mean_lock_coast += st.capacity_nm;
            nc += 1.0;
            r.regen_kw = r.regen_kw.max(-c.mguk_torque * c.engine_omega / 1000.0);
        }
        r.top_kmh = r.top_kmh.max(speed(&c) * 3.6);
    }
    r.mean_lock_power /= np;
    r.mean_lock_coast /= nc.max(1.0);
    r
}

#[test]
fn driveline_cn_stability_and_salisbury_ramps() {
    for (name, cfg) in CARS {
        let c = cfg();
        let shaft = c.differential.halfshaft.as_ref().map(|s| (s.stiffness_nm_per_rad, s.damping_nms_per_rad));
        let p = DrivelineV4Params::for_car(c.engine.inertia, c.chassis.total_mass_kg, c.chassis.wheel_inertia_rear, shaft);
        let f_t = p.torsion.natural_frequency_hz();
        println!(
            "{name}: engine {:.4} + gearbox {:.4} kg·m², shaft {:.0} N·m/rad → {f_t:.1} Hz; flange {:.3} kg·m², half-shafts {:.0} N·m/rad",
            p.torsion.i_eng, p.torsion.i_gb, p.torsion.k_nm_per_rad, p.i_flange, p.k_half
        );
        assert!(f_t >= 145.0 && (f_t - torsion_frequency_hz(c.chassis.total_mass_kg)).abs() < 1e-9);
        // Each half-shaft's wind-up against the driveline, in top gear and first, at both rates
        let gb = &c.gearbox;
        for (label, ratio) in [("1st", gb.ratios[0] * gb.final_drive), ("top", gb.ratios[gb.ratios.len() - 1] * gb.final_drive)] {
            let (f2, d2) = half_shaft_ring(&p, ratio, 0.0005);
            let (f1, d1) = half_shaft_ring(&p, ratio, 0.001);
            println!("  half-shaft wind-up in {label}: {f2:.1} Hz at 2 kHz (peak ratio {d2:.3} a cycle), {f1:.1} Hz at 1 kHz ({d1:.3})");
            assert!(f2 > 5.0 && (f1 - f2).abs() < 0.05 * f2 && d2 < 1.0 && d1 < 1.0);
        }
        // The ramps: a steeper power ramp locks less on the throttle, a steeper coast ramp less off it
        let d0 = p.salisbury(c.differential.settings.preload, c.differential.settings.power, c.differential.settings.coast, 1.0, 45.0, 45.0);
        let dp = p.salisbury(c.differential.settings.preload, c.differential.settings.power, c.differential.settings.coast, 1.0, 55.0, 45.0);
        let dc = p.salisbury(c.differential.settings.preload, c.differential.settings.power, c.differential.settings.coast, 1.0, 45.0, 35.0);
        println!(
            "  lock at +800 / −800 N·m in: {:.0} / {:.0} N·m; power ramp +10° → {:.0}, coast ramp −10° → {:.0}",
            d0.lock_capacity(800.0, 0.0),
            d0.lock_capacity(-800.0, 0.0),
            dp.lock_capacity(800.0, 0.0),
            dc.lock_capacity(-800.0, 0.0)
        );
        assert!(dp.lock_capacity(800.0, 0.0) < d0.lock_capacity(800.0, 0.0) && dc.lock_capacity(-800.0, 0.0) > d0.lock_capacity(-800.0, 0.0));
        assert!((dp.lock_capacity(-800.0, 0.0) - d0.lock_capacity(-800.0, 0.0)).abs() < 1e-9);

        // The car: launch, up-shifts, a stop with down-shifts and regen, part throttle; at 2 kHz and 1 kHz
        for one_khz in [false, true] {
            let r = drive_run(cfg, one_khz, [0.0, 0.0]);
            let rate = if one_khz { "1 kHz" } else { "2 kHz" };
            let gears: Vec<usize> = (0..9).filter(|&g| r.gears_seen[g]).collect();
            println!(
                "  {rate}: gears {gears:?} ({} up, {} down), top {:.0} km/h, regen up to {:.0} kW; shaft ≤ {:.0} N·m (twist {:.4} rad), half-shafts ≤ {:.0} N·m (twist {:.4} rad); diff locked {} steps, {} with Δω ≠ 0, {} sign changes of Δω, {} +−+ alternations; weave: slipping {} steps, {} lock/slip changes, {} flipped straight back ({} on consecutive steps)",
                r.upshifts, r.downshifts, r.top_kmh, r.regen_kw, r.max_shaft_nm, r.max_twist_eg, r.max_half_nm, r.max_half_twist, r.locked_steps, r.lock_mismatch, r.sign_flips, r.alternations, r.weave_slipping, r.weave_transitions, r.weave_toggles, r.weave_chatter
            );
            assert!(gears.len() >= 3 && r.upshifts >= 2 && r.downshifts >= 1, "{name} {rate}: no shifting {gears:?} {r:?}");
            assert!(r.max_shaft_nm < 3.0 * c.clutch.max_torque_nm && r.max_half_twist < 0.5, "{name} {rate}: {r:?}");
            assert!(r.locked_steps > 100 && r.lock_mismatch == 0 && r.alternations == 0, "{name} {rate}: {r:?}");
            // The weave works the lock boundary: the diff slips and locks again; a lone one-step blip at the
            // threshold is allowed (and reported), flicker on steps running is not
            assert!(r.weave_slipping > 100 && r.weave_transitions > 2 && r.weave_chatter == 0, "{name} {rate}: {r:?}");
            assert!(2 * r.weave_toggles <= r.weave_transitions, "{name} {rate}: {r:?}");
            if c.ers.ers_max_deploy > 0.0 {
                assert!(r.regen_kw > 20.0, "{name} {rate}: no regen {r:?}");
            }
        }
        // The setup's ramps on the car: −15° on the power ramp locks more on the throttle, −15° on the coast ramp
        // more under braking
        let base = drive_run(cfg, false, [0.0, 0.0]);
        let tight = drive_run(cfg, false, [-15.0, -15.0]);
        println!(
            "  mean lock on the throttle {:.0} → {:.0} N·m, under braking {:.0} → {:.0} N·m (both ramps −15°)",
            base.mean_lock_power, tight.mean_lock_power, base.mean_lock_coast, tight.mean_lock_coast
        );
        assert!(tight.mean_lock_power > base.mean_lock_power * 1.05 && tight.mean_lock_coast > base.mean_lock_coast * 1.02);
    }
}

// ---- 4. the whole V4 car

fn digest(c: &mut VehiclePhysics, env: &VehicleEnv<'_>) -> String {
    let mut h = Sha256::new();
    for s in 0..1500u32 {
        let t = f64::from(s) / 500.0;
        let i = VehicleInputs {
            // Full throttle, a coasting swerve (the diff's coast side), then the brakes
            throttle: if t < 1.8 { 1.0 } else { 0.0 },
            brake: if t >= 2.6 { 0.8 } else { 0.0 },
            steer: 0.1 * det64::sin(t * 6.0),
            ..Default::default()
        };
        c.step(DT, &i, env);
        for v in [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z, c.engine_omega] {
            h.update(v.to_bits().to_le_bytes());
        }
        for w in &c.wheels {
            for v in [w.fz, w.fy, w.omega, w.drive_torque_nm] {
                h.update(v.to_bits().to_le_bytes());
            }
        }
    }
    format!("{:x}", h.finalize())
}

/// Lateral acceleration (g) averaged over the last half second of a steer held at `kmh`.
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

type SliderSet = fn(&mut VehiclePhysics);

#[test]
fn v4_full_stack_zero_alloc_and_threads() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let sliders: [(&str, SliderSet); 4] = [
        ("diffRampPowerDeg −10", |c| c.set_v4_driveline_setup(-10.0, 0.0)),
        ("diffRampCoastDeg −10", |c| c.set_v4_driveline_setup(0.0, -10.0)),
        ("frontWingClicks +6", |c| c.set_v4_wing_clicks(6.0, 0.0)),
        ("rearWingClicks +6", |c| c.set_v4_wing_clicks(0.0, 6.0)),
    ];
    for (name, cfg) in CARS {
        let run = |model: PhysicsModel, set: Option<SliderSet>| {
            let mut c = car(cfg(), model, 0.0, &flat);
            if let Some(f) = set {
                f(&mut c);
            }
            digest(&mut c, &env)
        };
        let v3 = run(PhysicsModel::V3, None);
        let v4 = run(PhysicsModel::V4, None);
        assert_eq!(v4, run(PhysicsModel::V4, None), "{name}: two V4 runs differ");
        println!("{name}: V3 {v3}\n  V4 {v4}");
        let mut seen = vec![v4];
        for (label, set) in sliders {
            let (d3, d4) = (run(PhysicsModel::V3, Some(set)), run(PhysicsModel::V4, Some(set)));
            println!("  {label}: V4 {d4}");
            assert_eq!(d3, v3, "{name}: {label} moved the V3 car");
            assert!(!seen.contains(&d4), "{name}: {label} left the V4 car as it was");
            seen.push(d4);
        }

        // Launch, stop, cornering both ways, top speed
        let mut c = car(cfg(), PhysicsModel::V4, 0.0, &flat);
        let mut accel = 0.0f64;
        let mut t100 = f64::NAN;
        let mut top = 0.0f64;
        for s in 0..10_000u32 {
            let v0 = speed(&c);
            c.step(DT, &VehicleInputs { throttle: 1.0, steer: steer_to_line(&c), ..Default::default() }, &env);
            accel = accel.max((speed(&c) - v0) / DT / G);
            if t100.is_nan() && speed(&c) >= 100.0 / 3.6 {
                t100 = f64::from(s + 1) * DT;
            }
            top = top.max(speed(&c) * 3.6);
        }
        let mut c = car(cfg(), PhysicsModel::V4, 200.0 / 3.6, &flat);
        let mut brake = 0.0f64;
        for _ in 0..600 {
            let v0 = speed(&c);
            c.step(DT, &VehicleInputs { brake: if v0 > 5.0 { 1.0 } else { 0.0 }, steer: steer_to_line(&c), ..Default::default() }, &env);
            brake = brake.max((v0 - speed(&c)) / DT / G);
        }
        let (l, r) = (steady_lat_g(cfg, 0.03, 120.0), steady_lat_g(cfg, -0.03, 120.0));
        println!("  V4: 0–100 km/h {t100:.2} s, peak accel {accel:.3} g, brake {brake:.3} g, steer ±0.03 at 120 km/h {l:+.4} / {r:+.4} g, {top:.0} km/h after 20 s");
        assert!(accel > 0.3 && brake > 1.0 && t100 < 6.0 && top > 220.0, "{name}");
        assert!(l * r < 0.0 && (l + r).abs() < 0.02 * l.abs(), "{name}: {l} / {r}");
    }

    // No heap in V4 steps: 1,000 steps of both cars with every slider set, their wake trails stepped and read
    let mut cars = [
        car_at(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 0.0, 25.0, 50.0, &flat),
        car_at(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4, 0.0, 0.0, 50.0, &flat),
    ];
    let mut trails = [LagrangianWakeTrail::default(); 2];
    for c in &mut cars {
        c.set_v4_suspension_setup([40.0, 60.0], [50.0, -25.0]);
        c.set_v4_driveline_setup(-8.0, 6.0);
        c.set_v4_wing_clicks(3.0, -2.0);
        c.wind_world = Vec3::new(4.0, 0.0, 0.0);
    }
    // Counted from the first step: the aero map was built with the car
    assert!(cars.iter().all(|c| c.v4_aero.map.is_some()));
    let before = allocs();
    for _ in 0..1000u32 {
        for k in 0..2 {
            trails[k].step(&emitter_of(&cars[k]), [4.0, 0.0], DT);
        }
        for (k, c) in cars.iter_mut().enumerate() {
            let w = sample_wake_field(k, [c.position.x, c.position.z], [c.ez.x, c.ez.z], c.speed_ms(), &trails, 2, 0.0);
            c.set_v4_wake(w);
            c.set_aero_wake_state(Some(to_aero_wake(&w)), None, 1.0);
        }
        for c in &mut cars {
            let i = VehicleInputs { throttle: (0.3 + 0.5 * (50.0 - speed(c))).clamp(0.0, 1.0), steer: steer_to_line(c), ..Default::default() };
            c.step(DT, &i, &env);
        }
    }
    let n = allocs() - before;
    println!("V4 allocations over 1,000 steps x 2 cars with live wake trails: {n}");
    assert_eq!(n, 0);
    assert!(cars.iter().all(all_finite));
    let mut c = car(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 0.0, &flat);
    c.set_v4_driveline_setup(-8.0, 6.0);
    c.set_v4_wing_clicks(3.0, -2.0);
    let d = digest(&mut c, &env);
    println!("LC26 V4 digest with the ramps and clicks set ({} build): {d}", if cfg!(debug_assertions) { "debug" } else { "release" });
}


// ---- 5. down-shifts

/// A down-shift of a stop.
#[derive(Debug)]
struct DownShift {
    step: usize,
    /// How long the clutch is out (s).
    waited_s: f64,
    /// How far the engine is off the gear when the clutch bites, as a share of the gear's speed.
    off: f64,
    /// The most the engine then holds the half-shafts back by (N·m).
    held_back_nm: f64,
}

/// The down-shifts of a stop from 45 m/s at a held pedal, by the automatic or `by_hand`, the paddle pulled at those
/// steps. The car's data opens the throttle too little to meet a gear, as the MX-5 GT4's and the Ligier's do; its engine
/// has `inertia` of its own.
fn stop_down_the_gears(inertia: f64, by_hand: Option<&[usize]>) -> Vec<DownShift> {
    let mut config = CarPhysicsConfig::amg_gt3();
    config.engine.inertia *= inertia;
    let blip = config.gearbox.downshift.as_mut().and_then(|d| d.blip.as_mut()).expect("the AMG blips");
    blip.level = 0.3;
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(config, PhysicsModel::V4, 45.0, &flat);
    c.auto_shift = by_hand.is_none();
    let mut shifts: Vec<DownShift> = Vec::new();
    let mut open = false;
    let mut gear = c.gear;
    for step in 0..1600 {
        let mut inp = VehicleInputs { brake: 0.4, steer: steer_to_line(&c), ..VehicleInputs::default() };
        if by_hand.is_some_and(|at| at.contains(&step)) {
            inp.shift_down = Some(true);
        }
        c.step(DT, &inp, &env);
        if c.gear < gear {
            shifts.push(DownShift { step, waited_s: f64::NAN, off: f64::NAN, held_back_nm: 0.0 });
            open = true;
        }
        gear = c.gear;
        let Some(s) = shifts.last_mut() else { continue };
        if open && step > s.step + 2 && c.clutch_engagement > 0.02 {
            open = false;
            #[allow(clippy::cast_precision_loss)]
            {
                s.waited_s = (step - s.step) as f64 * DT;
            }
            s.off = (c.engine_omega / (c.driven_omega() * c.total_ratio()) - 1.0).abs();
        }
        if !open {
            let half = c.v4_drive.state.half_torque_nm;
            s.held_back_nm = s.held_back_nm.max(-(half[0] + half[1]));
        }
    }
    shifts
}

/// The automatic matches the revs on a down-shift, as a paddle box's control unit and a driver on heel and toe do: the
/// clutch bites with the engine at the gear's speed, so the driven wheels feel no more than the engine's own braking.
/// Shifted by hand at the same places with too small a blip, the wheels drag the engine up, and can still be locked.
#[test]
fn the_automatic_matches_the_revs_on_a_down_shift() {
    let auto = stop_down_the_gears(1.0, None);
    let at: Vec<usize> = auto.iter().map(|s| s.step).collect();
    let hand = stop_down_the_gears(1.0, Some(&at));
    println!("automatic {auto:#?}\nby hand {hand:#?}");
    assert!(auto.len() >= 2 && hand.len() == auto.len(), "{} shifts, {} by hand", auto.len(), hand.len());
    for (a, h) in auto.iter().zip(&hand) {
        assert!(a.off < 0.03, "the automatic's clutch bit {:.1} % off the gear", 100.0 * a.off);
        assert!(h.off > 0.05, "by hand the blip alone met the gear, {:.1} % off", 100.0 * h.off);
        assert!(h.held_back_nm > 1.5 * a.held_back_nm, "{:.0} N·m by hand, {:.0} by the automatic", h.held_back_nm, a.held_back_nm);
    }
}

/// The automatic's clutch waits for the engine, not for its time to run out: a light engine, which friction holds back
/// more than the blip reckons with, meets the gear all the same.
#[test]
fn the_automatic_s_clutch_is_soon_home() {
    for inertia in [0.3, 0.5, 1.0] {
        let shifts = stop_down_the_gears(inertia, None);
        println!("{inertia} of the inertia: {shifts:#?}");
        assert!(shifts.len() >= 2, "{} shifts", shifts.len());
        for s in &shifts {
            assert!(s.waited_s < 0.25 && s.off < 0.03, "{inertia} of the inertia: {s:?}");
        }
    }
}

// ---- a car sliding sideways

/// The air on a car: its drag, its force across the car (+ toward −x) and up it, and its yaw moment.
#[derive(Clone, Copy, Debug, PartialEq)]
struct AirOn {
    drag_n: f64,
    across: f64,
    up: f64,
    yaw_nm: f64,
}

impl AirOn {
    /// What is left across the car without the drag's part, in air moving across it at `v_side` of `speed`.
    fn side(&self, v_side: f64, speed: f64) -> f64 {
        self.across - self.drag_n * v_side / speed
    }

    fn values(&self) -> [f64; 4] {
        [self.drag_n, self.across, self.up, self.yaw_nm]
    }
}

/// The air on `still` sliding at `v_f` along its nose and `v_side` across it.
fn air_on(still: &VehiclePhysics, v_f: f64, v_side: f64) -> AirOn {
    air_on_turning(still, v_f, v_side, 0.0)
}

/// [`air_on`], the car turning at `yaw_rate` (rad/s).
fn air_on_turning(still: &VehiclePhysics, v_f: f64, v_side: f64, yaw_rate: f64) -> AirOn {
    let mut c = still.clone();
    let (x, z) = (c.ex, c.ez);
    c.velocity = Vec3::new(v_f * z.x + v_side * x.x, v_f * z.y + v_side * x.y, v_f * z.z + v_side * x.z);
    c.angular_velocity = Vec3::new(c.ey.x * yaw_rate, c.ey.y * yaw_rate, c.ey.z * yaw_rate);
    c.force = Vec3::ZERO;
    c.torque = Vec3::ZERO;
    if c.config.aero.rh_map.is_some() {
        c.apply_map_aero(DT / 4.0);
    } else {
        c.apply_aero_v4(DT / 4.0);
    }
    AirOn { drag_n: c.aero_drag_n, across: -c.force.dot(c.ex), up: c.force.dot(c.ey), yaw_nm: c.torque.dot(c.ey) }
}

/// [`air_on`] at `yaw_deg` of a 50 m/s slide.
fn air_at(still: &VehiclePhysics, yaw_deg: f64) -> AirOn {
    let (s, c) = det64::sin_cos(yaw_deg.to_radians());
    air_on(still, 50.0 * c, 50.0 * s)
}

/// Broadside, a car meets about three times the sideways air force it meets at 15° of yaw (Heald, NBS RP749, 1934),
/// drag and side force together, whether it rolls forward, back or not at all.
#[test]
fn a_car_sliding_sideways_meets_the_air_a_wind_tunnel_measures() {
    let flat = FlatGroundQuery::new(0.0);
    for (name, cfg) in CARS {
        let still = car(cfg(), PhysicsModel::V4, 0.0, &flat);
        let edge = air_at(&still, 15.0).across;
        for (deg, due) in [(20.0, 1.32), (30.0, 2.02), (50.0, 2.74), (75.0, 2.93), (90.0, 2.93), (105.0, 2.93), (150.0, 2.02)] {
            for side in [1.0, -1.0] {
                let got = side * air_at(&still, side * deg).across / edge;
                println!("{name} at {}°: {got:.3} times its 15° force, {due} due", side * deg);
                assert!((got / due - 1.0).abs() < 0.01, "{name} at {}°: {got:.3} times its 15° force, {due} due", side * deg);
            }
        }
    }
}

/// The air changes smoothly as a slide passes 15° of yaw, and as a car sliding sideways stops rolling forward and
/// starts to roll back.
#[test]
fn a_slide_s_air_has_no_steps() {
    let flat = FlatGroundQuery::new(0.0);
    for (name, cfg) in CARS {
        let still = car(cfg(), PhysicsModel::V4, 0.0, &flat);
        for side in [-1.0, 1.0] {
            let (a, b) = (air_at(&still, side * 14.999), air_at(&still, side * 15.001));
            for (x, y) in a.values().iter().zip(b.values()) {
                assert!((x - y).abs() < 2e-3 * x.abs(), "{name} at {}°: {a:?}, then {b:?}", 15.0 * side);
            }
        }
        let mut last = air_on(&still, 1.5, 30.0);
        for i in 1..=300 {
            let v_f = 1.5 - 0.01 * f64::from(i);
            let now = air_on(&still, v_f, 30.0);
            for (x, y) in last.values().iter().zip(now.values()) {
                assert!((x - y).abs() < 2.0, "{name} at {v_f:.2} m/s forward, 30 sideways: {last:?}, then {now:?}");
            }
            last = now;
        }
    }
}

/// The side force left after the drag's own sideways part never points into the wind, however little of it the car has.
#[test]
fn the_side_force_never_points_into_the_wind() {
    let flat = FlatGroundQuery::new(0.0);
    for (_, cfg) in CARS {
        for slope_area in [0.0, 0.05, 0.2, 1.0] {
            let mut config = cfg();
            config.aero.side_force_slope_area = Some(slope_area);
            let still = car(config, PhysicsModel::V4, 0.0, &flat);
            for deg in (-180..=180).step_by(5) {
                let s = det64::sin(f64::from(deg).to_radians());
                let got = air_at(&still, f64::from(deg));
                assert!(got.values().iter().all(|v| v.is_finite()) && got.side(s, 1.0) * s >= -1e-6 * got.drag_n, "slope {slope_area} m², {deg}°: {got:?}");
            }
        }
    }
}

/// An AMG whose aero is a ride-height map of its own, its drag still rising past 15° of yaw.
fn amg_with_its_own_aero_table() -> CarPhysicsConfig {
    let mut config = CarPhysicsConfig::amg_gt3();
    let flat = |v: f64| vec![vec![v; 2]; 2];
    let one = vec![[-90.0, 1.0], [90.0, 1.0]];
    config.aero.wings.clear();
    config.aero.side_force_pos_z = Some(-0.4);
    config.aero.rh_map = Some(AeroRideHeightMap {
        cl_a: 1.2,
        cd_a: 1.3,
        front_pickup_y: config.aero.floor_offset_y,
        rear_pickup_y: config.aero.floor_offset_y,
        rear_rh: vec![0.0, 0.2],
        front_rh: vec![0.0, 0.2],
        cl: flat(1.0),
        cd: flat(1.0),
        balance: flat(0.4),
        roll_cl: one.clone(),
        roll_cd: one.clone(),
        roll_balance: vec![[-90.0, 0.0], [90.0, 0.0]],
        yaw_cl: vec![[-90.0, 0.6], [-10.0, 0.9], [0.0, 1.0], [10.0, 0.9], [90.0, 0.6]],
        yaw_cd: vec![[-90.0, 2.0], [-10.0, 1.6], [0.0, 1.0], [10.0, 1.6], [90.0, 2.0]],
        yaw_balance: vec![[-90.0, 0.0], [90.0, 0.0]],
        front_delay_s: 0.0,
        rear_delay_s: 0.0,
        drag_delay_s: 0.0,
        active_aero: ActiveAero { d_cl_a_front: 0.0, d_cl_a_rear: 0.0, d_cd_a: 0.0 },
    });
    config
}

/// A car whose aero is a table of its own meets the same air as the others once it slides past 15°. Up to 15°, and on
/// V3 everywhere, its air is what it was, bit for bit.
#[test]
fn a_car_with_its_own_aero_table_meets_the_same_air_sideways() {
    let flat = FlatGroundQuery::new(0.0);
    let (v3, v4) = (PhysicsModel::V3, PhysicsModel::V4);
    // One car, so both physics read the same pose
    let as_v4 = car(amg_with_its_own_aero_table(), v4, 0.0, &flat);
    let mut as_v3 = as_v4.clone();
    as_v3.model = v3;
    let slide = |model: PhysicsModel, deg: f64, yaw_rate: f64| {
        let (s, c) = det64::sin_cos(deg.to_radians());
        air_on_turning(if model == v4 { &as_v4 } else { &as_v3 }, 50.0 * c, 50.0 * s, yaw_rate)
    };
    let edge = slide(v4, 15.0, 0.0).across;
    for (deg, due) in [(20.0, 1.32), (30.0, 2.02), (50.0, 2.74), (75.0, 2.93), (90.0, 2.93), (105.0, 2.93), (150.0, 2.02)] {
        let got = slide(v4, deg, 0.0).across / edge;
        println!("own table at {deg}°: {got:.3} times its 15° force, {due} due");
        assert!((got / due - 1.0).abs() < 0.01, "{deg}°: {got:.3} times its 15° force, {due} due");
    }
    for deg in (-290..=290).step_by(10).map(|d| f64::from(d) / 20.0) {
        for yaw_rate in [0.0, 0.2] {
            assert_eq!(slide(v4, deg, yaw_rate), slide(v3, deg, yaw_rate), "{deg}° at {yaw_rate} rad/s");
        }
    }
    // Turning, the yaw that counts is the side centre of pressure's: no step where that passes 15°
    let mut last = slide(v4, 13.0, 1.0);
    for i in 1..=400 {
        let deg = 13.0 + 0.01 * f64::from(i);
        let now = slide(v4, deg, 1.0);
        assert!((now.across - last.across).abs() < 0.003 * edge && (now.yaw_nm - last.yaw_nm).abs() < 0.003 * edge, "{deg:.2}°: {last:?}, then {now:?}");
        last = now;
    }
    // Spinning on the spot, only the centre of pressure meets air
    let spinning = air_on_turning(&as_v4, 0.0, 0.0, 6.0);
    assert!(spinning.values().iter().all(|v| v.is_finite()), "{spinning:?}");
    // V3's own law, untouched: the slope area times the sine, all the way round
    let broadside = slide(v3, 90.0, 0.0);
    let at_edge = slide(v3, 15.0, 0.0);
    let side = |a: &AirOn, deg: f64| a.across - a.drag_n * det64::sin(deg.to_radians());
    assert!((side(&broadside, 90.0) / side(&at_edge, 15.0) * det64::sin(15f64.to_radians()) - 1.0).abs() < 1e-9);
}

/// A car parked on its brakes in a 15 m/s crosswind feels a small steady push and stays where it is.
#[test]
fn a_parked_car_stands_still_in_a_crosswind() {
    let flat = FlatGroundQuery::new(0.0);
    for (name, cfg) in CARS {
        let mut c = car(cfg(), PhysicsModel::V4, 0.0, &flat);
        c.wind_world = Vec3::new(15.0, 0.0, 0.0);
        let inp = VehicleInputs { brake: 1.0, ..VehicleInputs::default() };
        let env = VehicleEnv::ground(&flat);
        let mut from = c.position;
        let mut push = [f64::INFINITY, f64::NEG_INFINITY];
        for step in 0..5000 {
            c.step(DT, &inp, &env);
            if step == 1500 {
                from = c.position;
            }
            if step >= 1500 {
                push = [push[0].min(c.v4_aero.side_n), push[1].max(c.v4_aero.side_n)];
            }
        }
        let crept = det64::hypot(c.position.x - from.x, c.position.z - from.z);
        println!("{name}: pushed {push:.1?} N, crept {:.3} mm in 7 s", 1000.0 * crept);
        assert!(push[0] > 50.0 && push[1] < 700.0 && push[1] - push[0] < 0.02 * push[1], "{name}: pushed {push:?} N");
        assert!(crept < 0.002, "{name} crept {:.1} mm", 1000.0 * crept);
    }
}
