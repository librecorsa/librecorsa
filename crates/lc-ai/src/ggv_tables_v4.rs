//! The g-g-v tables of every fleet car on its V4 physics, as [`crate::ggv_tables`] holds V3's: measured with the
//! measurement `v4_ggv_tables` re-runs (a slow steer ramp holding each speed, the best 1 s of lateral acceleration;
//! full pedal with the AI driver's ABS, the deceleration from 0.15 s to 0.5 s; full throttle with its TC, the
//! acceleration over the next 0.5 s), on level ground with no wind, each car registered under its id so its V4
//! calibration is on. The full lock, the wheelbase and the compression gain are the V3 table's. A V4 car plans on
//! its table here ([`ggv_table_v4`]); a car with none plans on its V3 table. Measured 17 Dec 2026 at 1adc30456 (the AMG GT3 again on its 5600 Nm brakes).
//!
//! Each table keeps the key of the car it was measured on ([`measured_on`]: the built car's config after its V4
//! calibration, its compound and curing, and V4's revision). `v4_ggv_tables` fails when a fleet car's key is not its
//! table's: re-measure with `LC_SIM_REQUIRE_FLEET=1 cargo test --release -p lc-ai --test v4_ggv_tables -- --ignored
//! --nocapture print`, which prints this file's tables and keys.

// Measured values: one may sit near a named constant
#![allow(clippy::approx_constant, clippy::unreadable_literal)]

use lc_sim::vehicle::VehiclePhysics;
use sha2::{Digest, Sha256};

use crate::planner::GgvTable;

/// What a measurement depends on besides the code it runs: changes with every change to how a table is measured.
const MEASURE_VERSION: u32 = 1;

/// The key of `car` (registered as `car_id`) a table measured on it is kept with: the first 16 hex digits of a hash of
/// its config (V4's calibration applied), compound and curing, V4's revision and [`MEASURE_VERSION`].
#[must_use]
pub fn measured_on(car: &VehiclePhysics, car_id: &str) -> String {
    let mut h = Sha256::new();
    h.update(b"lc-ai ggv v4");
    h.update(MEASURE_VERSION.to_le_bytes());
    h.update(lc_sim::V4_PHYSICS_REVISION.to_le_bytes());
    h.update(format!("{:?}|{:?}|{:?}", car.config, car.compound, crate::v4_calibration::cure_laws(car_id)).as_bytes());
    h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// `amg-gt3` on V4.
pub const GGV4_AMG_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.601, 1.677, 1.769, 1.887, 2.024, 2.181, 2.333, 2.423],
    brake_g: &[1.276, 1.387, 1.495, 1.677, 1.815, 2.092, 2.286, 2.368],
    accel_g: &[0.74, 0.641, 0.468, 0.366, 0.248, 0.145, 0.046, -0.051],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

/// `aston-vantage-gte` on V4.
pub const GGV4_ASTON_VANTAGE_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.672, 1.799, 1.91, 2.044, 2.204, 2.401, 2.585, 2.686],
    brake_g: &[1.323, 1.454, 1.595, 1.762, 1.935, 2.037, 2.095, 2.185],
    accel_g: &[0.716, 0.611, 0.441, 0.381, 0.263, 0.162, 0.05, -0.025],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 15.5,
    wheelbase_m: 2.72,
};

/// `audi-r8-hit` on V4.
pub const GGV4_AUDI_R8_HIT: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.295, 1.576, 1.785, 2.01, 2.258, 2.538, 2.821, 3.044],
    brake_g: &[1.418, 1.668, 1.772, 2.084, 2.474, 2.601, 2.704, 2.787],
    accel_g: &[0.962, 1.011, 0.775, 0.774, 0.612, 0.478, 0.306, 0.066],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 18.0,
    wheelbase_m: 2.65,
};

/// `bmw-m1-procar` on V4.
pub const GGV4_BMW_M1_PROCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.052, 1.065, 1.127, 1.159, 1.183, 1.201, 1.22, 1.232],
    brake_g: &[1.16, 1.299, 1.323, 1.424, 1.448, 1.488, 1.56, 1.636],
    accel_g: &[0.872, 0.633, 0.448, 0.404, 0.272, 0.138, 0.137, -0.045],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 16.0,
    wheelbase_m: 2.53,
};

/// `bmw-m6-gt3` on V4.
pub const GGV4_BMW_M6_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.601, 1.661, 1.739, 1.837, 1.948, 2.08, 2.197, 2.291],
    brake_g: &[1.346, 1.493, 1.611, 1.756, 1.869, 1.926, 1.992, 2.081],
    accel_g: &[0.757, 0.701, 0.523, 0.381, 0.254, 0.137, 0.026, -0.073],
    compression_gain: 1.0,
    lock_road_deg: 283.0 / 15.0,
    wheelbase_m: 2.9,
};

/// `cat04` on V4.
pub const GGV4_CAT04: GgvTable = GgvTable {
    speeds_ms: &[6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
    lat_g: &[0.683, 1.143, 1.247, 1.269, 1.261, 1.277, 1.289, 1.3, 1.31],
    brake_g: &[0.698, 0.814, 0.934, 1.33, 1.299, 1.401, 1.429, 1.456, 1.492],
    accel_g: &[0.618, 0.486, 0.543, 0.507, 0.397, 0.421, 0.377, 0.282, 0.021],
    compression_gain: 1.0,
    lock_road_deg: 100.0 / 5.04,
    wheelbase_m: 1.525,
};

/// `chaparral-2d` on V4.
pub const GGV4_CHAPARRAL_2D: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.882, 0.932, 0.935, 0.931, 0.917, 0.892, 0.859, 0.838],
    brake_g: &[1.006, 1.016, 1.032, 1.094, 1.122, 1.166, 1.214, 1.262],
    accel_g: &[0.579, 0.588, 0.546, 0.183, 0.248, 0.197, 0.116, -0.034],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `chaparral-2d-67` on V4.
pub const GGV4_CHAPARRAL_2D_67: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.92, 0.977, 0.987, 1.004, 0.994, 0.984, 0.959, 0.948],
    brake_g: &[0.933, 0.977, 1.009, 1.072, 1.103, 1.148, 1.189, 1.245],
    accel_g: &[0.598, 0.616, 0.595, 0.27, 0.343, 0.116, 0.142, 0.071],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `copa-montana` on V4.
pub const GGV4_COPA_MONTANA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.064, 1.093, 1.151, 1.221, 1.302, 1.388, 1.438, 1.657],
    brake_g: &[0.88, 1.033, 1.107, 1.146, 1.189, 1.237, 1.277, 1.347],
    accel_g: &[0.645, 0.507, 0.34, 0.198, 0.127, 0.023, -0.254, -0.385],
    compression_gain: 1.0,
    lock_road_deg: 230.0 / 14.4,
    wheelbase_m: 2.669,
};

/// `f1-2007` on V4.
pub const GGV4_F1_2007: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.747, 2.026, 2.35, 2.739, 3.184, 3.667, 4.222, 4.427],
    brake_g: &[1.69, 1.98, 2.31, 2.789, 3.224, 3.908, 4.365, 4.7],
    accel_g: &[1.031, 1.112, 1.043, 1.086, 0.78, 0.488, 0.13, -0.053],
    compression_gain: 1.0,
    lock_road_deg: 225.0 / 12.0,
    wheelbase_m: 3.131,
};

/// `f12026-car` on V4.
pub const GGV4_F12026_CAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.796, 2.059, 2.374, 2.818, 3.349, 3.96, 4.65, 5.13],
    brake_g: &[1.668, 1.947, 2.178, 2.51, 3.0, 3.569, 3.733, 3.852],
    accel_g: &[0.927, 1.275, 1.115, 0.862, 0.666, 0.453, 0.258, -0.019],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 12.6,
    wheelbase_m: 3.382,
};

/// `ferrari-488-gte` on V4.
pub const GGV4_FERRARI_488_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.621, 1.715, 1.802, 1.917, 2.07, 2.253, 2.453, 2.544],
    brake_g: &[1.204, 1.401, 1.517, 1.832, 2.038, 2.246, 2.324, 2.401],
    accel_g: &[0.99, 0.726, 0.594, 0.437, 0.305, 0.189, 0.079, -0.045],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.9,
    wheelbase_m: 2.7,
};

/// `ka100` on V4.
pub const GGV4_KA100: GgvTable = GgvTable {
    speeds_ms: &[5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
    lat_g: &[1.073, 1.403, 1.315, 1.212, 1.207, 1.21, 1.198, 1.171],
    brake_g: &[0.67, 0.67, 0.657, 0.671, 0.688, 0.704, 0.723, 0.749],
    accel_g: &[0.222, 0.21, 0.243, 0.276, 0.243, 0.19, 0.137, 0.094],
    compression_gain: 1.0,
    lock_road_deg: 70.0 / 2.41,
    wheelbase_m: 1.05,
};

/// `lc-gt3` on V4.
pub const GGV4_LC_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.615, 1.696, 1.809, 1.941, 2.087, 2.261, 2.432, 2.533],
    brake_g: &[1.314, 1.448, 1.56, 1.798, 1.995, 2.203, 2.273, 2.332],
    accel_g: &[0.803, 0.664, 0.476, 0.391, 0.267, 0.155, 0.049, -0.039],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.7,
};

/// `lc-lmdh` on V4.
pub const GGV4_LC_LMDH: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.572, 1.758, 1.916, 2.14, 2.411, 2.738, 3.119, 3.503],
    brake_g: &[1.378, 1.578, 1.721, 1.937, 2.225, 2.498, 2.788, 3.139],
    accel_g: &[0.802, 0.862, 0.842, 0.662, 0.498, 0.372, 0.233, 0.098],
    compression_gain: 1.0,
    lock_road_deg: 194.25 / 10.5,
    wheelbase_m: 3.148,
};

/// `lc25` on V4.
pub const GGV4_LC25: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.828, 2.184, 2.582, 3.117, 3.738, 4.411, 5.079, 5.596],
    brake_g: &[1.651, 2.014, 2.284, 2.66, 3.165, 3.678, 4.242, 4.838],
    accel_g: &[1.285, 1.423, 1.439, 1.205, 0.912, 0.647, 0.395, 0.142],
    compression_gain: 0.2,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.5684,
};

/// `lc26` on V4.
pub const GGV4_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.776, 2.085, 2.439, 2.913, 3.465, 4.046, 4.641, 5.028],
    brake_g: &[1.518, 1.876, 2.166, 2.507, 2.935, 3.442, 4.069, 4.438],
    accel_g: &[0.741, 0.931, 1.264, 1.141, 0.901, 0.639, 0.382, 0.076],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `liana` on V4.
pub const GGV4_LIANA: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.81, 0.802, 0.806, 0.814, 0.811, 0.809, 0.798, 0.804, 0.806],
    brake_g: &[0.835, 0.938, 0.969, 0.984, 1.006, 1.011, 1.032, 1.048, 1.062],
    accel_g: &[0.183, 0.247, 0.206, 0.152, 0.122, 0.079, 0.055, 0.019, -0.008],
    compression_gain: 1.0,
    lock_road_deg: 36.0,
    wheelbase_m: 2.46,
};

/// `ligier-jsp4` on V4.
pub const GGV4_LIGIER_JSP4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.313, 1.372, 1.424, 1.532, 1.684, 1.883, 1.923, 1.931],
    brake_g: &[1.42, 1.612, 1.732, 1.809, 1.869, 1.926, 2.001, 2.087],
    accel_g: &[0.88, 0.593, 0.404, 0.289, 0.145, 0.067, -0.029, -0.465],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 2.86,
};

/// `mtr-496r` on V4.
pub const GGV4_MTR_496R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.522, 1.62, 1.722, 1.894, 2.101, 2.334, 2.582, 2.77],
    brake_g: &[1.507, 1.661, 1.764, 2.062, 2.299, 2.719, 3.134, 3.453],
    accel_g: &[0.928, 0.91, 0.76, 0.561, 0.39, 0.229, 0.084, -0.03],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 14.0,
    wheelbase_m: 2.8,
};

/// `mx5-gt4` on V4.
pub const GGV4_MX5_GT4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.22, 1.2, 1.27, 1.292, 1.357, 1.421, 1.487, 1.721],
    brake_g: &[1.352, 1.509, 1.566, 1.631, 1.695, 1.756, 1.801, 1.872],
    accel_g: &[0.488, 0.498, 0.347, 0.252, 0.165, 0.077, -0.057, -0.348],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 15.3,
    wheelbase_m: 2.39,
};

/// `nissan-gtr-gt1` on V4.
pub const GGV4_NISSAN_GTR_GT1: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.352, 1.388, 1.43, 1.487, 1.56, 1.641, 1.726, 1.735],
    brake_g: &[1.482, 1.46, 1.571, 1.654, 1.682, 1.714, 1.761, 1.798],
    accel_g: &[0.928, 0.84, 0.644, 0.492, 0.391, 0.297, 0.007, -0.236],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 22.5,
    wheelbase_m: 2.59,
};

/// `nissan-r32-jtcc` on V4.
pub const GGV4_NISSAN_R32_JTCC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.111, 1.139, 1.147, 1.147, 1.147, 1.137, 1.125, 1.121],
    brake_g: &[0.973, 1.191, 1.265, 1.34, 1.372, 1.444, 1.466, 1.538],
    accel_g: &[0.725, 0.506, 0.317, 0.329, 0.211, 0.155, 0.04, -0.018],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 12.4,
    wheelbase_m: 2.62,
};

/// `nissan-r33-jgtc` on V4.
pub const GGV4_NISSAN_R33_JGTC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.346, 1.444, 1.59, 1.745, 1.925, 2.121, 2.297, 2.38],
    brake_g: &[1.236, 1.442, 1.484, 1.534, 1.581, 1.634, 1.691, 1.744],
    accel_g: &[0.517, 0.665, 0.35, 0.327, 0.231, 0.131, 0.022, -0.165],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 15.0,
    wheelbase_m: 2.72,
};

/// `oreca-07` on V4.
pub const GGV4_ORECA_07: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.395, 1.737, 1.945, 2.207, 2.51, 2.88, 3.286, 3.615],
    brake_g: &[1.46, 1.628, 1.884, 2.207, 2.573, 2.959, 3.114, 3.194],
    accel_g: &[0.874, 0.869, 0.63, 0.558, 0.401, 0.258, 0.122, -0.009],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 3.005,
};

/// `porsche-911-rsr` on V4.
pub const GGV4_PORSCHE_911_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.65, 1.737, 1.857, 1.996, 2.183, 2.407, 2.644, 2.729],
    brake_g: &[1.343, 1.424, 1.547, 1.821, 1.951, 2.177, 2.309, 2.459],
    accel_g: &[0.869, 0.494, 0.452, 0.356, 0.239, 0.142, 0.056, -0.293],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.5,
    wheelbase_m: 2.523,
};

/// `porsche-934-rsr` on V4.
pub const GGV4_PORSCHE_934_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.969, 1.02, 1.037, 1.029, 1.027, 1.021, 1.017, 1.026],
    brake_g: &[0.983, 1.019, 1.05, 1.103, 1.149, 1.203, 1.264, 1.324],
    accel_g: &[0.43, 0.461, 0.37, 0.156, 0.246, 0.167, 0.128, -0.005],
    compression_gain: 1.0,
    lock_road_deg: 540.0 / 16.9,
    wheelbase_m: 2.296,
};

/// `vanwall-680` on V4.
pub const GGV4_VANWALL_680: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.559, 1.676, 1.799, 1.943, 2.136, 2.332, 2.453, 2.538],
    brake_g: &[1.421, 1.656, 1.81, 2.06, 2.119, 2.166, 2.223, 2.288],
    accel_g: &[0.877, 0.938, 0.73, 0.578, 0.467, 0.355, 0.225, 0.103],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 13.0,
    wheelbase_m: 2.922,
};

/// `vw-scirocco-gtx` on V4.
pub const GGV4_VW_SCIROCCO_GTX: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.898, 0.906, 0.915, 0.921, 0.925, 0.931, 0.914, 0.924],
    brake_g: &[1.093, 1.137, 1.174, 1.178, 1.201, 1.22, 1.252, 1.293],
    accel_g: &[0.404, 0.278, 0.204, 0.146, 0.05, -0.277, -0.301, -0.328],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 14.0,
    wheelbase_m: 2.41,
};

/// `zonda-c12r` on V4.
pub const GGV4_ZONDA_C12R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.515, 1.585, 1.676, 1.781, 1.913, 2.078, 2.298, 2.49],
    brake_g: &[1.278, 1.438, 1.591, 1.691, 2.243, 2.502, 2.563, 2.614],
    accel_g: &[1.074, 0.994, 0.712, 0.529, 0.431, 0.278, 0.128, 0.055],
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
    ("amg-gt3", "c747c93f9f8b6a8f"),
    ("aston-vantage-gte", "0606f594441e22c7"),
    ("audi-r8-hit", "f1313914db739885"),
    ("bmw-m1-procar", "416de197a3e2adf0"),
    ("bmw-m6-gt3", "342fa30fb43562f6"),
    ("cat04", "7a57a8ecfce27e55"),
    ("chaparral-2d", "d2ea35db09f538b8"),
    ("chaparral-2d-67", "c57777c2f5021cde"),
    ("copa-montana", "8569176efefc4f1b"),
    ("f1-2007", "ff0de8d60ef0d243"),
    ("f12026-car", "88ae943b6a6548d1"),
    ("ferrari-488-gte", "ba6485641f2490de"),
    ("ka100", "2b7dec7386bb499d"),
    ("lc-gt3", "c8dbcc7e42e3a819"),
    ("lc-lmdh", "e50bdc547198a60b"),
    ("lc25", "c927cfd4127aaab2"),
    ("lc26", "da741f4fb4ab3274"),
    ("liana", "156e9fd72a6348e4"),
    ("ligier-jsp4", "63132838264d3aa3"),
    ("mtr-496r", "6cfacdcbeaae500d"),
    ("mx5-gt4", "fd684fdccf19e288"),
    ("nissan-gtr-gt1", "964fe4173f099592"),
    ("nissan-r32-jtcc", "cde0063020c0567e"),
    ("nissan-r33-jgtc", "1c728373046d76c6"),
    ("oreca-07", "e9b1c1c1e4a7334f"),
    ("porsche-911-rsr", "05950a8c544eb2d0"),
    ("porsche-934-rsr", "9f6be1aa6ff60c6b"),
    ("vanwall-680", "6dca9011b8dd782b"),
    ("vw-scirocco-gtx", "ceddb6a8fe1ee655"),
    ("zonda-c12r", "c42b5f19b71433b2"),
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
        "f1-2007" => &GGV4_F1_2007,
        "f12026-car" => &GGV4_F12026_CAR,
        "ferrari-488-gte" => &GGV4_FERRARI_488_GTE,
        "ka100" => &GGV4_KA100,
        "lc-gt3" => &GGV4_LC_GT3,
        "lc-lmdh" => &GGV4_LC_LMDH,
        "lc25" => &GGV4_LC25,
        "lc26" => &GGV4_LC26,
        "liana" => &GGV4_LIANA,
        "ligier-jsp4" => &GGV4_LIGIER_JSP4,
        "mtr-496r" => &GGV4_MTR_496R,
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
