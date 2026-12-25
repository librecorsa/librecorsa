//! V4 reads the compound's sliding-heat settings as V3 does: `pressureHeat.slipGain` (more sliding heat in a tyre
//! under its optimum pressure, less over it) and `slipHeatAtPeak` (heat at the peak force × the slip speed, so more
//! below the limit). The same steady corner on flat ground, each setting on and off, the tread's heat compared.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;

/// The front-left tread's mean surface temperature after 4 s of a steady part-lock corner at 30 m/s, the tyres set
/// at `psi_share` of their optimum pressure.
fn corner(cfg: CarPhysicsConfig, psi_share: f64) -> f64 {
    corner_at(cfg, psi_share).0
}

/// [`corner`], and the front-left tyre's pressure against its optimum at the end.
fn corner_at(cfg: CarPhysicsConfig, psi_share: f64) -> (f64, f64) {
    let g = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&g);
    let mut o = VehiclePhysicsOptions::new(cfg);
    o.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(o);
    c.reset(0.0, 0.0, 0.0, 30.0, false, &g, None);
    for i in 0..4 {
        let opt = c.tyre_optimum(if c.wheels[i].is_front { 0 } else { 1 }).0;
        c.wheels[i].cold_pressure_psi = opt * psi_share;
    }
    c.refresh_tyre_pressures();
    for _ in 0..2000 {
        let hold = if c.speed_ms() < 30.0 { 0.35 } else { 0.15 };
        c.step(DT, &VehicleInputs { steer: 0.12, throttle: hold, ..Default::default() }, &env);
    }
    (c.wheels[0].band_temps_c.iter().sum::<f64>() / 3.0, c.wheels[0].pressure_psi / c.tyre_optimum(0).0)
}

#[test]
fn the_slip_gain_heats_an_under_inflated_tyre_more() {
    let base = CarPhysicsConfig::amg_gt3();
    let slip_gain = base.tyre_compounds.values().next().unwrap().thermal_data.pressure_heat.as_ref().map(|p| p.slip_gain);
    assert!(slip_gain.is_some_and(|g| g > 0.0), "the GT3's data carries a slip gain");
    let mut none = base.clone();
    for t in none.tyre_compounds.values_mut() {
        if let Some(p) = t.thermal_data.pressure_heat.as_mut() {
            p.slip_gain = 0.0;
        }
    }
    let ((under, under_p), under_none) = (corner_at(base.clone(), 0.6), corner(none.clone(), 0.6));
    let ((over, over_p), over_none) = (corner_at(base, 1.15), corner(none, 1.15));
    println!(
        "GT3 front-left tread after the corner: at {:.0} % of its optimum pressure {under:.2} °C (no slip gain {under_none:.2}); at {:.0} % {over:.2} °C (no slip gain {over_none:.2})",
        100.0 * under_p,
        100.0 * over_p
    );
    assert!(under_p < 0.9 && over_p > 1.1, "the tyres run under and over their optimum");
    assert!(under > under_none + 0.05, "under its pressure the slip gain heats the tread more");
    assert!(over < over_none - 0.05, "over it, less");
}

#[test]
fn heat_at_the_peak_force_is_more_below_the_limit() {
    let base = CarPhysicsConfig::amg_gt3();
    assert!(base.tyre_compounds.values().all(|t| t.thermal_data.slip_heat_at_peak != Some(true)));
    let mut peak = base.clone();
    for t in peak.tyre_compounds.values_mut() {
        t.thermal_data.slip_heat_at_peak = Some(true);
    }
    let (made, at_peak) = (corner(base, 1.0), corner(peak, 1.0));
    println!("GT3 front-left tread after the corner: {made:.2} °C on the force made, {at_peak:.2} °C on the peak force");
    assert!(at_peak > made + 0.05, "heat at the peak force warms a tyre below its limit more");
}
