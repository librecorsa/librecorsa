//! The circuit a harness loads before it races, as the page does before every race (`loadCircuit`): without one no
//! car is on a lap, so a hybrid's lap energy never resets (`SimWorld::lap_energy_without_circuit`).
//!
//! The page's own circuit JSON when it is next to the track's files (`<dir>/<track>.circuit.json`, taken from the
//! page's `loadCircuit`; not in git, as the track's files are not), else one built from the track data: its length
//! and DRS zones, with no braking points and no 2026 energy circuit, so a 2026-rules car's energy is not the page's.

use std::path::Path;

use serde_json::Value;

/// The circuit JSON for `track` (its files in `dir`, its track data `td`) and whether it is the page's own.
#[allow(dead_code)]
pub fn circuit_json(dir: &Path, track: &str, td: &Value) -> (String, bool) {
    let page = dir.join(format!("{track}.circuit.json"));
    if let Ok(s) = std::fs::read_to_string(&page) {
        return (s, true);
    }
    println!("NOTE  {} not here: the circuit is built from the track data (no braking points, no 2026 energy circuit)", page.display());
    let c = serde_json::json!({
        "lapLengthM": td["metadata"]["lengthMeters"],
        "drsZones": td["drsZones"],
        "straightZones": [],
        "brakeAheadM": [],
        "ersCircuit": null,
    });
    (c.to_string(), false)
}
