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
const MEASURE_VERSION: u32 = 2;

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
    lat_g: &[1.605, 1.683, 1.771, 1.889, 2.027, 2.184, 2.338, 2.429],
    brake_g: &[1.409, 1.655, 1.733, 1.847, 1.998, 2.176, 2.319, 2.401],
    accel_g: &[0.74, 0.643, 0.468, 0.366, 0.249, 0.145, 0.046, -0.051],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

/// `aston-vantage-gte` on V4.
pub const GGV4_ASTON_VANTAGE_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.681, 1.807, 1.918, 2.054, 2.215, 2.412, 2.597, 2.676],
    brake_g: &[1.439, 1.716, 1.83, 1.937, 2.079, 2.221, 2.299, 2.392],
    accel_g: &[0.716, 0.611, 0.441, 0.381, 0.263, 0.162, 0.05, -0.025],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 15.5,
    wheelbase_m: 2.72,
};

/// `audi-r8-hit` on V4.
pub const GGV4_AUDI_R8_HIT: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.295, 1.564, 1.773, 1.996, 2.243, 2.522, 2.804, 3.029],
    brake_g: &[1.61, 1.837, 1.944, 2.222, 2.493, 2.607, 2.703, 2.786],
    accel_g: &[0.962, 1.011, 0.775, 0.774, 0.612, 0.479, 0.306, 0.067],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 18.0,
    wheelbase_m: 2.65,
};

/// `bmw-m1-procar` on V4.
pub const GGV4_BMW_M1_PROCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.054, 1.063, 1.124, 1.157, 1.181, 1.198, 1.217, 1.23],
    brake_g: &[1.292, 1.419, 1.439, 1.478, 1.523, 1.575, 1.643, 1.703],
    accel_g: &[0.871, 0.633, 0.448, 0.404, 0.272, 0.137, 0.137, -0.045],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 16.0,
    wheelbase_m: 2.53,
};

/// `bmw-m6-gt3` on V4.
pub const GGV4_BMW_M6_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.591, 1.653, 1.734, 1.835, 1.947, 2.079, 2.197, 2.294],
    brake_g: &[1.415, 1.603, 1.682, 1.796, 1.869, 1.926, 1.992, 2.081],
    accel_g: &[0.757, 0.701, 0.523, 0.381, 0.254, 0.137, 0.026, -0.073],
    compression_gain: 1.0,
    lock_road_deg: 283.0 / 15.0,
    wheelbase_m: 2.9,
};

/// `cat04` on V4.
pub const GGV4_CAT04: GgvTable = GgvTable {
    speeds_ms: &[6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
    lat_g: &[0.683, 1.142, 1.243, 1.268, 1.244, 1.258, 1.272, 1.284, 1.296],
    brake_g: &[0.706, 0.829, 0.934, 1.378, 1.338, 1.454, 1.481, 1.482, 1.505],
    accel_g: &[0.618, 0.486, 0.541, 0.507, 0.397, 0.421, 0.377, 0.282, 0.021],
    compression_gain: 1.0,
    lock_road_deg: 100.0 / 5.04,
    wheelbase_m: 1.525,
};

/// `chaparral-2d` on V4.
pub const GGV4_CHAPARRAL_2D: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.88, 0.928, 0.932, 0.928, 0.913, 0.886, 0.85, 0.83],
    brake_g: &[1.101, 1.103, 1.114, 1.138, 1.162, 1.19, 1.226, 1.265],
    accel_g: &[0.579, 0.588, 0.546, 0.182, 0.248, 0.197, 0.116, -0.034],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `chaparral-2d-67` on V4.
pub const GGV4_CHAPARRAL_2D_67: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.915, 0.976, 0.987, 1.004, 0.992, 0.976, 0.947, 0.925],
    brake_g: &[1.031, 1.063, 1.095, 1.123, 1.145, 1.176, 1.207, 1.249],
    accel_g: &[0.602, 0.621, 0.595, 0.27, 0.343, 0.116, 0.142, 0.071],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `copa-montana` on V4.
pub const GGV4_COPA_MONTANA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.06, 1.09, 1.148, 1.218, 1.298, 1.386, 1.441, 1.665],
    brake_g: &[0.946, 1.059, 1.107, 1.146, 1.189, 1.233, 1.271, 1.348],
    accel_g: &[0.645, 0.507, 0.34, 0.198, 0.127, 0.024, -0.265, -0.378],
    compression_gain: 1.0,
    lock_road_deg: 230.0 / 14.4,
    wheelbase_m: 2.669,
};

/// `f1-2007` on V4.
pub const GGV4_F1_2007: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.751, 2.034, 2.359, 2.749, 3.192, 3.669, 4.22, 4.411],
    brake_g: &[1.712, 2.098, 2.549, 2.959, 3.581, 4.27, 4.682, 4.989],
    accel_g: &[1.124, 1.112, 1.043, 1.086, 0.78, 0.487, 0.128, -0.056],
    compression_gain: 1.0,
    lock_road_deg: 225.0 / 12.0,
    wheelbase_m: 3.131,
};

/// `f12026-car` on V4.
pub const GGV4_F12026_CAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.798, 2.063, 2.371, 2.812, 3.342, 3.945, 4.621, 5.095],
    brake_g: &[1.801, 2.246, 2.487, 2.829, 3.239, 3.569, 3.733, 3.851],
    accel_g: &[0.92, 1.275, 1.115, 0.862, 0.667, 0.455, 0.261, -0.016],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 12.6,
    wheelbase_m: 3.382,
};

/// `ferrari-488-gte` on V4.
pub const GGV4_FERRARI_488_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.63, 1.724, 1.812, 1.928, 2.086, 2.275, 2.48, 2.572],
    brake_g: &[1.401, 1.658, 1.76, 1.924, 2.128, 2.245, 2.325, 2.401],
    accel_g: &[0.99, 0.726, 0.594, 0.437, 0.305, 0.189, 0.078, -0.045],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.9,
    wheelbase_m: 2.7,
};

/// `ka100` on V4.
pub const GGV4_KA100: GgvTable = GgvTable {
    speeds_ms: &[5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
    lat_g: &[1.073, 1.401, 1.27, 1.208, 1.212, 1.215, 1.203, 1.2],
    brake_g: &[0.669, 0.67, 0.657, 0.671, 0.688, 0.704, 0.723, 0.749],
    accel_g: &[0.222, 0.21, 0.243, 0.276, 0.243, 0.19, 0.137, 0.094],
    compression_gain: 1.0,
    lock_road_deg: 70.0 / 2.41,
    wheelbase_m: 1.05,
};

/// `lc-gt3` on V4.
pub const GGV4_LC_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.618, 1.701, 1.811, 1.944, 2.092, 2.265, 2.437, 2.54],
    brake_g: &[1.493, 1.69, 1.773, 1.889, 2.061, 2.203, 2.273, 2.332],
    accel_g: &[0.803, 0.664, 0.476, 0.391, 0.267, 0.155, 0.049, -0.039],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.7,
};

/// `lc-lmdh` on V4.
pub const GGV4_LC_LMDH: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.573, 1.76, 1.917, 2.137, 2.409, 2.736, 3.116, 3.505],
    brake_g: &[1.479, 1.805, 1.957, 2.194, 2.475, 2.755, 2.978, 3.219],
    accel_g: &[0.802, 0.863, 0.842, 0.662, 0.498, 0.372, 0.233, 0.098],
    compression_gain: 1.0,
    lock_road_deg: 194.25 / 10.5,
    wheelbase_m: 3.148,
};

/// `lc25` on V4.
pub const GGV4_LC25: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.831, 2.188, 2.588, 3.11, 3.735, 4.407, 5.085, 5.61],
    brake_g: &[1.762, 2.218, 2.532, 2.852, 3.53, 4.065, 4.506, 4.987],
    accel_g: &[1.285, 1.423, 1.439, 1.205, 0.912, 0.647, 0.395, 0.143],
    compression_gain: 0.2,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.5684,
};

/// `lc26` on V4.
pub const GGV4_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.777, 2.088, 2.44, 2.912, 3.464, 4.049, 4.654, 5.054],
    brake_g: &[1.699, 2.133, 2.405, 2.82, 3.211, 3.65, 4.201, 4.5],
    accel_g: &[0.741, 0.931, 1.264, 1.141, 0.901, 0.639, 0.382, 0.076],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `liana` on V4.
pub const GGV4_LIANA: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.817, 0.811, 0.814, 0.822, 0.819, 0.817, 0.806, 0.812, 0.813],
    brake_g: &[0.848, 0.942, 0.97, 0.982, 1.005, 1.009, 1.031, 1.048, 1.062],
    accel_g: &[0.183, 0.247, 0.206, 0.152, 0.122, 0.079, 0.055, 0.019, -0.008],
    compression_gain: 1.0,
    lock_road_deg: 36.0,
    wheelbase_m: 2.46,
};

/// `ligier-jsp4` on V4.
pub const GGV4_LIGIER_JSP4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.311, 1.369, 1.423, 1.532, 1.694, 1.866, 1.906, 1.913],
    brake_g: &[1.532, 1.661, 1.748, 1.809, 1.869, 1.925, 2.003, 2.087],
    accel_g: &[0.88, 0.593, 0.404, 0.289, 0.145, 0.067, -0.029, -0.466],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 2.86,
};

/// `mtr-496r` on V4.
pub const GGV4_MTR_496R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.524, 1.622, 1.725, 1.896, 2.103, 2.338, 2.587, 2.777],
    brake_g: &[1.501, 1.863, 2.042, 2.289, 2.588, 2.93, 3.234, 3.472],
    accel_g: &[0.928, 0.91, 0.76, 0.561, 0.39, 0.229, 0.084, -0.029],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 14.0,
    wheelbase_m: 2.8,
};

/// `mx5-gt4` on V4.
pub const GGV4_MX5_GT4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.219, 1.199, 1.269, 1.291, 1.356, 1.42, 1.486, 1.722],
    brake_g: &[1.352, 1.508, 1.566, 1.628, 1.694, 1.757, 1.801, 1.872],
    accel_g: &[0.488, 0.498, 0.347, 0.252, 0.165, 0.077, -0.057, -0.348],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 15.3,
    wheelbase_m: 2.39,
};

/// `nissan-gtr-gt1` on V4.
pub const GGV4_NISSAN_GTR_GT1: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.355, 1.392, 1.435, 1.491, 1.562, 1.643, 1.728, 1.742],
    brake_g: &[1.491, 1.534, 1.596, 1.654, 1.683, 1.714, 1.761, 1.798],
    accel_g: &[0.919, 0.84, 0.644, 0.492, 0.391, 0.297, 0.007, -0.236],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 22.5,
    wheelbase_m: 2.59,
};

/// `nissan-r32-jtcc` on V4.
pub const GGV4_NISSAN_R32_JTCC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.111, 1.142, 1.152, 1.151, 1.152, 1.142, 1.131, 1.127],
    brake_g: &[0.973, 1.191, 1.264, 1.34, 1.372, 1.444, 1.466, 1.538],
    accel_g: &[0.725, 0.506, 0.317, 0.329, 0.211, 0.155, 0.04, -0.018],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 12.4,
    wheelbase_m: 2.62,
};

/// `nissan-r33-jgtc` on V4.
pub const GGV4_NISSAN_R33_JGTC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.348, 1.442, 1.591, 1.751, 1.924, 2.122, 2.302, 2.387],
    brake_g: &[1.236, 1.442, 1.484, 1.534, 1.581, 1.634, 1.691, 1.744],
    accel_g: &[0.517, 0.665, 0.35, 0.327, 0.231, 0.131, 0.022, -0.165],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 15.0,
    wheelbase_m: 2.72,
};

/// `oreca-07` on V4.
pub const GGV4_ORECA_07: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.396, 1.743, 1.949, 2.211, 2.515, 2.882, 3.287, 3.619],
    brake_g: &[1.536, 1.863, 2.097, 2.399, 2.748, 2.98, 3.115, 3.195],
    accel_g: &[0.874, 0.869, 0.631, 0.558, 0.401, 0.258, 0.122, -0.009],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 3.005,
};

/// `porsche-911-rsr` on V4.
pub const GGV4_PORSCHE_911_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.661, 1.752, 1.869, 2.012, 2.197, 2.421, 2.662, 2.749],
    brake_g: &[1.438, 1.696, 1.812, 1.945, 2.122, 2.267, 2.366, 2.449],
    accel_g: &[0.869, 0.494, 0.452, 0.356, 0.239, 0.142, 0.056, -0.293],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.5,
    wheelbase_m: 2.523,
};

/// `porsche-934-rsr` on V4.
pub const GGV4_PORSCHE_934_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.971, 1.022, 1.04, 1.031, 1.027, 1.017, 1.012, 1.022],
    brake_g: &[1.091, 1.081, 1.084, 1.129, 1.17, 1.206, 1.259, 1.314],
    accel_g: &[0.43, 0.461, 0.37, 0.157, 0.246, 0.167, 0.128, -0.005],
    compression_gain: 1.0,
    lock_road_deg: 540.0 / 16.9,
    wheelbase_m: 2.296,
};

/// `vanwall-680` on V4.
pub const GGV4_VANWALL_680: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.564, 1.682, 1.805, 1.949, 2.139, 2.326, 2.439, 2.522],
    brake_g: &[1.574, 1.8, 1.921, 2.06, 2.119, 2.166, 2.223, 2.288],
    accel_g: &[0.887, 0.938, 0.73, 0.578, 0.467, 0.355, 0.225, 0.104],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 13.0,
    wheelbase_m: 2.922,
};

/// `vw-scirocco-gtx` on V4.
pub const GGV4_VW_SCIROCCO_GTX: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.9, 0.913, 0.923, 0.931, 0.939, 0.948, 0.923, 0.933],
    brake_g: &[1.09, 1.149, 1.178, 1.184, 1.184, 1.209, 1.246, 1.289],
    accel_g: &[0.404, 0.278, 0.204, 0.145, 0.049, -0.277, -0.301, -0.329],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 14.0,
    wheelbase_m: 2.41,
};

/// `zonda-c12r` on V4.
pub const GGV4_ZONDA_C12R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.52, 1.589, 1.68, 1.785, 1.916, 2.081, 2.306, 2.501],
    brake_g: &[1.37, 1.495, 1.705, 1.99, 2.338, 2.507, 2.566, 2.623],
    accel_g: &[1.074, 0.994, 0.712, 0.53, 0.432, 0.278, 0.129, 0.053],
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
    ("amg-gt3", "6103bd955c7e89a2"),
    ("aston-vantage-gte", "f4cce8b9729889d4"),
    ("audi-r8-hit", "de600cc4f844aaaf"),
    ("bmw-m1-procar", "3d73f9c2bbaa0f3b"),
    ("bmw-m6-gt3", "b9552913d16fd1e4"),
    ("cat04", "31963655b3f46716"),
    ("chaparral-2d", "f4e913bdea0dd46b"),
    ("chaparral-2d-67", "d11e517167262d05"),
    ("copa-montana", "e6773d2aaa7469ab"),
    ("f1-2007", "c1e6b832e60d98a4"),
    ("f12026-car", "52528223fc5d8564"),
    ("ferrari-488-gte", "eb12c9473cec3fcb"),
    ("ka100", "1bf2903160337ebc"),
    ("lc-gt3", "2a84c0eaf9637137"),
    ("lc-lmdh", "2ba6a7524c8fed4a"),
    ("lc25", "521cbd2a240a0626"),
    ("lc26", "7c0e2d4d45fadbcd"),
    ("liana", "b63e946625ebe4f9"),
    ("ligier-jsp4", "2aa0d9503ad478e3"),
    ("mtr-496r", "c876f3afedb8002c"),
    ("mx5-gt4", "1d5eca07b5f1395c"),
    ("nissan-gtr-gt1", "0404c2a32c03b86d"),
    ("nissan-r32-jtcc", "844ea50995fb5379"),
    ("nissan-r33-jgtc", "6fc31c13bcdfefbd"),
    ("oreca-07", "87436e5a23683f5c"),
    ("porsche-911-rsr", "241c775e5e2420ba"),
    ("porsche-934-rsr", "6bca2c8b72a4d89f"),
    ("vanwall-680", "fe0a60cc5d5c5ef4"),
    ("vw-scirocco-gtx", "5b9b44956c77b0bb"),
    ("zonda-c12r", "4978cb356cea3edc"),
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
