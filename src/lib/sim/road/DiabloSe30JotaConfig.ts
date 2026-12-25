/**
 * Lamborghini Diablo SE30 Jota (1995) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): the SE30 with its Jota kit, a 5.7 l V12 behind the driver, a five-speed manual and rear-wheel
 * drive on street tyres.
 *
 * The numbers come from A3DR's "Lamborghini Diablo SE30 Jota" mod, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics); the file and key are named where it helps
 *  - [derived]  computed from other values in this file, or solved from the data's linkage
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * The data builds each corner as a linkage: double wishbones (the rear's upper arm two separate links), one coilover a
 * corner at the front and two at the rear, each on its own lever, and a rubber bushing spring at the hub. Its springs,
 * dampers and bump rubbers sit on those levers, so their rates at the wheel are solved here from the hardpoints (a rigid
 * hub on its links, the coilovers' lengths against wheel travel): the spring, rocker leverage, bump rubber and damper
 * values below are that solution fitted to this model's corner, and say so. The chassis is two bodies on a torsion
 * hinge, which `chassisTorsion` carries.
 *
 * Traction control (electronics.ini PRESENT 1, its three positions 12 / 10 / 8 % wheelspin), no ABS. One tyre, the
 * Pirelli P Zero street tyre, 235/40 ZR17 front and 335/35 ZR18 rear, in every slot: a road car has no slicks or rain
 * tyres to change to.
 *
 * Not carried: the tyres' grip falloff and its speed against temperature (FALLOFF_LEVEL_CURVE / FALLOFF_SPEED_CURVE:
 * their values at the 85 °C working temperature are used), the self-aligning torque shape (SAT_*), the data's own tyre
 * heat model (this sim's), the proportioning valve's pressure-dependent bias (the bias at full pedal is used), the
 * second traction-control stage's shaping (TRACTION_CONTROL_2) and the cockpit-adjustable rear bar's harder settings.
 *
 * Judged against the figures the car was sold and auctioned with: 596 CV (Lamborghini, "Lamborghini Diablo: celebrating
 * 35 years of an icon", https://media.lamborghini.com/english/heritage/lamborghini-diablo--celebrating-35-years-of-an-icon/s/ca5da944-1cc1-4288-9756-fc3b770afc15),
 * 0–60 mph in 3.8 s, 0–100 mph in 9.1 s and 211 mph (RM Sotheby's, lot 194 at Monaco 2016,
 * https://rmsothebys.com/auctions/mc16/lots/r194-1995-lamborghini-diablo-se30-jota/). On its data it makes 603 CV at the
 * crank and runs 0–60 mph in 4.1 s, 0–100 mph in 7.8 s and 354 km/h flat out: slower off the line, quicker to 100 mph
 * and 4 % faster at the top than those figures. Its handling and lap times are parity with the mod's data only.
 */
import type { LutPoints } from '../lut';
import type {
  AeroData,
  CarPhysicsConfig,
  DamperSettingsUnits,
  PerformanceModeData,
  PerformanceModeName,
  SuspensionsData,
  TyreGeometry,
  TyresCompoundData,
} from '../f12026-car/F12026CarConfig';
import type { WetTyreTraits } from '../wet-tyres';
import { modBodyHeightM } from '../mod-suspension';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../tc-levels';

/** Driveline efficiency: the data's torque table is at the wheels after a 13 % loss [spec engine.ini POWER_CURVE note] */
const DRIVELINE_EFFICIENCY = 0.87;

/**
 * Wheel torque curve (rpm → Nm) [spec engine_Diablo_SE30_Jota.lut]: 557 Nm at 4800 rpm, 508 Nm at 7132–7200, so ≈ 640
 * Nm and ≈ 444 kW (595 bhp) at the crank, the figures the car was sold with
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 200],
  [500, 260],
  [1000, 310],
  [1500, 354],
  [2000, 390],
  [2429.5, 410],
  [2609.1, 424],
  [2896.8, 436.8],
  [3052.5, 447.6],
  [3160.7, 450.4],
  [3309.5, 440.5],
  [3417.7, 438.8],
  [3559.8, 446],
  [3749.5, 469.5],
  [3871.4, 484],
  [3993.2, 491.1],
  [4121.9, 505.5],
  [4243.9, 527.1],
  [4379.3, 537.9],
  [4534.8, 543],
  [4690.4, 553],
  [4800, 557],
  [4917.2, 556.2],
  [5123.6, 552],
  [5245.3, 550.9],
  [5495.6, 549.3],
  [5854.2, 550],
  [6067.2, 546.8],
  [6307.3, 537.9],
  [6496.6, 521],
  [6692.6, 506.7],
  [6888.7, 505],
  [7132.1, 508],
  [7200, 508],
  [7300, 505],
  [7400, 498],
  [7500, 487],
  [8000, 405],
  [8500, 320],
  [9000, 233],
  [9500, 145],
  [10000, 55],
  [10300, 0],
];

/** Crank power (kW) at the curve's points [derived] */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Overrun torque on the data's line, 207 Nm at 7000 rpm rising from nothing at −9000 rpm [spec COAST_REF,
  // NON_LINEARITY 0, ENGINE_DATA MINIMUM]: 168 Nm at 4000, 217 at the limiter. Its ≈ 130 Nm at idle is held there by the
  // data's throttle script; this model has no such idle control, so the drag fades to nothing at the 1100 rpm idle
  // under 2000 rpm [est]
  coastCurve: [
    [0, 0],
    [1100, 0],
    [2000, 142.3],
    [7000, 207],
    [10300, 249.7],
  ] as LutPoints,
  // Pedal → torque: the data's throttle script, a normalised sigmoid tanh(k·pedal / 2) / tanh(k / 2) with k = 2.5 ×
  // (7750 / rpm)^1.5 [spec script.lua, THROTTLE_LUA THROTTLE_GAMMA, THROTTLE_SLOPE]; this model's pedal map has no rpm,
  // so it is taken at 6000 rpm, the middle of the car's working range (k 3.67) [derived]. Quicker at low rpm and softer
  // near the limiter in the data
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.191],
    [0.2, 0.37],
    [0.3, 0.527],
    [0.4, 0.658],
    [0.5, 0.763],
    [0.6, 0.843],
    [0.7, 0.903],
    [0.8, 0.946],
    [0.9, 0.978],
    [1, 1],
  ] as LutPoints,
  // [spec THROTTLE_LUA IDLE_RPM]
  idleRpm: 1100,
  // Engine 0.205 + gearbox 0.016 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.221,
  // 42 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: Number((1 / 42).toFixed(4)),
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
 * Five-speed manual on a 3.834 final drive [spec drivetrain.ini]: 114 km/h in first and 390 in fifth at the 7750 rpm
 * limiter on the rear tyres' radius; the drag holds it near 345 km/h, short of that. An up-shift is 250 ms between gears with the throttle cut for all of it [spec
 * CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
 */
const GEARBOX = {
  ratios: [2.312, 1.524, 1.125, 0.888, 0.676],
  reverse: 2.125,
  finalDrive: 3.834,
  shiftTimeS: 0.25,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.25,
  shiftTorqueFraction: 0,
  upshiftNeutralS: 0.25,
  upshiftCutS: 0.25,
  upshiftCutLift: true,
  // Down: 250 ms between gears with the driver's half-throttle blip rising over 100 ms, the clutch let out from 200 ms
  // and home at 300 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP]
  downshift: { neutralS: 0.25, clutchReleaseS: 0.2, clutchHomeS: 0.3, blip: { level: 0.5, riseS: 0.1 } },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 7750,
    // Each gear pulls harder than the next all the way to the limiter [derived torque table, ratios]: the data's
    // automatic box changes up at 7600 [spec AUTO_SHIFTER UP, ai.ini GEARS UP]
    upshift_rpm: 7600,
    // [spec AUTO_SHIFTER DOWN, ai.ini GEARS DOWN]
    downshift_rpm: 4000,
    // Into a braking zone the auto box clicks down while the lower gear lands under 7000 rpm, short of the 7300 rpm
    // power peak [est]
    brake_downshift_rpm: 7000,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1525;
const WHEELBASE = 2.695;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.4;
const FRONT_HUB_KG = 45;
const REAR_HUB_KG = 55;
/** Load on a front / rear tyre at rest (N) [derived] */
const FRONT_CORNER_N = (MASS * 9.81 * FRONT_WEIGHT) / 2;
const REAR_CORNER_N = (MASS * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at the 40 psi each runs at hot (N/m): RATE at the 33 psi static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const FRONT_HOT_TYRE_RATE = 263_460 + 8720 * (40 - 33);
const REAR_HOT_TYRE_RATE = 341_270 + 11_440 * (40 - 33);
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * The corners [derived suspensions.ini, a rigid hub solved on its links]. Hardpoints are [x inboard, y up, z forward]
 * from the tyre's centre, which sits RIM_OFFSET (39 / 64 mm) inboard of the data's hub reference: the data's tracks
 * (1.618 / 1.768 m at the hubs) are 1.540 / 1.640 m at the tyres. The rear's upper arm is two links whose outer ends are
 * 145 mm apart on the upright; it is solved here as one wishbone on their inner pivots with its ball joint between their
 * outer ends, which gives the camber curve and roll centre within 1.5 °/m and a few millimetres of the two links'.
 *
 * Springs: the front coilover works at 0.599 of the wheel's travel, its leverage growing as the arm rises (0.557 at
 * 40 mm of droop, 0.645 at the bump stop), with the hub's rubber bushing spring (10 088 N/m) beside it; each rear one
 * at 0.718, all but constant. Their force against wheel travel (the coil's RATE in series with its INSTALL_RATE, its
 * preload carrying the corner at rest, the bushing in parallel) is fitted with this model's spring and rocker
 * leverage (`rockerProgressivityPerM`) within 4 N over the working travel, from 40 mm of droop to the bump stop.
 *
 * Stops: the coilovers' bump rubbers (bumpstops_bumprubber_front / _rear.lut, 25 mm of rubber 22 mm up the damper)
 * touch at 35 / 31 mm of wheel travel and are solid at 73 / 65 mm; their force at the wheel is fitted with this
 * model's rubber (rate and progression) and a second stop where it stiffens. The dampers top out (MAX_LENGTH) at 110 /
 * 83 mm of droop.
 *
 * Dampers: the data's tables (dampers_*_bs_0 / _rs_0.lut, the same at every coilover) as a two-stage damper at the
 * damper's shaft, bump 3368 Ns/m to 0.125 m/s then 665, rebound 18 660 Ns/m to 0.053 m/s then 2706, taken to the wheel
 * by the leverage squared (front 0.359, rear 2 × 0.516), the knees by the leverage.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [derived: the fit above; the arm's own leverage grows 1.99 per m, the bushing spring's not at all]
    rockerProgressivityPerM: 1.225,
    // [spec STATIC_CAMBER]
    staticCamber: -0.31,
    camberGainKinematic: -14.2,
    springs: { wheel_rate: 33_529, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    bumpStop: { range: 0.0354, rate: 5000, progression: 1_200_000, hardStop: { range: 0.0634, rate: 900_000 } },
    droopTravel: 0.1099,
    rollCentreHeight: -0.006,
    // [spec ARB FRONT, at the wheel: FRONT_MOTION_RATIO 1]
    arb: 23_798,
    camberComplianceDegPerKN: 0.13,
    hardpoints: [
      [0.29106, 0.1155, 0.1679],
      [0.28974, 0.09306, -0.1008],
      [0.42042, -0.14454, 0.26775],
      [0.42042, -0.14454, -0.07403],
      [0.08514, 0.12474, -0.0144],
      [0.0495, -0.12507, 0.01418],
      [0.39237, -0.03069, 0.1134],
      [0.05775, -0.00693, 0.13671],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [derived: the fit above]
    rockerProgressivityPerM: 0.024,
    // [spec STATIC_CAMBER]
    staticCamber: -0.01,
    camberGainKinematic: -26.7,
    springs: { wheel_rate: 54_607, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    bumpStop: { range: 0.0306, rate: 10_000, progression: 3_900_000, hardStop: { range: 0.0546, rate: 800_000 } },
    droopTravel: 0.0829,
    rollCentreHeight: 0.103,
    // The softest of the cockpit's three rear-bar settings, the data's default [spec ARB REAR, setup.ini ARB_R]
    arb: 8926,
    camberComplianceDegPerKN: 0.11,
    latToeComplianceDegPerKN: 0.07,
    longToeComplianceDegPerKN: 0.06,
    hardpoints: [
      [0.39218, 0.12065, 0.23157],
      [0.39281, 0.10017, -0.01178],
      [0.52794, -0.07749, 0.32116],
      [0.52794, -0.11025, -0.10509],
      [0.14034, 0.12207, -0.01162],
      [0.126, -0.10364, 0.093],
      [0.52794, -0.11025, -0.10509],
      [0.126, -0.11844, -0.08184],
    ],
  },
  dampers_controller: {
    front: {
      base: damper(1209, 239, 6700, 971),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.208,
      fastReboundThresholdMs: 0.088,
    },
    rear: {
      base: damper(3472, 686, 19_238, 2790),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.174,
      fastReboundThresholdMs: 0.0734,
    },
  },
};

/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.14 at both ends). The coilovers' preloads are set for the driver's weight (their PRELOAD notes: "Driver +0.006 @
 * wheel"), so with the driver aboard the car rests at the position its hardpoints are drawn at [spec BASEY, RADIUS,
 * RATE; derived]. The ride-height pickups sit 0.291 m (front) and 0.306 m (rear) below the CG's level [spec RIDE].
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(0.3099, FRONT_CORNER_N / FRONT_HOT_TYRE_RATE, -0.14, 0);
const REAR_BODY_HEIGHT = modBodyHeightM(0.3459, REAR_CORNER_N / REAR_HOT_TYRE_RATE, -0.14, 0);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT - 0.291).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT - 0.306).toFixed(4));

/** No ground-height tables in the data (empty.lut): × 1 */
const FLAT: LutPoints = [
  [0, 1],
  [0.3, 1],
];

/**
 * The aero elements [spec aero.ini, their gains folded in]: the body's drag, CD 0.31 on 1.95 m² (CD·A 0.60 m², no lift:
 * its CL_GAIN is 0), 0.1 m above the CG; a front element of CL 0.132 on 1 m², 2.18 m ahead of the CG; and the rear
 * element, whose angle is the engine cover's Gurney flap (setup.ini WING_2, 0–8 in steps of 4): CL 0.005 and no drag
 * as it comes, CL 0.125 and CD 0.02 at 8, 1.62 m behind the CG. The two side-force fins (FIN_0 / FIN_1, 1 m² each, 1.62 m
 * ahead of and 1.08 m behind the CG) give 2.43 m² of side force per radian of sideslip, centred 1.12 m ahead of the CG
 * [derived]: a road car's body, which yaws further into a slide rather than out of it.
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: Number((0.31 * 1.95).toFixed(4)),
  // [spec WING_0 POSITION]
  dragCentreY: 0.1,
  wings: [
    {
      name: 'FRONT_WING',
      area: 1,
      positionZ: 2.1809,
      angleDeg: 0,
      heightRef: 'front',
      // 0.12 × CL_GAIN 1.1 at any angle [spec aero_front_AOA_CL.lut]
      lutAOA_CL: [
        [-10, 0.132],
        [10, 0.132],
      ],
      lutAOA_CD: [
        [-10, 0],
        [10, 0],
      ],
      lutGH_CL_mult: FLAT,
      lutGH_CD_mult: FLAT,
    },
    {
      name: 'REAR_WING',
      area: 1,
      positionZ: -1.6192,
      angleDeg: 0,
      heightRef: 'rear',
      // [spec aero_rear_AOA_CL.lut, aero_rear_AOA_CD.lut, CL_GAIN / CD_GAIN 1]
      lutAOA_CL: [
        [0, 0.005],
        [4, 0.055],
        [8, 0.125],
      ],
      lutAOA_CD: [
        [0, 0],
        [4, 0.01],
        [8, 0.02],
      ],
      lutGH_CL_mult: FLAT,
      lutGH_CD_mult: FLAT,
    },
  ],
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  // The floor plane between the two ride-height pickups [spec RIDE]
  floorOffsetY: -Number((CG_HEIGHT - 0.5 * (FRONT_TARGET_HEIGHT + REAR_TARGET_HEIGHT)).toFixed(4)),
  sideForceSlopeArea: 2.43,
  sideForcePosZ: 1.12,
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  // A closed body loses more of its drag in a tow than an open-wheeler (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  airDensity: 1.225,
};

/**
 * 235/40 ZR17 front and 335/35 ZR18 rear, R 0.3099 / 0.3459 m on 0.2358 / 0.2485 m rim radii; the radius grows 0.01 mm
 * per rad/s of spin [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS, RADIUS_ANGULAR_K]
 */
const FRONT_TYRE: TyreGeometry = { width: 0.235, radius: 0.3099, rimRadius: 0.2358, verticalRateScale: 1, radiusGrowthPerRadS: 1e-5 };
const REAR_TYRE: TyreGeometry = { width: 0.335, radius: 0.3459, rimRadius: 0.2485, verticalRateScale: 1, radiusGrowthPerRadS: 1e-5 };

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / 1.2;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the 33 psi static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number, perPsi: number): LutPoints =>
  [15, 20, 25, 33, 40, 45, 50].map((p) => [p, Math.round(rate + perPsi * (p - 33))]);

/** Peak μ against load (N), the tables to 20 kN [spec tire_PZ_*.lut; past 20 kN they flatten out at ≈ 0.6–1.0] */
const FRONT_LAT: LutPoints = [
  [0, 1.241],
  [1000, 1.196],
  [2000, 1.153],
  [3000, 1.11],
  [4000, 1.068],
  [5000, 1.027],
  [6000, 0.988],
  [7000, 0.952],
  [8000, 0.917],
  [9000, 0.885],
  [10000, 0.855],
  [12000, 0.801],
  [14000, 0.757],
  [16000, 0.72],
  [20000, 0.667],
];
const FRONT_LONG: LutPoints = [
  [0, 1.278],
  [1000, 1.245],
  [2000, 1.213],
  [3000, 1.181],
  [4000, 1.15],
  [5000, 1.12],
  [6000, 1.091],
  [7000, 1.064],
  [8000, 1.038],
  [9000, 1.014],
  [10000, 0.992],
  [12000, 0.953],
  [14000, 0.92],
  [16000, 0.893],
  [20000, 0.853],
];
const REAR_LAT: LutPoints = [
  [0, 1.367],
  [1000, 1.331],
  [2000, 1.295],
  [3000, 1.26],
  [4000, 1.226],
  [5000, 1.193],
  [6000, 1.161],
  [7000, 1.13],
  [8000, 1.101],
  [9000, 1.073],
  [10000, 1.048],
  [12000, 1.001],
  [14000, 0.962],
  [16000, 0.928],
  [20000, 0.878],
];
const REAR_LONG: LutPoints = [
  [0, 1.408],
  [1000, 1.383],
  [2000, 1.357],
  [3000, 1.332],
  [4000, 1.308],
  [5000, 1.284],
  [6000, 1.261],
  [7000, 1.24],
  [8000, 1.219],
  [9000, 1.2],
  [10000, 1.181],
  [12000, 1.148],
  [14000, 1.12],
  [16000, 1.097],
  [20000, 1.061],
];

/**
 * Lateral grip against camber (degrees, negative: the tyre's top leaning into the force), as the data's tables are
 * [spec DCAMBER_LUT tire_camber_dy_4_A.lut front, tire_camber_dy_3_B.lut rear]: 7 % more at 4° leaning in on the front,
 * 12 % more at 3° on the rear, less either side
 */
const FRONT_CAMBER: LutPoints = [
  [-30, 0.725],
  [-20, 0.82],
  [-10, 0.947],
  [-8, 0.982],
  [-6, 1.023],
  [-5, 1.045],
  [-4, 1.07],
  [-3, 1.052],
  [-2, 1.035],
  [-1, 1.018],
  [0, 1],
  [1, 0.983],
  [2, 0.967],
  [3, 0.952],
  [5, 0.926],
  [10, 0.87],
  [20, 0.77],
  [30, 0.685],
];
const REAR_CAMBER: LutPoints = [
  [-30, 0.725],
  [-20, 0.82],
  [-10, 0.94],
  [-8, 0.97],
  [-6, 1.003],
  [-5, 1.022],
  [-4, 1.055],
  [-3, 1.12],
  [-2, 1.055],
  [-1, 1.02],
  [0, 1],
  [1, 0.98],
  [2, 0.965],
  [3, 0.95],
  [5, 0.925],
  [10, 0.87],
  [20, 0.77],
  [30, 0.685],
];

/**
 * A road tyre's tread clears water well, unlike a slick, and grips on a wet road at about two thirds of its dry level
 * [est, as the other road cars']; it is its own dry tyre, so the grip tables and working window stay as they are. 8 mm
 * of tread new [spec tyres.ini TREAD_DEPTH note]
 */
const STREET_TYRE_TRAITS: WetTyreTraits = {
  dryGrip: 1,
  wetGrip: 0.7,
  clearMm: 2.2,
  treadDepthMm: 8,
  tempShiftC: 0,
  dryWearScale: 1,
  dryHeatScale: 1,
  wetWearScale: 0.7,
};

/** Heat capacities and cooling: the other road cars' street tyre's, by tread width (235 against 195 mm) [est] */
const TREAD_SCALE = 0.235 / 0.195;

/**
 * The P Zero [spec tyres.ini FRONT / REAR, the only compound]: peak μ from the load tables, 1.11 lateral and 1.18
 * longitudinal on the fronts at 3 kN, 1.26 / 1.33 on the wider rears; peaking at 7.25° (front) and 7.0° (rear) of slip,
 * earlier on a soft tyre, and falling steeply to 68 % past it.
 */
const STREET_COMPOUND: TyresCompoundData = {
  name: 'Street',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_Road_Street',
  wetTraits: STREET_TYRE_TRAITS,
  // Grip (% of new) against km slid, counted by the load [spec tire_wear_dy_road_50.lut, VIRTUALKM USE_LOAD]
  wear: {
    curve: [
      [0, 100],
      [1, 100],
      [5, 99.7],
      [10, 99.4],
      [15, 98.5],
      [20, 97.8],
      [25, 97],
      [30, 96],
      [40, 93.5],
      [50, 90],
    ],
    loadScaled: true,
  },
  front: FRONT_TYRE,
  rear: REAR_TYRE,
  modelData: {
    // The tables at FZ0 3000 N, and the power law they replace, fitted to them from 1 to 9 kN [spec FZ0, DY_CURVE,
    // DX_CURVE; derived]
    Dy0: 1.11,
    Dx0: 1.181,
    lsExpY: 0.8631,
    lsExpX: 0.9063,
    Fz0: 3000,
    dyCurve: FRONT_LAT,
    dxCurve: FRONT_LONG,
    // A brush tyre on the mod's own shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], no growth with load and
    // an earlier peak on a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the plain cubic [spec XMU 0], the combined-slip
    // exponent and longitudinal stiffness [spec COMBINED_FACTOR, CX_MULT], no grip lost to sliding speed [spec
    // SPEED_SENSITIVITY]
    curve: 'brush',
    friction_limit_angle: 7.25,
    peakSlipLoadGain: 0,
    peakSlipPressureGain: -0.15,
    curveFullness: 0,
    combinedExponent: 2.1,
    longStiffnessMult: 1.2,
    speedSensitivity: 0,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 4.2,
    slip_ratio_limit: peakSlipRatio(7.25),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // Past the peak the grip falls to 68 %, steeply [spec FALLOFF_LEVEL, FALLOFF_SPEED; at 85 °C on their curves]
    use_slip_falloff: true,
    falloff_level: 0.68,
    falloff_slope: 10,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.09,
    relaxationLengthY: 0.09,
    // 10 N + 0.0002 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.01,
    rollingResistanceSpeedSq: 2e-7,
    // A street tyre scrubs: at the peak slip, and no more past it [spec ROLLING_RESISTANCE_SLIP]
    rollingResistanceSlipGain: 0.8,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 260,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.015,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tire_heat_road_85_mu.lut, front and rear the same]: full at 85 °C, 70 %
    // stone cold, 91 % at 150
    thermalPerformanceCurve: [
      [0, 0.7],
      [10, 0.755],
      [20, 0.81],
      [30, 0.865],
      [40, 0.915],
      [50, 0.953],
      [60, 0.979],
      [70, 0.993],
      [80, 0.999],
      [85, 1],
      [90, 0.999],
      [100, 0.993],
      [120, 0.969],
      [150, 0.91],
      [200, 0.79],
      [250, 0.67],
      [300, 0.55],
    ],
    // The curve's top, within 0.1 % [derived]
    optimalTempC: [80, 90],
    // No graining or blistering [spec THERMAL_FRONT / _REAR GRAIN_GAIN, BLISTER_GAIN 0]
    tread: { grainGain: 0, grainGamma: 1, blisterGain: 0, blisterGamma: 1, wearOffWithSlip: true },
    // Pressure moves the heat: the sliding heat and the crown against the shoulders [ref], the rolling heat by
    // PRESSURE_RR_GAIN [spec]
    pressureHeat: { slipGain: 0.5, crownGain: 0.05 },
    surfaceHeatCapacity: Math.round(1100 * TREAD_SCALE),
    coreHeatCapacity: Math.round(6600 * TREAD_SCALE),
    slipHeatShare: 0.35,
    hysteresis: 0.0028,
    surfaceToCore: 40,
    surfaceCooling: [Number((5 * TREAD_SCALE).toFixed(2)), Number((0.6 * TREAD_SCALE).toFixed(2))],
    // Through the sidewalls; the rest of the carcass's heat leaves through the gas and the rim [est]
    coreCooling: [Number((4 * TREAD_SCALE).toFixed(2)), Number((0.1 * TREAD_SCALE).toFixed(2))],
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 85,
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: 40,
    // [spec PRESSURE_STATIC], set cold
    setPsi: 33,
    pressureSpringCurve: pressureSpring(263_460, 8720),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.6,
    pressureGripSensitivity: 1.0,
    // 0.2 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.002,
    // Set cold in the garage; the core leaves it at 40 °C, the warmth of the drive to the track [spec ADDITIONAL1
    // BLANKETS_TEMP and its note]
    coldRefC: 25,
    blanketC: 40,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1, DCAMBER_LUT]
    camberGain: 0.1,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.1,
    dcamber1: -13,
    dcamberLut: FRONT_CAMBER,
    // 2 % less drive and braking grip at 3° [spec DX_CAMBER_REF, DX_CAMBER_MULT; derived]
    dcamber0_x: 0,
    dcamber1_x: -7.3,
  },
  // The wider rear: its own load tables, peak slip, relaxation, radial damping, rate and camber table [spec REAR]
  rearOverride: {
    modelData: {
      Dy0: 1.26,
      Dx0: 1.332,
      lsExpY: 0.9022,
      lsExpX: 0.9351,
      Fz0: 3000,
      dyCurve: REAR_LAT,
      dxCurve: REAR_LONG,
      friction_limit_angle: 7,
      slip_ratio_limit: peakSlipRatio(7),
      relaxationLengthX: 0.085,
      relaxationLengthY: 0.085,
      verticalDamping: 370,
    },
    pressureData: {
      pressureSpringCurve: pressureSpring(341_270, 11_440),
    },
    camberData: { dcamberLut: REAR_CAMBER },
  },
};

/** Equivalent box 1.64 × 0.995 × 3.97 m [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const DIABLO_SE30_JOTA_CONFIG = {
  screenName: 'Lamborghini Diablo SE30 Jota',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE; TRACK less twice RIM_OFFSET]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.54,
    trackWidthRear: 1.64,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(0.995, 3.97), roll: box(1.64, 0.995), yaw: box(1.64, 3.97) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.25 m behind the CG and 0.2 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.2, z: -0.249 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.3,
    wheelInertiaRear: 1.75,
    // 576° of rim lock each way on a 23.49:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: Number((576 / 23.49).toFixed(2)),
    // A 1990s road car's rubber-bushed rack and front suspension [est]
    steerComplianceDegPerKN: 0.3,
    // The kingpin (lower → upper ball joint) leans back 6.5° and in 8.1°, and meets the ground 35 mm ahead of the contact
    // patch [derived]
    ffbMechanicalTrailM: 0.035,
    // Full force at 400 Nm of rack torque: its autopilot lap of RISE Motordrome's short layout peaks at 240 Nm (98th
    // percentile), set at 0.6 of full force as on the game's other cars (`scripts/mods/lib/ffb-fit.ts`)
    ffbReferenceNm: 400,
    // The body's plan at barrier height, measured from lamborghini-diablo-se30-jota.glb (`scripts/cars/measure-car-plans.ts`)
    bodyPlan: [[0.00, 2.29], [0.46, 2.25], [0.77, 2.14], [1.08, 0.79], [0.94, -2.01], [0.81, -2.18], [0.00, -2.23]],
    // The two bodies of the data's chassis, hinged along the car: the front 530 kg, the rear 795 [spec BODY_4_MASS], on
    // the hinge's 10 000 Nm/deg (REAR_TORSION_0 RATE, read per degree: per radian the shell would twist ≈ 6° in a
    // corner). Its damper (REAR_DAMPER_0, 21 342 Ns/m, 0.116 m from the hinge) is 5 Nms/deg of twist; on it this
    // model's twist rang on for half a second after a 30 mm bump under one side (0.2° left 0.3–0.5 s later), so the
    // damping is the Scirocco's on the same stiffness, under which the twist settles as that car's does [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 10_000, torsionalDampingNmsPerDeg: 125, frontRollInertiaShare: 0.4 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 600 Nm clutch; the auto clutch bites at 1200 rpm and closes by 1800 [spec CLUTCH, AUTOCLUTCH]
  clutch: { maxTorqueNm: 600, biteRpm: 1200, lockRpm: 1800 },
  // A limited-slip: 45 % lock under power and on the overrun, 4 Nm of preload [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.45, coast: 0.45, preload: 4, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Steel halfshafts with CV joints [est, as the GT3s']
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // The data's brakes work from the line pressure: 1575 psi between the axles, half of it to each, the rear's held to
  // 60 % of the rise above 435 psi [spec brakes.ini MAX_PRESSURE_SUM, FRONT_SHARE, PRESSURE_THRESHOLD_REAR,
  // REDUCTION_RATIO_REAR], on four pistons (38 / 46 mm front, 36 / 40 mm rear) at 134 / 119 mm disc radius [spec
  // PISTON_DIAMETER_n, DISC_EFFECTIVE_RADIUS], times the pads' best μ of 0.41: 1673 Nm at the front and 990 at the
  // rear, 2663 Nm with 62.8 % of it on the front at full pedal [derived; the data's MAX_TORQUE says 2663]. Below the
  // valve's pressure the front takes 58 %. No bias adjuster; a handbrake on the rears [spec COCKPIT_ADJUSTABLE 0,
  // HANDBRAKE_TORQUE]. The pads grip 84 % cold, fully at 300–350 °C and fade past it, to 73 % at 800 °C [spec
  // brakes_mu_FF.lut, as a share of its best]
  brakes: {
    maxTorqueNm: 2663,
    front_bias: 0.628,
    handbrakeTorqueNm: 1019,
    ebbStep: 0.01,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.841],
      [20, 0.866],
      [40, 0.885],
      [60, 0.902],
      [90, 0.927],
      [150, 0.959],
      [200, 0.976],
      [250, 0.988],
      [300, 1],
      [350, 1],
      [400, 0.988],
      [450, 0.976],
      [500, 0.951],
      [600, 0.878],
      [700, 0.793],
      [800, 0.732],
      [900, 0.683],
      [1000, 0.634],
    ],
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: { PhysicsTyreCompound_Road_Street: STREET_COMPOUND },
  compoundSlots: {
    soft: 'PhysicsTyreCompound_Road_Street',
    medium: 'PhysicsTyreCompound_Road_Street',
    hard: 'PhysicsTyreCompound_Road_Street',
    intermediate: 'PhysicsTyreCompound_Road_Street',
    wet: 'PhysicsTyreCompound_Road_Street',
  },
} satisfies CarPhysicsConfig;

/** The driven rear P Zero's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0928;
const PEAK_DRIVE_SLIP = 0.114;
/** The switch's three positions [spec electronics_tc1_setting.lut]: 12 (the default), 10 and 8 % wheelspin */
const TC_POSITIONS = [0.08, 0.1, 0.12];
/**
 * TC 1: the data's loosest position, 12 % [spec electronics_tc1_setting.lut], is only 1.05 × the peak, tighter than TC 2,
 * so TC 1 is held at the floor every car shares (`TC1_MIN_PEAK_SHARE`, 1.4 ×)
 */
const TC1_SHARE = tcOneShare(TC_POSITIONS[TC_POSITIONS.length - 1], PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Traction control at 12 % wheelspin by default, cycling at 100 Hz, off under 20 km/h [spec electronics.ini
 * TRACTION_CONTROL]; no ABS (ABS_V2 PRESENT 0). The driver's levels are on the one TC scale every car shares (tc-levels.ts),
 * on the tyre's peak drive slip; the ABS levels serve the assisted presets and the AI, on the one ABS scale
 * (abs-levels.ts), at 333 Hz as the data's unfitted ABS would cycle [spec ABS_V2 RATE_HZ]. The lateral term is the
 * other road cars' [est]
 */
export const DIABLO_SE30_JOTA_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => Number((share * PEAK_BRAKE_SLIP).toFixed(4))),
  absDefault: 0.1,
  absRateHz: 333,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.12,
  tcRateHz: 100,
  tcMinSpeedKmh: 20,
  tcLateralTightening: { gain: 0.05, exponent: 1.3, floor: 0.6 },
  /** A road car's traction control: it closes the throttle and gives the torque back slowly (`ROAD_TC`) */
  tcStyle: 'road' as const,
};
