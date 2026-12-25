//! V4: where a car's mass is.
//!
//! The body turns about one point, O: the centre of gravity of the car's config (`frontWeightFraction` along the
//! wheelbase, `cgHeight` over the road), where the wheels, the wings and the tank are measured from. V3 puts all the
//! mass there. V4 leaves each part where it is and moves the car by the parts' first and second moments about O:
//!
//! - **the sprung mass** at its own centre. A config's balance is either the sprung mass's, and then that is O, or the
//!   whole car's with its hubs on ([`MassFigures::whole_car_balance`]), and then the sprung mass sits off O by what the
//!   hubs take out of the balance;
//! - **the hubs** at their wheels, moving with the body along and across the road and on their own springs up and down;
//! - **the fuel** at the tank, a point mass (its own size adds little: 100 kg in a 0.6 m cube is 6 kg m²).
//!
//! With `S` a set of parts' first moment (Σ m r), an acceleration `a` of O asks for the moment `S × a` and an angular
//! one `α` for the force `α × S`: [`MassV4::sprung`] is that of what the springs carry, [`MassV4::hubs`] of each axle's
//! hubs. [`MassV4::inertia`] holds the second moments about O, of all that turns with the body in each axis: in yaw the
//! whole car, in pitch and roll the sprung parts and the hubs' height, for their rise and fall is their own.
//!
//! **What a config's inertias are of** ([`InertiaFigure`]) differs from car to car, so it is one choice per car.

use crate::config::ChassisData;

/// What a config's `inertia` is of.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InertiaFigure {
    /// The body without its hubs, given for a body of the whole car's mass: the sprung mass's share of the figure, about
    /// the sprung mass's centre.
    #[default]
    Body,
    /// The whole car with its hubs, about its own centre of gravity.
    WholeCar,
    /// Pitch and roll the sprung mass's as they stand, yaw the whole car's.
    BodyWithHubYaw,
}

/// What a config's chassis figures are of (V4 only; V3 reads every one as the whole body's at O).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MassFigures {
    /// `frontWeightFraction` and `cgHeight` are the whole dry car's, its hubs included; else the sprung mass's.
    pub whole_car_balance: bool,
    pub inertia: InertiaFigure,
}

/// A car's mass about O, its moments in body axes (y up, z forward; both sides are alike, so none across).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct MassV4 {
    /// Σ m (y, z) of what rides on the springs, fuel included (kg m).
    pub sprung: [f64; 2],
    /// Σ m (y, z) of the front hubs and of the rear (kg m).
    pub hubs: [[f64; 2]; 2],
    /// Pitch, yaw and roll (kg m²).
    pub inertia: [f64; 3],
}

/// The masses of `ch` about O with `fuel_kg` aboard, its tyres' radii `radius_m` (front, rear) and the body raised by
/// `raised_m` over its config's height.
#[must_use]
pub fn mass_v4(ch: &ChassisData, figures: MassFigures, fuel_kg: f64, radius_m: [f64; 2], raised_m: f64) -> MassV4 {
    let total = ch.total_mass_kg;
    // Both hubs of each axle: their mass, height, distance ahead and half track
    let m = [2.0 * ch.unsprung_mass_front, 2.0 * ch.unsprung_mass_rear];
    let y = [radius_m[0] - ch.cg_height, radius_m[1] - ch.cg_height];
    let z = [ch.wheelbase * (1.0 - ch.front_weight_fraction), -ch.wheelbase * ch.front_weight_fraction];
    let x = [0.5 * ch.track_width_front, 0.5 * ch.track_width_rear];
    let sprung = total - m[0] - m[1];
    let hub_moment = [m[0] * y[0] + m[1] * y[1], m[0] * z[0] + m[1] * z[1]];
    // The sprung mass's centre: off O by what the hubs take out of a whole car's balance
    let c = if figures.whole_car_balance { [-hub_moment[0] / sprung, -hub_moment[1] / sprung] } else { [0.0; 2] };

    // The hubs' second moments, their height as it is now
    let y_now = [y[0] - raised_m, y[1] - raised_m];
    let hub_xx = m[0] * x[0] * x[0] + m[1] * x[1] * x[1];
    let hub_yy = m[0] * y_now[0] * y_now[0] + m[1] * y_now[1] * y_now[1];
    let hub_zz = m[0] * z[0] * z[0] + m[1] * z[1] * z[1];
    let i = &ch.inertia;
    let [pitch, yaw, roll] = match figures.inertia {
        InertiaFigure::Body => {
            let share = sprung / total;
            [
                i.pitch * share + sprung * (c[0] * c[0] + c[1] * c[1]) + hub_yy,
                i.yaw * share + sprung * c[1] * c[1] + hub_xx + hub_zz,
                i.roll * share + sprung * c[0] * c[0] + hub_yy,
            ]
        }
        InertiaFigure::WholeCar => {
            // About the whole car's centre, moved to O, less what the hubs do on their own
            let d = [(sprung * c[0] + hub_moment[0]) / total, (sprung * c[1] + hub_moment[1]) / total];
            [i.pitch + total * (d[0] * d[0] + d[1] * d[1]) - hub_zz, i.yaw + total * d[1] * d[1], i.roll + total * d[0] * d[0] - hub_xx]
        }
        InertiaFigure::BodyWithHubYaw => [i.pitch + hub_yy, i.yaw, i.roll + hub_yy],
    };
    let tank = ch.fuel_tank.as_ref().map_or([0.0; 2], |t| [t.y, t.z]);
    MassV4 {
        sprung: [sprung * c[0] + fuel_kg * tank[0], sprung * c[1] + fuel_kg * tank[1]],
        hubs: [[m[0] * y_now[0], m[0] * z[0]], [m[1] * y_now[1], m[1] * z[1]]],
        inertia: [
            pitch + fuel_kg * (tank[0] * tank[0] + tank[1] * tank[1]),
            yaw + fuel_kg * tank[1] * tank[1],
            roll + fuel_kg * tank[0] * tank[0],
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::CarPhysicsConfig;

    const RADIUS_M: [f64; 2] = [0.33, 0.35];

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9 * (1.0 + a.abs() + b.abs())
    }

    /// A whole car's balance point is its own centre of gravity: the parts' moments about it cancel.
    #[test]
    fn a_whole_cars_parts_balance_about_its_own_centre() {
        let ch = CarPhysicsConfig::amg_gt3().chassis;
        let m = mass_v4(&ch, MassFigures { whole_car_balance: true, inertia: InertiaFigure::Body }, 0.0, RADIUS_M, 0.0);
        for axis in 0..2 {
            assert!((m.sprung[axis] + m.hubs[0][axis] + m.hubs[1][axis]).abs() < 1e-9, "{m:?}");
        }
        let sprung = mass_v4(&ch, MassFigures::default(), 0.0, RADIUS_M, 0.0);
        assert_eq!(sprung.sprung, [0.0; 2]);
    }

    /// One car, its inertia given both ways, comes out the same: the hubs are counted once in each.
    #[test]
    fn the_body_and_the_whole_car_reading_of_one_car_agree() {
        for whole_car_balance in [false, true] {
            let mut ch = CarPhysicsConfig::amg_gt3().chassis;
            let body = mass_v4(&ch, MassFigures { whole_car_balance, inertia: InertiaFigure::Body }, 0.0, RADIUS_M, 0.0);
            // The same car's figure as a whole: every part about the whole car's own centre
            let m = [2.0 * ch.unsprung_mass_front, 2.0 * ch.unsprung_mass_rear];
            let total = ch.total_mass_kg;
            let d = [0, 1].map(|k| (body.sprung[k] + body.hubs[0][k] + body.hubs[1][k]) / total);
            let z = [ch.wheelbase * (1.0 - ch.front_weight_fraction), -ch.wheelbase * ch.front_weight_fraction];
            let x = [0.5 * ch.track_width_front, 0.5 * ch.track_width_rear];
            ch.inertia.pitch = body.inertia[0] + m[0] * z[0] * z[0] + m[1] * z[1] * z[1] - total * (d[0] * d[0] + d[1] * d[1]);
            ch.inertia.yaw = body.inertia[1] - total * d[1] * d[1];
            ch.inertia.roll = body.inertia[2] + m[0] * x[0] * x[0] + m[1] * x[1] * x[1] - total * d[0] * d[0];
            let whole = mass_v4(&ch, MassFigures { whole_car_balance, inertia: InertiaFigure::WholeCar }, 0.0, RADIUS_M, 0.0);
            for k in 0..3 {
                assert!(close(body.inertia[k], whole.inertia[k]), "{body:?} {whole:?}");
            }
        }
    }

    /// Fuel adds its own weight's moments about O and nothing else.
    #[test]
    fn fuel_adds_what_its_tank_does() {
        let mut ch = CarPhysicsConfig::amg_gt3().chassis;
        ch.fuel_tank = Some(crate::config::FuelTank { y: -0.1, z: -1.2 });
        let at = |kg| mass_v4(&ch, MassFigures::default(), kg, RADIUS_M, 0.0);
        let (dry, full) = (at(0.0), at(100.0));
        assert_eq!(full.hubs, dry.hubs);
        assert!(close(full.sprung[0], -10.0) && close(full.sprung[1], -120.0));
        for (k, add) in [145.0, 144.0, 1.0].into_iter().enumerate() {
            assert!(close(full.inertia[k] - dry.inertia[k], add), "{full:?} {dry:?}");
        }
    }
}
