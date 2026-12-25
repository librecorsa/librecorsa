//! The V4 soak: 100 deterministic scenarios on the V4 physics, each checked on every step for every car: nothing
//! non-finite, the body's speed under 160 m/s, its angular rate under 80 rad/s and its height within 100 m.
//!
//! | group | scenarios | what |
//! |-------|-----------|------|
//! | a | 20 | twenty-car packs on Istanbul Park (the real collider, barriers and AI track), 10 with every car on four 2 kHz substeps and 10 hybrid (the player's car on four, the AI on two); a flat-ground column without the circuit's files |
//! | b | 15 | the LC26 at 300–330 km/h over Istanbul Park's fastest kerbs (flat ground without the files), lowered and on soft or stiff springs so the plank touches |
//! | c | 15 | the LC26 at 360 km/h through 1.0..5.0 mm of standing water, weaving |
//! | d | 15 | a front or a rear tyre punctured mid-stint at speed, slow leak to blow-out, both cars |
//! | e | 15 | flat-out shifts up, brake-and-downshift with the store empty (MGU-K harvesting its most), a steering weave |
//! | f | 10 | three-car trains in crosswinds up to 12 m/s, each car in the trails of the cars ahead |
//! | g | 10 | the corners of the six V4 setup fields (heave inerters, damper knees, diff ramps) with the wings at ±25 clicks |
//!
//! Release runs all 100 for their full length; debug (`cargo test` without `--release`) runs them shorter
//! ([`Budget`]) and only packs 0, 9, 10 and 19 of group a ([`DEBUG_PACKS`]: each V4 car samples its aero map at spawn,
//! a quarter of a second unoptimised), 84 scenarios. One scenario is run twice and must give the same state digest, and a twenty-car V4 pack, stepped
//! from inside a rayon pool, is counted for heap allocations after the soak: none on any step.
//!
//! The circuit's files are not in git (as `ai_autonomous_race`'s): without them groups a and b run on flat ground,
//! unless `LC_TRACK_REQUIRE_ISTANBUL=1`, which fails the test instead.

use std::alloc::{GlobalAlloc, Layout, System};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample, circuit_air_density_at, resample_periodic};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::setup_wire::{ChassisSetup, encode_chassis_setup_wire_array};
use lc_sim::vehicle::VehicleInputs;
use serde_json::Value;
use sha2::{Digest, Sha256};

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);

// SAFETY: forwards every call to the system allocator unchanged; only counts.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::SeqCst);
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::SeqCst);
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::SeqCst);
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

/// Steps (500 Hz) per scenario in each group.
struct Budget {
    pack: u32,
    kerb: u32,
    wet: u32,
    puncture: u32,
    shift: u32,
    wind: u32,
    setup: u32,
    /// The counted pack's steps.
    counted: u32,
}

const RELEASE: Budget = Budget { pack: 1500, kerb: 750, wet: 1500, puncture: 2000, shift: 2500, wind: 1500, setup: 2000, counted: 1000 };
const DEBUG: Budget = Budget { pack: 20, kerb: 50, wet: 80, puncture: 100, shift: 120, wind: 60, setup: 100, counted: 40 };

/// Debug's packs: two full 2 kHz, two hybrid.
const DEBUG_PACKS: [u32; 4] = [0, 9, 10, 19];

const BUDGET: &Budget = if cfg!(debug_assertions) { &DEBUG } else { &RELEASE };

// ---------------------------------------------------------------------------------------------------------------
// The circuit (as `ai_autonomous_race`)

const FILES: [(&str, usize, &str); 3] = [
    ("lctg", 8_561_912, "27dd77aaf17e999fd2d7515f80781449da29f06dbc2228af6102279ff42b9eba"),
    ("lctw", 619_296, "5ae293172fbb24c8a035734a543b0a8a835eeab6d671a5ebdd010c854f77c43e"),
    ("track_data.json", 446_322, "03750839058935c35ffb224ff44b43322f6e04a245e2cc335c50c93ecf9d540a"),
];

fn file_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

fn load(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("istanbul_park.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the Istanbul Park file this soak locks ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

struct Circuit {
    lctg: Vec<u8>,
    lctw: Vec<u8>,
    data: Value,
    track: AiTrack,
    plans: [Arc<DrivePlan>; 2],
}

fn circuit() -> Option<Circuit> {
    let dir = file_dir();
    let got: Result<Vec<Vec<u8>>, String> = FILES.iter().map(|f| load(&dir, *f)).collect();
    let mut files = match got {
        Ok(f) => f,
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park files required: {why}");
            println!("NOTE  Istanbul Park files not here ({why}): groups a and b run on flat ground");
            return None;
        }
    };
    let data: Value = serde_json::from_slice(&files.pop().unwrap()).unwrap();
    let lctw = files.pop().unwrap();
    let lctg = files.pop().unwrap();
    let f = |v: &Value| v.as_f64().unwrap();
    let samples: Vec<CenterlineSample> = data["samples"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| CenterlineSample {
            x: f(&s["p"][0]),
            y: f(&s["p"][1]),
            z: f(&s["p"][2]),
            width: f(&s["w"]),
            bank_rad: f(&s["b"]),
            kerb_l: s["kL"].as_u64() == Some(1),
            kerb_r: s["kR"].as_u64() == Some(1),
        })
        .collect();
    let track = AiTrack::from_centerline(&samples, f(&data["metadata"]["lengthMeters"])).unwrap();
    let plan = |key: &str, model: &str, meta: &str| {
        let ro: Vec<f64> = data["samples"].as_array().unwrap().iter().map(|s| s[key].as_f64().unwrap()).collect();
        let grip = data["metadata"][meta]["planGrip"].as_f64().unwrap();
        Arc::new(DrivePlan::new(&track, &resample_periodic(&ro, &track), CarLimits::new(GgvTable::for_model(model).unwrap(), grip)))
    };
    let plans = [plan("ro", "lc26", "racingLine"), plan("roGt3", "amg-gt3", "racingLineGt3")];
    Some(Circuit { lctg, lctw, data, track, plans })
}

impl Circuit {
    fn air(&self) -> f64 {
        circuit_air_density_at(self.data["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0)
    }

    /// An empty V4 world on the circuit, the AI track loaded.
    fn world(&self) -> SimWorld {
        let mut w = SimWorld::on_flat_ground();
        w.set_physics_model(PhysicsModel::V4);
        w.load_track_lctg(&self.lctg).unwrap();
        w.load_walls_lctw(&self.lctw).unwrap();
        w.set_air_density(self.air());
        w.load_ai_track(self.track.clone());
        w
    }

    /// The fastest kerbs: `(s, side)` of `n` kerb samples (side +1 right, −1 left) where the file's lap runs 290 km/h
    /// or more, at least 25 m apart, fastest first.
    fn fast_kerbs(&self, n: usize) -> Vec<(f64, f64)> {
        let mut k: Vec<(f64, f64, f64)> = self.data["samples"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["kL"].as_u64() == Some(1) || s["kR"].as_u64() == Some(1))
            .map(|s| (s["v"].as_f64().unwrap(), s["s"].as_f64().unwrap(), if s["kR"].as_u64() == Some(1) { 1.0 } else { -1.0 }))
            .filter(|(v, _, _)| *v >= 290.0)
            .collect();
        k.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.total_cmp(&b.1)));
        let mut out: Vec<(f64, f64)> = Vec::new();
        for (_, s, side) in k {
            if out.len() < n && out.iter().all(|(o, _)| (o - s).abs() >= 25.0) {
                out.push((s, side));
            }
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Bounds

const V_MAX_MS: f64 = 160.0;
const OMEGA_MAX: f64 = 80.0;
const Y_MAX_M: f64 = 100.0;

/// What a group saw across all its cars and steps.
#[derive(Debug, Default, Clone, Copy)]
struct Seen {
    scenarios: u32,
    car_steps: u64,
    bad: u64,
    max_v: f64,
    max_omega: f64,
    max_abs_y: f64,
    /// Group-specific maxima (see each group's report line).
    extra: [f64; 3],
}

impl Seen {
    fn check(&mut self, w: &SimWorld) {
        for car in w.cars() {
            let v = &car.vehicle;
            let speed = v.velocity.length();
            let omega = v.angular_velocity.length();
            let finite = [v.position.x, v.position.y, v.position.z, v.velocity.x, v.velocity.y, v.velocity.z, v.angular_velocity.x, v.angular_velocity.y, v.angular_velocity.z]
                .iter()
                .all(|x| x.is_finite())
                && v.wheels.iter().all(|wh| wh.omega.is_finite() && wh.fz.is_finite() && wh.fx.is_finite() && wh.fy.is_finite())
                && v.rpm().is_finite();
            self.car_steps += 1;
            if !(finite && speed < V_MAX_MS && omega < OMEGA_MAX && v.position.y.abs() < Y_MAX_M) {
                self.bad += 1;
            }
            if finite {
                self.max_v = self.max_v.max(speed);
                self.max_omega = self.max_omega.max(omega);
                self.max_abs_y = self.max_abs_y.max(v.position.y.abs());
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Scenarios

fn setup_bytes(s: &ChassisSetup) -> Vec<u8> {
    encode_chassis_setup_wire_array(s).to_vec()
}

/// A V4 world on flat ground (standard air) with one car of `code` at place 0, rolling at `speed` along +z.
fn flat_one(code: u32, speed: f64, setup: Option<&ChassisSetup>) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.set_physics_model(PhysicsModel::V4);
    if let Some(s) = setup {
        w.load_setup_lcs4(0, &setup_bytes(s)).unwrap();
    }
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, speed).unwrap();
    w
}

/// Steps `w` for `steps` steps with `drive(step, world, inputs)` filling the inputs, checking every step.
fn run(w: &mut SimWorld, steps: u32, seen: &mut Seen, mut drive: impl FnMut(u32, &SimWorld, &mut [VehicleInputs; MAX_GRID_CARS])) {
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for k in 0..steps {
        drive(k, w, &mut inputs);
        w.step_500hz(&inputs);
        seen.check(w);
    }
}

/// A steering weave: `amp` (−1..1) at `hz`.
fn weave(k: u32, amp: f64, hz: f64) -> f64 {
    amp * lc_math::det64::sin(2.0 * core::f64::consts::PI * hz * f64::from(k) * 0.002)
}

/// (a) A twenty-car pack, pack `i` of 20: on Istanbul Park, the circuit's grid with AI drivers (skill and aggression
/// varied by pack, every third car or more an AMG GT3); on flat ground, a staggered column on fixed inputs.
fn pack_world(c: Option<&Circuit>, i: u32, full_2khz: bool) -> SimWorld {
    match c {
        Some(c) => {
            let mut w = c.world();
            w.all_full_2khz = full_2khz;
            for (k, slot) in c.data["spawnGrid"].as_array().unwrap().iter().enumerate().take(MAX_GRID_CARS) {
                #[allow(clippy::cast_possible_truncation)]
                let ku = k as u32;
                let code = u32::from((ku + i) % 3 == 1 || (i % 4 == 3 && ku % 2 == 0));
                let cfg = AiDriverConfig {
                    skill: 0.90 + 0.01 * f64::from((ku * 7 + i * 3) % 10),
                    aggression: 0.1 + 0.045 * f64::from((ku + i) % 20),
                    ..AiDriverConfig::default()
                };
                let s = slot["s"].as_f64().unwrap();
                let t = w.ai_track().unwrap();
                let (x, y, z) = t.world_pos(s, slot["lateral"].as_f64().unwrap());
                let yaw = t.heading_rad(s);
                let plan = &c.plans[code as usize];
                let speed = (20.0 + f64::from(i)).min(lc_ai::spline::sample_grid(&plan.v_expected, s, plan.ds) * cfg.skill);
                w.spawn_car(k, code, x, y, z, yaw, speed).unwrap();
                w.enable_ai_driver(k, Arc::clone(plan), cfg).unwrap();
            }
            w.start_race(7 + i, 1);
            w
        }
        None => {
            let mut w = SimWorld::on_flat_ground();
            w.set_physics_model(PhysicsModel::V4);
            w.all_full_2khz = full_2khz;
            for k in 0..MAX_GRID_CARS {
                #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
                let (ku, kf) = (k as u32, k as f64);
                let code = u32::from((ku + i) % 3 == 1);
                let x = if k % 2 == 0 { -2.5 } else { 2.5 };
                w.spawn_car(k, code, x, 0.0, -9.0 * kf, 0.0, 30.0 + f64::from(i)).unwrap();
            }
            w
        }
    }
}

fn pack_drive(c: Option<&Circuit>) -> impl FnMut(u32, &SimWorld, &mut [VehicleInputs; MAX_GRID_CARS]) {
    let on_flat = c.is_none();
    move |k, _, inputs| {
        if on_flat {
            for (j, inp) in inputs.iter_mut().enumerate() {
                #[allow(clippy::cast_precision_loss)]
                let phase = j as f64 * 0.1;
                *inp = VehicleInputs { throttle: 0.85, steer: 0.05 * lc_math::det64::sin(f64::from(k) * 0.004 + phase), ..VehicleInputs::default() };
            }
        }
    }
}

#[test]
#[allow(clippy::too_many_lines)]
fn v4_soak_100_scenarios() {
    let started = Instant::now();
    let c = circuit();
    let cref = c.as_ref();
    let b = BUDGET;
    println!(
        "{} budget: pack {} steps, kerb {}, wet {}, puncture {}, shift {}, wind {}, setup {}, counted pack {}",
        if cfg!(debug_assertions) { "debug" } else { "release" },
        b.pack,
        b.kerb,
        b.wet,
        b.puncture,
        b.shift,
        b.wind,
        b.setup,
        b.counted
    );
    let mut groups: Vec<(&str, Seen, f64)> = Vec::new();

    // (a) Twenty-car packs: 10 full 2 kHz, 10 hybrid
    let t = Instant::now();
    let mut seen = Seen::default();
    let mut first_pack_digest = None;
    for i in 0..20u32 {
        if cfg!(debug_assertions) && !DEBUG_PACKS.contains(&i) {
            continue;
        }
        let full = i < 10;
        let mut w = pack_world(cref, i, full);
        run(&mut w, b.pack, &mut seen, pack_drive(cref));
        #[allow(clippy::cast_precision_loss)]
        {
            seen.extra[0] = seen.extra[0].max(w.incident_count() as f64);
        }
        seen.extra[1] += f64::from(u32::try_from(w.cars().iter().filter(|s| s.retired).count()).unwrap());
        seen.scenarios += 1;
        if i == 0 {
            first_pack_digest = Some(w.state_sha256());
        }
    }
    groups.push(("a packs (most contacts in a pack, retirements)", seen, t.elapsed().as_secs_f64()));

    // (b) The LC26 at 300–330 km/h over kerbs, lowered: soft or stiff springs, the heave inerters at their ends
    let t = Instant::now();
    let mut seen = Seen::default();
    let kerbs = cref.map(|c| c.fast_kerbs(15));
    for i in 0..15u32 {
        let setup = ChassisSetup {
            ride_height_front_mm: -15.0,
            ride_height_rear_mm: -15.0,
            spring_front_pct: if i % 2 == 0 { -30.0 } else { 30.0 },
            spring_rear_pct: if i % 2 == 0 { -30.0 } else { 30.0 },
            heave_inerter_front_pct: if i % 3 == 0 { 100.0 } else { -100.0 },
            heave_inerter_rear_pct: if i % 3 == 1 { 100.0 } else { -100.0 },
            // The packers at their ends: no gap (riding on them) or the most
            corner_packer_front_mm: if i % 2 == 0 { -15.0 } else { 25.0 },
            corner_packer_rear_mm: if i % 4 < 2 { -15.0 } else { 25.0 },
            heave_packer_front_mm: if i % 3 == 0 { -15.0 } else { 25.0 },
            heave_packer_rear_mm: if i % 3 == 2 { -15.0 } else { 25.0 },
            ..ChassisSetup::default()
        };
        let speed = (300.0 + 2.0 * f64::from(i)) / 3.6;
        let mut w = match (cref, kerbs.as_ref()) {
            (Some(c), Some(k)) if k.len() == 15 => {
                let mut w = c.world();
                w.load_setup_lcs4(0, &setup_bytes(&setup)).unwrap();
                let (s, side) = k[i as usize];
                let t = w.ai_track().unwrap();
                // On the kerb, 20 m before the sample
                let s0 = s - 20.0;
                let half = 0.5 * t.at(&t.width, s0);
                let (x, y, z) = t.world_pos(s0, side * (half - 0.4));
                let yaw = t.heading_rad(s0);
                w.spawn_car(0, VEHICLE_CODE_LC26, x, y, z, yaw, speed).unwrap();
                w
            }
            _ => flat_one(VEHICLE_CODE_LC26, speed, Some(&setup)),
        };
        // After the spawn has settled (25 steps): a kerb hit, a bump stop or packer in travel, the plank in contact
        let (mut kerb, mut stop, mut plank_at_settle) = (false, false, 0.0);
        run(&mut w, b.kerb, &mut seen, |k, w, inp| {
            let v = &w.cars()[0].vehicle;
            if k == 25 {
                plank_at_settle = v.plank_log.contact_s.iter().sum::<f64>();
            }
            if k > 25 {
                kerb |= v.wheels.iter().any(|wh| wh.kerb_hit.hit_n > 0.0);
                stop |= v.wheels.iter().any(|wh| wh.bump_stop_travel > 0.0);
            }
            inp[0] = VehicleInputs { throttle: 1.0, steer: weave(k, 0.01, 1.0), drs: Some(true), ..VehicleInputs::default() };
        });
        seen.scenarios += 1;
        let plank = w.cars()[0].vehicle.plank_log.contact_s.iter().sum::<f64>() > plank_at_settle;
        seen.extra[0] += f64::from(u8::from(kerb));
        seen.extra[1] += f64::from(u8::from(stop));
        seen.extra[2] += f64::from(u8::from(plank));
    }
    if !cfg!(debug_assertions) {
        assert!(seen.extra[0] >= 12.0 && seen.extra[1] >= 12.0 && seen.extra[2] >= 1.0, "kerbs, stops, plank: {:?}", seen.extra);
    }
    groups.push(("b kerbs + bottoming (scenarios with a kerb hit, stop/packer travel, plank contact)", seen, t.elapsed().as_secs_f64()));

    // (c) 360 km/h through 1.0..5.0 mm of water, weaving
    let t = Instant::now();
    let mut seen = Seen::default();
    for i in 0..15u32 {
        let mm = 1.0 + 4.0 * f64::from(i) / 14.0;
        let mut w = flat_one(VEHICLE_CODE_LC26, 100.0, None);
        w.set_water_mm(mm);
        let amp = 0.02 + 0.01 * f64::from(i % 5);
        let mut lift = 0.0f64;
        run(&mut w, b.wet, &mut seen, |k, w, inp| {
            lift = lift.max(w.cars()[0].vehicle.wheels.iter().map(|wh| wh.hydroplane_ratio).fold(0.0, f64::max));
            inp[0] = VehicleInputs { throttle: 1.0, steer: weave(k, amp, 0.8), drs: Some(true), ..VehicleInputs::default() };
        });
        seen.scenarios += 1;
        seen.extra[0] = seen.extra[0].max(mm);
        seen.extra[1] = seen.extra[1].max(lift);
    }
    if !cfg!(debug_assertions) {
        assert!(seen.extra[1] > 0.5, "the deepest water never lifted a tyre: {}", seen.extra[1]);
    }
    groups.push(("c wet 360 km/h (deepest water mm, highest hydroplane ratio)", seen, t.elapsed().as_secs_f64()));

    // (d) Punctures at speed: wheel i % 4, leak 0.02..2 /s, at a third of the run
    let t = Instant::now();
    let mut seen = Seen::default();
    for i in 0..15u32 {
        let code = if i % 2 == 0 { VEHICLE_CODE_LC26 } else { VEHICLE_CODE_AMG_GT3 };
        let wheel = (i % 4) as usize;
        let leak = 0.02 * lc_math::det64::powf(100.0, f64::from(i) / 14.0);
        let speed = if code == VEHICLE_CODE_LC26 { 80.0 } else { 65.0 };
        let mut w = flat_one(code, speed, None);
        let at = b.puncture / 3;
        let drive = |k: u32, _: &SimWorld, inp: &mut [VehicleInputs; MAX_GRID_CARS]| {
            inp[0] = VehicleInputs { throttle: 0.8, steer: weave(k, 0.03, 0.5), ..VehicleInputs::default() };
        };
        run(&mut w, at, &mut seen, drive);
        let p0 = w.cars()[0].vehicle.telemetry.tyre_pressure_psi[wheel];
        w.cars_mut()[0].vehicle.puncture_tyre(wheel, leak);
        run(&mut w, b.puncture - at, &mut seen, move |k, w, inp| drive(k + at, w, inp));
        let p1 = w.cars()[0].vehicle.telemetry.tyre_pressure_psi[wheel];
        assert!(p1 < p0, "puncture {i}: wheel {wheel} held {p0:.2} -> {p1:.2} psi");
        seen.extra[1] = seen.extra[1].max(p0 - p1);
        seen.scenarios += 1;
        seen.extra[0] = seen.extra[0].max(leak);
    }
    groups.push(("d punctures (fastest leak /s, largest pressure loss psi)", seen, t.elapsed().as_secs_f64()));

    // (e) Shifts, harvest and weave
    let t = Instant::now();
    let mut seen = Seen::default();
    for i in 0..15u32 {
        let code = if i < 10 { VEHICLE_CODE_LC26 } else { VEHICLE_CODE_AMG_GT3 };
        let mut w = flat_one(code, 30.0 + 3.0 * f64::from(i), None);
        w.cars_mut()[0].vehicle.ers_energy_j = 0.0;
        let period = 40 + 10 * (i % 5);
        let amp = 0.05 + 0.02 * f64::from(i % 4);
        let half = b.shift / 2;
        let mut top_gear = 0;
        run(&mut w, b.shift, &mut seen, |k, w, inp| {
            top_gear = top_gear.max(w.cars()[0].vehicle.gear);
            let phase = (k / (half / 2).max(1)) % 2;
            inp[0] = if phase == 0 {
                // Flat out, an upshift every `period` steps
                VehicleInputs { throttle: 1.0, shift_up: Some(k % period == 0), steer: weave(k, amp, 1.5), drs: Some(true), ..VehicleInputs::default() }
            } else {
                // Hard on the brakes, a downshift every `period` steps
                VehicleInputs { brake: 1.0, shift_down: Some(k % period == 0), steer: weave(k, amp, 1.5), ..VehicleInputs::default() }
            };
        });
        seen.scenarios += 1;
        seen.extra[0] = seen.extra[0].max(f64::from(top_gear));
        seen.extra[1] = seen.extra[1].max(w.cars()[0].vehicle.ers_energy_j / 1e6);
    }
    groups.push(("e shifts + harvest + weave (highest gear, ERS store MJ)", seen, t.elapsed().as_secs_f64()));

    // (f) Three-car trains in crosswinds up to 12 m/s
    let t = Instant::now();
    let mut seen = Seen::default();
    for i in 0..10u32 {
        let wind = 12.0 * f64::from(i + 1) / 10.0;
        // Across the cars' heading (+z) at 0, turned 30° more per step back from the strongest
        let angle = 0.5 * core::f64::consts::PI * f64::from((9 - i) % 4) / 3.0;
        let mut w = SimWorld::on_flat_ground();
        w.set_physics_model(PhysicsModel::V4);
        w.set_wind(wind * lc_math::det64::cos(angle), wind * lc_math::det64::sin(angle));
        for k in 0..3usize {
            #[allow(clippy::cast_precision_loss)]
            let kf = k as f64;
            let code = if (k + i as usize) % 2 == 0 { VEHICLE_CODE_LC26 } else { VEHICLE_CODE_AMG_GT3 };
            w.spawn_car(k, code, 0.3 * kf, 0.0, -12.0 * kf, 0.0, 70.0).unwrap();
        }
        run(&mut w, b.wind, &mut seen, |k, _, inp| {
            for (j, x) in inp.iter_mut().take(3).enumerate() {
                #[allow(clippy::cast_precision_loss)]
                let jf = j as f64;
                *x = VehicleInputs { throttle: 0.9 - 0.05 * jf, steer: weave(k, 0.02, 0.3 + 0.1 * jf), ..VehicleInputs::default() };
            }
        });
        seen.scenarios += 1;
        let mut parcels_finite = true;
        for k in 0..3 {
            let tr = w.wake_trail(k).unwrap();
            for p in 0..tr.count {
                let q = tr.parcel(p);
                parcels_finite &= [q.x, q.z, q.r_m, q.speed_ms, q.age_s].iter().all(|x| x.is_finite());
            }
        }
        assert!(parcels_finite, "crosswind {i}: a wake parcel went non-finite");
        let tow = w.cars().iter().filter_map(|s| s.wake).map(|wk| wk.drag_multiplier).fold(1.0, f64::min);
        seen.extra[0] = seen.extra[0].max((wind * lc_math::det64::cos(angle)).abs());
        seen.extra[1] = seen.extra[1].max(1.0 - tow);
    }
    groups.push(("f crosswind trains (strongest crosswind m/s, deepest tow 1-drag×)", seen, t.elapsed().as_secs_f64()));

    // (g) Setup corners: the six V4 fields at their ends, the wings at ±25 clicks
    let t = Instant::now();
    let mut seen = Seen::default();
    let mut corners = 0u64;
    for i in 0..10u32 {
        let bits = (i * 37 + 11) % 64;
        let end = |bit: u32, lo: f64, hi: f64| if bits & (1 << bit) == 0 { lo } else { hi };
        let setup = ChassisSetup {
            heave_inerter_front_pct: end(0, -100.0, 100.0),
            heave_inerter_rear_pct: end(1, -100.0, 100.0),
            damper_knee_front_pct: end(2, -50.0, 100.0),
            damper_knee_rear_pct: end(3, -50.0, 100.0),
            diff_ramp_power_deg: end(4, -20.0, 20.0),
            diff_ramp_coast_deg: end(5, -20.0, 20.0),
            front_wing_clicks: if i % 2 == 0 { 25.0 } else { -25.0 },
            rear_wing_clicks: if i % 3 == 0 { -25.0 } else { 25.0 },
            ..ChassisSetup::default()
        };
        let code = if i % 2 == 0 { VEHICLE_CODE_LC26 } else { VEHICLE_CODE_AMG_GT3 };
        let mut w = flat_one(code, 55.0, Some(&setup));
        let q = b.setup / 4;
        run(&mut w, b.setup, &mut seen, |k, _, inp| {
            inp[0] = match k / q.max(1) {
                0 => VehicleInputs { throttle: 1.0, steer: weave(k, 0.15, 0.7), ..VehicleInputs::default() },
                1 => VehicleInputs { brake: 0.9, steer: weave(k, 0.1, 1.2), ..VehicleInputs::default() },
                2 => VehicleInputs { throttle: 0.6, steer: 0.12, ..VehicleInputs::default() },
                _ => VehicleInputs { throttle: 0.0, steer: weave(k, 0.2, 2.0), ..VehicleInputs::default() },
            };
        });
        seen.scenarios += 1;
        corners |= 1 << bits;
        seen.extra[0] = f64::from(corners.count_ones());
    }
    groups.push(("g setup corners (distinct corners of the 64)", seen, t.elapsed().as_secs_f64()));

    // Determinism: pack 0 again, the same digest
    let mut again = pack_world(cref, 0, true);
    let mut scratch = Seen::default();
    run(&mut again, b.pack, &mut scratch, pack_drive(cref));
    assert_eq!(Some(again.state_sha256()), first_pack_digest, "pack 0 run twice gave two digests");

    let soak_s = started.elapsed().as_secs_f64();
    let mut total = Seen::default();
    println!("group                                                          scen  car-steps  bad  max|v| m/s  max|ω| rad/s  max|y| m   extra                    s");
    for (name, s, secs) in &groups {
        println!(
            "{name:<62} {:>4} {:>10} {:>4} {:>11.2} {:>13.3} {:>8.2}   [{:.3}, {:.3}, {:.3}] {secs:>6.2}",
            s.scenarios, s.car_steps, s.bad, s.max_v, s.max_omega, s.max_abs_y, s.extra[0], s.extra[1], s.extra[2]
        );
        total.scenarios += s.scenarios;
        total.car_steps += s.car_steps;
        total.bad += s.bad;
        total.max_v = total.max_v.max(s.max_v);
        total.max_omega = total.max_omega.max(s.max_omega);
        total.max_abs_y = total.max_abs_y.max(s.max_abs_y);
    }
    println!(
        "total: {} scenarios, {} car-steps, {} out of bounds, max |v| {:.2} m/s, max |ω| {:.3} rad/s, max |y| {:.2} m, {soak_s:.2} s ({})",
        total.scenarios,
        total.car_steps,
        total.bad,
        total.max_v,
        total.max_omega,
        total.max_abs_y,
        if cref.is_some() { "Istanbul Park" } else { "flat ground for a and b" }
    );

    // The counted run: a twenty-car V4 pack on a pool of its own, stepped from inside the pool (as
    // `ai_autonomous_race` counts; stepped from a thread outside the pool, every 63rd job the pool's injector takes
    // boxes a new block, under V3 as well). A throwaway
    // pack first, then a pause with the pool idle: every worker has slept once (its first sleep boxes a mutex, a
    // once-per-thread cost of the pool).
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let pool = rayon::ThreadPoolBuilder::new().num_threads(4).build().unwrap();
    let mut warm = pack_world(cref, 3, true);
    pool.install(|| {
        for _ in 0..60 {
            warm.step_500hz(&inputs);
        }
    });
    std::thread::sleep(std::time::Duration::from_millis(60));
    let mut w = pack_world(cref, 3, true);
    let allocs = pool.install(|| {
        let before = ALLOCS.load(Ordering::SeqCst);
        for _ in 0..b.counted {
            w.step_500hz(&inputs);
        }
        ALLOCS.load(Ordering::SeqCst) - before
    });
    println!("counted: twenty-car V4 pack (all 2 kHz, 4 threads), {} steps, {allocs} heap allocations, {} cars", b.counted, w.cars().len());

    assert_eq!(total.scenarios, if cfg!(debug_assertions) { 84 } else { 100 });
    assert_eq!(total.bad, 0, "car-steps out of bounds");
    assert_eq!(allocs, 0, "steady-state V4 steps allocated");
    if !cfg!(debug_assertions) {
        assert!(soak_s <= 60.0, "the release soak took {soak_s:.1} s");
    }
}
