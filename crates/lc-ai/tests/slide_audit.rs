//! The slide audit's rig: one car on flat ground, driven through a list of phases by a stick, a rim, a person's hands or
//! nobody's, with every wheel's slip and force written down.
//!
//! ```sh
//! SLIDE_CARS=<folder> SLIDE_JOBS=<jobs.jsonl> SLIDE_OUT=<folder> RAYON_NUM_THREADS=1 \
//!   cargo test --release -p lc-ai --test slide_audit -- --ignored --nocapture
//! ```
//!
//! `SLIDE_CARS` holds the cars as `scripts/physics/slide-audit-cars.ts` writes them (`<car>.json`, `<car>.aids.json`). Each
//! line of `SLIDE_JOBS` is a [`Job`]: a car, its driver layer and what to change in it, the road's water, and phases
//! that end by time or by the car's state. A line of results goes to `summary.jsonl`, a trace to `<id>.csv` when asked.
//!
//! Signs here are the player's: steer + right, yaw rate + right, slide angle + when the nose is turned right of where the
//! car travels (a right-hand corner with the tail out), so catching a + slide takes a − steer.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::io::Write as _;

use lc_ai::driver_aids::{DeviceAssistTuning, DriverDevices};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics};
use serde_json::{Value, json};

const DT: f64 = 0.002;
const G: f64 = 9.80665;
const CODE: u32 = 60;
const DEG: f64 = 180.0 / core::f64::consts::PI;

fn num(v: &Value, k: &str, d: f64) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(d)
}

/// What a driver, a thumb or a trace reads of the car.
#[derive(Clone, Copy, Default)]
struct Seen {
    v: f64,
    vf: f64,
    /// Slide angle at the centre of gravity (rad).
    beta: f64,
    /// Yaw rate (rad/s).
    r: f64,
    /// The front axle's direction of travel right of the nose (rad): where a free wheel points.
    front_travel: f64,
    rear_slip: f64,
    front_slip: f64,
    ay: f64,
}

fn see(c: &VehiclePhysics) -> Seen {
    let (vf, vl) = (c.velocity.dot(c.ez), c.velocity.dot(c.ex));
    let r = -c.angular_velocity.dot(c.ey);
    let v = det64::sqrt(vf * vf + vl * vl);
    let beta = if v > 1.0 { det64::atan2(vl, vf) } else { 0.0 };
    let w = &c.wheels;
    let two = |a: usize, b: usize| {
        let s = w[a].fz + w[b].fz;
        if s > 1.0 { (w[a].slip_of_peak * w[a].fz + w[b].slip_of_peak * w[b].fz) / s } else { 0.0 }
    };
    Seen {
        v,
        vf,
        beta,
        r,
        front_travel: det64::atan2(-vl + r * c.cg_to_front_m, vf.abs().max(0.5)),
        rear_slip: two(2, 3),
        front_slip: two(0, 1),
        ay: -c.telemetry.lat_g * G,
    }
}

/// The hands' state from step to step.
struct Hands {
    /// Rim position, share of lock.
    rim: f64,
    rim_vel: f64,
    stick: f64,
    seen: VecDeque<Seen>,
    i: f64,
    speed_i: f64,
    foot: f64,
    /// Road-wheel angle, slide angle and yaw rate when the car let go ("driver").
    from: [f64; 3],
}

impl Hands {
    fn ago(&self, s: f64) -> Seen {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let k = (s / DT).round() as usize;
        self.seen.get(k.min(self.seen.len().saturating_sub(1))).copied().unwrap_or_default()
    }
}

struct Rig {
    lock_rad: f64,
    ratio: f64,
}

/// The steering for one step: `(value, is a rim)`.
#[allow(clippy::too_many_lines)]
fn steer(m: &Value, h: &mut Hands, c: &VehiclePhysics, now: Seen, t: f64, rig: &Rig) -> (f64, bool) {
    let mode = m.get("mode").and_then(Value::as_str).unwrap_or("pad");
    let toward = |x: f64, want: f64, rate: f64| x + (want - x).clamp(-rate * DT, rate * DT);
    match mode {
        // A stick moved to `x` at `rate` (share of travel per second), after `delay` s
        "pad" => {
            if t >= num(m, "delay", 0.0) {
                h.stick = toward(h.stick, num(m, "x", 0.0), num(m, "rate", 10.0));
            }
            (h.stick, false)
        }
        // The thumb of a person: opposes the slide it saw `react` s ago, `gain` of the stick per degree past `dead`
        // degrees, less `kr` × yaw rate; the turn's own steer `base` once it is over
        "pad_human" => {
            let s = h.ago(num(m, "react", 0.2));
            let (b, dead) = (s.beta * DEG, num(m, "dead", 3.0));
            let over = b.signum() * (b.abs() - dead).max(0.0);
            let want = (num(m, "base", 0.0) - num(m, "gain", 0.08) * over - num(m, "kr", 0.0) * s.r).clamp(-1.0, 1.0);
            h.stick = toward(h.stick, want, num(m, "rate", 6.0));
            (h.stick, false)
        }
        // A stick or a rim that holds the lateral acceleration `ay` (m/s², + right) by a slow integral, as in a corner
        "pad_corner" | "wheel_corner" => {
            let want = num(m, "ay", 8.0);
            h.i = (h.i + num(m, "ki", 0.12) * (want - now.ay) * DT).clamp(-1.0, 1.0);
            let x = (h.i + num(m, "kp", 0.01) * (want - now.ay)).clamp(-1.0, 1.0);
            if mode == "pad_corner" {
                h.stick = toward(h.stick, x, 4.0);
                (h.stick, false)
            } else {
                h.rim = toward(h.rim, x, num(m, "rim_deg_s", 500.0) / DEG / rig.ratio / rig.lock_rad);
                (h.rim, true)
            }
        }
        // The rim held where it is, or turned to `x` at `rim_deg_s`
        "hold" => (h.rim, true),
        "wheel" => {
            if t >= num(m, "delay", 0.0) {
                h.rim = toward(h.rim, num(m, "x", 0.0), num(m, "rim_deg_s", 500.0) / DEG / rig.ratio / rig.lock_rad);
            }
            (h.rim, true)
        }
        // A person on a rim: points the front wheels where the front axle was travelling `react` s ago (`kb` 1), turned
        // further by `kr` s × the yaw rate over the one the corner asks for (`r_ref`), no faster than `rim_deg_s`
        "human" => {
            let s = h.ago(num(m, "react", 0.2));
            let lead = num(m, "lead", 0.0);
            let older = h.ago(num(m, "react", 0.2) + 0.05);
            let beta = s.beta + lead * (s.beta - older.beta) / 0.05;
            let want = -num(m, "kb", 1.0) * beta - num(m, "kr", 0.0) * (s.r - num(m, "r_ref", 0.0)) + num(m, "base_deg", 0.0) / DEG;
            let x = (want / rig.lock_rad).clamp(-1.0, 1.0);
            h.rim = toward(h.rim, x, num(m, "rim_deg_s", 700.0) / DEG / rig.ratio / rig.lock_rad);
            (h.rim, true)
        }
        // The same person from the moment the car lets go: starts from the wheel, the angle and the yaw rate of the corner
        // the car was in, answers what changed since, and gives the corner's own steer back over `ease_s`
        "driver" => {
            if t == 0.0 {
                h.from = [h.rim * rig.lock_rad, now.beta, now.r];
            }
            let react = num(m, "react", 0.2);
            if t >= react {
                let s = h.ago(react);
                let older = h.ago(react + 0.05);
                let ease = det64::exp(-(t - react) / num(m, "ease_s", 0.5));
                let beta = s.beta - h.from[1] * ease;
                let beta = beta + num(m, "lead", 0.0) * (s.beta - older.beta) / 0.05;
                let want = h.from[0] * ease - num(m, "kb", 0.9) * beta - num(m, "kr", 0.1) * (s.r - h.from[2] * ease);
                let x = (want / rig.lock_rad).clamp(-1.0, 1.0);
                h.rim = toward(h.rim, x, num(m, "rim_deg_s", 700.0) / DEG / rig.ratio / rig.lock_rad);
            }
            (h.rim, true)
        }
        // Nobody's hands: the rack's own torque turns the front wheels and the rim (`telemetry.ffb`, its power steering
        // off and its scale opened, `Job::run`), against `rub_nm` of dry friction and `visc` N m s at the rim. "catch": a
        // driver who lets it run so and, `react` s behind the car, pulls it with up to `hand_nm` at the rim (`hand_k` per
        // radian of rim) to where the car went (`kb`), against its yaw (`kr`)
        "free" | "catch" => {
            let kp = c.telemetry.ffb_torque_norm * c.ffb_reference_nm;
            let j = num(m, "j_wheels", 1.8) + num(m, "j_rim", 0.045) * rig.ratio * rig.ratio;
            let rub = num(m, "rub_nm", 0.6) * rig.ratio;
            let visc = num(m, "visc", 0.03) * rig.ratio * rig.ratio;
            // `kp` + turns the wheels left (body axes); the rim's angle here is + right
            let mut push = -kp - visc * h.rim_vel;
            let react = num(m, "react", 0.2);
            if mode == "catch" && t >= react {
                let s = h.ago(react);
                let older = h.ago(react + 0.05);
                let beta = s.beta + num(m, "lead", 0.0) * (s.beta - older.beta) / 0.05;
                let want = -num(m, "kb", 1.0) * beta - num(m, "kr", 0.15) * s.r;
                let off = (want - h.rim * rig.lock_rad) * rig.ratio;
                let most = num(m, "hand_nm", 12.0);
                push += (num(m, "hand_k", 8.0) * off).clamp(-most, most) * rig.ratio;
            }
            let mut vel = h.rim_vel + push / j * DT;
            let bite = rub / j * DT;
            // (a rim runs through the hands at 900 degrees a second at the most)
            let fastest = num(m, "rim_deg_s", 900.0) / DEG / rig.ratio;
            vel = if vel.abs() <= bite { 0.0 } else { (vel - bite * vel.signum()).clamp(-fastest, fastest) };
            let x = h.rim + vel * DT / rig.lock_rad;
            h.rim_vel = if x.abs() > 1.0 { 0.0 } else { vel };
            h.rim = x.clamp(-1.0, 1.0);
            (h.rim, true)
        }
        // A machine that holds the slide angle `deg`: no reaction time, for finding the balance
        "balance" => {
            let e = now.beta - num(m, "deg", 20.0) / DEG;
            h.i = (h.i + num(m, "ki", 1.0) * e * DT).clamp(-0.6, 0.6);
            let want = -now.beta + num(m, "base_deg", 0.0) / DEG - num(m, "kp", 1.5) * e - h.i - num(m, "kd", 0.25) * (now.r - now.ay / now.v.max(3.0));
            let x = (want / rig.lock_rad).clamp(-1.0, 1.0);
            h.rim = toward(h.rim, x, num(m, "rim_deg_s", 1500.0) / DEG / rig.ratio / rig.lock_rad);
            (h.rim, true)
        }
        other => panic!("steer mode {other}"),
    }
}

/// The pedals for one step: `(throttle, brake)`.
fn pedals(m: &Value, h: &mut Hands, now: Seen, t: f64) -> (f64, f64) {
    let toward = |x: f64, want: f64, rate: f64| x + (want - x).clamp(-rate * DT, rate * DT);
    match m.get("mode").and_then(Value::as_str).unwrap_or("set") {
        "set" => {
            if t >= num(m, "delay", 0.0) {
                h.foot = toward(h.foot, num(m, "throttle", 0.0), num(m, "rate", 8.0));
            }
            (h.foot, if t >= num(m, "delay", 0.0) { num(m, "brake", 0.0) } else { num(m, "brake_before", 0.0) })
        }
        // The foot held where it is
        "hold" => (h.foot, 0.0),
        // A driver's feet in a slide: `delay` s behind it the throttle eases to `throttle` over `ease_s` and the brake,
        // `brake_before` until then, comes off over `off_s`
        "ease" => {
            let past = t - num(m, "delay", 0.2);
            if past > 0.0 {
                h.foot = toward(h.foot, num(m, "throttle", 0.15), 1.0 / num(m, "ease_s", 0.3));
            }
            (h.foot, num(m, "brake_before", 0.0) * (1.0 - past / num(m, "off_s", 0.15)).clamp(0.0, 1.0))
        }
        "speed" => {
            let e = num(m, "kmh", 100.0) / 3.6 - now.v;
            h.speed_i = (h.speed_i + 0.4 * e * DT).clamp(-0.5, 1.0);
            let u = (0.15 * e + h.speed_i + 0.2).clamp(-1.0, 1.0);
            h.foot = u.max(0.0);
            (h.foot, (-u).max(0.0))
        }
        // Throttle that holds speed in a slide, never the brake
        "drift_speed" => {
            let e = num(m, "kmh", 60.0) / 3.6 - now.v;
            h.speed_i = (h.speed_i + num(m, "ki", 0.15) * e * DT).clamp(0.0, 1.0);
            h.foot = (num(m, "kp", 0.08) * e + h.speed_i).clamp(0.0, 1.0);
            (h.foot, 0.0)
        }
        other => panic!("pedal mode {other}"),
    }
}

fn ended(until: &Value, now: Seen, t: f64) -> bool {
    let deg = now.beta.abs() * DEG;
    let hit = |k: &str, x: f64| until.get(k).and_then(Value::as_f64).is_some_and(|lim| x >= lim);
    let under = |k: &str, x: f64| until.get(k).and_then(Value::as_f64).is_some_and(|lim| x <= lim);
    hit("t", t) || hit("beta", deg) || hit("rear_slip", now.rear_slip) || (t >= num(until, "min_t", 0.0) && under("beta_under", deg)) || under("kmh_under", now.v * 3.6)
}

/// The player's sliders written into the page's resolved controller settings.
fn sliders(aids: &mut Value, s: &Value) {
    let d = DeviceAssistTuning::default();
    let a = DeviceAssistTuning {
        self_steer_strength: num(s, "self_steer_strength", d.self_steer_strength),
        damping_strength: num(s, "damping_strength", d.damping_strength),
        speed_sensitivity: num(s, "speed_sensitivity", d.speed_sensitivity),
        slip_limit_margin: num(s, "slip_limit_margin", d.slip_limit_margin),
        max_self_steer_angle_deg: num(s, "max_self_steer_angle_deg", d.max_self_steer_angle_deg),
    }
    .resolve(false);
    let c = &mut aids["steering"]["controller"];
    c["self_steer_response"] = json!(a.self_steer_response);
    c["damping_strength"] = json!(a.damping_strength);
    c["max_self_steer_angle_deg"] = json!(a.max_self_steer_angle_deg);
    c["max_dynamic_limit_reduction"] = json!(a.max_dynamic_limit_reduction);
    c["countersteer_response"] = json!(a.countersteer_response);
    c["target_slip"] = json!(a.target_slip);
    c["rate_increase_with_speed"] = json!(a.rate_increase_with_speed);
}

/// `patch` over `base`, object by object.
fn merge(base: &mut Value, patch: &Value) {
    if let (Value::Object(b), Value::Object(p)) = (&mut *base, patch) {
        for (k, v) in p {
            merge(b.entry(k.clone()).or_insert(Value::Null), v);
        }
    } else {
        *base = patch.clone();
    }
}

#[allow(clippy::too_many_lines)]
fn run(job: &Value, cars: &str, out: &str) -> Value {
    let id = job["id"].as_str().expect("id");
    let car = job["car"].as_str().expect("car");
    let read = |f: String| std::fs::read_to_string(&f).unwrap_or_else(|e| panic!("{f}: {e}"));
    let mut envelope: Value = serde_json::from_str(&read(format!("{cars}/{car}.json"))).expect("car json");
    if let Some(p) = job.get("config") {
        merge(&mut envelope["config"], p);
    }
    let layer: Value = serde_json::from_str(&read(format!("{cars}/{car}.aids.json"))).expect("aids json");
    let mut aids = layer["aids"][job["preset"].as_str().unwrap_or("semi_pro")].clone();
    if let Some(s) = job.get("sliders") {
        sliders(&mut aids, s);
    }
    if let Some(p) = job.get("aids") {
        merge(&mut aids, p);
    }
    let rig = Rig { lock_rad: num(&layer, "lockDeg", 20.0) / DEG, ratio: num(&layer, "steerRatio", 12.6) };

    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.register_car_config_json(CODE, &envelope.to_string()).unwrap_or_else(|e| panic!("{car}: {e}"));
    w.set_driver_aids(0, &aids.to_string()).unwrap_or_else(|e| panic!("{car}: {e}"));
    let mm = num(job, "water_mm", 0.0);
    if let Some(c) = job.get("compound").and_then(Value::as_str) {
        w.set_tyres_json(0, &json!({ "compound": c }).to_string()).expect("tyres");
    }
    if mm > 0.0 {
        let s = json!({"waterMm": mm, "wetness": (mm / 0.8).min(1.0), "ambientC": 15.0, "lowGrip": false, "trackTempC": 16.0});
        w.set_weather_json(0, &s.to_string()).expect("weather");
    }
    let v0 = num(job, "v0_kmh", 100.0) / 3.6;
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, v0).expect("spawn");
    w.start_race(1, 1);
    // The front axle's share of the brakes, over the one V4's calibration gives the car
    if let Some(share) = job.get("front_share").and_then(Value::as_f64) {
        w.cars_mut()[0].vehicle.set_brake_bias(share);
    }
    if job.get("free_rack").and_then(Value::as_bool) == Some(true) {
        let c = &mut w.cars_mut()[0].vehicle;
        c.power_steering = None;
        c.ffb_reference_nm = 20_000.0;
    }

    let mut h = Hands { rim: 0.0, rim_vel: 0.0, stick: 0.0, seen: VecDeque::new(), i: 0.0, speed_i: 0.1, foot: 0.3, from: [0.0; 3] };
    let trace = job.get("trace").and_then(Value::as_bool) == Some(true);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let every = (num(job, "every_s", 0.01) / DT).round().max(1.0) as usize;
    let mut csv = String::from(
        "t,phase,kmh,beta,r,stick,rim,wheel_deg,front_travel,thr,brk,tc,abs,gear,rpm,ay,ax,saf,sar,srl,srr,fsl,rsl,fzfl,fzfr,fzrl,fzrr,fyf,fyr,fxf,fxr,x,z,yaw,kp,peakf,peakr,tyref,tyrer,flashf,flashr,gripf,gripr,muf,mur,shf,shr,vslf,vslr,mlat,mlong,mz,maero\n",
    );
    let phases = job["phases"].as_array().expect("phases");
    let (mut k, mut t_phase, mut t) = (0usize, 0.0, 0.0);
    let t_end = num(job, "t_end", 12.0);
    let mut marks = Vec::new();
    // From the phase named "slide" on: what the summary is about
    let slide_from = phases.iter().position(|p| p.get("slide").and_then(Value::as_bool) == Some(true)).unwrap_or(0);
    let (mut most, mut t_most, mut least, mut swing) = (0.0f64, 0.0, 0.0f64, 0.0f64);
    let (mut t_slide, mut v_slide) = (f64::NAN, 0.0);
    let mut caught = f64::NAN;
    // The speed when the car is first within 5° of straight after its largest angle
    let mut straight = (f64::NAN, f64::NAN);
    let mut spun = f64::NAN;
    let mut calm = 0.0;
    let mut betas: Vec<(f64, f64)> = Vec::new();
    let mut n = 0usize;
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let sign = num(job, "sign", 1.0);
    while t < t_end && k < phases.len() {
        let p = &phases[k];
        if t_phase == 0.0 {
            let c = &mut w.cars_mut()[0].vehicle;
            // The car placed in a slide: turned under its own travel, spinning as asked
            if let Some(s) = p.get("place") {
                let now = see(c);
                let (b, r) = (num(s, "beta", now.beta * DEG) / DEG, num(s, "r", now.r));
                let v = num(s, "kmh", now.v * 3.6) / 3.6;
                let (ex, ez) = (c.ex, c.ez);
                let mut vel = ez;
                vel.multiply_scalar(v * det64::cos(b)).add_scaled_vector(ex, v * det64::sin(b));
                vel.y = c.velocity.y;
                c.velocity = vel;
                c.angular_velocity.y = -r;
                // The wheels keep rolling at the speed of the road under them along the car
                let share = (v * det64::cos(b)) / now.vf.max(1.0);
                for wh in &mut c.wheels {
                    wh.omega *= share;
                }
                // (the driven rears already spinning at `spin` times that)
                let spin = num(s, "spin", 1.0);
                for wh in &mut c.wheels[2..] {
                    wh.omega *= spin;
                }
            }
            if let Some(g) = p.get("hands") {
                h.rim = num(g, "rim", h.rim);
                h.stick = num(g, "stick", h.stick);
                h.foot = num(g, "foot", h.foot);
                h.speed_i = num(g, "foot", h.speed_i);
            }
            if p.get("reset_i").and_then(Value::as_bool) == Some(true) {
                h.i = 0.0;
            }
            marks.push(json!({"phase": k, "t": t}));
        }
        let now = see(&w.cars()[0].vehicle);
        h.seen.push_front(now);
        h.seen.truncate(400);
        let (x, rim) = steer(&p["steer"], &mut h, &w.cars()[0].vehicle, now, t_phase, &rig);
        let (thr, brk) = pedals(&p["pedals"], &mut h, now, t_phase);
        inp[0].steer = x;
        inp[0].throttle = thr;
        inp[0].brake = brk;
        let dev = if rim { DriverDevices { steer: x, rim: true, ..Default::default() } } else { DriverDevices { steer: x, pad_steer: if x == 0.0 { 1e-9 } else { x }, ..Default::default() } };
        w.set_driver_devices(0, dev).expect("devices");
        w.step_500hz(&inp);
        t += DT;
        t_phase += DT;
        n += 1;
        let slot = &w.cars()[0];
        if !rim {
            // The rim turns with the rack, so hands that take over find it where the assist left it
            (h.rim, h.rim_vel) = (slot.last_steer, 0.0);
        }
        let c = &slot.vehicle;
        let s = see(c);
        if k >= slide_from {
            if t_slide.is_nan() {
                t_slide = t;
                v_slide = s.v;
            }
            let b = s.beta * DEG * sign;
            betas.push((t, b));
            if b > most {
                most = b;
                t_most = t;
                straight = (f64::NAN, f64::NAN);
            }
            if t > t_most && b < 5.0 && straight.0.is_nan() {
                straight = (t, s.v);
            }
            if t > t_most && most > 3.0 {
                least = least.min(b);
            }
            if b.abs() > 90.0 && spun.is_nan() {
                spun = t;
            }
            swing = swing.max(b.abs());
            calm = if b.abs() < num(job, "calm_deg", 3.0) && s.r.abs() < 0.6 { calm + DT } else { 0.0 };
            if calm > 0.4 && caught.is_nan() && spun.is_nan() && t - t_slide > num(job, "calm_after", 0.6) {
                caught = t - 0.4;
            }
        }
        if trace && n % every == 0 {
            let q = &c.wheels;
            let a = slot.aids.as_ref().map_or((1.0, 1.0), |a| (a.activity().tc_cut, a.activity().abs_cut));
            let sa = |i: usize, j: usize| {
                let f = q[i].fz + q[j].fz;
                if f > 1.0 { (q[i].slip_angle_rad * q[i].fz + q[j].slip_angle_rad * q[j].fz) / f * DEG } else { 0.0 }
            };
            let by_load = |f: &dyn Fn(usize) -> f64, i: usize| {
                let n = q[i].fz + q[i + 1].fz;
                if n > 1.0 { (f(i) * q[i].fz + f(i + 1) * q[i + 1].fz) / n } else { 0.0 }
            };
            // The turning moments on the car (N·m, + right as the yaw rate): the tyres' sideways and lengthwise
            // forces in the body's frame, their own moments, and the air's
            let mut m = [0.0f64; 3];
            for (i, w) in q.iter().enumerate() {
                let (sn, cs) = (det64::sin(w.steer_rad), det64::cos(w.steer_rad));
                let (across, along) = (w.fx * sn + w.fy * cs, w.fx * cs - w.fy * sn);
                let z = if i < 2 { c.cg_to_front_m } else { -c.cg_to_rear_m };
                let half = 0.5 * if i < 2 { c.config.chassis.track_width_front } else { c.config.chassis.track_width_rear };
                m[0] -= z * across;
                m[1] += if w.is_left { half } else { -half } * along;
                m[2] -= w.mz + w.mz_twist;
            }
            let _ = writeln!(
                csv,
                "{t:.3},{k},{:.3},{:.3},{:.4},{:.4},{:.4},{:.3},{:.3},{:.3},{:.3},{:.3},{:.3},{},{:.0},{:.3},{:.3},{:.3},{:.3},{:.4},{:.4},{:.3},{:.3},{:.0},{:.0},{:.0},{:.0},{:.0},{:.0},{:.0},{:.0},{:.3},{:.3},{:.4},{:.1},{:.2},{:.2},{:.1},{:.1},{:.1},{:.1},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.2},{:.2},{:.0},{:.0},{:.0},{:.0}",
                s.v * 3.6,
                s.beta * DEG,
                s.r,
                if rim { f64::NAN } else { x },
                slot.last_steer,
                -0.5 * (q[0].steer_rad + q[1].steer_rad) * DEG,
                s.front_travel * DEG,
                thr,
                brk,
                a.0,
                a.1,
                c.gear,
                c.rpm(),
                s.ay,
                c.telemetry.lon_g * G,
                sa(0, 1),
                sa(2, 3),
                q[2].slip_ratio,
                q[3].slip_ratio,
                s.front_slip,
                s.rear_slip,
                q[0].fz,
                q[1].fz,
                q[2].fz,
                q[3].fz,
                q[0].fy + q[1].fy,
                q[2].fy + q[3].fy,
                q[0].fx + q[1].fx,
                q[2].fx + q[3].fx,
                c.position.x,
                c.position.z,
                det64::atan2(-c.ez.x, c.ez.z) * DEG,
                c.telemetry.ffb_torque_norm * c.ffb_reference_nm,
                0.5 * (q[0].peak_slip_angle_rad + q[1].peak_slip_angle_rad) * DEG,
                0.5 * (q[2].peak_slip_angle_rad + q[3].peak_slip_angle_rad) * DEG,
                q[0].surface_temp_c.max(q[1].surface_temp_c),
                q[2].surface_temp_c.max(q[3].surface_temp_c),
                q[0].flash_temp_c.max(q[1].flash_temp_c),
                q[2].flash_temp_c.max(q[3].flash_temp_c),
                by_load(&|i| q[i].grip_state, 0),
                by_load(&|i| q[i].grip_state, 2),
                by_load(&|i| det64::sqrt(q[i].fx * q[i].fx + q[i].fy * q[i].fy) / q[i].fz.max(1.0), 0),
                by_load(&|i| det64::sqrt(q[i].fx * q[i].fx + q[i].fy * q[i].fy) / q[i].fz.max(1.0), 2),
                by_load(&|i| det64::sqrt(q[i].fx * q[i].fx + q[i].fy * q[i].fy) / (q[i].mu_y * q[i].fz).max(1.0), 0),
                by_load(&|i| det64::sqrt(q[i].fx * q[i].fx + q[i].fy * q[i].fy) / (q[i].mu_y * q[i].fz).max(1.0), 2),
                (s.v * det64::sin(s.beta) - s.r * c.cg_to_front_m).abs(),
                (s.v * det64::sin(s.beta) + s.r * c.cg_to_rear_m).abs(),
                m[0],
                m[1],
                m[2],
                -c.v4_aero.yaw_moment_nm,
            );
        }
        if ended(&p["until"], see(&w.cars()[0].vehicle), t_phase) {
            k += 1;
            t_phase = 0.0;
        }
        if !spun.is_nan() && t - spun > num(job, "after_spin", 0.3) {
            break;
        }
        if !caught.is_nan() && t - caught > num(job, "after_catch", 1.5) {
            break;
        }
    }
    // The longest time the slide stayed within ± 3° of one angle over 15°
    let (mut held, mut held_at) = (0.0f64, 0.0);
    let mut a = 0usize;
    for b in 0..betas.len() {
        let fits = |a: usize, b: usize| {
            let (mut lo, mut hi) = (f64::MAX, f64::MIN);
            for q in betas[a..=b].iter().step_by(10) {
                lo = lo.min(q.1);
                hi = hi.max(q.1);
            }
            hi - lo <= 6.0 && lo > 15.0
        };
        if b % 10 != 0 {
            continue;
        }
        while a < b && !fits(a, b) {
            a += 10;
        }
        let d = betas[b].0 - betas[a.min(b)].0;
        if d > held {
            held = d;
            held_at = betas[usize::midpoint(a.min(b), b)].1;
        }
    }
    if trace {
        std::fs::write(format!("{out}/{id}.csv"), csv).expect("csv");
    }
    let e = see(&w.cars()[0].vehicle);
    let outcome = if spun.is_nan() { if caught.is_nan() { "open" } else { "caught" } } else { "spun" };
    json!({
        "id": id, "car": car, "outcome": outcome, "max_beta": most, "t_max": t_most - t_slide, "swing_back": least, "largest": swing,
        "caught_s": caught - t_slide, "spun_s": spun - t_slide, "held_s": held, "held_deg": held_at, "slide_kmh": v_slide * 3.6,
        "straight_s": straight.0 - t_slide, "straight_kmh": straight.1 * 3.6,
        "end_kmh": e.v * 3.6, "end_beta": e.beta * DEG, "marks": marks, "tag": job.get("tag"),
    })
}

#[test]
#[ignore = "a measuring rig: SLIDE_CARS, SLIDE_JOBS and SLIDE_OUT"]
fn slide_audit() {
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k} is not set"));
    let (cars, jobs, out) = (env("SLIDE_CARS"), env("SLIDE_JOBS"), env("SLIDE_OUT"));
    std::fs::create_dir_all(&out).expect("out");
    let mut f = std::io::BufWriter::new(std::fs::File::create(format!("{out}/summary.jsonl")).expect("summary"));
    for line in std::fs::read_to_string(&jobs).expect("jobs").lines().filter(|l| !l.trim().is_empty()) {
        let job: Value = serde_json::from_str(line).unwrap_or_else(|e| panic!("{e}: {line}"));
        writeln!(f, "{}", run(&job, &cars, &out)).expect("write");
    }
}
