//! The g-g-v tables of every fleet car on its V4 physics, as [`crate::ggv_tables`] holds V3's: measured with the
//! measurement `v4_ggv_tables` re-runs (a slow steer ramp holding each speed, the best 1 s of lateral acceleration;
//! full pedal with the AI driver's ABS, the deceleration from 0.15 s to 0.5 s; full throttle with its TC, the
//! acceleration over the next 0.5 s), on level ground with no wind, each car registered under its id so its V4
//! calibration is on. The full lock, the wheelbase and the compression gain are the V3 table's. A V4 car plans on
//! its table here ([`ggv_table_v4`]); a car with none plans on its V3 table. Measured 22 Dec 2026 on V4 revision 7, each
//! car on the tyre a race starts it on (`CarPhysicsConfig::v4_start_slot`), named above its table.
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

/// `amg-gt3` on V4, on the GT3 medium.
pub const GGV4_AMG_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.586, 1.664, 1.75, 1.869, 2.004, 2.162, 2.317, 2.41],
    brake_g: &[1.527, 1.63, 1.704, 1.813, 1.953, 2.131, 2.302, 2.389],
    accel_g: &[0.74, 0.639, 0.465, 0.366, 0.248, 0.145, 0.046, -0.051],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

/// `aston-vantage-gte` on V4, on the GT3 medium.
pub const GGV4_ASTON_VANTAGE_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.728, 1.843, 1.948, 2.083, 2.245, 2.447, 2.637, 2.749],
    brake_g: &[1.609, 1.721, 1.812, 1.917, 2.063, 2.236, 2.312, 2.401],
    accel_g: &[0.715, 0.611, 0.441, 0.381, 0.263, 0.162, 0.05, -0.025],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 15.5,
    wheelbase_m: 2.72,
};

/// `audi-r8-hit` on V4, on the prototype medium.
pub const GGV4_AUDI_R8_HIT: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.306, 1.519, 1.686, 1.903, 2.137, 2.397, 2.67, 2.891],
    brake_g: &[1.643, 1.784, 1.943, 2.168, 2.437, 2.568, 2.649, 2.74],
    accel_g: &[0.959, 1.008, 0.778, 0.776, 0.611, 0.478, 0.307, 0.065],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 18.0,
    wheelbase_m: 2.65,
};

/// `bmw-m1-procar` on V4, on the GT3 medium.
pub const GGV4_BMW_M1_PROCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.13, 1.134, 1.158, 1.193, 1.218, 1.239, 1.26, 1.273],
    brake_g: &[1.305, 1.427, 1.433, 1.473, 1.514, 1.574, 1.645, 1.713],
    accel_g: &[0.905, 0.662, 0.47, 0.425, 0.288, 0.104, 0.151, -0.044],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 16.0,
    wheelbase_m: 2.53,
};

/// `bmw-m6-gt3` on V4, on the GT3 hard.
pub const GGV4_BMW_M6_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.644, 1.712, 1.79, 1.886, 1.997, 2.13, 2.248, 2.359],
    brake_g: &[1.481, 1.6, 1.689, 1.806, 1.866, 1.925, 1.99, 2.081],
    accel_g: &[0.757, 0.7, 0.523, 0.381, 0.254, 0.137, 0.025, -0.073],
    compression_gain: 1.0,
    lock_road_deg: 283.0 / 15.0,
    wheelbase_m: 2.9,
};

/// `cat04` on V4, on the prototype soft.
pub const GGV4_CAT04: GgvTable = GgvTable {
    speeds_ms: &[6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
    lat_g: &[0.675, 1.141, 1.248, 1.282, 1.252, 1.274, 1.286, 1.296, 1.303],
    brake_g: &[0.707, 0.836, 0.934, 1.229, 1.229, 1.36, 1.4, 1.403, 1.496],
    accel_g: &[0.646, 0.578, 0.521, 0.498, 0.506, 0.44, 0.391, 0.335, 0.236],
    compression_gain: 1.0,
    lock_road_deg: 100.0 / 5.04,
    wheelbase_m: 1.525,
};

/// `chaparral-2d` on V4, on the GT3 medium.
pub const GGV4_CHAPARRAL_2D: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.921, 0.936, 0.938, 0.933, 0.924, 0.897, 0.862, 0.841],
    brake_g: &[1.1, 1.107, 1.119, 1.144, 1.167, 1.201, 1.239, 1.283],
    accel_g: &[0.522, 0.561, 0.585, 0.207, 0.287, 0.234, 0.15, -0.034],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `chaparral-2d-67` on V4, on the GT3 medium.
pub const GGV4_CHAPARRAL_2D_67: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.914, 0.914, 0.944, 0.937, 0.923, 0.896, 0.857, 0.822],
    brake_g: &[1.026, 1.063, 1.094, 1.126, 1.151, 1.185, 1.217, 1.262],
    accel_g: &[0.625, 0.653, 0.598, 0.297, 0.342, 0.116, 0.142, 0.07],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `copa-montana` on V4, on the GT3 hard.
pub const GGV4_COPA_MONTANA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.081, 1.11, 1.168, 1.241, 1.325, 1.421, 1.498, 1.72],
    brake_g: &[1.289, 1.356, 1.423, 1.508, 1.612, 1.741, 1.852, 1.992],
    accel_g: &[0.645, 0.459, 0.34, 0.197, 0.127, 0.024, -0.271, -0.378],
    compression_gain: 1.0,
    lock_road_deg: 230.0 / 14.4,
    wheelbase_m: 2.669,
};

/// `euronascar` on V4, on the GT3 hard.
pub const GGV4_EURONASCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.156, 1.2, 1.241, 1.261, 1.286, 1.304, 1.329, 1.346],
    brake_g: &[1.304, 1.366, 1.38, 1.408, 1.448, 1.499, 1.542, 1.603],
    accel_g: &[0.708, 0.376, 0.434, 0.311, 0.212, 0.138, -0.249, -0.305],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 2.75,
};

/// `f1-2007` on V4, on the Formula 1 super-soft.
pub const GGV4_F1_2007: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.779, 2.062, 2.39, 2.786, 3.234, 3.715, 4.266, 4.443],
    brake_g: &[1.797, 2.134, 2.567, 2.993, 3.605, 4.267, 4.665, 4.891],
    accel_g: &[1.077, 1.161, 1.036, 1.085, 0.777, 0.483, 0.124, -0.06],
    compression_gain: 1.0,
    lock_road_deg: 225.0 / 12.0,
    wheelbase_m: 3.131,
};

/// `f12026-car` on V4, on the Formula 1 soft.
pub const GGV4_F12026_CAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.786, 2.047, 2.36, 2.798, 3.324, 3.921, 4.595, 5.074],
    brake_g: &[1.907, 2.216, 2.5, 2.85, 3.327, 3.671, 3.847, 3.961],
    accel_g: &[0.899, 1.247, 1.129, 0.87, 0.676, 0.461, 0.265, -0.016],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 12.6,
    wheelbase_m: 3.382,
};

/// `ferrari-488-gte` on V4, on the GT3 hard.
pub const GGV4_FERRARI_488_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.672, 1.774, 1.869, 1.98, 2.121, 2.309, 2.515, 2.631],
    brake_g: &[1.554, 1.64, 1.746, 1.913, 2.12, 2.247, 2.325, 2.401],
    accel_g: &[0.986, 0.716, 0.594, 0.437, 0.305, 0.189, 0.079, -0.046],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.9,
    wheelbase_m: 2.7,
};

/// `fr35-2014` on V4, on the Formula 1 medium.
pub const GGV4_FR35_2014: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.523, 1.734, 2.028, 2.372, 2.775, 3.198, 3.576, 3.639],
    brake_g: &[1.509, 1.737, 1.945, 2.222, 2.634, 3.046, 3.46, 3.73],
    accel_g: &[0.822, 0.914, 0.86, 0.688, 0.507, 0.296, 0.1, -0.019],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.3,
    wheelbase_m: 3.125,
};

/// `ka100` on V4, on the kart slick.
pub const GGV4_KA100: GgvTable = GgvTable {
    speeds_ms: &[5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
    lat_g: &[1.014, 1.572, 1.564, 1.483, 1.434, 1.442, 1.448, 1.419],
    brake_g: &[0.734, 0.728, 0.739, 0.753, 0.77, 0.79, 0.807, 0.828],
    accel_g: &[0.265, 0.258, 0.296, 0.335, 0.323, 0.246, 0.188, 0.133],
    compression_gain: 1.0,
    lock_road_deg: 70.0 / 2.41,
    wheelbase_m: 1.05,
};

/// `lamborghini-diablo-se30-jota` on V4, on the road street tyre.
pub const GGV4_LAMBORGHINI_DIABLO_SE30_JOTA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.82, 0.824, 0.845, 0.878, 0.913, 0.955, 0.981, 0.999],
    brake_g: &[1.004, 1.106, 1.103, 1.018, 1.146, 1.149, 1.201, 1.217],
    accel_g: &[0.736, 0.617, 0.507, 0.364, 0.307, 0.214, 0.165, 0.074],
    compression_gain: 1.0,
    lock_road_deg: 576.0 / 23.49,
    wheelbase_m: 2.695,
};

/// `lc-gt3` on V4, on the GT3 medium.
pub const GGV4_LC_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.598, 1.679, 1.788, 1.918, 2.065, 2.239, 2.413, 2.515],
    brake_g: &[1.566, 1.665, 1.744, 1.857, 2.027, 2.196, 2.274, 2.332],
    accel_g: &[0.803, 0.663, 0.478, 0.391, 0.267, 0.155, 0.049, -0.039],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.7,
};

/// `lc-lmdh` on V4, on the prototype medium.
pub const GGV4_LC_LMDH: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.583, 1.764, 1.926, 2.119, 2.367, 2.685, 3.062, 3.488],
    brake_g: &[1.576, 1.777, 1.935, 2.161, 2.437, 2.743, 3.017, 3.28],
    accel_g: &[0.829, 0.879, 0.837, 0.661, 0.497, 0.371, 0.232, 0.097],
    compression_gain: 1.0,
    lock_road_deg: 194.25 / 10.5,
    wheelbase_m: 3.148,
};

/// `lc25` on V4, on the Formula 1 soft.
pub const GGV4_LC25: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.82, 2.171, 2.564, 3.098, 3.72, 4.389, 5.05, 5.571],
    brake_g: &[1.81, 2.148, 2.518, 2.885, 3.561, 4.151, 4.645, 5.096],
    accel_g: &[1.287, 1.427, 1.442, 1.204, 0.912, 0.647, 0.395, 0.143],
    compression_gain: 0.2,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.5684,
};

/// `lc26` on V4, on the Formula 1 soft.
pub const GGV4_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.766, 2.07, 2.421, 2.893, 3.437, 4.007, 4.594, 4.987],
    brake_g: &[1.761, 2.046, 2.401, 2.864, 3.288, 3.781, 4.285, 4.569],
    accel_g: &[0.741, 0.935, 1.267, 1.145, 0.901, 0.639, 0.382, 0.076],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `legends-car` on V4, on the GT3 hard.
pub const GGV4_LEGENDS_CAR: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[1.044, 1.114, 1.142, 1.145, 1.131, 1.123, 1.111, 1.097, 1.096],
    brake_g: &[1.127, 1.236, 1.288, 1.291, 1.31, 1.305, 1.328, 1.364, 1.387],
    accel_g: &[0.715, 0.608, 0.401, 0.41, 0.354, 0.263, 0.197, 0.131, 0.074],
    compression_gain: 1.0,
    lock_road_deg: 315.0 / 7.5,
    wheelbase_m: 1.853,
};

/// `liana` on V4, on the road street tyre.
pub const GGV4_LIANA: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.867, 0.859, 0.866, 0.878, 0.875, 0.875, 0.867, 0.868, 0.874],
    brake_g: &[0.815, 0.894, 0.923, 0.935, 0.961, 0.964, 0.989, 1.008, 1.018],
    accel_g: &[0.202, 0.24, 0.201, 0.148, 0.119, 0.077, 0.054, 0.019, -0.007],
    compression_gain: 1.0,
    lock_road_deg: 36.0,
    wheelbase_m: 2.46,
};

/// `ligier-jsp4` on V4, on the prototype hard.
pub const GGV4_LIGIER_JSP4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.324, 1.383, 1.435, 1.543, 1.708, 1.885, 1.919, 1.921],
    brake_g: &[1.572, 1.749, 1.852, 1.994, 2.158, 2.371, 2.524, 2.641],
    accel_g: &[0.919, 0.62, 0.42, 0.309, 0.175, 0.082, -0.028, -0.463],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 2.86,
};

/// `mclaren-mp4-13` on V4, on the Formula 1 soft.
pub const GGV4_MCLAREN_MP4_13: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.58, 1.788, 2.058, 2.361, 2.753, 3.247, 3.803, 4.439],
    brake_g: &[1.492, 1.724, 1.931, 2.223, 2.634, 3.136, 3.653, 4.182],
    accel_g: &[0.91, 1.032, 1.284, 1.032, 0.78, 0.628, 0.385, 0.138],
    compression_gain: 1.0,
    lock_road_deg: 200.0 / 13.6,
    wheelbase_m: 2.985,
};

/// `mtr-496r` on V4, on the prototype medium.
pub const GGV4_MTR_496R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.489, 1.586, 1.692, 1.834, 2.026, 2.248, 2.5, 2.702],
    brake_g: &[1.626, 1.783, 1.959, 2.175, 2.479, 2.809, 3.155, 3.445],
    accel_g: &[0.844, 0.896, 0.757, 0.557, 0.386, 0.224, 0.078, -0.033],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 14.0,
    wheelbase_m: 2.8,
};

/// `mx5-cup` on V4, on the GT3 hard.
pub const GGV4_MX5_CUP: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.075, 1.131, 1.142, 1.148, 1.154, 1.158, 1.158, 1.18],
    brake_g: &[1.256, 1.37, 1.391, 1.422, 1.464, 1.508, 1.572, 1.634],
    accel_g: &[0.38, 0.327, 0.221, 0.133, 0.035, -0.043, -0.109, -0.393],
    compression_gain: 1.0,
    lock_road_deg: 486.0 / 15.5,
    wheelbase_m: 2.31,
};

/// `mx5-gt4` on V4, on the GT3 hard.
pub const GGV4_MX5_GT4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.248, 1.234, 1.312, 1.334, 1.397, 1.459, 1.525, 1.772],
    brake_g: &[1.356, 1.483, 1.537, 1.6, 1.671, 1.751, 1.806, 1.876],
    accel_g: &[0.493, 0.498, 0.347, 0.252, 0.165, 0.077, -0.056, -0.348],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 15.3,
    wheelbase_m: 2.39,
};

/// `nissan-gtr-gt1` on V4, on the GT3 medium.
pub const GGV4_NISSAN_GTR_GT1: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.407, 1.455, 1.503, 1.566, 1.639, 1.727, 1.819, 1.821],
    brake_g: &[1.482, 1.526, 1.573, 1.649, 1.684, 1.714, 1.76, 1.796],
    accel_g: &[0.766, 0.837, 0.643, 0.492, 0.391, 0.298, 0.007, -0.235],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 22.5,
    wheelbase_m: 2.59,
};

/// `nissan-r32-jtcc` on V4, on the GT3 medium.
pub const GGV4_NISSAN_R32_JTCC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.177, 1.202, 1.208, 1.203, 1.202, 1.191, 1.181, 1.174],
    brake_g: &[1.252, 1.454, 1.494, 1.535, 1.599, 1.684, 1.776, 1.885],
    accel_g: &[0.745, 0.512, 0.399, 0.345, 0.215, 0.168, 0.044, -0.007],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 12.4,
    wheelbase_m: 2.62,
};

/// `nissan-r33-jgtc` on V4, on the GT3 medium.
pub const GGV4_NISSAN_R33_JGTC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.362, 1.451, 1.599, 1.763, 1.965, 2.191, 2.399, 2.502],
    brake_g: &[1.68, 1.812, 1.942, 2.104, 2.337, 2.583, 2.873, 3.071],
    accel_g: &[0.508, 0.664, 0.344, 0.325, 0.229, 0.13, 0.021, -0.17],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 15.0,
    wheelbase_m: 2.72,
};

/// `oreca-07` on V4, on the prototype medium.
pub const GGV4_ORECA_07: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.413, 1.843, 2.069, 2.335, 2.688, 3.075, 3.539, 3.85],
    brake_g: &[1.64, 1.86, 2.093, 2.404, 2.767, 3.025, 3.172, 3.258],
    accel_g: &[0.836, 0.828, 0.605, 0.528, 0.376, 0.236, 0.101, -0.027],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 3.005,
};

/// `porsche-911-rsr` on V4, on the GT3 medium.
pub const GGV4_PORSCHE_911_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.653, 1.745, 1.832, 1.959, 2.137, 2.358, 2.582, 2.669],
    brake_g: &[1.59, 1.673, 1.788, 1.923, 2.102, 2.268, 2.35, 2.427],
    accel_g: &[0.867, 0.553, 0.456, 0.355, 0.239, 0.141, 0.056, -0.292],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.5,
    wheelbase_m: 2.523,
};

/// `porsche-934-rsr` on V4, on the GT3 soft.
pub const GGV4_PORSCHE_934_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.924, 0.94, 0.951, 0.931, 0.917, 0.902, 0.887, 0.904],
    brake_g: &[1.075, 1.084, 1.081, 1.114, 1.156, 1.217, 1.256, 1.315],
    accel_g: &[0.42, 0.464, 0.362, 0.154, 0.24, 0.162, 0.124, -0.006],
    compression_gain: 1.0,
    lock_road_deg: 540.0 / 16.9,
    wheelbase_m: 2.296,
};

/// `vanwall-680` on V4, on the prototype medium.
pub const GGV4_VANWALL_680: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.578, 1.699, 1.825, 1.965, 2.138, 2.326, 2.444, 2.529],
    brake_g: &[1.635, 1.794, 1.906, 2.045, 2.102, 2.159, 2.211, 2.277],
    accel_g: &[0.873, 0.969, 0.73, 0.578, 0.467, 0.355, 0.225, 0.104],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 13.0,
    wheelbase_m: 2.922,
};

/// `vw-scirocco-gtx` on V4, on the road street tyre.
pub const GGV4_VW_SCIROCCO_GTX: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.96, 0.968, 0.973, 0.961, 0.975, 0.996, 1.007, 1.007],
    brake_g: &[1.095, 1.111, 1.13, 1.124, 1.168, 1.25, 1.313, 1.394],
    accel_g: &[0.186, 0.172, 0.183, 0.108, 0.037, -0.065, -0.381, -0.434],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 14.0,
    wheelbase_m: 2.41,
};

/// `zonda-c12r` on V4, on the prototype soft.
pub const GGV4_ZONDA_C12R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.525, 1.597, 1.661, 1.754, 1.846, 1.936, 2.053, 2.147],
    brake_g: &[1.478, 1.679, 1.771, 1.884, 2.036, 2.204, 2.42, 2.645],
    accel_g: &[0.85, 0.681, 0.659, 0.487, 0.417, 0.268, 0.12, 0.047],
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
    ("amg-gt3", "bd73e998e4f48cf8"),
    ("aston-vantage-gte", "a92e578b72194c27"),
    ("audi-r8-hit", "da3c05ffa3cd661b"),
    ("bmw-m1-procar", "3e1b76d339f774c3"),
    ("bmw-m6-gt3", "eab8eb0a3ea3d2dc"),
    ("cat04", "de5d5f96dbbbfc62"),
    ("chaparral-2d", "6b63fe3138b16bb9"),
    ("chaparral-2d-67", "947226a3e8091866"),
    ("copa-montana", "b7aa08bc61aad04f"),
    ("euronascar", "056d1e62308368f3"),
    ("f1-2007", "cf5220b6342750c2"),
    ("f12026-car", "bcf5aa51dd5c5301"),
    ("ferrari-488-gte", "58273fee92967087"),
    ("fr35-2014", "397577cb3795fde7"),
    ("ka100", "9c3d1e57cf865637"),
    ("lamborghini-diablo-se30-jota", "263074432a6ae419"),
    ("lc-gt3", "1bb4e06d61ccb56a"),
    ("lc-lmdh", "935f2aa6087d956a"),
    ("lc25", "2cfb8975cf1af729"),
    ("lc26", "841c1f85c710f2c7"),
    ("legends-car", "08fd89e666e54415"),
    ("liana", "52e338331301e545"),
    ("ligier-jsp4", "bdc7cf4277dbb186"),
    ("mclaren-mp4-13", "0358a793f4d6eb83"),
    ("mtr-496r", "f53ba1909e123ab5"),
    ("mx5-cup", "aef8ac45d6790b1b"),
    ("mx5-gt4", "250bf9a6095eb67b"),
    ("nissan-gtr-gt1", "170234040526bcfa"),
    ("nissan-r32-jtcc", "dfe9636f0b26ad37"),
    ("nissan-r33-jgtc", "8b45bdb553151e55"),
    ("oreca-07", "1c83457ae17b068a"),
    ("porsche-911-rsr", "c5db031e3ef838b4"),
    ("porsche-934-rsr", "b6b89f0bde3f204c"),
    ("vanwall-680", "554047e9e0d305e8"),
    ("vw-scirocco-gtx", "a1dd613cc7f02542"),
    ("zonda-c12r", "ada5e165abb61705"),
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
