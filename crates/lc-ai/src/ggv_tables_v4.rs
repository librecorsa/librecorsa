//! The g-g-v tables of every fleet car on its V4 physics, as [`crate::ggv_tables`] holds V3's: measured with the
//! measurement `v4_ggv_tables` re-runs (a slow steer ramp holding each speed, the best 1 s of lateral acceleration;
//! full pedal with the AI driver's ABS, the deceleration from 0.15 s to 0.5 s; full throttle with its TC, the
//! acceleration over the next 0.5 s), on level ground with no wind, each car registered under its id so its V4
//! calibration is on. The full lock, the wheelbase and the compression gain are the V3 table's. A V4 car plans on
//! its table here ([`ggv_table_v4`]); a car with none plans on its V3 table. Measured 27 Dec 2026 on V4 revision 10, each
//! car on the tyre a race starts it on (`CarPhysicsConfig::v4_start_slot`), named above its table.
//!
//! Each table keeps the key of the car it was measured on ([`measured_on`]: the built car's config after its V4
//! calibration, its compound, curing and tyre masses, and V4's revision). `v4_ggv_tables` fails when a fleet car's key
//! is not its table's, and when a car no longer does what a few points of its table say (the key can't see a change in the
//! physics' code): re-measure with `LC_SIM_REQUIRE_FLEET=1 cargo test --release -p lc-ai --test v4_ggv_tables -- --ignored
//! --nocapture print`, which prints this file's tables and keys.

// Measured values: one may sit near a named constant
#![allow(clippy::approx_constant, clippy::unreadable_literal)]

use lc_sim::vehicle::VehiclePhysics;
use sha2::{Digest, Sha256};

use crate::planner::GgvTable;

/// What a measurement depends on besides the code it runs: changes with every change to how a table is measured.
const MEASURE_VERSION: u32 = 3;

/// The key of `car` (registered as `car_id`) a table measured on it is kept with: the first 16 hex digits of a hash of
/// its config (V4's calibration applied), compound, curing, V4 tyre masses and construction, static toe, how far above
/// its drawn suspension it stands, V4's revision and [`MEASURE_VERSION`].
#[must_use]
pub fn measured_on(car: &VehiclePhysics, car_id: &str) -> String {
    let mut h = Sha256::new();
    h.update(b"lc-ai ggv v4");
    h.update(MEASURE_VERSION.to_le_bytes());
    h.update(lc_sim::V4_PHYSICS_REVISION.to_le_bytes());
    h.update(format!("{:?}|{:?}|{:?}|{:?}|{:?}", car.config, car.compound, crate::v4_calibration::cure_laws(car_id), car.v4_tyre_mass_kg, car.v4_tyre_construction).as_bytes());
    // A car without static toe keeps the key it had before toe was in it
    if car.static_toe_rad.front != 0.0 || car.static_toe_rad.rear != 0.0 {
        h.update(format!("|{:?}", car.static_toe_rad).as_bytes());
    }
    // So does one drawn at its ride height
    if car.v4_ride_offset_m != [0.0; 2] {
        h.update(format!("|{:?}", car.v4_ride_offset_m).as_bytes());
    }
    // And one aligned to a document's camber
    if car.v4_camber_trim_deg != [0.0; 2] {
        h.update(format!("|camber trim {:?}", car.v4_camber_trim_deg).as_bytes());
    }
    // And one whose rear wheels are sprung on their own
    if let Some(spring_base) = car.v4_solid_rear_axle {
        h.update(format!("|solid rear axle {spring_base:?}").as_bytes());
    }
    h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// `amg-gt3` on V4, on the GT3 medium.
pub const GGV4_AMG_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.476, 1.565, 1.623, 1.738, 1.866, 2.01, 2.148, 2.224],
    brake_g: &[1.578, 1.68, 1.746, 1.864, 2.016, 2.081, 2.141, 2.193],
    accel_g: &[0.81, 0.511, 0.501, 0.36, 0.24, 0.133, 0.031, -0.155],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

/// `aston-vantage-gte` on V4, on the GT3 medium.
pub const GGV4_ASTON_VANTAGE_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.592, 1.687, 1.806, 1.93, 2.078, 2.264, 2.448, 2.55],
    brake_g: &[1.86, 1.96, 2.03, 2.11, 2.174, 2.23, 2.281, 2.349],
    accel_g: &[0.716, 0.56, 0.439, 0.382, 0.264, 0.163, 0.051, -0.024],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 15.5,
    wheelbase_m: 2.72,
};

/// `audi-r8-hit` on V4, on the prototype medium.
pub const GGV4_AUDI_R8_HIT: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.289, 1.503, 1.711, 1.926, 2.166, 2.437, 2.692, 2.907],
    brake_g: &[1.621, 1.768, 1.943, 2.168, 2.464, 2.585, 2.672, 2.765],
    accel_g: &[0.955, 1.0, 0.739, 0.695, 0.53, 0.475, 0.305, 0.064],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 18.0,
    wheelbase_m: 2.65,
};

/// `bmw-m1-procar` on V4, on the GT3 medium.
pub const GGV4_BMW_M1_PROCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.078, 1.109, 1.163, 1.188, 1.211, 1.231, 1.252, 1.264],
    brake_g: &[1.285, 1.4, 1.411, 1.451, 1.497, 1.556, 1.623, 1.681],
    accel_g: &[0.874, 0.654, 0.466, 0.422, 0.286, 0.048, 0.149, -0.058],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 16.0,
    wheelbase_m: 2.53,
};

/// `bmw-m6-gt3` on V4, on the GT3 hard.
pub const GGV4_BMW_M6_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.52, 1.596, 1.682, 1.775, 1.879, 2.0, 2.109, 2.205],
    brake_g: &[1.606, 1.739, 1.826, 1.906, 1.959, 2.017, 2.083, 2.166],
    accel_g: &[0.758, 0.699, 0.521, 0.38, 0.253, 0.136, 0.025, -0.073],
    compression_gain: 1.0,
    lock_road_deg: 283.0 / 15.0,
    wheelbase_m: 2.9,
};

/// `cat04` on V4, on the prototype soft.
pub const GGV4_CAT04: GgvTable = GgvTable {
    speeds_ms: &[6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
    lat_g: &[0.694, 1.181, 1.264, 1.283, 1.279, 1.306, 1.318, 1.324, 1.327],
    brake_g: &[0.712, 0.827, 0.929, 1.136, 1.21, 1.326, 1.408, 1.458, 1.482],
    accel_g: &[0.646, 0.577, 0.512, 0.51, 0.521, 0.359, 0.237, 0.19, 0.233],
    compression_gain: 1.0,
    lock_road_deg: 100.0 / 5.04,
    wheelbase_m: 1.525,
};

/// `chaparral-2d` on V4, on the GT3 medium.
pub const GGV4_CHAPARRAL_2D: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.904, 0.944, 0.946, 0.935, 0.92, 0.895, 0.868, 0.852],
    brake_g: &[1.091, 1.095, 1.11, 1.131, 1.16, 1.188, 1.223, 1.262],
    accel_g: &[0.486, 0.545, 0.541, 0.201, 0.285, 0.231, 0.147, -0.048],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `chaparral-2d-67` on V4, on the GT3 medium.
pub const GGV4_CHAPARRAL_2D_67: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.898, 0.925, 0.938, 0.939, 0.924, 0.899, 0.862, 0.838],
    brake_g: &[1.017, 1.049, 1.08, 1.109, 1.135, 1.166, 1.198, 1.241],
    accel_g: &[0.544, 0.618, 0.586, 0.286, 0.338, 0.092, 0.139, 0.068],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `copa-montana` on V4, on the GT3 hard.
pub const GGV4_COPA_MONTANA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.084, 1.116, 1.173, 1.243, 1.329, 1.423, 1.5, 1.616],
    brake_g: &[1.289, 1.348, 1.41, 1.493, 1.591, 1.711, 1.836, 1.976],
    accel_g: &[0.639, 0.453, 0.304, 0.174, 0.126, 0.023, -0.277, -0.378],
    compression_gain: 1.0,
    lock_road_deg: 230.0 / 14.4,
    wheelbase_m: 2.669,
};

/// `euronascar` on V4, on the GT3 hard.
pub const GGV4_EURONASCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.149, 1.174, 1.211, 1.23, 1.258, 1.276, 1.322, 1.348],
    brake_g: &[1.247, 1.334, 1.362, 1.385, 1.424, 1.469, 1.51, 1.568],
    accel_g: &[0.704, 0.37, 0.429, 0.309, 0.211, 0.136, -0.249, -0.305],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 2.75,
};

/// `f1-2007` on V4, on the Formula 1 super-soft.
pub const GGV4_F1_2007: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.759, 2.041, 2.368, 2.763, 3.211, 3.691, 4.218, 4.411],
    brake_g: &[1.687, 2.135, 2.545, 2.994, 3.611, 4.262, 4.59, 4.886],
    accel_g: &[1.149, 1.135, 1.369, 1.083, 0.774, 0.481, 0.124, -0.061],
    compression_gain: 1.0,
    lock_road_deg: 225.0 / 12.0,
    wheelbase_m: 3.131,
};

/// `f12026-car` on V4, on the Formula 1 soft.
pub const GGV4_F12026_CAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.808, 2.079, 2.387, 2.805, 3.32, 3.915, 4.59, 5.161],
    brake_g: &[1.926, 2.22, 2.554, 2.856, 3.357, 3.714, 3.846, 3.96],
    accel_g: &[0.9, 1.247, 1.129, 0.87, 0.676, 0.461, 0.264, -0.016],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 12.6,
    wheelbase_m: 3.382,
};

/// `ferrari-488-gte` on V4, on the GT3 hard.
pub const GGV4_FERRARI_488_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.557, 1.649, 1.738, 1.856, 2.007, 2.193, 2.365, 2.469],
    brake_g: &[1.806, 1.977, 2.102, 2.205, 2.258, 2.315, 2.376, 2.436],
    accel_g: &[0.906, 0.635, 0.544, 0.395, 0.27, 0.159, 0.052, -0.067],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.9,
    wheelbase_m: 2.7,
};

/// `fr35-2014` on V4, on the Formula 1 medium.
pub const GGV4_FR35_2014: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.516, 1.734, 2.016, 2.342, 2.696, 3.097, 3.535, 3.593],
    brake_g: &[1.459, 1.696, 1.933, 2.231, 2.615, 2.998, 3.398, 3.659],
    accel_g: &[0.72, 0.66, 0.708, 0.632, 0.504, 0.294, 0.099, -0.021],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.3,
    wheelbase_m: 3.125,
};

/// `ka100` on V4, on the kart slick.
pub const GGV4_KA100: GgvTable = GgvTable {
    speeds_ms: &[5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
    lat_g: &[1.052, 1.587, 1.619, 1.605, 1.596, 1.585, 1.584, 1.562],
    brake_g: &[0.734, 0.731, 0.739, 0.753, 0.77, 0.79, 0.807, 0.829],
    accel_g: &[0.265, 0.258, 0.296, 0.335, 0.323, 0.246, 0.188, 0.133],
    compression_gain: 1.0,
    lock_road_deg: 70.0 / 2.41,
    wheelbase_m: 1.05,
};

/// `lamborghini-diablo-se30-jota` on V4, on the road street tyre.
pub const GGV4_LAMBORGHINI_DIABLO_SE30_JOTA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.847, 0.854, 0.855, 0.901, 0.924, 0.98, 1.025, 1.028],
    brake_g: &[1.106, 1.12, 1.138, 1.154, 1.187, 1.194, 1.236, 1.247],
    accel_g: &[0.743, 0.614, 0.507, 0.364, 0.307, 0.214, 0.165, 0.074],
    compression_gain: 1.0,
    lock_road_deg: 576.0 / 23.49,
    wheelbase_m: 2.695,
};

/// `lc-gt3` on V4, on the GT3 medium.
pub const GGV4_LC_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.477, 1.566, 1.631, 1.745, 1.874, 2.021, 2.161, 2.238],
    brake_g: &[1.597, 1.685, 1.751, 1.868, 2.021, 2.084, 2.143, 2.196],
    accel_g: &[0.829, 0.52, 0.502, 0.36, 0.241, 0.133, 0.03, -0.147],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.7,
};

/// `lc-lmdh` on V4, on the prototype medium.
pub const GGV4_LC_LMDH: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.579, 1.765, 1.926, 2.114, 2.362, 2.681, 3.058, 3.49],
    brake_g: &[1.569, 1.776, 1.946, 2.161, 2.437, 2.736, 3.01, 3.28],
    accel_g: &[0.773, 0.827, 0.788, 0.601, 0.445, 0.371, 0.231, 0.096],
    compression_gain: 1.0,
    lock_road_deg: 194.25 / 10.5,
    wheelbase_m: 3.148,
};

/// `lc25` on V4, on the Formula 1 soft.
pub const GGV4_LC25: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.847, 2.21, 2.621, 3.119, 3.717, 4.386, 5.044, 5.574],
    brake_g: &[1.802, 2.146, 2.577, 2.895, 3.587, 4.177, 4.669, 5.117],
    accel_g: &[1.287, 1.427, 1.442, 1.204, 0.912, 0.647, 0.395, 0.143],
    compression_gain: 0.2,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.5684,
};

/// `lc26` on V4, on the Formula 1 soft.
pub const GGV4_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.765, 2.068, 2.422, 2.893, 3.434, 4.001, 4.585, 4.983],
    brake_g: &[1.735, 2.054, 2.435, 2.852, 3.275, 3.818, 4.34, 4.682],
    accel_g: &[0.74, 0.935, 1.267, 1.145, 0.901, 0.639, 0.382, 0.076],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `legends-car` on V4, on the GT3 hard.
pub const GGV4_LEGENDS_CAR: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.903, 1.003, 1.044, 1.06, 1.074, 1.085, 1.093, 1.116, 1.14],
    brake_g: &[1.132, 1.217, 1.261, 1.281, 1.297, 1.313, 1.332, 1.357, 1.38],
    accel_g: &[0.612, 0.596, 0.397, 0.404, 0.292, 0.258, 0.194, 0.129, 0.071],
    compression_gain: 1.0,
    lock_road_deg: 315.0 / 7.5,
    wheelbase_m: 1.853,
};

/// `liana` on V4, on the road street tyre.
pub const GGV4_LIANA: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.843, 0.833, 0.843, 0.86, 0.858, 0.859, 0.853, 0.855, 0.865],
    brake_g: &[0.822, 0.905, 0.933, 0.947, 0.968, 0.971, 0.992, 1.006, 1.017],
    accel_g: &[0.17, 0.239, 0.198, 0.147, 0.118, 0.076, 0.053, 0.018, -0.008],
    compression_gain: 1.0,
    lock_road_deg: 36.0,
    wheelbase_m: 2.46,
};

/// `ligier-jsp4` on V4, on the prototype hard.
pub const GGV4_LIGIER_JSP4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.325, 1.39, 1.455, 1.557, 1.72, 1.896, 1.927, 1.93],
    brake_g: &[1.564, 1.724, 1.831, 1.966, 2.129, 2.35, 2.504, 2.628],
    accel_g: &[0.915, 0.619, 0.393, 0.308, 0.157, 0.082, -0.034, -0.463],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 2.86,
};

/// `mclaren-mp4-13` on V4, on the Formula 1 soft.
pub const GGV4_MCLAREN_MP4_13: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.548, 1.772, 2.024, 2.308, 2.68, 3.192, 3.671, 4.294],
    brake_g: &[1.395, 1.659, 1.873, 2.159, 2.582, 3.069, 3.572, 4.089],
    accel_g: &[0.88, 0.947, 1.081, 0.855, 0.646, 0.619, 0.378, 0.134],
    compression_gain: 1.0,
    lock_road_deg: 200.0 / 13.6,
    wheelbase_m: 2.985,
};

/// `mtr-496r` on V4, on the prototype medium.
pub const GGV4_MTR_496R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.488, 1.585, 1.691, 1.832, 2.024, 2.247, 2.497, 2.702],
    brake_g: &[1.627, 1.786, 1.953, 2.183, 2.468, 2.801, 3.159, 3.448],
    accel_g: &[0.848, 0.896, 0.757, 0.557, 0.386, 0.224, 0.078, -0.033],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 14.0,
    wheelbase_m: 2.8,
};

/// `mx5-cup` on V4, on the GT3 hard.
pub const GGV4_MX5_CUP: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.066, 1.124, 1.125, 1.13, 1.135, 1.14, 1.142, 1.177],
    brake_g: &[1.281, 1.339, 1.359, 1.381, 1.415, 1.457, 1.511, 1.568],
    accel_g: &[0.356, 0.307, 0.209, 0.098, 0.041, -0.028, -0.086, -0.342],
    compression_gain: 1.0,
    lock_road_deg: 486.0 / 15.5,
    wheelbase_m: 2.31,
};

/// `mx5-gt4` on V4, on the GT3 hard.
pub const GGV4_MX5_GT4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.245, 1.246, 1.322, 1.35, 1.409, 1.47, 1.535, 1.788],
    brake_g: &[1.357, 1.494, 1.548, 1.609, 1.68, 1.757, 1.805, 1.876],
    accel_g: &[0.457, 0.458, 0.315, 0.251, 0.165, 0.077, -0.065, -0.348],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 15.3,
    wheelbase_m: 2.39,
};

/// `nissan-gtr-gt1` on V4, on the GT3 medium.
pub const GGV4_NISSAN_GTR_GT1: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.392, 1.434, 1.485, 1.558, 1.64, 1.727, 1.817, 1.838],
    brake_g: &[1.487, 1.525, 1.585, 1.657, 1.693, 1.724, 1.763, 1.8],
    accel_g: &[0.727, 0.831, 0.64, 0.491, 0.389, 0.296, 0.006, -0.235],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 22.5,
    wheelbase_m: 2.59,
};

/// `nissan-r32-jtcc` on V4, on the GT3 medium.
pub const GGV4_NISSAN_R32_JTCC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.158, 1.191, 1.195, 1.193, 1.193, 1.181, 1.173, 1.166],
    brake_g: &[1.229, 1.438, 1.479, 1.523, 1.585, 1.672, 1.756, 1.858],
    accel_g: &[0.734, 0.511, 0.394, 0.343, 0.214, 0.166, 0.043, -0.008],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 12.4,
    wheelbase_m: 2.62,
};

/// `koenigsegg-agera-rs` on V4.
pub const GGV4_KOENIGSEGG_AGERA_RS: GgvTable = GgvTable {
    speeds_ms: &[15.000, 25.000, 35.000, 45.000, 55.000, 65.000, 75.000, 85.000],
    lat_g: &[1.050, 1.078, 1.106, 1.153, 1.226, 1.302, 1.384, 1.477],
    brake_g: &[1.428, 1.512, 1.588, 1.681, 1.771, 1.885, 1.940, 1.986],
    accel_g: &[1.133, 0.431, 0.959, 0.733, 0.337, 0.502, 0.379, 0.319],
    compression_gain: 1.0,
    lock_road_deg: 486.0 / 15.2,
    wheelbase_m: 2.662,
};

/// `nissan-r33-jgtc` on V4, on the GT3 medium.
pub const GGV4_NISSAN_R33_JGTC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.36, 1.455, 1.593, 1.759, 1.967, 2.197, 2.412, 2.532],
    brake_g: &[1.691, 1.818, 1.94, 2.104, 2.328, 2.574, 2.87, 3.071],
    accel_g: &[0.466, 0.664, 0.344, 0.325, 0.229, 0.13, 0.021, -0.171],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 15.0,
    wheelbase_m: 2.72,
};

/// `oreca-07` on V4, on the prototype medium.
pub const GGV4_ORECA_07: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.403, 1.808, 2.03, 2.303, 2.643, 3.027, 3.461, 3.759],
    brake_g: &[1.631, 1.851, 2.083, 2.392, 2.741, 3.008, 3.179, 3.263],
    accel_g: &[0.836, 0.829, 0.519, 0.527, 0.375, 0.236, 0.102, -0.026],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 3.005,
};

/// `porsche-911-rsr` on V4, on the GT3 medium.
pub const GGV4_PORSCHE_911_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.546, 1.638, 1.738, 1.895, 2.107, 2.353, 2.596, 2.66],
    brake_g: &[1.766, 1.95, 2.055, 2.116, 2.16, 2.209, 2.26, 2.313],
    accel_g: &[0.87, 0.616, 0.419, 0.349, 0.24, 0.102, 0.056, -0.29],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.5,
    wheelbase_m: 2.523,
};

/// `porsche-934-rsr` on V4, on the GT3 soft.
pub const GGV4_PORSCHE_934_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.902, 0.946, 0.939, 0.926, 0.915, 0.889, 0.888, 0.899],
    brake_g: &[1.055, 1.069, 1.078, 1.108, 1.148, 1.192, 1.241, 1.288],
    accel_g: &[0.37, 0.463, 0.316, 0.289, 0.228, 0.119, 0.081, -0.055],
    compression_gain: 1.0,
    lock_road_deg: 540.0 / 16.9,
    wheelbase_m: 2.27,
};

/// `vanwall-680` on V4, on the prototype medium.
pub const GGV4_VANWALL_680: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.553, 1.673, 1.798, 1.954, 2.134, 2.311, 2.45, 2.522],
    brake_g: &[1.65, 1.778, 1.897, 2.053, 2.124, 2.173, 2.228, 2.294],
    accel_g: &[0.886, 0.924, 0.644, 0.524, 0.468, 0.297, 0.224, 0.103],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 13.0,
    wheelbase_m: 2.922,
};

/// `vw-scirocco-gtx` on V4, on the road street tyre.
pub const GGV4_VW_SCIROCCO_GTX: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.95, 0.949, 0.957, 0.948, 0.968, 0.987, 1.0, 1.004],
    brake_g: &[1.097, 1.118, 1.14, 1.143, 1.177, 1.251, 1.311, 1.393],
    accel_g: &[0.177, 0.143, 0.18, 0.107, 0.036, -0.067, -0.382, -0.436],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 14.0,
    wheelbase_m: 2.41,
};

/// `zonda-c12r` on V4, on the prototype soft.
pub const GGV4_ZONDA_C12R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.494, 1.566, 1.646, 1.722, 1.811, 1.9, 2.058, 2.156],
    brake_g: &[1.437, 1.625, 1.702, 1.819, 1.969, 2.149, 2.354, 2.592],
    accel_g: &[0.797, 0.797, 0.579, 0.418, 0.414, 0.266, 0.119, 0.046],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 15.0,
    wheelbase_m: 2.8,
};

/// The key ([`measured_on`]) of the car model `model_id`'s V4 table was measured on.
#[must_use]
pub fn ggv_table_v4_key(model_id: &str) -> Option<&'static str> {
    MEASURED_ON.iter().find(|(id, _)| *id == model_id).map(|(_, k)| *k)
}

/// The car models with a V4 table.
pub fn ggv_tables_v4_cars() -> impl Iterator<Item = &'static str> {
    MEASURED_ON.iter().map(|(id, _)| *id)
}

/// Each table's [`measured_on`].
const MEASURED_ON: &[(&str, &str)] = &[
    ("amg-gt3", "1a490f4b668ea8c6"),
    ("aston-vantage-gte", "a04b04b5985202c7"),
    ("audi-r8-hit", "adc897fa25400e98"),
    ("bmw-m1-procar", "7a28b00d3e8559f8"),
    ("bmw-m6-gt3", "3820d1b04c68552e"),
    ("cat04", "1fe00a6459be1098"),
    ("chaparral-2d", "99c24fc5d38c0b86"),
    ("chaparral-2d-67", "22177e12536c0c68"),
    ("copa-montana", "46483850ab50bbf8"),
    ("euronascar", "de5e9db6024c56cb"),
    ("f1-2007", "f2429ccf3b37d7c1"),
    ("f12026-car", "76eed23960262dc9"),
    ("ferrari-488-gte", "a1891c67973a995d"),
    ("fr35-2014", "47237fcc4751594c"),
    ("ka100", "a650cad218afdd9c"),
    ("lamborghini-diablo-se30-jota", "e92151cdbaf0e451"),
    ("lc-gt3", "a5a7ef4ec4d0d4f4"),
    ("lc-lmdh", "fe3802fed9200176"),
    ("lc25", "40a8fe2f00886a12"),
    ("lc26", "fa04f11adfac619c"),
    ("legends-car", "eaac0e609e25b528"),
    ("liana", "35ddbeb3e3bcf8e0"),
    ("ligier-jsp4", "52653f6ff943e528"),
    ("mclaren-mp4-13", "20d2e4f07c3093a2"),
    ("mtr-496r", "0c956d57aeb6b9ab"),
    ("mx5-cup", "e2eba106be4f6aa2"),
    ("mx5-gt4", "01fcf1d691632b95"),
    ("nissan-gtr-gt1", "a2c7f4defeed1453"),
    ("koenigsegg-agera-rs", "8c6977ddc8a57b93"),
    ("nissan-r32-jtcc", "7af66ef4d2c8e3ee"),
    ("nissan-r33-jgtc", "c89c6033df40d704"),
    ("oreca-07", "696e177ae5257767"),
    ("porsche-911-rsr", "b15568e122cf14a7"),
    ("porsche-934-rsr", "5d12ae0db8c7bd77"),
    ("vanwall-680", "f48cf96af4378b3d"),
    ("vw-scirocco-gtx", "cf7b9df341bf7303"),
    ("zonda-c12r", "64d650baea15a999"),
];

/// The V4 table of model `model_id`, if it has one.
#[must_use]
pub fn ggv_table_v4(model_id: &str) -> Option<&'static GgvTable> {
    Some(match model_id {
        "amg-gt3" => &GGV4_AMG_GT3,
        "aston-vantage-gte" => &GGV4_ASTON_VANTAGE_GTE,
        "audi-r8-hit" => &GGV4_AUDI_R8_HIT,
        "bmw-m1-procar" => &GGV4_BMW_M1_PROCAR,
        "bmw-m6-gt3" => &GGV4_BMW_M6_GT3,
        "cat04" => &GGV4_CAT04,
        "chaparral-2d" => &GGV4_CHAPARRAL_2D,
        "chaparral-2d-67" => &GGV4_CHAPARRAL_2D_67,
        "copa-montana" => &GGV4_COPA_MONTANA,
        "euronascar" => &GGV4_EURONASCAR,
        "f1-2007" => &GGV4_F1_2007,
        "f12026-car" => &GGV4_F12026_CAR,
        "ferrari-488-gte" => &GGV4_FERRARI_488_GTE,
        "fr35-2014" => &GGV4_FR35_2014,
        "ka100" => &GGV4_KA100,
        "lamborghini-diablo-se30-jota" => &GGV4_LAMBORGHINI_DIABLO_SE30_JOTA,
        "lc-gt3" => &GGV4_LC_GT3,
        "lc-lmdh" => &GGV4_LC_LMDH,
        "lc25" => &GGV4_LC25,
        "lc26" => &GGV4_LC26,
        "legends-car" => &GGV4_LEGENDS_CAR,
        "liana" => &GGV4_LIANA,
        "ligier-jsp4" => &GGV4_LIGIER_JSP4,
        "mclaren-mp4-13" => &GGV4_MCLAREN_MP4_13,
        "mtr-496r" => &GGV4_MTR_496R,
        "mx5-cup" => &GGV4_MX5_CUP,
        "mx5-gt4" => &GGV4_MX5_GT4,
        "nissan-gtr-gt1" => &GGV4_NISSAN_GTR_GT1,
        "nissan-r32-jtcc" => &GGV4_NISSAN_R32_JTCC,
        "koenigsegg-agera-rs" => &GGV4_KOENIGSEGG_AGERA_RS,
        "nissan-r33-jgtc" => &GGV4_NISSAN_R33_JGTC,
        "oreca-07" => &GGV4_ORECA_07,
        "porsche-911-rsr" => &GGV4_PORSCHE_911_RSR,
        "porsche-934-rsr" => &GGV4_PORSCHE_934_RSR,
        "vanwall-680" => &GGV4_VANWALL_680,
        "vw-scirocco-gtx" => &GGV4_VW_SCIROCCO_GTX,
        "zonda-c12r" => &GGV4_ZONDA_C12R,
        _ => return None,
    })
}
