/**
 * Formula Renault 3.5 (2014) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): 690 kg with its driver, a 3.4 L V8 behind the driver turning to 9500 rpm through a six-speed
 * sequential box worked by paddles, a ramp differential and rear-wheel drive.
 *
 * The numbers come from Virtua Simulazioni's Formula Renault 3.5 2014 (physics by David Dominguez), mapped onto this
 * model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes / setup /
 *               electronics); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * The mod is three cars, one per aerodynamic package (low, medium and high downforce); they share everything but the
 * wing flaps, the floor's drag and the low-downforce gearbox. Here they are one car: the packages are its aero presets
 * (`Fr35Sim.ts` `aeroPackagesDeg`), medium downforce as it loads, and the low-downforce gears are its second gear set.
 *
 * No hybrid, DRS, ABS or traction control: the data has none. Double wishbones at both ends; the front rides on one
 * heave spring and its anti-roll bar, the rear on corner springs. One dry tyre (Michelin RST3.5). Six aero elements:
 * the two flaps on their setup angles, the floor at each end, which works in ground effect, the body and wheels, which
 * lift, and the front flap's Gurney. 43.5 % of the weight on the front axle.
 *
 * The tyre data is the older kind (tyres.ini VERSION 3): its grip falls linearly with load, it rises to its peak fuller
 * (XMU) and it has no falloff past the peak; its thermal constants belong to another heat model, so the heat here is
 * this sim's own [est].
 *
 * Not carried: the tyres' growth of the peak slip angle with a soft tyre (PRESSURE_FLEX_GAIN), the elements' yaw zones
 * (ZONE_*, damage), the brakes' own heat model (this sim's), the AI's hints (ai.ini) and the damage data.
 */
import type { LutPoints } from '../lut';
import type {
  AeroData,
  CarPhysicsConfig,
  DamperSettingsUnits,
  PerformanceModeData,
  PerformanceModeName,
  PhysicsTyreCompound,
  SuspensionsData,
  TyreGeometry,
  TyresCompoundData,
  WingData,
} from '../f12026-car/F12026CarConfig';
import { deriveRainCompound } from '../f12026-car/F12026CarConfig';
import { modBodyHeightM, modCornerStops } from '../mod-suspension';
import { tcLevelsForPeak } from '../tc-levels';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/** Wheel torque curve (rpm → Nm) [spec power.lut]: 414 Nm at 7500 rpm, ≈ 381 kW (511 hp) at the wheels at 9250-9500 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 13.16],
  [500, 13.16],
  [1000, 57.34],
  [1500, 139.12],
  [2000, 192.7],
  [2500, 235],
  [3000, 277.3],
  [3250, 289.52],
  [3500, 297.98],
  [3750, 305.5],
  [4000, 310.2],
  [4250, 315.37],
  [4500, 317.25],
  [4750, 315.84],
  [5000, 312.644],
  [5250, 297.51],
  [5500, 334.922],
  [5750, 367.446],
  [6000, 378.35],
  [6250, 356.824],
  [6500, 358.892],
  [6750, 382.11],
  [7000, 402.132],
  [7250, 413.6],
  [7500, 413.694],
  [7750, 408.242],
  [8000, 404.67],
  [8250, 404.2],
  [8500, 406.55],
  [8750, 408.9],
  [9000, 403.072],
  [9250, 393.39],
  [9500, 383.426],
  [9750, 366.6],
  [10000, 338.4],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 415 kW (556 hp) at 9500 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

/** The idle [spec engine.ini MINIMUM] */
const IDLE_RPM = 2200;
/** The limiter [spec LIMITER] */
const LIMITER_RPM = 9500;

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at the idle through 100 Nm at 8000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [IDLE_RPM, 0],
    [8000, 100],
    [10_000, 134.48],
  ] as LutPoints,
  // Pedal → throttle, linear [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle butterflies and intake filling, as the 496R's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  idleRpm: IDLE_RPM,
  // Engine 0.05 + gearbox 0.01 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.06,
  // 60 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 60,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [10_000, 0],
];

/** No hybrid. The store holds 1 J only so the state-of-charge maths stays finite. */
const ERS = {
  torqueLut: NONE,
  coastLut: NONE,
  ERS_MAX_DEPLOY: 0,
  maxHarvestW: 0,
  ERS_MAX_CHARGE: 1,
  deployPerLapJ: 0,
  harvestPerLapJ: 0,
  deployEfficiency: 1,
  harvestEfficiency: 1,
  liftThrottle: 0,
  topGearLiftHarvestW: 0,
};

const mode = (performance_mode_name: PerformanceModeName): PerformanceModeData => ({
  performance_mode_name,
  deployFraction: 0,
  deployVsSpeed: [
    [0, 0],
    [400, 0],
  ],
  socFloor: 0,
  brakeHarvestScale: 0,
  liftHarvestScale: 0,
  topGearClipHarvestW: 0,
  partThrottleHarvestW: 0,
  coastTorqueScale: 1,
  ebbOffset: 0,
});

/** The six ratios of the medium- and high-downforce cars and of the low-downforce one [spec drivetrain.ini GEAR_1..6] */
const RATIOS = [2.833, 2.2, 1.778, 1.474, 1.273, 1.13];
const LOW_DRAG_RATIOS = [2.833, 2.125, 1.706, 1.429, 1.2, 1.04];
/** [spec GEAR_R] */
const REVERSE = 4;
/** [spec FINAL] */
const FINAL = 3.5;

const GEAR_SETS = [
  { label: 'MDF/HDF', ratios: RATIOS, reverse: REVERSE, finalDrive: FINAL },
  { label: 'LDF', ratios: LOW_DRAG_RATIOS, reverse: REVERSE, finalDrive: FINAL },
];

/**
 * Six-speed sequential on a 3.5 final drive [spec drivetrain.ini]: at the 9500 rpm limiter ≈ 118 / 152 / 189 / 228 /
 * 264 / 297 km/h on the rear tyres' 0.3278 m radius, 323 in sixth on the low-downforce gears. Up: 35 ms between gears
 * with the spark cut for 70 ms, the clutch left in [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME, UPSHIFT_PROFILE NONE]. Down:
 * 45 ms between gears; the clutch works on the change (USE_ON_CHANGES 1), let out from 50 ms and home by 140 [spec
 * CHANGE_DN_TIME, DOWNSHIFT_PROFILE], with the control unit's blip, 70 % of throttle risen from 10 to 40 ms [spec
 * AUTOBLIP]. No down-shift protection in the data: a gear lands as far over the limiter as the engine survives, to its
 * damage threshold [spec engine.ini DAMAGE RPM_THRESHOLD 9880]
 */
const GEARBOX = {
  ratios: [...RATIOS],
  reverse: REVERSE,
  finalDrive: FINAL,
  // The longer of the change and the cut [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
  shiftTimeS: 0.07,
  downshiftTimeS: 0.045,
  // As the 496R's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.035,
  upshiftCutS: 0.07,
  downshift: {
    neutralS: 0.045,
    clutchReleaseS: 0.05,
    clutchHomeS: 0.14,
    blip: { level: 0.7, riseS: 0.03 },
    overRevRpm: 9880 - LIMITER_RPM,
  },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    // Up at the data's auto box's 9405 rpm, down at its AI's 6000 [spec drivetrain.ini AUTO_SHIFTER UP, ai.ini DOWN]
    upshift_rpm: 9405,
    downshift_rpm: 6000,
    // Into a braking zone the auto box clicks down once the lower gear lands under this [est]
    brake_downshift_rpm: 8800,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 690;
const WHEELBASE = 3.125;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.435;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 25.5;
const REAR_HUB_KG = 30;
/** Sprung load on a front / rear corner at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** A corner's whole static load, its hub's weight on the tyre too (N) [derived]: the tyres' reference loads */
const FRONT_FZ0 = Math.round(FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81);
const REAR_FZ0 = Math.round(REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81);
/**
 * Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC: 17 psi front, 16 rear] and its gain per psi
 * [spec PRESSURE_SPRING_GAIN]; the rates at the 23 psi ideal they run at hot [derived]
 */
const FRONT_STATIC_PSI = 17;
const REAR_STATIC_PSI = 16;
const IDEAL_PSI = 23;
const FRONT_TYRE_RATE = 306_000;
const FRONT_TYRE_RATE_PER_PSI = 18_000;
const REAR_TYRE_RATE = 352_000;
const REAR_TYRE_RATE_PER_PSI = 22_000;
const HOT_FRONT_TYRE_RATE = FRONT_TYRE_RATE + FRONT_TYRE_RATE_PER_PSI * (IDEAL_PSI - FRONT_STATIC_PSI);
const HOT_REAR_TYRE_RATE = REAR_TYRE_RATE + REAR_TYRE_RATE_PER_PSI * (IDEAL_PSI - REAR_STATIC_PSI);
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts, on the heave spring alone, sit 2.3 mm below the design position and
 * the rears 8.3 mm, so the stops are these far from static [spec SPRING_RATE, ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP /
 * DN; derived]
 */
const FRONT_HEAVE_RATE = 321_000;
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 0,
  rodLength: 0,
  packerRange: 0.029,
  bumpStopUp: 0.023,
  bumpStopDn: 0.012,
  heave: { springRate: FRONT_HEAVE_RATE, rodLength: 0.01, packerRange: 0.029, bumpStopUp: 0.023 },
});
const REAR_SPRING_RATE = 185_000;
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING_RATE,
  rodLength: 0.017,
  packerRange: 0.049,
  bumpStopUp: 0.032,
  bumpStopDn: 0.017,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear, on the mod's rates [spec suspensions.ini]. The front has no corner springs: a 321 kN/m
 * heave spring carries it, its anti-roll bar holds it in roll, its packers come 21 mm up (the heave spring's) and 31 mm
 * (each corner's), its bump stops 25 mm; the rear rides on 185 kN/m springs, packers and bump stops 40 mm up. Hardpoints
 * are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre heights are what the
 * kinematic solver gives on them at static [derived]: −3.7 °/m at the front, its roll centre 6 mm below the ground,
 * −22.5 °/m at the rear, its roll centre 30 mm up
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -3.6,
    camberGainKinematic: -3.73,
    // [spec SPRING_RATE 0] The corners can't settle on a spring of nothing: a hundredth of the heave rate [derived]
    springs: { wheel_rate: FRONT_HEAVE_RATE / 100, helper_rate: 0, helper_range: 0 },
    // [spec HEAVE_FRONT]
    heave: { rate: FRONT_HEAVE_RATE, gap: 0, packerGap: mm(FRONT_STOPS.heavePackerGapM), packerRate: 150_000 },
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 150_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.packerGapM), rate: 150_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: -0.0058,
    // [spec ARB FRONT]
    arb: 150_000,
    // As the MP4-13's [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.6437, 0.0556, 0.112],
      [0.6062, 0.0554, -0.2965],
      [0.7807, -0.1473, 0.267],
      [0.7837, -0.1329, -0.37],
      [0.1077, 0.0736, -0.0377],
      [0.0741, -0.1267, -0.0111],
      [0.6287, 0.0591, 0.17],
      [0.0782, 0.0751, 0.0573],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -2.7,
    camberGainKinematic: -22.47,
    // [spec SPRING_RATE]
    springs: { wheel_rate: REAR_SPRING_RATE, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The packers and the bump stops meet the same 40 mm up [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 180_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 180_000 } },
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.0303,
    // [spec ARB REAR]
    arb: 2500,
    // As the MP4-13's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.59623, 0.04178, 0.35553],
      [0.61876, 0.0266, -0.15523],
      [0.62474, -0.14101, 0.35541],
      [0.63475, -0.15623, -0.15718],
      [0.16626, 0.0892, 0.07583],
      [0.08833, -0.1315, 0.02859],
      [0.61876, 0.0266, -0.15523],
      [0.16592, 0.0837, -0.09633],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND; HEAVE_FRONT's on the heave element]
      base: damper(4500, 4500, 4500, 4500),
      heave: damper(12_333, 1133, 18_600, 2733),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      // [spec DAMP_FAST_BUMPTHRESHOLD, DAMP_FAST_REBOUNDTHRESHOLD]
      fastThresholdMs: 0.04,
      fastReboundThresholdMs: 0.045,
      heaveFastThresholdMs: 0.04,
      heaveFastReboundThresholdMs: 0.045,
    },
    rear: {
      base: damper(8120, 5933, 13_000, 5400),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.06,
      fastReboundThresholdMs: 0.055,
    },
  },
};

/** Tyre radii [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.3174;
const REAR_RADIUS = 0.3278;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * 17.4 mm above the CG at the front, 27.8 mm at the rear, plus the static offset): 0.299 m at the front, 0.305 m at the
 * rear, so the CG, 43.5 % of the weight forward, rides 0.302 m up [spec BASEY, RADIUS; derived].
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_FRONT_TYRE_RATE, 0.0174, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_REAR_TYRE_RATE, 0.0278, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
/**
 * The floor plane this model reads the ride at, both axles: midway between the data's ride-height pickups, 0.277 m
 * (front) and 0.262 m (rear) below the CG's level [spec car.ini RIDE]. One plane, so the body's pitch at rest is the
 * suspension's alone; the pickups themselves sit 22 / 43 mm off the ground at rest, the plane 29 / 35 mm
 */
const FLOOR_Y = -0.2695;
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FLOOR_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + FLOOR_Y).toFixed(4));
/** The axles' distance from the CG (m) [spec WHEELBASE, CG_LOCATION] */
const FRONT_AXLE_Z = WHEELBASE * (1 - FRONT_WEIGHT);
const REAR_AXLE_Z = -WHEELBASE * FRONT_WEIGHT;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the CL_* / CD_* tables]: each element CHORD 1 × SPAN 1 m, its POSITION and ANGLE, its CL_GAIN and
// CD_GAIN folded into its tables
// ---------------------------------------------------------------------------

/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(5)), v]);
/** A table with `add` on every value */
const offsetY = (lut: LutPoints, add: number): LutPoints => lut.map(([x, v]) => [x, Number((v + add).toFixed(5))]);
/**
 * An element's ground-height table against the ride height this model reads it at: the element's own height is the
 * floor plane at its POSITION (that plane tilts with the rake) plus its height above that plane [spec POSITION,
 * derived], so its table moves by the difference at rest. `ref`: the axle whose ride height it reads
 */
const atOwnHeight = (lut: LutPoints, y: number, z: number, ref: 'front' | 'rear'): LutPoints => {
  const slope = (REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE;
  const own = y - FLOOR_Y - slope * (z - (ref === 'front' ? FRONT_AXLE_Z : REAR_AXLE_Z));
  return shiftX(lut, -own);
};
const ONE: LutPoints = [
  [0, 1],
  [1, 1],
];

/**
 * The front flap's tables across the three packages [spec CL_LDF / MDF / HDF Front flap_AOA.lut, CD_*]: each package's
 * own rows around its angle (low 6°, medium 14°, high 28°), so the presets read their own flap
 */
const FRONT_FLAP_CL: LutPoints = [
  // Low downforce
  [0, 0.9972],
  [2, 1.03057],
  [4, 1.06684],
  [6, 1.106],
  [8, 1.14806],
  [10, 1.19302],
  // Medium
  [12, 1.31492],
  [14, 1.338],
  [16, 1.36194],
  [18, 1.38672],
  [20, 1.41236],
  // High
  [22, 1.41438],
  [24, 1.44832],
  [26, 1.48219],
  [28, 1.516],
  [30, 1.54974],
  [32, 1.58341],
  [34, 1.61701],
];
const FRONT_FLAP_CD: LutPoints = [
  [0, -0.00411],
  [6, -0.004],
  [10, -0.00396],
  [12, 0.00483],
  [14, 0.00484],
  [20, 0.00507],
  [22, 0.01121],
  [28, 0.012],
  [34, 0.01315],
];

/** Front flap [spec WING_0]: 2.525 m ahead of the CG, 0.133 m below it, on 14° medium (the setup's 1–32) */
const FRONT_WING: WingData = {
  name: 'FRONT_WING',
  area: 1,
  positionZ: 2.525,
  angleDeg: 14,
  heightRef: 'front',
  lutAOA_CL: FRONT_FLAP_CL,
  lutAOA_CD: FRONT_FLAP_CD,
  // [spec CL_*Front flap_GH.lut: 1 throughout]
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  dragY: -0.133,
};

/**
 * The floors' drag changes with the package too (the floor tables' CD_GAIN and ride-height rows): at rest the
 * low-downforce car's two floors drag 0.172 m² less than the medium's and the high-downforce car's 0.129 more [spec
 * CD_Diff F / R_GH.lut, CD_GAIN; derived]. The rear flap's drag carries the difference, on each package's own rows
 */
const LOW_DRAG_FLOORS = -0.172;
const HIGH_DRAG_FLOORS = 0.129;

/** The rear flap's lift [spec CL_LDF / MDF / HDF Rear flap_AOA.lut]: each package's rows (11°, 31°, 57°) */
const REAR_FLAP_CL: LutPoints = [
  [10, 0.97382],
  [11, 1.03],
  [12, 1.08547],
  [13, 1.14022],
  [14, 1.19425],
  [15, 1.24756],
  [16, 1.30016],
  [28, 1.19296],
  [29, 1.22212],
  [30, 1.25081],
  [31, 1.279],
  [32, 1.30671],
  [33, 1.33393],
  [34, 1.36067],
  [52, 1.35225],
  [53, 1.37091],
  [54, 1.38692],
  [55, 1.40027],
  [56, 1.41097],
  [57, 1.419],
  [58, 1.42438],
];
const REAR_FLAP_CD: LutPoints = [
  ...offsetY(
    [
      [10, 0.01055],
      [11, 0.011],
      [12, 0.01146],
      [13, 0.01194],
      [14, 0.01242],
      [15, 0.01292],
      [16, 0.01344],
    ],
    LOW_DRAG_FLOORS
  ),
  [28, 0.02613],
  [29, 0.02672],
  [30, 0.02734],
  [31, 0.028],
  [32, 0.02869],
  [33, 0.02942],
  [34, 0.03019],
  ...offsetY(
    [
      [52, 0.07859],
      [53, 0.0802],
      [54, 0.08165],
      [55, 0.08293],
      [56, 0.08405],
      [57, 0.085],
      [58, 0.08579],
    ],
    HIGH_DRAG_FLOORS
  ),
];

/** Rear flap [spec WING_1]: 1.8 m behind the CG, 0.497 m above it, on 31° medium (the setup's 29–33 in 2° steps) */
const REAR_WING: WingData = {
  name: 'REAR_WING',
  area: 1,
  positionZ: -1.8,
  angleDeg: 31,
  heightRef: 'rear',
  lutAOA_CL: REAR_FLAP_CL,
  lutAOA_CD: REAR_FLAP_CD,
  // [spec CL_*Rear flap_GH.lut: 1 throughout]
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  dragY: 0.497,
};

/**
 * The floor at the front [spec WING_2 "Diff F", the medium's tables]: 1.765 m ahead of the CG, 0.277 m below it, its
 * lift half as much again 5 mm off the ground as 20 mm, and gone by 100 [spec CL_Diff F_GH.lut]; its drag 0.52 at every
 * height (CD_GAIN 1.02)
 */
const FRONT_FLOOR: WingData = {
  name: 'VENTURI_FLOOR',
  area: 1,
  positionZ: 1.765,
  angleDeg: 0.27,
  heightRef: 'front',
  lutAOA_CL: [
    [-10, 1],
    [10, 1],
  ],
  lutAOA_CD: [
    [-10, 1.02],
    [10, 1.02],
  ],
  lutGH_CL_mult: atOwnHeight(
    [
      [0, 0.119527],
      [0.005, 0.540945],
      [0.01, 0.456721],
      [0.015, 0.382193],
      [0.02, 0.320179],
      [0.025, 0.265664],
      [0.03, 0.220716],
      [0.035, 0.1894],
      [0.04, 0.159291],
      [0.06, 0.080347],
      [0.08, 0.040974],
      [0.1, 0.021074],
    ],
    -0.277,
    1.765,
    'front'
  ),
  lutGH_CD_mult: atOwnHeight(
    [
      [0, 0.5389],
      [0.005, 0.513475],
      [0.01, 0.511459],
      [0.02, 0.509451],
      [0.04, 0.507452],
      [0.1, 0.50482],
    ],
    -0.277,
    1.765,
    'front'
  ),
  dragY: -0.277,
};

/**
 * The diffuser [spec WING_3 "Diff R"]: over the rear axle, 0.264 m below the CG, its lift full from 5 mm up and nearly
 * flat to 100 mm [spec CL_Diff R_GH.lut]; its drag 0.52 (CD_GAIN 1.02)
 */
const REAR_FLOOR: WingData = {
  name: 'VENTURI_FLOOR',
  area: 1,
  positionZ: -1.36,
  angleDeg: 0.27,
  heightRef: 'rear',
  lutAOA_CL: [
    [-10, 1],
    [10, 1],
  ],
  lutAOA_CD: [
    [-10, 1.02],
    [10, 1.02],
  ],
  lutGH_CL_mult: atOwnHeight(
    [
      [0, 0.468505],
      [0.005, 0.941695],
      [0.01, 0.914505],
      [0.015, 0.898048],
      [0.02, 0.886324],
      [0.025, 0.878219],
      [0.03, 0.872806],
      [0.035, 0.869328],
      [0.04, 0.867182],
      [0.06, 0.864265],
      [0.08, 0.862846],
      [0.1, 0.86183],
    ],
    -0.264,
    -1.36,
    'rear'
  ),
  lutGH_CD_mult: atOwnHeight(
    [
      [0, 0.498944],
      [0.02, 0.508243],
      [0.04, 0.517714],
      [0.06, 0.527362],
      [0.08, 0.537189],
      [0.1, 0.5472],
    ],
    -0.264,
    -1.36,
    'rear'
  ),
  dragY: -0.264,
};

/**
 * The body and wheels [spec WING_4]: 1.85 m ahead of the CG, on 0.27°, they lift (CL −0.444) and have no drag [spec
 * CL_Body&wheels_AOA.lut between its 0° and 2° rows, CD_Body&wheels_GH.lut 0]; as lift at the axles
 */
const BODY_CLA = -0.444;
/** The front axle carries the share of a load at the CG-to-rear-axle distance (FRONT_WEIGHT × wheelbase) plus 1.85 m */
const BODY_FRONT_SHARE = (FRONT_WEIGHT * WHEELBASE + 1.85) / WHEELBASE;

/**
 * Six elements [spec aero.ini]: at rest on the medium's 14 / 31° flaps CL·A ≈ 3.3 m² for CD·A ≈ 1.09 m². The front
 * flap's Gurney (WING_5), at its setup's 10, adds no lift and 0.018 m² of drag, carried as the body's
 */
const AERO: AeroData = {
  front_lift: Number((BODY_CLA * BODY_FRONT_SHARE).toFixed(4)),
  rear_lift: Number((BODY_CLA * (1 - BODY_FRONT_SHARE)).toFixed(4)),
  drag: 0.0179,
  // [spec WING_5 POSITION]
  dragCentreY: -0.225,
  wings: [FRONT_WING, FRONT_FLOOR, REAR_FLOOR, REAR_WING],
  // An open-wheeler: a tow takes ≈ 25 % off its drag a car length behind (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: 1.25 m wide, its underside 0.245 m below the CG, from 1.38 m ahead of it to 1.62 m
  // behind [spec colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.245, frontZ: 1.38, rearZ: -1.62 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/** 0.26 m wide at the front, 0.32 at the rear, on 13" rims (R 0.1778) [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS] */
const FRONT_GEOMETRY: TyreGeometry = { width: 0.26, radius: FRONT_RADIUS, rimRadius: 0.1778, verticalRateScale: 1 };
const REAR_GEOMETRY: TyreGeometry = { width: 0.32, radius: REAR_RADIUS, rimRadius: 0.1778, verticalRateScale: 1 };

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180);
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number, perPsi: number, staticPsi: number): LutPoints =>
  [8, 14, 17, 23, 28, 33].map((p) => [p, Math.round(rate + perPsi * (p - staticPsi))]);

/** The load the data's tyre states its load sensitivity over (N): DY1 / DX1 are the change in μ per this much load */
const LOAD_SENSITIVITY_REF_N = 2000;
const muAt = (mu0: number, perRef: number, fz: number) => mu0 + (perRef * fz) / LOAD_SENSITIVITY_REF_N;
/**
 * The data's grip falls linearly with load: μ = DY0 + DY1 · Fz / 2000 N [spec DY0, DY1, DX0, DX1], tabulated so this
 * model's load curve follows it exactly
 */
const linearLoadCurve = (mu0: number, perRef: number): LutPoints =>
  [0, 1000, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 12000].map((fz) => [fz, Number(Math.max(0.5, muAt(mu0, perRef, fz)).toFixed(5))]);
/** Local load-sensitivity exponent of the linear law at `fz` [derived] */
const lsExpAt = (mu0: number, perRef: number, fz: number) => 1 + (perRef * fz) / LOAD_SENSITIVITY_REF_N / muAt(mu0, perRef, fz);

/**
 * The peak slip angle's growth per 2 kN of load. The data gives the tyre's FLEX (0.000496 front, 0.000484 rear); this
 * sim's other tyre of this data kind reads its FLEX 0.000984 as 5 % per 2 kN, so these grow in proportion [est]
 */
const FRONT_PEAK_LOAD_GAIN = Number(((0.05 * 0.000496) / 0.000984).toFixed(4));
const REAR_PEAK_LOAD_GAIN = Number(((0.05 * 0.000484) / 0.000984).toFixed(4));

/** [spec DY0 / DY1 / DX0 / DX1, front and rear] */
const FRONT_MU = { dy0: 1.72375, dy1: -0.075, dx0: 1.68928, dx1: -0.07 };
const REAR_MU = { dy0: 1.75, dy1: -0.07, dx0: 1.7325, dx1: -0.065 };

/**
 * Michelin's RST3.5 slick, the mod's one compound [spec tyres.ini FRONT / REAR]: grip falling linearly with load (μ ≈
 * 1.67 at a front's static 1.5 kN); a brush tyre peaking at 10° of slip at the front and 9.5° at the rear, a fuller rise
 * to it [spec FRICTION_LIMIT_ANGLE, XMU 0.2], the peak growing with load (above), and no falloff past it: the grip holds
 * but for the sliding speed, 6.8 % per 10 m/s [spec SPEED_SENSITIVITY]. 23 psi hot for the most grip, 0.2 % of it lost
 * per psi away [spec PRESSURE_IDEAL, PRESSURE_D_GAIN], at 85 °C [spec PERFORMANCE_CURVE]
 *
 * The tyre's heat [est]: the data's thermal constants are for another tyre model; as the MP4-13's
 */
const SLICK: TyresCompoundData = {
  name: 'Michelin RST3.5',
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_F1_Medium',
  // Grip (% of new) against km slid [spec WEAR_CURVE, the front's and rear's the same]
  wear: {
    curve: [
      [0, 100],
      [0.75, 99.5],
      [2, 98],
      [3, 97.367],
      [4, 97.249],
      [5, 97.246],
      [6, 96.985],
      [7, 96.259],
      [8, 94.915],
      [9, 92.503],
      [10, 87.671],
    ],
  },
  front: FRONT_GEOMETRY,
  rear: REAR_GEOMETRY,
  modelData: {
    Dy0: Number(muAt(FRONT_MU.dy0, FRONT_MU.dy1, FRONT_FZ0).toFixed(4)),
    Dx0: Number(muAt(FRONT_MU.dx0, FRONT_MU.dx1, FRONT_FZ0).toFixed(4)),
    lsExpY: Number(lsExpAt(FRONT_MU.dy0, FRONT_MU.dy1, FRONT_FZ0).toFixed(4)),
    lsExpX: Number(lsExpAt(FRONT_MU.dx0, FRONT_MU.dx1, FRONT_FZ0).toFixed(4)),
    Fz0: FRONT_FZ0,
    dyCurve: linearLoadCurve(FRONT_MU.dy0, FRONT_MU.dy1),
    dxCurve: linearLoadCurve(FRONT_MU.dx0, FRONT_MU.dx1),
    curve: 'brush',
    friction_limit_angle: 10,
    curveFullness: 0.2,
    peakSlipLoadGain: FRONT_PEAK_LOAD_GAIN,
    peakSlipLoadRefN: LOAD_SENSITIVITY_REF_N,
    longStiffnessMult: 1,
    speedSensitivity: 0.006775,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 4.2,
    slip_ratio_limit: peakSlipRatio(10),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // No falloff in this data kind
    use_slip_falloff: false,
    falloff_level: 1,
    falloff_slope: 0,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.05323,
    relaxationLengthY: 0.05323,
    // 13 N + 0.00096 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1], nothing more with slip [spec _SLIP 0]
    rollingResistance: 0.013,
    rollingResistanceSpeedSq: 9.6e-7,
    rollingResistanceSlipGain: 0,
    // [spec DAMP]
    verticalDamping: 500,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec PERFORMANCE_CURVE, the same front and rear]
    thermalPerformanceCurve: [
      [0, 0.9248],
      [14, 0.92904],
      [28, 0.941],
      [42, 0.95945],
      [56, 0.98178],
      [70, 0.995],
      [85, 1],
      [100, 0.995],
      [125, 0.96625],
      [150, 0.94],
      [175, 0.92188],
      [200, 0.9125],
    ],
    // Within half a per cent of the peak [spec]
    optimalTempC: [70, 100],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.5, grainGamma: 2, blisterGain: 1, blisterGamma: 2, wearOffWithSlip: true },
    // As the MP4-13's [est]
    surfaceHeatCapacity: 1800,
    coreHeatCapacity: 11000,
    slipHeatShare: 0.35,
    hysteresis: 0.0072,
    surfaceToCore: 40,
    surfaceCooling: [5, 0.6],
    coreCooling: [4, 0.1],
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 85,
    pressureHeat: { slipGain: 0.5, crownGain: 0.05 },
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: IDEAL_PSI,
    // [spec PRESSURE_STATIC, the front's]: set cold, it rises to the ideal as the tyres reach their window
    setPsi: FRONT_STATIC_PSI,
    pressureSpringCurve: pressureSpring(FRONT_TYRE_RATE, FRONT_TYRE_RATE_PER_PSI, FRONT_STATIC_PSI),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 1.5,
    pressureGripSensitivity: 1.0,
    // [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.002,
    // Set at the garage's 20 °C [est]
    coldRefC: 20,
    // The data has no blankets: they leave the pits in their window, as the other ports' without them [est]
    blanketC: 80,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]
    camberGain: 0.215,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.6,
    dcamber1: -13,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own grip, reference load, peak slip angle and its growth, sliding loss, relaxation, rolling
  // resistance, radial rate and camber gain [spec REAR]
  rearOverride: {
    modelData: {
      Dy0: Number(muAt(REAR_MU.dy0, REAR_MU.dy1, REAR_FZ0).toFixed(4)),
      Dx0: Number(muAt(REAR_MU.dx0, REAR_MU.dx1, REAR_FZ0).toFixed(4)),
      lsExpY: Number(lsExpAt(REAR_MU.dy0, REAR_MU.dy1, REAR_FZ0).toFixed(4)),
      lsExpX: Number(lsExpAt(REAR_MU.dx0, REAR_MU.dx1, REAR_FZ0).toFixed(4)),
      Fz0: REAR_FZ0,
      dyCurve: linearLoadCurve(REAR_MU.dy0, REAR_MU.dy1),
      dxCurve: linearLoadCurve(REAR_MU.dx0, REAR_MU.dx1),
      friction_limit_angle: 9.5,
      peakSlipLoadGain: REAR_PEAK_LOAD_GAIN,
      speedSensitivity: 0.006725,
      slip_ratio_limit: peakSlipRatio(9.5),
      relaxationLengthX: 0.05556,
      relaxationLengthY: 0.05556,
      rollingResistance: 0.013,
      rollingResistanceSpeedSq: 9.23e-7,
    },
    camberData: { camberGain: 0.26 },
    pressureData: { pressureSpringCurve: pressureSpring(REAR_TYRE_RATE, REAR_TYRE_RATE_PER_PSI, REAR_STATIC_PSI) },
  },
};

/** Rain tyres on the slick's carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_F1_Medium: SLICK,
  PhysicsTyreCompound_F1_Intermediate: deriveRainCompound(SLICK, 'intermediate', 'PhysicsTyreCompound_F1_Intermediate', 'Intermediate', false),
  PhysicsTyreCompound_F1_Wet: deriveRainCompound(SLICK, 'wet', 'PhysicsTyreCompound_F1_Wet', 'Wet', false),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.6 × 0.75 × 4 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const FR35_CONFIG = {
  screenName: 'Formula Renault 3.5 2014',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.5974,
    trackWidthRear: 1.5065,
    cgHeight: CG_HEIGHT,
    // From the data's box: pitch 952, roll 180 and yaw 1069 kg·m²
    inertia: { pitch: box(0.75, 4), roll: box(1.6, 0.75), yaw: box(1.6, 4) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.04 m behind the CG and 0.01 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.01, z: -0.04 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.25,
    wheelInertiaRear: 1.3,
    // 270° of rim lock each way on a 14.3:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 270 / 14.3,
    // As the MP4-13's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin meets the ground 14 mm ahead of the contact patch [derived, the kinematic solver]
    ffbMechanicalTrailM: 0.0142,
    // No power steering [est]
    ffbReferenceNm: 300,
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  gearSets: GEAR_SETS,
  // A 500 Nm clutch; the auto clutch bites at 2200 rpm and closes by 2900 [spec CLUTCH, AUTOCLUTCH]. At full pedal in
  // first it holds the engine at 5500 rpm on a launch [est]. A paddle shift with an actuated clutch: the actuator lets
  // go before the engine stalls [est]
  clutch: { maxTorqueNm: 500, biteRpm: 2200, lockRpm: 2900, launchRpm: 5500, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.35, coast: 0.65, preload: 15, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
  },
  // 3500 Nm at full pedal, 55 % of it on the front [spec brakes.ini MAX_TORQUE, FRONT_SHARE], set from 45 to 70 % in the
  // garage [spec setup.ini FRONT_BIAS] in 0.5 % steps from the cockpit [spec ADJUST_STEP]. No handbrake. Carbon discs
  // [est]
  brakes: {
    maxTorqueNm: 3500,
    front_bias: 0.55,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'carbon-ceramic',
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_F1_Medium',
    medium: 'PhysicsTyreCompound_F1_Medium',
    hard: 'PhysicsTyreCompound_F1_Medium',
    intermediate: 'PhysicsTyreCompound_F1_Intermediate',
    wet: 'PhysicsTyreCompound_F1_Wet',
  },
} satisfies CarPhysicsConfig;

/**
 * The tyre's peak brake and drive slip as the tyre model reads them on the rear (`nominalPeakBrakeSlip`,
 * `nominalPeakDriveSlip`): its 9.5° peak slip angle on the brush curve's unit stiffness [derived]
 */
const PEAK_BRAKE_SLIP = 0.1434;
const PEAK_DRIVE_SLIP = 0.201;
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP);

/**
 * No driver aids in the data [spec electronics.ini: ABS and TRACTION_CONTROL PRESENT 0]: pro drives without them. The
 * tables only feed the assisted presets and the autopilot, both on the one scale every car shares (abs-levels.ts,
 * tc-levels.ts) from the tyre's peak slips [derived]. The assisted presets' ABS cycles at the F1 2007's rate [est]
 */
export const FR35_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.1,
  absRateHz: 200,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.1,
  tcRateHz: 150,
  // [spec TRACTION_CONTROL MIN_SPEED_KMH]
  tcMinSpeedKmh: 30,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
