//! The g-g-v tables of every fleet car on its V4 physics, as [`crate::ggv_tables`] holds V3's: measured with the
//! measurement `v4_ggv_tables` re-runs (a slow steer ramp holding each speed, the best 1 s of lateral acceleration;
//! full pedal with the AI driver's ABS, the deceleration from 0.15 s to 0.5 s; full throttle with its TC, the
//! acceleration over the next 0.5 s), on level ground with no wind, each car registered under its id so its V4
//! calibration is on. The full lock, the wheelbase and the compression gain are the V3 table's. A V4 car plans on
//! its table here ([`ggv_table_v4`]); a car with none plans on its V3 table. Measured 24 Dec 2026 on V4 revision 8, each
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
    // And one whose rear wheels are sprung on their own
    if let Some(spring_base) = car.v4_solid_rear_axle {
        h.update(format!("|solid rear axle {spring_base:?}").as_bytes());
    }
    h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// `amg-gt3` on V4, on the GT3 medium.
pub const GGV4_AMG_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.586, 1.664, 1.752, 1.87, 2.003, 2.159, 2.312, 2.404],
    brake_g: &[1.553, 1.633, 1.706, 1.817, 1.956, 2.131, 2.3, 2.387],
    accel_g: &[0.74, 0.639, 0.465, 0.366, 0.248, 0.145, 0.046, -0.051],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

/// `aston-vantage-gte` on V4, on the GT3 medium.
pub const GGV4_ASTON_VANTAGE_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.728, 1.843, 1.948, 2.083, 2.244, 2.446, 2.636, 2.747],
    brake_g: &[1.62, 1.722, 1.813, 1.919, 2.065, 2.236, 2.312, 2.401],
    accel_g: &[0.715, 0.611, 0.441, 0.381, 0.263, 0.162, 0.05, -0.025],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 15.5,
    wheelbase_m: 2.72,
};

/// `audi-r8-hit` on V4, on the prototype medium.
pub const GGV4_AUDI_R8_HIT: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.306, 1.519, 1.686, 1.903, 2.137, 2.397, 2.67, 2.891],
    brake_g: &[1.643, 1.784, 1.943, 2.167, 2.437, 2.568, 2.649, 2.74],
    accel_g: &[0.959, 1.008, 0.777, 0.776, 0.611, 0.478, 0.307, 0.065],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 18.0,
    wheelbase_m: 2.65,
};

/// `bmw-m1-procar` on V4, on the GT3 medium.
pub const GGV4_BMW_M1_PROCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.13, 1.134, 1.158, 1.193, 1.218, 1.239, 1.26, 1.273],
    brake_g: &[1.304, 1.427, 1.433, 1.473, 1.514, 1.574, 1.645, 1.713],
    accel_g: &[0.905, 0.662, 0.47, 0.425, 0.288, 0.104, 0.151, -0.044],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 16.0,
    wheelbase_m: 2.53,
};

/// `bmw-m6-gt3` on V4, on the GT3 hard.
pub const GGV4_BMW_M6_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.644, 1.714, 1.79, 1.886, 1.997, 2.129, 2.247, 2.358],
    brake_g: &[1.483, 1.6, 1.689, 1.806, 1.866, 1.925, 1.99, 2.081],
    accel_g: &[0.757, 0.7, 0.523, 0.381, 0.254, 0.137, 0.025, -0.073],
    compression_gain: 1.0,
    lock_road_deg: 283.0 / 15.0,
    wheelbase_m: 2.9,
};

/// `cat04` on V4, on the prototype soft.
pub const GGV4_CAT04: GgvTable = GgvTable {
    speeds_ms: &[6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
    lat_g: &[0.676, 1.144, 1.248, 1.282, 1.252, 1.274, 1.286, 1.296, 1.303],
    brake_g: &[0.709, 0.836, 0.934, 1.239, 1.229, 1.363, 1.402, 1.404, 1.496],
    accel_g: &[0.646, 0.578, 0.522, 0.498, 0.514, 0.44, 0.391, 0.335, 0.236],
    compression_gain: 1.0,
    lock_road_deg: 100.0 / 5.04,
    wheelbase_m: 1.525,
};

/// `chaparral-2d` on V4, on the GT3 medium.
pub const GGV4_CHAPARRAL_2D: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.921, 0.936, 0.938, 0.933, 0.924, 0.897, 0.862, 0.841],
    brake_g: &[1.1, 1.107, 1.119, 1.144, 1.167, 1.201, 1.239, 1.282],
    accel_g: &[0.522, 0.561, 0.585, 0.207, 0.287, 0.234, 0.15, -0.034],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `chaparral-2d-67` on V4, on the GT3 medium.
pub const GGV4_CHAPARRAL_2D_67: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.914, 0.914, 0.944, 0.937, 0.923, 0.896, 0.857, 0.822],
    brake_g: &[1.026, 1.063, 1.093, 1.126, 1.151, 1.185, 1.216, 1.262],
    accel_g: &[0.625, 0.653, 0.598, 0.297, 0.342, 0.116, 0.142, 0.07],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `copa-montana` on V4, on the GT3 hard.
pub const GGV4_COPA_MONTANA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.081, 1.11, 1.168, 1.241, 1.325, 1.421, 1.498, 1.61],
    brake_g: &[1.29, 1.356, 1.424, 1.509, 1.613, 1.735, 1.855, 1.996],
    accel_g: &[0.645, 0.459, 0.34, 0.197, 0.127, 0.024, -0.271, -0.378],
    compression_gain: 1.0,
    lock_road_deg: 230.0 / 14.4,
    wheelbase_m: 2.669,
};

/// `euronascar` on V4, on the GT3 hard.
pub const GGV4_EURONASCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.156, 1.2, 1.241, 1.262, 1.286, 1.304, 1.329, 1.346],
    brake_g: &[1.308, 1.366, 1.38, 1.408, 1.448, 1.499, 1.542, 1.603],
    accel_g: &[0.708, 0.381, 0.434, 0.311, 0.212, 0.138, -0.249, -0.305],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 2.75,
};

/// `f1-2007` on V4, on the Formula 1 super-soft.
pub const GGV4_F1_2007: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.779, 2.062, 2.39, 2.786, 3.234, 3.715, 4.266, 4.443],
    brake_g: &[1.793, 2.109, 2.57, 2.993, 3.605, 4.267, 4.665, 4.889],
    accel_g: &[1.134, 1.188, 1.045, 1.085, 0.777, 0.483, 0.124, -0.06],
    compression_gain: 1.0,
    lock_road_deg: 225.0 / 12.0,
    wheelbase_m: 3.131,
};

/// `f12026-car` on V4, on the Formula 1 soft.
pub const GGV4_F12026_CAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.788, 2.047, 2.361, 2.798, 3.323, 3.918, 4.593, 5.073],
    brake_g: &[1.944, 2.229, 2.501, 2.852, 3.325, 3.671, 3.847, 3.961],
    accel_g: &[0.996, 1.247, 1.129, 0.87, 0.676, 0.461, 0.265, -0.016],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 12.6,
    wheelbase_m: 3.382,
};

/// `ferrari-488-gte` on V4, on the GT3 hard.
pub const GGV4_FERRARI_488_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.672, 1.774, 1.869, 1.981, 2.121, 2.308, 2.514, 2.63],
    brake_g: &[1.549, 1.639, 1.746, 1.913, 2.12, 2.247, 2.325, 2.401],
    accel_g: &[0.986, 0.717, 0.594, 0.437, 0.305, 0.189, 0.079, -0.046],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.9,
    wheelbase_m: 2.7,
};

/// `fr35-2014` on V4, on the Formula 1 medium.
pub const GGV4_FR35_2014: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.523, 1.734, 2.028, 2.372, 2.775, 3.196, 3.576, 3.641],
    brake_g: &[1.47, 1.733, 1.935, 2.222, 2.629, 3.044, 3.46, 3.73],
    accel_g: &[0.822, 0.914, 0.86, 0.688, 0.507, 0.296, 0.1, -0.019],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 14.3,
    wheelbase_m: 3.125,
};

/// `ka100` on V4, on the kart slick.
pub const GGV4_KA100: GgvTable = GgvTable {
    speeds_ms: &[5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
    lat_g: &[1.064, 1.593, 1.623, 1.61, 1.595, 1.583, 1.575, 1.562],
    brake_g: &[0.734, 0.732, 0.739, 0.753, 0.77, 0.79, 0.807, 0.829],
    accel_g: &[0.265, 0.258, 0.296, 0.335, 0.323, 0.246, 0.188, 0.133],
    compression_gain: 1.0,
    lock_road_deg: 70.0 / 2.41,
    wheelbase_m: 1.05,
};

/// `lamborghini-diablo-se30-jota` on V4, on the road street tyre.
pub const GGV4_LAMBORGHINI_DIABLO_SE30_JOTA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.823, 0.827, 0.855, 0.894, 0.931, 0.982, 1.026, 1.031],
    brake_g: &[1.106, 1.12, 1.138, 1.069, 1.187, 1.194, 1.236, 1.247],
    accel_g: &[0.743, 0.614, 0.507, 0.364, 0.307, 0.214, 0.165, 0.074],
    compression_gain: 1.0,
    lock_road_deg: 576.0 / 23.49,
    wheelbase_m: 2.695,
};

/// `lc-gt3` on V4, on the GT3 medium.
pub const GGV4_LC_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.599, 1.679, 1.789, 1.919, 2.064, 2.236, 2.408, 2.509],
    brake_g: &[1.582, 1.665, 1.748, 1.863, 2.029, 2.196, 2.274, 2.332],
    accel_g: &[0.803, 0.663, 0.478, 0.391, 0.267, 0.155, 0.049, -0.039],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.7,
};

/// `lc-lmdh` on V4, on the prototype medium.
pub const GGV4_LC_LMDH: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.588, 1.765, 1.926, 2.119, 2.367, 2.684, 3.062, 3.488],
    brake_g: &[1.578, 1.778, 1.935, 2.162, 2.438, 2.739, 3.01, 3.279],
    accel_g: &[0.829, 0.865, 0.837, 0.661, 0.497, 0.371, 0.232, 0.097],
    compression_gain: 1.0,
    lock_road_deg: 194.25 / 10.5,
    wheelbase_m: 3.148,
};

/// `lc25` on V4, on the Formula 1 soft.
pub const GGV4_LC25: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.82, 2.171, 2.564, 3.098, 3.718, 4.383, 5.042, 5.569],
    brake_g: &[1.832, 2.198, 2.503, 2.883, 3.563, 4.148, 4.635, 5.091],
    accel_g: &[1.287, 1.427, 1.442, 1.204, 0.912, 0.647, 0.395, 0.143],
    compression_gain: 0.2,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.5684,
};

/// `lc26` on V4, on the Formula 1 soft.
pub const GGV4_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.766, 2.07, 2.421, 2.893, 3.435, 4.002, 4.586, 4.987],
    brake_g: &[1.811, 2.073, 2.404, 2.867, 3.285, 3.775, 4.282, 4.568],
    accel_g: &[0.741, 0.935, 1.267, 1.145, 0.901, 0.639, 0.382, 0.076],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `legends-car` on V4, on the GT3 hard.
pub const GGV4_LEGENDS_CAR: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.887, 0.986, 1.038, 1.053, 1.071, 1.08, 1.078, 1.087, 1.108],
    brake_g: &[1.127, 1.236, 1.288, 1.291, 1.31, 1.305, 1.328, 1.364, 1.387],
    accel_g: &[0.715, 0.608, 0.401, 0.41, 0.354, 0.263, 0.197, 0.131, 0.074],
    compression_gain: 1.0,
    lock_road_deg: 315.0 / 7.5,
    wheelbase_m: 1.853,
};

/// `liana` on V4, on the road street tyre.
pub const GGV4_LIANA: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.868, 0.859, 0.866, 0.878, 0.875, 0.875, 0.867, 0.868, 0.874],
    brake_g: &[0.814, 0.894, 0.923, 0.935, 0.961, 0.964, 0.989, 1.008, 1.018],
    accel_g: &[0.202, 0.24, 0.201, 0.148, 0.119, 0.077, 0.054, 0.019, -0.007],
    compression_gain: 1.0,
    lock_road_deg: 36.0,
    wheelbase_m: 2.46,
};

/// `ligier-jsp4` on V4, on the prototype hard.
pub const GGV4_LIGIER_JSP4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.324, 1.383, 1.435, 1.543, 1.708, 1.885, 1.919, 1.921],
    brake_g: &[1.579, 1.748, 1.852, 1.994, 2.159, 2.371, 2.524, 2.641],
    accel_g: &[0.919, 0.62, 0.42, 0.309, 0.175, 0.082, -0.028, -0.463],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 2.86,
};

/// `mclaren-mp4-13` on V4, on the Formula 1 soft.
pub const GGV4_MCLAREN_MP4_13: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.58, 1.788, 2.058, 2.361, 2.753, 3.247, 3.803, 4.439],
    brake_g: &[1.349, 1.71, 1.924, 2.227, 2.636, 3.136, 3.653, 4.182],
    accel_g: &[0.909, 1.032, 1.284, 1.032, 0.78, 0.628, 0.385, 0.138],
    compression_gain: 1.0,
    lock_road_deg: 200.0 / 13.6,
    wheelbase_m: 2.985,
};

/// `mtr-496r` on V4, on the prototype medium.
pub const GGV4_MTR_496R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.49, 1.587, 1.692, 1.834, 2.025, 2.246, 2.498, 2.702],
    brake_g: &[1.64, 1.788, 1.961, 2.177, 2.479, 2.807, 3.152, 3.445],
    accel_g: &[0.86, 0.929, 0.757, 0.557, 0.386, 0.224, 0.078, -0.033],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 14.0,
    wheelbase_m: 2.8,
};

/// `mx5-cup` on V4, on the GT3 hard.
pub const GGV4_MX5_CUP: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.084, 1.131, 1.145, 1.151, 1.156, 1.159, 1.159, 1.18],
    brake_g: &[1.332, 1.358, 1.382, 1.411, 1.458, 1.503, 1.569, 1.633],
    accel_g: &[0.38, 0.327, 0.221, 0.133, 0.035, -0.043, -0.109, -0.393],
    compression_gain: 1.0,
    lock_road_deg: 486.0 / 15.5,
    wheelbase_m: 2.31,
};

/// `mx5-gt4` on V4, on the GT3 hard.
pub const GGV4_MX5_GT4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.248, 1.234, 1.312, 1.334, 1.396, 1.458, 1.523, 1.771],
    brake_g: &[1.356, 1.483, 1.537, 1.6, 1.671, 1.751, 1.806, 1.876],
    accel_g: &[0.494, 0.498, 0.347, 0.252, 0.165, 0.077, -0.056, -0.348],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 15.3,
    wheelbase_m: 2.39,
};

/// `nissan-gtr-gt1` on V4, on the GT3 medium.
pub const GGV4_NISSAN_GTR_GT1: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.407, 1.455, 1.503, 1.566, 1.638, 1.725, 1.817, 1.82],
    brake_g: &[1.482, 1.526, 1.573, 1.649, 1.684, 1.714, 1.76, 1.796],
    accel_g: &[0.765, 0.837, 0.643, 0.492, 0.391, 0.298, 0.007, -0.235],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 22.5,
    wheelbase_m: 2.59,
};

/// `nissan-r32-jtcc` on V4, on the GT3 medium.
pub const GGV4_NISSAN_R32_JTCC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.177, 1.202, 1.208, 1.203, 1.202, 1.191, 1.18, 1.173],
    brake_g: &[1.24, 1.453, 1.494, 1.536, 1.599, 1.684, 1.777, 1.886],
    accel_g: &[0.745, 0.512, 0.399, 0.345, 0.215, 0.168, 0.044, -0.007],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 12.4,
    wheelbase_m: 2.62,
};

/// `nissan-r33-jgtc` on V4, on the GT3 medium.
pub const GGV4_NISSAN_R33_JGTC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.362, 1.451, 1.599, 1.763, 1.964, 2.189, 2.396, 2.497],
    brake_g: &[1.707, 1.818, 1.945, 2.104, 2.329, 2.568, 2.867, 3.071],
    accel_g: &[0.503, 0.664, 0.344, 0.325, 0.229, 0.13, 0.021, -0.17],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 15.0,
    wheelbase_m: 2.72,
};

/// `oreca-07` on V4, on the prototype medium.
pub const GGV4_ORECA_07: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.413, 1.843, 2.069, 2.335, 2.688, 3.075, 3.539, 3.85],
    brake_g: &[1.645, 1.86, 2.093, 2.404, 2.767, 3.025, 3.172, 3.258],
    accel_g: &[0.836, 0.828, 0.605, 0.528, 0.376, 0.236, 0.101, -0.027],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 3.005,
};

/// `porsche-911-rsr` on V4, on the GT3 medium.
pub const GGV4_PORSCHE_911_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.653, 1.745, 1.832, 1.958, 2.137, 2.357, 2.58, 2.666],
    brake_g: &[1.593, 1.672, 1.788, 1.923, 2.102, 2.268, 2.35, 2.427],
    accel_g: &[0.867, 0.491, 0.456, 0.355, 0.239, 0.141, 0.056, -0.292],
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
    brake_g: &[1.644, 1.794, 1.906, 2.045, 2.102, 2.159, 2.211, 2.277],
    accel_g: &[0.873, 0.969, 0.73, 0.578, 0.467, 0.355, 0.225, 0.104],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 13.0,
    wheelbase_m: 2.922,
};

/// `vw-scirocco-gtx` on V4, on the road street tyre.
pub const GGV4_VW_SCIROCCO_GTX: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.963, 0.968, 0.974, 0.962, 0.975, 0.996, 1.007, 1.007],
    brake_g: &[1.094, 1.111, 1.13, 1.124, 1.168, 1.25, 1.313, 1.394],
    accel_g: &[0.186, 0.172, 0.183, 0.108, 0.037, -0.065, -0.381, -0.434],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 14.0,
    wheelbase_m: 2.41,
};

/// `zonda-c12r` on V4, on the prototype soft.
pub const GGV4_ZONDA_C12R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.517, 1.594, 1.674, 1.754, 1.846, 1.933, 2.053, 2.147],
    brake_g: &[1.465, 1.645, 1.751, 1.858, 2.018, 2.204, 2.422, 2.645],
    accel_g: &[0.85, 0.672, 0.659, 0.487, 0.417, 0.268, 0.12, 0.047],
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
    ("amg-gt3", "13cb53463ee8a21d"),
    ("aston-vantage-gte", "f01b8938a131e4a3"),
    ("audi-r8-hit", "e58f50ef37381a4c"),
    ("bmw-m1-procar", "dd65128f2d8c76ae"),
    ("bmw-m6-gt3", "3c73ddb2d4b7f752"),
    ("cat04", "2a9d71c6afe8c1da"),
    ("chaparral-2d", "b47cf9f80f2a6ac7"),
    ("chaparral-2d-67", "1c447b0dccbed0bd"),
    ("copa-montana", "35e9d5eb61bbb836"),
    ("euronascar", "17484ce4c2a90cfe"),
    ("f1-2007", "4be55ebf612e86d6"),
    ("f12026-car", "21d98af34f851141"),
    ("ferrari-488-gte", "b6da05ed27b674a6"),
    ("fr35-2014", "b6d21581c3d36d13"),
    ("ka100", "1bfbedc4e1f36514"),
    ("lamborghini-diablo-se30-jota", "c0d6f3bee26cb83c"),
    ("lc-gt3", "91eff0131ea96b23"),
    ("lc-lmdh", "ec64fd3bc3ce048e"),
    ("lc25", "93ddf5a9b3cefbbf"),
    ("lc26", "7fac97b3909bea2f"),
    ("legends-car", "7f2aaffca84622fa"),
    ("liana", "4df0cf3db94a1b03"),
    ("ligier-jsp4", "667c2bee188a651e"),
    ("mclaren-mp4-13", "c7e0dc172bbf2935"),
    ("mtr-496r", "48fb04386908365c"),
    ("mx5-cup", "9c18108fbb1e73ec"),
    ("mx5-gt4", "0b719015010249cd"),
    ("nissan-gtr-gt1", "1a3cd02c14229888"),
    ("nissan-r32-jtcc", "084fc870d20e0001"),
    ("nissan-r33-jgtc", "c9ee12c9a2fc864c"),
    ("oreca-07", "0b7bf676a25c6498"),
    ("porsche-911-rsr", "05c50929926cddcb"),
    ("porsche-934-rsr", "7e859fe841dba18e"),
    ("vanwall-680", "7e616a410cc026ba"),
    ("vw-scirocco-gtx", "1bdae9dad92053b5"),
    ("zonda-c12r", "2b9962b4706e1dd4"),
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
