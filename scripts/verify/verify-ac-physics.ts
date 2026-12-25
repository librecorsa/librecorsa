/**
 * The AC physics mapping's hardening (scripts/cars/ac-physics-patch.ts, scripts/lib/mod-data.ts) on data written here:
 * numbers read as the game reads them, the values a conversion gets wrong in ways the game shrugs off (a negative steer
 * ratio, a corner spring of 0 under a heave spring, no clutch, pickups under the road, an engine that dies at 2000 rpm),
 * the tyre law a data version states, boost by gear, the launch clutch, AWD and AWD2 centres, the values a base lacks
 * that the game takes anyway (and refuses malformed), the not-carried list, the base model's choice of a few cars the
 * library holds, and a brake balance moved forward where it spins the car. No car mod is needed.
 *
 *   npx tsx scripts/verify/verify-ac-physics.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stallSpeedRpm } from '../../src/lib/sim/stall-controller';
import { VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import type { VehicleModelId } from '../../src/types/f1';
import { modSimProfile } from '../../src/lib/mods/mod-physics';
import { VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { acPhysicsPatch, aidValuesFor, chooseBaseModel, chooseCarClass, drivablePhysics, driveWarnings, FIX_KINDS, onlyHandling, tyrePeakSlips, driveCheck, fallbackBases, launchRpmFor, notCarriedLines, valueAt, type AcCarFacts, type DriveCheck } from '../cars/ac-physics-patch';
import { isVehicleClassId } from '../../src/lib/cars/vehicle-class';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak } from '../../src/lib/sim/tc-levels';
import { lutAt, parseInlineLut, parseLut, readNumber } from '../lib/mod-data';
import { parseUiCar } from '../cars/ac-car-info';
import { roadDiscs } from '../cars/disc-size';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failed++;
}
const near = (a: unknown, b: number, tol = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const tmp = mkdtempSync(join(tmpdir(), 'ac-physics-'));

// A plain race car's data, the variants below each changing a line or two of it
const INI: Record<string, string> = {
  'car.ini': '[BASIC]\nTOTALMASS=1100\nINERTIA=1.8,1.1,4.2\n[CONTROLS]\nSTEER_LOCK=270\nSTEER_RATIO=15\n[FUEL]\nCONSUMPTION=0.003\n[RIDE]\nPICKUP_FRONT_HEIGHT=-0.30\nPICKUP_REAR_HEIGHT=-0.34\n',
  'suspensions.ini': ['[BASIC]\nWHEELBASE=2.56\nCG_LOCATION=0.45\n[ARB]\nFRONT=60000\nREAR=30000'].concat(
    ['FRONT', 'REAR'].map((ax, i) => `[${ax}]\nTYPE=DWB\nBASEY=-0.12\nTRACK=${1.55 + 0.03 * i}\nROD_LENGTH=0.02\nHUB_MASS=40\nSTATIC_CAMBER=-1.5\nSPRING_RATE=${120000 - 20000 * i}\nBUMP_STOP_RATE=80000\nBUMPSTOP_UP=0.06\nBUMPSTOP_DN=0.08\nPACKER_RANGE=0.09\nDAMP_BUMP=4000\nDAMP_FAST_BUMP=2000\nDAMP_FAST_BUMPTHRESHOLD=0.08\nDAMP_REBOUND=6000\nDAMP_FAST_REBOUND=3000\nDAMP_FAST_REBOUNDTHRESHOLD=0.1\nWBCAR_TOP_FRONT=0.30, 0.17, 0.10\nWBCAR_TOP_REAR=0.30, 0.17, -0.10\nWBCAR_BOTTOM_FRONT=0.38, -0.12, 0.10\nWBCAR_BOTTOM_REAR=0.38, -0.12, -0.15\nWBTYRE_TOP=0.10, 0.18, 0.0\nWBTYRE_BOTTOM=0.06, -0.12, 0.0\nWBCAR_STEER=0.38, -0.10, ${i ? -0.12 : 0.12}\nWBTYRE_STEER=0.06, -0.10, ${i ? -0.12 : 0.12}`),
  ).join('\n'),
  'tyres.ini': `[HEADER]\nVERSION=10\n[COMPOUND_DEFAULT]\nINDEX=0\n${['FRONT', 'REAR'].map((ax, i) => `[${ax}]\nNAME=Slick\nSHORT_NAME=S\nWIDTH=${0.25 + 0.03 * i}\nRADIUS=0.31\nRIM_RADIUS=0.23\nANGULAR_INERTIA=1.2\nDAMP=500\nRATE=280000\nDY_REF=1.4\nDX_REF=1.45\nFZ0=3000\nLS_EXPY=0.85\nLS_EXPX=0.88\nFLEX_GAIN=0.02\nFRICTION_LIMIT_ANGLE=8\nXMU=0.25\nPRESSURE_STATIC=24\nPRESSURE_SPRING_GAIN=4000\nPRESSURE_IDEAL=30\nCAMBER_GAIN=0.15\nDCAMBER_0=1.2\nDCAMBER_1=-12\nRELAXATION_LENGTH=0.08\nCX_MULT=1.05\nCOMBINED_FACTOR=2\n[THERMAL_${ax}]\nPERFORMANCE_CURVE=(0=0.8|60=0.95|85=1|100=1|130=0.9)`).join('\n')}\n`,
  'engine.ini': '[HEADER]\nPOWER_CURVE=power.lut\n[ENGINE_DATA]\nINERTIA=0.15\nLIMITER=8500\nLIMITER_HZ=30\nMINIMUM=1000\n[COAST_REF]\nRPM=8000\nTORQUE=100\n',
  'power.lut': '0|0\n1000|150\n3000|250\n5000|330\n7000|350\n8500|320\n',
  'drivetrain.ini': '[TRACTION]\nTYPE=RWD\n[GEARS]\nCOUNT=5\nGEAR_R=-3.0\nGEAR_1=2.8\nGEAR_2=2.0\nGEAR_3=1.55\nGEAR_4=1.25\nGEAR_5=1.05\nFINAL=3.9\n[DIFFERENTIAL]\nPOWER=0.4\nCOAST=0.3\nPRELOAD=50\n[CLUTCH]\nMAX_TORQUE=800\n[AUTOCLUTCH]\nMIN_RPM=1500\nMAX_RPM=2500\n',
  'brakes.ini': '[DATA]\nMAX_TORQUE=2600\nFRONT_SHARE=0.62\n',
  'aero.ini': '[WING_0]\nNAME=BODY\nCHORD=1\nSPAN=1.4\nPOSITION=0,0,0\nLUT_AOA_CL=(-10=-0.1|0=0.1|10=0.2)\nLUT_AOA_CD=(-10=0.35|0=0.32|10=0.35)\nCL_GAIN=1\nCD_GAIN=1\nANGLE=0\n',
};

/** The data with each named file's text changed, written to its own folder */
function variant(name: string, edits: Record<string, (text: string) => string> = {}): string {
  const dir = join(tmp, name, 'data');
  mkdirSync(dir, { recursive: true });
  for (const [f, text] of Object.entries(INI)) writeFileSync(join(dir, f), (edits[f] ?? ((t) => t))(text));
  for (const f of Object.keys(edits)) if (!(f in INI)) writeFileSync(join(dir, f), edits[f](''));
  return dir;
}

async function main(): Promise<void> {
  console.log('\n== Numbers as the game reads them');
  check('a number as it stands', readNumber('2.75') === 2.75 && readNumber('-0.5e-3') === -0.0005);
  check('a non-breaking space after it (a data.acd gives "Â ")', readNumber('2.750Â Â ') === 2.75, String(readNumber('2.750Â Â ')));
  check('a cut exponent, a key run into the value, a letter after it', readNumber('1.602e') === 1.602 && readNumber('0ZONE_FRONT_CL=0') === 0 && readNumber('-0.31d') === -0.31);
  check('text that starts with no number is none', Number.isNaN(readNumber('abc')) && Number.isNaN(readNumber('.')));
  check('a table line with a second point: its leading number', JSON.stringify(parseLut('0|0.0.018\n1|2\n')) === '[[0,0],[1,2]]', JSON.stringify(parseLut('0|0.0.018\n1|2\n')));
  check('an inline table the same way', JSON.stringify(parseInlineLut('(0=1.0x|10=2)')) === '[[0,1],[10,2]]');

  console.log('\n== Values a conversion gets wrong, the game shrugging them off');
  const plain = acPhysicsPatch(variant('plain'), { base: 'bmw-m1-procar' });
  const negative = acPhysicsPatch(variant('negsteer', { 'car.ini': (t) => t.replace('STEER_RATIO=15', 'STEER_RATIO=-15') }), { base: 'bmw-m1-procar' });
  const nv = (path: string) => valueAt(negative.file.profile, path);
  check('a negative steer ratio: its size, the lock the same as a positive one', nv('steerRatio') === 15 && near(nv('config.chassis.maxRoadWheelDeg'), 18), `${nv('steerRatio')} ${nv('config.chassis.maxRoadWheelDeg')}`);

  // The brake discs V4 heats: no file gives them, and a 1985 hatchback's under a fast car lost half its braking to heat
  const road = VEHICLE_MODELS['vw-scirocco-gtx'].simProfile!;
  const rims = (r: number) => ({ front: r, rear: r });
  const plan = road.speedProfile!;
  const itself = { massKg: plan.massKg, vMaxMs: plan.vMaxMs, frontShare: road.config.brakes.front_bias, rimRadiusM: rims(0.2) };
  const discsOf = (c: Partial<typeof itself>) => roadDiscs(road, { ...itself, ...c })!;
  const size = (d: { diameterMm: number; thicknessMm: number; vented: boolean }) => `${d.diameterMm}x${d.thicknessMm}${d.vented ? ' vented' : ''}`;
  check("a car's discs: its base's own on the base's weight and speed", JSON.stringify(discsOf({})) === JSON.stringify(road.config.brakes.discGeometry));
  const changed = Object.entries(VEHICLE_MODELS).filter(([, m]) => {
    const p = m.simProfile;
    const g = p?.config.brakes.discGeometry;
    if (!p?.speedProfile || !g) return false;
    const t = p.config.tyreCompounds[p.config.compoundSlots.soft]!;
    const d = roadDiscs(p, { massKg: p.speedProfile.massKg, vMaxMs: p.speedProfile.vMaxMs, frontShare: p.config.brakes.front_bias, rimRadiusM: { front: t.front.rimRadius, rear: t.rear.rimRadius } });
    return d !== null && (['front', 'rear'] as const).some((ax) => Math.abs(d[ax].diameterMm - g[ax].diameterMm) > 0.5 || Math.abs(d[ax].thicknessMm - g[ax].thicknessMm) > 0.25 || d[ax].vented !== g[ax].vented);
  });
  check('... on every base that states its discs, a GT3 or a kart too', changed.length === 0, changed.map(([id]) => id).join());
  check("... never smaller for a lighter, slower car", JSON.stringify(discsOf({ massKg: 700, vMaxMs: 40 })) === JSON.stringify(road.config.brakes.discGeometry));
  const fast = discsOf({ massKg: 1250, vMaxMs: 90, frontShare: 0.62, rimRadiusM: rims(0.2286) });
  check('... larger for a 1250 kg car of 324 km/h, up to its 18 in rims, vented at the rear too', fast.front.diameterMm === 338 && fast.front.thicknessMm > 28 && fast.front.thicknessMm <= 36 && fast.rear.vented && fast.rear.duct === 0, `${size(fast.front)}, ${size(fast.rear)}`);
  check('... no larger than a small rim holds, nor smaller than any disc is', discsOf({ rimRadiusM: rims(0.127) }).front.diameterMm === 188 && discsOf({ rimRadiusM: rims(0) }).front.diameterMm === 150);
  check('... where the diameter is known, that', discsOf({ massKg: 1250, vMaxMs: 90, diameterMm: { front: 300, rear: 280 } } as Partial<typeof itself>).front.diameterMm === 300);
  check("... and a base that states none keeps V4's own", roadDiscs(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, itself) === null);
  const onRoad = acPhysicsPatch(variant('discs'), { base: 'vw-scirocco-gtx' });
  const d = onRoad.profile.config.brakes.discGeometry!;
  check('a conversion on a road base carries them', d.front.diameterMm > 256 && d.front.diameterMm <= 335 && d.rear.diameterMm > 226 && d.front.duct === 0 && onRoad.mapped.some((m) => m.path === 'config.brakes.discGeometry.front.diameterMm'), `${size(d.front)}, ${size(d.rear)}`);
  check('... and one on a racing base has none', plain.profile.config.brakes.discGeometry === undefined && !plain.unmapped.some((u) => /disc/i.test(u.why)));

  // The aids the real car races with at Pro, from electronics.ini PRESENT (the AMG GT3 base has both)
  const amgPro = VEHICLE_MODELS['amg-gt3'].simProfile!.assistDials.pro;
  const aids = (name: string, ini: string) => acPhysicsPatch(variant(name, { 'electronics.ini': () => ini }), { base: 'amg-gt3' }).profile.assistDials;
  const noAids = aids('noaids', '[ABS]\nPRESENT=0\n[TRACTION_CONTROL]\nPRESENT=0\n');
  const both = aids('bothaids', '[ABS]\nPRESENT=1\nSLIP_RATIO_LIMIT=0.12\n[TRACTION_CONTROL]\nPRESENT=1\nSLIP_RATIO_LIMIT=0.1\n');
  const tcOnly = aids('tconly', '[TRACTION_CONTROL]\nPRESENT=1\n');
  check(
    "a car without ABS or TC in its data races without them at Pro, on a base that has both",
    amgPro.absLevel > 0 && amgPro.tcLevel > 0 && noAids.pro.absLevel === 0 && noAids.pro.tcLevel === 0,
    JSON.stringify(noAids.pro),
  );
  check("... one with both has them at Pro (at the levels its data gives), and the other presets stay the base's", both.pro.absLevel > 0 && both.pro.tcLevel > 0 && JSON.stringify(noAids.semi_pro) === JSON.stringify(VEHICLE_MODELS['amg-gt3'].simProfile!.assistDials.semi_pro), JSON.stringify(both.pro));
  check("... one with TC and no [ABS] section: TC kept, no ABS at Pro (a GTE's)", tcOnly.pro.tcLevel === amgPro.tcLevel && tcOnly.pro.absLevel === 0, JSON.stringify(tcOnly.pro));
  const m1Aids = acPhysicsPatch(variant('m1abs', { 'electronics.ini': () => '[ABS]\nPRESENT=1\n' }), { base: 'bmw-m1-procar' });
  check("... one with ABS on a base without it at Pro: none there, said why", m1Aids.profile.assistDials.pro.absLevel === 0 && m1Aids.unmapped.some((u) => /\[ABS\] PRESENT/.test(u.from)));

  // An aid its base lacks at Pro: the level its own tyre's peaks make nearest its data's slip target
  const r8 = VEHICLE_MODELS['audi-r8-hit'].simProfile!;
  const r8Peaks = tyrePeakSlips(r8);
  check("the tyre's peaks are read as the game reads them (the R8 Hypercar's stored 0.0939 brake, 0.1155 drive)", Math.abs(r8Peaks.brake - 0.0939) < 5e-5 && Math.abs(r8Peaks.drive - 0.1155) < 5e-5, `${r8Peaks.brake.toFixed(4)} / ${r8Peaks.drive.toFixed(4)}`);
  const r8Bare = { ...r8, assistDials: { ...r8.assistDials, pro: { ...r8.assistDials.pro, tcLevel: 0, absLevel: 0 } } };
  const r8Aids = aidValuesFor(r8, r8Bare, { absTarget: 0.15, tcTarget: 0.2, from: { abs: 'ABS', tc: 'TC' } });
  const aidAt = (vals: { path: string; value: unknown }[], path: string) => vals.find((v) => v.path === path)?.value;
  check(
    "the R8 Hypercar's own data (ABS 15 %, TC 20 %) gives its hand-set Pro levels, ABS 1 and TC 2",
    aidAt(r8Aids, 'assistDials.pro.absLevel') === r8.assistDials.pro.absLevel && aidAt(r8Aids, 'assistDials.pro.tcLevel') === r8.assistDials.pro.tcLevel && JSON.stringify(aidAt(r8Aids, 'electronics.tcLevels')) === JSON.stringify(r8.electronics?.tcLevels),
    JSON.stringify({ abs: aidAt(r8Aids, 'assistDials.pro.absLevel'), tc: aidAt(r8Aids, 'assistDials.pro.tcLevel') }),
  );
  const m1Aided = acPhysicsPatch(variant('m1aided', { 'electronics.ini': () => '[ABS]\nPRESENT=1\nSLIP_RATIO_LIMIT=0.15\n[TRACTION_CONTROL]\nPRESENT=1\nSLIP_RATIO_LIMIT=0.12\n' }), { base: 'bmw-m1-procar' });
  const m1Peaks = tyrePeakSlips(m1Aided.profile);
  const m1Pro = m1Aided.profile.assistDials.pro;
  const m1Tc = m1Aided.profile.electronics!.tcLevels;
  const nearestAbs = [...Array(12).keys()].map((i) => i + 1).reduce((b, l) => (Math.abs(ABS_LEVEL_PEAK_SHARE[l - 1] * m1Peaks.brake - 0.15) < Math.abs(ABS_LEVEL_PEAK_SHARE[b - 1] * m1Peaks.brake - 0.15) ? l : b), 1);
  check(
    "a car with ABS and TC on a base without either at Pro (the M1) gets the levels its tyres make nearest its data",
    m1Pro.absLevel === nearestAbs && m1Pro.tcLevel > 0 && Math.abs(m1Tc[12 - m1Pro.tcLevel] - 0.12) <= Math.min(...m1Tc.map((x) => Math.abs(x - 0.12))) + 1e-9,
    `ABS ${m1Pro.absLevel} (${(ABS_LEVEL_PEAK_SHARE[m1Pro.absLevel - 1] * m1Peaks.brake).toFixed(3)}), TC ${m1Pro.tcLevel} (${m1Tc[12 - m1Pro.tcLevel]})`,
  );
  check("... its TC levels are built on its own tyre's peak drive slip", JSON.stringify(m1Tc) === JSON.stringify(tcLevelsForPeak(m1Peaks.drive, VEHICLE_MODELS['bmw-m1-procar'].simProfile!.electronics?.tc1PeakShare)));

  const heave = acPhysicsPatch(
    variant('heave', { 'suspensions.ini': (t) => `${t.replace('SPRING_RATE=120000', 'SPRING_RATE=0')}\n[HEAVE_FRONT]\nSPRING_RATE=900000\n` }),
    { base: 'bmw-m1-procar' },
  );
  check('a corner spring of 0 over a heave spring: a hundredth of the heave rate', valueAt(heave.file.profile, 'config.suspensions.front.springs.wheel_rate') === 9000, String(valueAt(heave.file.profile, 'config.suspensions.front.springs.wheel_rate')));
  const noSpring = acPhysicsPatch(variant('nospring', { 'suspensions.ini': (t) => t.replace('SPRING_RATE=120000', 'SPRING_RATE=0') }), { base: 'bmw-m1-procar' });
  const m1Front = VEHICLE_MODELS['bmw-m1-procar'].simProfile!.config.suspensions.front.springs.wheel_rate;
  check("... and none: the base's corner spring, said why", noSpring.profile.config.suspensions.front.springs.wheel_rate === m1Front && noSpring.unmapped.some((u) => /SPRING_RATE/.test(u.from) && /stands in/.test(u.why)));

  const noClutch = acPhysicsPatch(variant('noclutch', { 'drivetrain.ini': (t) => t.replace('MAX_TORQUE=800', 'MAX_TORQUE=0') }), { base: 'bmw-m1-procar' });
  const eff = VEHICLE_MODELS['bmw-m1-procar'].simProfile!.config.gearbox.efficiency;
  check("a clutch of 0 (an electric car's direct drive): twice the peak torque, never slipping", noClutch.profile.config.clutch.maxTorqueNm === Math.ceil((2 * 350) / eff), String(noClutch.profile.config.clutch.maxTorqueNm));

  const noIdle = acPhysicsPatch(variant('noidle', { 'engine.ini': (t) => t.replace('MINIMUM=1000', 'MINIMUM=0') }), { base: 'bmw-m1-procar' });
  check('an idle of 0: a quarter of the limiter, at most 1000 rpm', noIdle.profile.config.engine.idleRpm === 1000);

  const crawls = acPhysicsPatch(variant('slowidle', { 'engine.ini': (t) => t.replace('MINIMUM=1000', 'MINIMUM=1') }), { base: 'bmw-m1-procar' });
  const veteran = acPhysicsPatch(variant('veteran', { 'engine.ini': (t) => t.replace('MINIMUM=1000', 'MINIMUM=100').replace('LIMITER=8500', 'LIMITER=1500') }), { base: 'bmw-m1-procar' });
  const slow = [crawls, veteran].map((x) => x.profile.config.engine.idleRpm);
  check('an idle under the speed the game calls stalled (an electric car\'s 1 rpm, a 1906 racer\'s 100): above it, so the car pulls away', slow[0] === 1000 && slow[1] === 400 && slow.every((x) => x > stallSpeedRpm(x)), slow.join());
  const away = await driveCheck(crawls.profile);
  check('... and it drives', away.ok, away.problems.join('; '));

  const dying = acPhysicsPatch(variant('traffic', { 'power.lut': () => '0|100\n1000|150\n2000|120\n2500|0\n8500|0\n' }), { base: 'bmw-m1-procar' });
  const m1 = VEHICLE_MODELS['bmw-m1-procar'].simProfile!.config;
  check("an engine that dies at 2000 rpm of 8500: the base's engine, a warning, the rest its own", JSON.stringify(dying.profile.config.engine.powerCurve) === JSON.stringify(m1.engine.powerCurve) && dying.warnings.some((w) => /no power above 2[0-9]00 rpm/.test(w)) && dying.profile.config.chassis.totalMassKg === 1100, dying.warnings.join(' '));
  const drives = await driveCheck(dying.profile);
  check('... and it drives', drives.ok, drives.problems.join('; '));

  const named = acPhysicsPatch(variant('named', { 'engine.ini': (t) => t.replace('POWER_CURVE=power.lut', 'POWER_CURVE=engine_v2.lut'), 'engine_v2.lut': () => '0|0\n1000|300\n8500|300\n' }), { base: 'bmw-m1-procar' });
  check('the torque table engine.ini [HEADER] POWER_CURVE names, not power.lut', named.mapped.some((v) => v.path === 'config.engine.powerCurve' && /engine_v2\.lut/.test(v.from)));

  // Two turbos, each boosting in its own gears under a controller (Kunos's 488 has ten): the gear that boosts most at
  // each rpm, not the two added, nor the WASTEGATE of 1 the controllers override
  const turbo = (n: number) => `[TURBO_${n}]\nLAG_UP=0.99\nLAG_DN=0.99\nMAX_BOOST=1\nWASTEGATE=1\nREFERENCE_RPM=1000\nGAMMA=1\n`;
  const controlled = acPhysicsPatch(
    variant('ctrl', {
      'engine.ini': (t) => `${t}${turbo(0)}${turbo(1)}`,
      'ctrl_turbo0.ini': () => '[CONTROLLER_0]\nINPUT=RPMS\nCOMBINATOR=ADD\nLUT=(|0=0.6|9000=0.6|)\nUP_LIMIT=10000\nDOWN_LIMIT=0\n[CONTROLLER_1]\nINPUT=GEAR\nCOMBINATOR=MULT\nLUT=(|0=0|1=1|2=1|3=0|4=0|5=0|)\n',
      'ctrl_turbo1.ini': () => '[CONTROLLER_0]\nINPUT=RPMS\nCOMBINATOR=ADD\nLUT=(|0=0.5|9000=0.5|)\n[CONTROLLER_1]\nINPUT=GEAR\nCOMBINATOR=MULT\nLUT=(|0=0|1=0|2=0|3=1|4=1|5=1|)\n[CONTROLLER_2]\nINPUT=GAS\nCOMBINATOR=MULT\nLUT=(|0=0.5|1=1|)\nUP_LIMIT=0.4\n',
    }),
    { base: 'bmw-m1-procar' },
  );
  const kwAt = lutAt(controlled.profile.config.engine.powerCurve as [number, number][], 5000);
  check('boost controllers: the gear that boosts most (0.6 bar), its limits on the value so far', near(kwAt, (((330 * 1.6) / eff) * 5000 * Math.PI) / 30 / 1000, 1e-4), `${kwAt.toFixed(1)} kW at 5000 rpm`);
  // Gears 1–2 boost 0.6 bar, 3–5 the second turbo's 0.4 (its GAS controller's UP_LIMIT): each gear's share of the most
  const byGear = controlled.profile.config.engine.torqueByGear as [number, number][] | undefined;
  check(
    '... each gear its own boost: the torque by gear, the controllers not listed as dropped',
    !!byGear && byGear.length === 5 && near(byGear[0][1], 1, 1e-3) && near(byGear[1][1], 1, 1e-3) && byGear.slice(2).every(([, s]) => near(s, 1.4 / 1.6, 1e-3)) && !controlled.unmapped.some((u) => /^ctrl_turbo\d\.ini$/.test(u.from)),
    JSON.stringify(byGear),
  );
  // A base without a turbo takes the car's, its lag with it
  const lagged = acPhysicsPatch(variant('lag', { 'engine.ini': (t) => `${t}${turbo(0)}` }), { base: 'bmw-m1-procar' });
  const tb = lagged.profile.config.engine.turbo;
  check('a turbo on a base without one: carried, its lag with it', !!tb && near(tb.maxBoost, 1) && tb.spoolUpS > 0 && tb.spoolDownS > 0 && lagged.profile.turbo === true, JSON.stringify(tb));
  // AC's [AUTO_SHIFTER] UP of 800 on a GT4 Mustang revving to 8250: a slip of the data, the base's shift point instead
  const slip = acPhysicsPatch(variant('autoup', { 'drivetrain.ini': (t) => `${t}[AUTO_SHIFTER]\nUP=800\nDOWN=4500\n` }), { base: 'bmw-m1-procar' });
  check('an auto-shift UP under half the limiter: refused, the base\'s on this limiter', slip.profile.config.gearbox.gears.upshift_rpm > 4250 && slip.unmapped.some((u) => /AUTO_SHIFTER\] UP/.test(u.from)), String(slip.profile.config.gearbox.gears.upshift_rpm));

  // A base without a plank meets the road with its floor at the pickups
  const sunk = acPhysicsPatch(variant('sunk', { 'car.ini': (t) => t.replace('PICKUP_FRONT_HEIGHT=-0.30', 'PICKUP_FRONT_HEIGHT=-0.90') }), { base: 'vw-scirocco-gtx' });
  const front = sunk.profile.config.aero.front_target_height;
  const rear = sunk.profile.config.aero.rear_target_height;
  check('pickups under the road, a base without a plank: raised to 2 cm clear', near(Math.min(front, rear), 0.02, 1e-3) && sunk.unmapped.some((u) => /PICKUP/.test(u.from) && /raised/.test(u.why)), `${front} ${rear}`);
  const level = acPhysicsPatch(variant('level'), { base: 'vw-scirocco-gtx' });
  check('... and pickups above it left as they are', !level.unmapped.some((u) => /PICKUP/.test(u.from)));

  console.log('\n== The tyre law the data states');
  // Data of versions before 10 often state both laws; DX0 is then sometimes 0 or a leftover
  const v7 = acPhysicsPatch(variant('v7', { 'tyres.ini': (t) => t.replace('VERSION=10', 'VERSION=7').replace(/DX_REF=1.45/g, 'DX_REF=1.45\nDX0=0\nDX1=-0.05').replace(/DY_REF=1.4/g, 'DY_REF=1.4\nDY0=3.3\nDY1=-0.05') }), { base: 'bmw-m1-procar' });
  const slot = v7.profile.config.compoundSlots.soft;
  const md = v7.profile.config.tyreCompounds[slot]!.modelData;
  check('version 7 stating DX_REF, DY_REF, LS_EXP and FZ0: that law, not a DX0 of 0', near(md.Dx0, 1.45, 1e-4) && near(md.Dy0, 1.4, 1e-4) && md.Fz0 === 3000, `Dx0 ${md.Dx0} Dy0 ${md.Dy0} Fz0 ${md.Fz0}`);
  const v4 = acPhysicsPatch(variant('v4', { 'tyres.ini': (t) => t.replace('VERSION=10', 'VERSION=4').replace(/DX_REF=1.45/g, 'DX0=1.5\nDX1=-0.05').replace(/DY_REF=1.4/g, 'DY0=1.5\nDY1=-0.05') }), { base: 'bmw-m1-procar' });
  check('version 4 stating the old law alone: its terms, not a reference law', v4.mapped.some((v) => /modelData\.Dx0$/.test(v.path) && /DX0, DX1/.test(v.from)));
  check('a version 10 term under a version 4 header: listed once, as that version reads it', v4.unmapped.filter((u) => /\bFLEX_GAIN/.test(u.from)).length === 1 && v4.unmapped.some((u) => /a version 10 term/.test(u.why)));

  console.log('\n== The launch clutch');
  // The car's own: the lowest rpm from its clutch lock + 500 to its peak torque where first gear turns the driven
  // wheels as hard as they grip, read from the finished profile, on every base (most have none of their own)
  const launchOf = (dir: string, base: VehicleModelId = 'porsche-934-rsr') => {
    const p = acPhysicsPatch(dir, { base });
    return { rpm: p.profile.config.clutch.launchRpm, want: launchRpmFor(p.profile), from: p.mapped.find((v) => v.path === 'config.clutch.launchRpm')?.from ?? '' };
  };
  const own = launchOf(variant('plain'));
  check("the car's launch rpm, the profile's own, between the clutch lock + 500 and the peak torque", own.rpm === own.want && own.rpm! >= 3000 && own.rpm! <= 7000 && /AUTOCLUTCH/.test(own.from), String(own.rpm));
  check('... on a base without a launch of its own as well', launchOf(variant('plain'), 'bmw-m1-procar').rpm !== undefined && VEHICLE_MODELS['bmw-m1-procar'].simProfile!.config.clutch.launchRpm === undefined);
  check('... 500 rpm over a clutch that locks higher', launchOf(variant('lock', { 'drivetrain.ini': (t) => t.replace('MAX_RPM=2500', 'MAX_RPM=4200') })).rpm! >= 4700);
  const strong = launchOf(variant('strong', { 'power.lut': () => '0|0\n1000|600\n3000|800\n5000|900\n7000|900\n8500|850\n' })).rpm!;
  const heavy = launchOf(variant('heavy', { 'car.ini': (t) => t.replace('TOTALMASS=1100', 'TOTALMASS=1600') })).rpm!;
  check('... lower for an engine that spins the wheels sooner, higher for a heavier car', strong === 3000 && heavy > own.rpm!, `${strong} ${own.rpm} ${heavy}`);

  console.log('\n== Four-wheel drive');
  const awd2 = acPhysicsPatch(
    variant('awd2', {
      'drivetrain.ini': (t) => `${t.replace('TYPE=RWD', 'TYPE=AWD2')}[AWD2]\nCENTRE_MAX_TORQUE=1\nCENTRE_RAMP_TORQUE=200\nREAR_DIFF_POWER=0.3\nREAR_DIFF_COAST=0.2\nREAR_DIFF_PRELOAD=20\nFRONT_DIFF_POWER=0.1\nFRONT_DIFF_COAST=0.1\nFRONT_DIFF_PRELOAD=0\n`,
      'ctrl_awd2.ini': () => '[CONTROLLER_0]\nINPUT=GEAR\nCOMBINATOR=ADD\nLUT=(|1=900|2=600|3=300|4=300|5=300|)\n[CONTROLLER_1]\nINPUT=GAS\nCOMBINATOR=MULT\nLUT=(|0=0|1=1|)\nUP_LIMIT=800\n',
    }),
    { base: 'nissan-r32-jtcc' },
  );
  const centre = awd2.profile.config.awd!.centre;
  check('AWD2 controllers: their torque in each gear, not the CENTRE_MAX_TORQUE of 1 they replace', centre.maxTorqueNm === 800 && JSON.stringify(centre.maxTorqueByGear) === '[[1,800],[2,600],[3,300],[4,300],[5,300]]' && centre.rampNmPerRadS === 200, JSON.stringify(centre));
  const awd = acPhysicsPatch(
    variant('awd', {
      'drivetrain.ini': (t) => `${t.replace('TYPE=RWD', 'TYPE=AWD')}[AWD]\nFRONT_SHARE=40\nCENTRE_DIFF_POWER=0.1\nCENTRE_DIFF_COAST=0.1\nCENTRE_DIFF_PRELOAD=10\nREAR_DIFF_POWER=0.25\nREAR_DIFF_COAST=0.4\nREAR_DIFF_PRELOAD=15\nFRONT_DIFF_POWER=0.06\nFRONT_DIFF_COAST=0.05\nFRONT_DIFF_PRELOAD=0\n`,
    }),
    { base: 'nissan-r32-jtcc' },
  );
  const ac = awd.profile.config;
  check(
    "AWD: its [AWD] rear and front differentials, not [DIFFERENTIAL]",
    ac.differential.settings.power === 0.25 && ac.differential.settings.preload === 15 && ac.awd!.secondaryDiff.power === 0.06 && ac.awd!.secondaryDiff.coast === 0.05,
    `${JSON.stringify(ac.differential.settings)} ${JSON.stringify(ac.awd!.secondaryDiff)}`,
  );
  const first = 0.5 * 350 * 2.8 * 3.9 + 10;
  check(
    '... the centre: the front share + its locking × the peak torque through each gear, handed over stiffly',
    near(ac.awd!.centre.maxTorqueNm, Math.round(first)) && ac.awd!.centre.maxTorqueByGear?.length === 5 && near(ac.awd!.centre.maxTorqueByGear![4][1], Math.round(0.5 * 350 * 1.05 * 3.9 + 10)) && ac.awd!.centre.rampNmPerRadS >= Math.round(first),
    JSON.stringify(ac.awd!.centre),
  );

  console.log('\n== Values the base model lacks, carried where the game takes them');
  const extras = acPhysicsPatch(
    variant('extras', {
      'car.ini': (t) => `${t}[FUELTANK]\nPOSITION=0,0.25,-0.6\n`,
      'engine.ini': (t) => t.replace('MINIMUM=1000', 'MINIMUM=1000\nALTITUDE_SENSITIVITY=0.1'),
      'suspensions.ini': (t) => t.replace(/TYPE=DWB/g, 'TYPE=DWB\nPROGRESSIVE_SPRING_RATE=40000'),
      'tyres.ini': (t) => t.replace(/RADIUS=0.31/g, 'RADIUS=0.31\nRADIUS_ANGULAR_K=0.02').replace(/(\[REAR\][^[]*?)FZ0=3000/, '$1FZ0=3600').replace(/(\[REAR\][^[]*?)DX_REF=1.45/, '$1DX_REF=1.5'),
    }),
    { base: 'amg-gt3' },
  );
  const ec = extras.profile.config;
  const soft = ec.tyreCompounds[ec.compoundSlots.soft]!;
  const gt3Base = VEHICLE_MODELS['amg-gt3'].simProfile!.config;
  check('none of these in the base: the test means something', gt3Base.chassis.fuelTank === undefined && gt3Base.engine.airDensitySensitivity === undefined && gt3Base.suspensions.front.bumpStop?.hardStop === undefined);
  check('the fuel tank: car.ini [FUELTANK] POSITION', near(ec.chassis.fuelTank?.y, 0.25) && near(ec.chassis.fuelTank?.z, -0.6), JSON.stringify(ec.chassis.fuelTank));
  check('altitude: engine.ini ALTITUDE_SENSITIVITY', near(ec.engine.airDensitySensitivity, 0.1));
  check('bump stops and packers: the hard stop', !!ec.suspensions.front.bumpStop?.hardStop && ec.suspensions.front.bumpStop.hardStop.rate > 0, JSON.stringify(ec.suspensions.front.bumpStop?.hardStop));
  check('progressive springs: the rocker progressivity', ec.suspensions.front.rockerProgressivityPerM! > 0 && ec.suspensions.front.rockerProgressivityPerM! <= 20, String(ec.suspensions.front.rockerProgressivityPerM));
  check('tyre growth: RADIUS_ANGULAR_K, mm per rad/s', near(soft.front.radiusGrowthPerRadS, 0.00002) && near(soft.rear.radiusGrowthPerRadS, 0.00002));
  check("the rear tyre's own law: its FZ0 and DX_REF", soft.rearOverride?.modelData?.Fz0 === 3600 && near(soft.rearOverride?.modelData?.Dx0, 1.5, 1e-4), JSON.stringify(soft.rearOverride?.modelData));
  // The game's own check of the file: the optional values pass it, a malformed one is refused, and none reach a car
  // without them
  const edited = (edit: (p: any) => void) => {
    const f = structuredClone(extras.file) as any;
    edit(f.profile);
    return modSimProfile(VEHICLE_MODELS['amg-gt3'].simProfile!, f, 'ac-physics-check');
  };
  check('the patch passes the game\'s check of a physics file', edited(() => {}).ok);
  // The AI's plan on the 2026 F1 car, which plans on the circuit's own guide: the car's own, scaled from the 2026 car's
  const onF1 = acPhysicsPatch(variant('plain'), { base: 'f12026-car' });
  const f1Plan = onF1.profile.speedProfile;
  check(
    "on the 2026 F1 car (no plan of its own): the car's own plan, its mass and power from the data, grip and load sensitivity from the 2026 car's",
    !VEHICLE_MODELS['f12026-car'].simProfile!.speedProfile && f1Plan !== undefined && f1Plan.massKg === plain.profile.speedProfile?.massKg && f1Plan.maxDrivePowerW === plain.profile.speedProfile?.maxDrivePowerW && f1Plan.muLoadExp === 0.1 && f1Plan.muLat > 0.5 && f1Plan.muLat < 3,
    JSON.stringify(f1Plan),
  );
  check('... a hard stop of negative range refused', !edited((p) => (p.config.suspensions.front.bumpStop.hardStop = { range: -0.05, rate: 100000 })).ok);
  check('... a fuel tank without its height refused', !edited((p) => (p.config.chassis.fuelTank = { z: -0.6 })).ok);
  const onM1 = structuredClone(plain.file) as any;
  onM1.profile.config.suspensions.front.rockerProgressivityPerM = 50;
  check('... a rocker progressivity past 20 /m refused (the M1 has none of its own)', plain.profile.config.suspensions.front.rockerProgressivityPerM === 0 && !modSimProfile(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, onM1, 'ac-physics-check').ok);
  check('... a turbo without its lag refused', !edited((p) => (p.config.engine.turbo = { maxBoost: 1 })).ok);
  check('... a rear tyre value the front lacks refused', !edited((p) => { const c = Object.values(p.config.tyreCompounds as Record<string, any>)[0]; c.rearOverride = { modelData: { noSuchTerm: 1 } }; }).ok);

  console.log('\n== Multi-turbo (extraTurbos)');
  const flatGround: ConstructorParameters<typeof VehiclePhysics>[0]['ground'] = {
    query(_x, _z, _probeY, out) {
      out.height = 0;
      out.nx = 0;
      out.ny = 1;
      out.nz = 0;
      out.grip = 1;
      out.surface = 'road';
      return true;
    },
  };
  const twinTurboIni = (t: string) =>
    `${t}[TURBO_0]\nLAG_UP=0.96\nLAG_DN=0.98\nMAX_BOOST=0.8\nWASTEGATE=0.8\nREFERENCE_RPM=3000\nGAMMA=1.5\nDISPLAY_MAX_BOOST=0.8\n[TURBO_1]\nLAG_UP=0.995\nLAG_DN=0.99\nMAX_BOOST=1.0\nWASTEGATE=1.0\nREFERENCE_RPM=5000\nGAMMA=2.0\nDISPLAY_MAX_BOOST=1.0\n`;
  const twinTurbo = acPhysicsPatch(variant('twin-turbo', { 'engine.ini': twinTurboIni }), { base: 'bmw-m1-procar' });
  const ttEng = twinTurbo.profile.config.engine;
  check(
    'twin-turbo populates config.engine.extraTurbos with no skip for TURBO_1',
    !!ttEng.turbo &&
      Array.isArray(ttEng.extraTurbos) &&
      ttEng.extraTurbos.length === 1 &&
      near(ttEng.extraTurbos[0].maxBoost, 1.0, 1e-4) &&
      ttEng.extraTurbos[0].spoolUpS > ttEng.turbo.spoolUpS &&
      !twinTurbo.unmapped.some((u) => /TURBO_1/.test(u.from)) &&
      modSimProfile(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, twinTurbo.file, 'twin-turbo-check').ok,
    `t0.spoolUpS=${ttEng.turbo?.spoolUpS.toFixed(3)} t1.spoolUpS=${ttEng.extraTurbos?.[0]?.spoolUpS.toFixed(3)}`,
  );
  const badExtraTurbo = structuredClone(twinTurbo.file) as any;
  badExtraTurbo.profile.config.engine.extraTurbos = [{ maxBoost: 1 }];
  check('... malformed extraTurbos refused', !modSimProfile(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, badExtraTurbo, 'bad-tt').ok);

  const ttSim = new VehiclePhysics({ config: twinTurbo.profile.config, ground: flatGround });
  ttSim.reset(0, 0, 0, 25);
  let ttNaN = false;
  let maxBar = 1;
  for (let i = 0; i < 600; i++) {
    ttSim.step(1 / 500, { throttle: 1, brake: 0, steer: 0 });
    const bar = ttSim.turboBoostBar;
    if (!Number.isFinite(bar) || !Number.isFinite(ttSim.telemetry.rpm) || !Number.isFinite(ttSim.telemetry.speedKmh)) ttNaN = true;
    if (bar > maxBar) maxBar = bar;
  }
  check(
    'twin-turbo runtime spools both turbos independently with zero NaN and summed boost bar > single turbo',
    !ttNaN && maxBar > 1.85,
    `maxBoostBar=${maxBar.toFixed(2)}`,
  );
  const ttDrive = await driveCheck(twinTurbo.profile);
  check('twin-turbo car passes driveCheck', ttDrive.ok, ttDrive.problems.join('; '));

  console.log('\n== The not-carried list');
  const keys = plain.unmapped.map((u) => `${u.from} | ${u.why}`);
  check('each value and reason once, whichever base slots it would have filled', new Set(keys).size === keys.length && !keys.some((k) => /tyreCompounds\.(?!<compound>)\w+\./.test(k)));
  const lines = notCarriedLines(plain);
  const total = plain.notCarried.reduce((n, g) => n + g.count, 0);
  check('a few lines by kind, every value counted in one', lines.length > 0 && lines.length <= 5 && total === plain.unmapped.length, lines.join(' / '));

  console.log("\n== The base model's choice");
  const facts = (f: Partial<AcCarFacts>): AcCarFacts => ({ name: '', className: 'race', tags: [], traction: 'RWD', massKg: 1200, peakKw: 350, turbo: false, clA: 0, ...f });
  const cases: [string, Partial<AcCarFacts>, VehicleModelId[]][] = [
    ['an LMP2 its modder tagged a single seater: a prototype base', { name: 'Oreca 07', tags: ['lmp2', 'prototype', 'singleseater'], massKg: 930, peakKw: 440 }, ['lc-lmdh', 'mtr-496r']],
    ['a Can-Am car tagged a single seater', { name: 'McLaren M8C', className: 'prototype', tags: ['can-am', 'singleseater'], year: 1970, massKg: 680, peakKw: 520 }, ['lc-lmdh']],
    ['a Radical (prototype class, single-seater tag)', { name: 'Radical SR3', className: 'prototype', tags: ['singleseater'], massKg: 560, peakKw: 170 }, ['mtr-496r']],
    ['a traffic car named for a 1990s racer: a road base', { name: 'Subaru Impreza 22B', className: 'traffic', tags: ['traffic', 'turbo'], year: 1998, peakKw: 200 }, ['liana', 'vw-scirocco-gtx']],
    ['a single seater still an open-wheeler', { tags: ['singleseater', 'formula'], massKg: 600, peakKw: 450 }, ['f12026-car']],
    ['a classic turbo racer', { tags: ['gt', 'turbo'], year: 1976, turbo: true, massKg: 1100, peakKw: 440 }, ['porsche-934-rsr']],
    ['a GT named for its road car (McLaren F1 GTR): no open-wheeler', { name: 'McLaren F1 GTR', tags: ['#Vintage GT', 'rwd', 'race', 'gt', 'vintage'], year: 1995, massKg: 1050, peakKw: 450 }, ['bmw-m1-procar']],
    ['an "F1" in a formula car\'s name alone: an open-wheeler', { name: 'Lotus 72D F1', tags: ['rwd', 'race'], year: 1972, massKg: 600, peakKw: 330 }, ['f12026-car']],
  ];
  for (const [label, f, want] of cases) {
    const got = chooseBaseModel(facts(f));
    check(`${label} → ${want.join(' or ')}`, want.includes(got.base), `${got.base}: ${got.why}`);
  }
  // The class it joins: its own kind, not its base's (a GT on the M1 is still a GT)
  const hypercarClass = isVehicleClassId('hypercar') ? 'hypercar' : 'proto';
  const classCases: [string, Partial<AcCarFacts>, VehicleModelId, string][] = [
    ['a modern GT3 on the AMG: GT', { name: 'Audi R8 LMS', tags: ['gt3', 'rwd'], year: 2019 }, 'amg-gt3', 'gt3'],
    ['a modern GT whose physics fell back to the M1: still GT', { name: 'Ferrari 488 GTE', tags: ['gte'], year: 2018 }, 'bmw-m1-procar', 'gt3'],
    ['an LMP2 on the LC-LMDH base: a prototype', { name: 'Oreca 07', tags: ['lmp2', 'prototype'], year: 2022 }, 'lc-lmdh', 'proto'],
    [`an LMDh on the 496R base: ${hypercarClass}`, { name: 'Cadillac V-Series.R', tags: ['lmdh', 'prototype'], year: 2023 }, 'mtr-496r', hypercarClass],
    ['a four-wheel-drive street car on the R32: road', { name: 'Nissan GT-R', className: 'street', tags: ['awd'], traction: 'AWD' }, 'nissan-r32-jtcc', 'road'],
    ['a 1990s GT on the R33: classic', { name: 'Nissan 300ZX JGTC', tags: ['jgtc', 'gt500'], year: 1995 }, 'nissan-r33-jgtc', 'classic'],
    ['an FSAE car: Formula Student', { name: 'TU Racing FS', tags: ['formula student', 'singleseater'], year: 2022 }, 'cat04', 'fs'],
    ['an open-wheeler that fell back to the M1: still open-wheel', { name: 'Lotus 49', tags: ['formula', 'vintage'], year: 1967 }, 'bmw-m1-procar', 'f1'],
    ['a race car its words name no kind for: its base\'s class', { name: 'Track Special', tags: ['race'] }, 'mtr-496r', 'proto'],
  ];
  for (const [label, f, base, want] of classCases) {
    const got = chooseCarClass(facts(f), base);
    check(`${label} → ${want}`, got.classId === want, `${got.classId}: ${got.why}`);
  }
  // When the chosen base doesn't drive the car: bases driving the same wheels
  check('a rear-driven car off the 2026 car: the 2007 car, then the M1', JSON.stringify(fallbackBases('f12026-car', 'RWD')) === '["f1-2007","bmw-m1-procar"]');
  check('a front-driven car: the other front-driven base alone', JSON.stringify(fallbackBases('liana', 'FWD')) === '["vw-scirocco-gtx"]');
  check('a four-wheel-drive car: none (the R32 is the one with a centre coupling)', fallbackBases('nissan-r32-jtcc', 'AWD').length === 0);

  // The fallback run, a stand-in for the drive check failing the bases it's told to: what the player is told, and what
  // the importer is handed when no base drives the car
  const car = variant('fallback');
  const chosen = acPhysicsPatch(car).base;
  const next = fallbackBases(chosen, 'RWD');
  const standIn = (fails: number) => {
    let calls = 0;
    return async () => ({ ok: ++calls > fails, problems: calls > fails ? [] : [`problem ${calls}`] }) as DriveCheck;
  };
  const rescued = await drivablePhysics(car, { check: standIn(1) });
  check(
    `failing on its chosen ${chosen}: the next base, ${next[0]}, with why and a warning`,
    rescued.drive.ok && rescued.patch.base === next[0] && JSON.stringify(rescued.tried) === JSON.stringify([{ base: chosen, problems: ['problem 1'] }]),
    `${rescued.patch.base}: ${rescued.patch.why} | ${rescued.patch.warnings.at(-1)}`,
  );
  const stuck = await drivablePhysics(car, { check: standIn(99) });
  check(
    'driving on none: its chosen base and problems, every base tried listed',
    !stuck.drive.ok && stuck.patch.base === chosen && JSON.stringify(stuck.tried.map((t) => t.base)) === JSON.stringify([chosen, ...next]) && stuck.drive.problems[0] === 'problem 1',
    stuck.tried.map((t) => t.base).join(', '),
  );
  const kept = await drivablePhysics(car, { base: chosen, check: standIn(1) });
  check("a base the player named: kept, however it drives", !kept.drive.ok && kept.patch.base === chosen && kept.tried.length === 0);
  // A brake balance that spins the car under braking (a stand-in: under 66 % front): moved forward 2 % at a time
  const spins = async (profile: { config: { brakes: { front_bias: number } } }) =>
    ({ ok: profile.config.brakes.front_bias >= 0.655, problems: profile.config.brakes.front_bias >= 0.655 ? [] : ['it spun under braking'] }) as DriveCheck;
  const steadied = await drivablePhysics(car, { base: 'bmw-m1-procar', check: spins as never });
  check(
    'a balance that spins it under braking: 62 % moved to 66 % front, with a warning',
    steadied.drive.ok && near(steadied.patch.profile.config.brakes.front_bias, 0.66, 1e-6) && steadied.patch.base === 'bmw-m1-procar',
    `${steadied.patch.profile.config.brakes.front_bias} | ${steadied.patch.warnings.at(-1)}`,
  );
  // A balance that slides it round on its lap alone (a stand-in: under 70 % front), and one no balance steadies
  const lapSlide = (below: number) => async (profile: { config: { brakes: { front_bias: number } } }, o: { lap?: boolean }) => {
    const slides = !!o.lap && profile.config.brakes.front_bias < below - 0.005;
    return { ok: !slides, problems: slides ? ['it slid 72 deg sideways on its autopilot lap of RISE'] : [], lap: o.lap ? { done: true, lapS: 120, maxSlipDeg: slides ? 72 : 12, slideS: slides ? 1 : 0, beyondM: 0, topKmh: 250 } : undefined } as DriveCheck;
  };
  const balanced = await drivablePhysics(car, { base: 'bmw-m1-procar', lap: true, check: lapSlide(0.7) as never });
  check(
    'a balance that slides it round on its lap: 75 % tried first, then 62 % moved to the first that laps cleanly, 70 %, with a warning',
    balanced.drive.ok && near(balanced.patch.profile.config.brakes.front_bias, 0.7, 1e-6),
    `${balanced.patch.profile.config.brakes.front_bias} | ${balanced.patch.warnings.at(-1)}`,
  );
  let lapsDriven = 0;
  const never = async (profile: { config: { brakes: { front_bias: number } } }, o: { lap?: boolean }) => {
    if (o.lap) lapsDriven++;
    return lapSlide(2)(profile, o);
  };
  const unsteadied = await drivablePhysics(car, { base: 'bmw-m1-procar', lap: true, check: never as never });
  check(
    '... one sliding at 75 % too: its own balance kept, its problem kept, two laps driven (its own, 75 %)',
    !unsteadied.drive.ok && near(unsteadied.patch.profile.config.brakes.front_bias, 0.62, 1e-6) && lapsDriven === 2,
    `${unsteadied.patch.profile.config.brakes.front_bias}, ${lapsDriven} laps`,
  );

  console.log('\n== The fixes, told and left out');
  const one = (fixes: readonly { kind: string; from: string; to: string }[]) => fixes.map((f) => `${f.kind} ${f.from} -> ${f.to}`).join(' | ');
  check('a car that needs none: no fix told', acPhysicsPatch(car, { base: 'bmw-m1-procar' }).fixes.length === 0);
  check('the brake balance moved: a fix with its share before and after, its why the warning', one(steadied.patch.fixes) === 'brake-balance 62 % front -> 66 % front' && steadied.patch.warnings.includes(steadied.patch.fixes[0].why), one(steadied.patch.fixes));
  check('... moved for its lap too', one(balanced.patch.fixes) === 'brake-balance 62 % front -> 70 % front', one(balanced.patch.fixes));
  const asMade = await drivablePhysics(car, { base: 'bmw-m1-procar', check: spins as never, skipFixes: new Set(['brake-balance'] as const) });
  check('... and left out: its own balance, still spinning, nothing told', !asMade.drive.ok && near(asMade.patch.profile.config.brakes.front_bias, 0.62) && asMade.patch.fixes.length === 0);
  const slowDir = variant('slowidle2', { 'engine.ini': (t) => t.replace('MINIMUM=1000', 'MINIMUM=1') });
  const raised = acPhysicsPatch(slowDir, { base: 'bmw-m1-procar' });
  const left = acPhysicsPatch(slowDir, { base: 'bmw-m1-procar', skipFixes: new Set(['idle'] as const) });
  check('an idle raised: a fix, 1 rpm to 1000', raised.fixes.length === 1 && raised.fixes[0].kind === 'idle' && /^1 /.test(raised.fixes[0].from) && /^1000 /.test(raised.fixes[0].to), one(raised.fixes));
  check('... and left out: the 1 rpm of its data', left.profile.config.engine.idleRpm === 1 && left.fixes.length === 0, String(left.profile.config.engine.idleRpm));
  const every = acPhysicsPatch(car, { base: 'bmw-m1-procar', skipFixes: new Set(FIX_KINDS) });
  check('every fix left out of a car that needs none: the same physics', JSON.stringify(every.profile) === JSON.stringify(acPhysicsPatch(car, { base: 'bmw-m1-procar' }).profile));
  check(
    'a drive that only spun or slid can be kept; one that broke or never got going cannot',
    onlyHandling(['it spun under braking', 'it slid 72 deg sideways on its autopilot lap of RISE']) && !onlyHandling([]) && !onlyHandling(['it spun under braking', 'it only reached 40 km/h']),
  );
  const preferred = await drivablePhysics(car, { prefer: 'porsche-934-rsr', check: standIn(0) });
  const past = await drivablePhysics(car, { prefer: 'porsche-934-rsr', check: standIn(1) });
  check('the base of a class asked for: first, and not the last word when the car fails on it', preferred.patch.base === 'porsche-934-rsr' && past.drive.ok && past.patch.base !== 'porsche-934-rsr', `${preferred.patch.base}, then ${past.patch.base}`);

  console.log("\n== What falls short of the car's specs, and why");
  const profile = acPhysicsPatch(car, { base: 'bmw-m1-procar' }).profile;
  const told = (specs: Record<string, string>, drive: Partial<DriveCheck>, itsData?: Parameters<typeof driveWarnings>[4]) =>
    driveWarnings(
      { ok: true, problems: [], t100: 5, topKmh: 250, brakeStopped: true, brakeFromKmh: 200, brakeG: 1.3, ...drive } as DriveCheck,
      parseUiCar(JSON.stringify({ name: 'Test', specs })),
      { clA: 1 },
      'bmw-m1-procar',
      itsData,
    );
  const itsData = { profile, peakKw: 258, hybrid: false };
  check('a car that does what its specs say: nothing', told({ topspeed: '260 km/h', acceleration: '4.5s 0-100', bhp: '350 bhp' }, {}, itsData).length === 0);
  const geared = Math.max(...[180, 200, 220, 240, 260, 280].filter((v) => told({ topspeed: '400 km/h' }, { topKmh: v }, itsData).some((w) => /gearing in its data ends/.test(w))), 0);
  check('a top speed short of its specs at the limiter in top gear: its gearing, with the speed', geared > 0, `${geared} km/h`);
  const weak = told({ acceleration: '2.5s 0-100', bhp: '900 bhp' }, {}, itsData);
  check('slow to 100 km/h with less power in its data than its specs say: both powers', weak.length === 1 && /makes 258 kW, where its specs say 671 kW/.test(weak[0]), weak.join(' '));
  check("... not said of a hybrid, whose motor isn't in its engine's power", !/makes/.test(told({ acceleration: '2.5s 0-100', bhp: '900 bhp' }, {}, { ...itsData, hybrid: true }).join()));
  const tyresHold = told({}, { brakeG: 0.5 }, itsData);
  check('weak braking under brakes that could do more: its tyres or balance', tyresHold.length === 1 && /could do [\d.]+ g, so its tyres' grip or its brake balance/.test(tyresHold[0]), tyresHold.join(' '));
  const softBrakes = acPhysicsPatch(variant('softbrakes', { 'brakes.ini': (t) => t.replace('MAX_TORQUE=2600', 'MAX_TORQUE=800') }), { base: 'bmw-m1-procar' }).profile;
  const torqueHolds = told({}, { brakeG: 0.5 }, { ...itsData, profile: softBrakes });
  check('... under brakes with no more torque: that', torqueHolds.length === 1 && /have the torque for [\d.]+ g and no more/.test(torqueHolds[0]), torqueHolds.join(' '));

  console.log("\n== DRS: the car's own flap on a base with flaps");
  // Three wings by the rear axle and ahead of it: a plain rear wing (CL 0.05 and CD 0.01 a degree, 2 m², at 10 deg), a
  // dummy that does nothing shut and takes lift and drag away open, and a front flap
  const wing = (n: number, name: string, z: number, angle: number, span: number, cl: string, cd: string) =>
    `[WING_${n}]\nNAME=${name}\nCHORD=1\nSPAN=${span}\nPOSITION=0,0.5,${z}\nLUT_AOA_CL=(${cl})\nLUT_AOA_CD=(${cd})\nLUT_GH_CL=(0=1|2=1)\nLUT_GH_CD=(0=1|2=1)\nCL_GAIN=1\nCD_GAIN=1\nANGLE=${angle}\n`;
  const winged = (t: string) =>
    t + wing(1, 'REAR', -2, 10, 2, '0=0|20=1', '0=0|20=0.2') + wing(2, 'DRS', -2, 15, 1, '-10=-0.5|0=-0.4|15=0', '-10=-0.3|0=-0.25|15=0') + wing(3, 'DRSFW', 2, 30, 1, '0=-0.2|30=0', '0=-0.05|30=0');
  const withDrs = (name: string, drs: string | null, base: VehicleModelId = 'f12026-car') =>
    acPhysicsPatch(variant(name, { 'aero.ini': winged, ...(drs === null ? {} : { 'drs.ini': () => drs }) }), { base });
  const flap = (p: ReturnType<typeof withDrs>) => ({ on: p.profile.hasDrs, ...p.profile.config.aero.rhMap!.activeAero });
  const opens = (p: ReturnType<typeof withDrs>, front: number, rear: number, drag: number) => {
    const f = flap(p);
    return f.on && near(f.dClAFront, front, 1e-4) && near(f.dClARear, rear, 1e-4) && near(f.dCdA, drag, 1e-4);
  };
  const noFlap = (p: ReturnType<typeof withDrs>) => JSON.stringify(flap(p)) === JSON.stringify({ on: false, dClAFront: 0, dClARear: 0, dCdA: 0 });
  const dummy = withDrs('drs-dummy', '[WING_2]\nEFFECT=0\n');
  check("a wing that does nothing shut: its table at 0 deg, on the rear axle behind it", opens(dummy, 0, -0.4, -0.25), JSON.stringify(flap(dummy)));
  check('... the shut car as it was without DRS', JSON.stringify({ ...dummy.profile.config.aero, rhMap: { ...dummy.profile.config.aero.rhMap, activeAero: 0 } }) === JSON.stringify({ ...withDrs('drs-none', null).profile.config.aero, rhMap: { ...withDrs('drs-none', null).profile.config.aero.rhMap, activeAero: 0 } }));
  const half = withDrs('drs-half', '[WING_1]\nEFFECT=0.5\n');
  check('EFFECT multiplies the angle (10 deg to 5)', opens(half, 0, -0.5, -0.1), JSON.stringify(flap(half)));
  check('... and left out is 0', opens(withDrs('drs-noeffect', '[WING_1]\nOTHER=1\n'), 0, -1, -0.2));
  check('MODE=ANGLE with a VERSION of 2: ANGLE in its place, a comment after it or not', opens(withDrs('drs-angle', '[HEADER]\nVERSION=2\n[WING_1]\nMODE=ANGLE   ; replaces\nEFFECT=0.5\nANGLE=2\n'), 0, -0.8, -0.16));
  check('... with no HEADER, MODE and ANGLE count for nothing', opens(withDrs('drs-oldangle', '[WING_1]\nMODE=ANGLE\nEFFECT=0.5\nANGLE=2\n'), 0, -0.5, -0.1));
  const past20 = withDrs('drs-pastend', '[WING_2]\nEFFECT=-200\n');
  check("an angle past the table's end: its last value", opens(past20, 0, -0.5, -0.3), JSON.stringify(flap(past20)));
  const pair = withDrs('drs-pair', '[WING_2]\nEFFECT=0\n[WING_3]\nEFFECT=0\n');
  check('two flaps: together, each on its own axle', opens(pair, -0.2, -0.4, -0.3), JSON.stringify(flap(pair)));
  check('no drs.ini, or one that names no wing of the car: no flaps', noFlap(withDrs('drs-none', null)) && noFlap(withDrs('drs-other', '[WING_9]\nEFFECT=0\n')));
  const slower = withDrs('drs-slower', '[WING_1]\nEFFECT=2\n');
  check('a flap that adds drag when open: left shut, and said', noFlap(slower) && slower.unmapped.some((u) => /WING_1/.test(u.from) && /adds drag/.test(u.why)));
  const limited = withDrs('drs-limit', '[WING_2]\nEFFECT=0\n[DEACTIVATION]\nLIMIT_G=0.5\n[DRS_ZONES]\nIGNORE_ZONES=1\n');
  check("its own rules on when it shuts: listed as left out", flap(limited).on && limited.unmapped.filter((u) => /LIMIT_G|IGNORE_ZONES/.test(u.from)).length === 2);
  check('a base without flaps takes none', withDrs('drs-gt', '[WING_2]\nEFFECT=0\n', 'amg-gt3').profile.hasDrs === false);
  // Geared long enough that the air stops it, not its limiter
  const long = acPhysicsPatch(variant('drs-long', { 'aero.ini': winged, 'drs.ini': () => '[WING_2]\nEFFECT=0\n', 'drivetrain.ini': (t) => t.replace('FINAL=3.9', 'FINAL=2.8') }), { base: 'f12026-car' }).profile;
  const [shutRun, openRun] = await Promise.all([driveCheck({ ...long, hasDrs: false }), driveCheck(long)]);
  check(
    'driven: the same car until the flap opens, then faster',
    shutRun.topOpenKmh === undefined && openRun.t100 === shutRun.t100 && Math.abs(openRun.topKmh - shutRun.topKmh) < 1e-6 && (openRun.topOpenKmh ?? 0) > openRun.topKmh + 5,
    `${openRun.topKmh.toFixed(0)} -> ${openRun.topOpenKmh?.toFixed(0)} km/h`,
  );
  const shortOfSpecs = told({ topspeed: '350 km/h' }, { topKmh: 270, topOpenKmh: 290 });
  check('a top speed short of its specs: the one with its DRS open counts, and is named', shortOfSpecs.length === 1 && /290 km\/h with its DRS open/.test(shortOfSpecs[0]) && told({ topspeed: '350 km/h' }, { topKmh: 290, topOpenKmh: 305 }).length === 0, shortOfSpecs.join(' '));

  rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll AC physics checks passed');
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  rmSync(tmp, { recursive: true, force: true });
  process.exitCode = 1;
});
