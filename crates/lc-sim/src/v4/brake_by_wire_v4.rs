//! V4: the engine's inertia in the rear brake-by-wire, and an ABS's hold on the whole axle.
//!
//! A brake-by-wire car's rear axle owes its share of what the pedal asks, `1 - bias`, whatever does the braking. The
//! control unit takes what the engine's drag and the MGU-K do off the rear discs. Slowing the car also slows the
//! engine geared to it, and that torque comes out of the rear brakes: 816 Nm of an LC26's 2116 in first at 70 km/h.
//! Left out, the rear tyres did 56 % of what they could while the fronts locked. V4's discs make it up; V3's don't.
//!
//! `[derived]`, no source says teams do exactly this: the FIA's 2026 rules let a control unit run the rear brakes at up
//! to 1.2 times the pressure the driver makes (Section C, issue 17, C11.6), and put the engine's torque sensor on the
//! clutch shaft (C5.13.7), where slowing the engine reads as torque like any other.
//!
//! It goes by the car's own deceleration, never a wheel's: a rear wheel on its way to a lock slows its engine faster,
//! and must not be given more brake for it.
//!
//! An ABS lets go of the axle, not only of the discs ([`abs_hold`]). The motor's harvest is a power, so its torque at
//! the wheels grows as the car slows: 350 kW is 12 kN of the rear tyres at 105 km/h, more than they hold in a turn.
//! With the discs already off, an ABS that can only let go of them left both rears locked for a quarter to a half of a
//! stop from 130-160 km/h at 0.8 g on a part-full battery. Road hybrids take the regeneration off while the ABS works
//! (US 5,615,933, General Motors, 1997; US 11,273,713, 2022: a generator "tends to lock up the wheels"). The FIA's
//! 2026 rules and the LMDh's ban anti-lock brakes (C11.4.1; LMDh 11.5.1), so this is only the game's own aid's: with
//! the ABS off the harvest stays the driver's, held to the rear axle's share of the pedal as before.

use crate::js;

/// The most the rear discs brake with, over the driver's own demand (C11.6).
pub const MAX_OVER_DEMAND: f64 = 1.2;
/// How fast the deceleration it goes by may change (m/s³) [this model's own]: a full stop builds in 0.2 s, and a
/// kerb's or a hit's few hundredths of a second hardly move it.
const DECEL_SLEW_MS3: f64 = 200.0;
/// A clutch that has come home after a shift is counted in over this long (s) [this model's own]: a caliper can't step.
const CLUTCH_IN_S: f64 = 0.05;
/// It fades out between these forward speeds (m/s) [this model's own].
const FADE_MS: [f64; 2] = [1.0, 3.0];

/// What the control unit goes by, this sub-step.
#[derive(Clone, Copy, Debug)]
pub struct SpinInput {
    /// The car's deceleration along itself (m/s²) and its forward speed (m/s).
    pub decel_ms2: f64,
    pub forward_ms: f64,
    /// How far the clutch is in (0..1), 0 in neutral, in reverse and during a shift.
    pub clutch: f64,
    /// Engine to wheel, and the engine's inertia (kg·m²).
    pub ratio: f64,
    pub engine_inertia: f64,
    /// The driven wheels' rolling radius (m).
    pub radius_m: f64,
}

/// The control unit's own state.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct EngineSpin {
    slowing_ms2: f64,
    clutch_in: f64,
}

impl EngineSpin {
    /// One sub-step `h` (s): the torque at the driven axle (Nm) that slows the engine with the car.
    pub fn step(&mut self, h: f64, inp: &SpinInput) -> f64 {
        let most = DECEL_SLEW_MS3 * h;
        self.slowing_ms2 += js::max(-most, js::min(most, js::max(0.0, inp.decel_ms2) - self.slowing_ms2));
        // Out at once with the clutch, in over `CLUTCH_IN_S`
        self.clutch_in = js::min(inp.clutch, self.clutch_in + h / CLUTCH_IN_S);
        let t = js::max(0.0, js::min(1.0, (inp.forward_ms - FADE_MS[0]) / (FADE_MS[1] - FADE_MS[0])));
        let fade = t * t * (3.0 - 2.0 * t);
        fade * self.clutch_in * inp.engine_inertia * inp.ratio * inp.ratio * self.slowing_ms2 / js::max(0.1, inp.radius_m)
    }
}

/// One rear disc's torque (Nm, before the pad's own μ): the driver's `demand`, less what the driveline brakes with,
/// plus what slows the engine.
#[must_use]
pub fn rear_disc_nm(demand: f64, driveline: f64, spin: f64) -> f64 {
    js::max(0.0, js::min(MAX_OVER_DEMAND * demand, demand - driveline + spin))
}

/// The share of the driven axle's brake demand an ABS leaves on it (0..1, 1 with none at work): the lower of its two
/// wheels' line pressures over the pedal's `brake`, as a differential hands both the same torque. `scale` is what the
/// ABS lets each wheel have.
#[must_use]
pub fn abs_hold(brake: f64, scale: [f64; 2], pressure: [f64; 2]) -> f64 {
    let of = |i: usize| if scale[i] < 0.999 { js::max(0.0, js::min(1.0, pressure[i] / js::max(1e-3, brake))) } else { 1.0 };
    js::min(of(0), of(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: f64 = 0.0005;
    /// An LC26 in first gear, braking at 1.7 g.
    const FIRST: SpinInput = SpinInput { decel_ms2: 16.7, forward_ms: 19.4, clutch: 1.0, ratio: 14.1, engine_inertia: 0.09, radius_m: 0.355 };

    fn run(spin: &mut EngineSpin, inp: &SpinInput, seconds: f64) -> f64 {
        (0..(seconds / H) as usize).fold(0.0, |_, _| spin.step(H, inp))
    }

    #[test]
    fn it_is_the_torque_that_slows_the_engine_with_the_car() {
        let held = run(&mut EngineSpin::default(), &FIRST, 0.5);
        assert!((held - 0.09 * 14.1 * 14.1 * 16.7 / 0.355).abs() < 1e-6, "{held}");
        // A car that isn't slowing has none
        assert_eq!(run(&mut EngineSpin::default(), &SpinInput { decel_ms2: -5.0, ..FIRST }, 0.5), 0.0);
    }

    #[test]
    fn a_shift_takes_it_away_at_once_and_brings_it_back_without_a_step() {
        let mut spin = EngineSpin::default();
        let held = run(&mut spin, &FIRST, 0.5);
        assert_eq!(spin.step(H, &SpinInput { clutch: 0.0, ..FIRST }), 0.0);
        let mut last = 0.0;
        for _ in 0..200 {
            let now = spin.step(H, &FIRST);
            assert!(now - last <= held * H / CLUTCH_IN_S * 1.000_001, "{last} -> {now}");
            last = now;
        }
        assert!((last - held).abs() < 1e-6, "{last} of {held}");
    }

    #[test]
    fn a_hit_or_a_kerb_hardly_moves_it() {
        let mut spin = EngineSpin::default();
        let light = SpinInput { decel_ms2: 5.0, ..FIRST };
        let before = run(&mut spin, &light, 0.5);
        // 20 g for 10 ms, then a kerb's 2 g at 40 Hz
        let hit = run(&mut spin, &SpinInput { decel_ms2: 196.0, ..FIRST }, 0.01);
        let g = 9.81;
        assert!((hit - before) / (0.09 * 14.1 * 14.1 / 0.355) < 0.21 * g, "{before} -> {hit}");
        run(&mut spin, &light, 0.5);
        let mut most: f64 = 0.0;
        for i in 0..400 {
            let kerb = if (i / 25) % 2 == 0 { 2.0 * g } else { -2.0 * g };
            most = most.max((spin.step(H, &SpinInput { decel_ms2: 5.0 + kerb, ..FIRST }) - before).abs());
        }
        assert!(most / (0.09 * 14.1 * 14.1 / 0.355) < 0.3 * g, "{most}");
    }

    #[test]
    fn it_is_gone_before_the_car_stands() {
        let mut spin = EngineSpin::default();
        let held = run(&mut spin, &FIRST, 0.5);
        assert!((spin.step(H, &SpinInput { forward_ms: 3.0, ..FIRST }) - held).abs() < 1e-9);
        assert_eq!(spin.step(H, &SpinInput { forward_ms: 1.0, ..FIRST }), 0.0);
        assert_eq!(spin.step(H, &SpinInput { forward_ms: -4.0, ..FIRST }), 0.0);
    }

    #[test]
    fn an_abs_at_work_holds_the_axle_to_the_lower_wheels_line() {
        assert_eq!(abs_hold(0.8, [1.0, 1.0], [0.1, 0.8]), 1.0, "no ABS at work");
        assert_eq!(abs_hold(0.8, [0.2, 1.0], [0.4, 0.8]), 0.5);
        assert_eq!(abs_hold(0.8, [0.2, 0.1], [0.4, 0.2]), 0.25);
        assert_eq!(abs_hold(0.8, [0.9, 1.0], [0.9, 0.8]), 1.0, "never past the pedal");
        assert_eq!(abs_hold(0.0, [0.5, 0.5], [0.0, 0.0]), 0.0);
    }

    #[test]
    fn the_discs_never_brake_past_the_rules_share_of_the_drivers_demand() {
        assert_eq!(rear_disc_nm(1000.0, 0.0, 100.0), 1100.0);
        assert_eq!(rear_disc_nm(1000.0, 0.0, 900.0), 1200.0);
        assert_eq!(rear_disc_nm(1000.0, 400.0, 100.0), 700.0);
        assert_eq!(rear_disc_nm(1000.0, 1400.0, 100.0), 0.0);
        assert_eq!(rear_disc_nm(0.0, 0.0, 500.0), 0.0);
    }
}
