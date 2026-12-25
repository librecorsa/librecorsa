/**
 * McLaren MP4-13 vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): the 1998
 * Formula One car, 600 kg with its driver, a 3.0 L V10 behind the driver turning to 17 000 rpm through a six-speed
 * sequential box worked by paddles, a ramp differential and rear-wheel drive.
 *
 * The numbers come from Virtua Simulazioni's McLaren MP4-13 (physics by David Dominguez), mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes / setup /
 *               electronics); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No hybrid, turbo, DRS, ABS or traction control (electronics.ini PRESENT 0 for both: the 1998 cars raced without
 * either). Double wishbones at both ends on pushrods with progressive springs and no heave element; three dry
 * compounds of the 1998 grooved tyre (Soft, Medium, Hard); five aero elements: the front and rear wings on their setup
 * angles, the body, which lifts, and the floor at each end, which works in ground effect. 43 % of the weight on the
 * front axle.
 *
 * The tyre data is the older kind (tyres.ini VERSION 3): its grip falls linearly with load, it rises to its peak fuller
 * (XMU) and it has no falloff past the peak; its thermal constants belong to another heat model, so the heat here is
 * this sim's own [est].
 *
 * Not carried: the tyres' growth of the peak slip angle with a soft tyre (PRESSURE_FLEX_GAIN), the floor elements'
 * yaw zones (ZONE_*, damage), the brakes' own heat model (this sim's), the AI's hints (ai.ini) and the damage data.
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

/**
 * Wheel torque curve (rpm → Nm) [spec power.lut]: 310 Nm at 14 640 rpm, ≈ 400 kW (536 hp) at the wheels from 15 600 to
 * 16 500 rpm, falling to the 17 000 rpm limiter
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 96.8],
  [1889, 96.8],
  [2361, 110],
  [2833, 136.4],
  [3306, 154],
  [3778, 165.44],
  [4250, 180.4],
  [4722, 186.56],
  [5194, 195.36],
  [5667, 204.16],
  [6139, 206.8],
  [6611, 220],
  [7083, 236.72],
  [7556, 234.08],
  [8028, 237.6],
  [8500, 243.76],
  [8972, 253.44],
  [9444, 255.2],
  [9917, 278.08],
  [10389, 281.6],
  [10861, 293.04],
  [11333, 293.92],
  [11806, 297.44],
  [12278, 302.72],
  [12750, 298.32],
  [13222, 302.72],
  [13694, 300.96],
  [14167, 305.8],
  [14639, 309.76],
  [15111, 306.24],
  [15583, 300.96],
  [16056, 296.56],
  [16528, 286.88],
  [17000, 274.56],
  [18000, 132],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 541 kW (726 hp) at 16 056 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

/** The idle [spec engine.ini MINIMUM] */
const IDLE_RPM = 3200;
/** The limiter [spec LIMITER] */
const LIMITER_RPM = 17_000;

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at the idle to 120 Nm at 18 000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [IDLE_RPM, 0],
    [18_000, 120],
  ] as LutPoints,
  // Pedal → throttle [spec throttle.lut, its pedal travel in %]: a fast first tenth, then a gentle middle
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.2],
    [0.2, 0.4],
    [0.3, 0.45],
    [0.4, 0.5],
    [0.5, 0.55],
    [0.6, 0.6],
    [0.7, 0.7],
    [0.8, 0.8],
    [0.9, 0.9],
    [1, 1],
  ] as LutPoints,
  // Throttle slides and intake filling, as the 496R's [est]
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
  [18_000, 0],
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

/** The six ratios [spec drivetrain.ini GEAR_1..6, GEAR_R] */
const RATIOS = [3.083, 2.063, 1.722, 1.476, 1.276, 1.1];
const REVERSE = 4;

/**
 * The garage's three final drives, the pinion's teeth over the crown wheel's [spec setup.ini FINAL_GEAR_RATIO,
 * final.rto]: 12/64 (5.333, the data's FINAL), 12/66 (5.5) shorter, 14/66 (4.714) longer. The gear ratios themselves
 * are fixed (setup.ini USE_GEARSET 0, an empty ratios.rto)
 */
const FINALS: [string, number][] = [
  ['12/64', 5.333],
  ['12/66', 5.5],
  ['14/66', 4.714],
];
const GEAR_SETS = FINALS.map(([label, finalDrive]) => ({ label, ratios: RATIOS, reverse: REVERSE, finalDrive }));

/**
 * Six-speed sequential on the 12/64 final drive [spec drivetrain.ini]: at the 17 000 rpm limiter ≈ 122 / 182 / 218 /
 * 254 / 294 / 341 km/h on the tyres' 0.3275 m radius. Up: 50 ms between gears with the spark cut for 70 ms, the clutch
 * left in [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME, UPSHIFT_PROFILE NONE]. Down: 80 ms between gears; the clutch works on
 * the change (USE_ON_CHANGES 1), let out from 50 ms and home by 140 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE], with the
 * control unit's blip, 70 % of throttle risen from 10 to 40 ms [spec AUTOBLIP ELECTRONIC 1, LEVEL 0.7]. No down-shift
 * protection in the data: a gear lands as far over the limiter as the engine survives, to its damage threshold [spec
 * engine.ini DAMAGE RPM_THRESHOLD 17 340]
 */
const GEARBOX = {
  ratios: [...RATIOS],
  reverse: REVERSE,
  finalDrive: 5.333,
  // The longer of the change and the cut [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
  shiftTimeS: 0.07,
  downshiftTimeS: 0.08,
  // As the 496R's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.07,
  downshift: {
    neutralS: 0.08,
    clutchReleaseS: 0.05,
    clutchHomeS: 0.14,
    blip: { level: 0.7, riseS: 0.03 },
    overRevRpm: 17_340 - LIMITER_RPM,
  },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    // The power peaks at 16 000-16 500 rpm and each gear drops the engine ≈ 15 % (≈ 14 500 rpm from 17 000), where it
    // makes 4 % less: the auto box changes up just short of the limiter [est]. Down at the mod's AI's 8900 rpm [spec
    // ai.ini GEARS DOWN]: first lands at 13 300 rpm from second
    upshift_rpm: 16_800,
    downshift_rpm: 8900,
    // Into a braking zone the auto box clicks down once the lower gear lands under 13 000 rpm: landing higher, first
    // gear's overrun alone took the grooved rears past their peak into the Red Bull Ring's turn 3 and the autopilot
    // slid or spun there on a cold first lap (19° at 14 500 rpm, 11° at 13 000) [est]
    brake_downshift_rpm: 13_000,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 600;
const WHEELBASE = 2.985;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.43;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 25;
const REAR_HUB_KG = 30;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** A corner's whole static load, its hub's weight on the tyre too (N) [derived]: the tyres' reference loads */
const FRONT_FZ0 = Math.round(FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81);
const REAR_FZ0 = Math.round(REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81);
/**
 * Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC 18 psi] and its gain per psi [spec
 * PRESSURE_SPRING_GAIN]; the rates at the 24 psi ideal they run at hot [derived]
 */
const STATIC_PSI = 18;
const IDEAL_PSI = 24;
const FRONT_TYRE_RATE = 324_000;
const FRONT_TYRE_RATE_PER_PSI = 18_000;
const REAR_TYRE_RATE = 396_000;
const REAR_TYRE_RATE_PER_PSI = 22_000;
const HOT_FRONT_TYRE_RATE = FRONT_TYRE_RATE + FRONT_TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
const HOT_REAR_TYRE_RATE = REAR_TYRE_RATE + REAR_TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/** The springs' rates and their progression (N/m and N/m²) [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE] */
const FRONT_SPRING = { rate: 100_000, progressive: 50_000 };
const REAR_SPRING = { rate: 110_000, progressive: 10_000 };
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`), their progression counted: at static ride the fronts sit 7.7 mm below the design position and
 * the rears 8.6 mm, so the stops are these far from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: FRONT_SPRING.rate,
  progressiveRate: FRONT_SPRING.progressive,
  rodLength: 0.018,
  packerRange: 0.031,
  bumpStopUp: 0.05,
  bumpStopDn: 0.05,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING.rate,
  progressiveRate: REAR_SPRING.progressive,
  rodLength: 0.021,
  packerRange: 0.035,
  bumpStopUp: 0.05,
  bumpStopDn: 0.05,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear on pushrods: the mod's wheel rates with their progression (the front's 100 kN/m is
 * 101 at static ride, the rear's 110 kN/m 110), anti-roll bars, packers, bump stops and two-stage dampers [spec
 * suspensions.ini], the stops at their distance from static ride (above). The packers come first, 21 / 23 mm up, then
 * the bump stops 58 / 59 mm up, both at BUMP_STOP_RATE; the wheels droop 42 / 41 mm to their stop. Hardpoints are
 * [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre heights are what the kinematic
 * solver gives on them at static [derived]: −13.8 °/m at the front, its roll centre on the ground, −30.4 °/m at the
 * rear, its roll centre 47 mm below the ground. Their tie rods hold the toe within 0.015° over ±20 mm of travel.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -3.4,
    camberGainKinematic: -13.8,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: FRONT_SPRING.rate, helper_rate: 0, helper_range: 0, progressiveRate: FRONT_SPRING.progressive },
    heave: NO_HEAVE,
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 180_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 180_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0005,
    // [spec ARB FRONT]
    arb: 90_000,
    // As the 496R's prototype uprights [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.646, 0.0525, 0.15],
      [0.646, 0.0375, -0.3],
      [0.696, -0.1525, 0.175],
      [0.696, -0.1375, -0.33],
      [0.141, 0.0989, -0.01],
      [0.10223, -0.1174, 0.01],
      [0.636, 0.0125, 0.13],
      [0.09247, 0.06883, 0.125],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -1.3,
    camberGainKinematic: -30.4,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: REAR_SPRING.rate, helper_rate: 0, helper_range: 0, progressiveRate: REAR_SPRING.progressive },
    heave: NO_HEAVE,
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 200_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 200_000 } },
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: -0.0467,
    // [spec ARB REAR]
    arb: 10_000,
    // As the 496R's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.509, -0.007, 0.5657],
      [0.612, -0.0055, 0.16178],
      [0.556, -0.1255, 0.683],
      [0.635, -0.1335, 0.224],
      [0.21734, 0.13141, 0.04749],
      [0.16587, -0.01627, 0.09418],
      [0.668, -0.0965, -0.02386],
      [0.13405, 0.03431, -0.0994],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND]
      base: damper(16_000, 2581, 8000, 4129),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      // [spec DAMP_FAST_BUMPTHRESHOLD, DAMP_FAST_REBOUNDTHRESHOLD]
      fastThresholdMs: 0.05,
      fastReboundThresholdMs: 0.1,
    },
    rear: {
      base: damper(14_667, 2581, 9333, 3935),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.05,
      fastReboundThresholdMs: 0.1,
    },
  },
};

/** Tyre radius, the same front and rear [spec tyres.ini RADIUS] */
const TYRE_RADIUS = 0.3275;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * 37.5 mm above the CG at the front, 27.5 mm at the rear, plus the static offset): 0.295 m at the front, 0.305 m at the
 * rear, so the CG, 43 % of the weight forward, rides 0.301 m up [spec BASEY, RADIUS; derived].
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_FRONT_TYRE_RATE, 0.0375, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_REAR_TYRE_RATE, 0.0275, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
/**
 * The floor plane this model reads the ride at, both axles: midway between the data's ride-height pickups, 0.26 m
 * (front) and 0.23 m (rear) below the CG's level [spec car.ini RIDE]. One plane, so the body's pitch at rest is the
 * suspension's alone; the pickups themselves sit 35 / 75 mm off the ground at rest, the plane 50 / 60 mm
 */
const FLOOR_Y = -0.245;
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FLOOR_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + FLOOR_Y).toFixed(4));
/** The body's pitch at rest (deg, + nose down) [derived] */
const STATIC_RAKE_DEG = (Math.asin((REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE) * 180) / Math.PI;
/** The axles' distance from the CG (m) [spec WHEELBASE, CG_LOCATION] */
const FRONT_AXLE_Z = WHEELBASE * (1 - FRONT_WEIGHT);
const REAR_AXLE_Z = -WHEELBASE * FRONT_WEIGHT;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the CL_* / CD_* tables]: each element CHORD 1 × SPAN 1 m, its POSITION and ANGLE, CL_GAIN and
// CD_GAIN 1
// ---------------------------------------------------------------------------

/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(5)), v]);
/**
 * The floor elements read their angle as the body's rake, which the mod's floor reads as its ANGLE plus the body's
 * pitch from rest: the table shifts by the rake at rest less the angle
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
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

/** Front wing [spec WING_0]: 2.5 m ahead of the CG, 0.232 m below it, on 18° (the setup's 0–30 in 1° steps) */
const FRONT_WING: WingData = {
  name: 'FRONT_WING',
  area: 1,
  positionZ: 2.5,
  angleDeg: 18,
  heightRef: 'front',
  // [spec CL_Front Wing_AOA.lut, CD_Front Wing_AOA.lut]
  lutAOA_CL: [
    [-10, -0.055],
    [0, 0.693],
    [30, 1.1825],
    [32, 1.188],
    [34, 1.1],
  ],
  lutAOA_CD: [
    [-10, 0.3],
    [0, 0.04],
    [30, 0.115],
    [32, 0.116],
    [34, 0.15],
  ],
  // [spec CL_Front Wing_GH.lut, CD_Front Wing_GH.lut]: full lift 10 mm off the ground, 80 % at 60 mm, a third at 120
  lutGH_CL_mult: atOwnHeight(
    [
      [0, 0],
      [0.01, 1],
      [0.04, 0.88],
      [0.05, 0.84],
      [0.06, 0.8],
      [0.07, 0.76],
      [0.08, 0.72],
      [0.09, 0.56],
      [0.12, 0.32],
    ],
    -0.232,
    2.5,
    'front'
  ),
  lutGH_CD_mult: atOwnHeight(
    [
      [0, 0.97],
      [0.01, 0.994],
      [0.04, 1.002],
      [0.05, 1.004],
      [0.06, 1.006],
      [0.12, 1.006],
    ],
    -0.232,
    2.5,
    'front'
  ),
  dragY: -0.232,
};

/** Rear wing [spec WING_1]: 1.8 m behind the CG, 0.494 m above it, on 18° (the setup's 0–30); no ground effect */
const REAR_WING: WingData = {
  name: 'REAR_WING',
  area: 1,
  positionZ: -1.8,
  angleDeg: 18,
  heightRef: 'rear',
  // [spec CL_Rear Wing_AOA.lut, CD_Rear Wing_AOA.lut]
  lutAOA_CL: [
    [-10, -0.05],
    [0, 0.63],
    [30, 1.075],
    [32, 1.08],
    [34, 1],
  ],
  lutAOA_CD: [
    [-10, 0.8],
    [0, 0.1],
    [30, 0.4],
    [32, 0.46],
    [34, 0.6],
  ],
  // [spec CL_Rear Wing_GH.lut, CD_Rear Wing_GH.lut: 1 throughout]
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  dragY: 0.494,
};

/** The floor's angle tables, the same at both ends [spec CL_Diffuser front_AOA.lut / rear, CD_* the same] */
const FLOOR_CL: LutPoints = [
  [-10, -0.0725],
  [0, 0.725],
  [2, 1.05125],
  [5, 0.97875],
  [8, 0.6525],
  [10, 0.2175],
];
const FLOOR_CD: LutPoints = [
  [-10, 0.75],
  [0, 0.085],
  [10, 0.085],
];

/**
 * The floor at the front [spec WING_3 "Diffuser front"]: 1.1 m ahead of the CG, 0.256 m below it, on 1°, its lift peaking
 * 10 mm off the ground and 78 % of that at 70 mm before it stalls at 80 [spec CL_Diffuser front_GH.lut]
 */
const FRONT_FLOOR: WingData = {
  name: 'VENTURI_FLOOR',
  area: 1,
  positionZ: 1.1,
  angleDeg: 1,
  heightRef: 'front',
  lutAOA_CL: toRake(FLOOR_CL, 1),
  lutAOA_CD: toRake(FLOOR_CD, 1),
  lutGH_CL_mult: atOwnHeight(
    [
      [0, 0],
      [0.01, 1],
      [0.02, 0.956522],
      [0.03, 0.913043],
      [0.04, 0.869565],
      [0.05, 0.826087],
      [0.07, 0.782609],
      [0.08, 0.347826],
    ],
    -0.256,
    1.1,
    'front'
  ),
  lutGH_CD_mult: atOwnHeight(
    [
      [0, 0.97],
      [0.01, 0.994],
      [0.02, 0.998],
      [0.03, 1],
      [0.04, 1.002],
      [0.05, 1.004],
      [0.07, 1.006],
      [0.08, 1.006],
    ],
    -0.256,
    1.1,
    'front'
  ),
  dragY: -0.256,
};

/**
 * The diffuser [spec WING_4 "Diffuser rear"]: over the rear axle, 0.234 m below the CG, on 1°, its lift full 40 mm off
 * the ground, 95 % from 20 to 60 mm and 29 % from 90 [spec CL_Diffuser rear_GH.lut]; its drag the same at every height
 */
const REAR_FLOOR: WingData = {
  name: 'VENTURI_FLOOR',
  area: 1,
  positionZ: -1.28,
  angleDeg: 1,
  heightRef: 'rear',
  lutAOA_CL: toRake(FLOOR_CL, 1),
  lutAOA_CD: toRake(FLOOR_CD, 1),
  lutGH_CL_mult: atOwnHeight(
    [
      [0, 0.285714],
      [0.01, 0.285714],
      [0.02, 0.952381],
      [0.03, 0.971429],
      [0.04, 1],
      [0.05, 0.971429],
      [0.06, 0.952381],
      [0.07, 0.619048],
      [0.08, 0.52381],
      [0.09, 0.285714],
      [0.1, 0.285714],
    ],
    -0.234,
    -1.28,
    'rear'
  ),
  lutGH_CD_mult: ONE,
  dragY: -0.234,
};

/**
 * The body [spec WING_2]: 0.7 m ahead of the CG, on 1°, it lifts (CL −0.52) and drags (CD 0.47) there [spec
 * CL_Body_AOA.lut, CD_Body_AOA.lut, between their 0° and 2° rows; no ground-height effect]. Its tables move 0.02 CL per
 * degree of pitch, which this model's body terms don't follow: they hold the 1° values, as lift at the axles
 */
const BODY_CLA = -0.52;
const BODY_CDA = 0.47;
/** The front axle carries the share of a load at the CG-to-rear-axle distance (FRONT_WEIGHT × wheelbase) plus 0.7 m */
const BODY_FRONT_SHARE = (FRONT_WEIGHT * WHEELBASE + 0.7) / WHEELBASE;

/**
 * Five elements [spec aero.ini]: at rest on the setup's 18 / 18 wings, the front wing reads 80 % of its lift table 60
 * mm up, the front floor 87 % and the diffuser 61 %, 71 mm up where it is losing its seal: CL·A ≈ 2.5 m², 45 % of it on
 * the front axle, for CD·A ≈ 1.0 m². As the car settles at speed the diffuser seals and the share moves rearward
 */
const AERO: AeroData = {
  front_lift: Number((BODY_CLA * BODY_FRONT_SHARE).toFixed(4)),
  rear_lift: Number((BODY_CLA * (1 - BODY_FRONT_SHARE)).toFixed(4)),
  drag: BODY_CDA,
  // [spec WING_2 POSITION]
  dragCentreY: 0.102,
  wings: [FRONT_WING, FRONT_FLOOR, REAR_FLOOR, REAR_WING],
  // An open-wheeler: a tow takes ≈ 25 % off its drag a car length behind (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: 1.25 m wide, its underside 0.2325 m below the CG, from 1.38 m ahead of it to 1.62 m
  // behind [spec colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.2325, frontZ: 1.38, rearZ: -1.62 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/** 0.265 m wide at the front, 0.325 at the rear, on R 0.3275 and 13" rims (R 0.1778) [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS] */
const FRONT_GEOMETRY: TyreGeometry = { width: 0.265, radius: TYRE_RADIUS, rimRadius: 0.1778, verticalRateScale: 1 };
const REAR_GEOMETRY: TyreGeometry = { width: 0.325, radius: TYRE_RADIUS, rimRadius: 0.1778, verticalRateScale: 1 };

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180);
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number, perPsi: number): LutPoints => [8, 14, 18, 24, 29, 34].map((p) => [p, Math.round(rate + perPsi * (p - STATIC_PSI))]);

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

/** What a compound's data gives beyond the shape the three share [spec tyres.ini FRONT_n / REAR_n, the *_T and *_W tables] */
interface Compound {
  name: string;
  shortName: TyresCompoundData['shortName'];
  tyre_compound: PhysicsTyreCompound;
  /** DY0 / DX0 front and rear; DY1 = DX1 = −0.04 for every compound */
  front: { dy0: number; dx0: number };
  rear: { dy0: number; dx0: number };
  wear: LutPoints;
  temp: LutPoints;
  optimalTempC: [number, number];
}

const LOAD_PER_REF = -0.04;

/**
 * A dry compound of the 1998 grooved tyre on the data's shared shape [spec tyres.ini]: grip falling linearly with load
 * (μ ≈ 1.71 at a front's static 1.28 kN, 1.57 at 8 kN); a brush tyre peaking at 10° of slip at the front and 9.5° at
 * the rear, a fuller rise to it [spec FRICTION_LIMIT_ANGLE, XMU 0.24], the peak growing with load (above), and no
 * falloff past it: the grip holds but for the sliding speed, 6.8 % per 10 m/s [spec SPEED_SENSITIVITY]. 24 psi hot for
 * the most grip, 0.2 % of it lost per psi away [spec PRESSURE_IDEAL, PRESSURE_D_GAIN]
 *
 * The tyre's heat [est]: the data's thermal constants are for another tyre model; as the Oreca's slicks, a racing tyre
 * of similar size
 */
function grooved(c: Compound): TyresCompoundData {
  return {
    name: c.name,
    shortName: c.shortName,
    tyre_compound: c.tyre_compound,
    // Grip (% of new) against km slid [spec WEAR_CURVE, the front's and rear's the same]
    wear: { curve: c.wear },
    front: FRONT_GEOMETRY,
    rear: REAR_GEOMETRY,
    modelData: {
      Dy0: Number(muAt(c.front.dy0, LOAD_PER_REF, FRONT_FZ0).toFixed(4)),
      Dx0: Number(muAt(c.front.dx0, LOAD_PER_REF, FRONT_FZ0).toFixed(4)),
      lsExpY: Number(lsExpAt(c.front.dy0, LOAD_PER_REF, FRONT_FZ0).toFixed(4)),
      lsExpX: Number(lsExpAt(c.front.dx0, LOAD_PER_REF, FRONT_FZ0).toFixed(4)),
      Fz0: FRONT_FZ0,
      dyCurve: linearLoadCurve(c.front.dy0, LOAD_PER_REF),
      dxCurve: linearLoadCurve(c.front.dx0, LOAD_PER_REF),
      curve: 'brush',
      friction_limit_angle: 10,
      curveFullness: 0.24,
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
      // 13 N + 0.00096 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
      rollingResistance: 0.013,
      rollingResistanceSpeedSq: 9.6e-7,
      // Scrub at the peak slip, and no more past it [spec ROLLING_RESISTANCE_SLIP; est]
      rollingResistanceSlipGain: 2.314,
      rollingResistanceSlipMax: 1,
      // [spec DAMP]
      verticalDamping: 800,
    },
    thermalData: {
      // Grip against tread temperature (°C) [spec PERFORMANCE_CURVE, the same front and rear]
      thermalPerformanceCurve: c.temp,
      // The curve's full span [spec]
      optimalTempC: c.optimalTempC,
      // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
      tread: { grainGain: 0.5, grainGamma: 2, blisterGain: 1, blisterGamma: 2, wearOffWithSlip: true },
      // As the Oreca's slicks [est]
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
      // [spec PRESSURE_STATIC]: set cold, it rises to the ideal as the tyres reach their window
      setPsi: STATIC_PSI,
      pressureSpringCurve: pressureSpring(FRONT_TYRE_RATE, FRONT_TYRE_RATE_PER_PSI),
      // [spec PRESSURE_RR_GAIN]
      pressureRollingGain: 1.5,
      pressureGripSensitivity: 1.0,
      // [spec PRESSURE_D_GAIN]
      pressureGripLossPerPsi: 0.002,
      // Set at the garage's 20 °C [est]
      coldRefC: 20,
      // Blankets warm them to 80 °C on the grid [est: the 1998 teams raced on blankets]
      blanketC: 80,
    },
    camberData: {
      // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]
      camberGain: 0.213,
      contact_camber_c1: 1,
      contact_camber_c2: 40,
      dcamber0: 1.6,
      dcamber1: -13,
      dcamber0_x: 0,
      dcamber1_x: -6,
    },
    // The wider rear: its own grip, reference load, peak slip angle and its growth, sliding loss, relaxation, rolling
    // resistance, radial rate and camber gain [spec REAR_n]
    rearOverride: {
      modelData: {
        Dy0: Number(muAt(c.rear.dy0, LOAD_PER_REF, REAR_FZ0).toFixed(4)),
        Dx0: Number(muAt(c.rear.dx0, LOAD_PER_REF, REAR_FZ0).toFixed(4)),
        lsExpY: Number(lsExpAt(c.rear.dy0, LOAD_PER_REF, REAR_FZ0).toFixed(4)),
        lsExpX: Number(lsExpAt(c.rear.dx0, LOAD_PER_REF, REAR_FZ0).toFixed(4)),
        Fz0: REAR_FZ0,
        dyCurve: linearLoadCurve(c.rear.dy0, LOAD_PER_REF),
        dxCurve: linearLoadCurve(c.rear.dx0, LOAD_PER_REF),
        friction_limit_angle: 9.5,
        peakSlipLoadGain: REAR_PEAK_LOAD_GAIN,
        speedSensitivity: 0.006725,
        slip_ratio_limit: peakSlipRatio(9.5),
        relaxationLengthX: 0.05556,
        relaxationLengthY: 0.05556,
        rollingResistance: 0.013,
        rollingResistanceSpeedSq: 9.23e-7,
        rollingResistanceSlipGain: 2.276,
      },
      camberData: { camberGain: 0.26 },
      pressureData: { pressureSpringCurve: pressureSpring(REAR_TYRE_RATE, REAR_TYRE_RATE_PER_PSI) },
    },
  };
}

/** Grip against tread temperature (°C), the same front and rear [spec FSoft_T.lut, FMed_T.lut, FHard_T.lut] */
const tempCurve = (peakC: number): LutPoints => {
  const rows: Record<number, LutPoints> = {
    80: [[0, 0.94], [20, 0.94], [60, 0.96], [70, 0.98], [80, 1], [90, 0.99], [100, 0.98], [120, 0.97], [140, 0.95], [160, 0.94], [200, 0.8]],
    90: [[0, 0.94], [20, 0.94], [60, 0.96], [70, 0.97], [80, 0.99], [90, 1], [100, 0.99], [120, 0.97], [140, 0.95], [160, 0.94], [200, 0.8]],
    100: [[0, 0.94], [20, 0.94], [60, 0.95], [70, 0.96], [80, 0.98], [90, 0.99], [100, 1], [120, 0.99], [140, 0.95], [160, 0.94], [200, 0.8]],
  };
  return rows[peakC];
};

/** Soft, the data's default set [spec tyres.ini FRONT / REAR, COMPOUND_DEFAULT 0]: the most grip, its peak at 80 °C */
const SOFT = grooved({
  name: 'Soft',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_F1_Soft',
  front: { dy0: 1.73708, dx0: 1.66759 },
  rear: { dy0: 1.75705, dx0: 1.68677 },
  wear: [
    [0, 99],
    [0.15, 100],
    [3, 97],
    [4.5, 93],
    [6, 80],
  ],
  temp: tempCurve(80),
  optimalTempC: [80, 80],
});
/** Medium [spec FRONT_1 / REAR_1]: 0.7 % less grip, its peak at 90 °C, and it lasts longer */
const MEDIUM = grooved({
  name: 'Medium',
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_F1_Medium',
  front: { dy0: 1.725, dx0: 1.656 },
  rear: { dy0: 1.74484, dx0: 1.67504 },
  wear: [
    [0, 98],
    [0.3, 100],
    [4.8, 97],
    [6.3, 93],
    [7.8, 80],
  ],
  temp: tempCurve(90),
  optimalTempC: [90, 90],
});
/** Hard [spec FRONT_2 / REAR_2]: 1.4 % less grip than the Soft, its peak at 100 °C, and the longest life */
const HARD = grooved({
  name: 'Hard',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_F1_Hard',
  front: { dy0: 1.71293, dx0: 1.64441 },
  rear: { dy0: 1.73262, dx0: 1.66332 },
  wear: [
    [0, 99],
    [0.45, 100],
    [6.6, 97],
    [8.1, 93],
    [9.6, 80],
  ],
  temp: tempCurve(100),
  optimalTempC: [100, 100],
});

/** Rain tyres on the Medium's carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_F1_Soft: SOFT,
  PhysicsTyreCompound_F1_Medium: MEDIUM,
  PhysicsTyreCompound_F1_Hard: HARD,
  PhysicsTyreCompound_F1_Intermediate: deriveRainCompound(MEDIUM, 'intermediate', 'PhysicsTyreCompound_F1_Intermediate', 'Intermediate', true),
  PhysicsTyreCompound_F1_Wet: deriveRainCompound(MEDIUM, 'wet', 'PhysicsTyreCompound_F1_Wet', 'Wet', true),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.7 × 0.7 × 4.1 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const MCLAREN_MP4_13_CONFIG = {
  screenName: 'McLaren MP4-13',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.492,
    trackWidthRear: 1.412,
    cgHeight: CG_HEIGHT,
    // From the data's box: pitch 865, roll 169 and yaw 985 kg·m²
    inertia: { pitch: box(0.7, 4.1), roll: box(1.7, 0.7), yaw: box(1.7, 4.1) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.1 m behind the CG and 0.01 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.01, z: -0.1 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.2,
    wheelInertiaRear: 1.3,
    // 200° of rim lock each way on a 13.6:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 200 / 13.6,
    // As the F1 2007's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin meets the ground 29 mm ahead of the contact patch [derived, the kinematic solver]
    ffbMechanicalTrailM: 0.0294,
    // No power steering: as the F1 2007's [est]
    ffbReferenceNm: 400,
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  gearSets: GEAR_SETS,
  // A 515 Nm clutch; the auto clutch bites at 2200 rpm and closes by 2900 [spec CLUTCH, AUTOCLUTCH], under the 3200 rpm
  // idle. At full pedal in first it holds the engine at 9000 rpm on a launch [est]. A paddle shift with an actuated
  // clutch: the actuator lets go before the engine stalls [est]
  clutch: { maxTorqueNm: 515, biteRpm: 2200, lockRpm: 2900, launchRpm: 9000, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.2, coast: 0.3, preload: 20, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
  },
  // 3600 Nm at full pedal, 55 % of it on the front [spec brakes.ini MAX_TORQUE, FRONT_SHARE], set from 47 to 66 % in the
  // garage [spec setup.ini FRONT_BIAS] in 0.5 % steps from the cockpit [spec ADJUST_STEP]. No handbrake. Carbon discs,
  // as the F1 2007's [est]
  brakes: {
    maxTorqueNm: 3600,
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
    soft: 'PhysicsTyreCompound_F1_Soft',
    medium: 'PhysicsTyreCompound_F1_Medium',
    hard: 'PhysicsTyreCompound_F1_Hard',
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
export const MCLAREN_MP4_13_ELECTRONICS = {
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
