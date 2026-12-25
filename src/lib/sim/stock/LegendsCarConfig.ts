/**
 * Legends Car '34 Ford coupe vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): a 5/8-scale body on a tube frame with a motorcycle triple in the front, a six-speed sequential box,
 * a locked rear axle and no aerodynamic downforce.
 *
 * The numbers come from David125_ITA's Legends Car mod, built on Juise's, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes / setup /
 *               colliders); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No ABS or traction control (electronics.ini PRESENT 0), no power steering, no anti-roll bars, one tyre (the Nankang
 * NA-1). The mod's author calls the engine and gearing a provisional calibration of the Yamaha FZ09, not a measured
 * engine; they are carried as they are.
 *
 * The solid rear axle (suspensions.ini TYPE AXLE, four links and a Panhard rod) has no axle model here. Each rear wheel
 * rides on virtual arms that hold it square to the body, with the axle's roll centre and anti-squat. What that can't do:
 * keep the two wheels square to the road as the body rolls (they lean with it, about 1° in a hard corner), tie one
 * wheel's bump to the other's, or react the drive torque through the housing (TORQUE_REACTION 0.2).
 *
 * Judged against the real car (uslegendcars.com: a sealed 135 hp FZ09, 123 mph, 73 in wheelbase): the data's engine
 * works out at about 146 PS at the crank, its mass is the common 590 kg with driver (INEX's FZ09 asphalt minimum is
 * 558 kg) and its wheelbase is the real one.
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
 * Wheel torque curve (rpm → Nm) [spec power.lut, torque after the driveline; its 1405 points kept to within 0.6 Nm]:
 * 107 Nm at 8360 rpm, 99 kW at 11 300
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 0],
  [750, 12.97],
  [1270, 20.73],
  [2050, 25.57],
  [2440, 37.01],
  [2900, 58.24],
  [3170, 67.45],
  [3600, 78.83],
  [3990, 85.29],
  [4460, 88.52],
  [7270, 98.42],
  [8360, 106.63],
  [8490, 106.12],
  [9870, 92.02],
  [11220, 84.16],
  [11840, 78.99],
  [12080, 73.0],
  [13230, 49.12],
  [14000, 31.61],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 108 kW (146 PS) at 11 300 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 40 Nm at 12 000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [2000, 0],
    [12000, 40],
    [12600, 42.4],
  ] as LutPoints,
  // Nothing under a tenth of the pedal, half the torque at 60 % [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0],
    [0.2, 0.05],
    [0.3, 0.2],
    [0.4, 0.35],
    [0.5, 0.45],
    [0.6, 0.53],
    [0.7, 0.65],
    [0.8, 0.79],
    [0.9, 0.96],
    [1, 1],
  ] as LutPoints,
  // A motorcycle's throttle bodies [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 2000,
  // Engine 0.0325 + gearbox 0.009 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.0415,
  // 25 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 25,
  // [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [14000, 0],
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
const LIMITER_RPM = 12300;
const DAMAGE_RPM = 12600;

/**
 * Six-speed sequential on a 2.93 final drive [spec drivetrain.ini]: the standard of the data's final drives (final.rto
 * also lists 3.33 to 4.10). Sixth reaches past where power and drag stop it, about the real car's 198 km/h. An up-shift
 * is 70 ms with the ignition cut for 70 ms, a down-shift 100 ms with the control unit's 80 % blip
 * [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME, CHANGE_DN_TIME, AUTOBLIP]
 */
const GEARBOX = {
  ratios: [5.182684, 3.697262, 3.023454, 2.60754, 2.294928, 1.999865],
  reverse: 25,
  finalDrive: 2.93,
  shiftTimeS: 0.07,
  downshiftTimeS: 0.1,
  // [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.07,
  // No clutch profile on the changes [spec DOWNSHIFT_PROFILE NONE]; down-shift protection off, so a gear may land up to
  // where the engine starts to take damage [spec DOWNSHIFT_PROTECTION, RPM_THRESHOLD; derived]
  downshift: { neutralS: 0.1, clutchReleaseS: 0.08, clutchHomeS: 0.15, blip: { level: 0.8, riseS: 0.01 }, overRevRpm: DAMAGE_RPM - LIMITER_RPM },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    // [spec AUTO_SHIFTER UP, DOWN]
    upshift_rpm: 12000,
    downshift_rpm: 7000,
    // Into a braking zone the auto box clicks down while the lower gear lands under the shift light [spec
    // digital_instruments.ini; est]
    brake_downshift_rpm: 11300,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

/** With driver, no fuel [spec car.ini TOTALMASS] */
const MASS = 590;
/** [spec WHEELBASE, TRACK] */
const WHEELBASE = 1.853;
const TRACK = 1.302;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.49;
/** Per wheel [spec HUB_MASS]. The rear's 93 is the whole axle: per wheel it would be 186 kg of a 590 kg car [derived] */
const FRONT_HUB_KG = 28.1;
const REAR_HUB_KG = 46.5;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at 20 psi [spec RATE, the front's PRESSURE_STATIC] and its gain per psi [spec PRESSURE_SPRING_GAIN] */
const TYRE_RATE = 239_688;
const TYRE_RATE_PER_PSI = 6875;
const FRONT_PSI = 20;
const REAR_PSI = 18;
const IDEAL_PSI = 23;
/** The tyres' radial rate at the ideal pressure they run at hot, front / rear (N/m) [spec, derived] */
const FRONT_HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - FRONT_PSI);
const REAR_HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - REAR_PSI);

/** Wheel rates [spec SPRING_RATE] and rod lengths [spec ROD_LENGTH] */
const FRONT_SPRING_RATE = 33_000;
const REAR_SPRING_RATE = 31_000;
const BUMP_STOP_RATE = 120_000;

/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts sit 20 mm above it and the rears 18 mm [spec ROD_LENGTH,
 * PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: FRONT_SPRING_RATE,
  rodLength: 0.052,
  packerRange: 0.115,
  bumpStopUp: 0.063,
  bumpStopDn: 0.055,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING_RATE,
  rodLength: 0.054,
  packerRange: 0.115,
  bumpStopUp: 0.048,
  bumpStopDn: 0.07,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };
/** A packer and a bump stop, the nearer one first, both at BUMP_STOP_RATE [spec] */
const stops = (s: typeof FRONT_STOPS) => ({
  range: mm(Math.min(s.packerGapM, s.bumpStopGapM)),
  rate: BUMP_STOP_RATE,
  progression: 0,
  hardStop: { range: mm(Math.max(s.packerGapM, s.bumpStopGapM)), rate: BUMP_STOP_RATE },
});

/**
 * Double wishbones in front, the solid axle behind (above). The front's hardpoints are the data's, [x inboard, y up,
 * z forward] from the wheel centre [spec]; its roll centre (44 mm below the road) and camber gain (−5.1° per metre of
 * bump) are what the kinematic solver gives on them [derived]. The rear's virtual arms run to a far point on the line that puts the
 * roll centre at the Panhard rod's 0.22 m, tipped in side view for the links' 29 % of anti-squat [spec J0–J3, derived]
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2,
    camberGainKinematic: -5.1,
    springs: { wheel_rate: FRONT_SPRING_RATE, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    bumpStop: stops(FRONT_STOPS),
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: -0.044,
    // [spec ARB FRONT 0]
    arb: 0,
    allowNoArb: true,
    // A tube frame's uprights [est]
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.323, 0.067, 0.017],
      [0.327, 0.048, -0.37],
      [0.535, -0.143, 0],
      [0.317, -0.134, -0.37],
      [0.137, 0.085, -0.013],
      [0.12, -0.11, 0.011],
      [0.476, -0.134, 0.092],
      [0.095, -0.116, 0.109],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // A solid axle: no camber or toe of its own (the data's rear wishbone values don't apply to it). The virtual arms'
    // converging lines, 12 m long, lean the wheel 0.09° at 20 mm of travel [derived]
    staticCamber: 0,
    camberGainKinematic: -4.7,
    springs: { wheel_rate: REAR_SPRING_RATE, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    bumpStop: stops(REAR_STOPS),
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.223,
    arb: 0,
    allowNoArb: true,
    hardpoints: [
      [0.45, 0.1834, 0.1],
      [0.45, 0.1704, -0.1],
      [0.45, 0.0867, 0.1],
      [0.45, 0.0737, -0.1],
      [0.05, 0.05, 0],
      [0.05, -0.05, 0],
      [0.45, 0.1286, -0.1],
      [0.05, 0, -0.1],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(3480, 1392, 1957, 2523),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.2,
      fastReboundThresholdMs: 0.127,
    },
    rear: {
      base: damper(3960, 1584, 2227, 2871),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.2,
      fastReboundThresholdMs: 0.127,
    },
  },
};

/** Tyre radius, front and rear the same [spec tyres.ini RADIUS] */
const RADIUS = 0.27;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.125 below the CG's level, plus the static offset): 0.41 m at the front, 0.408 m at the rear, so the CG rides
 * 0.409 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.312 m (front) and 0.304 m (rear) below the
 * CG's level [spec car.ini RIDE]: 98 / 104 mm off the ground at rest
 */
const FRONT_PICKUP_Y = -0.312;
const REAR_PICKUP_Y = -0.304;
const FRONT_BODY_HEIGHT = modBodyHeightM(RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / FRONT_HOT_TYRE_RATE, -0.125, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / REAR_HOT_TYRE_RATE, -0.125, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FRONT_PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + REAR_PICKUP_Y).toFixed(4));

const ONE: LutPoints = [
  [-1, 1],
  [1, 1],
];
const flat = (v: number): LutPoints => [
  [-10, v],
  [10, v],
];

/** The data's two small lifting elements, 0.93 × 1.07 m: no tables against ride height or yaw [spec WING_1, WING_2] */
const lift = (name: WingData['name'], positionZ: number, cl: number, heightRef: 'front' | 'rear'): WingData => ({
  name,
  area: Number((0.93 * 1.07).toFixed(4)),
  positionZ,
  angleDeg: 0,
  heightRef,
  lutAOA_CL: flat(cl),
  lutAOA_CD: flat(0),
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
});

/**
 * The body's drag, CD·A 0.90 m² (CD 0.65 on 1.07 × 1.3 m, 0.105 m above the CG) [spec WING_0], and a little lift: CL·A
 * 0.15 m² at the rear, 0.005 at the front [spec WING_1, WING_2 CL, negative]
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: Number((0.65 * 1.07 * 1.3).toFixed(4)),
  dragCentreY: 0.105,
  wings: [lift('FRONT_WING', 0.7, -0.005, 'front'), lift('REAR_WING', -1.07, -0.15, 'rear')],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // An upright closed body, as the other closed cars: a tow takes ≈ 25 % off its drag a car length behind [est]
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: 0.5 * (FRONT_PICKUP_Y + REAR_PICKUP_Y),
  // The bottom collider's underside 0.245 m below the CG, from 0.34 m ahead of it to 0.92 m behind [spec colliders.ini]
  plank: { y: -0.245, frontZ: 0.335, rearZ: -0.915 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.205 m wide, R 0.27 m on a 0.1778 m rim radius (a 205/60 on a 13 in wheel); the radius grows 0.065 mm per rad/s of
 * spin, ≈ 13 mm at 200 km/h [spec WIDTH, RADIUS, RIM_RADIUS, RADIUS_ANGULAR_K]
 */
const geometry = (): TyreGeometry => ({
  width: 0.205,
  radius: RADIUS,
  rimRadius: 0.1778,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 6.5e-5,
});

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at `staticPsi` + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (staticPsi: number): LutPoints =>
  [8, 12, 18, 20, 23, 28, 33].map((p) => [p, TYRE_RATE + TYRE_RATE_PER_PSI * (p - staticPsi)]);

const pressureData = (setPsi: number) => ({
  // [spec PRESSURE_IDEAL]
  optimalPsi: IDEAL_PSI,
  // [spec PRESSURE_STATIC], set cold in the garage
  setPsi,
  pressureSpringCurve: pressureSpring(setPsi),
  // [spec PRESSURE_RR_GAIN]
  pressureRollingGain: 0.45,
  pressureGripSensitivity: 1.0,
  // 0.3 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
  pressureGripLossPerPsi: 0.003,
  // Set in the garage's 25 °C [est]; out of the blankets at 40 °C [spec ADDITIONAL1 BLANKETS_TEMP]
  coldRefC: 25,
  blanketC: 40,
});

/**
 * The Nankang NA-1 [spec tyres.ini FRONT / REAR, the only compound], a cut semi-slick: μ 1.19 at its 2250 N reference
 * load, rising as the load falls (load exponents 0.67), so about 1.37 at the car's static corner load. It peaks at 9.8°
 * of slip and holds 95 % past it. Full grip from 45 to 90 °C and 97 % cold. Heat capacities and cooling are this sim's
 * GT3 slick's × 0.6, a lighter tyre's [est]: the data's thermal constants are for another tyre model
 */
const DRY: TyresCompoundData = {
  name: 'Nankang NA-1',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  // Grip against the distance slid [spec WEAR_CURVE SS595.lut, VIRTUALKM USE_LOAD]
  wear: {
    curve: [
      [0, 100],
      [1.5, 100],
      [4, 98],
      [10, 97],
      [11, 96],
    ],
    loadScaled: true,
  },
  front: geometry(),
  rear: geometry(),
  modelData: {
    // [spec DY_REF, DX_REF, FZ0, LS_EXPY, LS_EXPX]
    Dy0: 1.192433,
    Dx0: 1.182558,
    lsExpY: 0.6727,
    lsExpX: 0.6702,
    Fz0: 2250,
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the combined slip
    // [spec COMBINED_FACTOR], the longitudinal stiffness [spec CX_MULT] and the grip lost to sliding speed
    // [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.24,
    friction_limit_angle: 9.8,
    peakSlipLoadGain: 0.0318,
    peakSlipPressureGain: 0.35,
    combinedExponent: 2.4,
    longStiffnessMult: 1.03,
    speedSensitivity: 0.003025,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(9.8, 1.03),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.95,
    falloff_slope: 1,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.09094,
    relaxationLengthY: 0.09094,
    // [spec ROLLING_RESISTANCE_0 / _1 / _SLIP]; no more past the peak slip [est]
    rollingResistance: 0.0125,
    rollingResistanceSpeedSq: 1.109e-6,
    rollingResistanceSlipGain: 4.653,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 750,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.01,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tcurve_SS595.lut]
    thermalPerformanceCurve: [
      [0, 0.97],
      [20, 0.998],
      [35, 0.998],
      [45, 1],
      [75, 1],
      [90, 0.998],
      [110, 0.97],
      [140, 0.97],
      [160, 0.95],
      [220, 0.9],
      [250, 0.6],
    ],
    // The curve's full span [derived]
    optimalTempC: [45, 75],
    // [spec GRAIN_GAIN, BLISTER_GAIN, all 0]
    tread: { grainGain: 0, grainGamma: 1, blisterGain: 0, blisterGamma: 1, wearOffWithSlip: true },
    surfaceHeatCapacity: 1100,
    coreHeatCapacity: 6600,
    slipHeatShare: 0.35,
    hysteresis: 0.0084,
    surfaceToCore: 40,
    surfaceCooling: [5, 0.6],
    coreCooling: [4, 0.1],
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 80,
    pressureHeat: { slipGain: 0.5, crownGain: 0.05 },
  },
  pressureData: pressureData(FRONT_PSI),
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]
    camberGain: 0.15,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: -0.3,
    dcamber1: -17,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The rear: the same tyre at 2 psi less [spec REAR PRESSURE_STATIC]
  rearOverride: { pressureData: pressureData(REAR_PSI) },
};

/** The one tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Hard: DRY,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.15 × 1.0 × 3.1 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const LEGENDS_CAR_CONFIG = {
  screenName: "Legends Car '34 Coupe",
  chassis: {
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    wheelbase: WHEELBASE,
    trackWidthFront: TRACK,
    trackWidthRear: TRACK,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(1.0, 3.1), roll: box(1.15, 1.0), yaw: box(1.15, 3.1) },
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 1.15 m behind the CG [spec FUELTANK POSITION]
    fuelTank: { y: 0, z: -1.15 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 0.7,
    wheelInertiaRear: 0.8,
    // 315° of rim lock each way on a 7.5:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 315 / 7.5,
    // A short racing rack on a tube frame [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 7° and meets the ground 31 mm ahead of the contact patch
    // [derived]; no power steering on the real car
    ffbMechanicalTrailM: 0.031,
    // No power steering: the wheel's full force stands for this rack torque, so a hard corner at 150 km/h reads about
    // 0.7 of it [derived]
    ffbReferenceNm: 200,
    // The body's plan at barrier height, measured from legends-car.glb (`scripts/cars/measure-car-plans.ts`)
    bodyPlan: [[0.0, 1.38], [0.6, 1.37], [0.66, -1.36], [0.58, -1.73], [0.0, -1.74]],
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 150 Nm clutch [spec CLUTCH]. The data's auto-clutch closes between 1200 and 1800 rpm (AUTOCLUTCH MIN_RPM,
  // MAX_RPM), under the 2000 idle, where the engine gives a quarter of its torque: here the window starts above the
  // idle and is 1200 rpm wide, so a car floored from a crawl slips its clutch instead of snatching the rears loose, and
  // from rest in first it moves up to end at `launchRpm` [est, flat-pad launches 22 Dec 2026]
  clutch: { maxTorqueNm: 150, biteRpm: 2300, lockRpm: 3500, launchRpm: 7500, antiStall: true },
  // A locked axle: POWER 1, COAST 1, PRELOAD 1000 Nm [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 1, coast: 1, preload: 1000, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
  },
  // 895 Nm with 64 % of it forward (1790 Nm over the four wheels) [spec brakes.ini MAX_TORQUE, FRONT_SHARE], bias in
  // 1 % steps [spec ADJUST_STEP], no handbrake. The pads grip 80 % cold and fully from 500 to 750 °C, fading to 65 % at
  // 950 [spec TEMPS_FRONT PERF_CURVE; the rears' curve fades sooner, one curve serves both here]
  brakes: {
    maxTorqueNm: 895,
    front_bias: 0.64,
    handbrakeTorqueNm: 0,
    ebbStep: 0.01,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.8],
      [250, 0.95],
      [500, 1],
      [750, 1],
      [950, 0.65],
      [1200, 0.2],
    ],
    // Out of the garage at 35 °C and on the grid warm, as the other closed cars [est]
    garageDiscTempC: 35,
    discStartTempC: 150,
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

/** The tyre's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.1436;
const PEAK_DRIVE_SLIP = 0.2015;
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP);

/**
 * No driver aids in the data [spec electronics.ini PRESENT 0]: pro drives without them. The tables only feed the
 * assisted presets and the autopilot, both on the one scale every car shares (abs-levels.ts, tc-levels.ts) from the
 * tyre's peak slips [derived]. The rates are the other stock car's [est]
 */
export const LEGENDS_CAR_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.13,
  absRateHz: 200,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.14,
  tcRateHz: 150,
  tcMinSpeedKmh: 20,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
