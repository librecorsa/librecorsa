//! What the session and the garage tell each car beside its setup (`F12026CarSim`'s setters): the weather under it,
//! its tyres, its aero package and whether it races. Each comes as JSON for one grid place, is checked whole (a field
//! this does not know, or a value of the wrong shape, refuses the lot), and is kept for the place: on the car there
//! now and on any car spawned there later.
//!
//! | JSON | TS | World |
//! |---|---|---|
//! | [`WeatherSample`] | `setWeatherSample` | `SimWorld::set_weather_json` |
//! | [`TyreChoice`] | the compound setter, `setTyreSetup`, `coldGarageStart` | `SimWorld::set_tyres_json` |
//! | [`AeroChoice`] | the `aeroPreset` setter | `SimWorld::set_aero_json` |
//! | [`RaceSession`] | `inRace`, `setEnergySession` | `SimWorld::set_race_session_json` |
//! | [`LiveControls`] | `setLiveTuner` | `SimWorld::set_live_controls_json` |
//! | [`TrackSurface`] | the road's grip preset and `trackEvolutionTimeScale` | `SimWorld::set_track_surface_json` |
//! | [`PitService`] | `fitNewTyres`, the compound setter and the repair at a stop | `SimWorld::pit_service_json` |
//!
//! The blankets are the setup's (`tyreBlankets` in the `LCS4` setup, `SimWorld::load_setup_lcs4`), as in the TS. The
//! garage's limits (`coldPsiRange`, the camber ranges, `setupPressureRefC`) are the TS profile's: the values come
//! here as the TS car holds them after its own clamp.

use lc_sim::config::{CompoundSlot, PerformanceModeName};
use lc_sim::sim_realism::{SimRealism, SimRealismFlags};
use lc_sim::serde_json::{self, Map, Value};
use lc_sim::vehicle::{Vec3, VehiclePhysics};
use lc_track::evolution::SurfaceGripPreset;

use crate::circuit::OvertakingRules;
use crate::damage::DamageLevel;
use crate::driver_aids::DriverAidsConfig;
use crate::js;
use crate::spline::REFERENCE_AMBIENT_C;

/// The weather under one car (`WeatherContactSample`):
///
/// ```json
/// {"waterMm": 0.4, "wetness": 0.3, "ambientC": 18,
///  "wheelWaterMm": [0.4, 0.4, 0.5, 0.5], "windVxMs": 2, "windVzMs": -1, "lowGrip": false, "trackTempC": 24}
/// ```
///
/// `waterMm` (≥ 0), `wetness` (0..1) and `ambientC` are required. `wheelWaterMm` is per wheel in the TS's order
/// (FR, FL, RR, RL), each ≥ 0; without it every wheel has `waterMm`. The wind (m/s, world x and z) is calm when not
/// given. `lowGrip` (race control's low-grip call) shuts the 2026 straight-mode flaps and the overtake boost on a car
/// racing to `straight-mode-2026`. `trackTempC` is the road's temperature while no track evolution runs (with one,
/// the evolution's own). `lineWaterMm` (the TS braking guide's) is accepted and not used.
///
/// The air density is the circuit's at 27 °C (`SimWorld::set_air_density`, else the car's own) scaled to `ambientC`
/// as a gas: `ρ × (27 + 273.15) / (ambientC + 273.15)`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WeatherSample {
    pub water_mm: f64,
    pub wetness: f64,
    pub ambient_c: f64,
    /// FR, FL, RR, RL, as sent.
    pub wheel_water_mm: Option<[f64; 4]>,
    pub wind_xz: [f64; 2],
    pub low_grip: bool,
    pub track_temp_c: Option<f64>,
}

impl WeatherSample {
    /// # Errors
    /// Not JSON, a field missing or of the wrong shape, or a field this does not know.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        let o = object(json, "weather")?;
        known(&o, "weather", &["waterMm", "wetness", "ambientC", "wheelWaterMm", "windVxMs", "windVzMs", "lowGrip", "lineWaterMm", "trackTempC"])?;
        let water_mm = at_least(&o, "weather", "waterMm", 0.0)?;
        let wetness = num(&o, "weather", "wetness")?;
        if !(0.0..=1.0).contains(&wetness) {
            return Err("weather: wetness is not 0..1".to_string());
        }
        let ambient_c = num(&o, "weather", "ambientC")?;
        if ambient_c <= -273.15 {
            return Err("weather: ambientC is below absolute zero".to_string());
        }
        let wheel_water_mm = match o.get("wheelWaterMm") {
            None | Some(Value::Null) => None,
            Some(Value::Array(a)) if a.len() == 4 => {
                let mut w = [0.0; 4];
                for (d, x) in w.iter_mut().zip(a) {
                    *d = x.as_f64().filter(|x| x.is_finite() && *x >= 0.0).ok_or("weather: wheelWaterMm holds four numbers >= 0")?;
                }
                Some(w)
            }
            Some(_) => return Err("weather: wheelWaterMm holds four numbers >= 0 (FR, FL, RR, RL)".to_string()),
        };
        if let Some(x) = o.get("lineWaterMm").filter(|x| !x.is_null()) {
            x.as_f64().filter(|x| x.is_finite() && *x >= 0.0).ok_or("weather: lineWaterMm is not a number >= 0")?;
        }
        Ok(Self {
            water_mm,
            wetness,
            ambient_c,
            wheel_water_mm,
            wind_xz: [optional_num(&o, "weather", "windVxMs")?.unwrap_or(0.0), optional_num(&o, "weather", "windVzMs")?.unwrap_or(0.0)],
            low_grip: optional_bool(&o, "weather", "lowGrip")?.unwrap_or(false),
            track_temp_c: optional_num(&o, "weather", "trackTempC")?,
        })
    }

    /// The circuit's air at 27 °C (`rho_27`), at this sample's temperature.
    #[must_use]
    pub fn air_density(&self, rho_27: f64) -> f64 {
        rho_27 * ((REFERENCE_AMBIENT_C + 273.15) / (self.ambient_c + 273.15))
    }

    /// Onto `v` (`setWeatherSample`), its flaps and boost told of a low-grip call under `rules`.
    pub fn apply_to(&self, v: &mut VehiclePhysics, rho_27: f64, rules: OvertakingRules) {
        v.water_mm = self.water_mm;
        // Sent FR, FL, RR, RL; the vehicle's LF, RF, LR, RR
        v.wheel_water_mm = self.wheel_water_mm.map_or([self.water_mm; 4], |w| [w[1], w[0], w[3], w[2]]);
        v.wetness = self.wetness;
        v.ambient_c = self.ambient_c;
        v.wind_world = Vec3::new(self.wind_xz[0], 0.0, self.wind_xz[1]);
        v.air_density = self.air_density(rho_27);
        if let Some(t) = self.track_temp_c {
            v.base_track_temp_c = t;
            v.track_temp_c = t;
        }
        apply_low_grip(v, self.low_grip, rules);
    }
}

/// Race control's low-grip call onto a car's flaps and boost: heard only under the 2026 straight-mode rules.
pub fn apply_low_grip(v: &mut VehiclePhysics, low_grip: bool, rules: OvertakingRules) {
    let straight = rules == OvertakingRules::StraightMode2026;
    v.flaps_low_grip = straight.then_some(low_grip);
    v.ers_low_grip = straight && low_grip;
}

/// One car's tyres:
///
/// ```json
/// {"compound": "medium", "coldGarageStart": true,
///  "coldPressurePsi": {"fl": 21.5, "fr": 21.5, "rl": 20.0, "rr": 20.0}, "camberDeg": {"front": -3.2, "rear": -2.0}}
/// ```
///
/// Every field is optional, and a choice replaces the place's whole choice: a field left out is the default at the
/// next spawn. `compound` is a slot (`supersoft`, `soft`, `medium`, `hard`, `intermediate`, `wet`; a
/// car with no super soft fits its soft): a new set goes on the car now (the TS's compound setter). The cold
/// pressures (psi gauge, > 0) and camber (°) are the TS car's after its clamp (`coldPsi` and the suspensions'
/// `staticCamber`); without them, the compound's own pressures and the car's own camber. `coldGarageStart` is the TS
/// car's `coldGarageStart` for its next start (the realism's cold start, not on a flying, race or hill-climb start
/// or under the autopilot): its tyres at the air's temperature unless on blankets, its brakes at the garage's. It
/// takes effect at every spawn at the place while set, and the car's own flag is cleared once it has started (a
/// later reset of that car is not a cold start), as in the TS.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TyreChoice {
    pub compound: Option<CompoundSlot>,
    pub cold_garage_start: bool,
    /// fl, fr, rl, rr.
    pub cold_psi: Option<[f64; 4]>,
    /// front, rear.
    pub camber_deg: Option<[f64; 2]>,
}

impl TyreChoice {
    /// # Errors
    /// Not JSON, a field of the wrong shape, or a field this does not know.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        let o = object(json, "tyres")?;
        known(&o, "tyres", &["compound", "coldGarageStart", "coldPressurePsi", "camberDeg"])?;
        let compound = optional_compound(&o, "tyres")?;
        let cold_psi = match o.get("coldPressurePsi") {
            None | Some(Value::Null) => None,
            Some(Value::Object(p)) => {
                known(p, "tyres: coldPressurePsi", &["fl", "fr", "rl", "rr"])?;
                let mut psi = [0.0; 4];
                for (d, k) in psi.iter_mut().zip(["fl", "fr", "rl", "rr"]) {
                    *d = num(p, "tyres: coldPressurePsi", k)?;
                    if *d <= 0.0 {
                        return Err(format!("tyres: coldPressurePsi.{k} is not > 0"));
                    }
                }
                Some(psi)
            }
            Some(_) => return Err("tyres: coldPressurePsi is not {fl, fr, rl, rr}".to_string()),
        };
        let camber_deg = match o.get("camberDeg") {
            None | Some(Value::Null) => None,
            Some(Value::Object(c)) => {
                known(c, "tyres: camberDeg", &["front", "rear"])?;
                Some([num(c, "tyres: camberDeg", "front")?, num(c, "tyres: camberDeg", "rear")?])
            }
            Some(_) => return Err("tyres: camberDeg is not {front, rear}".to_string()),
        };
        Ok(Self { compound, cold_garage_start: optional_bool(&o, "tyres", "coldGarageStart")?.unwrap_or(false), cold_psi, camber_deg })
    }

    /// The camber onto `v`'s suspension (`staticCamber`; the setup's later loads keep it). A ported car's links on V4 add
    /// what they gain up to the ride height (`VehiclePhysics::set_v4_ride_offset_m`).
    pub fn apply_camber(&self, v: &mut VehiclePhysics) {
        if let Some([front, rear]) = self.camber_deg {
            v.config.suspensions.front.static_camber = front;
            v.config.suspensions.rear.static_camber = rear;
            v.axles[0].spec.static_camber = front;
            v.axles[1].spec.static_camber = rear;
        }
    }

    /// The cold pressures onto `v`'s wheels at their gas's temperature now (`applyColdPressures`).
    pub fn apply_cold_pressures(&self, v: &mut VehiclePhysics) {
        if let Some([fl, fr, rl, rr]) = self.cold_psi {
            for w in &mut v.wheels {
                w.cold_pressure_psi = match (w.is_front, w.is_left) {
                    (true, true) => fl,
                    (true, false) => fr,
                    (false, true) => rl,
                    (false, false) => rr,
                };
            }
            v.refresh_tyre_pressures();
        }
    }
}

/// One car's aero package (the profile's `aeroPackagesDeg` of the preset on):
///
/// ```json
/// {"packageDeg": [-1.5, -3]}
/// ```
///
/// Degrees added to the front and rear wings (each −90..90), on top of the setup's wing clicks × the car's own click
/// size (its garage's `wing_click_deg`). V4 only: a V3 car's wings stay as its data sets them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AeroChoice {
    pub package_deg: [f64; 2],
}

impl AeroChoice {
    /// # Errors
    /// Not JSON, `packageDeg` missing or not two numbers in −90..90, or a field this does not know.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        let o = object(json, "aero")?;
        known(&o, "aero", &["packageDeg"])?;
        match o.get("packageDeg").and_then(Value::as_array).map(Vec::as_slice) {
            Some([f, r]) => match (f.as_f64(), r.as_f64()) {
                (Some(f), Some(r)) if f.is_finite() && r.is_finite() && f.abs() <= 90.0 && r.abs() <= 90.0 => Ok(Self { package_deg: [f, r] }),
                _ => Err("aero: packageDeg is not two numbers in -90..90".to_string()),
            },
            _ => Err("aero: packageDeg is not [front, rear]".to_string()),
        }
    }
}

/// Whether one car races, and its session's energy allowances:
///
/// ```json
/// {"inRace": true, "timeTrial": false}
/// ```
///
/// Both optional, `false` when not given. `inRace` is the TS car's `inRace` (or race control's racing); the 2026
/// energy session is the race's when racing, else a time trial's when `timeTrial` (`setEnergySession`), else
/// practice's.
///
/// Or the session by name, `{"session": "practice" | "qualifying" | "timeTrial" | "race"}`, without the two flags:
/// qualifying and a time trial drive on the event's qualifying figures (C5.2.10 ii, B7.2.1 b iv), practice on its
/// other sessions' (B7.2.1 b iii), a race on the race's. Outside a race Overtake is activated all the time (B7.2.3 b).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RaceSession {
    pub in_race: bool,
    pub time_trial: bool,
}

impl RaceSession {
    /// # Errors
    /// Not JSON, a field that is not a boolean, or a field this does not know.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        let o = object(json, "race session")?;
        known(&o, "race session", &["inRace", "timeTrial", "session"])?;
        if let Some(name) = o.get("session") {
            if o.contains_key("inRace") || o.contains_key("timeTrial") {
                return Err("race session: give session or inRace/timeTrial, not both".to_string());
            }
            return match name.as_str() {
                Some("practice") => Ok(Self { in_race: false, time_trial: false }),
                Some("qualifying" | "timeTrial") => Ok(Self { in_race: false, time_trial: true }),
                Some("race") => Ok(Self { in_race: true, time_trial: false }),
                _ => Err("race session: session is not practice, qualifying, timeTrial or race".to_string()),
            };
        }
        Ok(Self { in_race: optional_bool(&o, "race session", "inRace")?.unwrap_or(false), time_trial: optional_bool(&o, "race session", "timeTrial")?.unwrap_or(false) })
    }

    /// Onto `v`.
    pub fn apply_to(self, v: &mut VehiclePhysics) {
        use lc_sim::ers_2026::EnergySession;
        v.in_race = self.in_race;
        v.ers_session = if self.in_race {
            EnergySession::Race
        } else if self.time_trial {
            EnergySession::TimeTrial
        } else {
            EnergySession::Practice
        };
    }
}

/// The cockpit dials the driver turns while driving (`setLiveTuner`'s patch):
///
/// ```json
/// {"brakeBiasPct": 58.5, "brakeBiasRangePct": [53, 62], "brakeMigrationPct": 4, "engineMap": 2, "ersMode": "BAL",
///  "tcLevel": 3, "tc2Level": 6, "tcSlipAngleLevel": 2, "absLevel": 3}
/// ```
///
/// Every field is optional; a call puts on the car only the fields it carries, at once, as `setLiveTuner` does, and
/// the world keeps them all for a car spawned at the place later.
///
/// | Field | Unit, range | On the car |
/// |---|---|---|
/// | `brakeBiasPct` | % of the brake force on the front axle, clamped to 45–88 and to `brakeBiasRangePct` | the driver's EBB steps that give it, over the ERS mode's own offset; ignored on a car braking its rear axle alone |
/// | `brakeBiasRangePct` | `[min, max]` %, the car's garage range (`brakeBiasRangePct` of its setup sheet) | kept for the place; clamps every later `brakeBiasPct` |
/// | `brakeMigrationPct` | points of the brake force, clamped to 0–6 | how far the front share moves forward by full pedal, over the bias and past the car's own start of the ramp (`compute_dynamic_brake_migration`): 0 holds the bias at every pressure. In place of the config's amount, which a car keeps until this comes; ignored on a car without brake-by-wire, whose bar can't move |
/// | `engineMap` | 1–5, rounded | the engine map (torque and fuel flow) |
/// | `ersMode` | `"PSH"`, `"RAC"`, `"BAL"`, `"LIC"` or `"CHR"` | the ERS performance mode; ignored on a car with no ERS deploy, with hybrid dials or with an electric drive |
/// | `motorDeployKw`, `regenKw` | kW, taken to the nearest step of the car's `hybrid_dials` | a prototype's motor deployment and braking regeneration caps; ignored on a car without the dials |
/// | `driveMode` | index into the electric drive's modes, rounded and clamped | an electric-drive hybrid's own drive mode; ignored on another car |
/// | `tcLevel`, `tcSlipAngleLevel`, `absLevel` | 0–12, rounded (0 is off) | the driver layer's dial, its controllers running on |
/// | `tc2Level` | 1–12, rounded | the TC cut dial |
/// | `diffEntry`, `diffMid`, `diffExit` | 1–12, rounded | the differential's entry (coast), mid-corner and exit (power) dials; only on a car with them in the cockpit (garage `cockpit_diff`), any other keeps its own |
///
/// The mode goes on before the bias, as in `setLiveTuner`. The levels need the driver layer
/// (`SimWorld::set_driver_aids`); without one they do nothing. The bans `setLiveTuner` makes (Pro
/// without the car's own aids, a class without ABS) are the caller's: it sends the level after them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LiveControls {
    /// Front brake share (0–1), already clamped.
    pub brake_bias: Option<f64>,
    /// The car's bias range (0–1).
    pub brake_bias_range: Option<[f64; 2]>,
    /// How far the front share moves by full pedal (0–0.06).
    pub brake_migration: Option<f64>,
    pub engine_map: Option<f64>,
    pub ers_mode: Option<PerformanceModeName>,
    pub motor_deploy_kw: Option<f64>,
    pub regen_kw: Option<f64>,
    /// Index into `electric_drive.modes`.
    pub drive_mode: Option<f64>,
    pub tc_level: Option<f64>,
    pub tc2_level: Option<f64>,
    pub tc_slip_angle_level: Option<f64>,
    pub abs_level: Option<f64>,
    pub diff_entry: Option<f64>,
    pub diff_mid: Option<f64>,
    pub diff_exit: Option<f64>,
}

impl LiveControls {
    /// The dials of `json`, on top of `kept` (the place's dials so far): `kept`'s range clamps a bias that comes
    /// without one. Returns the dials of this call alone and the place's dials after it.
    ///
    /// # Errors
    /// Not JSON, a value of the wrong shape (a range that is not two numbers in 0–100 with min ≤ max, an unknown
    /// ERS mode), or a field this does not know.
    pub fn from_json_str(json: &str, kept: &Self) -> Result<(Self, Self), String> {
        const WHAT: &str = "live controls";
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["brakeBiasPct", "brakeBiasRangePct", "brakeMigrationPct", "engineMap", "ersMode", "motorDeployKw", "regenKw", "driveMode", "tcLevel", "tc2Level", "tcSlipAngleLevel", "absLevel", "diffEntry", "diffMid", "diffExit"])?;
        let range = match o.get("brakeBiasRangePct") {
            None | Some(Value::Null) => None,
            Some(Value::Array(a)) => match a.as_slice() {
                [lo, hi] => {
                    let (lo, hi) = (lo.as_f64().unwrap_or(f64::NAN), hi.as_f64().unwrap_or(f64::NAN));
                    if !(0.0..=100.0).contains(&lo) || !(0.0..=100.0).contains(&hi) || lo > hi {
                        return Err(format!("{WHAT}: brakeBiasRangePct is not [min, max] in 0..100"));
                    }
                    Some([lo / 100.0, hi / 100.0])
                }
                _ => return Err(format!("{WHAT}: brakeBiasRangePct is not [min, max] in 0..100")),
            },
            Some(_) => return Err(format!("{WHAT}: brakeBiasRangePct is not [min, max] in 0..100")),
        };
        let clamp_range = range.or(kept.brake_bias_range);
        let brake_bias = optional_num(&o, WHAT, "brakeBiasPct")?.map(|pct| {
            let b = js::clamp(pct / 100.0, 0.45, 0.88);
            clamp_range.map_or(b, |[lo, hi]| js::clamp(b, lo, hi))
        });
        let ers_mode = match o.get("ersMode") {
            None | Some(Value::Null) => None,
            Some(Value::String(m)) => Some(match m.as_str() {
                "PSH" => PerformanceModeName::Psh,
                "RAC" => PerformanceModeName::Rac,
                "BAL" => PerformanceModeName::Bal,
                "LIC" => PerformanceModeName::Lic,
                "CHR" => PerformanceModeName::Chr,
                other => return Err(format!("{WHAT}: ersMode {other:?} is not PSH, RAC, BAL, LIC or CHR")),
            }),
            Some(_) => return Err(format!("{WHAT}: ersMode is not a string")),
        };
        let level = |key: &str, lo: f64| optional_num(&o, WHAT, key).map(|x| x.map(|x| js::clamp(js::round(x), lo, 12.0)));
        let now = Self {
            brake_bias,
            brake_bias_range: range,
            brake_migration: optional_num(&o, WHAT, "brakeMigrationPct")?.map(|pct| js::clamp(pct / 100.0, 0.0, 0.06)),
            engine_map: optional_num(&o, WHAT, "engineMap")?.map(|x| js::clamp(js::round(x), 1.0, 5.0)),
            ers_mode,
            motor_deploy_kw: optional_num(&o, WHAT, "motorDeployKw")?.map(|x| js::max(0.0, x)),
            regen_kw: optional_num(&o, WHAT, "regenKw")?.map(|x| js::max(0.0, x)),
            drive_mode: optional_num(&o, WHAT, "driveMode")?,
            tc_level: level("tcLevel", 0.0)?,
            tc2_level: level("tc2Level", 1.0)?,
            tc_slip_angle_level: level("tcSlipAngleLevel", 0.0)?,
            abs_level: level("absLevel", 0.0)?,
            diff_entry: level("diffEntry", 1.0)?,
            diff_mid: level("diffMid", 1.0)?,
            diff_exit: level("diffExit", 1.0)?,
        };
        let after = Self {
            brake_bias: now.brake_bias.or(kept.brake_bias),
            brake_bias_range: clamp_range,
            brake_migration: now.brake_migration.or(kept.brake_migration),
            engine_map: now.engine_map.or(kept.engine_map),
            ers_mode: now.ers_mode.or(kept.ers_mode),
            motor_deploy_kw: now.motor_deploy_kw.or(kept.motor_deploy_kw),
            regen_kw: now.regen_kw.or(kept.regen_kw),
            drive_mode: now.drive_mode.or(kept.drive_mode),
            tc_level: now.tc_level.or(kept.tc_level),
            tc2_level: now.tc2_level.or(kept.tc2_level),
            tc_slip_angle_level: now.tc_slip_angle_level.or(kept.tc_slip_angle_level),
            abs_level: now.abs_level.or(kept.abs_level),
            diff_entry: now.diff_entry.or(kept.diff_entry),
            diff_mid: now.diff_mid.or(kept.diff_mid),
            diff_exit: now.diff_exit.or(kept.diff_exit),
        };
        Ok((now, after))
    }

    /// The car's dials onto `v`: the mode, then the bias, then the map, then the diff dials where the car has them in
    /// the cockpit (`cockpit_diff`).
    pub fn apply_to(&self, v: &mut VehiclePhysics, cockpit_diff: bool) {
        let cfg = &v.config;
        let has_modes = cfg.ers.ers_max_deploy > 0.0 && cfg.hybrid_dials.is_none() && cfg.electric_drive.is_none();
        if let Some(m) = self.ers_mode.filter(|_| has_modes) {
            v.set_performance_mode(m);
        }
        if let Some(d) = v.config.hybrid_dials.as_ref().filter(|_| v.config.electric_drive.is_none()) {
            let step = |steps: &[f64], kw: f64| steps.iter().copied().min_by(|a, b| (a - kw).abs().total_cmp(&(b - kw).abs()));
            let (deploy, regen) = (self.motor_deploy_kw.and_then(|x| step(&d.deploy_steps_kw, x)), self.regen_kw.and_then(|x| step(&d.regen_steps_kw, x)));
            v.motor_deploy_kw = deploy.or(v.motor_deploy_kw);
            v.regen_kw = regen.or(v.regen_kw);
        }
        if let Some(m) = self.drive_mode {
            v.set_electric_drive_mode(m);
        }
        // A car braking on its rear axle alone (a kart) has no bias to dial
        if let Some(b) = self.brake_bias.filter(|_| v.config.brakes.front_bias >= 0.05) {
            v.set_brake_bias(b);
        }
        if let Some(m) = self.brake_migration.filter(|_| v.config.brakes.brake_by_wire != Some(false)) {
            // A dial at the car's own setting is that setting to the last bit, whatever its percentage rounds to
            let own = v.config.brakes.migration.as_ref().map_or(0.015, |c| c.amount);
            v.live_brake_migration_amount = if (m - own).abs() < 1e-9 { own } else { m };
        }
        if let Some(m) = self.engine_map {
            v.engine_map = m;
        }
        if cockpit_diff {
            for (dial, level) in [(&mut v.diff_entry_level, self.diff_entry), (&mut v.diff_mid_level, self.diff_mid), (&mut v.diff_exit_level, self.diff_exit)] {
                if let Some(x) = level {
                    *dial = x;
                }
            }
        }
    }

    /// The driver layer's dials onto `c`.
    pub fn apply_to_aids(&self, c: &mut DriverAidsConfig) {
        if let Some(x) = self.tc_level {
            c.tc_level = x;
        }
        if let Some(x) = self.tc2_level {
            c.tc2_level = x;
        }
        if let Some(x) = self.tc_slip_angle_level {
            c.tc_slip_angle_level = Some(x);
        }
        if let Some(x) = self.abs_level {
            c.abs_level = x;
        }
    }
}

/// The road's rubber at a start and how fast it evolves (`setTrackSurface`):
///
/// ```json
/// {"preset": "natural", "timeScale": 1}
/// ```
///
/// `preset` is `green`, `light`, `medium`, `natural`, `heavy` or `saturated` (the rubber the road starts with at its
/// next restart), `timeScale` the evolution's rate (≥ 0: 1 real time, 0 a road that never changes). Both required.
/// `even` (absent: false) is a road a V4 tyre has the whole of its grip on wherever it is, as on a time trial's, while its
/// rubber and marbles go down as on any other: the road of a drive whose laps are ranked with a time trial's.
/// `rain` (0..1, absent: 0) is how hard it rains on it: a V4 road that isn't even loses rubber and marbles to it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrackSurface {
    pub preset: SurfaceGripPreset,
    pub time_scale: f64,
    pub even: bool,
    pub rain: f64,
}

impl TrackSurface {
    /// # Errors
    /// Not JSON, a field missing, unknown or of the wrong shape, a preset not named, a negative rate, or rain not in 0..1.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        const WHAT: &str = "track surface";
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["preset", "timeScale", "even", "rain"])?;
        let preset = match o.get("preset").and_then(Value::as_str) {
            Some("green") => SurfaceGripPreset::Green,
            Some("light") => SurfaceGripPreset::Light,
            Some("medium") => SurfaceGripPreset::Medium,
            Some("natural") => SurfaceGripPreset::Natural,
            Some("heavy") => SurfaceGripPreset::Heavy,
            Some("saturated") => SurfaceGripPreset::Saturated,
            _ => return Err(format!("{WHAT}: preset is not green, light, medium, natural, heavy or saturated")),
        };
        let rain = optional_num(&o, WHAT, "rain")?.unwrap_or(0.0);
        if !(0.0..=1.0).contains(&rain) {
            return Err(format!("{WHAT}: rain is not in 0..1"));
        }
        Ok(Self { preset, time_scale: at_least(&o, WHAT, "timeScale", 0.0)?, even: optional_bool(&o, WHAT, "even")?.unwrap_or(false), rain })
    }
}

/// A pit stop's work on one car (`servicePit`):
///
/// ```json
/// {"newSet": true, "compound": "medium", "repair": false}
/// ```
///
/// `newSet` fits a new set of `compound` (a slot, as [`TyreChoice`]'s), or of the car's own compound when it is left
/// out, even when it is the compound already on the car. `repair` takes the damage off. Both flags are required.
/// On V4, `fuelKg` adds fuel at service completion up to the tank limit. The battery keeps its charge.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PitService {
    pub new_set: bool,
    pub compound: Option<CompoundSlot>,
    pub repair: bool,
    pub fuel_kg: Option<f64>,
}

impl PitService {
    /// # Errors
    /// Not JSON, a field missing, of the wrong shape or unknown, a compound without a new set, or a negative fuel amount.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        const WHAT: &str = "pit service";
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["newSet", "compound", "repair", "fuelKg"])?;
        let fuel_kg = o.contains_key("fuelKg").then(|| at_least(&o, WHAT, "fuelKg", 0.0)).transpose()?;
        let flag = |key: &str| optional_bool(&o, WHAT, key)?.ok_or_else(|| format!("{WHAT}: {key} is not a boolean"));
        let (new_set, repair) = (flag("newSet")?, flag("repair")?);
        let compound = optional_compound(&o, WHAT)?;
        if compound.is_some() && !new_set {
            return Err(format!("{WHAT}: a compound without a new set"));
        }
        Ok(Self { new_set, compound, repair, fuel_kg })
    }
}

/// The damage level by its TS name (`'off' | 'reduced' | 'full'`).
///
/// # Errors
/// Any other name.
pub fn parse_damage_level(name: &str) -> Result<DamageLevel, String> {
    match name {
        "off" => Ok(DamageLevel::Off),
        "reduced" => Ok(DamageLevel::Reduced),
        "full" => Ok(DamageLevel::Full),
        other => Err(format!("damage: {other:?} is not off, reduced or full")),
    }
}

/// The session's realism (`SIM_REALISM_FLAGS[level]` as the TS's `setSimRealism` takes it), from JSON: a level,
/// `"casual"`, `"standard"` or `"full"`, or the flags themselves, every field given:
///
/// ```json
/// {"tyreWearScale": 1, "thermalGripScale": 0.5, "fuelUse": false, "coldGarageStart": false, "wetSeverity": 0.75}
/// ```
///
/// `tyreWearScale` (≥ 0) multiplies the tread wear and graining, `thermalGripScale` (0–1) is the share of the
/// temperature grip loss, `wetSeverity` (0–1) the share of the water's. `fuelUse` and `coldGarageStart` are carried
/// for the TS's shape; whether fuel burns is `set_fuel_use`'s, a cold start the tyre choice's `coldGarageStart`.
///
/// # Errors
/// Not a level or not the flags, a field missing, unknown or out of its range.
pub fn sim_realism_from_json(json: &str) -> Result<SimRealismFlags, String> {
    const WHAT: &str = "realism";
    if let Value::String(level) = serde_json::from_str(json).map_err(|e| format!("{WHAT}: {e}"))? {
        return SimRealism::ALL
            .into_iter()
            .find(|l| l.as_str() == level)
            .map(SimRealism::flags)
            .ok_or_else(|| format!("{WHAT}: {level:?} is not casual, standard or full"));
    }
    let o = object(json, WHAT)?;
    known(&o, WHAT, &["tyreWearScale", "thermalGripScale", "fuelUse", "coldGarageStart", "wetSeverity"])?;
    let share = |key: &str| at_least(&o, WHAT, key, 0.0).and_then(|x| if x <= 1.0 { Ok(x) } else { Err(format!("{WHAT}: {key} is over 1")) });
    let flag = |key: &str| optional_bool(&o, WHAT, key)?.ok_or_else(|| format!("{WHAT}: {key} is not a boolean"));
    Ok(SimRealismFlags {
        tyre_wear_scale: at_least(&o, WHAT, "tyreWearScale", 0.0)?,
        thermal_grip_scale: share("thermalGripScale")?,
        fuel_use: flag("fuelUse")?,
        cold_garage_start: flag("coldGarageStart")?,
        wet_severity: share("wetSeverity")?,
    })
}

/// `compound`, a slot by its TS name, when given.
pub(crate) fn optional_compound(o: &Map<String, Value>, what: &str) -> Result<Option<CompoundSlot>, String> {
    Ok(match o.get("compound") {
        None | Some(Value::Null) => None,
        Some(c) => Some(match c.as_str() {
            Some("supersoft") => CompoundSlot::Supersoft,
            Some("soft") => CompoundSlot::Soft,
            Some("medium") => CompoundSlot::Medium,
            Some("hard") => CompoundSlot::Hard,
            Some("intermediate") => CompoundSlot::Intermediate,
            Some("wet") => CompoundSlot::Wet,
            _ => return Err(format!("{what}: compound is not supersoft, soft, medium, hard, intermediate or wet")),
        }),
    })
}

pub(crate) fn object(json: &str, what: &str) -> Result<Map<String, Value>, String> {
    match serde_json::from_str(json).map_err(|e| format!("{what}: {e}"))? {
        Value::Object(o) => Ok(o),
        _ => Err(format!("{what}: not an object")),
    }
}

pub(crate) fn known(o: &Map<String, Value>, what: &str, keys: &[&str]) -> Result<(), String> {
    o.keys().find(|k| !keys.contains(&k.as_str())).map_or(Ok(()), |k| Err(format!("{what}: no field {k:?}")))
}

pub(crate) fn num(o: &Map<String, Value>, what: &str, key: &str) -> Result<f64, String> {
    o.get(key).and_then(Value::as_f64).filter(|x| x.is_finite()).ok_or_else(|| format!("{what}: {key} is not a number"))
}

pub(crate) fn at_least(o: &Map<String, Value>, what: &str, key: &str, lo: f64) -> Result<f64, String> {
    num(o, what, key).and_then(|x| if x >= lo { Ok(x) } else { Err(format!("{what}: {key} is below {lo}")) })
}

fn optional_num(o: &Map<String, Value>, what: &str, key: &str) -> Result<Option<f64>, String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => num(o, what, key).map(Some),
    }
}

pub(crate) fn optional_bool(o: &Map<String, Value>, what: &str, key: &str) -> Result<Option<bool>, String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(format!("{what}: {key} is not a boolean")),
    }
}
