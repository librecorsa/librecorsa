//! The 2026 energy rules reach V4 cars through the world (`lc_ai::energy_rules`): Overtake activated outside a race,
//! judged at the Detection Line and activated at the Activation Line in one, its +0.5 MJ on the lap it starts, the
//! Boost button, the standing start, race control's calls and the session by name. V3 is left as it was.
//!
//! The circuit is a stadium oval on flat ground (two 500 m straights, 60 m half circles, 1377 m a lap) with a 2026
//! energy circuit whose Detection Line is 100 m before the line and Activation Line 30 m after it.

use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::energy_rules::{DETECTION_GAP_S, EnergyButtons};
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::PerformanceModeName;
use lc_sim::config::builtin::VEHICLE_CODE_LC26;
use lc_sim::ers_2026::EnergySession;
use lc_sim::serde_json::{self, Value, json};
use lc_sim::vehicle::VehicleInputs;

const STRAIGHT_M: f64 = 500.0;
const RADIUS_M: f64 = 60.0;

fn lap_m() -> f64 {
    2.0 * STRAIGHT_M + std::f64::consts::TAU * RADIUS_M
}

fn centre(s: f64) -> (f64, f64) {
    let half = std::f64::consts::PI * RADIUS_M;
    let h = STRAIGHT_M / 2.0;
    if s < STRAIGHT_M {
        (RADIUS_M, -h + s)
    } else if s < STRAIGHT_M + half {
        let a = (s - STRAIGHT_M) / RADIUS_M;
        (RADIUS_M * det64::cos(a), h + RADIUS_M * det64::sin(a))
    } else if s < 2.0 * STRAIGHT_M + half {
        (-RADIUS_M, h - (s - STRAIGHT_M - half))
    } else {
        let a = (s - 2.0 * STRAIGHT_M - half) / RADIUS_M;
        (-RADIUS_M * det64::cos(a), -h - RADIUS_M * det64::sin(a))
    }
}

fn oval() -> AiTrack {
    let n = 1377;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let (x, z) = centre(lap_m() * f64::from(i) / f64::from(n));
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, lap_m()).unwrap()
}

const DETECTION_M: f64 = 1277.0;
const ACTIVATION_M: f64 = 30.0;

fn circuit_json() -> String {
    let lap = lap_m();
    format!(
        r#"{{
  "lapLengthM": {lap},
  "drsZones": [],
  "straightZones": [{{"start": 0.03, "end": 0.30}}, {{"start": 0.53, "end": 0.80}}],
  "brakeAheadM": [],
  "ersCircuit": {{
    "source": "derived",
    "recharge": {{"race": 7000000, "practice": 7000000, "timeTrial": 6000000}},
    "overtakeExtraJ": 500000, "curves": "base", "alt1": [], "bigCut": [], "reset": [],
    "cutRateWps": 100000, "detectionM": {DETECTION_M}, "activationM": {ACTIVATION_M},
    "overtakeZones": [{{"fromM": 40, "toM": 410}}, {{"fromM": 730, "toM": 1100}}]
  }}
}}"#
    )
}

/// The oval, its circuit, and LC26s at lap distances `at` (m) moving at `speed_ms`, AI-driven when `ai`.
fn world(model: PhysicsModel, session: &str, at: &[f64], speed_ms: f64, ai: bool) -> SimWorld {
    world_with_skills(model, session, at, speed_ms, ai.then_some(&[0.97; MAX_GRID_CARS][..at.len()]))
}

/// As [`world`], each car AI-driven at its pace skill when `skills` are given.
fn world_with_skills(model: PhysicsModel, session: &str, at: &[f64], speed_ms: f64, skills: Option<&[f64]>) -> SimWorld {
    let track = oval();
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.load_ai_track(track.clone());
    w.load_circuit_json(&circuit_json()).unwrap();
    for (k, &s) in at.iter().enumerate() {
        w.set_overtaking_rules(k, "straight-mode-2026").unwrap();
        w.set_race_session_json(k, session).unwrap();
        let (x, _, z) = track.world_pos(s, 0.0);
        w.spawn_car(k, VEHICLE_CODE_LC26, x, 0.0, z, track.heading_rad(s), speed_ms).unwrap();
        if let Some(skills) = skills {
            let plan = Arc::new(DrivePlan::new(&track, &vec![0.0; track.n], CarLimits::new(GgvTable::for_model("lc26").unwrap(), 0.9)));
            w.enable_ai_driver(k, plan, AiDriverConfig { skill: skills[k], ..AiDriverConfig::default() }).unwrap();
        }
    }
    w
}

fn step(w: &mut SimWorld, input: VehicleInputs) {
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0] = input;
    w.step_500hz(&inputs);
}

const FLAT_OUT: f64 = 1.0;

fn pedals(throttle: f64, brake: f64) -> VehicleInputs {
    VehicleInputs { throttle, brake, ..VehicleInputs::default() }
}

#[test]
fn overtake_is_activated_all_the_time_outside_a_race_on_v4_only() {
    for session in [r#"{"session": "practice"}"#, r#"{"session": "qualifying"}"#] {
        let mut w = world(PhysicsModel::V4, session, &[200.0], 60.0, false);
        step(&mut w, pedals(FLAT_OUT, 0.0));
        assert!(w.cars()[0].vehicle.ers_overtake, "{session}: B7.2.3 b");
    }
    let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[200.0], 60.0, false);
    step(&mut w, pedals(FLAT_OUT, 0.0));
    assert!(!w.cars()[0].vehicle.ers_overtake, "race: not before it is earned");
    let mut w = world(PhysicsModel::V3, r#"{"session": "practice"}"#, &[200.0], 60.0, false);
    step(&mut w, pedals(FLAT_OUT, 0.0));
    assert!(!w.cars()[0].vehicle.ers_overtake, "V3 untouched");
}

#[test]
fn the_session_by_name_picks_the_events_figures() {
    let mut w = world(PhysicsModel::V4, r#"{"session": "qualifying"}"#, &[200.0], 60.0, false);
    assert_eq!(w.cars()[0].vehicle.ers_session, EnergySession::TimeTrial);
    w.set_race_session_json(0, r#"{"session": "race"}"#).unwrap();
    assert!(w.cars()[0].vehicle.in_race && w.cars()[0].vehicle.ers_session == EnergySession::Race);
    w.set_race_session_json(0, r#"{"session": "practice"}"#).unwrap();
    assert_eq!(w.cars()[0].vehicle.ers_session, EnergySession::Practice);
    assert!(w.set_race_session_json(0, r#"{"session": "sprint"}"#).is_err());
    assert!(w.set_race_session_json(0, r#"{"session": "race", "inRace": true}"#).is_err());
}

#[test]
fn a_standing_start_from_the_grid_deploys_nothing_below_50_kmh() {
    let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[200.0], 0.0, false);
    let e = |w: &SimWorld| w.cars()[0].vehicle.ers2026.as_ref().unwrap().is_standing_start();
    assert!(e(&w), "C5.2.12 armed at a race spawn from rest");
    // The lock ends at the first step the ERS control runs at 50 km/h or more (the launch clutch has to bite first)
    let (mut left_at, mut deployed_at) = (None, None);
    for i in 0..4000 {
        let before_kmh = w.cars()[0].vehicle.speed_ms() * 3.6;
        step(&mut w, pedals(FLAT_OUT, 0.0));
        let v = &w.cars()[0].vehicle;
        if before_kmh < 50.0 {
            assert!(v.telemetry.mguk_power <= 0.0, "step {i}: {before_kmh:.1} km/h, MGU-K {:.0} W", v.telemetry.mguk_power);
        }
        if left_at.is_none() && !e(&w) {
            left_at = Some(before_kmh);
        }
        if deployed_at.is_none() && v.telemetry.mguk_power > 0.0 {
            deployed_at = Some(before_kmh);
        }
    }
    assert!(left_at.expect("the lock ends") >= 49.0);
    assert!(deployed_at.expect("the MGU-K drives once free") >= 50.0);
    // Practice from rest is no grid start; a race spawn from rest is the same before and after the session is set
    let w = world(PhysicsModel::V4, r#"{"session": "practice"}"#, &[200.0], 0.0, false);
    assert!(!e(&w));
    let mut late = world(PhysicsModel::V4, r#"{"session": "practice"}"#, &[200.0], 0.0, false);
    late.set_race_session_json(0, r#"{"session": "race"}"#).unwrap();
    assert!(e(&late), "session after spawn arms as session before spawn");
    // start_race arms a car at rest in a race
    let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[200.0], 0.0, false);
    for _ in 0..3000 {
        step(&mut w, pedals(FLAT_OUT, 0.0));
    }
    for _ in 0..4000 {
        step(&mut w, pedals(0.0, 1.0));
    }
    assert!(!e(&w));
    w.start_race(1, 0);
    assert!(e(&w), "start_race from rest");
}

#[test]
fn the_boost_button_and_the_players_overtake_press() {
    let mut w = world(PhysicsModel::V4, r#"{"session": "practice"}"#, &[200.0], 60.0, false);
    w.set_energy_buttons(0, EnergyButtons { overtake: false, manual_override: true }).unwrap();
    step(&mut w, pedals(FLAT_OUT, 0.0));
    assert!(w.cars()[0].vehicle.ers_boost);
    w.set_energy_buttons(0, EnergyButtons::default()).unwrap();
    step(&mut w, pedals(FLAT_OUT, 0.0));
    assert!(!w.cars()[0].vehicle.ers_boost);
    // In a race, once activated: a press uses it, holding it changes nothing, the next press stops it
    let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[200.0], 60.0, false);
    let press = |w: &mut SimWorld, held: bool| {
        w.set_energy_buttons(0, EnergyButtons { overtake: held, manual_override: false }).unwrap();
        step(w, pedals(0.5, 0.0));
        w.cars()[0].vehicle.ers_overtake
    };
    assert!(!press(&mut w, true), "not activated: the press does nothing");
    press(&mut w, false);
    w.cars_mut()[0].energy.active = true;
    assert!(press(&mut w, true));
    assert!(press(&mut w, true));
    assert!(press(&mut w, false));
    assert!(!press(&mut w, true));
    // The safety car disables it (B7.2.2 c) and is on the car for C5.2.10
    press(&mut w, false);
    assert!(press(&mut w, true), "used again");
    w.set_race_control_json(0, r#"{"safetyCar": true}"#).unwrap();
    assert!(!press(&mut w, false));
    assert!(w.cars()[0].vehicle.ers_safety_car);
    assert!(w.set_race_control_json(0, r#"{"yellow": true}"#).is_err());
}

#[test]
fn the_pit_lane_entry_ends_the_lap() {
    let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[200.0], 60.0, false);
    for _ in 0..1500 {
        step(&mut w, pedals(FLAT_OUT, 0.0));
    }
    for _ in 0..500 {
        step(&mut w, pedals(0.0, 0.6));
    }
    let v = &w.cars()[0].vehicle;
    assert!(v.lap_harvest_j > 1.0e5 && v.lap_deploy_j > 1.0e5, "{} {}", v.lap_harvest_j, v.lap_deploy_j);
    w.set_race_control_json(0, r#"{"pitLane": true}"#).unwrap();
    let v = &w.cars()[0].vehicle;
    assert_eq!((v.lap_harvest_j, v.lap_deploy_j), (0.0, 0.0), "C5.2.2");
}

/// Two AI cars 25 m apart on the back straight, the follower the quicker: it is judged within the gap at the Detection
/// Line, half a bend on, activated at the Activation Line, spends Overtake on the overtaking stretch and has the +0.5 MJ
/// on the lap it started activated; the leader, with nobody within the gap ahead at its first crossing, is not.
#[test]
#[allow(clippy::cast_precision_loss)]
fn race_control_judges_the_follower_at_the_detection_line() {
    let mut w = world_with_skills(PhysicsModel::V4, r#"{"session": "race"}"#, &[1125.0, 1100.0], 30.0, Some(&[0.92, 1.03]));
    let (mut seen_active, mut seen_extra, mut seen_used) = (false, false, false);
    let mut lead_first: Option<bool> = None;
    let mut first_gap_s: Option<f64> = None;
    let mut lead_extra_lap1 = false;
    for _ in 0..40_000 {
        step(&mut w, VehicleInputs::default());
        let lead = &w.cars()[0];
        let follow = &w.cars()[1];
        if lead_first.is_none() && lead.energy.detection_at.is_some() {
            lead_first = Some(lead.energy.earned);
        }
        if first_gap_s.is_none() {
            first_gap_s = lead.energy.detection_at.zip(follow.energy.detection_at).map(|((led, _), (followed, _))| (followed as f64 - led as f64) * 0.002);
        }
        if lead.energy.race_dist_m < 2.0 * lap_m() {
            lead_extra_lap1 |= lead.vehicle.extra_recharge_j != 0.0;
        }
        seen_active |= follow.energy.active && follow.energy.activations > 0;
        seen_extra |= follow.vehicle.extra_recharge_j == 500_000.0;
        seen_used |= follow.vehicle.ers_overtake;
    }
    let gap_s = first_gap_s.expect("both crossed the Detection Line");
    assert!((0.0..DETECTION_GAP_S).contains(&gap_s), "the start puts the follower within the rules' gap at its first detection ({gap_s:.3} s)");
    let f = &w.cars()[1].energy;
    assert!(f.activations >= 2, "the follower crossed the Activation Line ({})", f.activations);
    assert!(seen_active, "activated");
    assert!(seen_used, "the AI spent it");
    assert!(seen_extra, "C5.2.10 iii");
    assert_eq!(lead_first, Some(false), "nobody within the gap ahead of the leader at its first crossing");
    assert!(!lead_extra_lap1);
}

#[test]
fn v4_takes_the_pages_verdict_at_the_detection_line() {
    // A follower 0.25 s behind the car ahead: the crate's own judge gives it Overtake, the page's word outranks it
    for (page, earned) in [
        (&[r#"{}"#][..], true),
        (&[r#"{"detectionOk": false}"#], false),
        (&[r#"{"detectionOk": true}"#], true),
        // Taken back, as after the flag: the crate judges again
        (&[r#"{"detectionOk": false}"#, r#"{"detectionOk": null}"#], true),
    ] {
        let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[DETECTION_M - 20.0, DETECTION_M - 5.0], 60.0, false);
        for said in page {
            w.set_race_control_json(0, said).unwrap();
        }
        for _ in 0..400 {
            step(&mut w, pedals(FLAT_OUT, 0.0));
        }
        assert!(w.cars()[0].energy.detection_at.is_some(), "crossed the Detection Line");
        assert_eq!(w.cars()[0].energy.earned, earned, "{page:?}");
    }
    // Alone on the road, as an online room's car is to this sim: only the page knows of the car ahead
    let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[DETECTION_M - 20.0], 60.0, false);
    w.set_race_control_json(0, r#"{"detectionOk": true}"#).unwrap();
    for _ in 0..400 {
        step(&mut w, pedals(FLAT_OUT, 0.0));
    }
    assert!(w.cars()[0].energy.earned);
}

#[test]
fn v4_flaps_obey_race_control_in_a_race() {
    let available = |w: &SimWorld| w.cars()[0].vehicle.telemetry.drs_available;
    // 2026: Straight Mode on a straight, until race control closes the aids
    for (model, shut) in [(PhysicsModel::V4, true), (PhysicsModel::V3, false)] {
        let mut w = world(model, r#"{"session": "race"}"#, &[100.0], 60.0, false);
        step(&mut w, pedals(FLAT_OUT, 0.0));
        assert!(available(&w), "{model:?}: open to it on the straight");
        w.set_race_control_json(0, r#"{"aidsLocked": true}"#).unwrap();
        step(&mut w, pedals(FLAT_OUT, 0.0));
        assert_eq!(!available(&w), shut, "{model:?}: under race control's call");
    }
    // 2011 to 2025: DRS in the zone only on the page's verdict at its detection point
    let zones = drs_circuit_json();
    for (page, open) in [
        (&[r#"{}"#][..], true),
        (&[r#"{"detectionOk": false}"#], false),
        (&[r#"{"detectionOk": true}"#], true),
        (&[r#"{"detectionOk": false}"#, r#"{"detectionOk": null}"#], true),
    ] {
        let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[0.03 * lap_m()], 60.0, false);
        w.load_circuit_json(&zones).unwrap();
        w.set_overtaking_rules(0, "drs-rear").unwrap();
        for said in page {
            w.set_race_control_json(0, said).unwrap();
        }
        for _ in 0..750 {
            step(&mut w, pedals(FLAT_OUT, 0.0));
        }
        assert_eq!(available(&w), open, "{page:?}");
    }
}

/// The oval with one DRS zone on its first straight.
fn drs_circuit_json() -> String {
    circuit_json().replace(r#""drsZones": []"#, r#""drsZones": [{"id": "1", "detection": 0.05, "start": 0.08, "end": 0.28}]"#)
}

/// The AI's flap goes by the same call: it opens in the zone once the page gives it the detection point, never without,
/// and shuts at once under race control's yellow.
#[test]
fn an_ai_car_uses_drs_only_when_race_control_gives_it() {
    for (page, opens) in [(r#"{"detectionOk": false}"#, false), (r#"{"detectionOk": true}"#, true)] {
        let mut w = world(PhysicsModel::V4, r#"{"session": "race"}"#, &[0.03 * lap_m()], 60.0, true);
        w.load_circuit_json(&drs_circuit_json()).unwrap();
        w.set_overtaking_rules(0, "drs-rear").unwrap();
        w.set_race_control_json(0, page).unwrap();
        // 4 s: through the zone and into the braking for the bend
        let opened = (0..2000).any(|_| {
            step(&mut w, VehicleInputs::default());
            w.cars()[0].vehicle.drs_open
        });
        assert_eq!(opened, opens, "{page}");
        if opens {
            w.set_race_control_json(0, r#"{"aidsLocked": true}"#).unwrap();
            step(&mut w, VehicleInputs::default());
            assert!(!w.cars()[0].vehicle.drs_open, "yellow: shut at once");
        }
    }
}

/// The AI track from a circuit's track data (as hosted) is the one built from the same centre line.
#[test]
fn the_ai_track_loads_from_track_data() {
    let n = 1377;
    let samples: Vec<String> = (0..n)
        .map(|i| {
            let (x, z) = centre(lap_m() * f64::from(i) / f64::from(n));
            format!(r#"{{"p": [{x:?}, 0.0, {z:?}], "w": 14.0, "b": 0.0, "kL": 0, "kR": 0}}"#)
        })
        .collect();
    let json = format!(r#"{{"metadata": {{"lengthMeters": {:?}}}, "samples": [{}]}}"#, lap_m(), samples.join(","));
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track_json(&json).unwrap();
    let (a, b) = (w.ai_track().unwrap(), oval());
    assert_eq!((a.n, a.length_m.to_bits()), (b.n, b.length_m.to_bits()));
    for s in [0.0, 333.3, 777.7, 1300.0] {
        assert_eq!(a.world_pos(s, 1.0), b.world_pos(s, 1.0));
        assert_eq!(a.heading_rad(s).to_bits(), b.heading_rad(s).to_bits());
    }
    assert!(w.load_ai_track_json(r#"{"metadata": {"lengthMeters": 100}, "samples": []}"#).is_err());
    assert!(w.load_ai_track_json(r#"{"samples": []}"#).is_err());
    assert!(w.load_ai_track_json(r#"{"metadata": {"lengthMeters": 100}, "samples": [{"p": [0, 0], "w": 1}]}"#).is_err());
}

/// An AI car's battery goes with what the page asks: a slow driver, whose skill never boosts, boosts to attack; told
/// to conserve or with nothing asked it runs its own plan, as before to the bit.
#[test]
fn an_ai_car_spends_its_battery_as_the_page_asks() {
    let run = |json: Option<&str>| {
        let mut w = world_with_skills(PhysicsModel::V4, r#"{"session": "race"}"#, &[100.0], 45.0, Some(&[0.9]));
        if let Some(j) = json {
            w.set_ai_driver_json(0, j).unwrap();
        }
        w.cars_mut()[0].vehicle.ers_energy_j = 0.5 * w.cars()[0].vehicle.config.ers.ers_max_charge;
        let (mut boosted, mut saved) = (false, false);
        for _ in 0..1500 {
            step(&mut w, VehicleInputs::default());
            let v = &w.cars()[0].vehicle;
            boosted |= v.ers_boost;
            saved |= matches!(v.performance_mode, PerformanceModeName::Lic | PerformanceModeName::Chr);
        }
        let v = &w.cars()[0].vehicle;
        (boosted, saved, [v.position.x, v.position.z, v.velocity.x, v.ers_energy_j].map(f64::to_bits))
    };
    let own = run(None);
    assert_eq!((own.0, own.1), (false, false));
    assert_eq!(run(Some(r#"{"ersIntent": "balanced"}"#)), own);
    assert_eq!(run(Some(r#"{"ersIntent": null}"#)), own);
    let attack = run(Some(r#"{"ersIntent": "attack"}"#));
    assert_eq!((attack.0, attack.1), (true, false));
    // Saving: its own plan of the lap, which keeps the store by itself, and no Boost on top. A saver mode lost it 2 s a lap
    assert_eq!(run(Some(r#"{"ersIntent": "conserve"}"#)), own);
    assert!(f64::from_bits(attack.2[3]) < f64::from_bits(own.2[3]));
    let mut w = world_with_skills(PhysicsModel::V4, r#"{"session": "race"}"#, &[100.0], 45.0, Some(&[0.9]));
    assert!(w.set_ai_driver_json(0, r#"{"ersIntent": "all"}"#).is_err());
}

/// The LC26 with its 2026 rules taken off, or a prototype's motor dials or an electric drive put on: the push button
/// and an AI car's intent reach their battery too.
fn other_car(change: impl FnOnce(&mut Value), ai: bool) -> SimWorld {
    let mut car: Value = serde_json::from_str(lc_sim::config::builtin::builtin_car(VEHICLE_CODE_LC26).unwrap().json).unwrap();
    car["ers"]["regulations"] = json!("f1-2025");
    change(&mut car);
    let track = oval();
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.load_ai_track(track.clone());
    w.register_car_config_json(90, &car.to_string()).unwrap();
    let (x, _, z) = track.world_pos(100.0, 0.0);
    w.spawn_car(0, 90, x, 0.0, z, track.heading_rad(100.0), 45.0).unwrap();
    if ai {
        let plan = Arc::new(DrivePlan::new(&track, &vec![0.0; track.n], CarLimits::new(GgvTable::for_model("lc26").unwrap(), 0.9)));
        w.enable_ai_driver(0, plan, AiDriverConfig { skill: 0.9, ..AiDriverConfig::default() }).unwrap();
    }
    w
}

#[test]
fn the_push_button_runs_another_cars_battery() {
    let mode = |w: &SimWorld| w.cars()[0].vehicle.performance_mode;
    let mut w = other_car(|_| {}, false);
    let own = mode(&w);
    assert_ne!(own, PerformanceModeName::Psh);
    let press = |w: &mut SimWorld, held: bool| {
        w.set_energy_buttons(0, EnergyButtons { overtake: false, manual_override: held }).unwrap();
        step(w, pedals(FLAT_OUT, 0.0));
        w.cars()[0].vehicle.performance_mode
    };
    assert_eq!(press(&mut w, true), PerformanceModeName::Psh);
    assert_eq!(press(&mut w, true), PerformanceModeName::Psh);
    assert_eq!(press(&mut w, false), own, "back in its own");
    // Its mode dialled while held: that one after
    press(&mut w, true);
    w.set_live_controls_json(0, r#"{"ersMode": "LIC"}"#).unwrap();
    assert_eq!(press(&mut w, true), PerformanceModeName::Psh);
    assert_eq!(press(&mut w, false), PerformanceModeName::Lic);

    let drive = |button: bool| {
        let mode = json!({"name": "OWN", "crank": [{"input": "throttle", "combine": "add", "lut": [[0, 0], [1, 0.25]], "min": 0, "max": 1}]});
        let mut w = other_car(|c| c["electricDrive"] = json!({"modes": [mode], "defaultMode": 0, "accounting": {"crankDischargeS": 10, "chargePerJ": 1e-7, "recovery": 0.5, "buttonOverride": button}}), false);
        press(&mut w, true);
        let held = w.cars()[0].vehicle.electric_drive_button;
        press(&mut w, false);
        (held, w.cars()[0].vehicle.electric_drive_button)
    };
    assert_eq!((drive(true), drive(false)), ((true, false), (false, false)));
}

#[test]
fn an_ai_cars_intent_reaches_a_push_mode_and_a_motor_dial() {
    let ask = |w: &mut SimWorld, intent: &str| {
        w.set_ai_driver_json(0, &format!(r#"{{"ersIntent": {intent}}}"#)).unwrap();
        step(w, VehicleInputs::default());
        (w.cars()[0].vehicle.performance_mode, w.cars()[0].vehicle.motor_deploy_kw)
    };
    let mut w = other_car(|_| {}, true);
    let own = w.cars()[0].vehicle.performance_mode;
    let modes = [r#""attack""#, r#""balanced""#, r#""conserve""#, "null"].map(|i| ask(&mut w, i).0);
    assert_eq!(modes, [PerformanceModeName::Psh, own, PerformanceModeName::Chr, own]);
    // A low store is saved whatever is asked, until it is back
    w.cars_mut()[0].vehicle.ers_energy_j = 0.17 * w.cars()[0].vehicle.config.ers.ers_max_charge;
    assert_eq!(ask(&mut w, r#""attack""#).0, PerformanceModeName::Chr);
    w.cars_mut()[0].vehicle.ers_energy_j = 0.25 * w.cars()[0].vehicle.config.ers.ers_max_charge;
    assert_eq!(ask(&mut w, r#""attack""#).0, PerformanceModeName::Chr);
    w.cars_mut()[0].vehicle.ers_energy_j = 0.3 * w.cars()[0].vehicle.config.ers.ers_max_charge;
    assert_eq!(ask(&mut w, r#""attack""#).0, PerformanceModeName::Psh);

    let dials = json!({"deployStepsKw": [0, 10, 20, 30, 40, 50], "defaultDeployIndex": 4, "regenStepsKw": [0, 200], "defaultRegenIndex": 1, "minDeploySpeedKmh": 0});
    let mut w = other_car(|c| c["hybridDials"] = dials, true);
    let kw = ["null", r#""attack""#, r#""balanced""#, r#""conserve""#].map(|i| ask(&mut w, i).1);
    assert_eq!(kw, [Some(40.0), Some(50.0), Some(20.0), Some(0.0)]);
}

/// Overtake earned doesn't run the store flat: told what to do with its battery, an AI car takes Overtake's power on
/// the overtaking stretches and the Boost only to attack, down to a floor; saving, neither. The page reads the store.
#[test]
fn an_ai_car_with_overtake_keeps_a_floor_in_its_store() {
    let run = |intent: Option<&str>, store: f64| {
        let mut w = world_with_skills(PhysicsModel::V4, r#"{"session": "race"}"#, &[100.0], 45.0, Some(&[0.9]));
        if let Some(i) = intent {
            w.set_ai_driver_json(0, &format!(r#"{{"ersIntent": "{i}"}}"#)).unwrap();
        }
        let full = w.cars()[0].vehicle.config.ers.ers_max_charge;
        w.cars_mut()[0].vehicle.ers_energy_j = store * full;
        w.cars_mut()[0].energy.active = true;
        // Its place on the lap is known from the second step
        step(&mut w, VehicleInputs::default());
        step(&mut w, VehicleInputs::default());
        let share = f64::from(w.battery_shares()[0]);
        assert!((share - w.cars()[0].vehicle.ers_energy_j / full).abs() < 1e-6 && w.battery_shares()[1] < 0.0);
        let v = &w.cars()[0].vehicle;
        (v.ers_overtake, v.ers_boost)
    };
    assert_eq!(run(None, 0.3), (true, true), "nothing asked: as before");
    assert_eq!(run(Some("balanced"), 0.3), (true, false));
    assert_eq!(run(Some("attack"), 0.3), (true, true));
    assert_eq!(run(Some("attack"), 0.19), (true, false), "the floor");
    assert_eq!(run(Some("conserve"), 0.5), (false, false));
    assert_eq!(run(Some("attack"), 0.1), (false, false), "a low store is saved");
}
