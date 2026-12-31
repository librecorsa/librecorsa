//! The V4 tyre: the 3 × 5 enveloping patch over a kerb step, the rigid-ring belt's modes, pressure and stability, the
//! three-strip brush's trail and camber, and both cars under V4: their grip, their determinism and their heap.
//!
//! The allocation count is per thread (the test harness runs the tests side by side), so only the counted car's own
//! steps are seen.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::steering_torque::{brush_trail_share, rack_trail_share};
use lc_sim::v4::V4TyreState;
use lc_sim::v4::belt::{BeltLoads, BeltParams, RigidRingBelt};
use lc_sim::v4::brush_v4::{BrushV4Input, BrushV4Output, BrushV4Params, brush_v4, pneumatic_trail, rack_pneumatic_trail};
use lc_sim::v4::slide_v4::SLICK;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{EnvelopedContact, EnvelopingPatch3x5, FlatGroundQuery, GroundHit, GroundQuery};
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

// ---- 1. enveloping

/// Flat ground with a `step_m` rise for z > 0.
struct StepGround {
    flat: FlatGroundQuery,
    step_m: f64,
}

impl GroundQuery for StepGround {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let hit = self.flat.query(x, z, probe_y, out);
        if z > 0.0 {
            out.height += self.step_m;
        }
        hit
    }
}

#[test]
fn enveloping_filters_kerb_step() {
    let ground = StepGround { flat: FlatGroundQuery::new(0.0), step_m: 0.04 };
    let (radius, width, deflection) = (0.34, 0.315, 0.012);
    let patch = EnvelopingPatch3x5::for_tyre(radius, deflection, width);
    let a = patch.half_length;
    let (v, dt) = (50.0, 0.0005);
    let n = 400;
    let mut ray = Vec::with_capacity(n);
    let mut env = Vec::with_capacity(n);
    let mut zs = Vec::with_capacity(n);
    let mut out = EnvelopedContact { hit: GroundHit::default(), slope_eff: 0.0, road_camber_eff: 0.0, strip_dz: [0.0; 3], kerb_fraction: 0.0, hits: 0 };
    for k in 0..n {
        let z = -0.5 + v * dt * f64::from(u32::try_from(k).unwrap());
        let mut h = GroundHit::default();
        assert!(ground.query(0.0, z, 1.0, &mut h));
        ray.push(h.height);
        assert!(patch.envelope(&ground, 0.0, z, 1.0, 0.0, 1.0, &mut out));
        env.push(out.hit.height);
        zs.push(z);
    }
    let peak_acc = |y: &[f64]| (1..y.len() - 1).map(|k| ((y[k + 1] - 2.0 * y[k] + y[k - 1]) / (dt * dt)).abs()).fold(0.0, f64::max);
    let (acc_ray, acc_env) = (peak_acc(&ray), peak_acc(&env));
    println!("kerb step 40 mm at 50 m/s: a = {a:.4} m; peak vertical accel single ray {acc_ray:.0} m/s², enveloped {acc_env:.0} m/s² ({:.2}x)", acc_env / acc_ray);
    assert!(acc_env < 0.5 * acc_ray, "{acc_env} vs {acc_ray}");
    // The rise starts no earlier than a before the edge and ends no later than a after it, monotone between
    let mut last = 0.0;
    for (k, &z) in zs.iter().enumerate() {
        let y = env[k];
        assert!(y >= last - 1e-12, "not monotone at z {z}");
        last = y;
        if z < -a - 1e-9 {
            assert!(y.abs() < 1e-12, "rose early at z {z}: {y}");
        }
        if z > a + 1e-9 {
            assert!((y - 0.04).abs() < 1e-12, "late at z {z}: {y}");
        }
    }
    let ramp = zs.iter().zip(&env).filter(|(_, y)| **y > 1e-9 && **y < 0.04 - 1e-9).count();
    println!("  ramp samples {ramp} over 2a = {:.3} m ({} steps)", 2.0 * a, (2.0 * a / (v * dt)).round());
    assert!(ramp >= 3, "{ramp}");
}

// ---- 2. belt

fn belts() -> [(&'static str, BeltParams, f64); 5] {
    [
        ("GT3 front", BeltParams::for_tyre(0.34, 0.2413, 0.315), 26.3),
        ("GT3 rear", BeltParams::for_tyre(0.3525, 0.2413, 0.325), 26.3),
        ("LC26 front", BeltParams::for_tyre(0.3525, 0.2286, 0.28), 23.5),
        ("LC26 rear", BeltParams::for_tyre(0.355, 0.2286, 0.375), 21.5),
        ("13-inch F1 (2007)", BeltParams::for_tyre(0.33, 0.1651, 0.27), 20.0),
    ]
}

#[test]
fn belt_resonance_pressure_and_stability() {
    for (name, p, opt) in belts() {
        let f = p.natural_frequencies_hz(opt, opt);
        println!("{name}: mass {:.2} kg; modes x {:.1} y {:.1} z {:.1} roll {:.1} wind-up {:.1} yaw {:.1} Hz", p.mass_kg, f[0], f[1], f[2], f[3], f[4], f[5]);
        for v in f {
            assert!((51.0..=85.0).contains(&v), "{name}: {v} Hz");
        }
        // Puncture (2 psi) < −25 % < optimum < +25 %, every spring
        let ks: Vec<[f64; 6]> = [2.0, 0.75 * opt, opt, 1.25 * opt].iter().map(|&psi| p.stiffness(psi, opt)).collect();
        for axis in 0..6 {
            for w in ks.windows(2) {
                assert!(w[0][axis] < w[1][axis], "{name} axis {axis}: {} !< {}", w[0][axis], w[1][axis]);
            }
            assert!(ks[0][axis] > 0.0 && ks[0][axis].is_finite());
        }
    }
    let p13 = belts()[4].1;
    let p18 = belts()[0].1;
    assert!(p13.base_freq_hz < p18.base_freq_hz, "the 13-inch sidewall is the softer");

    // 2,000 steps at 2 kHz and at 1 kHz, 100 m/s, the tyre spinning, over 50 mm kerbs every 1.5 m, with lateral and
    // longitudinal loads swinging: every state stays bounded and finite
    for (name, p, opt) in belts() {
        let k = p.stiffness(opt, opt);
        let k_v = 260_000.0;
        let k_t = k_v * k[2] / (k[2] - k_v).max(0.2 * k[2]);
        let radius = 0.33;
        let omega = 100.0 / radius;
        for dt in [0.0005, 0.001] {
            let mut b = RigidRingBelt::default();
            let mut peak = [0.0f64; 4];
            for s in 0..2000 {
                let t = f64::from(s) * dt;
                let x = (100.0 * t) % 1.5;
                let kerb = if x < 0.5 { 0.05 * det64::sin(std::f64::consts::PI * x / 0.5) } else { 0.0 };
                let tread = 0.015 + kerb - b.disp[2];
                let fz = (k_t * tread - 500.0 * b.vel[2]).max(0.0);
                let fy = 0.8 * fz * det64::sin(40.0 * t);
                let fx = 0.3 * fz * det64::cos(25.0 * t);
                let loads = BeltLoads::at_patch(fx, fy, fz, radius - 0.015, 0.0, -0.02 * fy);
                let r = b.step(&p, &k, &loads, omega, dt);
                for v in b.disp.iter().chain(&b.rot).chain(&b.vel).chain(&b.ang_vel) {
                    assert!(v.is_finite(), "{name} dt {dt}: not finite at step {s}");
                }
                peak[0] = peak[0].max(b.disp.iter().fold(0.0, |m: f64, v| m.max(v.abs())));
                peak[1] = peak[1].max(b.rot.iter().fold(0.0, |m: f64, v| m.max(v.abs())));
                peak[2] = peak[2].max(b.ang_vel.iter().fold(0.0, |m: f64, v| m.max(v.abs())));
                peak[3] = peak[3].max(r.fz_rim.abs());
            }
            println!(
                "  {name} dt {dt}: peak disp {:.2} mm, rot {:.4} rad, ang vel {:.1} rad/s, rim load {:.0} N",
                peak[0] * 1e3,
                peak[1],
                peak[2],
                peak[3]
            );
            assert!(peak[0] < 0.03 && peak[1] < 0.2 && peak[2] < 200.0 && peak[3] < 60_000.0, "{name} dt {dt}: {peak:?}");
        }
    }
}

// ---- 3. brush

fn brush(tan_alpha: f64, tan_camber: f64) -> BrushV4Output {
    let p = BrushV4Params { tan_peak: 0.12, long_stiffness_mult: 1.15, half_length_m: 0.08, width_m: 0.315, slide: SLICK, strip_rate_n_m: 87_000.0 };
    let i = BrushV4Input {
        fz: 4000.0,
        mu_x: 1.7,
        mu_y: 1.8,
        tan_alpha,
        tan_alpha_camber: tan_camber,
        inward: -1.0,
        shares: [0.38, 0.34, 0.28],
        vsy: 50.0 * tan_alpha,
        ..Default::default()
    };
    let mut o = BrushV4Output::default();
    brush_v4(&p, &i, &mut o);
    o
}

#[test]
fn brush_v4_trail_and_smooth_camber() {
    // Sweep 0–20°: |Fy| rises to its peak; the trail falls from a/3 and is gone by the peak; |Mz| peaks first
    let mut best_fy = (0.0, 0.0);
    let mut best_mz = (0.0, 0.0);
    let mut last_trail = f64::INFINITY;
    let mut trail_gone_at = f64::NAN;
    for k in 0..=2000 {
        let deg = 20.0 * f64::from(k) / 2000.0;
        let o = brush(det64::tan(deg.to_radians()), 0.0);
        if o.fy.abs() > best_fy.1 {
            best_fy = (deg, o.fy.abs());
        }
        if o.mz_align.abs() > best_mz.1 {
            best_mz = (deg, o.mz_align.abs());
        }
        assert!(o.pneumatic_trail_m <= last_trail + 1e-12, "trail rose at {deg}°");
        last_trail = o.pneumatic_trail_m;
        if trail_gone_at.is_nan() && k > 0 && o.pneumatic_trail_m < 1e-9 {
            trail_gone_at = deg;
        }
    }
    println!(
        "brush sweep: |Fy| peak {:.0} N at {:.2}°, |Mz| peak {:.1} N m at {:.2}°, trail zero from {:.2}°, a/3 = {:.4} m",
        best_fy.1, best_fy.0, best_mz.1, best_mz.0, trail_gone_at, 0.08 / 3.0
    );
    assert!(best_mz.0 < best_fy.0, "Mz peaks at {}° after Fy at {}°", best_mz.0, best_fy.0);
    // By the Fy peak the trail has mostly collapsed; it is gone once the strips slide, together (each strip's tread
    // stiffness follows its load) at θ = 1: tan α = tan α_peak
    let trail_at_peak = brush(det64::tan(best_fy.0.to_radians()), 0.0).pneumatic_trail_m;
    let gone = det64::atan(0.12).to_degrees();
    println!("  trail at the Fy peak {:.5} m ({:.1} % of a/3); all strips sliding from {gone:.2}°", trail_at_peak, 100.0 * trail_at_peak / (0.08 / 3.0));
    assert!(trail_at_peak < 0.1 * 0.08 / 3.0, "{trail_at_peak}");
    assert!((trail_gone_at - gone).abs() < 0.02, "trail gone at {trail_gone_at}°, θ = 1 at {gone}°");
    assert!((brush(1e-9, 0.0).pneumatic_trail_m - 0.08 / 3.0).abs() < 1e-4);

    // At −3° of camber, tan α from −1e-6 to +1e-6: Fy and Mz are C¹ (no step in value or slope through zero slip)
    let tan_cam = 0.134 * det64::sin((-3.0f64).to_radians());
    let d = 1e-8;
    let mut slopes = Vec::new();
    for k in -10..=10 {
        let t = 1e-7 * f64::from(k);
        let (a, b, c) = (brush(t - d, tan_cam), brush(t, tan_cam), brush(t + d, tan_cam));
        for v in [b.fy, b.mz_align] {
            assert!(v.is_finite());
        }
        // Continuity: the change over 2d is of the slope's size
        let s_fy = (c.fy - a.fy) / (2.0 * d);
        let s_mz = (c.mz_align - a.mz_align) / (2.0 * d);
        slopes.push((s_fy, s_mz));
    }
    let (f0, m0) = slopes[10];
    for (k, (sf, sm)) in slopes.iter().enumerate() {
        assert!((sf - f0).abs() < 1e-3 * f0.abs(), "Fy slope jumps at {k}: {sf} vs {f0}");
        assert!((sm - m0).abs() < 1e-3 * m0.abs().max(1.0), "Mz slope jumps at {k}: {sm} vs {m0}");
    }
    let o = brush(0.0, tan_cam);
    println!("camber −3° at zero slip: Fy {:.1} N (toward the lean: {}), Mz {:.2} N m; dFy/dtanα {f0:.0} N, dMz/dtanα {m0:.1} N m", o.fy, o.fy < 0.0, o.mz_align);
    assert!(o.fy < 0.0, "a lean to the right pushes right");
}

// ---- 4. cars

fn js_hypot(a: f64, b: f64) -> f64 {
    det64::sqrt(a * a + b * b)
}

const DT: f64 = 0.002;

fn car(config: CarPhysicsConfig, model: PhysicsModel, v0: f64, ground: &FlatGroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, v0, false, ground, None);
    c
}

#[derive(Debug, Default, Clone, Copy)]
struct Sanity {
    accel_g: f64,
    brake_g: f64,
    lat_g: f64,
    lat_g_mirror: f64,
    /// Steady lateral g at a small steer, left and right (signed).
    lin_g: f64,
    lin_g_mirror: f64,
}

/// Peak acceleration (g) along the car's forward (`along`) or left (`!along`) axis over `steps` steps of `inp(step, car)`.
fn peak_g(c: &mut VehiclePhysics, env: &VehicleEnv<'_>, steps: usize, along: bool, inp: &dyn Fn(usize, &VehiclePhysics) -> VehicleInputs) -> f64 {
    let mut prev = c.velocity;
    let mut peak = 0.0f64;
    // A 50 ms average, so a single sub-step's jolt does not count as grip
    let mut window = [0.0f64; 25];
    for s in 0..steps {
        let i = inp(s, c);
        c.step(DT, &i, env);
        let v = c.velocity;
        let a = [(v.x - prev.x) / DT, (v.y - prev.y) / DT, (v.z - prev.z) / DT];
        prev = v;
        let axis = if along { c.ez } else { c.ex };
        window[s % 25] = (a[0] * axis.x + a[1] * axis.y + a[2] * axis.z) / 9.80665;
        if s >= 25 {
            let m = window.iter().sum::<f64>() / 25.0;
            peak = peak.max(m.abs());
        }
    }
    peak
}

fn sanity(config: fn() -> CarPhysicsConfig, model: PhysicsModel, corner_kmh: f64, brake_kmh: f64) -> Sanity {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut s = Sanity::default();
    // Launch from rest
    let mut c = car(config(), model, 0.0, &ground);
    s.accel_g = peak_g(&mut c, &env, 1500, true, &|_, _| VehicleInputs { throttle: 1.0, ..Default::default() });
    // Stop from speed
    let mut c = car(config(), model, brake_kmh / 3.6, &ground);
    s.brake_g = peak_g(&mut c, &env, 1000, true, &|_, c| VehicleInputs { brake: if c.velocity.length() > 5.0 { 1.0 } else { 0.0 }, ..Default::default() });
    // A slow steer ramp at a held speed, both ways
    let corner = |sign: f64| {
        let mut c = car(config(), model, corner_kmh / 3.6, &ground);
        let target = corner_kmh / 3.6;
        peak_g(&mut c, &env, 2500, false, &|k, c| {
            let v = c.velocity.length();
            let throttle = (0.3 + 0.5 * (target - v)).clamp(0.0, 1.0);
            let steer = sign * (0.3 * f64::from(u32::try_from(k).unwrap()) / 2500.0);
            VehicleInputs { throttle, steer, ..Default::default() }
        })
    };
    s.lat_g = corner(1.0);
    s.lat_g_mirror = corner(-1.0);
    // Below the limit: a small steer held at speed, the last half second's mean lateral acceleration
    let steady = |steer: f64| {
        let mut c = car(config(), model, corner_kmh / 3.6, &ground);
        let target = corner_kmh / 3.6;
        let mut prev = c.velocity;
        let mut sum = 0.0;
        for k in 0..1500 {
            let v = c.velocity.length();
            let throttle = (0.3 + 0.5 * (target - v)).clamp(0.0, 1.0);
            c.step(DT, &VehicleInputs { throttle, steer, ..Default::default() }, &env);
            let a = c.velocity;
            if k >= 1250 {
                sum += ((a.x - prev.x) * c.ex.x + (a.y - prev.y) * c.ex.y + (a.z - prev.z) * c.ex.z) / DT / 9.80665;
            }
            prev = a;
        }
        sum / 250.0
    };
    s.lin_g = steady(0.03);
    s.lin_g_mirror = steady(-0.03);
    s
}

/// Kerbs along the road: 50 mm high, 3 m long every 15 m, from `edge_x` outward, so one side's tyres climb on and off
/// them and straddle their edge. Not smooth: the patch samples it point by point.
struct KerbGround {
    flat: FlatGroundQuery,
    edge_x: f64,
}

impl KerbGround {
    /// Kerbs whose edge runs 50 mm inboard of `c`'s outermost +x wheel centre, under its tread.
    fn under(c: &VehiclePhysics) -> Self {
        let x = c.wheels.iter().map(|w| w.hardpoint_world.x).fold(f64::NEG_INFINITY, f64::max);
        Self { flat: FlatGroundQuery::new(0.0), edge_x: x - 0.05 }
    }
}

impl GroundQuery for KerbGround {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let hit = self.flat.query(x, z, probe_y, out);
        if x > self.edge_x && z.rem_euclid(15.0) > 5.0 && z.rem_euclid(15.0) < 8.0 {
            out.height += 0.05;
        }
        hit
    }
}

/// The drive the digests hash: full throttle, a brake, a steer weave of `weave` (rack share).
fn drive_input(s: u32, weave: f64) -> VehicleInputs {
    let t = f64::from(s) / 1500.0;
    VehicleInputs {
        throttle: if t < 0.5 { 1.0 } else { 0.2 },
        brake: if (0.5..0.7).contains(&t) { 0.7 } else { 0.0 },
        steer: weave * det64::sin(t * 9.0),
        ..Default::default()
    }
}

/// SHA-256 of every step's position, velocity, wheel loads and belt states over 1,500 steps of [`drive_input`].
fn drive_digest(c: &mut VehiclePhysics, env: &VehicleEnv<'_>, weave: f64) -> String {
    let mut h = Sha256::new();
    for s in 0..1500u32 {
        c.step(DT, &drive_input(s, weave), env);
        for v in [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z] {
            h.update(v.to_bits().to_le_bytes());
        }
        for w in &c.wheels {
            h.update(w.fz.to_bits().to_le_bytes());
            h.update(w.fy.to_bits().to_le_bytes());
        }
        for b in &c.v4.belts {
            h.update(b.disp[2].to_bits().to_le_bytes());
        }
    }
    format!("{:x}", h.finalize())
}

fn run_digest(config: fn() -> CarPhysicsConfig, v0: f64) -> String {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    drive_digest(&mut car(config(), PhysicsModel::V4, v0, &ground), &env, 0.1)
}

/// Over the kerbs at `kmh`, straight: the peak patch load over the static, the hub's and belts' extremes and the
/// largest strip height seen; panics on a non-finite state.
fn kerb_run(c: &mut VehiclePhysics, env: &VehicleEnv<'_>, kmh: f64, steps: u32) -> [f64; 4] {
    let target = kmh / 3.6;
    let static_fz = c.wheels.iter().map(|w| w.fz).fold(0.0, f64::max).max(1.0);
    let mut peak = [0.0f64; 4];
    for _ in 0..steps {
        let v = c.velocity.length();
        let throttle = (0.3 + 0.5 * (target - v)).clamp(0.0, 1.0);
        c.step(DT, &VehicleInputs { throttle, ..Default::default() }, env);
        for (i, w) in c.wheels.iter().enumerate() {
            let b = &c.v4.belts[i];
            for v in [w.fz, w.fx, w.fy, w.hub_y, w.hub_vy].iter().chain(&b.disp).chain(&b.rot).chain(&b.vel).chain(&b.ang_vel) {
                assert!(v.is_finite(), "not finite");
            }
            peak[0] = peak[0].max(w.fz / static_fz);
            peak[1] = peak[1].max(b.disp.iter().fold(0.0, |m: f64, v| m.max(v.abs())));
            peak[2] = peak[2].max(w.hub_vy.abs());
            peak[3] = peak[3].max(c.v4.strip_dz[i].iter().fold(0.0, |m: f64, v| m.max(v.abs())));
        }
    }
    peak
}

/// A car, its config, its cornering and braking speeds (km/h) and its V4 lateral grip band (g).
type CarCase = (&'static str, fn() -> CarPhysicsConfig, f64, f64, (f64, f64));

#[test]
fn v4_car_sanity_and_zero_alloc() {
    let cars: [CarCase; 2] = [
        ("AMG GT3", CarPhysicsConfig::amg_gt3, 120.0, 200.0, (1.5, 1.9)),
        ("LC26", CarPhysicsConfig::lc26_tuned, 220.0, 300.0, (3.5, 5.0)),
    ];
    for (name, cfg, corner_kmh, brake_kmh, (lo, hi)) in cars {
        let v3 = sanity(cfg, PhysicsModel::V3, corner_kmh, brake_kmh);
        let v4 = sanity(cfg, PhysicsModel::V4, corner_kmh, brake_kmh);
        println!("{name} (corner {corner_kmh} km/h, brake from {brake_kmh} km/h):");
        println!("           accel g   brake g   peak lateral g (+steer / −steer)   steer ±0.03 lateral g");
        for (m, r) in [("V3", v3), ("V4", v4)] {
            println!(
                "  {m}   {:9.3} {:9.3} {:9.3} / {:.3} ({:+.1} %)       {:+.4} / {:+.4}",
                r.accel_g,
                r.brake_g,
                r.lat_g,
                r.lat_g_mirror,
                100.0 * (r.lat_g - r.lat_g_mirror) / r.lat_g,
                r.lin_g,
                r.lin_g_mirror
            );
        }
        assert!((lo..=hi).contains(&v4.lat_g), "{name} V4 lateral {} g outside {lo}–{hi}", v4.lat_g);
        assert!((lo..=hi).contains(&v4.lat_g_mirror), "{name} V4 lateral {} g outside {lo}–{hi}", v4.lat_g_mirror);
        // The mirror: a small steer either way turns the car either way by the same amount
        assert!(v4.lin_g * v4.lin_g_mirror < 0.0, "{name} V4 small steer {} / {}", v4.lin_g, v4.lin_g_mirror);
        assert!((v4.lin_g + v4.lin_g_mirror).abs() < 0.01 * v4.lin_g.abs(), "{name} V4 mirror {} / {}", v4.lin_g, v4.lin_g_mirror);
        // At the limit, within 3 % (the car's own asymmetry and where the slow ramp catches the peak)
        assert!((v4.lat_g - v4.lat_g_mirror).abs() < 0.03 * v4.lat_g, "{name} V4 left/right {} / {}", v4.lat_g, v4.lat_g_mirror);
        assert!(v4.accel_g > 0.3 && v4.brake_g > 1.0, "{name} V4 {v4:?}");
        // Two runs, the same bits
        let (d1, d2) = (run_digest(cfg, 0.0), run_digest(cfg, 0.0));
        println!("  V4 drive digest {d1}");
        assert_eq!(d1, d2, "{name}: two V4 runs differ");
        // Clearing the dynamic state (every reset does) clears the V4 tyre's own: belts, slip lags, probe. (A car driven
        // and reset is not bit for bit a fresh one under either model: some V3 wheel, kerb-hit and power-unit state
        // outlives a reset.)
        let ground = FlatGroundQuery::new(0.0);
        let env = VehicleEnv::ground(&ground);
        let mut c = car(cfg(), PhysicsModel::V4, 0.0, &ground);
        drive_digest(&mut c, &env, 0.1);
        assert_ne!(c.v4, V4TyreState::default());
        c.clear_dynamic_state();
        assert_eq!(c.v4, V4TyreState::default(), "{name}: clear_dynamic_state left V4 tyre state behind");

        // Over kerbs (the 15-sample patch, strips at different heights, the belt over steps), at 2 kHz and in AI-lite
        // (1 kHz, probing every other step): the first 1.2 s, two to five kerbs, before the unsteered car is knocked
        // off their line
        let kerbs = KerbGround::under(&car(cfg(), PhysicsModel::V4, 0.0, &ground));
        let kenv = VehicleEnv::ground(&kerbs);
        for ai_lite in [false, true] {
            let run = |model| {
                let mut c = car(cfg(), model, corner_kmh / 3.6, &FlatGroundQuery::new(0.0));
                c.ai_lite_physics = ai_lite;
                kerb_run(&mut c, &kenv, corner_kmh, 600)
            };
            let (r3, pk) = (run(PhysicsModel::V3), run(PhysicsModel::V4));
            println!(
                "  over 50 mm kerbs at {corner_kmh} km/h{}: peak fz V3 {:.2}x / V4 {:.2}x static, hub V3 {:.2} / V4 {:.2} m/s, V4 belt {:.2} mm, strip dz {:.1} mm",
                if ai_lite { " (AI-lite)" } else { "" },
                r3[0],
                pk[0],
                r3[2],
                pk[2],
                pk[1] * 1e3,
                pk[3] * 1e3
            );
            assert!(pk[0] < 1.3 * r3[0] && pk[2] < 1.3 * r3[2] && pk[1] < 0.035, "{name} kerbs: V4 {pk:?}, V3 {r3:?}");
            // AI-lite cars probe at the hub alone, as under V3; the player's patch sees the kerb's edge across its strips
            if !ai_lite {
                assert!(pk[3] > 0.003, "{name}: the strips never saw the kerb's edge");
            }
        }
        let kd = |_: ()| {
            let mut c = car(cfg(), PhysicsModel::V4, 0.0, &FlatGroundQuery::new(0.0));
            drive_digest(&mut c, &kenv, 0.1)
        };
        assert_eq!(kd(()), kd(()), "{name}: two V4 kerb runs differ");

        // Parked: from rest, no input, the car holds still and its tyre forces settle
        let mut c = car(cfg(), PhysicsModel::V4, 0.0, &ground);
        let p0 = c.position;
        let mut late = 0.0f64;
        for s in 0..1000 {
            c.step(DT, &VehicleInputs::default(), &env);
            if s >= 900 {
                late = late.max(c.wheels.iter().map(|w| js_hypot(w.fx, w.fy) / w.fz.max(1.0)).fold(0.0, f64::max));
            }
        }
        let drift = js_hypot(c.position.x - p0.x, c.position.z - p0.z);
        println!("  V4 parked 2 s: drift {:.3} mm, speed {:.5} m/s, last 0.2 s peak |F|/Fz {late:.5}", drift * 1e3, c.velocity.length());
        assert!(drift < 0.002 && c.velocity.length() < 0.01 && late < 0.02, "{name} parked: drift {drift}, |F|/Fz {late}");
    }

    // No heap in a V4 step: a thousand 500 Hz steps of four sub-steps each, both cars, over the kerbs
    let flat = FlatGroundQuery::new(0.0);
    let ground = KerbGround::under(&car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4, 0.0, &flat));
    let env = VehicleEnv::ground(&ground);
    let mut cars = [car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4, 0.0, &flat), car(CarPhysicsConfig::lc26_tuned(), PhysicsModel::V4, 250.0 / 3.6, &flat)];
    for c in &mut cars {
        c.step(DT, &VehicleInputs::default(), &env);
    }
    let before = allocs();
    for s in 0..1000u32 {
        let t = f64::from(s) / 1000.0;
        let i = VehicleInputs {
            throttle: if t < 0.4 { 1.0 } else { 0.5 },
            brake: if (0.4..0.6).contains(&t) { 0.8 } else { 0.0 },
            steer: 0.15 * det64::sin(t * 12.0),
            ..Default::default()
        };
        for c in &mut cars {
            c.step(DT, &i, &env);
        }
    }
    let n = allocs() - before;
    println!("V4 allocations over 1,000 steps x 2 cars: {n}");
    assert_eq!(n, 0);
    for c in &cars {
        assert!(c.velocity.length().is_finite() && c.wheels.iter().all(|w| w.fz.is_finite()));
    }
}

#[test]
fn v4_rack_trail_is_progressive_and_rack_only() {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    // Dry steer ramp on AMG GT3 at 120 km/h: measure bare patch Mz vs blended rack Mz across θ
    let run_ramp = |water_mm: f64| {
        let mut c = car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4, 120.0 / 3.6, &ground);
        c.water_mm = water_mm;
        let target = 120.0 / 3.6;
        let mut samples: Vec<(f64, f64, f64, f64, f64, f64)> = Vec::new();
        for k in 0..2200u32 {
            let v = c.velocity.length();
            let throttle = (0.3 + 0.5 * (target - v)).clamp(0.0, 1.0);
            let steer = 0.28 * f64::from(k) / 2200.0;
            c.step(DT, &VehicleInputs { throttle, steer, ..Default::default() }, &env);
            let w = &c.wheels[0];
            let th = w.combined_slip;
            if k % 20 == 0 && w.fz > 1000.0 && th > 0.05 && th < 1.3 {
                let raw_mz = c.v4.patch_mz[0];
                let rack_mz = w.mz_rack;
                samples.push((th, w.slip_angle_rad.abs().to_degrees(), w.pneumatic_trail_m * 1e3, raw_mz, rack_mz, c.telemetry.ffb_torque_norm));
            }
        }
        samples
    };

    let dry = run_ramp(0.0);
    let wet = run_ramp(2.5);
    assert!(!dry.is_empty() && !wet.is_empty());

    println!("AMG GT3 V4 front-left dry ramp (θ, α°, t_bare mm, Mz_bare Nm, Mz_rack Nm, ratio, ffb_norm):");
    let mut checked_mid = 0usize;
    let mut checked_high = 0usize;
    let mut peak_bare = (0.0, 0.0);
    let mut peak_rack = (0.0, 0.0);
    for &(th, deg, t_bare_mm, raw_mz, rack_mz, ffb) in &dry {
        if raw_mz.abs() > peak_bare.1 {
            peak_bare = (th, raw_mz.abs());
        }
        if rack_mz.abs() > peak_rack.1 {
            peak_rack = (th, rack_mz.abs());
        }
        if (0.25..0.85).contains(&th) && raw_mz.abs() > 0.5 {
            let want_ratio = rack_trail_share(th, false) / brush_trail_share(th);
            let got_ratio = rack_mz / raw_mz;
            assert!((got_ratio - want_ratio).abs() < 1e-6, "dry θ={th:.3}: ratio {got_ratio:.6} vs {want_ratio:.6}");
            if (0.45..0.55).contains(&th) {
                checked_mid += 1;
            }
            if (0.70..0.80).contains(&th) {
                checked_high += 1;
            }
        }
        if th >= 1.0 {
            assert!(rack_mz.abs() < 1e-12 && raw_mz.abs() < 1e-12, "past peak θ={th:.3}: rack {rack_mz}, raw {raw_mz}");
        }
        if deg > 0.5 && (checked_mid <= 2 || th > 0.25) {
            let ratio = if raw_mz.abs() > 1e-6 { rack_mz / raw_mz } else { 0.0 };
            println!("  θ={th:.3} α={deg:5.2}° t_bare={t_bare_mm:5.2} mm  Mz_bare={raw_mz:6.2}  Mz_rack={rack_mz:6.2} ({ratio:.2}x)  ffb={ffb:+.4}");
        }
    }
    println!("  peaks: Mz_bare {:.2} Nm @ θ={:.3}, Mz_rack {:.2} Nm @ θ={:.3}", peak_bare.1, peak_bare.0, peak_rack.1, peak_rack.0);
    assert!(checked_mid > 0 && checked_high > 0, "ramp should sample mid and high θ");
    assert!(peak_rack.0 > peak_bare.0, "rack Mz should peak later than bare brush: {} vs {}", peak_rack.0, peak_bare.0);
    assert!(peak_rack.1 > 1.2 * peak_bare.1, "rack Mz peak {} vs bare {}", peak_rack.1, peak_bare.1);

    // Wet: water wedge shortens patch half-length once; ratio rack/bare stays identical to dry (no double wet penalty)
    let mut wet_checked = 0usize;
    for &(th, _deg, _t_bare_mm, raw_mz, rack_mz, _ffb) in &wet {
        if (0.20..0.85).contains(&th) && raw_mz.abs() > 0.5 {
            let want_ratio = rack_trail_share(th, false) / brush_trail_share(th);
            let got_ratio = rack_mz / raw_mz;
            assert!((got_ratio - want_ratio).abs() < 1e-6, "wet θ={th:.3}: ratio {got_ratio:.6} vs {want_ratio:.6}");
            wet_checked += 1;
        }
    }
    assert!(wet_checked > 0, "wet ramp should sample moderate slip");
    let wet_peak_rack = wet.iter().map(|s| s.4.abs()).fold(0.0, f64::max);
    assert!(wet_peak_rack > 0.0 && wet_peak_rack < 0.7 * peak_rack.1, "wet peak {wet_peak_rack:.2} vs dry {:.2}", peak_rack.1);

    // Static reference comparison on AMG GT3 front parameters (Fz = 4.5 kN, a = 0.085 m)
    let a = 0.085;
    for th in [0.3, 0.5, 0.75, 1.0, 1.5] {
        let tb = pneumatic_trail(a, th);
        let tr = rack_pneumatic_trail(a, th);
        assert!(tr >= tb, "θ={th}: {tr} < {tb}");
    }
}
