/**
 * Data and reference vectors for crates/lc-sim's `config`, `lut` and `setup_wire`, produced by the TypeScript modules
 * they port: src/lib/sim/gt3/AmgGt3Config.ts (`AMG_GT3_CONFIG`), src/lib/sim/f12026-car/Lc26Tune.ts
 * (`LC26_TUNED_CONFIG`), src/lib/sim/lut.ts and src/lib/sim/transport/setup-wire.ts with src/lib/sim/car-setup.ts.
 *
 * Writes, under the crate directory given:
 *   data/amg_gt3.json, data/lc26_tuned.json   The two presets as JSON, keys in the TS order. Numbers are written as
 *                                             JavaScript prints them (shortest round trip), −0 as `-0.0`; the only
 *                                             non-finite number allowed is +Infinity at a lap-energy cap, written as
 *                                             the string "Infinity". Any other non-finite number, a function, a null,
 *                                             or an explicit `undefined` in a `rearOverride` part that would hide the
 *                                             base value when VehiclePhysics spreads it, stops the export.
 *   tests/oracle/config_ts.txt                Every number of each preset as 16 hex digits of its f64 bits, objects
 *                                             walked in sorted key order (as serde_json's map holds them), arrays in
 *                                             order; and named key values (`key <preset> <JSON pointer> <hex>`).
 *   tests/oracle/lut_ts.txt                   `Lut` answers: every LutPoints-shaped array of both presets (by JSON
 *                                             pointer) and synthetic tables, at knots, between them, around them and
 *                                             outside them; `minX`, `maxX`, `maxY`.
 *   tests/oracle/setup_wire_ts.txt            The LCS4 field order, hash, limits and defaults; `clampChassisSetup`
 *                                             per field at ties, ±1 ulp, f32-widened and non-finite inputs; encoded
 *                                             and decoded wires; malformed wires with the TS verdict.
 *   tests/oracle/config_schema_ts.txt         Every field of every interface a CarPhysicsConfig reaches, read from the
 *                                             TS source (`I <interface> <field> <req|opt>`), the variants of every
 *                                             string-union field (`U`), and the interface of every object of the
 *                                             presets and the kitchen sink (`o <config> <pointer> <interface>
 *                                             <full|partial>`).
 *   tests/oracle/kitchen_sink.json            The AMG GT3 with every field the presets leave out: grafted from the
 *                                             first fleet car that has it, made up where no car has it. Every field
 *                                             of every interface is in a committed config.
 *   <fleet dir>/<car>.json, fleet_schema.txt  With a second argument: all 36 cars of the fleet (ai-opponents.ts
 *                                             MODEL_CONFIGS) and their objects, for tests/config_ts.rs's fleet test
 *                                             (target/lc-sim-oracle/fleet, or $LC_SIM_ORACLE_DIR/fleet; outside
 *                                             git; LC_SIM_REQUIRE_FLEET=1 makes its absence a failure).
 *
 * Floats are 16 hex digits of their f64 bits. Run from a copy of the worktree's src/ and scripts/lib next to the main
 * checkout's node_modules, with setup-wire.ts and the V4 car-setup.ts from the web branch (until it reaches this one):
 *   O=<scratch>; mkdir -p $O/scripts; rsync -a <worktree>/src $O/; rsync -a <worktree>/scripts/lib $O/scripts/
 *   cp <worktree>/{tsconfig.json,package.json} $O/; ln -s <main>/node_modules $O/node_modules
 *   git -C <worktree> show feat/v4-web:src/lib/sim/car-setup.ts > $O/src/lib/sim/car-setup.ts
 *   git -C <worktree> show feat/v4-web:src/lib/sim/transport/setup-wire.ts > $O/src/lib/sim/transport/setup-wire.ts
 *   cd $O && LC_TS_SRC=$O/src LC_TS_REV="<revisions>" ./node_modules/.bin/tsx \
 *     <worktree>/crates/lc-sim/tests/oracle/gen_sim.mts <worktree>/crates/lc-sim <worktree>/target/lc-sim-oracle/fleet
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SRC = process.env.LC_TS_SRC;
if (!SRC) throw new Error('set LC_TS_SRC to the src/ copy');
const REV = process.env.LC_TS_REV ?? 'unknown';
const crateDir = process.argv[2];
if (!crateDir) throw new Error('usage: gen_sim.mts <crate dir>');

const { AMG_GT3_CONFIG } = await import(`${SRC}/lib/sim/gt3/AmgGt3Config.ts`);
const { LC26_TUNED_CONFIG } = await import(`${SRC}/lib/sim/f12026-car/Lc26Tune.ts`);
const { Lut } = await import(`${SRC}/lib/sim/lut.ts`);
const wire = await import(`${SRC}/lib/sim/transport/setup-wire.ts`);
const carSetup = await import(`${SRC}/lib/sim/car-setup.ts`);

const dv = new DataView(new ArrayBuffer(8));
const hex = (v: number) => {
  dv.setFloat64(0, v, false);
  return dv.getUint32(0, false).toString(16).padStart(8, '0') + dv.getUint32(4, false).toString(16).padStart(8, '0');
};
/** The next double above (dir 1) or below (dir -1) a finite `v` */
const nextAfter = (v: number, dir: 1 | -1) => {
  if (v === 0) return dir > 0 ? 5e-324 : -5e-324;
  dv.setFloat64(0, v, false);
  let b = dv.getBigUint64(0, false);
  b += (v > 0) === (dir > 0) ? 1n : -1n;
  dv.setBigUint64(0, b, false);
  return dv.getFloat64(0, false);
};
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const header = (what: string) => [`# ${what}`, `# generated by crates/lc-sim/tests/oracle/gen_sim.mts from ${REV}; do not edit`];

// ---------------------------------------------------------------------------------------------------------------
// Presets as JSON
// ---------------------------------------------------------------------------------------------------------------

/** Pointers where +Infinity means no lap-energy cap (VehiclePhysics tests `Number.isFinite`) */
const INFINITY_OK = new Set(['/ers/deployPerLapJ', '/ers/harvestPerLapJ', '/electricDrive/deployPerLapJ']);
const RIGHT_PARTS = ['modelData', 'camberData', 'pressureData', 'thermalData'] as const;

function numText(v: number, ptr: string): string {
  if (Object.is(v, -0)) return '-0.0';
  if (Number.isFinite(v)) return String(v);
  if (v === Infinity && INFINITY_OK.has(ptr)) return '"Infinity"';
  throw new Error(`${ptr}: ${v} has no JSON form here`);
}

/** Explicit `undefined`s in a rear override that the axle merge would let hide a base value */
function checkRearOverride(compound: Record<string, any>, ptr: string) {
  const o = compound.rearOverride;
  if (!o) return;
  for (const part of RIGHT_PARTS) {
    const p = o[part];
    if (!p) continue;
    for (const k of Object.keys(p)) {
      if (p[k] === undefined && compound[part]?.[k] !== undefined) throw new Error(`${ptr}/rearOverride/${part}/${k}: undefined hides the base value`);
    }
  }
}

let droppedUndefined = 0;
function toJson(v: unknown, ptr: string, indent: string): string {
  if (typeof v === 'number') return numText(v, ptr);
  if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (v === null || v === undefined || typeof v === 'function' || typeof v === 'bigint' || typeof v === 'symbol') {
    throw new Error(`${ptr}: ${String(v)} has no JSON form`);
  }
  const inner = indent + '  ';
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    if (v.every((x) => typeof x === 'number')) return `[${v.map((x, i) => numText(x, `${ptr}/${i}`)).join(', ')}]`;
    return `[\n${v.map((x, i) => inner + toJson(x, `${ptr}/${i}`, inner)).join(',\n')}\n${indent}]`;
  }
  const obj = v as Record<string, unknown>;
  if (ptr.match(/^\/tyreCompounds\/[^/]+$/)) checkRearOverride(obj, ptr);
  const keys = Object.keys(obj).filter((k) => {
    if (obj[k] !== undefined) return true;
    droppedUndefined++;
    return false;
  });
  if (keys.length === 0) return '{}';
  return `{\n${keys.map((k) => `${inner}${JSON.stringify(k)}: ${toJson(obj[k], `${ptr}/${k}`, inner)}`).join(',\n')}\n${indent}}`;
}

/** Every number, objects in sorted key order */
function numbersSorted(v: unknown, out: number[]) {
  if (typeof v === 'number') out.push(v);
  else if (Array.isArray(v)) for (const x of v) numbersSorted(x, out);
  else if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o).sort()) if (o[k] !== undefined) numbersSorted(o[k], out);
  }
}

const at = (v: any, ptr: string) => ptr.split('/').slice(1).reduce((o, k) => o?.[k], v);

/** Named values the Rust tests read through the typed config */
const KEYS: Record<string, string[]> = {
  amg_gt3: [
    '/chassis/totalMassKg', '/chassis/frontWeightFraction', '/chassis/wheelbase', '/chassis/cgHeight', '/chassis/inertia/yaw',
    '/chassis/maxRoadWheelDeg', '/chassis/powerSteering/speedFadeMs/1', '/chassis/bodyPlan/3/1', '/chassis/chassisTorsion/torsionalStiffnessNmPerDeg',
    '/engine/idleRpm', '/engine/inertia', '/engine/powerCurve/5/1', '/gearbox/ratios/0', '/gearbox/finalDrive', '/gearbox/gears/redline_rpm',
    '/gearSets/1/finalDrive', '/clutch/maxTorqueNm', '/differential/settings/preload', '/differential/halfshaft/stiffnessNmPerRad',
    '/brakes/maxTorqueNm', '/brakes/front_bias', '/brakes/discStartTempC', '/ers/ERS_MAX_DEPLOY', '/performanceModes/RAC/deployFraction',
    '/suspensions/front/springs/wheel_rate', '/suspensions/rear/bumpStop/rate', '/suspensions/front/hardpoints/2/1',
    '/suspensions/dampers_controller/front/base/slow_bump', '/aero/drag', '/aero/front_target_height', '/aero/wings/0/area',
    '/aero/wings/1/lutAOA_CL/0/1', '/tyreCompounds/PhysicsTyreCompound_GT3_Medium/modelData/Dy0',
    '/tyreCompounds/PhysicsTyreCompound_GT3_Medium/front/radius', '/tyreCompounds/PhysicsTyreCompound_GT3_Medium/thermalData/optimalTempC/1',
    '/tyreCompounds/PhysicsTyreCompound_GT3_Wet/wetTraits/wetGrip', '/tyreCompounds/PhysicsTyreCompound_GT3_Medium/pressureData/optimalPsi',
    '/tyreCompounds/PhysicsTyreCompound_GT3_Medium/camberData/camberGain',
  ],
  lc26_tuned: [
    '/chassis/totalMassKg', '/chassis/frontWeightFraction', '/chassis/wheelbase', '/chassis/cgHeight', '/chassis/inertia/pitch',
    '/chassis/fuelTank/z', '/engine/idleRpm', '/engine/inertia', '/engine/coastCurve/0/1', '/engine/turbo/maxBoost', '/engine/powerCurve/8/1',
    '/ers/ERS_MAX_DEPLOY', '/ers/ERS_MAX_CHARGE', '/ers/deployPerLapJ', '/ers/torqueLut/3/1', '/ers/coastLut/1/0', '/ers/liftHarvestEveryGear/maxAxleTorqueNm',
    '/performanceModes/PSH/deployVsSpeed/2/1', '/gearbox/ratios/7', '/gearbox/upshiftCutS', '/differential/settings/power',
    '/brakes/maxTorqueNm', '/brakes/padMuCurve/3/1', '/brakes/rearDuctShare', '/suspensions/front/heave/rate',
    '/suspensions/rear/arb', '/aero/plank/frontZ', '/aero/sideForceSlopeArea', '/aero/plankOutline/points/2/x', '/aero/drsTransitionS',
    '/aero/wings/0/lutGH_CL_mult/1/1', '/tyreCompounds/PhysicsTyreCompound_F1_Soft/modelData/Fz0',
    '/tyreCompounds/PhysicsTyreCompound_F1_Soft/rear/width', '/tyreCompounds/PhysicsTyreCompound_F1_Soft/thermalData/surfaceHeatCapacity',
    '/tyreCompounds/PhysicsTyreCompound_F1_Soft/wear/curve/9/0', '/tyreCompounds/PhysicsTyreCompound_F1_Wet/thermalData/optimalTempC/0',
    '/tyreCompounds/PhysicsTyreCompound_F1_Medium/pressureData/coldRefC',
  ],
};

const presets = [
  ['amg_gt3', AMG_GT3_CONFIG],
  ['lc26_tuned', LC26_TUNED_CONFIG],
] as const;

const cfgLines = header('CarPhysicsConfig presets: every number in sorted-key order, and named values');
for (const [name, cfg] of presets) {
  droppedUndefined = 0;
  const text = toJson(cfg, '', '') + '\n';
  // The written JSON reads back as the TS values (−0 and the Infinity strings aside, which JSON.parse cannot hold)
  const back = JSON.parse(text, (_k, v) => (v === 'Infinity' ? Infinity : v));
  const a: number[] = [];
  const b: number[] = [];
  numbersSorted(cfg, a);
  numbersSorted(back, b);
  if (a.length !== b.length || a.some((x, i) => x !== b[i] && !(Number.isNaN(x) && Number.isNaN(b[i])))) throw new Error(`${name}: JSON does not read back`);
  mkdirSync(path.join(crateDir, 'data'), { recursive: true });
  writeFileSync(path.join(crateDir, 'data', `${name}.json`), text);
  cfgLines.push(`preset ${name} ${a.length} ${sha256(text)} dropped_undefined ${droppedUndefined}`);
  for (let i = 0; i < a.length; i += 8) cfgLines.push(`n ${a.slice(i, i + 8).map(hex).join(' ')}`);
  for (const ptr of KEYS[name]) {
    const v = at(cfg, ptr);
    if (typeof v !== 'number') throw new Error(`${name}${ptr}: not a number`);
    cfgLines.push(`key ${name} ${ptr} ${hex(v)}`);
  }
  console.log(`${name}: ${a.length} numbers, ${text.length} bytes, ${droppedUndefined} undefined keys dropped`);
}
writeFileSync(path.join(crateDir, 'tests/oracle/config_ts.txt'), cfgLines.join('\n') + '\n');

// ---------------------------------------------------------------------------------------------------------------
// Interface schema: every field of every interface a CarPhysicsConfig holds, read from the TS source, and the
// interface of every object in the presets and the kitchen-sink config
// ---------------------------------------------------------------------------------------------------------------

type Field = { name: string; opt: boolean; type: string };
const IFACES = new Map<string, Field[]>();
const ALIASES = new Map<string, string>();

function stripComments(t: string): string {
  return t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** Members of the object type whose `{` is at `pos`; inline object types register as `<path>` and read `@<path>` */
function parseObject(t: string, pos: number, pathName: string): number {
  if (t[pos] !== '{') throw new Error(`${pathName}: no {`);
  let i = pos + 1;
  const fields: Field[] = [];
  for (;;) {
    while (/[\s;,]/.test(t[i])) i++;
    if (t[i] === '}') break;
    const m = /^(readonly\s+)?([A-Za-z_$][\w$]*)(\?)?\s*:/.exec(t.slice(i));
    if (!m) throw new Error(`${pathName}: cannot read a member at ${JSON.stringify(t.slice(i, i + 40))}`);
    i += m[0].length;
    let type = '';
    let depth = 0;
    for (;;) {
      const c = t[i];
      if (c === undefined) throw new Error(`${pathName}.${m[2]}: unterminated`);
      if (c === '{') {
        const sub = `${pathName}.${m[2]}`;
        i = parseObject(t, i, sub) + 1;
        type += `@${sub}`;
        continue;
      }
      if (depth === 0 && (c === ';' || c === ',' || c === '}')) break;
      if (depth === 0 && c === '\n') {
        const rest = t.slice(i).trimStart();
        if (!rest.startsWith('|') && !rest.startsWith('&') && type.trim() !== '' && !type.trim().endsWith('|') && !type.trim().endsWith('&')) break;
      }
      if ('<([' .includes(c)) depth++;
      if ('>)]'.includes(c) && !(c === '>' && t[i - 1] === '=')) depth--;
      type += c;
      i++;
    }
    fields.push({ name: m[2], opt: m[3] === '?', type: type.trim().replace(/\s+/g, ' ') });
  }
  if (IFACES.has(pathName)) throw new Error(`${pathName} twice`);
  IFACES.set(pathName, fields);
  return i;
}

function readTypes(file: string, only?: string[]) {
  const t = stripComments(readFileSync(file, 'utf8'));
  for (const m of t.matchAll(/(?:export\s+)?interface\s+(\w+)\s*\{/g)) {
    if (only && !only.includes(m[1])) continue;
    parseObject(t, m.index! + m[0].length - 1, m[1]);
  }
  for (const m of t.matchAll(/export\s+type\s+(\w+)\s*=\s*([^;]+);/g)) ALIASES.set(m[1], m[2].replace(/\s+/g, ' ').trim());
}
readTypes(`${SRC}/lib/sim/f12026-car/F12026CarConfig.ts`);
readTypes(`${SRC}/lib/sim/f12026-car/ers-2026.ts`, ['EnergyManagementData']);
readTypes(`${SRC}/lib/sim/wet-tyres.ts`, ['WetTyreTraits']);
readTypes(`${SRC}/lib/sim/lut.ts`);
// The records CarPhysicsConfig holds, as the objects they are
IFACES.set('PerformanceModes', ['PSH', 'RAC', 'BAL', 'LIC', 'CHR'].map((name) => ({ name, opt: false, type: 'PerformanceModeData' })));
IFACES.set('CompoundSlots', [
  ...['soft', 'medium', 'hard', 'intermediate', 'wet'].map((name) => ({ name, opt: false, type: 'PhysicsTyreCompound' })),
  ...(IFACES.get('CarPhysicsConfig.compoundSlots') ?? []),
]);
const SPECIAL: Record<string, string> = {
  'Record<PerformanceModeName, PerformanceModeData>': 'PerformanceModes',
  'Record<BaseCompoundSlot, PhysicsTyreCompound> & @CarPhysicsConfig.compoundSlots': 'CompoundSlots',
  "TyresCompoundData['wear']": '@TyresCompoundData.wear',
};

/** Objects of the presets: `[pointer, interface, partial]`; fields seen per interface */
const seenFields = new Map<string, Set<string>>();
const firstAt = new Map<string, string>();
let walkName = '';
function walkTyped(v: unknown, type: string, ptr: string, objs: [string, string, boolean][]) {
  let t = SPECIAL[type] ?? type;
  for (let k = 0; k < 4 && ALIASES.has(t); k++) t = ALIASES.get(t)!;
  if (t === 'Partial<Record<PhysicsTyreCompound, TyresCompoundData>>') {
    for (const k of Object.keys(v as object)) walkTyped((v as any)[k], 'TyresCompoundData', `${ptr}/${k}`, objs);
    return;
  }
  const partial = /^Partial<(.+)>$/.exec(t);
  const inner = partial ? partial[1] : t;
  const refs = [...inner.matchAll(/@?[A-Za-z_][\w.]*/g)].map((m) => m[0].replace(/^@/, '')).filter((n) => IFACES.has(n));
  if (refs.length > 1) throw new Error(`${ptr}: ${type} names ${refs.join(', ')}`);
  if (refs.length === 0) {
    if (v && typeof v === 'object' && !Array.isArray(v)) throw new Error(`${ptr}: an object of type ${type}`);
    return;
  }
  if (Array.isArray(v)) {
    v.forEach((x, i) => walkTyped(x, partial ? t : inner, `${ptr}/${i}`, objs));
    return;
  }
  const iface = refs[0];
  objs.push([ptr, iface, !!partial]);
  const fields = IFACES.get(iface)!;
  const seen = seenFields.get(iface) ?? new Set();
  seenFields.set(iface, seen);
  for (const k of Object.keys(v as object)) {
    if ((v as any)[k] === undefined) continue;
    const f = fields.find((x) => x.name === k);
    if (!f) throw new Error(`${ptr}/${k}: not a field of ${iface}`);
    seen.add(k);
    if (!firstAt.has(`${iface}.${k}`)) firstAt.set(`${iface}.${k}`, `${walkName} ${ptr}/${k}`);
    walkTyped((v as any)[k], f.type, `${ptr}/${k}`, objs);
  }
}

/** Every car of the fleet (ai-opponents.ts MODEL_CONFIGS), exported to a directory outside git */
const FLEET: [string, string, string][] = [
  ['lc26', 'f12026-car/Lc26Tune', 'LC26_TUNED_CONFIG'],
  ['f12026-car', 'f12026-car/F12026CarConfig', 'F12026_CAR_CONFIG'],
  ['amg-gt3', 'gt3/AmgGt3Config', 'AMG_GT3_CONFIG'],
  ['lc-gt3', 'gt3/LcGt3Config', 'LC_GT3_CONFIG'],
  ['bmw-m6-gt3', 'gt3/BmwM6Gt3Config', 'BMW_M6_GT3_CONFIG'],
  ['mx5-gt4', 'gt3/Mx5Gt4Config', 'MX5_GT4_CONFIG'],
  ['aston-vantage-gte', 'gt3/AstonVantageGteConfig', 'ASTON_VANTAGE_GTE_CONFIG'],
  ['porsche-911-rsr', 'gt3/Porsche911RsrConfig', 'PORSCHE_911_RSR_CONFIG'],
  ['ferrari-488-gte', 'gt3/Ferrari488GteConfig', 'FERRARI_488_GTE_CONFIG'],
  ['nissan-gtr-gt1', 'gt3/NissanGtrGt1Config', 'NISSAN_GTR_GT1_CONFIG'],
  ['liana', 'road/SuzukiLianaConfig', 'SUZUKI_LIANA_CONFIG'],
  ['mtr-496r', 'proto/Mtr496rConfig', 'MTR_496R_CONFIG'],
  ['zonda-c12r', 'proto/ZondaC12rConfig', 'ZONDA_C12R_CONFIG'],
  ['ligier-jsp4', 'proto/LigierJsp4Config', 'LIGIER_JSP4_CONFIG'],
  ['audi-r8-hit', 'proto/AudiR8HitConfig', 'AUDI_R8_HIT_CONFIG'],
  ['oreca-07', 'proto/Oreca07Config', 'ORECA_07_CONFIG'],
  ['vanwall-680', 'proto/Vanwall680Config', 'VANWALL_680_CONFIG'],
  ['lc-lmdh', 'proto/LcLmdhConfig', 'LC_LMDH_CONFIG'],
  ['nissan-r33-jgtc', 'classic/NissanR33Config', 'NISSAN_R33_CONFIG'],
  ['nissan-r32-jtcc', 'classic/NissanR32Config', 'NISSAN_R32_CONFIG'],
  ['bmw-m1-procar', 'classic/BmwM1ProcarConfig', 'BMW_M1_PROCAR_CONFIG'],
  ['vw-scirocco-gtx', 'road/VwSciroccoConfig', 'VW_SCIROCCO_CONFIG'],
  ['chaparral-2d', 'classic/Chaparral2dConfig', 'CHAPARRAL_2D_CONFIG'],
  ['chaparral-2d-67', 'classic/Chaparral2dConfig', 'CHAPARRAL_2D_67_CONFIG'],
  ['porsche-934-rsr', 'classic/Porsche934RsrConfig', 'PORSCHE_934_RSR_CONFIG'],
  ['copa-montana', 'stock/CopaMontanaConfig', 'COPA_MONTANA_CONFIG'],
  ['lc25', 'f12025-car/Lc25Config', 'LC25_CAR_CONFIG'],
  ['f1-2007', 'f1-2007/F12007Config', 'F12007_CONFIG'],
  ['cat04', 'fs/Cat04Config', 'CAT04_CONFIG'],
  ['ka100', 'kart/Ka100Config', 'KA100_KART_CONFIG'],
  ['mx5-cup', 'gt3/Mx5CupConfig', 'MX5_CUP_CONFIG'],
  ['mclaren-mp4-13', 'formula/McLarenMp413Config', 'MCLAREN_MP4_13_CONFIG'],
  ['fr35-2014', 'formula/Fr35Config', 'FR35_CONFIG'],
  ['euronascar', 'stock/EuroNascarConfig', 'EURO_NASCAR_CONFIG'],
  ['legends-car', 'stock/LegendsCarConfig', 'LEGENDS_CAR_CONFIG'],
  ['lamborghini-diablo-se30-jota', 'road/DiabloSe30JotaConfig', 'DIABLO_SE30_JOTA_CONFIG'],
];
const fleetDir = process.argv[3];
const fleet: [string, unknown][] = [];
for (const [id, mod, exp] of FLEET) {
  const cfg = (await import(`${SRC}/lib/sim/${mod}.ts`))[exp];
  if (!cfg) throw new Error(`${mod}: no ${exp}`);
  fleet.push([id, cfg]);
}

const schemaLines = header('CarPhysicsConfig interfaces (I <interface> <field> <req|opt>) and the interface of every object (o <config> <pointer> <interface> <full|partial>)');
for (const [name, fields] of IFACES) {
  if (name === 'CarPhysicsConfig.compoundSlots') continue;
  for (const f of fields) schemaLines.push(`I ${name} ${f.name} ${f.opt ? 'opt' : 'req'}`);
}

// String unions: `U <interface> <field> <variant>...` for every field whose type is one
let unions = 0;
for (const [name, fields] of IFACES) {
  if (name === 'CarPhysicsConfig.compoundSlots') continue;
  for (const f of fields) {
    let t = f.type;
    for (let k = 0; k < 4 && ALIASES.has(t); k++) t = ALIASES.get(t)!;
    t = t.replace(/^\|\s*/, '');
    if (!/^'[^']*'(\s*\|\s*'[^']*')*$/.test(t)) continue;
    schemaLines.push(`U ${name} ${f.name} ${[...t.matchAll(/'([^']*)'/g)].map((m) => m[1]).join(' ')}`);
    unions++;
  }
}
console.log(`schema: ${unions} string-union fields`);

/** Walks `cfg` as a CarPhysicsConfig: its object lines */
function typedObjects(name: string, cfg: unknown): string[] {
  const objs: [string, string, boolean][] = [];
  walkName = name;
  walkTyped(cfg, 'CarPhysicsConfig', '', objs);
  return objs.map(([ptr, iface, partial]) => `o ${name} ${ptr === '' ? '/' : ptr} ${iface} ${partial ? 'partial' : 'full'}`);
}
for (const [name, cfg] of presets) schemaLines.push(...typedObjects(name, cfg));
const seenPresets = new Map([...seenFields].map(([k, v]) => [k, new Set(v)]));

const reachable = new Set<string>();
const reach = (type: string) => {
  let t = SPECIAL[type] ?? type;
  for (let k = 0; k < 4 && ALIASES.has(t); k++) t = ALIASES.get(t)!;
  t = t.replace(/Partial<Record<PhysicsTyreCompound, TyresCompoundData>>/, 'TyresCompoundData');
  for (const n of [...t.matchAll(/@?[A-Za-z_][\w.]*/g)].map((m) => m[0].replace(/^@/, '')).filter((n) => IFACES.has(n))) {
    if (reachable.has(n)) continue;
    reachable.add(n);
    for (const f of IFACES.get(n)!) reach(f.type);
  }
};
reach('CarPhysicsConfig');
const unseenIn = (seen: Map<string, Set<string>>) =>
  [...reachable].sort().flatMap((n) => IFACES.get(n)!.filter((f) => !seen.get(n)?.has(f.name)).map((f) => `${n}.${f.name}`));
const notInPresets = unseenIn(seenPresets);

// The fleet: every field a car uses must be a field of its interface (walkTyped throws otherwise)
const fleetLines: string[] = [];
for (const [id, cfg] of fleet) fleetLines.push(...typedObjects(`fleet:${id}`, cfg));
const notInFleet = unseenIn(seenFields);

/**
 * The kitchen sink: the AMG GT3 with every field the presets leave out. A field some car of the fleet has is grafted
 * from the first car that has it (its subtree, or its parent's where the GT3 has no parent for it); a field no car has
 * gets a made-up value of its type. It is a schema test, not a car
 */
const kitchen: any = JSON.parse(JSON.stringify(AMG_GT3_CONFIG));
const getAt = (v: any, ptr: string) => ptr.split('/').slice(1).reduce((o, k) => (o === undefined ? undefined : o[k]), v);
const setAt = (v: any, ptr: string, x: unknown) => {
  const keys = ptr.split('/').slice(1);
  const last = keys.pop()!;
  const parent = keys.reduce((o, k) => o[k], v);
  parent[last] = x === Infinity ? Infinity : JSON.parse(JSON.stringify(x));
};
const fleetById = new Map(fleet);
const grafted: string[] = [];
for (const f of notInPresets) {
  const src = firstAt.get(f);
  if (!src) continue;
  const [car, from] = src.split(' ');
  const carCfg = fleetById.get(car.replace(/^fleet:/, ''));
  let to = from.replace(/^\/tyreCompounds\/[^/]+\//, '/tyreCompounds/PhysicsTyreCompound_GT3_Medium/').replace(/^\/aero\/wings\/\d+\//, '/aero/wings/0/');
  let fromPtr = from;
  // Up to the deepest parent the kitchen has
  while (getAt(kitchen, to.slice(0, to.lastIndexOf('/'))) === undefined) {
    to = to.slice(0, to.lastIndexOf('/'));
    fromPtr = fromPtr.slice(0, fromPtr.lastIndexOf('/'));
  }
  if (getAt(kitchen, to) !== undefined) continue;
  setAt(kitchen, to, getAt(carCfg, fromPtr));
  grafted.push(`${to} <- ${car}${fromPtr}`);
}
const stage = { input: 'speedKmh', combine: 'add', lut: [[0, 0], [120, 0.5], [250, 1]], min: 0, max: 1, filterS: 0.05 };
const MADE_UP: [string, unknown][] = [
  ['/awd/centre/maxTorqueByGear', [[1, 700], [3, 520], [6, 380]]],
  ['/brakes/migration/exponent', 1.6],
  ['/suspensions/front/bumpStop/reboundDamperShare', 0.35],
  ['/eAxle', { torqueLut: [[0, 260], [9000, 180], [16000, 90]], battery: { dischargeS: 42, engineChargeW: 11000 }, vectoring: 0.4 }],
  ['/electricDrive/deployPerLapJ', Infinity],
  ['/electricDrive/electricOnly', false],
  ['/electricDrive/regenMaxG', 0.35],
  ['/electricDrive/accounting/axleDischargeS', 21],
  ['/electricDrive/accounting/brakeRearCorrectionNm', 40],
  ['/electricDrive/accounting/heatChargePerS', 0.002],
  ['/electricDrive/accounting/brakeChargeOnly', true],
  ['/electricDrive/accounting/aiButton', true],
  ['/electricDrive/modes/0/axle', [stage]],
  ['/electricDrive/modes/0/engineChargeW', 12000],
  ['/electricDrive/modes/0/holdCharge', 0.6],
  ['/hybridDials/socTarget', 0.55],
  ['/tyreCompounds/PhysicsTyreCompound_GT3_Medium/modelData/trailShare', 0.3],
  ['/tyreCompounds/PhysicsTyreCompound_GT3_Medium/thermalData/dryOverheatSensitivity', 1.2],
];
for (const [ptr, v] of MADE_UP) setAt(kitchen, ptr, v);
if (!getAt(kitchen, '/engine/turbo')) throw new Error('the kitchen sink has no turbo to copy into extraTurbos');
setAt(kitchen, '/engine/extraTurbos', [getAt(kitchen, '/engine/turbo')]);
kitchen.screenName = 'kitchen sink';
schemaLines.push(...typedObjects('kitchen_sink', kitchen));
// Coverage of the committed configs alone: the presets and the kitchen sink
const savedSeen = new Map([...seenFields].map(([k, v]) => [k, new Set(v)]));
seenFields.clear();
for (const c of [AMG_GT3_CONFIG, LC26_TUNED_CONFIG, kitchen]) typedObjects('x', c);
const notCommitted = unseenIn(seenFields);
seenFields.clear();
for (const [k, v] of savedSeen) seenFields.set(k, v);
if (notCommitted.length) throw new Error(`fields in no committed config: ${notCommitted.join(' ')}`);
const kitchenText = toJson(kitchen, '', '') + '\n';
writeFileSync(path.join(crateDir, 'tests/oracle/kitchen_sink.json'), kitchenText);
const fieldCount = [...reachable].reduce((a, n) => a + IFACES.get(n)!.length, 0);
schemaLines.push(
  `coverage ${reachable.size} interfaces ${fieldCount} fields; not in the presets ${notInPresets.length}; in no fleet car ${notInFleet.length}; in no committed config 0`
);
writeFileSync(path.join(crateDir, 'tests/oracle/config_schema_ts.txt'), schemaLines.join('\n') + '\n');
console.log(
  `schema: ${reachable.size} interfaces, ${fieldCount} fields; ${notInPresets.length} not in the presets, ${notInFleet.length} in no fleet car (made up in the kitchen sink); kitchen sink ${kitchenText.length} bytes, ${grafted.length} grafts`
);
if (process.env.LC_SHOW_FIRST) for (const g of grafted) console.log(`  graft ${g}`);
const unreachable = [...IFACES.keys()].filter((n) => !reachable.has(n) && n !== 'CarPhysicsConfig.compoundSlots');
console.log(`schema: interfaces outside CarPhysicsConfig: ${unreachable.join(' ')}`);

if (fleetDir) {
  mkdirSync(fleetDir, { recursive: true });
  for (const [id, cfg] of fleet) writeFileSync(path.join(fleetDir, `${id}.json`), toJson(cfg, '', '') + '\n');
  writeFileSync(path.join(fleetDir, 'fleet_schema.txt'), [...header('fleet objects'), ...fleetLines].join('\n') + '\n');
  console.log(`fleet: ${fleet.length} cars written to ${fleetDir}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Lut
// ---------------------------------------------------------------------------------------------------------------

const isLut = (v: unknown): v is [number, number][] =>
  Array.isArray(v) && v.length > 0 && v.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number');

/** x values to ask a table at: outside, at, beside and between its knots */
function samples(pts: readonly (readonly [number, number])[]): number[] {
  const xs = [...new Set(pts.map((p) => p[0]))].sort((a, b) => a - b);
  const out: number[] = [-Infinity, Infinity, NaN, 0, -0];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    if (!Number.isFinite(x)) continue;
    out.push(x, nextAfter(x, 1));
    if (i === 0 || i === xs.length - 1) out.push(nextAfter(x, -1));
    if (i + 1 < xs.length && Number.isFinite(xs[i + 1])) out.push(x + (xs[i + 1] - x) / 2);
  }
  if (xs.length && Number.isFinite(xs[0])) out.push(xs[0] - 1);
  if (xs.length && Number.isFinite(xs[xs.length - 1])) out.push(xs[xs.length - 1] + 1);
  return out;
}

function lutLine(tag: string, pts: readonly (readonly [number, number])[]): string[] {
  const lut = new Lut(pts);
  const evals = samples(pts).map((x) => `${hex(x)}:${hex(lut.evaluate(x))}`);
  return [`${tag} ${hex(lut.minX)} ${hex(lut.maxX)} ${hex(lut.maxY)}`, `e ${evals.join(' ')}`];
}

const lutLines = header('Lut answers: tables of the presets by JSON pointer, then synthetic tables');
let presetTables = 0;
for (const [name, cfg] of presets) {
  const seen = new Set<string>();
  const walk = (v: unknown, ptr: string) => {
    if (isLut(v)) {
      presetTables++;
      const key = JSON.stringify(v.map((p) => p.map(hex)));
      // Every table is checked against the typed config; the answers only once per distinct table
      lutLines.push(...(seen.has(key) ? [`L ${name} ${ptr} = ${hex(new Lut(v).maxY)}`] : lutLine(`L ${name} ${ptr}`, v)));
      seen.add(key);
      return;
    }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${ptr}/${i}`));
    else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk((v as any)[k], `${ptr}/${k}`);
  };
  walk(cfg, '');
}

const SYNTH: [string, [number, number][]][] = [
  ['single', [[3, 7]]],
  ['single_neg_zero', [[-0, -0]]],
  ['two', [[0, 0], [1, 1]]],
  ['unsorted', [[5, 1], [1, 3], [3, -2], [0, 4]]],
  ['tied_x_stable', [[1, 5], [0, 0], [1, 7], [2, 9]]],
  ['tied_x_three', [[2, 1], [2, 2], [2, 3]]],
  ['signed_zero_x', [[0, 1], [-0, 2], [1, 3]]],
  ['signed_zero_x_rev', [[-0, 2], [0, 1], [-1, 0]]],
  ['neg_zero_y', [[0, -0], [1, -0], [2, 0]]],
  ['nan_y', [[0, 1], [1, NaN], [2, 3]]],
  ['nan_y_first', [[0, NaN], [1, 2]]],
  ['inf_y', [[0, 1], [1, Infinity], [2, 3]]],
  ['neg_inf_y_only', [[0, -Infinity], [1, -Infinity]]],
  ['inf_x', [[-Infinity, 1], [0, 2], [Infinity, 3]]],
  ['steep', [[0, 0], [1e-300, 1e300], [1, 0]]],
  ['big', [[-1e300, -1e300], [1e300, 1e300]]],
  ['tiny', [[5e-324, 1], [1e-323, 2]]],
  ['awkward_decimals', [[0.1, 0.2], [0.3, 0.7], [0.7, 0.1], [1.1, 1.3]]],
];
for (const [name, pts] of SYNTH) {
  lutLines.push(`S ${name} ${pts.map(([x, y]) => `${hex(x)}:${hex(y)}`).join(' ')}`, ...lutLine('r', pts));
}
let threw = '';
try {
  new Lut([]);
} catch (e) {
  threw = (e as Error).message;
}
if (!threw) throw new Error('an empty Lut did not throw');
lutLines.push(`empty_throws ${JSON.stringify(threw)}`);
writeFileSync(path.join(crateDir, 'tests/oracle/lut_ts.txt'), lutLines.join('\n') + '\n');
console.log(`lut: ${presetTables} preset tables, ${SYNTH.length} synthetic`);

// ---------------------------------------------------------------------------------------------------------------
// Setup wire
// ---------------------------------------------------------------------------------------------------------------

const FIELDS: readonly string[] = wire.SETUP_WIRE_FIELDS;
const LIMITS = carSetup.CHASSIS_LIMITS as Record<string, { min: number; max: number; step: number }>;
const DEFAULTS = carSetup.DEFAULT_CHASSIS_SETUP as Record<string, number>;
if (Object.keys(LIMITS).join(',') !== FIELDS.join(',')) throw new Error('CHASSIS_LIMITS is not in wire order');

const wl = header('LCS4 setup wire and clampChassisSetup');
wl.push(`magic ${wire.SETUP_WIRE_MAGIC} version ${wire.SETUP_WIRE_VERSION} header ${wire.SETUP_WIRE_HEADER_BYTES} bytes ${wire.SETUP_WIRE_BYTES} hash ${wire.SETUP_WIRE_FIELDS_HASH} arb_detached ${hex(carSetup.ARB_DETACHED_PCT)}`);
FIELDS.forEach((f, i) => {
  const r = LIMITS[f];
  wl.push(`f ${i} ${f} ${hex(r.min)} ${hex(r.max)} ${hex(r.step)} ${hex(DEFAULTS[f])}`);
});

let seed = 0x5eed1234;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let clampCases = 0;
FIELDS.forEach((f, i) => {
  const { min, max, step } = LIMITS[f];
  const ins: number[] = [0, -0, NaN, Infinity, -Infinity, min, max, min - step, max + step, nextAfter(min, -1), nextAfter(max, 1), 1e308, -1e308, 5e-324, -5e-324, 1e-9, -1e-9];
  const kMin = Math.ceil(min / step);
  const kMax = Math.floor(max / step);
  for (let j = 0; j < 3; j++) {
    const k = kMin + Math.floor(rand() * (kMax - kMin));
    const tie = (k + 0.5) * step;
    ins.push(tie, nextAfter(tie, 1), nextAfter(tie, -1), Math.fround(tie), k * step, Math.fround(k * step));
  }
  for (let j = 0; j < 3; j++) {
    const v = min - 2 * step + rand() * (max - min + 4 * step);
    ins.push(v, Math.fround(v));
  }
  if (f === 'arbFrontPct' || f === 'arbRearPct') ins.push(-100, -99.999, nextAfter(-100, 1), nextAfter(-100, -1), -1e9, -52.5, -50.000001, Math.fround(-99.9999));
  for (const v of ins) {
    const out = carSetup.clampChassisSetup({ [f]: v })[f];
    wl.push(`k ${i} ${hex(v)} ${hex(out)}`);
    clampCases++;
  }
});

/** A wire with these raw f32 values and a correct header */
function rawWire(vals: number[]): Uint8Array {
  const b = new Uint8Array(wire.SETUP_WIRE_BYTES);
  const d = new DataView(b.buffer);
  d.setUint32(0, wire.SETUP_WIRE_MAGIC, true);
  d.setUint16(4, wire.SETUP_WIRE_VERSION, true);
  d.setUint16(6, FIELDS.length, true);
  d.setUint32(8, wire.SETUP_WIRE_FIELDS_HASH, true);
  vals.forEach((v, i) => d.setFloat32(16 + i * 4, v, true));
  return b;
}
const bytesHex = (b: Uint8Array) => Buffer.from(b).toString('hex');

// Encoded setups: in (61 f64) -> wire bytes, and the wire decoded
const setups: number[][] = [
  FIELDS.map(() => 0),
  FIELDS.map((f) => LIMITS[f].min),
  FIELDS.map((f) => LIMITS[f].max),
  FIELDS.map((f) => LIMITS[f].min - 1000),
  FIELDS.map((f) => LIMITS[f].max + 1000),
  FIELDS.map((f, i) => [NaN, Infinity, -Infinity, -0][i % 4]),
  FIELDS.map((f) => (LIMITS[f].min + LIMITS[f].max) / 2 + LIMITS[f].step / 2),
];
for (let j = 0; j < 8; j++) setups.push(FIELDS.map((f) => LIMITS[f].min - LIMITS[f].step + rand() * (LIMITS[f].max - LIMITS[f].min + 2 * LIMITS[f].step)));
let encoded = 0;
for (const s of setups) {
  const obj = Object.fromEntries(FIELDS.map((f, i) => [f, s[i]]));
  const b = new Uint8Array(wire.encodeChassisSetupWire(obj) as ArrayBuffer);
  const back = wire.decodeChassisSetupWire(b);
  wl.push(`w ${s.map(hex).join(' ')} ${bytesHex(b)} ${FIELDS.map((f) => hex(back[f])).join(' ')}`);
  encoded++;
}

// Raw wires (any f32 at all) decoded
const raws: number[][] = [];
const f32bits = new DataView(new ArrayBuffer(4));
for (let j = 0; j < 8; j++) {
  raws.push(
    FIELDS.map((f) => {
      const r = rand();
      const { min, max, step } = LIMITS[f];
      if (r < 0.15) {
        f32bits.setUint32(0, Math.floor(rand() * 4294967296));
        return f32bits.getFloat32(0);
      }
      if (r < 0.5) return Math.fround((Math.floor(min / step + rand() * ((max - min) / step)) + 0.5) * step);
      return Math.fround(min - 3 * step + rand() * (max - min + 6 * step));
    })
  );
}
raws.push(FIELDS.map((f, i) => [NaN, Infinity, -Infinity, -0, 3.4028234663852886e38, -1.401298464324817e-45][i % 6]));
for (const vals of raws) {
  const b = rawWire(vals);
  const back = wire.decodeChassisSetupWire(b);
  wl.push(`d ${bytesHex(b)} ${FIELDS.map((f) => hex(back[f])).join(' ')}`);
}

// Malformed wires: `x <name> <op> <args> <verdict>`; the base is the first encoded setup's wire padded with 4 bytes
const base = new Uint8Array(wire.SETUP_WIRE_BYTES + 4);
base.set(new Uint8Array(wire.encodeChassisSetupWire(Object.fromEntries(FIELDS.map((f, i) => [f, setups[7][i]]))) as ArrayBuffer));
wl.push(`xbase ${bytesHex(base)}`);
function verdict(b: Uint8Array): string {
  try {
    wire.decodeChassisSetupWire(b);
    return 'ok';
  } catch (e) {
    const m = (e as Error).message;
    const kind = e instanceof RangeError ? 'R' : e instanceof TypeError ? 'T' : '?';
    if (m.includes('shorter than its header')) return `${kind}:header`;
    if (m.includes('magic')) return `${kind}:magic`;
    if (m.includes('version')) return `${kind}:version`;
    if (m.includes('fields, want')) return `${kind}:count`;
    if (m.includes('field order')) return `${kind}:hash`;
    if (m.includes('reserved')) return `${kind}:reserved`;
    if (m.match(/\d+ bytes, want/)) return `${kind}:body`;
    throw e;
  }
}
const cases: [string, string, (b: Uint8Array) => Uint8Array][] = [];
const setBytes = (name: string, off: number, bytes: number[]) =>
  cases.push([name, `set ${off} ${Buffer.from(bytes).toString('hex')}`, (b) => (b.set(bytes, off), b)]);
const trunc = (name: string, n: number) => cases.push([name, `trunc ${n}`, (b) => b.slice(0, n)]);
for (const n of [0, 1, 4, 8, 15, 16, 17, 100, 255, 256, 259, 260, 261, 264]) trunc(`len${n}`, n);
setBytes('magic_byte0', 0, [0x4d]);
setBytes('magic_byte3', 3, [0x35]);
setBytes('magic_lcv4', 0, [0x4c, 0x43, 0x56, 0x34]);
setBytes('version0', 4, [0, 0]);
setBytes('version2', 4, [2, 0]);
setBytes('version_hi', 5, [1]);
setBytes('count60', 6, [60, 0]);
setBytes('count62', 6, [62, 0]);
setBytes('count_hi', 7, [1]);
setBytes('hash_bit', 8, [base[8] ^ 1]);
setBytes('hash_zero', 8, [0, 0, 0, 0]);
setBytes('reserved1', 12, [1]);
setBytes('reserved_hi', 15, [0x80]);
setBytes('field_nan', 16, [0, 0, 0xc0, 0x7f]);
setBytes('field_inf', 20, [0, 0, 0x80, 0xff]);
setBytes('trailing', 260, [9, 9, 9, 9]);
// Several faults at once: the first check the TS makes wins
cases.push(['magic_and_short', 'set 0 00 trunc 40', (b) => ((b[0] = 0), b.slice(0, 40))]);
cases.push(['version_and_short', 'set 4 07 trunc 40', (b) => ((b[4] = 7), b.slice(0, 40))]);
cases.push(['reserved_and_short', 'set 12 01 trunc 200', (b) => ((b[12] = 1), b.slice(0, 200))]);
cases.push(['hash_and_reserved', 'set 8 00 set 12 01', (b) => ((b[8] = 0), (b[12] = 1), b)]);
for (const [name, op, f] of cases) wl.push(`x ${name} ${verdict(f(base.slice()))} ${op}`);
writeFileSync(path.join(crateDir, 'tests/oracle/setup_wire_ts.txt'), wl.join('\n') + '\n');
console.log(`setup wire: ${clampCases} clamp cases, ${encoded} encoded, ${raws.length} raw decodes, ${cases.length} malformed`);

