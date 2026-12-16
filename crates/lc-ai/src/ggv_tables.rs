//! The g-g-v tables of every car the TS field plans with (`GGV_TABLES` of `ggv.ts`, measured on each car's own V3
//! physics with `scripts/ai/measure-ggv.ts`: warm tyres, half fuel, default setup), by model id. Ported number for
//! number; a car not listed plans on the `f12026-car` table, as in TS. The V4 cars run their own calibration
//! ([`crate::v4_calibration`]), which these tables predate: the driver's `gripScale` covers the difference until the
//! tables are measured again on V4.

// Measured values: one happens to sit near 1/π
#![allow(clippy::approx_constant)]

use crate::planner::GgvTable;

/// `GGV_TABLES['f12026-car']`.
pub const GGV_F12026_CAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.817, 2.101, 2.41, 2.878, 3.447, 4.1, 4.831, 5.355],
    brake_g: &[2.002, 2.237, 2.499, 2.856, 3.279, 3.652, 3.818, 3.933],
    accel_g: &[1.252, 1.327, 1.228, 1.009, 0.761, 0.506, 0.305, 0.015],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 12.6,
    wheelbase_m: 3.382,
};

/// `GGV_TABLES['amg-gt3']`.
pub const GGV_AMG_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.63, 1.711, 1.803, 1.937, 2.083, 2.247, 2.408, 2.487],
    brake_g: &[1.68, 1.757, 1.86, 1.985, 2.129, 2.266, 2.337, 2.411],
    accel_g: &[0.805, 0.718, 0.551, 0.403, 0.272, 0.157, 0.046, -0.397],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.65,
};

/// `GGV_TABLES['lc-gt3']`.
pub const GGV_LC_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.63, 1.71, 1.82, 1.96, 2.11, 2.29, 2.45, 2.53],
    brake_g: &[1.68, 1.76, 1.87, 1.99, 2.13, 2.26, 2.33, 2.41],
    accel_g: &[0.81, 0.71, 0.55, 0.4, 0.27, 0.16, 0.04, -0.4],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 12.6,
    wheelbase_m: 2.7,
};

/// `GGV_TABLES['bmw-m6-gt3']`.
pub const GGV_BMW_M6_GT3: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.366, 1.422, 1.498, 1.593, 1.697, 1.807, 1.918, 2.034],
    brake_g: &[1.539, 1.57, 1.643, 1.685, 1.735, 1.798, 1.869, 1.967],
    accel_g: &[0.845, 0.767, 0.561, 0.399, 0.263, 0.139, 0.02, -0.085],
    compression_gain: 1.0,
    lock_road_deg: 283.0 / 15.0,
    wheelbase_m: 2.9,
};

/// `GGV_TABLES['mx5-gt4']`.
pub const GGV_MX5_GT4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.228, 1.24, 1.272, 1.32, 1.381, 1.446, 1.538, 1.798],
    brake_g: &[1.407, 1.538, 1.609, 1.683, 1.768, 1.833, 1.896, 1.98],
    accel_g: &[0.677, 0.561, 0.378, 0.281, 0.169, 0.077, -0.297, -0.378],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 15.3,
    wheelbase_m: 2.39,
};

/// `GGV_TABLES['aston-vantage-gte']`.
pub const GGV_ASTON_VANTAGE_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.549, 1.62, 1.701, 1.83, 1.98, 2.203, 2.351, 2.426],
    brake_g: &[1.665, 1.708, 1.806, 1.854, 1.903, 1.957, 2.017, 2.1],
    accel_g: &[0.756, 0.638, 0.457, 0.412, 0.283, 0.173, 0.051, -0.033],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 15.5,
    wheelbase_m: 2.72,
};

/// `GGV_TABLES['porsche-911-rsr']`.
pub const GGV_PORSCHE_911_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.519, 1.593, 1.67, 1.793, 1.949, 2.142, 2.351, 2.404],
    brake_g: &[1.087, 1.756, 1.799, 1.877, 1.92, 1.967, 2.021, 2.095],
    accel_g: &[0.877, 0.629, 0.498, 0.356, 0.236, 0.134, 0.051, -0.417],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.5,
    wheelbase_m: 2.523,
};

/// `GGV_TABLES['ferrari-488-gte']`.
pub const GGV_FERRARI_488_GTE: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.399, 1.467, 1.53, 1.618, 1.755, 1.917, 2.089, 2.175],
    brake_g: &[1.078, 1.448, 1.749, 1.792, 1.837, 1.896, 1.97, 2.062],
    accel_g: &[1.052, 0.755, 0.625, 0.458, 0.318, 0.195, 0.077, -0.427],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 11.9,
    wheelbase_m: 2.7,
};

/// `GGV_TABLES['nissan-gtr-gt1']`.
pub const GGV_NISSAN_GTR_GT1: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.373, 1.415, 1.453, 1.507, 1.585, 1.669, 1.794, 1.871],
    brake_g: &[1.115, 1.327, 1.396, 1.634, 1.735, 1.771, 1.817, 1.868],
    accel_g: &[1.003, 0.875, 0.661, 0.505, 0.403, 0.307, -0.167, -0.25],
    compression_gain: 1.0,
    lock_road_deg: 320.0 / 22.5,
    wheelbase_m: 2.59,
};

/// `GGV_TABLES['lc26']`.
pub const GGV_LC26: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.799, 2.11, 2.456, 2.931, 3.482, 4.069, 4.676, 5.118],
    brake_g: &[2.027, 2.201, 2.482, 2.941, 3.318, 3.755, 4.252, 4.645],
    accel_g: &[0.875, 1.107, 1.365, 1.211, 0.92, 0.647, 0.375, 0.109],
    compression_gain: 0.15,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.4,
};

/// `GGV_TABLES['lc25']`.
pub const GGV_LC25: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.83, 2.18, 2.58, 3.11, 3.74, 4.42, 5.13, 5.64],
    brake_g: &[2.08, 2.28, 2.6, 3.05, 3.61, 4.1, 4.6, 5.08],
    accel_g: &[1.29, 1.39, 1.43, 1.22, 0.92, 0.65, 0.4, 0.14],
    compression_gain: 0.2,
    lock_road_deg: 270.0 / 14.0,
    wheelbase_m: 3.5684,
};

/// `GGV_TABLES['liana']`.
pub const GGV_LIANA: GgvTable = GgvTable {
    speeds_ms: &[10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
    lat_g: &[0.84, 0.84, 0.83, 0.83, 0.83, 0.83, 0.82, 0.82, 0.82],
    brake_g: &[0.79, 0.85, 0.87, 0.88, 0.87, 0.92, 0.92, 0.94, 0.96],
    accel_g: &[0.37, 0.28, 0.24, 0.18, 0.15, 0.12, 0.08, 0.05, 0.02],
    compression_gain: 1.0,
    lock_road_deg: 36.0,
    wheelbase_m: 2.46,
};

/// `GGV_TABLES['mtr-496r']`.
pub const GGV_MTR_496R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.53, 1.62, 1.74, 1.9, 2.09, 2.29, 2.54, 2.78],
    brake_g: &[1.68, 1.88, 2.02, 2.23, 2.52, 2.88, 3.29, 3.63],
    accel_g: &[1.01, 0.98, 0.81, 0.64, 0.46, 0.29, 0.14, 0.0],
    compression_gain: 1.0,
    lock_road_deg: 240.0 / 14.0,
    wheelbase_m: 2.8,
};

/// `GGV_TABLES['zonda-c12r']`.
pub const GGV_ZONDA_C12R: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.53, 1.603, 1.695, 1.812, 1.951, 2.104, 2.31, 2.504],
    brake_g: &[1.43, 1.566, 1.77, 2.047, 2.336, 2.557, 2.627, 2.691],
    accel_g: &[1.083, 0.934, 0.728, 0.544, 0.438, 0.281, 0.127, 0.05],
    compression_gain: 1.0,
    lock_road_deg: 270.0 / 15.0,
    wheelbase_m: 2.8,
};

/// `GGV_TABLES['ligier-jsp4']`.
pub const GGV_LIGIER_JSP4: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.328, 1.384, 1.44, 1.551, 1.694, 1.936, 2.03, 2.092],
    brake_g: &[1.64, 1.728, 1.828, 1.891, 1.958, 2.021, 2.121, 2.228],
    accel_g: &[0.914, 0.604, 0.433, 0.275, 0.148, 0.064, -0.412, -0.521],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 2.86,
};

/// `GGV_TABLES['audi-r8-hit']`.
pub const GGV_AUDI_R8_HIT: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.303, 1.603, 1.811, 2.038, 2.289, 2.573, 2.864, 3.079],
    brake_g: &[1.639, 1.86, 2.071, 2.374, 2.57, 2.706, 2.821, 2.907],
    accel_g: &[1.105, 1.171, 0.936, 0.851, 0.637, 0.49, 0.311, 0.056],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 18.0,
    wheelbase_m: 2.65,
};

/// `GGV_TABLES['oreca-07']`.
pub const GGV_ORECA_07: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.411, 1.715, 1.829, 1.974, 2.153, 2.35, 2.558, 2.76],
    brake_g: &[1.265, 1.588, 1.79, 2.132, 2.246, 2.296, 2.354, 2.416],
    accel_g: &[0.903, 0.904, 0.661, 0.599, 0.397, 0.245, 0.187, 0.064],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 15.0,
    wheelbase_m: 3.005,
};

/// `GGV_TABLES['vanwall-680']`.
pub const GGV_VANWALL_680: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.577, 1.708, 1.833, 1.986, 2.176, 2.385, 2.524, 2.585],
    brake_g: &[1.227, 1.59, 1.723, 2.065, 2.198, 2.248, 2.309, 2.378],
    accel_g: &[0.998, 1.058, 0.752, 0.598, 0.481, 0.344, 0.228, 0.1],
    compression_gain: 1.0,
    lock_road_deg: 180.0 / 13.0,
    wheelbase_m: 2.922,
};

/// `GGV_TABLES['lc-lmdh']`.
pub const GGV_LC_LMDH: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.66, 1.87, 2.04, 2.27, 2.56, 2.91, 3.3, 3.65],
    brake_g: &[1.73, 1.83, 2.02, 2.25, 2.55, 2.86, 3.11, 3.36],
    accel_g: &[0.76, 0.97, 0.82, 0.66, 0.49, 0.35, 0.2, 0.05],
    compression_gain: 1.0,
    lock_road_deg: 194.25 / 10.5,
    wheelbase_m: 3.148,
};

/// `GGV_TABLES['nissan-r33-jgtc']`.
pub const GGV_NISSAN_R33_JGTC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.37, 1.46, 1.6, 1.77, 1.94, 2.14, 2.33, 2.49],
    brake_g: &[1.27, 1.48, 1.53, 1.58, 1.62, 1.68, 1.74, 1.81],
    accel_g: &[0.78, 0.69, 0.43, 0.34, 0.24, 0.13, 0.01, -0.36],
    compression_gain: 1.0,
    lock_road_deg: 250.0 / 15.0,
    wheelbase_m: 2.72,
};

/// `GGV_TABLES['nissan-r32-jtcc']`.
pub const GGV_NISSAN_R32_JTCC: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.14, 1.17, 1.18, 1.18, 1.17, 1.15, 1.15, 1.14],
    brake_g: &[1.2, 1.22, 1.3, 1.37, 1.41, 1.48, 1.51, 1.59],
    accel_g: &[0.79, 0.57, 0.52, 0.37, 0.24, 0.17, 0.05, -0.02],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 12.4,
    wheelbase_m: 2.62,
};

/// `GGV_TABLES['bmw-m1-procar']`.
pub const GGV_BMW_M1_PROCAR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.08, 1.09, 1.15, 1.18, 1.2, 1.21, 1.23, 1.24],
    brake_g: &[1.35, 1.47, 1.5, 1.54, 1.59, 1.65, 1.72, 1.79],
    accel_g: &[0.87, 0.64, 0.46, 0.42, 0.28, 0.21, 0.14, -0.28],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 16.0,
    wheelbase_m: 2.53,
};

/// `GGV_TABLES['vw-scirocco-gtx']`.
pub const GGV_VW_SCIROCCO_GTX: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.91, 0.93, 0.93, 0.93, 0.94, 0.93, 0.92, 0.92],
    brake_g: &[1.13, 1.16, 1.19, 1.2, 1.26, 1.29, 1.32, 1.36],
    accel_g: &[0.41, 0.29, 0.21, 0.11, 0.05, -0.28, -0.31, -0.34],
    compression_gain: 1.0,
    lock_road_deg: 450.0 / 14.0,
    wheelbase_m: 2.41,
};

/// `GGV_TABLES['chaparral-2d']`.
pub const GGV_CHAPARRAL_2D: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.9, 0.93, 0.94, 0.92, 0.9, 0.86, 0.82, 0.79],
    brake_g: &[1.17, 1.17, 1.18, 1.2, 1.22, 1.25, 1.29, 1.33],
    accel_g: &[0.59, 0.6, 0.57, 0.24, 0.25, 0.2, 0.12, -0.14],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `GGV_TABLES['chaparral-2d-67']`.
pub const GGV_CHAPARRAL_2D_67: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.94, 0.98, 0.99, 0.94, 0.94, 0.93, 0.89, 0.87],
    brake_g: &[1.16, 1.16, 1.18, 1.2, 1.22, 1.25, 1.29, 1.33],
    accel_g: &[0.65, 0.68, 0.62, 0.36, 0.35, 0.16, 0.15, 0.07],
    compression_gain: 1.0,
    lock_road_deg: 360.0 / 14.1,
    wheelbase_m: 2.311,
};

/// `GGV_TABLES['porsche-934-rsr']`.
pub const GGV_PORSCHE_934_RSR: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[0.99, 1.0, 1.01, 1.01, 1.0, 0.99, 0.99, 1.0],
    brake_g: &[1.1, 1.09, 1.11, 1.13, 1.16, 1.21, 1.26, 1.32],
    accel_g: &[0.47, 0.45, 0.44, 0.36, 0.28, 0.17, 0.13, -0.02],
    compression_gain: 1.0,
    lock_road_deg: 540.0 / 16.9,
    wheelbase_m: 2.296,
};

/// `GGV_TABLES['copa-montana']`.
pub const GGV_COPA_MONTANA: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.08, 1.1, 1.17, 1.24, 1.32, 1.4, 1.47, 1.77],
    brake_g: &[0.99, 1.09, 1.15, 1.19, 1.24, 1.28, 1.34, 1.43],
    accel_g: &[0.68, 0.49, 0.33, 0.21, 0.13, 0.02, -0.34, -0.41],
    compression_gain: 1.0,
    lock_road_deg: 230.0 / 14.4,
    wheelbase_m: 2.669,
};

/// `GGV_TABLES['f1-2007']`.
pub const GGV_F1_2007: GgvTable = GgvTable {
    speeds_ms: &[15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    lat_g: &[1.72, 1.91, 2.1, 2.34, 2.61, 2.9, 3.2, 3.51],
    brake_g: &[2.0, 2.13, 2.4, 2.76, 3.21, 3.72, 4.08, 4.27],
    accel_g: &[1.2, 1.28, 1.26, 1.02, 0.74, 0.49, 0.24, -0.01],
    compression_gain: 1.0,
    lock_road_deg: 225.0 / 12.0,
    wheelbase_m: 3.131,
};

/// `GGV_TABLES['ka100']`.
pub const GGV_KA100: GgvTable = GgvTable {
    speeds_ms: &[5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
    lat_g: &[1.14, 1.56, 1.61, 1.58, 1.58, 1.58, 1.57, 1.56],
    brake_g: &[0.78, 0.78, 0.75, 0.77, 0.79, 0.81, 0.84, 0.87],
    accel_g: &[0.26, 0.24, 0.28, 0.32, 0.29, 0.22, 0.16, 0.11],
    compression_gain: 1.0,
    lock_road_deg: 70.0 / 2.41,
    wheelbase_m: 1.05,
};

/// `GGV_TABLES['cat04']`.
pub const GGV_CAT04: GgvTable = GgvTable {
    speeds_ms: &[6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
    lat_g: &[0.69, 1.16, 1.27, 1.27, 1.29, 1.31, 1.32, 1.33, 1.35],
    brake_g: &[0.72, 0.85, 0.97, 1.42, 1.36, 1.49, 1.56, 1.6, 1.61],
    accel_g: &[0.66, 0.59, 0.64, 0.54, 0.38, 0.62, 0.43, 0.31, -0.01],
    compression_gain: 1.0,
    lock_road_deg: 100.0 / 5.04,
    wheelbase_m: 1.525,
};

/// The table of model `model_id` (`GGV_TABLES[id] ?? GGV_TABLES['f12026-car']`).
#[must_use]
pub fn ggv_table(model_id: &str) -> &'static GgvTable {
    match model_id {
        "f12026-car" => &GGV_F12026_CAR,
        "amg-gt3" => &GGV_AMG_GT3,
        "lc-gt3" => &GGV_LC_GT3,
        "bmw-m6-gt3" => &GGV_BMW_M6_GT3,
        "mx5-gt4" => &GGV_MX5_GT4,
        "aston-vantage-gte" => &GGV_ASTON_VANTAGE_GTE,
        "porsche-911-rsr" => &GGV_PORSCHE_911_RSR,
        "ferrari-488-gte" => &GGV_FERRARI_488_GTE,
        "nissan-gtr-gt1" => &GGV_NISSAN_GTR_GT1,
        "lc26" => &GGV_LC26,
        "lc25" => &GGV_LC25,
        "liana" => &GGV_LIANA,
        "mtr-496r" => &GGV_MTR_496R,
        "zonda-c12r" => &GGV_ZONDA_C12R,
        "ligier-jsp4" => &GGV_LIGIER_JSP4,
        "audi-r8-hit" => &GGV_AUDI_R8_HIT,
        "oreca-07" => &GGV_ORECA_07,
        "vanwall-680" => &GGV_VANWALL_680,
        "lc-lmdh" => &GGV_LC_LMDH,
        "nissan-r33-jgtc" => &GGV_NISSAN_R33_JGTC,
        "nissan-r32-jtcc" => &GGV_NISSAN_R32_JTCC,
        "bmw-m1-procar" => &GGV_BMW_M1_PROCAR,
        "vw-scirocco-gtx" => &GGV_VW_SCIROCCO_GTX,
        "chaparral-2d" => &GGV_CHAPARRAL_2D,
        "chaparral-2d-67" => &GGV_CHAPARRAL_2D_67,
        "porsche-934-rsr" => &GGV_PORSCHE_934_RSR,
        "copa-montana" => &GGV_COPA_MONTANA,
        "f1-2007" => &GGV_F1_2007,
        "ka100" => &GGV_KA100,
        "cat04" => &GGV_CAT04,
        _ => &GGV_F12026_CAR,
    }
}

/// Whether `model_id` has a table of its own.
#[must_use]
pub fn has_ggv_table(model_id: &str) -> bool {
    matches!(model_id, "f12026-car" | "amg-gt3" | "lc-gt3" | "bmw-m6-gt3" | "mx5-gt4" | "aston-vantage-gte" | "porsche-911-rsr" | "ferrari-488-gte" | "nissan-gtr-gt1" | "lc26" | "lc25" | "liana" | "mtr-496r" | "zonda-c12r" | "ligier-jsp4" | "audi-r8-hit" | "oreca-07" | "vanwall-680" | "lc-lmdh" | "nissan-r33-jgtc" | "nissan-r32-jtcc" | "bmw-m1-procar" | "vw-scirocco-gtx" | "chaparral-2d" | "chaparral-2d-67" | "porsche-934-rsr" | "copa-montana" | "f1-2007" | "ka100" | "cat04")
}
