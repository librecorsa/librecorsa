//! Where each car's underside meets the road while the car is upright, on V4 ([`lc_sim`]'s `vehicle::body_ground`): the
//! ends of its splitter or front wing, its sills and its tail.
//!
//! Every number is the car's own model's, by `scripts/cars/measure-underside.ts`: the first 40 cm² of each part to touch
//! as the car leans by a degree, its height over the model's own floor. The game stands the drawn floor on the physics'
//! (`body-floor.ts`), so what is drawn on the road is on it.
//!
//! A car keeps the plank alone where the model and the physics' ride height don't agree on what the floor is: a part more
//! than 6 mm under it, or a floor drawn more than 6 mm off the physics'. So does one that would touch where a real one
//! can't be shown to: with no real ride height found for a car that rubs on ordinary circuits, or at a kerb.
//!
//! | Car | Why it has no heights |
//! |---|---|
//! | porsche-911-rsr | the diffuser's end hangs 11 mm under the floor's line |
//! | ferrari-488-gte | 15 mm under the floor behind the splitter |
//! | oreca-07 | the floor is drawn 23 mm high, the splitter 64 mm under it |
//! | vanwall-680 | the splitter is 21 mm under the floor |
//! | lc-lmdh | no skid block drawn: the front floor stands 55 mm over the rear |
//! | porsche-934-rsr | the air dam is 27 mm under the floor |
//! | euronascar | the splitter is 22 mm under the floor |
//! | liana, vw-scirocco-gtx | road-car floors, their subframes 8 and 10 mm under it |
//! | nissan-r32-jtcc | the floor is drawn 11 to 14 mm low |
//! | chaparral-2d, chaparral-2d-67 | a part 38 mm under the floor |
//! | cat04, ka100 | frames without a floor |
//! | nissan-r33-jgtc | rubs for 12 s of a lap of RISE and 3.5 s of Sebring's, 0.03 s and 0.11 s a lap; its floor stands at 47 mm, a figure not found for the real car |
//! | zonda-c12r | its splitter rubs for 6 s of a lap of RISE, 0.06 s; the same |
//! | mx5-gt4 | its splitter's end goes 58 mm into one of the Nordschleife's kerbs, 0.8 s a lap |

use lc_sim::vehicle::body_ground::{FRONT_WING, SPLITTER, V4Underside};

fn splitter(nose: [f64; 3], sill_front: [f64; 3], sill_rear: [f64; 3], tail: [f64; 3]) -> V4Underside {
    V4Underside { nose, sill_front, sill_rear, tail, nose_give: SPLITTER }
}

fn wing(nose: [f64; 3], sill_front: [f64; 3], sill_rear: [f64; 3], tail: [f64; 3]) -> V4Underside {
    V4Underside { nose_give: FRONT_WING, ..splitter(nose, sill_front, sill_rear, tail) }
}

/// Where the underside of car `car_id` meets the road; `None` for a car whose model gives no sure heights.
#[must_use]
pub fn underside(car_id: &str) -> Option<V4Underside> {
    Some(match car_id {
        "amg-gt3" => splitter([0.984, 0.006, 0.51], [1.003, 0.0, -0.385], [1.013, -0.002, 0.397], [0.616, 0.002, -0.833]),
        "aston-vantage-gte" => splitter([0.984, 0.008, 0.633], [0.929, 0.002, -0.628], [1.003, 0.001, 0.409], [0.503, 0.001, -0.905]),
        "audi-r8-hit" => splitter([0.804, 0.026, 1.008], [0.47, 0.006, -0.904], [0.601, 0.017, 0.918], [0.018, 0.01, -0.637]),
        "bmw-m1-procar" => splitter([0.753, 0.005, 0.886], [0.723, 0.0, -0.429], [0.741, 0.002, 0.689], [0.306, 0.04, -0.356]),
        // Drawn as itself, driven on the AMG GT3's physics
        "bmw-m4-gt3" => splitter([0.957, 0.019, 0.614], [0.965, 0.0, -0.689], [0.999, 0.0, 0.394], [0.655, -0.001, -0.693]),
        "bmw-m6-gt3" => splitter([0.884, 0.0, 0.71], [0.994, 0.0, -0.499], [1.003, 0.0, 0.453], [0.643, 0.001, -0.838]),
        "copa-montana" => splitter([0.709, 0.0, 0.83], [0.846, 0.0, -0.636], [0.839, 0.001, 0.915], [0.618, 0.013, -0.448]),
        "f1-2007" => wing([0.023, 0.084, 0.826], [0.623, 0.066, -0.944], [0.68, 0.073, 0.91], [0.104, 0.015, -0.11]),
        "fr35-2014" => wing([0.769, 0.062, 0.968], [0.739, 0.013, -1.048], [0.74, 0.008, 0.432], [0.106, 0.068, -0.365]),
        "lamborghini-diablo-se30-jota" => splitter([0.702, 0.005, 0.861], [0.527, 0.0, -0.925], [0.545, 0.0, 0.485], [0.45, 0.05, -0.111]),
        "lc-gt3" => splitter([0.932, 0.005, 0.683], [0.964, 0.004, -0.801], [0.834, 0.002, 0.924], [0.697, 0.017, -0.545]),
        "lc25" => wing([0.962, 0.058, 0.836], [0.734, 0.023, -1.194], [0.782, 0.006, 1.033], [0.465, 0.021, -0.34]),
        "lc26" => wing([0.013, 0.061, 1.108], [0.836, 0.051, -0.799], [0.306, 0.006, 1.135], [0.282, 0.037, -0.156]),
        "legends-car" => splitter([0.034, 0.014, 0.105], [0.527, 0.007, -0.684], [0.42, 0.0, 0.314], [0.389, -0.003, -0.232]),
        "ligier-jsp4" => splitter([0.765, 0.012, 0.717], [0.935, 0.0, -0.406], [0.937, 0.0, 0.381], [0.446, 0.0, -0.517]),
        "mclaren-mp4-13" => wing([0.715, 0.043, 0.825], [0.327, 0.046, -0.972], [0.702, 0.044, 1.002], [0.118, 0.019, -0.198]),
        "mtr-496r" => splitter([0.938, 0.024, 0.733], [0.906, 0.0, -0.459], [0.762, 0.0, 0.627], [0.832, 0.0, -0.672]),
        "mx5-cup" => splitter([0.469, 0.009, 0.645], [0.788, -0.001, -0.433], [0.783, 0.004, 0.786], [0.127, 0.04, -0.39]),
        "nissan-gtr-gt1" => splitter([0.811, 0.018, 0.75], [0.837, -0.001, -0.72], [0.823, 0.0, 0.908], [0.828, -0.003, -0.359]),
        _ => return None,
    })
}
