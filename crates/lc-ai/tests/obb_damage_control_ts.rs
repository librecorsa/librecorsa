//! lc-ai against the TypeScript it ports, value for value: `tests/oracle/vectors.txt` (written by
//! `tests/oracle/gen_vectors.mts` from the TS modules) holds inputs and the TS's outputs as f64 bits; each record is
//! replayed here and must match bit for bit.
//!
//! - `rng` / `hash`: `seededRng` draws, `hashString` and the field's damage seeds.
//! - `box_*`: `DEFAULT_CONTACT_BOX`, `contactBoxOfOutline`, `contactBoxOfConfig` (AMG GT3, tuned LC26).
//! - `obb` / `local`: `resolveCarToCarObbCollision` and `worldToCarLocal`.
//! - `dmg_*` / `wake_dmg`: `CarDamage` impact sequences (state, report, effects after each) and `withDamage`.
//! - `ctl_*` / `traits`: `AiCarControl` driven through knocks, spins, stops, rejoins; `aiControlTraits`.
//! - `cbox` / `capply` / `cincident` / `cdamage`: the `ai_race_contact` oracle scenario's own contacts: the state
//!   of each car each `applyRigidBodyCollision` was made on, and what it was handed; the incidents; the damage.
//!   Replayed through `fill_obb`, the impulse, the field caps and `CarDamage` with the wheel map.

use lc_ai::contact_box::{DEFAULT_CONTACT_BOX, contact_box_of_config, contact_box_of_outline};
use lc_ai::control::{AiCarControl, AiControlCarState, AiControlMode, ai_control_traits};
use lc_ai::damage::{
    CarDamage, CarDamageEffects, DamageImpact, DamageLevel, DamageZone, ImpactSource, Mulberry32, NO_DAMAGE_EFFECTS,
    TerminalDamageReason, damage_seed, hash_string, race_damage_seed, vehicle_wheel_effects, with_damage_wake,
};
use lc_ai::obb::{
    ObbCarState, RigidBodyCollisionCar, RigidBodyMass, clamp_obb_deltas, field_contact_dv_cap, field_contact_yaw_cap, fill_obb,
    resolve_car_to_car_obb_collision, world_to_car_local,
};
use lc_sim::aero_wake::AeroWakeState;
use lc_sim::body_outline::{ContactBox, OutlinePoint};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::math3d::{Quat, Vec3};

const CODES: [&str; 11] = ["YOU", "AIC", "AI2", "AI3", "AI4", "AI5", "AI6", "AI7", "A", "", "ZZZZ"];
const MODES: [AiControlMode; 6] =
    [AiControlMode::Racing, AiControlMode::Startled, AiControlMode::Spinning, AiControlMode::Stopped, AiControlMode::Rejoining, AiControlMode::Retired];
/// Largest difference allowed where a value goes through `Math.pow` (ulps).
const POW_ULPS: u64 = 2;
const LEVELS: [DamageLevel; 3] = [DamageLevel::Off, DamageLevel::Reduced, DamageLevel::Full];

fn records() -> Vec<(String, Vec<f64>)> {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/oracle/vectors.txt")).unwrap();
    text.lines()
        .map(|l| {
            let mut it = l.split(' ');
            let tag = it.next().unwrap().to_owned();
            (tag, it.map(|h| f64::from_bits(u64::from_str_radix(h, 16).unwrap())).collect())
        })
        .collect()
}

/// Bit-equal (any NaN equals any NaN).
fn same(a: f64, b: f64) -> bool {
    a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
}

/// Ulps between two finite doubles of the same sign (0 when bit-equal).
fn ulps(a: f64, b: f64) -> u64 {
    if same(a, b) {
        return 0;
    }
    #[allow(clippy::cast_possible_wrap)]
    let (x, y) = (a.to_bits() as i64, b.to_bits() as i64);
    x.abs_diff(y)
}

/// As [`check`], but within `max_ulps`; how many values were not bit-equal.
#[track_caller]
fn check_ulps(what: &str, got: &[f64], want: &[f64], max_ulps: u64) -> usize {
    assert_eq!(got.len(), want.len(), "{what}: arity");
    let mut off = 0;
    for (i, (&g, &w)) in got.iter().zip(want).enumerate() {
        let d = ulps(g, w);
        assert!(d <= max_ulps, "{what}[{i}]: got {g:e} ({:#018x}), TS {w:e} ({:#018x}): {d} ulps", g.to_bits(), w.to_bits());
        off += usize::from(d > 0);
    }
    off
}

#[track_caller]
fn check(what: &str, got: &[f64], want: &[f64]) {
    assert_eq!(got.len(), want.len(), "{what}: arity");
    for (i, (&g, &w)) in got.iter().zip(want).enumerate() {
        assert!(same(g, w), "{what}[{i}]: got {g:e} ({:#018x}), TS {w:e} ({:#018x})", g.to_bits(), w.to_bits());
    }
}

fn b(x: bool) -> f64 {
    f64::from(u8::from(x))
}

fn obb_car(v: &[f64]) -> RigidBodyCollisionCar {
    RigidBodyCollisionCar {
        x: v[0],
        y: v[1],
        z: v[2],
        fwd_x: v[3],
        fwd_z: v[4],
        vx: v[5],
        vz: v[6],
        yaw_rate_rad_s: v[7],
        mass_kg: v[8],
        yaw_inertia_kg_m2: v[9],
        half_length_m: v[10],
        half_width_m: v[11],
        centre_ahead_m: v[12],
    }
}

fn box_vals(b: &ContactBox) -> [f64; 4] {
    [b.half_length_m, b.half_width_m, b.centre_ahead_m, b.reach_m]
}

fn damage_state(d: &mut CarDamage) -> Vec<f64> {
    let reason = match d.terminal_reason {
        None => 0.0,
        Some(TerminalDamageReason::Collision) => 1.0,
        Some(TerminalDamageReason::WallImpact) => 2.0,
        Some(TerminalDamageReason::Suspension) => 3.0,
    };
    let mut v = vec![d.front, d.rear, d.left, d.right];
    v.extend(d.suspension);
    v.extend(d.toe_sign());
    v.extend(d.punctured.map(b));
    v.extend([b(d.terminal), reason, d.overall(), b(d.pristine())]);
    let e = d.effects();
    v.extend([e.front_downforce_mult, e.rear_downforce_mult, e.drag_mult]);
    v.extend(e.wheel_grip_mult);
    v.extend(e.wheel_toe_rad);
    v.push(e.power_mult);
    v
}

fn zone_index(z: DamageZone) -> f64 {
    match z {
        DamageZone::Front => 0.0,
        DamageZone::Rear => 1.0,
        DamageZone::Left => 2.0,
        DamageZone::Right => 3.0,
    }
}

fn mode_index(m: AiControlMode) -> f64 {
    #[allow(clippy::cast_precision_loss)]
    let i = MODES.iter().position(|&x| x == m).unwrap() as f64;
    i
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn idx(x: f64) -> usize {
    x as usize
}

#[test]
fn rng_hash_and_boxes_match_the_ts() {
    let (mut n_rng, mut n_box) = (0, 0);
    for (tag, v) in records() {
        match tag.as_str() {
            "rng" => {
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let mut r = Mulberry32::new(v[0] as u32);
                let got: Vec<f64> = (0..8).map(|_| r.next_f64()).collect();
                check("seededRng", &got, &v[1..]);
                n_rng += 1;
            }
            "hash" => {
                let c = CODES[idx(v[0])];
                check(&format!("hashString({c:?})"), &[f64::from(hash_string(c)), f64::from(damage_seed(c))], &v[1..]);
            }
            "box_default" => check("DEFAULT_CONTACT_BOX", &box_vals(&DEFAULT_CONTACT_BOX), &v),
            "box_outline" => {
                let n = idx(v[0]);
                let pts: Vec<OutlinePoint> = (0..n).map(|i| OutlinePoint { x: v[1 + 2 * i], z: v[2 + 2 * i] }).collect();
                check("contactBoxOfOutline", &box_vals(&contact_box_of_outline(&pts)), &v[1 + 2 * n..]);
                n_box += 1;
            }
            "box_config" => {
                let cfg = if v[0] == 0.0 { CarPhysicsConfig::amg_gt3() } else { CarPhysicsConfig::lc26_tuned() };
                check("contactBoxOfConfig", &box_vals(&contact_box_of_config(&cfg, None)), &v[1..]);
                n_box += 1;
            }
            _ => {}
        }
    }
    assert!(n_rng >= 5 && n_box >= 42, "vectors present ({n_rng} rng, {n_box} boxes)");
}

#[test]
fn obb_impulse_matches_the_ts() {
    let (mut n, mut hits) = (0, 0);
    for (tag, v) in records() {
        match tag.as_str() {
            "obb" => {
                let (a, bb) = (obb_car(&v[0..13]), obb_car(&v[13..26]));
                let h = resolve_car_to_car_obb_collision(&a, &bb, v[26], v[27]);
                let got = [
                    b(h.collided),
                    h.penetration_m,
                    h.nx,
                    h.nz,
                    h.impact_speed_ms,
                    h.contact_x,
                    h.contact_z,
                    h.pos_delta_a[0],
                    h.pos_delta_a[1],
                    h.pos_delta_b[0],
                    h.pos_delta_b[1],
                    h.vel_delta_a[0],
                    h.vel_delta_a[1],
                    h.vel_delta_b[0],
                    h.vel_delta_b[1],
                    h.yaw_delta_a,
                    h.yaw_delta_b,
                ];
                check(&format!("resolveCarToCarObbCollision #{n}"), &got, &v[28..]);
                n += 1;
                hits += usize::from(h.collided && h.impact_speed_ms > 0.0);
            }
            "local" => {
                let (x, z) = world_to_car_local(v[0], v[1], v[2], v[3], v[4], v[5]);
                check("worldToCarLocal", &[x, z], &v[6..]);
            }
            _ => {}
        }
    }
    println!("{n} OBB pairs, {hits} with an impulse");
    assert!(n >= 400 && hits >= 100, "coverage: {n} pairs, {hits} impulses");
}

#[test]
fn damage_matches_the_ts() {
    let mut car: Option<CarDamage> = None;
    let (mut n, mut punctures, mut terminals, mut pow_records) = (0, 0, 0, 0);
    for (tag, v) in records() {
        match tag.as_str() {
            "dmg_new" => {
                let code = CODES[idx(v[3])];
                car = Some(CarDamage::new(LEVELS[idx(v[0])], v[1], v[2], Mulberry32::new(damage_seed(code)), v[4]));
            }
            "dmg_hit" => {
                let d = car.as_mut().unwrap();
                let source = if v[3] == 1.0 { ImpactSource::Wall } else { ImpactSource::Car };
                let r = d.register_impact(&DamageImpact { local_x: v[0], local_z: v[1], speed_ms: v[2], source });
                let mut got = vec![
                    b(r.is_some()),
                    r.map_or(0.0, |r| r.severity),
                    r.map_or(0.0, |r| zone_index(r.zone)),
                    b(r.is_some_and(|r| r.puncture)),
                    b(r.is_some_and(|r| r.terminal)),
                ];
                got.extend(damage_state(d));
                // The aero share is `Math.pow`: V8's fdlibm `pow` against lc_math's correctly rounded one, which can
                // differ in the last place (and carry it into the zone sums and effects); everything else is bit-equal
                let off = check_ulps(&format!("registerImpact #{n}"), &got, &v[4..], POW_ULPS);
                if off > 0 {
                    pow_records += 1;
                }
                punctures += usize::from(r.is_some_and(|r| r.puncture));
                terminals += usize::from(r.is_some_and(|r| r.terminal));
                n += 1;
            }
            "wake_dmg" => {
                let wake = (v[0] == 1.0).then_some(AeroWakeState {
                    drag_multiplier: 0.83,
                    front_downforce_multiplier: 0.94,
                    rear_downforce_multiplier: 0.97,
                    total_downforce_multiplier: 0.955,
                    cop_front_shift_pct: -0.64,
                    wake_intensity: 0.17,
                    spray_intensity: 0.05,
                });
                let effects = match idx(v[1]) {
                    0 => None,
                    1 => Some(NO_DAMAGE_EFFECTS),
                    _ => Some(CarDamageEffects { front_downforce_mult: 0.7, rear_downforce_mult: 0.9, drag_mult: 1.04, ..NO_DAMAGE_EFFECTS }),
                };
                let r = with_damage_wake(wake, effects.as_ref());
                let got = r.map_or([0.0; 8], |w| {
                    [
                        1.0,
                        w.drag_multiplier,
                        w.front_downforce_multiplier,
                        w.rear_downforce_multiplier,
                        w.total_downforce_multiplier,
                        w.cop_front_shift_pct,
                        w.wake_intensity,
                        w.spray_intensity,
                    ]
                });
                check("withDamage", &got, &v[2..]);
            }
            _ => {}
        }
    }
    println!("{n} impacts, {punctures} punctures, {terminals} terminal; {pow_records} within {POW_ULPS} ulps of the TS, the rest bit-equal");
    assert!(n >= 200 && punctures > 0 && terminals > 0, "coverage");
}

#[test]
fn ai_control_matches_the_ts() {
    let mut c = AiCarControl::default();
    let mut seen = [0usize; 6];
    let state = |v: &[f64]| AiControlCarState {
        vx_ms: v[0],
        vy_ms: v[1],
        yaw_rate_rad_s: v[2],
        road_yaw_rate_rad_s: v[3],
        heading_err_rad: v[4],
        lateral_m: v[5],
        steer: v[6],
        throttle: v[7],
        brake: v[8],
        v4: false,
    };
    for (n, (tag, v)) in records().into_iter().enumerate() {
        match tag.as_str() {
            "ctl_new" => c = AiCarControl::new(v[0], v[1]),
            "ctl_knock" => {
                c.knock(&state(&v[0..9]), v[9] == 1.0);
                check("knock", &[mode_index(c.mode)], &v[10..]);
            }
            "ctl_stall" => {
                c.stall();
                check("stall", &[mode_index(c.mode)], &v);
            }
            "ctl_retire" => {
                c.retire();
                check("retire", &[mode_index(c.mode)], &v);
            }
            "ctl_marshalled" => {
                c.marshalled();
                check("marshalled", &[mode_index(c.mode)], &v);
            }
            "ctl_upd" => {
                let o = c.update(v[0], &state(&v[1..10]), v[10] == 1.0);
                seen[idx(mode_index(c.mode))] += 1;
                let got = [
                    b(o.autopilot),
                    o.inputs.throttle,
                    o.inputs.brake,
                    o.inputs.analog_steer,
                    o.speed_cap_ms,
                    mode_index(c.mode),
                    f64::from(c.spins),
                    b(c.needs_marshal),
                    b(c.incident()),
                ];
                // (the TS's inputs object is stale while the autopilot drives: compare pedals only when they apply)
                if o.autopilot {
                    check(&format!("update@{n}"), &[got[0], got[4], got[5], got[6], got[7], got[8]], &[v[11], v[15], v[16], v[17], v[18], v[19]]);
                } else {
                    check(&format!("update@{n}"), &got, &v[11..]);
                }
            }
            "traits" => {
                let (r, cs) = ai_control_traits(v[0], v[1]);
                check("aiControlTraits", &[r, cs], &v[2..]);
            }
            _ => {}
        }
    }
    println!("control frames per mode {seen:?}");
    assert!(seen.iter().all(|&k| k > 0), "every mode covered: {seen:?}");
}

/// The `ai_race_contact` scenario's own contacts: each pair's two `applyRigidBodyCollision` calls (A then B) carry
/// both cars' state as the field read it; the impulse and the caps must give exactly what the TS handed them, the
/// incidents the same closing speeds, and the damage (each car's dice seeded by its code) the same state.
#[test]
fn oracle_scenario_contacts_match_the_ts() {
    let recs = records();
    let mut boxes = Vec::new();
    let mut masses = Vec::new();
    for (tag, v) in &recs {
        if tag == "cbox" {
            boxes.push(ContactBox { half_length_m: v[1], half_width_m: v[2], centre_ahead_m: v[3], reach_m: v[4] });
            masses.push((v[5], v[6], v[7]));
        }
    }
    assert_eq!(boxes.len(), 8, "eight cars");
    // The field's slot order: its seven AI cars, then the player's
    let order: Vec<usize> = recs.iter().find(|(t, _)| t == "corder").map(|(_, v)| v.iter().map(|&x| idx(x)).collect()).unwrap();
    let slot_of = |car: usize| order.iter().position(|&c| c == car).unwrap();
    let calls: Vec<&Vec<f64>> = recs.iter().filter(|(t, _)| t == "capply").map(|(_, v)| v).collect();
    let incidents: Vec<&Vec<f64>> = recs.iter().filter(|(t, _)| t == "cincident").map(|(_, v)| v).collect();
    assert!(calls.len() % 2 == 0 && !calls.is_empty(), "calls come in pairs");
    let mut damage: Vec<CarDamage> = (0..8)
        // The field's seed 7, its first race: `startRace` reseeds every car's dice
        .map(|i| {
            CarDamage::new(DamageLevel::Full, boxes[i].half_length_m, boxes[i].half_width_m, Mulberry32::new(race_damage_seed(7, 1, CODES[i])), boxes[i].centre_ahead_m)
        })
        .collect();
    let mut want_vehicle: Vec<&Vec<f64>> = recs.iter().filter(|(t, _)| t == "cvehdmg").map(|(_, v)| v).collect();
    want_vehicle.reverse();
    let mut want_damage: Vec<(usize, usize, &Vec<f64>)> =
        recs.iter().filter(|(t, _)| t == "cdamage").map(|(_, v)| (idx(v[0]), idx(v[1]), v)).collect();
    want_damage.reverse();
    let mut inc = incidents.iter();
    let mut first: Option<(usize, f64, [usize; 2])> = None;
    let state_of = |c: &[f64]| -> ObbCarState {
        let car = idx(c[1]);
        let (cg, inertia, chassis) = masses[car];
        let s = ObbCarState::from_rigid_body(
            Vec3::new(c[2], c[3], c[4]),
            Quat { x: c[5], y: c[6], z: c[7], w: c[8] },
            Vec3::new(c[9], c[10], c[11]),
            Vec3::new(c[12], c[13], c[14]),
            RigidBodyMass { cg_height_m: cg, total_mass_kg: c[15], yaw_inertia_kg_m2: inertia, chassis_mass_kg: chassis },
        );
        // F12026CarSim's getters, as the TS read them
        check(
            &format!("car {car} pose / speeds / mass @ frame {}", c[0]),
            &[s.world_x, s.world_y, s.world_z, s.vx_ms, s.vy_ms, s.yaw_rate_rad_s, s.mass_kg, s.yaw_inertia_kg_m2],
            &c[16..24],
        );
        s
    };
    let mut pairs = 0;
    for pair in calls.chunks(2) {
        let (ca, cb) = (pair[0], pair[1]);
        assert_eq!(ca[0], cb[0], "a pair's calls are in one frame");
        let (ia, ib) = (idx(ca[1]), idx(cb[1]));
        assert!(slot_of(ia) < slot_of(ib), "pairs in the field's slot order");
        let (sa, sb) = (state_of(ca), state_of(cb));
        let (mut ba, mut bb) = (RigidBodyCollisionCar::default(), RigidBodyCollisionCar::default());
        fill_obb(&sa, &boxes[ia], &mut ba);
        fill_obb(&sb, &boxes[ib], &mut bb);
        let h = resolve_car_to_car_obb_collision(&ba, &bb, 0.22, 0.28);
        assert!(h.collided);
        let (dv, dy) = (field_contact_dv_cap(h.impact_speed_ms), field_contact_yaw_cap(h.impact_speed_ms));
        let da = clamp_obb_deltas(h.pos_delta_a, h.vel_delta_a, h.yaw_delta_a, dv, dy);
        let db = clamp_obb_deltas(h.pos_delta_b, h.vel_delta_b, h.yaw_delta_b, dv, dy);
        let frame = idx(ca[0]);
        check(&format!("deltas to car {ia} @ frame {frame}"), &[da.dx, da.dz, da.dvx, da.dvz, da.dyaw], &ca[24..29]);
        check(&format!("deltas to car {ib} @ frame {frame}"), &[db.dx, db.dz, db.dvx, db.dvz, db.dyaw], &cb[24..29]);
        if h.impact_speed_ms > 0.5 {
            let w = inc.next().expect("an incident for this contact");
            assert_eq!(idx(w[0]), frame, "incident frame");
            let codes = [idx(w[1]), idx(w[2])];
            assert!(codes.contains(&ia) && codes.contains(&ib), "incident cars");
            check("incident closing speed", &[h.impact_speed_ms], &w[3..4]);
            first.get_or_insert((frame, h.impact_speed_ms, [ia, ib]));
        }
        for (i, bx, d) in [(ia, &ba, &da), (ib, &bb, &db)] {
            let _ = d;
            if h.impact_speed_ms > 1.0 {
                let (lx, lz) = world_to_car_local(h.contact_x, h.contact_z, bx.x, bx.z, bx.fwd_x, bx.fwd_z);
                let _ = damage[i].register_impact(&DamageImpact { local_x: lx, local_z: lz, speed_ms: h.impact_speed_ms, source: ImpactSource::Car });
            }
        }
        // The damage after the frame, where the TS's changed
        let last_of_frame = calls.iter().rposition(|c| idx(c[0]) == frame).unwrap() == calls.iter().position(|c| std::ptr::eq(*c, cb)).unwrap();
        if last_of_frame {
            while want_damage.last().is_some_and(|(f, _, _)| *f == frame) {
                let (_, car, v) = want_damage.pop().unwrap();
                check(&format!("damage of car {car} after frame {frame}"), &damage_state(&mut damage[car]), &v[2..]);
                // ... and on its vehicle, through the [1, 0, 3, 2] wheel map
                let wv = want_vehicle.pop().unwrap();
                assert_eq!((idx(wv[0]), idx(wv[1])), (frame, car));
                let e = damage[car].effects();
                let (grip, toe) = vehicle_wheel_effects(&e);
                let mut got = grip.to_vec();
                got.extend(toe);
                got.push(e.power_mult);
                check(&format!("vehicle damage of car {car} after frame {frame}"), &got, &wv[2..]);
            }
        }
        pairs += 1;
    }
    assert!(inc.next().is_none(), "every incident replayed");
    assert!(want_damage.is_empty(), "every damage change replayed");
    let (frame, impact, cars) = first.unwrap();
    // The fixture's fingerprints (manifest): first contact at frame 299 between YOU and AIC, closing at 19.777446 m/s
    assert_eq!((frame, cars), (299, [1, 0]));
    assert!((impact - 19.777_446).abs() < 5e-7, "closing speed {impact}");
    // Damage reaches the vehicle with the wheel map: the TS's AIC ended with grip on its RF wheel (damage FR)
    assert!(want_vehicle.is_empty());
    let mut grip = |car: usize| vehicle_wheel_effects(&damage[car].effects()).0;
    println!(
        "{pairs} contact pairs, {} incidents; first at frame {frame} closing {impact:.6} m/s; vehicle grip LF RF LR RR: YOU {:?}, AIC {:?}",
        incidents.len(),
        grip(0),
        grip(1)
    );
}
