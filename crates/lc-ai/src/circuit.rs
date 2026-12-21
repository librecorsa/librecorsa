//! What a car is told of the circuit it laps (`F12026CarSim`'s `VehiclePhysics` options and `ersCircuit`): the lap's
//! length, the DRS zones and 2026 straights its flaps may open on, the distance on to the next braking zone the 2026
//! energy management weighs a joule by, and the circuit's 2026 energy rules.
//!
//! The figures are built by the TS sim from the circuit's data (the builders stay there, with the FIA's event tables
//! and the zone corrections), and come here as JSON ([`CircuitRules::from_json_str`]):
//!
//! | Field | Built in TS by | Shape |
//! |---|---|---|
//! | `lapLengthM` | `BuiltTrackData.totalLengthM` | number > 0 |
//! | `drsZones` | `RWANDA_DRS_ZONES` (`correctedDrsZones` of `track_data.json`'s `drsZones`) | `[{id, detection, start, end}]`, lap fractions |
//! | `straightZones` | `straightModeWindows(track)` | `[{start, end}]`, lap fractions |
//! | `brakeAheadM` | `brakeAheadTable(track.samples, L)` | one number per sample (m), `null` for none ahead |
//! | `ersCircuit` | `f1EnergyCircuit(track.id, track.samples, L, straightModeWindows(track), RWANDA_DRS_ZONES)` | the `F1EnergyCircuit` object, or `null` |
//! | `pitLimitKmh` | the track's `pitLane.limitKmh` | km/h, > 0 and at most 400, or `null` for [`DEFAULT_PIT_LIMIT_KMH`] |
//! | `sectorStartsM` | `sectorStartsOf(track.samples)` | `[s2M, s3M]` with `0 < s2M < s3M < lapLengthM`, or `null` |
//!
//! `ersCircuit` also takes what the FIA's Power Unit Information sheet gives beyond the TS builder's fields, each
//! optional (left out: the rule as before):
//!
//! | Field | Sheet | Shape |
//! |---|---|---|
//! | `recharge.outLap` | "Out laps other than in Race" (C5.2.10) | J |
//! | `threshold` | "Sectors with a higher speed threshold" (C5.12.7) | `[{fromM, toM, kmh}]` |
//! | `detectionGapS` | "Detection Gap" (B7.2.1 b vii) | s, default 1 |
//!
//! Only `lapLengthM` is required. Which cars may open their flaps, and under which rules, is the session's
//! ([`OvertakingRules`]): the TS car profile's `hasDrs` and the car's season.

use lc_sim::ers_2026::{BigCutStretch, EnergyCircuitSource, ErsCurveSet, F1EnergyCircuit, LapStretch, ResetStretch, ThresholdStretch};
use lc_sim::serde_json::{self, Map, Value};
use lc_sim::straight_mode_zones::LapWindow;
use lc_sim::vehicle::config_ext::DrsZone;
use lc_sim::vehicle::{DrsFlaps, VehiclePhysics};

/// `OvertakingRules`: the overtaking aids a car races with.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum OvertakingRules {
    /// Before 2011, or a car without flaps (`none`): the flaps stay shut.
    #[default]
    None,
    /// 2011 to 2025 (`drs-rear`): the rear flap, in a zone, once eligible at its detection point.
    DrsRear,
    /// 2026 on (`straight-mode-2026`): both flaps on every zone and straight, no detection.
    StraightMode2026,
}

impl OvertakingRules {
    /// The TS name (`'none' | 'drs-rear' | 'straight-mode-2026'`).
    ///
    /// # Errors
    /// Any other name.
    pub fn parse(name: &str) -> Result<Self, String> {
        match name {
            "none" => Ok(Self::None),
            "drs-rear" => Ok(Self::DrsRear),
            "straight-mode-2026" => Ok(Self::StraightMode2026),
            other => Err(format!("overtaking rules: {other:?} is not none, drs-rear or straight-mode-2026")),
        }
    }
}

/// The pit lane's speed limit when the circuit does not give one (km/h).
pub const DEFAULT_PIT_LIMIT_KMH: f64 = 80.0;

/// The circuit as the cars are told of it.
#[derive(Clone, Debug, PartialEq)]
pub struct CircuitRules {
    pub lap_length_m: f64,
    pub drs_zones: Vec<DrsZone>,
    pub straight_zones: Vec<LapWindow>,
    /// Per sample, the distance on to the next braking zone (m; infinite on a lap without one).
    pub brake_ahead_m: Vec<f64>,
    pub ers_circuit: Option<F1EnergyCircuit>,
    /// The pit lane's speed limit (km/h), which the pit limiter holds.
    pub pit_limit_kmh: f64,
    /// Where sectors 2 and 3 begin along the lap (m), with `0 < s2 < s3 < lap_length_m`.
    pub sector_starts_m: Option<[f64; 2]>,
}

impl CircuitRules {
    /// The JSON the TS session builds (see the module's table).
    ///
    /// # Errors
    /// Not JSON, a missing or bad `lapLengthM`, or a field of the wrong shape.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        let v: Value = serde_json::from_str(json).map_err(|e| format!("circuit: {e}"))?;
        let o = v.as_object().ok_or("circuit: not an object")?;
        let lap_length_m = num(o, "lapLengthM")?;
        if lap_length_m <= 0.0 {
            return Err("circuit: lapLengthM must be > 0".to_string());
        }
        let drs_zones = list(o, "drsZones")?
            .iter()
            .map(|z| {
                let z = z.as_object().ok_or("circuit: a drsZones entry is not an object")?;
                Ok(DrsZone {
                    id: z.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
                    detection: fraction(z, "detection")?,
                    start: fraction(z, "start")?,
                    end: fraction(z, "end")?,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let straight_zones = list(o, "straightZones")?
            .iter()
            .map(|w| {
                let w = w.as_object().ok_or("circuit: a straightZones entry is not an object")?;
                Ok(LapWindow { start: fraction(w, "start")?, end: fraction(w, "end")? })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let brake_ahead_m = list(o, "brakeAheadM")?
            .iter()
            .map(|d| match d {
                Value::Null => Ok(f64::INFINITY),
                d => d.as_f64().filter(|d| *d >= 0.0).ok_or_else(|| "circuit: brakeAheadM holds a number >= 0 or null per sample".to_string()),
            })
            .collect::<Result<Vec<_>, String>>()?;
        let ers_circuit = match o.get("ersCircuit") {
            None | Some(Value::Null) => None,
            Some(Value::Object(c)) => Some(energy_circuit(c)?),
            Some(_) => return Err("circuit: ersCircuit is not an object".to_string()),
        };
        let pit_limit_kmh = match o.get("pitLimitKmh") {
            None | Some(Value::Null) => DEFAULT_PIT_LIMIT_KMH,
            Some(k) => k.as_f64().filter(|k| *k > 0.0 && *k <= 400.0).ok_or("circuit: pitLimitKmh is not a speed > 0 and <= 400 (km/h)")?,
        };
        let sector_starts_m = match o.get("sectorStartsM") {
            None | Some(Value::Null) => None,
            Some(Value::Array(a)) if a.len() == 2 => {
                let s2 = a[0].as_f64().filter(|x| x.is_finite()).ok_or("circuit: sectorStartsM[0] is not a finite number")?;
                let s3 = a[1].as_f64().filter(|x| x.is_finite()).ok_or("circuit: sectorStartsM[1] is not a finite number")?;
                if s2 > 0.0 && s2 < s3 && s3 < lap_length_m {
                    Some([s2, s3])
                } else {
                    return Err(format!("circuit: sectorStartsM [{s2}, {s3}] must satisfy 0 < s2 < s3 < lapLengthM ({lap_length_m})"));
                }
            }
            Some(_) => return Err("circuit: sectorStartsM is not [s2M, s3M]".to_string()),
        };
        Ok(Self { lap_length_m, drs_zones, straight_zones, brake_ahead_m, ers_circuit, pit_limit_kmh, sector_starts_m })
    }

    /// `brakeAheadM`: from lap distance `s` (m) on to the next braking zone (m; infinite without the table).
    #[must_use]
    pub fn brake_ahead_at(&self, s: f64) -> f64 {
        let n = self.brake_ahead_m.len();
        let lap = self.lap_length_m;
        if n == 0 || lap.is_nan() || lap <= 0.0 || !s.is_finite() {
            return f64::INFINITY;
        }
        #[allow(clippy::cast_precision_loss)]
        let nf = n as f64;
        let x = ((s % lap + lap) % lap) / lap * nf;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let i = (x.floor() as usize).min(n - 1);
        #[allow(clippy::cast_precision_loss)]
        let into = x - i as f64;
        crate::js::max(0.0, self.brake_ahead_m[i] - into * (lap / nf))
    }

    /// The circuit onto a car racing to `rules` (`setOvertakingRules` and the options `VehiclePhysics` is built with):
    /// its zones, straights and lap, its flaps' kind, and for a car on the 2026 energy rules the circuit's. A car
    /// spawned before or after the circuit is loaded ends in the same state.
    pub fn apply_to(this: Option<&Self>, rules: OvertakingRules, v: &mut VehiclePhysics) {
        let flaps = this.is_some() && rules != OvertakingRules::None;
        v.drs_fitted = flaps;
        v.drs_flaps = if rules == OvertakingRules::DrsRear { DrsFlaps::Rear } else { DrsFlaps::FrontRear };
        v.drs_gated_by_detection = rules == OvertakingRules::DrsRear;
        v.drs_zones = this.filter(|_| flaps).map(|c| c.drs_zones.clone()).unwrap_or_default();
        v.straight_zones = this.filter(|_| flaps).map(|c| c.straight_zones.clone()).unwrap_or_default();
        v.drs_armed_zones = vec![false; v.drs_zones.len()];
        v.last_drs_zone = None;
        v.drs_queue = None;
        v.flap_stretch_cache = None;
        v.lap_length_m = this.map_or(0.0, |c| c.lap_length_m);
        v.ers_circuit = if v.ers2026.is_some() { this.and_then(|c| c.ers_circuit.clone()) } else { None };
    }
}

fn num(o: &Map<String, Value>, key: &str) -> Result<f64, String> {
    o.get(key).and_then(Value::as_f64).filter(|x| x.is_finite()).ok_or_else(|| format!("circuit: {key} is not a number"))
}

fn fraction(o: &Map<String, Value>, key: &str) -> Result<f64, String> {
    let x = num(o, key)?;
    if (0.0..=1.0).contains(&x) { Ok(x) } else { Err(format!("circuit: {key} {x} is not a lap fraction (0..1)")) }
}

/// An optional array (absent or `null`: empty).
fn list<'a>(o: &'a Map<String, Value>, key: &str) -> Result<&'a [Value], String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(&[]),
        Some(Value::Array(a)) => Ok(a),
        Some(_) => Err(format!("circuit: {key} is not an array")),
    }
}

fn stretch(o: &Map<String, Value>) -> Result<LapStretch, String> {
    Ok(LapStretch { from_m: num(o, "fromM")?, to_m: num(o, "toM")? })
}

fn stretches<T>(o: &Map<String, Value>, key: &str, f: impl Fn(&Map<String, Value>) -> Result<T, String>) -> Result<Vec<T>, String> {
    list(o, key)?.iter().map(|w| w.as_object().ok_or_else(|| format!("circuit: an ersCircuit.{key} entry is not an object")).and_then(&f)).collect()
}

fn optional_num(o: &Map<String, Value>, key: &str) -> Result<Option<f64>, String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => num(o, key).map(Some),
    }
}

/// `F1EnergyCircuit` as the TS writes it.
fn energy_circuit(c: &Map<String, Value>) -> Result<F1EnergyCircuit, String> {
    let source = match c.get("source").and_then(Value::as_str) {
        Some("fia-2026") => EnergyCircuitSource::Fia2026,
        Some("derived") => EnergyCircuitSource::Derived,
        _ => return Err("circuit: ersCircuit.source is not fia-2026 or derived".to_string()),
    };
    let curves = match c.get("curves").and_then(Value::as_str) {
        Some("base") => ErsCurveSet::Base,
        Some("rev1") => ErsCurveSet::Rev1,
        _ => return Err("circuit: ersCircuit.curves is not base or rev1".to_string()),
    };
    let recharge = c.get("recharge").and_then(Value::as_object).ok_or("circuit: ersCircuit.recharge is not an object")?;
    let flag = |o: &Map<String, Value>| o.get("timeTrialOnly").and_then(Value::as_bool).unwrap_or(false);
    Ok(F1EnergyCircuit {
        source,
        recharge_race_j: num(recharge, "race")?,
        recharge_practice_j: num(recharge, "practice")?,
        recharge_time_trial_j: num(recharge, "timeTrial")?,
        overtake_extra_j: num(c, "overtakeExtraJ")?,
        curves,
        alt1: stretches(c, "alt1", stretch)?,
        big_cut: stretches(c, "bigCut", |o| Ok(BigCutStretch { stretch: stretch(o)?, max_w: num(o, "maxW")?, time_trial_only: flag(o) }))?,
        reset: stretches(c, "reset", |o| Ok(ResetStretch { stretch: stretch(o)?, time_trial_only: flag(o) }))?,
        cut_rate_wps: num(c, "cutRateWps")?,
        detection_m: optional_num(c, "detectionM")?,
        activation_m: optional_num(c, "activationM")?,
        overtake_zones: stretches(c, "overtakeZones", stretch)?,
        threshold: stretches(c, "threshold", |o| {
            let kmh = num(o, "kmh")?;
            if kmh > 0.0 { Ok(ThresholdStretch { stretch: stretch(o)?, kmh }) } else { Err("circuit: an ersCircuit.threshold kmh is not > 0".to_string()) }
        })?,
        recharge_out_lap_j: optional_num(recharge, "outLap")?,
        detection_gap_s: match optional_num(c, "detectionGapS")? {
            Some(g) if g < 0.0 => return Err("circuit: ersCircuit.detectionGapS is below 0".to_string()),
            g => g,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sector_starts_m_is_optional_and_strictly_validated() {
        let bare = CircuitRules::from_json_str(r#"{"lapLengthM": 5000}"#).unwrap();
        assert_eq!(bare.sector_starts_m, None);
        let null = CircuitRules::from_json_str(r#"{"lapLengthM": 5000, "sectorStartsM": null}"#).unwrap();
        assert_eq!(null.sector_starts_m, None);
        let valid = CircuitRules::from_json_str(r#"{"lapLengthM": 5000, "sectorStartsM": [1600.5, 3400.25]}"#).unwrap();
        assert_eq!(valid.sector_starts_m, Some([1600.5, 3400.25]));
        for bad in [
            r#"{"lapLengthM": 5000, "sectorStartsM": [0, 3000]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": [-10, 3000]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": [3000, 3000]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": [3200, 3000]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": [1500, 5000]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": [1500, 5500]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": [1500]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": [1500, 3000, 4500]}"#,
            r#"{"lapLengthM": 5000, "sectorStartsM": "bad"}"#,
        ] {
            assert!(CircuitRules::from_json_str(bad).is_err(), "{bad}");
        }
    }
}
