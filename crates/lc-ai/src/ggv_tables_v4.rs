//! The g-g-v tables of every fleet car on its V4 physics, as [`crate::ggv_tables`] holds V3's: measured with the
//! measurement `v4_ggv_tables` re-runs (a slow steer ramp holding each speed, the best 1 s of lateral acceleration;
//! full pedal with the AI driver's ABS, the deceleration from 0.15 s to 0.5 s; full throttle with its TC, the
//! acceleration over the next 0.5 s), on level ground with no wind, each car registered under its id so its V4
//! calibration is on. The full lock, the wheelbase and the compression gain are the V3 table's. A V4 car plans on
//! its table here ([`ggv_table_v4`]); a car with none plans on its V3 table. Measured 17 Dec 2026 on V4 revision 3
//! (the belt's spin moment out of the wheel's, its wind-up stepped implicitly with the rim).
//!
//! Each table keeps the key of the car it was measured on ([`measured_on`]: the built car's config after its V4
//! calibration, its compound, curing and tyre masses, and V4's revision). `v4_ggv_tables` fails when a fleet car's key
//! is not its table's: re-measure with `LC_SIM_REQUIRE_FLEET=1 cargo test --release -p lc-ai --test v4_ggv_tables -- --ignored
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
    h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// `amg-gt3` on V4.
pub const GGV4_AMG_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.605, 1.683, 1.771, 1.889, 2.027, 2.184, 2.338, 2.429],
    brake_g: &[1.552, 1.658, 1.734, 1.848, 1.999, 2.178, 2.322, 2.404],
    accel_g: &[0.74, 0.645, 0.47, 0.366, 0.248, 0.145, 0.046, -0.051],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

/// `aston-vantage-gte` on V4.
pub const GGV4_ASTON_VANTAGE_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.681, 1.807, 1.918, 2.054, 2.215, 2.412, 2.597, 2.676],
    brake_g: &[1.611, 1.723, 1.833, 1.939, 2.081, 2.222, 2.302, 2.394],
    accel_g: &[0.716, 0.608, 0.441, 0.382, 0.263, 0.162, 0.05, -0.025],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 15.5,
    wheelbase_m: 2.72,
};

/// `audi-r8-hit` on V4.
pub const GGV4_AUDI_R8_HIT: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.295, 1.564, 1.773, 1.997, 2.243, 2.522, 2.805, 3.03],
    brake_g: &[1.693, 1.84, 1.946, 2.224, 2.493, 2.606, 2.704, 2.786],
    accel_g: &[0.962, 1.011, 0.776, 0.774, 0.611, 0.479, 0.306, 0.067],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 18.0,
    wheelbase_m: 2.65,
};

/// `bmw-m1-procar` on V4.
pub const GGV4_BMW_M1_PROCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.054, 1.063, 1.123, 1.157, 1.181, 1.198, 1.218, 1.23],
    brake_g: &[1.293, 1.421, 1.442, 1.48, 1.524, 1.578, 1.646, 1.705],
    accel_g: &[0.86, 0.662, 0.47, 0.425, 0.288, 0.102, 0.151, -0.044],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 16.0,
    wheelbase_m: 2.53,
};

/// `bmw-m6-gt3` on V4.
pub const GGV4_BMW_M6_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.591, 1.653, 1.734, 1.835, 1.947, 2.079, 2.197, 2.294],
    brake_g: &[1.498, 1.605, 1.687, 1.799, 1.868, 1.925, 1.991, 2.081],
    accel_g: &[0.758, 0.701, 0.523, 0.381, 0.254, 0.137, 0.026, -0.073],
    compression_gain: 1.0,
    lock_road_deg: 283.0 / 15.0,
    wheelbase_m: 2.9,
};

/// `cat04` on V4.
pub const GGV4_CAT04: GgvTable = GgvTable {
    speeds_ms: &[6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
    lat_g: &[0.683, 1.144, 1.248, 1.276, 1.248, 1.271, 1.283, 1.294, 1.304],
    brake_g: &[0.719, 0.845, 0.938, 1.371, 1.226, 1.408, 1.417, 1.417, 1.496],
    accel_g: &[0.646, 0.578, 0.52, 0.498, 0.498, 0.441, 0.392, 0.336, 0.237],
    compression_gain: 1.0,
    lock_road_deg: 100.0 / 5.04,
    wheelbase_m: 1.525,
};

/// `chaparral-2d` on V4.
pub const GGV4_CHAPARRAL_2D: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.886, 0.93, 0.931, 0.926, 0.913, 0.886, 0.851, 0.83],
    brake_g: &[1.101, 1.104, 1.117, 1.139, 1.163, 1.191, 1.226, 1.266],
    accel_g: &[0.527, 0.558, 0.587, 0.2, 0.288, 0.235, 0.15, -0.034],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `chaparral-2d-67` on V4.
pub const GGV4_CHAPARRAL_2D_67: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.915, 0.991, 1.003, 1.004, 1.004, 0.976, 0.947, 0.925],
    brake_g: &[1.03, 1.064, 1.096, 1.124, 1.145, 1.176, 1.208, 1.25],
    accel_g: &[0.605, 0.622, 0.595, 0.277, 0.343, 0.115, 0.142, 0.071],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `copa-montana` on V4.
pub const GGV4_COPA_MONTANA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.067, 1.096, 1.151, 1.221, 1.301, 1.39, 1.444, 1.673],
    brake_g: &[1.313, 1.386, 1.448, 1.536, 1.633, 1.758, 1.879, 2.006],
    accel_g: &[0.645, 0.46, 0.34, 0.198, 0.127, 0.024, -0.265, -0.378],
    compression_gain: 1.0,
    lock_road_deg: 230.0 / 14.4,
    wheelbase_m: 2.669,
};

/// `euronascar` on V4.
pub const GGV4_EURONASCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.156, 1.2, 1.241, 1.261, 1.286, 1.304, 1.329, 1.346],
    brake_g: &[1.304, 1.366, 1.38, 1.408, 1.448, 1.499, 1.542, 1.603],
    accel_g: &[0.708, 0.376, 0.434, 0.311, 0.212, 0.138, -0.249, -0.305],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 2.75,
};

/// `f1-2007` on V4.
pub const GGV4_F1_2007: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.751, 2.034, 2.359, 2.749, 3.192, 3.669, 4.22, 4.411],
    brake_g: &[1.74, 2.096, 2.556, 2.968, 3.585, 4.273, 4.701, 5.009],
    accel_g: &[1.101, 1.112, 1.041, 1.086, 0.78, 0.487, 0.128, -0.056],
    compression_gain: 1.0,
    lock_road_deg: 225.0 / 12.0,
    wheelbase_m: 3.131,
};

/// `f12026-car` on V4.
pub const GGV4_F12026_CAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.798, 2.063, 2.371, 2.812, 3.342, 3.945, 4.621, 5.095],
    brake_g: &[1.964, 2.251, 2.491, 2.831, 3.244, 3.571, 3.733, 3.851],
    accel_g: &[0.944, 1.227, 1.115, 0.862, 0.667, 0.455, 0.261, -0.016],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 12.6,
    wheelbase_m: 3.382,
};

/// `ferrari-488-gte` on V4.
pub const GGV4_FERRARI_488_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.63, 1.724, 1.812, 1.928, 2.086, 2.275, 2.48, 2.573],
    brake_g: &[1.555, 1.66, 1.761, 1.928, 2.133, 2.248, 2.325, 2.401],
    accel_g: &[0.989, 0.731, 0.594, 0.437, 0.305, 0.189, 0.078, -0.045],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.9,
    wheelbase_m: 2.7,
};

/// `fr35-2014` on V4.
pub const GGV4_FR35_2014: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.523, 1.734, 2.028, 2.372, 2.775, 3.198, 3.576, 3.639],
    brake_g: &[1.509, 1.737, 1.945, 2.222, 2.634, 3.046, 3.46, 3.73],
    accel_g: &[0.822, 0.914, 0.86, 0.688, 0.507, 0.296, 0.1, -0.019],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.3,
    wheelbase_m: 3.125,
};

/// `ka100` on V4.
pub const GGV4_KA100: GgvTable = GgvTable {
    speeds_ms: &[5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
    lat_g: &[1.02, 1.502, 1.54, 1.574, 1.547, 1.53, 1.535, 1.548],
    brake_g: &[0.733, 0.733, 0.742, 0.753, 0.77, 0.788, 0.803, 0.811],
    accel_g: &[0.265, 0.258, 0.295, 0.335, 0.323, 0.246, 0.188, 0.133],
    compression_gain: 1.0,
    lock_road_deg: 70.0 / 2.41,
    wheelbase_m: 1.05,
};

/// `lamborghini-diablo-se30-jota` on V4.
pub const GGV4_LAMBORGHINI_DIABLO_SE30_JOTA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.82, 0.824, 0.845, 0.878, 0.913, 0.955, 0.981, 0.999],
    brake_g: &[1.004, 1.106, 1.103, 1.018, 1.146, 1.149, 1.201, 1.217],
    accel_g: &[0.736, 0.617, 0.507, 0.364, 0.307, 0.214, 0.165, 0.074],
    compression_gain: 1.0,
    lock_road_deg: 576.0 / 23.49,
    wheelbase_m: 2.695,
};

/// `lc-gt3` on V4.
pub const GGV4_LC_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.618, 1.701, 1.811, 1.944, 2.092, 2.266, 2.438, 2.54],
    brake_g: &[1.587, 1.693, 1.774, 1.89, 2.064, 2.204, 2.273, 2.332],
    accel_g: &[0.803, 0.664, 0.477, 0.391, 0.267, 0.155, 0.049, -0.039],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.7,
};

/// `lc-lmdh` on V4.
pub const GGV4_LC_LMDH: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.573, 1.76, 1.917, 2.137, 2.409, 2.736, 3.116, 3.506],
    brake_g: &[1.603, 1.81, 1.959, 2.197, 2.478, 2.758, 2.98, 3.222],
    accel_g: &[0.795, 0.878, 0.842, 0.662, 0.498, 0.372, 0.233, 0.098],
    compression_gain: 1.0,
    lock_road_deg: 194.25 / 10.5,
    wheelbase_m: 3.148,
};

/// `lc25` on V4.
pub const GGV4_LC25: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.831, 2.188, 2.588, 3.11, 3.735, 4.407, 5.085, 5.61],
    brake_g: &[1.817, 2.242, 2.536, 2.871, 3.538, 4.071, 4.512, 4.995],
    accel_g: &[1.285, 1.424, 1.438, 1.205, 0.912, 0.647, 0.395, 0.143],
    compression_gain: 0.2,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.5684,
};

/// `lc26` on V4.
pub const GGV4_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.777, 2.088, 2.44, 2.912, 3.464, 4.049, 4.654, 5.054],
    brake_g: &[1.804, 2.118, 2.415, 2.84, 3.22, 3.659, 4.205, 4.504],
    accel_g: &[0.741, 0.931, 1.264, 1.141, 0.901, 0.639, 0.382, 0.076],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `legends-car` on V4.
pub const GGV4_LEGENDS_CAR: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[1.044, 1.114, 1.142, 1.145, 1.131, 1.123, 1.111, 1.097, 1.096],
    brake_g: &[1.127, 1.236, 1.288, 1.291, 1.31, 1.305, 1.328, 1.364, 1.387],
    accel_g: &[0.715, 0.608, 0.401, 0.41, 0.354, 0.263, 0.197, 0.131, 0.074],
    compression_gain: 1.0,
    lock_road_deg: 315.0 / 7.5,
    wheelbase_m: 1.853,
};

/// `liana` on V4.
pub const GGV4_LIANA: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.817, 0.811, 0.815, 0.822, 0.82, 0.818, 0.807, 0.813, 0.814],
    brake_g: &[0.847, 0.94, 0.967, 0.981, 1.002, 1.007, 1.028, 1.044, 1.058],
    accel_g: &[0.192, 0.24, 0.201, 0.148, 0.119, 0.078, 0.054, 0.019, -0.007],
    compression_gain: 1.0,
    lock_road_deg: 36.0,
    wheelbase_m: 2.46,
};

/// `ligier-jsp4` on V4.
pub const GGV4_LIGIER_JSP4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.315, 1.373, 1.426, 1.537, 1.7, 1.88, 1.916, 1.923],
    brake_g: &[1.637, 1.743, 1.883, 2.035, 2.209, 2.391, 2.518, 2.628],
    accel_g: &[0.919, 0.621, 0.421, 0.309, 0.178, 0.081, -0.025, -0.466],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 2.86,
};

/// `mclaren-mp4-13` on V4.
pub const GGV4_MCLAREN_MP4_13: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.58, 1.788, 2.058, 2.361, 2.753, 3.247, 3.803, 4.439],
    brake_g: &[1.492, 1.724, 1.931, 2.223, 2.634, 3.136, 3.653, 4.182],
    accel_g: &[0.91, 1.032, 1.284, 1.032, 0.78, 0.628, 0.385, 0.138],
    compression_gain: 1.0,
    lock_road_deg: 200.0 / 13.6,
    wheelbase_m: 2.985,
};

/// `mtr-496r` on V4.
pub const GGV4_MTR_496R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.524, 1.622, 1.725, 1.896, 2.103, 2.338, 2.587, 2.777],
    brake_g: &[1.686, 1.87, 2.046, 2.292, 2.591, 2.935, 3.242, 3.479],
    accel_g: &[0.928, 0.997, 0.76, 0.561, 0.39, 0.229, 0.084, -0.029],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 14.0,
    wheelbase_m: 2.8,
};

/// `mx5-cup` on V4.
pub const GGV4_MX5_CUP: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.075, 1.131, 1.142, 1.148, 1.154, 1.158, 1.158, 1.18],
    brake_g: &[1.256, 1.37, 1.391, 1.422, 1.464, 1.508, 1.572, 1.634],
    accel_g: &[0.38, 0.327, 0.221, 0.133, 0.035, -0.043, -0.109, -0.393],
    compression_gain: 1.0,
    lock_road_deg: 486.0 / 15.5,
    wheelbase_m: 2.31,
};

/// `mx5-gt4` on V4.
pub const GGV4_MX5_GT4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.227, 1.206, 1.277, 1.298, 1.36, 1.424, 1.492, 1.734],
    brake_g: &[1.354, 1.509, 1.566, 1.628, 1.695, 1.758, 1.803, 1.874],
    accel_g: &[0.487, 0.498, 0.347, 0.252, 0.165, 0.077, -0.057, -0.348],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 15.3,
    wheelbase_m: 2.39,
};

/// `nissan-gtr-gt1` on V4.
pub const GGV4_NISSAN_GTR_GT1: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.355, 1.392, 1.435, 1.491, 1.562, 1.643, 1.728, 1.742],
    brake_g: &[1.492, 1.535, 1.597, 1.654, 1.683, 1.714, 1.761, 1.797],
    accel_g: &[0.921, 0.84, 0.644, 0.492, 0.391, 0.297, 0.007, -0.236],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 22.5,
    wheelbase_m: 2.59,
};

/// `nissan-r32-jtcc` on V4.
pub const GGV4_NISSAN_R32_JTCC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.112, 1.144, 1.154, 1.153, 1.154, 1.143, 1.132, 1.127],
    brake_g: &[1.219, 1.467, 1.512, 1.562, 1.63, 1.714, 1.797, 1.899],
    accel_g: &[0.746, 0.512, 0.399, 0.344, 0.214, 0.167, 0.043, -0.008],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 12.4,
    wheelbase_m: 2.62,
};

/// `nissan-r33-jgtc` on V4.
pub const GGV4_NISSAN_R33_JGTC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.348, 1.442, 1.591, 1.75, 1.924, 2.122, 2.302, 2.388],
    brake_g: &[1.719, 1.864, 1.996, 2.176, 2.402, 2.641, 2.908, 3.087],
    accel_g: &[0.501, 0.665, 0.35, 0.327, 0.231, 0.131, 0.022, -0.165],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 15.0,
    wheelbase_m: 2.72,
};

/// `oreca-07` on V4.
pub const GGV4_ORECA_07: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.407, 1.804, 2.017, 2.276, 2.605, 2.988, 3.414, 3.735],
    brake_g: &[1.671, 1.865, 2.101, 2.404, 2.75, 2.987, 3.172, 3.254],
    accel_g: &[0.837, 0.829, 0.606, 0.53, 0.378, 0.238, 0.105, -0.023],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 3.005,
};

/// `porsche-911-rsr` on V4.
pub const GGV4_PORSCHE_911_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.661, 1.752, 1.869, 2.013, 2.197, 2.421, 2.662, 2.749],
    brake_g: &[1.586, 1.708, 1.812, 1.945, 2.124, 2.272, 2.37, 2.455],
    accel_g: &[0.868, 0.519, 0.452, 0.356, 0.239, 0.142, 0.056, -0.293],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.5,
    wheelbase_m: 2.523,
};

/// `porsche-934-rsr` on V4.
pub const GGV4_PORSCHE_934_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.966, 1.016, 1.033, 1.024, 1.02, 1.012, 1.007, 1.017],
    brake_g: &[1.06, 1.08, 1.083, 1.124, 1.164, 1.197, 1.249, 1.302],
    accel_g: &[0.42, 0.467, 0.362, 0.153, 0.24, 0.162, 0.124, -0.005],
    compression_gain: 1.0,
    lock_road_deg: 540.0 / 16.9,
    wheelbase_m: 2.296,
};

/// `vanwall-680` on V4.
pub const GGV4_VANWALL_680: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.564, 1.682, 1.805, 1.949, 2.139, 2.326, 2.439, 2.522],
    brake_g: &[1.612, 1.803, 1.924, 2.061, 2.119, 2.166, 2.223, 2.288],
    accel_g: &[0.878, 0.948, 0.73, 0.578, 0.467, 0.355, 0.225, 0.104],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 13.0,
    wheelbase_m: 2.922,
};

/// `vw-scirocco-gtx` on V4.
pub const GGV4_VW_SCIROCCO_GTX: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.905, 0.92, 0.925, 0.916, 0.924, 0.939, 0.945, 0.939],
    brake_g: &[1.121, 1.156, 1.178, 1.171, 1.198, 1.276, 1.347, 1.435],
    accel_g: &[0.178, 0.171, 0.183, 0.109, 0.038, -0.064, -0.38, -0.433],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 14.0,
    wheelbase_m: 2.41,
};

/// `zonda-c12r` on V4.
pub const GGV4_ZONDA_C12R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.526, 1.596, 1.657, 1.753, 1.846, 1.935, 2.05, 2.145],
    brake_g: &[1.529, 1.701, 1.789, 1.908, 2.06, 2.234, 2.435, 2.664],
    accel_g: &[0.842, 0.645, 0.648, 0.486, 0.419, 0.269, 0.122, 0.049],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 15.0,
    wheelbase_m: 2.8,
};

/// The key ([`measured_on`]) of the car model `model_id`'s V4 table was measured on.
#[must_use]
pub fn ggv_table_v4_key(model_id: &str) -> Option<&'static str> {
    MEASURED_ON.iter().find(|(id, _)| *id == model_id).map(|(_, k)| *k)
}

/// Each table's [`measured_on`].
const MEASURED_ON: &[(&str, &str)] = &[
    ("amg-gt3", "57c054c8cb7c3036"),
    ("aston-vantage-gte", "6eb2945543a65dc2"),
    ("audi-r8-hit", "0a1c38bf5644f129"),
    ("bmw-m1-procar", "d3b28e4315e9027a"),
    ("bmw-m6-gt3", "c915963bb9648b1a"),
    ("cat04", "db68082a676e0ca9"),
    ("chaparral-2d", "cb561bf7184d4495"),
    ("chaparral-2d-67", "150196166deee9a2"),
    ("copa-montana", "f053ea75d3979af2"),
    ("euronascar", "056d1e62308368f3"),
    ("f1-2007", "87469acb93b9db1a"),
    ("f12026-car", "f37089ed82347706"),
    ("ferrari-488-gte", "54f25cba12816d9c"),
    ("fr35-2014", "397577cb3795fde7"),
    ("ka100", "564afa35a57a97fb"),
    ("lamborghini-diablo-se30-jota", "263074432a6ae419"),
    ("lc-gt3", "8916a2d5b002df28"),
    ("lc-lmdh", "540f7fb322a633a9"),
    ("lc25", "d80e2bb357d08a8c"),
    ("lc26", "ca8ba0fe8ba2fe31"),
    ("legends-car", "08fd89e666e54415"),
    ("liana", "2a488a8c6fe06f48"),
    ("ligier-jsp4", "cc7bcc27568a6c8d"),
    ("mclaren-mp4-13", "0358a793f4d6eb83"),
    ("mtr-496r", "ab4d91cfed65a6e2"),
    ("mx5-cup", "aef8ac45d6790b1b"),
    ("mx5-gt4", "1f15571dacadf894"),
    ("nissan-gtr-gt1", "8b0e13a9b6b13a27"),
    ("nissan-r32-jtcc", "ba17e359fe71f762"),
    ("nissan-r33-jgtc", "a372d5379841ecda"),
    ("oreca-07", "4c3e002ee70ef31e"),
    ("porsche-911-rsr", "59453bfe23489a64"),
    ("porsche-934-rsr", "31a6607d3ae1284d"),
    ("vanwall-680", "79728cdca8670370"),
    ("vw-scirocco-gtx", "6af84385ffe8c775"),
    ("zonda-c12r", "f673f495d080fd10"),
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
