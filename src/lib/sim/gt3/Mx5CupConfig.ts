/**
 * Global Mazda MX-5 Cup vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): a
 * naturally aspirated 2.0 L four in the front, a six-speed sequential box and rear-wheel drive, on treaded race tyres.
 * A spec one-make car: no wing, no splitter, no adjustable bias; ABS, and no traction control.
 *
 * The numbers come from PedroW.C's Global Mazda MX-5 Cup mod, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * The suspension is written as linkages (suspensions.ini TYPE=COSMIC): double wishbones at both ends, a coilover from
 * the body to the hub at each corner, standing on the upper ball joint. Its rates, lengths and preload are taken
 * through the hardpoints' own motion ratio onto the wheel (below). 54 % of the sprung weight sits on the front wheels.
 *
 * Not carried: the tyres' older load terms (DY0 / DY1, DX0 / DX1, FLEX: this tyre data is the newer kind, which reads
 * DY_REF / DX_REF at FZ0 and the LS_EXP power law instead), the brakes' heat model (one pad curve, the front's), the
 * data's wet compound (rain tyres are derived from the dry one, as on every car: see `TYRES`) and setup.ini's spring and
 * anti-roll bar ranges, which don't reach the values suspensions.ini drives on.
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
import { modBodyHeightM } from '../mod-suspension';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';
import { tcLevelsForPeak } from '../tc-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * Wheel torque (rpm → Nm) [spec power.lut]: 205 Nm at 4000 rpm, 184 Nm at 7000; the table runs on past the 7500 rpm
 * limiter to 8500
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 90],
  [500, 90],
  [1000, 120],
  [1500, 150],
  [2000, 172],
  [2500, 188],
  [3000, 198],
  [3500, 203],
  [4000, 205],
  [4500, 204],
  [5000, 200],
  [5500, 196],
  [6000, 192],
  [6500, 188],
  [7000, 184],
  [7250, 178],
  [7500, 170],
  [7750, 150],
  [8000, 130],
  [8250, 110],
  [8500, 95],
];

/**
 * Crank power (kW) as this model's curve is: ≈ 147 kW (197 hp) at 7000 rpm, ≈ 135 kW of it at the wheels, and 223 Nm of
 * crank torque at 4000 rpm [derived]. ui_car.json gives 184 bhp and 237 Nm
 */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [
  rpm,
  Number((((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3)),
]);

/** Idle [spec engine.ini MINIMUM] */
const IDLE_RPM = 780;
/** Overrun torque at the COAST_REF rpm [spec COAST_REF RPM, TORQUE] */
const COAST_REF_RPM = 7500;
const COAST_REF_NM = 90;

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 90 Nm at 7500 rpm [spec COAST_CURVE=FROM_COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [IDLE_RPM, 0],
    [COAST_REF_RPM, COAST_REF_NM],
    [8000, Number(((COAST_REF_NM * (8000 - IDLE_RPM)) / (COAST_REF_RPM - IDLE_RPM)).toFixed(3))],
  ] as LutPoints,
  // Pedal → throttle: a little more throttle than pedal in the first half [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.14],
    [0.2, 0.24],
    [0.3, 0.33],
    [0.4, 0.42],
    [0.5, 0.51],
    [0.6, 0.6],
    [0.7, 0.7],
    [0.8, 0.8],
    [0.9, 0.9],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the GT3s' [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  idleRpm: IDLE_RPM,
  // Engine 0.130 + gearbox 0.015 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.145,
  // 30 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 30,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [10000, 0],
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

/**
 * Six-speed sequential on a 2.87 final drive, no other ratios in the setup [spec drivetrain.ini]: ≈ 245 km/h in fifth
 * and ≈ 287 km/h in sixth at the 7500 rpm limiter, both past the drag-limited top speed. An up-shift is 50 ms between
 * gears with the ignition cut for the same 50 ms; the clutch stays home [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME,
 * AUTOCLUTCH UPSHIFT_PROFILE=NONE]
 */
const GEARBOX = {
  ratios: [2.748, 2.121, 1.728, 1.472, 1.256, 1.071],
  reverse: 4.696,
  finalDrive: 2.87,
  shiftTimeS: 0.05,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.06,
  // As the GT3s' [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.05,
  // Down: 60 ms between gears with an 80 % blip risen in 20 ms (the driver's, as AC's blip aid gives it: ELECTRONIC=0);
  // the clutch let out from 280 ms and home at 600 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP LEVEL 0.8, POINT_0].
  // The data has no down-shift protection and its engine takes damage from 7450 rpm [spec DAMAGE RPM_THRESHOLD], under
  // the limiter: the box keeps its own refusal from 200 rpm under it
  downshift: { neutralS: 0.06, clutchReleaseS: 0.28, clutchHomeS: 0.6, blip: { level: 0.8, riseS: 0.02 } },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 7500,
    // [spec ai.ini GEARS UP]
    upshift_rpm: 7150,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 3500,
    // Into a braking zone the auto box clicks down while the lower gear lands under 6800 rpm, past the power peak [est]
    brake_downshift_rpm: 6800,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1043;
const WHEELBASE = 2.31;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.54;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 27;
const REAR_HUB_KG = 24.5;
/** Sprung load on a front / rear corner at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/**
 * The tyres' radial rate at the 34 psi they run at hot (N/m): RATE at the 26 psi static pressure + PRESSURE_SPRING_GAIN
 * per psi [spec tyres.ini FRONT / REAR, the same]
 */
const HOT_TYRE_RATE = 202_410 + 7201 * (34 - 26);

/**
 * A corner's coilover [spec FRONT_COILOVER_0 / REAR_COILOVER_0]: vertical, from the body (POS_A) to the hub (POS_B, the
 * upper ball joint), 0.350 m long at the design position at the front and 0.307 m at the rear; RATE, with PRELOAD_FORCE
 * at that length; its stroke between MIN_LENGTH and MAX_LENGTH, whose ends stop it at END_RATE. INSTALL_RATE (4 MN/m) is
 * the mount's stiffness in series, which changes the rate by under 1 %. The hardpoints move the ball joint 0.997 m per
 * metre of wheel travel at the front and 0.983 m at the rear about static (`suspension-kinematics.ts` on the points
 * below) [derived], so at the wheel the rate is RATE × MR², the preload acts as a rod length of PRELOAD_FORCE / (RATE ×
 * MR) and the stroke's travel is its length over MR [derived]. The stops: the data's BUMPSTOP_GAP read as the end stop
 * starting 10 mm before the stroke ends, at END_RATE, and the droop stop at MAX_LENGTH [est: the reading of BUMPSTOP_GAP]
 */
interface Coilover {
  rate: number;
  preloadForce: number;
  designLength: number;
  minLength: number;
  maxLength: number;
  endRate: number;
  bumpstopGap: number;
  motionRatio: number;
  staticLoadN: number;
}
const corner = (c: Coilover) => {
  const wheelRate = c.rate * c.motionRatio ** 2;
  const rodLength = c.preloadForce / (c.rate * c.motionRatio);
  // Hub travel from the design position at static ride (+ = compressed): the load on k·(d + rod)
  const staticOffsetM = c.staticLoadN / wheelRate - rodLength;
  return {
    wheelRate: Math.round(wheelRate),
    staticOffsetM,
    bumpStopGapM: (c.designLength - c.minLength - c.bumpstopGap) / c.motionRatio - staticOffsetM,
    droopM: (c.maxLength - c.designLength) / c.motionRatio + staticOffsetM,
    endRate: Math.round(c.endRate * c.motionRatio ** 2),
  };
};
const FRONT_CORNER = corner({
  rate: 27_000,
  preloadForce: 1842,
  designLength: 0.35,
  minLength: 0.265,
  maxLength: 0.395,
  endRate: 65_000,
  bumpstopGap: 0.01,
  motionRatio: 0.9964,
  staticLoadN: FRONT_STATIC_LOAD_N,
});
const REAR_CORNER = corner({
  rate: 45_000,
  preloadForce: 975,
  designLength: 0.307,
  minLength: 0.227,
  maxLength: 0.362,
  endRate: 65_000,
  bumpstopGap: 0.01,
  motionRatio: 0.983,
  staticLoadN: REAR_STATIC_LOAD_N,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the coilovers' rates at the wheel (above), the anti-roll bars and dampers [spec
 * suspensions.ini]. At static ride the fronts sit 24 mm into their coilovers' travel from the design position and the
 * rears 27 mm; the end stops are 51 / 44 mm above that and the droop stops 69 / 83 mm below [derived]. Hardpoints are
 * [x inboard, y up, z forward] from the wheel centre [spec DJ0–DJ3 POS_A (body) / POS_B (hub), STEER_JOINT_0], in the
 * order WBCAR_TOP_FRONT, WBCAR_TOP_REAR, WBCAR_BOTTOM_FRONT, WBCAR_BOTTOM_REAR, WBTYRE_TOP, WBTYRE_BOTTOM, WBCAR_STEER,
 * WBTYRE_STEER (each wishbone's two inner points share one hub point). Camber gain and roll-centre heights are what
 * the kinematic solver gives on them at static [derived]: the front gains 7.5° of negative camber per metre of bump,
 * its roll centre 89 mm up; the rear 38.2° per metre, its roll centre 140 mm up.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // The coilover stands on the hub: its motion ratio is the hardpoints', no rocker [derived]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2.8,
    camberGainKinematic: -7.5,
    // [spec RATE × MR²]
    springs: { wheel_rate: FRONT_CORNER.wheelRate, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The coilover's end stop [spec MIN_LENGTH, BUMPSTOP_GAP, END_RATE]
    bumpStop: { range: mm(FRONT_CORNER.bumpStopGapM), rate: FRONT_CORNER.endRate, progression: 0 },
    // [spec MAX_LENGTH]
    droopTravel: mm(FRONT_CORNER.droopM),
    rollCentreHeight: 0.0885,
    // [spec ARB FRONT]
    arb: 45_000,
    // As the MX-5 GT4's, on the same arms [est]
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.38302, 0.12311, 0.1348],
      [0.38302, 0.12451, -0.1669],
      [0.4552, -0.0696, -0.0333],
      [0.4259, -0.0811, -0.39616],
      [0.15479, 0.10951, -0.0321],
      [0.1005, -0.10102, -0.0025],
      [0.4552, -0.0296, 0.0589],
      [0.0948, -0.06012, 0.11691],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -3.0,
    camberGainKinematic: -38.2,
    // [spec RATE × MR²]
    springs: { wheel_rate: REAR_CORNER.wheelRate, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // [spec MIN_LENGTH, BUMPSTOP_GAP, END_RATE]
    bumpStop: { range: mm(REAR_CORNER.bumpStopGapM), rate: REAR_CORNER.endRate, progression: 0 },
    // [spec MAX_LENGTH]
    droopTravel: mm(REAR_CORNER.droopM),
    rollCentreHeight: 0.1395,
    // [spec ARB REAR]
    arb: 12_000,
    // As the MX-5 GT4's [est]
    camberComplianceDegPerKN: 0.018,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.39022, 0.08701, 0.04129],
      [0.42022, 0.09469, -0.24111],
      [0.441, -0.0701, 0.22113],
      [0.44042, -0.08989, -0.10935],
      [0.11, 0.1122, 0],
      [0.0913, -0.10511, -0.01],
      [0.3899, -0.0384, 0.1602],
      [0.0913, -0.05342, 0.14988],
    ],
  },
  dampers_controller: {
    // The coilovers' dampers at the wheel (× MR²) [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND,
    // their thresholds 0.1 m/s]. DAMPER_LUTS=1 is set but the data has no damper tables, so these are what there is
    front: {
      base: damper(6986, 1478, 5396, 2073),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
    rear: {
      base: damper(5248, 908, 2918, 1357),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS, front and rear the same] */
const TYRE_RADIUS = 0.305;
/** Wheel centre height in the body frame [spec BASEY, both axles] */
const BASEY = -0.15;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.15 below the CG's level, plus the static offset): 0.420 m at the front, 0.419 m at the rear, so the CG rides 0.42 m
 * up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.295 m (front) and 0.291 m (rear) below the CG's level
 * [spec car.ini RIDE]: ≈ 125 / 128 mm off the ground at rest, nearly level.
 */
const FRONT_PICKUP_Y = -0.295;
const REAR_PICKUP_Y = -0.291;
const FRONT_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_TYRE_RATE, BASEY, FRONT_CORNER.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_TYRE_RATE, BASEY, REAR_CORNER.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FRONT_PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + REAR_PICKUP_Y).toFixed(4));
/** Floor plane between the pickups [spec RIDE]: the height this model reads the ride at */
const FLOOR_Y = Number(((FRONT_PICKUP_Y + REAR_PICKUP_Y) / 2).toFixed(4));
/** The body's pitch at rest (deg, + nose down) [derived] */
const STATIC_RAKE_DEG = (Math.asin((REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE) * 180) / Math.PI;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the *.lut files]: each element's CHORD × SPAN, POSITION and ANGLE, its tables × CL_GAIN / CD_GAIN
// ---------------------------------------------------------------------------

const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(5)), v]);
const scaleY = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(6))]);
/**
 * The data's tables read the element's ANGLE with the body at rest; this model's floor elements read the body's whole
 * pitch, rake included, so their tables move by the static rake less that angle [derived]
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
/** No yaw term in the data */
const NO_YAW: LutPoints = [
  [0, 1],
  [30, 1],
];
/** A table that is 1 whatever its input: no element has ground-height tables [spec LUT_GH_CL / LUT_GH_CD empty] */
const ONE: LutPoints = [
  [-10, 1],
  [10, 1],
];

/** The body's drag [spec wing_body_AOA_CD.lut]; its lift table is 0 and its CL_GAIN 0 */
const BODY_CD: LutPoints = [
  [-10, 1],
  [-2, 0.48],
  [0, 0.47],
  [2, 0.49],
  [5, 0.5],
  [8, 0.51],
  [10, 0.52],
  [30, 1],
];
const ZERO: LutPoints = [
  [-10, 0],
  [10, 0],
];
/** The front's tables [spec wing_front_AOA_CL.lut, wing_front_AOA_CD.lut] */
const FRONT_CL: LutPoints = [
  [-10, -0.2],
  [-2, 0.025],
  [0, 0.04],
  [1, 0.042],
  [2, 0.045],
  [3, 0.048],
  [4, 0.05],
  [5, 0.05],
  [6, 0.048],
  [7, 0.048],
];
const FRONT_CD: LutPoints = [
  [-10, 0],
  [-2, 0.0009],
  [0, 0],
  [1, 0.002],
  [2, 0.002],
  [3, 0.003],
  [4, 0.004],
  [5, 0.005],
  [6, 0.006],
  [7, 0.007],
];
/** The rear's tables: lift, not downforce [spec wing_rear_AOA_CL.lut, wing_rear_AOA_CD.lut] */
const REAR_CL: LutPoints = [
  [-10, -0.2],
  [-2, -0.03],
  [0, -0.02],
  [1, -0.018],
  [2, -0.017],
  [3, -0.016],
  [4, -0.015],
  [5, -0.014],
  [6, -0.014],
  [7, -0.014],
];
const REAR_CD: LutPoints = [
  [-10, 0],
  [-2, 0.0009],
  [0, 0],
  [1, 0.01],
  [2, 0.015],
  [3, 0.02],
  [4, 0.03],
  [5, 0.05],
  [6, 0.06],
  [7, 0.07],
];

/**
 * An element that reads the body's pitch, as every element of the data does (this model's floor element): each reads the
 * ride height nearest it, the body the mean
 */
const pitchElement = (o: {
  y: number;
  z: number;
  heightRef: WingData['heightRef'];
  cl: LutPoints;
  cd: LutPoints;
  clGain: number;
  cdGain: number;
}): WingData => ({
  name: 'VENTURI_FLOOR',
  // [spec CHORD 1 × SPAN 1.75, every element]
  area: 1.75,
  positionZ: o.z,
  // [spec ANGLE 1, every element]
  angleDeg: 1,
  heightRef: o.heightRef,
  lutAOA_CL: toRake(scaleY(o.cl, o.clGain), 1),
  lutAOA_CD: toRake(scaleY(o.cd, o.cdGain), 1),
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  lutYaw_CL_mult: NO_YAW,
  dragY: o.y,
});

/**
 * Three elements [spec aero.ini], all 1.75 m² at 1°. At rest CD·A ≈ 0.85 m², nearly all of it the body's, and CL·A ≈
 * 0.009 m²: 0.018 of downforce at the front, 0.009 of lift at the rear, a road car's body with no wing or splitter:
 *  - the body at the CG (0.30 m behind it, 0.23 m above): CD·A 0.84;
 *  - the front 2.0 m ahead, 0.23 m below the CG: CL·A 0.018, CD·A 0.001;
 *  - the rear 2.0 m behind, 0.33 m above: CL·A −0.009, CD·A 0.005.
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // What drag the elements don't carry acts with the body's [spec WING_0 POSITION]
  dragCentreY: 0.23,
  wings: [
    // [spec WING_0 BODY: CL_GAIN 0, CD_GAIN 1]
    pitchElement({ y: 0.23, z: -0.3, heightRef: 'mean', cl: ZERO, cd: BODY_CD, clGain: 0, cdGain: 1 }),
    // [spec WING_1 FRONT: CL_GAIN 0.25, CD_GAIN 0.25]
    pitchElement({ y: -0.23, z: 2.0, heightRef: 'front', cl: FRONT_CL, cd: FRONT_CD, clGain: 0.25, cdGain: 0.25 }),
    // [spec WING_2 REAR: CL_GAIN 0.3, CD_GAIN 0.3]
    pitchElement({ y: 0.33, z: -2.0, heightRef: 'rear', cl: REAR_CL, cd: REAR_CD, clGain: 0.3, cdGain: 0.3 }),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car (aero-wake.ts)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.30 m below the CG, from 1.70 m ahead of it to 1.60 m behind [spec
  // colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.3, frontZ: 1.7, rearZ: -1.6 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.215 m wide, R 0.305 m on a 0.2286 m rim radius, front and rear [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS]; the
 * radius grows 0.007 mm per rad/s of spin, ≈ 1.6 mm at 200 km/h [spec RADIUS_ANGULAR_K]
 */
const GEOMETRY: TyreGeometry = {
  width: 0.215,
  radius: TYRE_RADIUS,
  rimRadius: 0.2286,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 7e-6,
};

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number, perPsi: number, staticPsi: number): LutPoints =>
  [15, 20, 26, 30, 34, 38, 40, 48].map((p) => [p, Math.round(rate + perPsi * (p - staticPsi))]);

/**
 * The race tyre, the data's one dry compound [spec tyres.ini FRONT / REAR]. Its data is the newer kind: peak μ at a
 * reference load (DY_REF 1.46 sideways, DX_REF 1.48 lengthways at FZ0 2800 N) falling with load by a power law
 * (LS_EXPY / LS_EXPX); the file's DY0 / DY1, DX0 / DX1 and FLEX entries belong to the older kind and are not read. At
 * the static loads (2.7 kN front, 2.4 kN rear) that is μ ≈ 1.53 sideways. Front and rear share it, and differ in where
 * the peak comes (6.3° front, 7.0° rear) and how far past it the grip falls (to 62 % front, 72 % rear). Heat
 * capacities and cooling are this sim's GT3 slick's (the AMG's) [est]: the data's thermal constants are for another
 * tyre model.
 */
const RACE: TyresCompoundData = {
  name: 'Race',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD, WEAR_CURVE slicksGT3h_front.lut, both axles]: 95 %
  // at 32 km, 82 % at 40
  wear: {
    curve: [
      [0, 99.5],
      [0.5, 100],
      [10, 100],
      [18, 99],
      [26, 97.5],
      [32, 95],
      [36, 90],
      [40, 82],
    ],
    loadScaled: true,
  },
  front: GEOMETRY,
  rear: GEOMETRY,
  modelData: {
    // [spec DY_REF, DX_REF at FZ0; LS_EXPY, LS_EXPX]
    Dy0: 1.46,
    Dx0: 1.48,
    lsExpY: 0.7094,
    lsExpX: 0.7755,
    Fz0: 2800,
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the combined-slip
    // exponent [spec: the data leaves COMBINED_FACTOR at its default, 2], the longitudinal stiffness [spec CX_MULT] and
    // the grip lost to sliding speed [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.22,
    friction_limit_angle: 6.3,
    peakSlipLoadGain: 0.0172,
    peakSlipPressureGain: 0.37,
    combinedExponent: 2,
    longStiffnessMult: 1.07,
    speedSensitivity: 0.003223,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.3, 1.07),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.62,
    falloff_slope: 7.5,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.045,
    relaxationLengthY: 0.045,
    // 10 N + 0.000663 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.01,
    rollingResistanceSpeedSq: 6.63e-7,
    // [spec ROLLING_RESISTANCE_SLIP 5020, per thousand]
    rollingResistanceSlipGain: 5.02,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.06,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tcurve_slicksGT3h.lut, both axles]: full from 77 to 99 °C, 72 % at 0 °C
    thermalPerformanceCurve: [
      [0, 0.72],
      [20, 0.82],
      [40, 0.88],
      [60, 0.95],
      [70, 0.98],
      [77, 1],
      [90, 1],
      [99, 1],
      [120, 0.97],
      [140, 0.93],
      [160, 0.88],
      [200, 0.75],
      [250, 0.55],
      [300, 0.4],
    ],
    // The curve's full span [derived]
    optimalTempC: [77, 99],
    // [spec THERMAL_FRONT / _REAR GRAIN_GAIN, GRAIN_GAMMA, BLISTER_GAIN, BLISTER_GAMMA]; the graining wears off as the
    // tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the AMG's slicks [est]
    surfaceHeatCapacity: 1800,
    coreHeatCapacity: 11000,
    slipHeatShare: 0.35,
    hysteresis: 0.0084,
    surfaceToCore: 40,
    surfaceCooling: [5, 0.6],
    coreCooling: [4, 0.1],
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 90,
    pressureHeat: { slipGain: 0.45, crownGain: 0.62 },
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: 34,
    // [spec PRESSURE_STATIC], set cold in the garage
    setPsi: 26,
    pressureSpringCurve: pressureSpring(202_410, 7201, 26),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.4,
    pressureGripSensitivity: 1.0,
    // 0.45 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.0045,
    // Set in the garage's 25 °C [est]; no blankets in the data, the GT cars' 60 °C [est]
    coldRefC: 25,
    blanketC: 60,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]; no DCAMBER_LUT
    camberGain: 0.107,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.7,
    dcamber1: -8,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The rear: its own peak slip angle and fall-off past it [spec REAR FRICTION_LIMIT_ANGLE, FALLOFF_LEVEL, FALLOFF_SPEED]
  rearOverride: {
    modelData: {
      friction_limit_angle: 7.0,
      slip_ratio_limit: peakSlipRatio(7.0, 1.07),
      falloff_level: 0.72,
      falloff_slope: 5.5,
    },
  },
};

/**
 * The race tyre in all three dry slots, and rain tyres on its carcass [est]. The data's own wet compound (FRONT_1 /
 * REAR_1) is written to have more grip than the dry tyre, ≈ 1.15 ×, for a host that takes the wet road's grip off on top;
 * this sim's rain tyres take their water response from `wetTraits`, so they are derived from the dry tyre, as every
 * car's are
 */
const TYRES = {
  PhysicsTyreCompound_GT3_Hard: RACE,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(RACE, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(RACE, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Equivalent box 1.60 × 0.94 × 3.69 m [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const MX5_CUP_CONFIG = {
  screenName: 'Global Mazda MX-5 Cup',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.525,
    trackWidthRear: 1.51,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(0.94, 3.69), roll: box(1.6, 0.94), yaw: box(1.6, 3.69) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 1.45 m behind the CG and 0.10 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.1, z: -1.45 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.11,
    wheelInertiaRear: 1.11,
    // 486° of rim lock each way on a 15.5:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 486 / 15.5,
    // Rack, tie-rod and upright flex under lateral load, as the GT3s' [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 8.0° and meets the ground 26 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.026,
    // The road car's electric power steering on the 15.5:1 rack [est, as the GT3s']
    powerSteering: { steeringRatio: 15.5, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // A 300 Nm full-force scale puts an autopilot lap of RISE Motordrome's short lap at p98 0.66, never clipped, in the
    // GT cars' 0.5-0.7; at the autopilot's full pace 0.82, beside the GT4's 0.86 [est]
    ffbReferenceNm: 300,
    // The body's plan at barrier height, measured from mx5-cup.glb (`scripts/cars/measure-car-plans.ts`): 3.91 m long
    bodyPlan: [[0.00, 1.91], [0.43, 1.89], [0.82, 1.53], [0.94, -0.04], [0.86, -1.45], [0.45, -1.98], [0.00, -2.00]],
    // Torsional stiffness between the axle structures: a small open steel unibody with a welded cage [est, as the GT4's]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 20_000, torsionalDampingNmsPerDeg: 200, frontRollInertiaShare: 0.5 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 300 Nm clutch; the auto clutch bites from 1200 rpm and closes by 1800 [spec CLUTCH, AUTOCLUTCH MIN_RPM, MAX_RPM]
  clutch: { maxTorqueNm: 300, biteRpm: 1200, lockRpm: 1800, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]: locks hard on the throttle, little off
  // it, almost no preload
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.85, coast: 0.12, preload: 1, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel halfshafts with CV joints, as the GT3s' [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // 2050 Nm at full pedal, 64 % of it on the fronts, not adjustable in the cockpit [spec brakes.ini MAX_TORQUE,
  // FRONT_SHARE, COCKPIT_ADJUSTABLE 0], no handbrake. The pads grip 65 % cold, 95 % at 150 °C and fully at 350 °C,
  // falling to 85 % at 650 and 50 % at 800 [spec TEMPS_FRONT PERF_CURVE; the rear's falls a little sooner]. Iron discs
  // [est]; 35 °C out of the garage, as the GT cars'
  brakes: {
    maxTorqueNm: 2050,
    front_bias: 0.64,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.65],
      [150, 0.95],
      [350, 1],
      [550, 0.97],
      [650, 0.85],
      [800, 0.5],
    ],
    garageDiscTempC: 35,
    discStartTempC: 195,
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_GT3_Hard',
    medium: 'PhysicsTyreCompound_GT3_Hard',
    hard: 'PhysicsTyreCompound_GT3_Hard',
    intermediate: 'PhysicsTyreCompound_GT3_Intermediate',
    wet: 'PhysicsTyreCompound_GT3_Wet',
  },
} satisfies CarPhysicsConfig;

/**
 * The race tyre's peak brake slip on the fronts, which carry 64 % of the braking, and its peak drive slip on the driven
 * rears, as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`): the rears peak later (7.0°
 * against 6.3°), at 10.3 % braking slip against the fronts' 9.35 %
 */
const PEAK_BRAKE_SLIP = 0.0935;
const PEAK_DRIVE_SLIP = 0.1296;
/** No traction control in the data (TRACTION_CONTROL PRESENT 0): the driver's levels are the scale's own */
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP);

/**
 * Driver aids [spec electronics.ini]: ABS at 10.5 % slip, cycling at 333 Hz; no traction control (TRACTION_CONTROL
 * PRESENT 0), so Pro races without it. The ABS levels are on the one scale every car shares (abs-levels.ts), from the
 * tyre's peak brake slip [derived]; the TC levels, for the assisted presets only, on the TC scale (tc-levels.ts). The
 * lateral and rear-slide TC terms are the GT3s' [est]
 */
export const MX5_CUP_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.105,
  absRateHz: 333,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.075,
  tcRateHz: 170,
  tcMinSpeedKmh: 35,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
  // The ramp diff locks at 0.85 x the torque under power: through a tight turn it drives the inside rear ahead of the
  // ground and the outside one behind it. Read on the faster wheel, that scrub was wheelspin to the TC, which cut the
  // drive out of every hairpin (0-50 km/h on a 0.3 steer: 8.0 s on TC 5, 4.3 s off); on the axle's mean it is not
  tcAxleMeanSlip: true,
};
