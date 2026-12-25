/**
 * Euro NASCAR (2021) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): a
 * NASCAR Whelen Euro Series car, a composite body on a steel tube frame with a naturally aspirated V8 in the front, a
 * four-speed H-pattern manual box and rear-wheel drive on a live axle. The series' four bodies (Chevrolet Camaro, Ford
 * Mustang, FJ and Shadow DNM8) share this one car: the mod's four folders carry the same data.
 *
 * The numbers come from Pessio Garage's Euro NASCAR mod, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / colliders / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No hybrid, DRS, ABS or traction control (electronics.ini ABS and TC PRESENT 0). Double wishbones at the front, a live
 * axle on four links at the rear (suspensions.ini REAR TYPE AXLE), linear springs, one dry slick and two aero elements,
 * the front and the rear of the body, with little lift. 52 % of the sprung weight on the front wheels.
 *
 * The live axle: this model's corners are independent, so each rear wheel hangs on two virtual arms that swing it about
 * an instant centre on the car's centreline at the height of the axle's lateral link [spec AXLE J3_CAR / J3_AXLE]: in
 * roll the wheels stay square to the road and the roll centre sits where the axle's does, 270 mm up. What the arms
 * can't give: in heave (both wheels up together) a live axle keeps its camber and these lean in (−2.3° at 30 mm of
 * bump), the arms jack the body up a little as the outside wheel takes more of the cornering force, and one wheel's
 * bump doesn't tilt the other.
 *
 * Not carried: the axle's four trailing and torque links and their drive-torque reaction (AXLE LINK_COUNT,
 * TORQUE_REACTION: the axle's wind-up and roll steer under power); the body's side-drag fins (aero.ini FIN_0, FIN_1:
 * drag in a slide); the brake-power setting (setup.ini BRAKE_POWER_MULT, 80–100 %, the default 100 % is carried); the
 * engine's damage; the tyres' heat constants (this sim's own heat model; see the slick) and the older load law the file
 * also states (DY0 / DY1, DX0 / DX1: a tyre data version of 10 reads DY_REF, DX_REF and LS_EXPY, LS_EXPX); the aero
 * damage zones; the AI's hints (ai.ini).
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

/** Wheel torque curve (rpm → Nm) [spec power.lut]: 470 Nm at 4500 rpm, ≈ 251 kW at the wheels at the 6000 rpm limiter */
const WHEEL_TORQUE: [number, number][] = [
  [0, 50],
  [500, 100],
  [1000, 230],
  [1500, 330],
  [2000, 390],
  [2500, 420],
  [3000, 440],
  [3500, 450],
  [4000, 465],
  [4500, 470],
  [5000, 463],
  [5500, 448],
  [6000, 400],
  [6500, 320],
  [7000, 0],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 273 kW (366 hp) at the 6000 rpm limiter, 511 Nm at 4500 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const IDLE_RPM = 1200;

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 170 Nm at 9000 rpm (≈ 105 Nm at the 6000 rpm limiter) [spec COAST_REF,
  // NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [IDLE_RPM, 0],
    [9000, 170],
  ] as LutPoints,
  // Pedal → throttle: quick off the stop, 65 % open at half pedal [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.2],
    [0.2, 0.3],
    [0.3, 0.4],
    [0.4, 0.55],
    [0.5, 0.65],
    [0.6, 0.7],
    [0.7, 0.75],
    [0.8, 0.82],
    [0.9, 0.9],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the M6's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: IDLE_RPM,
  // Engine 0.2 + gearbox 0.07 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.27,
  // 20 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 20,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [8000, 0],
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

/** The limiter [spec LIMITER] and where the engine starts to take damage [spec engine.ini DAMAGE RPM_THRESHOLD] */
const LIMITER_RPM = 6000;
const DAMAGE_RPM = 6600;

/**
 * Four-speed H-pattern manual on a 3.25 final drive, no other ratios in the setup [spec drivetrain.ini GEARS]: ≈ 244
 * km/h in fourth at the 6000 rpm limiter. The driver changes it, foot off the throttle, through the clutch: an up-shift
 * is 200 ms between gears with the drive cut for 210 [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]; the data has no
 * up-shift clutch profile (AUTOCLUTCH UPSHIFT_PROFILE NONE), so the clutch stays home [spec]
 */
const GEARBOX = {
  ratios: [2.4, 1.62, 1.23, 1.0],
  reverse: 1.85,
  finalDrive: 3.25,
  shiftTimeS: 0.21,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.22,
  // As the M1 Procar's [est]; the box is between gears for the whole change anyway
  shiftTorqueFraction: 0.1,
  // [spec CHANGE_UP_TIME]
  upshiftNeutralS: 0.2,
  // [spec AUTO_CUTOFF_TIME]
  upshiftCutS: 0.21,
  // The cut is the driver's foot off the pedal: the engine slows on its overrun drag through the change
  upshiftCutLift: true,
  // Down: 220 ms between gears with the driver's 80 % heel-and-toe blip, risen in 20 ms; the clutch let out from 280 ms
  // and home by 900 ms, or as soon as the engine meets the wheels [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP
  // (ELECTRONIC=0, LEVEL 0.8, POINT_0 20)]. The data has no down-shift protection, so the box takes a down-shift up to
  // the 6600 rpm where the engine starts to take damage [spec DAMAGE RPM_THRESHOLD]
  downshift: { neutralS: 0.22, clutchReleaseS: 0.28, clutchHomeS: 0.9, blip: { level: 0.8, riseS: 0.02 }, overRevRpm: DAMAGE_RPM - LIMITER_RPM },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 5800,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 3500,
    // Into a braking zone the auto box clicks down while the lower gear lands under 5500 rpm, where the third rev light
    // comes on [spec digital_instruments.ini LED_2; est]
    brake_downshift_rpm: 5500,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1300;
const WHEELBASE = 2.75;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.52;
/**
 * Hub masses [spec HUB_MASS]: 45 kg on each front corner; the rear's 120 kg is the live axle's, wheels, brakes and
 * housing, shared by its two wheels. Taken per wheel it would put 240 kg under the rear springs and 46 % of the car's
 * weight on the front axle; shared, the front carries 50.5 % [derived]
 */
const FRONT_HUB_KG = 45;
const REAR_HUB_KG = 60;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC] and its gain per psi [spec PRESSURE_SPRING_GAIN] */
const TYRE_RATE = 303_308;
const TYRE_RATE_PER_PSI = 8235;
const STATIC_PSI = 18;
const IDEAL_PSI = 24;
/** The tyres' radial rate at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);

/** The springs [spec SPRING_RATE, ROD_LENGTH]: linear (no PROGRESSIVE_SPRING_RATE at the front, 0 at the rear) */
const FRONT_SPRING_RATE = 75_000;
const REAR_SPRING_RATE = 53_000;

/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts sit 2.9 mm below it and the rears 21.6 mm, so the stops are these far
 * from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: FRONT_SPRING_RATE,
  rodLength: 0.04,
  packerRange: 0.12,
  bumpStopUp: 0.06,
  bumpStopDn: 0.065,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING_RATE,
  rodLength: 0.07,
  packerRange: 0.12,
  bumpStopUp: 0.11,
  bumpStopDn: 0.12,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones at the front, the live axle at the rear on virtual arms (above): the mod's springs, anti-roll bars,
 * packers, bump stops and two-stage dampers [spec suspensions.ini], the stops at their distance from static ride. The
 * front meets its bump stop 63 mm up and its packers 83 mm up, and droops 62 mm; the rear its packers 72 mm up and its
 * bump stop 132 mm up, and droops 98 mm. The rates are at the wheel: no rocker leverage. Hardpoints are [x inboard, y up,
 * z forward] from the wheel centre [spec at the front; derived at the rear]. Camber gain and roll-centre heights are
 * what the kinematic solver gives on them at static [derived]: −37.7° per metre of bump at the front with its roll
 * centre 122 mm up; −76.5° and 270 mm at the rear, the axle's lateral link 80 mm under its centre [spec J3]. The front
 * toes out a little in bump (0.003° per mm), the rear not at all.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2.3,
    camberGainKinematic: -37.7,
    // [spec SPRING_RATE]
    springs: { wheel_rate: FRONT_SPRING_RATE, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The bump stop first, then the packers, both at BUMP_STOP_RATE [spec BUMPSTOP_UP, PACKER_RANGE, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 125_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.packerGapM), rate: 125_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.1221,
    // [spec ARB FRONT]
    arb: 71_000,
    // A tube frame's uprights, as the Copa Montana's [est]
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.34, 0.11, 0.0467],
      [0.34, 0.1, -0.0733],
      [0.48, -0.15, 0.015],
      [0.518, -0.137, -0.405],
      [0.154, 0.135, -0.015],
      [0.118, -0.165, 0.01],
      [0.45, -0.145, 0.11],
      [0.113, -0.16, 0.13],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: 0,
    camberGainKinematic: -76.5,
    // [spec SPRING_RATE]
    springs: { wheel_rate: REAR_SPRING_RATE, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The packers first, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 120_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 120_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.27,
    // [spec ARB REAR]: the setup's "Watts link pivot height" steps, 0–15000 N/m (setup.ini ARB_REAR)
    arb: 3000,
    // A live axle's housing: no camber or toe given under load [est]
    hardpoints: [
      // Upper and lower virtual arms, their inner ends 0.5 m inboard on the lines from the axle's joints [spec
      // WBTYRE_TOP, WBTYRE_BOTTOM] to the instant centre on the centreline, 80 mm under the wheel centre [spec J3];
      // a toe link on the lower arm's line holds the wheel square [derived]
      [0.5, 0.001, 0.2],
      [0.5, 0.001, -0.2],
      [0.5, -0.1103, 0.2],
      [0.5, -0.1103, -0.2],
      [0.0662, 0.12, 0],
      [0.046, -0.157, 0],
      [0.5, -0.0958, -0.2],
      [0.046, -0.12, -0.2],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(8000, 4000, 12000, 5000),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.05,
      fastReboundThresholdMs: 0.09,
    },
    rear: {
      base: damper(7000, 4000, 10000, 5000),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.07,
      fastReboundThresholdMs: 0.09,
    },
  },
};

/** Tyre radius, front and rear the same [spec tyres.ini RADIUS] */
const RADIUS = 0.35;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.08 / −0.07 below the CG's level, plus the static offset): 0.424 m at the front, 0.433 m at the rear, so the CG, 52
 * % of the sprung weight forward, rides 0.428 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.33 m
 * below the CG's level at both ends [spec car.ini RIDE]: 94 / 103 mm off the ground at rest.
 */
const FRONT_PICKUP_Y = -0.33;
const REAR_PICKUP_Y = -0.33;
const FRONT_BODY_HEIGHT = modBodyHeightM(RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_TYRE_RATE, -0.08, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_TYRE_RATE, -0.07, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FRONT_PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + REAR_PICKUP_Y).toFixed(4));
/** Floor plane between the pickups [spec RIDE]: the height this model reads the ride at, both axles */
const FLOOR_Y = 0.5 * (FRONT_PICKUP_Y + REAR_PICKUP_Y);

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the *.lut files]: each element's CHORD × SPAN, POSITION and ANGLE, its tables × CL_GAIN / CD_GAIN
// ---------------------------------------------------------------------------

/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(5)), v]);
/** A table × a gain */
const scaleY = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(6))]);
/**
 * The data's ground-height tables read the element's own height off the road; this model reads the floor plane's at
 * the element's axle, so each table moves by how far the element sits above the plane (its POSITION y less the
 * pickups') [spec, derived]
 */
const atElement = (lut: LutPoints, y: number): LutPoints => shiftX(lut, Number((FLOOR_Y - y).toFixed(4)));
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) [spec, derived] */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);

/** The front's tables [spec wing_front_AOA_CL.lut, _AOA_CD.lut, _GH_CL.lut, _GH_CD.lut] */
const FRONT_CL: LutPoints = [
  [-3, 0.839],
  [-2.5, 0.859],
  [-2, 0.88],
  [-1.5, 0.904],
  [-1, 0.931],
  [-0.5, 0.963],
  [0, 1],
  [0.5, 1.042],
  [1, 1.084],
  [1.5, 1.127],
  [2, 1.169],
  [2.5, 1.211],
  [3, 1.252],
];
const FRONT_CD: LutPoints = [
  [-3, 1.095],
  [-2.5, 1.054],
  [-2, 1.031],
  [-1.5, 1.014],
  [-1, 1.001],
  [-0.5, 0.999],
  [0, 1],
  [0.5, 1.014],
  [1, 1.033],
  [1.5, 1.062],
  [2, 1.112],
  [2.5, 1.194],
  [3, 1.298],
];
const FRONT_GH_CL: LutPoints = [
  [0, 0.628],
  [0.011, 0.965],
  [0.022, 1.18],
  [0.032, 1.22],
  [0.043, 1.173],
  [0.054, 1.081],
  [0.065, 1],
  [0.076, 0.931],
  [0.086, 0.873],
  [0.097, 0.83],
  [0.108, 0.786],
  [0.119, 0.745],
  [0.13, 0.702],
];
const FRONT_GH_CD: LutPoints = [
  [0, 0.877],
  [0.011, 1.003],
  [0.022, 1.105],
  [0.032, 1.096],
  [0.043, 1.045],
  [0.054, 1.027],
  [0.065, 1],
  [0.076, 0.985],
  [0.086, 0.964],
  [0.097, 0.946],
  [0.108, 0.937],
  [0.119, 0.928],
  [0.13, 0.922],
];
/** The rear's tables [spec wing_rear_AOA_CL.lut, _AOA_CD.lut, _GH_CL.lut, _GH_CD.lut] */
const REAR_CL: LutPoints = [
  [-3, 0.788],
  [-2.5, 0.81],
  [-2, 0.836],
  [-1.5, 0.867],
  [-1, 0.905],
  [-0.5, 0.948],
  [0, 1],
  [0.5, 1.058],
  [1, 1.12],
  [1.5, 1.185],
  [2, 1.251],
  [2.5, 1.32],
  [3, 1.389],
];
const REAR_CD: LutPoints = [
  [-3, 0.939],
  [-2.5, 0.923],
  [-2, 0.922],
  [-1.5, 0.929],
  [-1, 0.942],
  [-0.5, 0.966],
  [0, 1],
  [0.5, 1.044],
  [1, 1.086],
  [1.5, 1.131],
  [2, 1.193],
  [2.5, 1.28],
  [3, 1.386],
];
const REAR_GH_CL: LutPoints = [
  [0, 0.712],
  [0.158, 0.984],
  [0.317, 1.135],
  [0.475, 1.165],
  [0.633, 1.13],
  [0.792, 1.061],
  [0.95, 1],
  [1.108, 0.948],
  [1.267, 0.905],
  [1.425, 0.873],
  [1.584, 0.839],
  [1.742, 0.808],
  [1.9, 0.777],
];
const REAR_GH_CD: LutPoints = [
  [0, 0.898],
  [0.158, 1.002],
  [0.317, 1.087],
  [0.475, 1.08],
  [0.633, 1.037],
  [0.792, 1.022],
  [0.95, 1],
  [1.108, 0.988],
  [1.267, 0.97],
  [1.425, 0.955],
  [1.584, 0.948],
  [1.742, 0.94],
  [1.9, 0.935],
];

/** The front of the body [spec WING_0 FRONT: 1 × 1.9 m at 0°, 1.6 m ahead of the CG and 0.415 m below it] */
const FRONT_ELEMENT: WingData = {
  name: 'FRONT_WING',
  area: 1.9,
  positionZ: 1.6,
  angleDeg: 0,
  heightRef: 'front',
  // [spec CL_GAIN 0.07, CD_GAIN 0.16]
  lutAOA_CL: scaleY(FRONT_CL, 0.07),
  lutAOA_CD: scaleY(FRONT_CD, 0.16),
  lutGH_CL_mult: atElement(FRONT_GH_CL, -0.415),
  lutGH_CD_mult: atElement(FRONT_GH_CD, -0.415),
  // [spec YAW_CL_GAIN −1.352]
  lutYaw_CL_mult: yawTable(-1.352),
  dragY: -0.415,
};

/** The rear of the body [spec WING_1 REAR: 1 × 1.9 m at 0°, 2.2 m behind the CG and 0.475 m above it] */
const REAR_ELEMENT: WingData = {
  name: 'REAR_WING',
  area: 1.9,
  positionZ: -2.2,
  angleDeg: 0,
  heightRef: 'rear',
  // [spec CL_GAIN 0.07, CD_GAIN 0.21]
  lutAOA_CL: scaleY(REAR_CL, 0.07),
  lutAOA_CD: scaleY(REAR_CD, 0.21),
  lutGH_CL_mult: atElement(REAR_GH_CL, 0.475),
  lutGH_CD_mult: atElement(REAR_GH_CD, 0.475),
  // [spec YAW_CL_GAIN −1.545]
  lutYaw_CL_mult: yawTable(-1.545),
  dragY: 0.475,
};

/**
 * Two elements [spec aero.ini]: the body's front and its rear, which carry all its lift and drag. At rest CL·A ≈ 0.27 m²,
 * a little over half of it on the front, for CD·A ≈ 0.70 m² (drag 0.43 v² at ρ 1.225): a stock car's body, its 8-inch
 * spoiler included, with little downforce. Nothing in the setup moves either. The front's lift grows as it nears the
 * road (× 1.22 at 32 mm off it); both lose lift sliding (−2.4 % and −2.7 % per degree of yaw). The front's drag acts
 * 0.415 m below the CG, the rear's 0.475 m above it [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  dragCentreY: 0,
  wings: [FRONT_ELEMENT, REAR_ELEMENT],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground colliders: their undersides 0.34 m (front) and 0.30 m (rear) below the CG, from 1.9 m ahead of
  // it to 2.0 m behind [spec colliders.ini COLLIDER_0, COLLIDER_1 CENTRE, SIZE]; the plank at the lower, front one's
  plank: { y: -0.34, frontZ: 1.9, rearZ: -2.0 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.33 m wide, R 0.35 m on a 0.203 m rim radius at both ends [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS]; the radius
 * grows 0.01 mm per rad/s of spin, ≈ 2 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (): TyreGeometry => ({
  width: 0.33,
  radius: RADIUS,
  rimRadius: 0.203,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 1e-5,
});

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const PRESSURE_SPRING: LutPoints = [10, 15, 18, 21, 24, 28, 35, 40].map((p) => [p, Math.round(TYRE_RATE + TYRE_RATE_PER_PSI * (p - STATIC_PSI))]);

/**
 * The "Slicks" [spec tyres.ini FRONT / REAR, the only compound, the same at both ends]: peak μ 1.54 both ways at FZ0
 * (3300 N), falling with load by a power law, to 1.45 at the static 3.4 kN and 1.35 at 5.5 kN [spec DY_REF, DX_REF,
 * LS_EXPY, LS_EXPX]. It peaks at 6.5° of slip [spec FRICTION_LIMIT_ANGLE], the peak growing 1.4 % per FZ0 of load, and
 * falls to 77 % past it. Heat capacities and cooling are this sim's GT3 slick's (the M6's) [est]: the data's thermal
 * constants are for another tyre model.
 */
const DRY: TyresCompoundData = {
  name: 'Slicks',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD, WEAR_CURVE wearcurve.lut], front and rear the same
  wear: {
    curve: [
      [0, 100],
      [0.25, 100],
      [0.5, 100],
      [0.75, 100],
      [1.25, 99.5],
      [2.5, 99],
      [3.75, 98.5],
      [10, 98],
      [25, 97],
      [27.5, 96],
    ],
    loadScaled: true,
  },
  front: geometry(),
  rear: geometry(),
  modelData: {
    // μ at the reference load and its fall with load [spec DY_REF, DX_REF, LS_EXPY, LS_EXPX, FZ0]
    Dy0: 1.54,
    Dx0: 1.54,
    lsExpY: 0.79,
    lsExpX: 0.78,
    Fz0: 3300,
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the combined-slip
    // exponent [spec COMBINED_FACTOR], the longitudinal stiffness [spec CX_MULT] and the grip lost to sliding speed
    // [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.27,
    friction_limit_angle: 6.5,
    peakSlipLoadGain: 0.014,
    peakSlipPressureGain: 0.26,
    combinedExponent: 2.1,
    longStiffnessMult: 1.04,
    speedSensitivity: 0.00287,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.5, 1.04),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.77,
    falloff_slope: 3,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.09207,
    relaxationLengthY: 0.09207,
    // 10 N + 0.0005 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.01,
    rollingResistanceSpeedSq: 5e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 4.779,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 600,
    // No BRAKE_DX_MOD in the data [spec]
    brakeDxMod: 0,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec perfcurve_front.lut, perfcurve_rear.lut the same]: full from 60 to 85
    // °C, 80 % cold
    thermalPerformanceCurve: [
      [0, 0.8],
      [20, 0.93],
      [40, 0.98],
      [60, 1],
      [75, 1],
      [85, 1],
      [100, 0.98],
      [110, 0.97],
      [140, 0.93],
      [160, 0.9],
      [250, 0.6],
    ],
    // The curve's full span [derived]
    optimalTempC: [60, 85],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.29, grainGamma: 1, blisterGain: 1.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the M6's slicks [est]
    surfaceHeatCapacity: 1800,
    coreHeatCapacity: 11000,
    slipHeatShare: 0.35,
    hysteresis: 0.0084,
    surfaceToCore: 40,
    surfaceCooling: [5, 0.6],
    coreCooling: [4, 0.1],
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 85,
    pressureHeat: { slipGain: 0.45, crownGain: 0.62 },
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: IDEAL_PSI,
    // [spec PRESSURE_STATIC], set cold in the garage
    setPsi: STATIC_PSI,
    pressureSpringCurve: PRESSURE_SPRING,
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.41,
    pressureGripSensitivity: 1.0,
    // 0.51 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.0051,
    // Set in the garage's 25 °C; no blankets in the series [est]
    coldRefC: 25,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]: lateral grip rises as the tyre leans in
    camberGain: 0.13,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.6,
    dcamber1: -14,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
};

/** The dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Hard: DRY,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.9 × 1.3 × 4.8 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const EURO_NASCAR_CONFIG = {
  screenName: 'Euro NASCAR',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.61,
    trackWidthRear: 1.59,
    cgHeight: CG_HEIGHT,
    // [spec car.ini INERTIA]: the data's box is the car's own size, 1.9 m across and 4.8 m long
    inertia: { pitch: box(1.3, 4.8), roll: box(1.9, 1.3), yaw: box(1.9, 4.8) },
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 2.15 m behind the CG and 0.15 m below it, in the boot [spec FUELTANK POSITION]
    fuelTank: { y: -0.15, z: -2.15 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.7581,
    wheelInertiaRear: 1.7581,
    // 270° of rim lock each way on a 14:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 270 / 14,
    // A racing rack, tie-rods and uprights on a tube frame, as the Copa Montana's [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 4.8° and meets the ground 25 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.025,
    // The short trail puts little through the rack (a 150 km/h steady corner peaks at 0.55 and parked lock at 0.54 on
    // 600 Nm); a 560 Nm full-force scale brings it into line with the rest of the fleet without clipping, as the Copa
    // Montana's 540 [est]
    ffbReferenceNm: 560,
    // Hydraulic power steering on the 14:1 rack, as the Copa Montana's [est]
    powerSteering: { steeringRatio: 14, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // Torsional stiffness between the axle structures: a welded steel tube frame, as the Copa Montana's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 28_000, torsionalDampingNmsPerDeg: 240, frontRollInertiaShare: 0.5 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 900 Nm clutch; the auto clutch bites at 1200 rpm and closes by 1800 [spec CLUTCH, AUTOCLUTCH MIN_RPM, MAX_RPM]. A
  // pedal clutch on an H-pattern box: stopping in gear without the pedal stalls it
  clutch: { maxTorqueNm: 900, biteRpm: 1200, lockRpm: 1800 },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.7, coast: 0.7, preload: 10, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // A live axle's solid steel shafts, as the M6's [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // 2600 Nm at full pedal, 68 % of it on the fronts [spec brakes.ini MAX_TORQUE, FRONT_SHARE], the bias adjustable in
  // the cockpit in 0.5 % steps [spec COCKPIT_ADJUSTABLE, ADJUST_STEP], the setup's 52–80 %; no handbrake [spec
  // HANDBRAKE_TORQUE 0]. The pads grip 90 % cold, fully from 500 to 600 °C, 90 % again at 800 and 20 % at 1200 [spec
  // TEMPS_FRONT / TEMPS_REAR PERF_CURVE, front and rear the same]. Iron discs [est]; 35 °C out of the garage, as the GT3s'
  brakes: {
    maxTorqueNm: 2600,
    front_bias: 0.68,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.9],
      [300, 0.95],
      [500, 1],
      [600, 1],
      [800, 0.9],
      [1200, 0.2],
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

/** The slick's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0987;
const PEAK_DRIVE_SLIP = 0.123;
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP);

/**
 * No driver aids in the data [spec electronics.ini: ABS and TC PRESENT 0]: pro drives without them. The tables only
 * feed the assisted presets and the autopilot, both on the one scale every car shares (abs-levels.ts, tc-levels.ts)
 * from the slick's peak slips [derived], as the Copa Montana's. The rates are the data's (ABS RATE_HZ 240, TC RATE_HZ
 * 220), and the traction control works from 50 km/h [spec MIN_SPEED_KMH]
 */
export const EURO_NASCAR_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.1,
  absRateHz: 240,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.1,
  tcRateHz: 220,
  tcMinSpeedKmh: 50,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
