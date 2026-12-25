/**
 * The Assetto Corsa car importer (scripts/mods/importers/ac-car.ts) and what it is made of: the automatic preset's
 * detection (port_ac_car.py) on models described in JSON, ui_car.json read as mods write it, the licence and Kunos
 * checks, the base model's choice, and the physics patch on a data folder written here. No car mod is needed for those.
 *
 *   npx tsx scripts/verify/verify-ac-car.ts
 *
 * Two parts read real mods and are skipped when they are absent: the patch made from each parity-checked car's own data
 * (REALISM_REF, scripts/lib/mod-data.ts) onto its own vehicle model, which must give that model's values back; and the
 * detection on full car folders (AC_CARS_DIR: a folder of content/cars folders), against the repository's presets.
 * The detection runs Python through uv, and is skipped without it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { modSimProfile } from '../../src/lib/mods/mod-physics';
import { AC_PHYSICS_HZ } from '../../src/lib/sim/ac-physics-rate';
import { lutPeakPowerW, turboSteadyBoost } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import type { VehicleModelId } from '../../src/types/f1';
import { findKn5, kn5IsPlain, kunosContent, kunosSound, parseLooseJson, parseUiCar, readLicence, readUiCar } from '../cars/ac-car-info';
import { creditLicence, isShareable, licenceTextFiles, PERSONAL_USE_NOTE } from '../mods/lib/licences';
import { acPhysicsPatch, chooseBaseModel, driveCheck, valueAt, type AcCarFacts } from '../cars/ac-physics-patch';
import { formerNames, lutAt, ModData, modDir, readCarDataWithReason } from '../lib/mod-data';
import importer, { fixesToSkip } from '../mods/importers/ac-car';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failed++;
}
const near = (a: unknown, b: number, tol = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const tmp = mkdtempSync(join(tmpdir(), 'ac-car-'));
const write = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};
const uv = spawnSync('uv', ['--version']).status === 0;

/** port_ac_car.py --detect on a model or a car folder */
function detect(target: string, extra: string[] = []): Record<string, unknown> | null {
  const r = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'pillow', 'python', '-P', 'scripts/cars/port_ac_car.py', '--detect', target, ...extra], { encoding: 'utf8' });
  if (r.status !== 0) {
    console.log(r.stderr.slice(-800));
    return null;
  }
  return JSON.parse(r.stdout) as Record<string, unknown>;
}

async function main(): Promise<void> {
  // ---------------------------------------------------------------------------------------------------------------------
  console.log('\n== The automatic preset, on models described in JSON');
  // A car of boxes: a painted body, an interior, a windscreen ahead of the driver and a gauge's glass under his eyes,
  // four wheels of a tyre (a ring round the hub, or `closedTyre` a disc closed behind the rim) and a rim (a disc),
  // blurred rims and broken glass to leave out
  function model(tyre: { name: string; shader: string }, opts: { paintName?: string; overrides?: Record<string, number>; skins?: number; closedTyre?: boolean } = {}) {
    const materials = [
      { name: opts.paintName ?? 'carPaint', shader: 'ksPerPixelMultiMap', maps: { txDiffuse: 'car_paint.dds', txDetail: 'paint_detail.dds' } },
      { name: 'interior_mat', shader: 'ksPerPixel', maps: { txDiffuse: 'interior.dds' } },
      { name: 'EXT_Glass', shader: 'ksPerPixelAlphaBlend', blend: 1, maps: { txDiffuse: 'glass.dds' } },
      { name: 'gauge_glass', shader: 'ksPerPixelAlphaBlend', blend: 1, maps: { txDiffuse: 'gauge.dds' } },
      { name: 'rim_alloy', shader: 'ksPerPixel', maps: { txDiffuse: 'rim.dds' } },
      { name: tyre.name, shader: tyre.shader, maps: { txDiffuse: 'tread.dds' } },
      { name: 'Rim_Blur', shader: 'ksPerPixelAlphaBlend', blend: 1, maps: { txDiffuse: 'blur.dds' } },
      { name: 'DAMAGE_GLASS', shader: 'ksPerPixelAlphaBlend', blend: 1, maps: { txDiffuse: 'broken.dds' } },
      { name: 'livery_b', shader: 'ksPerPixel', maps: { txDiffuse: 'b.dds' } },
    ];
    const nodes: Record<string, unknown>[] = [
      { name: 'CAR' },
      { name: 'BODY_MESH', parent: 0, mat: 0, size: [1.8, 0.6, 4.2], at: [0, 0.6, 0] },
      { name: 'SIDE_PANELS', parent: 0, mat: 8, size: [1.82, 0.3, 3.0], at: [0, 0.45, 0] },
      { name: 'INTERIOR', parent: 0, mat: 1, size: [1.2, 0.3, 1.2], at: [0, 0.5, -0.3] },
      { name: 'WINDSCREEN', parent: 0, mat: 2, size: [1.3, 0.45, 0.04], at: [0, 0.95, 0.5] },
      { name: 'GAUGES', parent: 0, mat: 3, shape: 'ring', r: 0.06, r0: 0.0, w: 0.02, at: [0.35, 0.55, 0.15] },
      { name: 'BROKEN', parent: 0, mat: 7, size: [1.3, 0.45, 0.04], at: [0, 0.95, 0.52] },
    ];
    for (const [c, x, z] of [['LF', 0.75, 1.3], ['RF', -0.75, 1.3], ['LR', 0.75, -1.3], ['RR', -0.75, -1.3]] as const) {
      const hub = nodes.length;
      nodes.push({ name: `WHEEL_${c}`, parent: 0, t: [x, 0.32, z] });
      nodes.push({ name: `tread_${c}`, parent: hub, mat: 5, shape: 'ring', r: 0.32, r0: opts.closedTyre ? 0 : 0.22, w: 0.25 });
      nodes.push({ name: `rim_${c}`, parent: hub, mat: 4, shape: 'disc', r: 0.23, w: 0.22 });
      nodes.push({ name: `blur_${c}`, parent: hub, mat: 6, shape: 'disc', r: 0.24, w: 0.2 });
    }
    return { materials, nodes, eyes: [0.35, 0.8, -0.3], overrides: opts.overrides ?? { 'car_paint.dds': 3 }, skins: opts.skins ?? 3 };
  }
  if (!uv) console.log('SKIP  the detection: uv is not on this machine (docs/PORTING-CARS.md)');
  else {
    const run = (name: string, spec: unknown) => {
      const p = join(tmp, `${name}.json`);
      writeFileSync(p, JSON.stringify(spec));
      return detect(p);
    };
    const a = run('shader', model({ name: 'tyre_mat', shader: 'ksTyres' }));
    const how = (d: Record<string, unknown> | null) => Object.values((d?.tyres ?? {}) as Record<string, string>);
    check('tyres: AC\'s tyre shader under each WHEEL_xx', how(a).length === 4 && how(a).every((h) => h === 'tyre shader'), JSON.stringify(a?.tyres));
    check('tyres: the tyre meshes alone, not the rims or the blurred rims', JSON.stringify(a?.tyreNodes) === JSON.stringify(['tread_LF', 'tread_LR', 'tread_RF', 'tread_RR']), JSON.stringify(a?.tyreNodes));
    check('paint: the body material named as paint', a?.paint === 'carPaint', String(a?.paint));
    check('windscreen: the glass the driver looks through, not the gauge glass under the eyes', a?.windscreen === 'EXT_Glass', String(a?.windscreen));
    check('left out: the blurred rims and the broken glass', JSON.stringify(a?.skipMaterials) === JSON.stringify(['DAMAGE_GLASS', 'Rim_Blur']), JSON.stringify(a?.skipMaterials));
    check('no DISC_xx nodes: nothing spins beside the wheels', JSON.stringify(a?.spinning) === '[]');
    const b = run('name', model({ name: 'Tyre_Rubber', shader: 'ksPerPixel' }));
    check('tyres: by the material\'s name, without the tyre shader', how(b).every((h) => h === 'material name') && how(b).length === 4, JSON.stringify(b?.tyres));
    const c = run('ring', model({ name: 'mat_017', shader: 'ksPerPixel' }));
    check('tyres: by shape, the outermost ring round the hub, when nothing names them', how(c).every((h) => h === 'outermost ring') && JSON.stringify(c?.tyreNodes) === JSON.stringify(['tread_LF', 'tread_LR', 'tread_RF', 'tread_RR']), JSON.stringify(c?.tyres));
    const closed = run('closed', model({ name: 'mat_017', shader: 'ksPerPixel' }, { closedTyre: true }));
    check(
      'tyres: closed behind the rim (no ring), the one mesh at the outer edge with the rim well inside it',
      how(closed).length === 4 && how(closed).every((h) => h === 'outermost mesh, closed behind the rim') && JSON.stringify(closed?.tyreNodes) === JSON.stringify(['tread_LF', 'tread_LR', 'tread_RF', 'tread_RR']),
      JSON.stringify(closed?.tyres),
    );
    const d = run('repaint', model({ name: 'tyre_mat', shader: 'ksTyres' }, { paintName: 'mat_a', overrides: { 'b.dds': 5 }, skins: 5 }));
    check('paint: by the skins that repaint it, when no name says', d?.paint === 'livery_b', `${String(d?.paint)} ${JSON.stringify(d?.paintScores)}`);
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log("\n== The automatic sound config, on a bank's sample names");
  if (!uv) console.log('SKIP  uv is not on this machine');
  else {
    const names: [string, number][] = [
      ['car_int_on_3000', 6], ['car_int_on_6000', 6], ['car_int_on_6020_b', 4], ['int_idle', 8], ['car_ext_onlow', 5], ['car_ext_onhigh', 5],
      ['car_AFT_ext_offmed', 5], ['car_Front_ext_offmed', 9], ['car_ext_offhigh', 5], ['backfire_1', 0.8], ['ext_bf_2', 0.7], ['shift_up_1', 0.4],
      ['shift_down_1', 0.5], ['missgear', 3], ['turbo', 8], ['Skid', 3], ['traction_control', 2], ['limiter_loop', 1.2], ['door_open', 0.6],
    ];
    const list = join(tmp, 'bank.json');
    writeFileSync(list, JSON.stringify(names.map(([name, seconds], index) => ({ index, name, rate: 44100, channels: 1, frames: seconds * 44100, seconds, mode: 2 }))));
    const run = (boost: string) => {
      const r = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'scipy', '--with', 'fsb5', 'python', '-P', 'scripts/audio/port_ac_bank.py', '--auto-plan', list, '--limiter', '8000', '--idle', '1000', '--boost', boost], { encoding: 'utf8' });
      if (r.status !== 0) console.log(r.stderr.slice(-600));
      return r.status === 0 ? (JSON.parse(r.stdout) as { engine: Record<string, Record<string, { rpm: number; rootRpm: number; sample: string }[]>>; oneshots?: Record<string, string[]>; turbo?: unknown[]; skid?: unknown; tractionControl?: string; limiterFallbackSample?: string }) : null;
    };
    const cfg = run('1');
    const rows = (view: string, layer: string) => (cfg?.engine[view][layer] ?? []).map((a) => `${a.rpm}/${a.rootRpm}/${a.sample.split('#')[0]}`);
    check('engine loops by the rpm in their names, the idle loop under them', JSON.stringify(rows('int', 'on')) === JSON.stringify(['1000/1000/int_idle', '3000/3000/car_int_on_3000', '8000/6000/car_int_on_6000']), JSON.stringify(rows('int', 'on')));
    check('the top loop plays at the limiter, pitched from the speed it was recorded at', cfg?.engine.int.on.at(-1)?.rootRpm === 6000);
    check('two recordings 20 rpm apart: one loop, the longer', !rows('int', 'on').some((r) => r.includes('6020')));
    check('a layer with no loops of its own borrows the other layer\'s', JSON.stringify(rows('int', 'off')) === JSON.stringify(rows('int', 'on')));
    check('by the speed words (low, high) over the idle-to-limiter range', JSON.stringify(rows('ext', 'on')) === JSON.stringify(['1000/1000/int_idle', '2750/2750/car_ext_onlow', '8000/6600/car_ext_onhigh']), JSON.stringify(rows('ext', 'on')));
    check('outside, the exhaust side\'s recording before the front\'s', rows('ext', 'off').some((r) => r.endsWith('car_AFT_ext_offmed')) && !rows('ext', 'off').some((r) => r.includes('Front')), JSON.stringify(rows('ext', 'off')));
    const shots = cfg?.oneshots ?? {};
    check('the shifts, the backfires, the limiter, skid and traction control by name; never the missed-gear grind', shots.gear_up?.[0]?.startsWith('shift_up_1') === true && shots.gear_down?.[0]?.startsWith('shift_down_1') === true && !JSON.stringify(shots).includes('missgear') && (shots.backfire_ext?.length ?? 0) === 2 && cfg?.limiterFallbackSample?.startsWith('limiter_loop') === true && !!cfg?.skid && cfg?.tractionControl?.startsWith('traction_control') === true, JSON.stringify(shots));
    check('the turbo loop only for a car with boost', !!cfg?.turbo && !run('0')?.turbo);
    // Whole words of a name: a car's name holding "wind", "trans", "int" or "on" is no turbo's, gearbox's or view's
    const names2 = ['ford_windsor_int_on_5000', 'trans_am_ext_off_4000', 'honda_integra_on_3000', 'onboard_off_7000', 'gears_on_3000', 'turbo2_on_4000'];
    const cls = spawnSync(
      'uv',
      ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'scipy', '--with', 'fsb5', 'python', '-P', '-c',
        "import json, sys; sys.path.insert(0, 'scripts/audio'); import port_ac_bank as b; print(json.dumps([b.classify_engine_sample(n) for n in json.loads(sys.argv[1])]))", JSON.stringify(names2)],
      { encoding: 'utf8' },
    );
    const c = cls.status === 0 ? (JSON.parse(cls.stdout.trim().split('\n').at(-1) ?? '[]') as ({ view: string | null; layer: string; rpm?: number } | null)[]) : [];
    const said = (i: number) => (c[i] ? `${c[i]!.view}/${c[i]!.layer}/${c[i]!.rpm}` : 'none');
    check('"windsor" and "trans_am" are engine loops, not wind or a gearbox', said(0) === 'int/on/5000' && said(1) === 'ext/off/4000', `${said(0)} ${said(1)}`);
    check('"integra" is no inside view; "onboard" is one, and no throttle layer', said(2) === 'null/on/3000' && said(3) === 'int/off/7000', `${said(2)} ${said(3)}`);
    check('a plural or a numbered word still names a sound that is no engine loop', said(4) === 'none' && said(5) === 'none', `${said(4)} ${said(5)}`);
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log("\n== The car browser's pictures, made in Python (the launcher's converter has no image library in Node)");
  if (!uv) console.log('SKIP  uv is not on this machine');
  else {
    const pics = join(tmp, 'pics');
    mkdirSync(pics, { recursive: true });
    const py = (code: string, ...args: string[]) =>
      spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'pillow', 'python', '-P', ...(code.endsWith('.py') ? [code] : ['-c', code]), ...args], { encoding: 'utf8' });
    py("import sys; from PIL import Image; Image.new('RGB', (1024, 576), (200, 30, 30)).save(sys.argv[1]); Image.new('RGBA', (200, 200), (255, 255, 255, 255)).save(sys.argv[2])", join(pics, 'preview.jpg'), join(pics, 'badge.png'));
    write(join(pics, 'broken.jpg'), 'not a picture');
    const jobs = [
      { src: join(pics, 'preview.jpg'), out: join(pics, 'thumb.webp'), fit: 'cover' },
      { src: join(pics, 'badge.png'), out: join(pics, 'badge.webp'), fit: 'contain' },
      { src: join(pics, 'broken.jpg'), out: join(pics, 'broken.webp'), fit: 'cover' },
    ];
    writeFileSync(join(pics, 'jobs.json'), JSON.stringify(jobs));
    const made = py('scripts/cars/ac_car_thumbs.py', join(pics, 'jobs.json'));
    // Each picture's size and mode, and the badge's corner's alpha (outside the badge: transparent)
    const sizes = py("import sys; from PIL import Image; a, b = (Image.open(f) for f in sys.argv[1:]); print([[*a.size, a.mode], [*b.size, b.mode, b.getpixel((5, 5))[3]]])", join(pics, 'thumb.webp'), join(pics, 'badge.webp')).stdout.trim();
    check('a preview filling 480 × 270, a badge inside it on a transparent ground', made.status === 0 && sizes === "[[480, 270, 'RGB'], [480, 270, 'RGBA', 0]]", sizes || made.stderr.slice(-300));
    check('a picture that cannot be read is left out, not a failed import', !existsSync(join(pics, 'broken.webp')) && /not made into a picture/.test(made.stdout));
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log("\n== The porter on a mod's odd files: skin folders, data/, INI files, the driver's eyes");
  if (!uv) console.log('SKIP  uv is not on this machine');
  else {
    const odd = join(tmp, 'odd_car');
    for (const skin of ['Red car', 'red_car', '日本', '中国']) write(join(odd, 'skins', skin, 'paint.png'), '');
    write(join(odd, 'data', 'car.ini'), '\xEF\xBB\xBFa line before any section\n[BASIC]\nTOTALMASS=1000\nnot a key\n[GRAPHICS]\nDRIVEREYES=0.3,0.8,-0.2\n');
    write(join(odd, 'data', 'backup', 'car.ini'), '[BASIC]\nTOTALMASS=1\n');
    const code = [
      'import json, os, sys',
      "sys.path.insert(0, 'scripts/cars')",
      'import port_ac_car as p',
      'from PIL import Image',
      'odd = sys.argv[1]',
      'data = p.read_car_data(odd)',
      "ids = p.unique_skin_ids({}, sorted(os.listdir(os.path.join(odd, 'skins'))))",
      "eyes = lambda d: None if p.ini_driver_eyes(d) is None else p.ini_driver_eyes(d).tolist()",
      // A preset's livery export, of two skins of four
      "Image.new('RGB', (8, 8), (200, 0, 0)).save(os.path.join(odd, 'skins', 'Red car', 'paint.png'))",
      "Image.new('RGB', (8, 8), (0, 0, 200)).save(os.path.join(odd, 'skins', 'red_car', 'paint.png'))",
      "raw = open(os.path.join(odd, 'skins', 'Red car', 'paint.png'), 'rb').read()",
      "preset = {'skin_files': ['paint.png'], 'skin_maps': {'body': ('paint.jpg', 'plain')}}",
      "listing = p.export_skins(odd, preset, {'paint.png': raw}, [{'name': 'body', 'maps': {'txDiffuse': 'paint.png'}}], os.path.join(odd, 'out'), 64, 64, 80, only={'Red car'})",
      "print(json.dumps({'files': sorted(data), 'mass': p.ini(data['car.ini'])['BASIC']['TOTALMASS'], 'ids': ids, 'eyes': eyes(data), 'upper': eyes({'CAR.INI': '[GRAPHICS]\\nDRIVEREYES=0.1,0.7,-0.3'}), 'none': eyes({'car.ini': '[BASIC]\\nTOTALMASS=1'}), 'exported': [s['id'] for s in listing]}))",
    ].join('\n');
    const r = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'pillow', 'python', '-P', '-c', code, odd], { encoding: 'utf8' });
    const got = r.status === 0 ? (JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}') as { files: string[]; mass: string; ids: Record<string, string>; eyes: number[] | null; upper: number[] | null; none: number[] | null; exported: string[] }) : null;
    check('a folder inside data/ is no file of the car\'s data', JSON.stringify(got?.files) === '["car.ini"]', got ? JSON.stringify(got.files) : r.stderr.slice(-300));
    check('an INI with a byte-order mark, a line before its first section and a line that is no key=value', got?.mass === '1000' && JSON.stringify(got.eyes) === '[0.3,0.8,-0.2]');
    const ids = Object.values(got?.ids ?? {});
    check('skin folders all in another script, or alike but for case and spaces: an id each, none empty', ids.length === 4 && new Set(ids).size === 4 && ids.every((id) => /^[a-z0-9_-]+$/.test(id)), JSON.stringify(got?.ids));
    check("the driver's eyes from CAR.INI in capitals; none from a car.ini without them, not a crash", JSON.stringify(got?.upper) === '[0.1,0.7,-0.3]' && got?.none === null);
    check("a preset's liveries: --skins-only's alone", JSON.stringify(got?.exported) === '["Red car"]', JSON.stringify(got?.exported));

    // mirrors.ini: each [MIRROR_n] NAME is a mesh, matched by its whole name (F1 2007's Honda names a bare
    // `hon_body_a`, beside its `hon_body_a.001`...), the kn5's transform of the same name passed over
    const mirrorCode = [
      'import json, sys',
      "sys.path.insert(0, 'scripts/cars')",
      'import port_ac_car as p',
      "ini = '[MIRROR_1]\\nNAME=inner\\n[MIRROR_0]\\nNAME=hon_body_a\\n[MIRROR_2]\\nNAME=\\n[OTHER]\\nNAME=x\\n'",
      'mirrors = p.read_mirrors({"MIRRORS.INI": ini})',
      "mesh = lambda name, parent=None: {'name': name, 'mesh': {}, 'parent': parent}",
      "nodes = [{'name': 'hon_body_a', 'mesh': None, 'parent': None}, mesh('hon_body_a', 0), mesh('hon_body_a.001'), {'name': 'inner', 'mesh': None, 'parent': None}, mesh('glass_in', 3)]",
      "print(json.dumps({'mirrors': mirrors, 'meshes': p.mirror_meshes(nodes, mirrors), 'none': p.read_mirrors({})}))",
    ].join('\n');
    const mr = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'pillow', 'python', '-P', '-c', mirrorCode], { encoding: 'utf8' });
    const mg = mr.status === 0 ? (JSON.parse(mr.stdout.trim().split('\n').at(-1) ?? '{}') as { mirrors: string[][]; meshes: Record<string, string>; none: unknown[] }) : null;
    check(
      "mirrors.ini's sections in order, the mesh of each NAME exactly (not hon_body_a.001), else the meshes under it",
      JSON.stringify(mg?.mirrors) === '[["MIRROR_0","hon_body_a"],["MIRROR_1","inner"]]' && JSON.stringify(mg?.meshes) === '{"1":"MIRROR_0","4":"MIRROR_1"}' && JSON.stringify(mg?.none) === '[]',
      mg ? JSON.stringify(mg) : mr.stderr.slice(-300),
    );
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log("\n== What a car brings beside its physics: FADPCM sound, a driver it names and doesn't ship, DDS of wide channels");
  if (!uv) console.log('SKIP  uv is not on this machine');
  else {
    // FADPCM (FMOD's own ADPCM): a stereo tone encoded here by the codec's documented layout (frames of 0x8C bytes, each
    // channel's in turn: the eight groups' predictor and shift nibbles, the last two samples before the frame, 256
    // nibbles), decoded by the porter. A driver folder of AC's own models and a mod's, and DDS of 16 and 32 bits a channel
    const drivers = join(tmp, 'driver');
    for (const f of ['driver.kn5', 'driver_no_HANS.kn5', 'driver_B.kn5', 'rl_driver_1985.kn5', 'rl_driver_1985_lod_b.kn5']) write(join(drivers, f), '');
    const code = String.raw`
import json, math, os, struct, sys
import numpy as np
sys.path[:0] = ['scripts/audio', 'scripts/cars']
import port_ac_bank as b, port_ac_car as p, ac_driver as d
out = {}
C = [(0, 0), (60, 0), (122, 60), (115, 52), (98, 55)]
def encode(x):
    frames, h1, h2 = [], 0, 0
    for f in range(len(x) // 256):
        blk, hist, coefs, shifts, nibs = x[256 * f:256 * f + 256], (h1, h2), 0, 0, []
        for g in range(8):
            best = None
            for i, (c1, c2) in enumerate(C):
                for sh in range(13):
                    a1, a2, err, ns = h1, h2, 0, []
                    for v in blk[32 * g:32 * g + 32]:
                        pred = a1 * c1 - a2 * c2
                        n = max(-8, min(7, round((v * 64 - pred) / (64 << sh))))
                        s = max(-32768, min(32767, ((n << (6 + sh)) + pred) >> 6))
                        err += (s - v) ** 2
                        ns.append(n)
                        a2, a1 = a1, s
                    if best is None or err < best[0]:
                        best = (err, i, sh, ns, a1, a2)
            _, i, sh, ns, h1, h2 = best
            coefs |= i << 4 * g
            shifts |= sh << 4 * g
            nibs += ns
        words = [sum((nibs[8 * w + k] & 0xF) << 4 * k for k in range(8)) for w in range(32)]
        frames.append(struct.pack('<IIhh', coefs, shifts, *hist) + struct.pack('<32I', *words))
    return frames
n = 256 * 12
L = [round(8000 * math.sin(2 * math.pi * 440 * k / 22050)) for k in range(n)]
R = [round(5000 * math.sin(2 * math.pi * 1250 * k / 22050 + 1)) for k in range(n)]
data = b''.join(a + c for a, c in zip(encode(L), encode(R)))
x = b.decode_fadpcm(data, 2, n) * 32768
snr = lambda ref, got: 10 * math.log10(float(np.sum(np.square(ref))) / max(1e-9, float(np.sum(np.square(np.asarray(ref, float) - got)))))
out['fadpcm'] = [round(snr(L, x[:, 0]), 1), round(snr(R, x[:, 1]), 1), int(x.shape[0]), b.fadpcm_continuity(data, 2)]
dd = sys.argv[1]
out['drivers'] = [d.stand_in_driver(dd, 'rl_driver', False), d.stand_in_driver(dd, 'driver_mechanic', True), d.stand_in_driver(dd, 'driver_mechanic', False), d.stand_in_driver(os.path.join(dd, 'none'), 'driver', False)]
def dds(w, h, payload, fourcc=0, dxgi=None):
    head = bytearray(128)
    head[:4] = b'DDS '
    struct.pack_into('<IIII', head, 4, 124, 0x1007, h, w)
    struct.pack_into('<II', head, 76, 32, 0x4)
    head[84:88] = b'DX10' if dxgi is not None else struct.pack('<I', fourcc)
    return bytes(head) + (struct.pack('<IIIII', dxgi, 3, 0, 1, 0) if dxgi is not None else b'') + payload
px = [1.0, 0.5, 0.0, 1.0, 2.0, -1.0, float('nan'), 0.25]
got = lambda raw: np.asarray(p.decode(raw)).reshape(-1, 4).tolist()
out['dds'] = [got(dds(2, 1, np.array(px, '<f4').tobytes(), fourcc=116)), got(dds(2, 1, np.array(px, '<f2').tobytes(), dxgi=10)), got(dds(1, 1, np.array([0.5], '<f2').tobytes(), fourcc=111)), len(p.UNREADABLE)]
import io, zlib
from PIL import Image
buf = io.BytesIO()
Image.frombytes('RGBA', (2, 1), bytes([255, 128, 0, 255, 10, 20, 30, 64])).save(buf, 'PNG')
icc = b'ICC PROFILE\0\0' + zlib.compress(b'a profile')
png = buf.getvalue()
png = png[:33] + struct.pack('>I', len(icc)) + b'iCCP' + icc + struct.pack('>I', zlib.crc32(b'iCCP' + icc) ^ 1) + png[33:]
out['png'] = [got(png), len(p.UNREADABLE)]
car = os.path.join(os.path.dirname(dd), 'cars', 'some_car')
os.makedirs(os.path.join(car, 'data'))
open(os.path.join(car, 'data', 'script.lua'), 'w').write('-- extension')
key = [ord(c) for c in p.acd_key('some_car')]
def entry(name, text):
    return struct.pack('<i', len(name)) + name.encode() + struct.pack('<i', len(text)) + b''.join(struct.pack('<i', (ord(ch) + key[i % len(key)]) & 0xFF) for i, ch in enumerate(text))
open(os.path.join(car, 'data.acd'), 'wb').write(entry('car.ini', '[BASIC]\nTOTALMASS=1000\n') + entry('driver3d.ini', '[MODEL]\nNAME=driver\n'))
packed = p.read_car_data(car)
open(os.path.join(car, 'data', 'car.ini'), 'w').write('[BASIC]\n')
other = os.path.join(os.path.dirname(car), 'renamed_car')
os.makedirs(os.path.join(other, 'data'))
open(os.path.join(other, 'data', 'car.ini'), 'w').write('[BASIC]\n')
open(os.path.join(other, 'data.acd'), 'wb').write(open(os.path.join(car, 'data.acd'), 'rb').read())
out['data'] = [sorted(packed), packed.get('driver3d.ini'), sorted(p.read_car_data(car)), sorted(p.read_car_data(other))]
def renamed(name, *files):
    d = os.path.join(os.path.dirname(car), name)
    os.makedirs(os.path.join(d, 'sfx'))
    open(os.path.join(d, 'data.acd'), 'wb').write(open(os.path.join(car, 'data.acd'), 'rb').read())
    for f, text in files:
        open(os.path.join(d, f), 'w').write(text)
    return p.read_car_data(d).get('driver3d.ini')
out['renamed'] = [renamed('some_car (1)'), renamed('some_car - Copy'), renamed('some_car_copy 2 (3)'), renamed('Download v1.2', ('sfx/some_car.bank', '')),
                  renamed('guided', ('sfx/GUIDs.txt', '{0} event:/cars/some_car/engine_ext\\n')), renamed('modelled', ('some_car_LOD_B.kn5', '')), renamed('stranger') != '[MODEL]\\nNAME=driver\\n']
di = '[RPM_SERIE_0]\nPREFIX=LED_\nSTART_INDEX=0\nEND_INDEX=2\nRPM_START=5250; 5750\nRPM_END=6250 // top\nBLINK_SWITCH=6400\n[LED_9]\nOBJECT_NAME=SHIFT\nRPM_SWITCH=6000;\nEMISSIVE=0,90,0 //133,255,128\n'
leds = p.read_rev_leds({'digital_instruments.ini': di}, {'LED_0', 'LED_1', 'LED_2', 'SHIFT'})
out['leds'] = [[l['node'], round(l['rpm'])] for l in leds['leds']] + [leds.get('blinkRpm')]
print(json.dumps(out))
`;
    const r = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'scipy', '--with', 'fsb5', '--with', 'pillow', 'python', '-P', '-c', code, drivers], { encoding: 'utf8' });
    const got = r.status === 0 ? (JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}') as { fadpcm: [number, number, number, number]; drivers: (string | null)[]; dds: [number[][], number[][], number[][], number]; png: [number[][], number]; data: unknown[]; leds: unknown[]; renamed: unknown[] }) : null;
    check(
      "the shift lights' rpm as AC reads them, a value running on into a comment (dallara_f317's RPM_START=5250; 5750)",
      JSON.stringify(got?.leds) === '[["LED_0",5250],["LED_1",5750],["SHIFT",6000],["LED_2",6250],6400]',
      JSON.stringify(got?.leds),
    );
    const [snrL, snrR, frames, cont] = got?.fadpcm ?? [0, 0, 0, 0];
    check('FADPCM: each channel of a stereo tone decoded, the two not swapped', snrL > 25 && snrR > 25 && frames === 256 * 12, got ? `${snrL} dB, ${snrR} dB, ${frames} frames` : r.stderr.slice(-400));
    check("FADPCM: each frame's header carries on from the samples the frame before decoded to", cont === 1, String(cont));
    check(
      "a driver the car names and doesn't ship: an installed one of its name's (rl_driver: rl_driver_1985), else AC's own, driver_no_HANS in a road car",
      JSON.stringify(got?.drivers) === '["rl_driver_1985","driver_no_HANS","driver",null]',
      JSON.stringify(got?.drivers),
    );
    const driverTests = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'pillow', 'python', '-P', 'scripts/cars/test_ac_driver.py'], { encoding: 'utf8' });
    check(
      'driver3d.ini path confinement: model, LOD, base pose, and animations stay inside content/driver and the car folder',
      driverTests.status === 0,
      driverTests.status === 0 ? '' : (driverTests.stderr || driverTests.stdout).slice(-400),
    );
    const want = '[[255,128,0,255],[255,0,0,64]]';
    check(
      'DDS of 32- and 16-bit floats (D3D 116, DXGI 10, R16F as grey): clamped to 8 bits, none drawn flat grey',
      JSON.stringify(got?.dds[0]) === want && JSON.stringify(got?.dds[1]) === want && JSON.stringify(got?.dds[2]) === '[[128,128,128,255]]' && got?.dds[3] === 0,
      JSON.stringify(got?.dds),
    );
    check(
      "a PNG with a colour profile whose checksum is wrong (jtcc_toyota_ae86's glass2.png): read without it, not drawn flat grey",
      JSON.stringify(got?.png) === '[[[255,128,0,255],[10,20,30,64]],0]',
      JSON.stringify(got?.png),
    );
    const cars = join(dirname(drivers), 'cars');
    const names = ['some_car (1)', 'some_car - Copy', 'some_car_copy 2 (3)', 'Download v1.2', 'guided', 'modelled'];
    const theirs = names.map((n) => (existsSync(join(cars, n)) ? new ModData(join(cars, n)) : null));
    check(
      "a renamed car folder (a second download's \"(1)\", an archive's name): its data.acd reads by the name its own files carry, for the body and the physics; one with no such file stays locked",
      JSON.stringify(got?.renamed) === JSON.stringify([...names.map(() => '[MODEL]\nNAME=driver\n'), true]) &&
        theirs.every((m) => m?.renamedFrom === 'some_car' && m.num('car.ini', 'BASIC', 'TOTALMASS') === 1000) &&
        new ModData(join(cars, 'stranger')).locked && new ModData(join(cars, 'some_car')).renamedFrom === null,
      `${JSON.stringify(got?.renamed)} ${theirs.map((m) => m?.renamedFrom).join()}`,
    );
    check(
      "the body reads the data.acd, as Assetto Corsa and the physics do, beside a data folder of extension files (a mod's script.lua) or holding car.ini; the data folder only when the data.acd doesn't read (keyed for another folder's name)",
      JSON.stringify(got?.data) === '[["car.ini","driver3d.ini"],"[MODEL]\\nNAME=driver\\n",["car.ini","driver3d.ini"],["car.ini"]]',
      JSON.stringify(got?.data),
    );

    // Hardened Python car parsers: truncated data.acd, BOM/lowercase/commented headers, locked checks, loose JSON & skins
    const pyHard = String.raw`
import json, os, struct, sys
from PIL import Image
sys.path.insert(0, 'scripts/cars')
import port_ac_car as p

root = sys.argv[1]
car = os.path.join(root, 'hard_car')
os.makedirs(car, exist_ok=True)
key = [ord(c) for c in p.acd_key('hard_car')]
def acd_entry(name, raw_bytes):
    return struct.pack('<i', len(name)) + name.encode('latin1') + struct.pack('<i', len(raw_bytes)) + b''.join(
        struct.pack('<i', (b + key[i % len(key)]) & 0xFF) for i, b in enumerate(raw_bytes)
    )

full = acd_entry('car.ini', b'\xef\xbb\xbf[basic] // comment\nTOTALMASS=1050\n')
trunc_results = []
for cut in (2, 6, len(full) - 3):
    tp = os.path.join(car, f'trunc_{cut}.acd')
    open(tp, 'wb').write(full[:cut])
    trunc_results.append(p.read_acd(tp, car) == {})

ok_acd = os.path.join(car, 'data.acd')
open(ok_acd, 'wb').write(full)
decoded = p.read_acd(ok_acd, car)
sealed_line = '; ' + 'A' * 72 + '\n'
reads_ok = p.acd_reads(decoded)
reads_sealed = p.acd_reads({'car.ini': '\xef\xbb\xbf' + sealed_line})
reads_cm = p.acd_reads({'car.ini': '[PIT_STOP]\nTYRE_CHANGE_TIME_SEC=5\n', 'cm_decrypt_key.bin': 'x'})

u16 = os.path.join(car, 'u16.json')
open(u16, 'wb').write('\ufeff// lead comment\n{"name": "Nürburgring", "url": "https://example.org/a", // inline\n}'.encode('utf-16'))
cp1252 = os.path.join(car, 'cp1252.json')
open(cp1252, 'wb').write('// cp1252\n{"name": "Nürburgring", "url": "https://example.org/b",}'.encode('cp1252'))

skin_dir = os.path.join(car, 'skins', '01_red')
os.makedirs(skin_dir, exist_ok=True)
Image.new('RGB', (8, 8), (220, 20, 20)).save(os.path.join(skin_dir, 'paint.png'))
open(os.path.join(skin_dir, 'ui_skin.json'), 'wb').write('// skin comment\n{"skinname": "Nürburgring Red", "number": "7",}\n'.encode('cp1252'))
raw_png = open(os.path.join(skin_dir, 'paint.png'), 'rb').read()
preset = {'generated': True, 'paint': ['body'], 'skin_textures': ['paint.png']}
listing = p.export_auto_skins(car, preset, {'paint.png': raw_png}, [{'name': 'body', 'maps': {'txDiffuse': 'paint.png'}}], {'body': ('paint.jpg', 'paint.png')}, os.path.join(car, 'out'), 64, 80, '01_red')

print(json.dumps({
    'trunc': trunc_results,
    'reads': [reads_ok, reads_sealed, reads_cm],
    'u16': p.read_loose_json(u16),
    'cp1252': p.read_loose_json(cp1252),
    'skin': listing[0] if listing else None,
}))
`;
    const hr = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'pillow', 'python', '-P', '-c', pyHard, tmp], { encoding: 'utf8' });
    const hg = hr.status === 0 ? (JSON.parse(hr.stdout.trim().split('\n').at(-1) ?? '{}') as { trunc: boolean[]; reads: boolean[]; u16: Record<string, string>; cp1252: Record<string, string>; skin: { name: string; number: string } | null }) : null;
    check('port_ac_car.read_acd: truncated archives return {} instead of raising struct.error', !!hg && hg.trunc.length === 3 && hg.trunc.every(Boolean), hr.status === 0 ? JSON.stringify(hg?.trunc) : hr.stderr.slice(-400));
    check('port_ac_car.acd_reads: accepts BOM + lowercase/commented headers, still rejects sealed and CM-locked', JSON.stringify(hg?.reads) === '[true,false,false]', JSON.stringify(hg?.reads));
    check('port_ac_car.read_loose_json: decodes UTF-16 & CP1252, strips // comments without altering URLs', hg?.u16?.name === 'Nürburgring' && hg?.u16?.url === 'https://example.org/a' && hg?.cp1252?.name === 'Nürburgring' && hg?.cp1252?.url === 'https://example.org/b', JSON.stringify([hg?.u16, hg?.cp1252]));
    check('port_ac_car.export_auto_skins: reads loose ui_skin.json (CP1252, // comment, trailing comma)', hg?.skin?.name === 'Nürburgring Red' && hg?.skin?.number === '7', JSON.stringify(hg?.skin));

    // A real FADPCM bank, where AC_CARS_DIR holds one: the decode against the encoder's own bookkeeping (each frame's
    // header names the two samples before it). A faithful decode lands within the codec's rounding of them (well under
    // 1 % of the signal); a wrong predictor table or nibble order misses them by 1 % to 100 %
    const root = process.env.AC_CARS_DIR;
    const bank = root ? ['traffic_mnba_alf_giulietta', 'ac_friends_corvette_c8r'].map((c) => join(root, c, 'sfx', `${c}.bank`)).find((f) => existsSync(f)) : undefined;
    if (!bank) console.log('SKIP  a real FADPCM bank: AC_CARS_DIR has none of the cars that bring one');
    else {
      const real = String.raw`
import json, sys
import numpy as np
sys.path.insert(0, 'scripts/audio')
import port_ac_bank as b
gaps = []
for f, _ in b.load_fsbs_from_bank(sys.argv[1])[0]:
    if f.header.mode != b.FSB5_FADPCM:
        continue
    for s in f.samples:
        fr = b._fadpcm_frames(s.data, s.channels)
        pcm, ch = b._fadpcm_decode_frames(fr).astype(np.int64), max(1, s.channels)
        hist = fr[:, 8:12].copy().view('<i2').astype(np.int64)
        for c in range(ch):
            q, h = pcm[c::ch], hist[c::ch]
            if len(q) > 3:
                gaps.append(float(np.median(np.abs(h[1:, 0] - q[:-1, -1]))) / (float(np.sqrt(np.mean(np.square(q.astype(float))))) + 1))
print(json.dumps([len(gaps), float(np.median(gaps)) if gaps else 1.0]))
`;
      const rr = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'scipy', '--with', 'fsb5', 'python', '-P', '-c', real, bank], { encoding: 'utf8' });
      const [n, gap] = rr.status === 0 ? (JSON.parse(rr.stdout.trim().split('\n').at(-1) ?? '[0,1]') as [number, number]) : [0, 1];
      check(`${basename(dirname(dirname(bank)))}'s FADPCM bank: each frame carries on from the one before`, n > 0 && gap < 0.005, rr.status === 0 ? `${n} channels of samples, median gap ${(gap * 100).toFixed(2)} % of the signal` : rr.stderr.slice(-400));
    }

    // Real banks whose sample names say nothing (FMOD Studio's "0000", "0001" …, or scrambled), where AC_CARS_DIR holds
    // them: their engine loops from their engine events, inside and outside, on and off the throttle, rising in rpm.
    // One plays its loops on the engine events' own rpm sheets; the other's engine events nest the events that do
    const kinds: [string, string[]][] = [
      ['its engine events give the loops', ['ferrari_499_p']],
      ['the events its engine events nest give the loops', ['nissan_skyline_r34_omori_factory_s1']],
    ];
    for (const [what, cars] of kinds) {
      const nameless = root ? cars.map((c) => join(root, c, 'sfx', `${c}.bank`)).find((f) => existsSync(f)) : undefined;
      if (!nameless) {
        console.log(`SKIP  a real bank whose names say nothing and ${what}: AC_CARS_DIR has none of ${cars.join(', ')}`);
        continue;
      }
      const ev = String.raw`
import json, sys
from pathlib import Path
sys.path.insert(0, 'scripts/audio')
import port_ac_bank as b
path = Path(sys.argv[1])
samples = b.sample_list(b.LazyBank(path, None, True).items)
try:
    b.auto_config(samples, 8000, 1000, 0, 'x')
    by_names = True
except ValueError:
    by_names = False
cfg = b.auto_config(samples, 8000, 1000, 0, 'x', loops=b.event_engine_loops(path, samples, 8000, 1000))
print(json.dumps({'byNames': by_names, 'engine': {f'{v} {l}': [[a['rpm'], a['sample']] for a in cfg['engine'][v][l]] for v in ('int', 'ext') for l in ('on', 'off')}}))
`;
      const re = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'scipy', '--with', 'fsb5', 'python', '-P', '-c', ev, nameless], { encoding: 'utf8' });
      const e = re.status === 0 ? (JSON.parse(re.stdout.trim().split('\n').at(-1) ?? '{}') as { byNames: boolean; engine: Record<string, [number, string][]> }) : null;
      const rising = (rows: [number, string][] | undefined) => !!rows && rows.length >= 3 && rows.every((r, i) => i === 0 || r[0] > rows[i - 1][0]) && new Set(rows.map((r) => r[1])).size === rows.length;
      check(
        `${basename(dirname(dirname(nameless)))}: its names say nothing, ${what}, rising in rpm`,
        !!e && !e.byNames && rising(e.engine['int on']) && rising(e.engine['ext on']) && (e.engine['int off']?.length ?? 0) > 0 && (e.engine['ext off']?.length ?? 0) > 0,
        e ? Object.entries(e.engine).map(([k, v]) => `${k}: ${v.map((r) => r[0]).join('/')}`).join('; ') : re.stderr.slice(-400),
      );
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log('\n== ui_car.json, as mods write it');
  {
    const ui = parseUiCar(
      [
        '\uFEFF{',
        '  "name": "Nissan 300ZX GT&#39;s",',
        '  "brand": "Nissan",',
        '  "class": "Race",',
        '  "tags": ["GT", "#JGTC", "rwd",],',
        '  "year": "1997",',
        '  "description": "A line',
        'and another<br>with a break",',
        '  "specs": { "bhp": "750 bhp", "weight": "1200 kg", },',
        '  "author": "Someone",',
        '  "url": "https://example.org/zx",',
        '}',
      ].join('\n'),
    );
    check('a byte-order mark, raw line breaks and trailing commas are let pass', ui.name === "Nissan 300ZX GT's" && ui.brand === 'Nissan' && ui.tags.length === 3, JSON.stringify(ui.tags));
    check('its class in lower case, its year a number, its specs and author', ui.class === 'race' && ui.year === 1997 && ui.specs.bhp === '750 bhp' && ui.author === 'Someone');
    check('its description as plain text', ui.description === 'A line\nand another\nwith a break', JSON.stringify(ui.description));
    const broken = parseLooseJson('{ "name": "Half a file", "year": 1975, "tags": ["x" ');
    check('a file that is not JSON at all: its "key": value pairs', broken.name === 'Half a file' && broken.year === 1975);

    const commented = parseUiCar([
      '// header comment',
      '{',
      '  "name": "Commented Car", // inline comment',
      '  "url": "https://example.org/cars//demo", // keep URL intact',
      '}',
    ].join('\n'));
    check('parseLooseJson strips // comments while keeping URLs in string literals', commented.name === 'Commented Car' && commented.url === 'https://example.org/cars//demo', JSON.stringify(commented));

    // readUiCar encoding fallbacks: UTF-16 LE BOM, UTF-16 BE BOM, Windows-1252
    const u16leDir = join(tmp, 'ui_u16le');
    mkdirSync(join(u16leDir, 'ui'), { recursive: true });
    writeFileSync(join(u16leDir, 'ui', 'ui_car.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{"name":"Nürburgring LE","url":"https://example.org/le"}', 'utf16le')]));
    const u16beDir = join(tmp, 'ui_u16be');
    mkdirSync(join(u16beDir, 'ui'), { recursive: true });
    const leBytes = Buffer.from('{"name":"Nürburgring BE"}', 'utf16le');
    const beBytes = Buffer.alloc(leBytes.length);
    for (let i = 0; i < leBytes.length; i += 2) {
      beBytes[i] = leBytes[i + 1];
      beBytes[i + 1] = leBytes[i];
    }
    writeFileSync(join(u16beDir, 'ui', 'ui_car.json'), Buffer.concat([Buffer.from([0xfe, 0xff]), beBytes]));
    const cp1252Dir = join(tmp, 'ui_cp1252');
    mkdirSync(join(cp1252Dir, 'ui'), { recursive: true });
    writeFileSync(join(cp1252Dir, 'ui', 'ui_car.json'), Buffer.from('{"name":"N\xfcrburgring 1252","brand":"Ruf"}', 'latin1'));
    check('readUiCar decodes UTF-16 LE, UTF-16 BE, and Windows-1252', readUiCar(u16leDir).name === 'Nürburgring LE' && readUiCar(u16leDir).url === 'https://example.org/le' && readUiCar(u16beDir).name === 'Nürburgring BE' && readUiCar(cp1252Dir).name === 'Nürburgring 1252');
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log('\n== ModData: UTF-8 BOM, truncated data.acd, lowercase/commented headers, locked checks');
  {
    const bomUnpacked = join(tmp, 'bom_unpacked');
    mkdirSync(join(bomUnpacked, 'data'), { recursive: true });
    writeFileSync(join(bomUnpacked, 'data', 'car.ini'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('[HEADER]\nVERSION=2\n[BASIC]\nTOTALMASS=1120\n', 'latin1')]));
    writeFileSync(join(bomUnpacked, 'data', 'tyres.ini'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('[HEADER]\nVERSION=10\n', 'latin1')]));
    const modUnpacked = new ModData(bomUnpacked);
    check('ModData strips UTF-8 BOM in unpacked data/ so [HEADER] is kept', modUnpacked.text('car.ini', 'HEADER', 'VERSION') === '2' && modUnpacked.num('car.ini', 'BASIC', 'TOTALMASS') === 1120 && modUnpacked.text('tyres.ini', 'HEADER', 'VERSION') === '10');

    // Helper to pack a data.acd with AC's key algorithm
    const packAcd = (folderName: string, entries: [string, Buffer][]): Buffer => {
      const i32 = (x: number) => x | 0;
      const cdiv = (a: number, b: number) => Math.trunc(a / b);
      const s = [...folderName.toLowerCase()].map((c) => c.charCodeAt(0));
      const n = s.length;
      const k = [i32(s.reduce((a, b) => a + b, 0)), 0, 0, -125, 66, 101, 171, 171];
      for (let i = 0; i < n - 1; i += 2) k[1] = i32(Math.imul(s[i], k[1]) - s[i + 1]);
      for (let i = 1; i < n - 3; i += 3) k[2] = i32(-27 - s[i - 1] + cdiv(Math.imul(s[i], k[2]), s[i + 1] + 27));
      for (let i = 1; i < n; i++) k[3] = i32(k[3] - s[i]);
      for (let i = 1; i < n - 4; i += 4) k[4] = i32(Math.imul(s[i - 1] + 15, Math.imul(s[i] + 15, k[4])) + 22);
      for (let i = 0; i < n - 2; i += 2) k[5] = i32(k[5] - s[i]);
      for (let i = 0; i < n - 2; i += 2) k[6] = k[6] - cdiv(k[6], s[i]) * s[i];
      for (let i = 0; i < n - 1; i++) k[7] = i32(cdiv(k[7], s[i]) + s[i + 1]);
      const key = [...k.map((v) => String(v & 0xff)).join('-')].map((c) => c.charCodeAt(0));
      const chunks: Buffer[] = [];
      for (const [name, raw] of entries) {
        const nameBuf = Buffer.from(name, 'latin1');
        const head = Buffer.alloc(4);
        head.writeInt32LE(nameBuf.length, 0);
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeInt32LE(raw.length, 0);
        const body = Buffer.alloc(raw.length * 4);
        for (let i = 0; i < raw.length; i++) body.writeInt32LE((raw[i] + key[i % key.length]) & 0xff, i * 4);
        chunks.push(head, nameBuf, lenBuf, body);
      }
      return Buffer.concat(chunks);
    };

    const bomPacked = join(tmp, 'bom_packed');
    mkdirSync(bomPacked, { recursive: true });
    const packedBytes = packAcd('bom_packed', [
      ['car.ini', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('[header] ; version\nVERSION=2\n[basic] // comment\nTOTALMASS=980\n', 'latin1')])],
    ]);
    writeFileSync(join(bomPacked, 'data.acd'), packedBytes);
    const modPacked = new ModData(bomPacked);
    check('ModData reads packed data.acd with BOM, lowercase and commented headers', modPacked.missing === null && modPacked.text('car.ini', 'HEADER', 'VERSION') === '2' && modPacked.num('car.ini', 'BASIC', 'TOTALMASS') === 980, String(modPacked.missing));

    // Truncated data.acd: does not crash, reports missing without unpacked data/, falls back to data/ when present
    const truncDir = join(tmp, 'trunc_packed');
    mkdirSync(truncDir, { recursive: true });
    writeFileSync(join(truncDir, 'data.acd'), packedBytes.subarray(0, packedBytes.length - 5));
    const truncOnly = readCarDataWithReason(truncDir);
    check('truncated data.acd without data/ returns missing cleanly without throwing', truncOnly.files.size === 0 && truncOnly.missing !== null);
    write(join(truncDir, 'data', 'car.ini'), '[BASIC]\nTOTALMASS=1234\n');
    const truncFallback = new ModData(truncDir);
    check('truncated data.acd with unpacked data/ falls back to unpacked data/', truncFallback.missing === null && truncFallback.num('car.ini', 'BASIC', 'TOTALMASS') === 1234);

    // Text a file's author left odd: line ends doubled up, and a section turned off by a slash before its head
    const oddDir = join(tmp, 'odd_text');
    write(join(oddDir, 'data', 'car.ini'), '[BASIC]\nTOTALMASS=900\n');
    write(join(oddDir, 'data', 'aero.ini'), '[WING_0]\r\r\r\nNAME=BODY ; the body\r\r\r\nCHORD=1 // m\r\r\r\n');
    write(join(oddDir, 'data', 'engine.ini'), '[TURBO_0]\nMAX_BOOST=1.2\nWASTEGATE=1.2\n/[TURBO_1]\nMAX_BOOST=0\nWASTEGATE=0\n[ENGINE_DATA]\nLIMITER=9000\n');
    const odd = new ModData(oddDir);
    check('a comment goes with every carriage return after it', odd.text('aero.ini', 'WING_0', 'NAME') === 'BODY' && odd.num('aero.ini', 'WING_0', 'CHORD') === 1, JSON.stringify(odd.text('aero.ini', 'WING_0', 'NAME')));
    check(
      "a section turned off by a slash before its head: read as none, the one above it keeping its own values",
      odd.num('engine.ini', 'TURBO_0', 'MAX_BOOST') === 1.2 && !odd.sections('engine.ini').some((s) => /TURBO_1/.test(s)) && odd.num('engine.ini', 'ENGINE_DATA', 'LIMITER') === 9000,
      odd.sections('engine.ini').join(),
    );

    // A copy's ending comes off a folder's name, however many there are, and only an ending
    const nameOf = (folder: string) => {
      mkdirSync(join(tmp, 'names', folder), { recursive: true });
      return formerNames(join(tmp, 'names', folder)).join();
    };
    check(
      'a copied folder\'s first name: "(1)", "- Copy", "copy 2 (3)" taken off, "photocopy" and "(evo)" left',
      ['ks_car (1)', 'ks_car - Copy', 'ks_car_copy 2 (3)', 'ks_car - Kopya - Kopya'].every((n) => nameOf(n) === 'ks_car') && ['photocopy', 'ks_copycat', 'ks_car (evo)'].every((n) => nameOf(n) === ''),
    );
    const started = Date.now();
    check('... a name of nothing but endings: at once', nameOf(`x${' copy(9)'.repeat(20)}!`) === '' && Date.now() - started < 1000, `${Date.now() - started} ms`);

    // Locked data.acd checks remain intact
    const sealedDir = join(tmp, 'sealed_packed');
    mkdirSync(sealedDir, { recursive: true });
    writeFileSync(join(sealedDir, 'data.acd'), packAcd('sealed_packed', [
      ['car.ini', Buffer.from(`; ${'A'.repeat(72)}\n`, 'latin1')],
    ]));
    const sealedRead = readCarDataWithReason(sealedDir);
    check('sealed data.acd is still rejected as locked', sealedRead.locked === true && sealedRead.missing !== null);

    const cmDir = join(tmp, 'cm_locked');
    mkdirSync(cmDir, { recursive: true });
    writeFileSync(join(cmDir, 'data.acd'), packAcd('cm_locked', [
      ['car.ini', Buffer.from('[PIT_STOP]\nTYRE_CHANGE_TIME_SEC=5\n', 'latin1')],
      ['cm_decrypt_key.bin', Buffer.from('secret', 'latin1')],
    ]));
    const cmRead = readCarDataWithReason(cmDir);
    check('Content Manager cm_decrypt_key data.acd without [BASIC] is still rejected as locked', cmRead.locked === true && cmRead.missing !== null);
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log("\n== The import's choices");
  {
    const refused = (value: string) => {
      try {
        fixesToSkip(value);
        return '';
      } catch (err) {
        return (err as Error).message;
      }
    };
    check('--skip-fixes: none, all of them, or those named', fixesToSkip(undefined).size === 0 && fixesToSkip('all').size === 3 && [...fixesToSkip('idle, engine')].join() === 'idle,engine');
    check("... one there isn't: refused, naming those there are", /--skip-fixes tyres: the fixes are brake-balance, idle, engine \(or all\)/.test(refused('tyres')), refused('tyres'));
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log('\n== Kunos cars and licences');
  {
    const kunosDir = join(tmp, 'ks_ferrari_488_gt3');
    write(join(kunosDir, 'ui', 'ui_car.json'), '{ "name": "Ferrari 488 GT3" }');
    check('a "ks_" car is Kunos\'s', /Kunos/.test(kunosContent(kunosDir, parseUiCar('{}')) ?? ''));
    check('one of the base game\'s cars is Kunos\'s', !!kunosContent(join(tmp, 'ferrari_458'), parseUiCar('{}')));
    check('a car whose ui_car.json names Kunos is Kunos\'s', !!kunosContent(join(tmp, 'my_car'), parseUiCar('{ "author": "Kunos Simulazioni" }')));
    check("a modder's car is not Kunos's", kunosContent(join(tmp, 'pfa_vw_scirocco_53b'), parseUiCar('{ "author": "Pfalzdriver" }')) === null);
    // A mod made of a Kunos car, however its folder is named: its models, its parent (its sound is only noted: kunosSound)
    const renamed = (name: string, files: Record<string, string>) => {
      const dir = join(tmp, 'renamed', name);
      write(join(dir, 'my_car.kn5'), 'sc6969');
      for (const [f, text] of Object.entries(files)) write(join(dir, f), text);
      return dir;
    };
    const ui0 = parseUiCar('{ "author": "Someone" }');
    check("a renamed base-game car: its model's name gives it away", /"ferrari_458\.kn5"/.test(kunosContent(renamed('a', { 'ferrari_458.kn5': 'sc6969' }), ui0) ?? ''));
    check('... or a lower LOD of one', !!kunosContent(renamed('b', { 'ferrari_458_lod_b.kn5': 'sc6969' }), ui0));
    check('... a "ks_" model', !!kunosContent(renamed('c', { 'ks_porsche_911_gt3_r_2016.kn5': 'sc6969' }), ui0));
    check("... a model lods.ini names", !!kunosContent(renamed('d', {}), ui0, ['ks_mazda_mx5_cup.kn5']));
    check('... a ui_car.json "parent" that is a Kunos car', /version of "ferrari_458"/.test(kunosContent(renamed('e', {}), parseUiCar('{ "parent": "ferrari_458" }')) ?? ''));
    const bankDir = renamed('f', { 'sfx/ks_ferrari_488_gt3.bank': 'x' });
    check('a sound bank named for one is noted (kunosSound), not Kunos content', /sfx\/ks_ferrari_488_gt3\.bank/.test(kunosSound(bankDir) ?? '') && kunosContent(bankDir, ui0) === null);
    const guidsDir = renamed('g', { 'sfx/my_car.bank': 'x', 'sfx/GUIDs.txt': '{0001} event:/cars/ks_ferrari_488_gt3/engine_ext\n' });
    check("... and so is sfx/GUIDs.txt listing a Kunos car's events", /"ks_ferrari_488_gt3"/.test(kunosSound(guidsDir) ?? '') && kunosContent(guidsDir, ui0) === null);
    check("a modder's own models, bank and events are not", kunosContent(renamed('h', { 'my_car_lod_b.kn5': 'sc6969', 'sfx/my_car.bank': 'x', 'sfx/GUIDs.txt': '{0001} event:/cars/my_car/engine_ext\n' }), parseUiCar('{ "parent": "my_car_base" }')) === null);
    let refused = '';
    try {
      await importer.run([kunosDir, '--out', join(tmp, 'mods')]);
    } catch (err) {
      refused = (err as Error).message;
    }
    // Kunos's own cars convert from the player's copy, for personal use: this one stops only at its missing data
    check('the importer takes a Kunos car on rather than refusing it', !/^refused/.test(refused) && /no car data/.test(refused), refused);
    const enc = join(tmp, 'enc_car');
    write(join(enc, 'enc_car.kn5'), 'ENCRYPTEDxxxx');
    write(join(enc, 'enc_car_lod_b.kn5'), 'sc6969');
    write(join(enc, 'collider.kn5'), 'sc6969');
    check('the main model is <folder>.kn5, and an encrypted one is seen', findKn5(enc) === 'enc_car.kn5' && !kn5IsPlain(join(enc, 'enc_car.kn5')));
    const other = join(tmp, 'other_name');
    write(join(other, 'model_main.kn5'), 'sc6969 a bigger plain model');
    write(join(other, 'model_main_lod_b.kn5'), 'sc6969');
    check('else the largest kn5 that is no LOD or collider', findKn5(other) === 'model_main.kn5' && kn5IsPlain(join(other, 'model_main.kn5')));

    // lods.ini's LOD_0 FILE: a model inside the car folder, or none at all. Both readers agree on which file it is
    const lods = join(tmp, 'lods_car');
    write(join(lods, 'body_main.kn5'), 'sc6969 the model');
    write(join(lods, 'sub', 'lod0.kn5'), 'sc6969');
    write(join(lods, 'notes.txt'), 'sc6969');
    write(join(tmp, 'outside.kn5'), 'sc6969 a much bigger model, outside the car folder');
    symlinkSync(join(tmp, 'outside.kn5'), join(lods, 'linked.kn5'));
    const lod0s = ['../outside.kn5', join(tmp, 'outside.kn5'), 'sub/../../outside.kn5', 'linked.kn5', 'notes.txt', 'sub\\lod0.kn5', './sub/lod0.kn5'];
    const want = ['body_main.kn5', 'body_main.kn5', 'body_main.kn5', 'body_main.kn5', 'body_main.kn5', 'sub/lod0.kn5', 'sub/lod0.kn5'];
    const ts = lod0s.map((l) => findKn5(lods, l));
    check("lods.ini: a model outside the folder (an absolute path, '..', a link), or no .kn5, is never the model", JSON.stringify(ts) === JSON.stringify(want), JSON.stringify(ts));
    if (uv) {
      const py = spawnSync(
        'uv',
        ['run', '--python', '3.14', '--no-project', '--with', 'numpy', '--with', 'pillow', 'python', '-P', '-c',
          "import json, sys; sys.path.insert(0, 'scripts/cars'); import port_ac_car as p; " +
            "print(json.dumps([p.find_kn5(sys.argv[1], {'lods.ini': f'[LOD_0]\\nFILE={n}\\n'}) for n in json.loads(sys.argv[2])]))",
          lods, JSON.stringify(lod0s)],
        { encoding: 'utf8' },
      );
      const got = py.stdout.trim().split('\n').at(-1) ?? '';
      check('... and port_ac_car.py reads lods.ini the same way', got === JSON.stringify(want).replace(/,/g, ', '), got || py.stderr.slice(-300));
    }

    const licence = (files: Record<string, string>, ui = '{}') => {
      const dir = mkdtempSync(join(tmp, 'lic-'));
      for (const [f, text] of Object.entries(files)) write(join(dir, f), text);
      return readLicence(dir, parseUiCar(ui));
    };
    // (the reader itself: verify-licences.ts)
    const why = (r: ReturnType<typeof licence>) => r.reading.problems.join('; ');
    const none = licence({});
    const noneCredit = creditLicence(none.reading);
    check('no licence stated: not shareable, "unknown", the personal-use note', !isShareable(none.reading) && noneCredit.license === 'unknown' && noneCredit.note === PERSONAL_USE_NOTE, why(none));
    const nc = licence({ 'readme.txt': 'Released under CC BY-NC-SA 4.0. Have fun!' });
    check('a non-commercial Creative Commons licence does not let it be shared', !isShareable(nc.reading), why(nc));
    const nd = licence({ 'LICENSE.txt': 'CC BY-ND 4.0' });
    check('"ND" (no derivatives) does not: a conversion is a changed copy', !isShareable(nd.reading), why(nd));
    const deny = licence({ 'readme.txt': 'Free to use. Do not reupload or convert this mod to other games.' }, '{ "license": "CC BY 4.0" }');
    check('a line forbidding sharing wins over any licence', !isShareable(deny.reading), why(deny));
    const gpl = licence({}, '{ "license": "GPL-3.0" }');
    check('a licence in ui_car.json lets it be shared, with its text', isShareable(gpl.reading) && gpl.reading.licences.join() === 'GPL-3.0-only' && licenceTextFiles(gpl.reading).map((f) => f.name).join() === 'LICENSE-GPL-3.0-only.txt', why(gpl));
    const cc = licence({ 'Info.txt': 'Model by J. Doe, CC BY-SA 4.0' });
    check('a licence in any text file beside the car, and the file carried', isShareable(cc.reading) && cc.statements.map((s) => s.file).join() === 'Info.txt', why(cc));
    const gpLegends = licence({ 'readme.txt': 'Converted from GPL. Thanks to the GPL community.' });
    check('a bare "GPL" (Grand Prix Legends) is no licence', !isShareable(gpLegends.reading), why(gpLegends));
    const personalOnly = licence({ 'readme.txt': 'Feel free to modify for your own personal use.' });
    check('"feel free to modify for your own personal use" is personal use', !isShareable(personalOnly.reading), why(personalOnly));
    const modelRestricted = licence({ 'readme.txt': 'You may redistribute skins, but the 3D model is restricted.' });
    check('"skins may be shared, the model is restricted" is not shareable', !isShareable(modelRestricted.reading), why(modelRestricted));
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log('\n== The base model');
  {
    const facts = (f: Partial<AcCarFacts>): AcCarFacts => ({ name: '', className: 'race', tags: [], traction: 'RWD', massKg: 1200, peakKw: 350, turbo: false, clA: 0, ...f });
    const cases: [string, Partial<AcCarFacts>, VehicleModelId][] = [
      ['an open-wheeler', { tags: ['formula', 'open wheel'], massKg: 650, peakKw: 450 }, 'f12026-car'],
      ['a light prototype', { tags: ['lmp', 'prototype'], massKg: 1000, peakKw: 440 }, 'mtr-496r'],
      ['a powerful prototype', { tags: ['lmdh', 'prototype'], massKg: 1030, peakKw: 520 }, 'lc-lmdh'],
      ['a GT3', { tags: ['gt3'], year: 2019 }, 'amg-gt3'],
      ['a 1990s JGTC car', { tags: ['gt', 'jgtc'], year: 1997, turbo: true }, 'nissan-r33-jgtc'],
      ['a four-wheel-drive touring car', { tags: ['touring'], traction: 'AWD2', year: 1990 }, 'nissan-r32-jtcc'],
      ['a turbo classic racer', { tags: ['vintage'], year: 1976, turbo: true }, 'porsche-934-rsr'],
      ['an atmospheric classic racer', { tags: ['classic', 'group 4'], year: 1979 }, 'bmw-m1-procar'],
      ['a front-driven classic racer', { tags: ['vintage'], year: 1985, traction: 'FWD' }, 'vw-scirocco-gtx'],
      ['a front-driven modern touring car', { tags: ['tcr', 'touring'], year: 2020, traction: 'FWD', peakKw: 250 }, 'vw-scirocco-gtx'],
      ['a small road car', { className: 'street', tags: ['hatchback'], peakKw: 80, massKg: 1050 }, 'liana'],
      ['a quicker road car', { className: 'street', tags: [], peakKw: 150, massKg: 1150 }, 'vw-scirocco-gtx'],
      ['a modern race car making real downforce', { year: 2015, massKg: 900, peakKw: 300, clA: 2.5 }, 'mtr-496r'],
      ['any other modern race car', { year: 2015, massKg: 1250, peakKw: 400, clA: 0.6 }, 'amg-gt3'],
      // Street cars whose names or tags read as a race class's, and four-wheel-drive hypercars
      ['a McLaren F1 (a street car named "F1")', { name: 'McLaren F1', className: 'street', tags: ['supercar', 'rwd'], year: 1994, massKg: 1140, peakKw: 461 }, 'vw-scirocco-gtx'],
      ['a 911 GT3 RS (a street car named "GT3")', { name: 'Porsche 911 GT3 RS', className: 'street', tags: ['street', 'semislicks'], year: 2016, massKg: 1420, peakKw: 368 }, 'vw-scirocco-gtx'],
      ['a 918 Spyder (a four-wheel-drive hypercar)', { name: 'Porsche 918 Spyder', className: 'street', tags: ['hypercar', 'hybrid'], traction: 'AWD', year: 2013, massKg: 1640, peakKw: 652 }, 'nissan-r32-jtcc'],
      ['a McLaren P1 (a road "hypercar" named "P1")', { name: 'McLaren P1', className: 'street', tags: ['hypercar', 'hybrid'], year: 2013, massKg: 1450, peakKw: 673 }, 'vw-scirocco-gtx'],
      ['a street car tagged with a race class is a racer', { name: 'Some GT3', className: 'street', tags: ['gt3'], year: 2018 }, 'amg-gt3'],
      ['a McLaren F1 GTR (a GT1 named "F1")', { name: 'McLaren F1 GTR', className: 'race', tags: ['gt1'], year: 1995, massKg: 1050, peakKw: 450 }, 'nissan-r33-jgtc'],
    ];
    for (const [label, f, want] of cases) {
      const got = chooseBaseModel(facts(f));
      check(`${label} → ${want}`, got.base === want, `${got.base}: ${got.why}`);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log('\n== The physics patch, on a data folder written here');
  const INI: Record<string, string> = {
    'car.ini': `[BASIC]\nTOTALMASS=1100\nINERTIA=1.8,1.1,4.2\n[CONTROLS]\nSTEER_LOCK=270\nSTEER_RATIO=15\n[FUEL]\nCONSUMPTION=0.003\n[FUELTANK]\nPOSITION=0,-0.15,-0.7\n[GRAPHICS]\nDRIVEREYES=0.35,0.75,-0.3\n[RIDE]\nPICKUP_FRONT_HEIGHT=-0.30\nPICKUP_REAR_HEIGHT=-0.34\n`,
    'suspensions.ini': ['[BASIC]\nWHEELBASE=2.56\nCG_LOCATION=0.45\n[ARB]\nFRONT=60000\nREAR=30000'].concat(
      ['FRONT', 'REAR'].map((ax, i) => `[${ax}]\nTYPE=DWB\nBASEY=-0.12\nTRACK=${1.55 + 0.03 * i}\nROD_LENGTH=0.02\nHUB_MASS=40\nSTATIC_CAMBER=${-1.5 + 0.5 * i}\nSPRING_RATE=${120000 - 20000 * i}\nPROGRESSIVE_SPRING_RATE=0\nBUMP_STOP_RATE=80000\nBUMPSTOP_UP=0.06\nBUMPSTOP_DN=0.08\nPACKER_RANGE=0.09\nDAMP_BUMP=4000\nDAMP_FAST_BUMP=2000\nDAMP_FAST_BUMPTHRESHOLD=0.08\nDAMP_REBOUND=6000\nDAMP_FAST_REBOUND=3000\nDAMP_FAST_REBOUNDTHRESHOLD=0.1\nWBCAR_TOP_FRONT=0.30, 0.17, 0.10\nWBCAR_TOP_REAR=0.30, 0.17, -0.10\nWBCAR_BOTTOM_FRONT=0.38, -0.12, 0.10\nWBCAR_BOTTOM_REAR=0.38, -0.12, -0.15\nWBTYRE_TOP=0.10, 0.18, 0.0\nWBTYRE_BOTTOM=0.06, -0.12, 0.0\nWBCAR_STEER=0.38, -0.10, ${i ? -0.12 : 0.12}\nWBTYRE_STEER=0.06, -0.10, ${i ? -0.12 : 0.12}`),
    ).join('\n'),
    'tyres.ini': `[HEADER]\nVERSION=10\n[COMPOUND_DEFAULT]\nINDEX=0\n${['FRONT', 'REAR'].map((ax, i) => `[${ax}]\nNAME=Slick\nSHORT_NAME=S\nWIDTH=${0.25 + 0.03 * i}\nRADIUS=0.31\nRIM_RADIUS=0.23\nANGULAR_INERTIA=1.2\nDAMP=500\nRATE=280000\nDY_REF=${1.4 - 0.02 * i}\nDX_REF=1.45\nFZ0=3000\nLS_EXPY=0.85\nLS_EXPX=0.88\nFLEX_GAIN=0.02\nFRICTION_LIMIT_ANGLE=8\nXMU=0.25\nPRESSURE_STATIC=24\nPRESSURE_SPRING_GAIN=4000\nPRESSURE_FLEX_GAIN=0.3\nPRESSURE_RR_GAIN=0.5\nPRESSURE_D_GAIN=0.004\nPRESSURE_IDEAL=30\nCAMBER_GAIN=0.15\nDCAMBER_0=1.2\nDCAMBER_1=-12\nRELAXATION_LENGTH=0.08\nROLLING_RESISTANCE_0=12\nROLLING_RESISTANCE_1=0.0004\nROLLING_RESISTANCE_SLIP=3000\nSPEED_SENSITIVITY=0.003\nCX_MULT=1.05\nFALLOFF_LEVEL=0.85\nFALLOFF_SPEED=3\nCOMBINED_FACTOR=2\nBRAKE_DX_MOD=0.05\nWEAR_CURVE=(0=100|10=99|30=96|60=90)\n[THERMAL_${ax}]\nPERFORMANCE_CURVE=(0=0.8|60=0.95|85=1|100=1|130=0.9)`).join('\n')}\n`,
    'engine.ini': `[ENGINE_DATA]\nALTITUDE_SENSITIVITY=0.1\nINERTIA=0.15\nLIMITER=8500\nLIMITER_HZ=30\nMINIMUM=1000\n[COAST_REF]\nRPM=8000\nTORQUE=100\n[TURBO_0]\nLAG_DN=0.99\nLAG_UP=0.997\nMAX_BOOST=0.8\nWASTEGATE=0.8\nDISPLAY_MAX_BOOST=1\nREFERENCE_RPM=5000\nGAMMA=2\n`,
    'power.lut': '0|0\n1000|150\n3000|250\n5000|330\n7000|350\n8500|320\n',
    'drivetrain.ini': `[TRACTION]\nTYPE=RWD\n[GEARS]\nCOUNT=5\nGEAR_R=-3.0\nGEAR_1=2.8\nGEAR_2=2.0\nGEAR_3=1.55\nGEAR_4=1.25\nGEAR_5=1.05\nFINAL=3.9\n[DIFFERENTIAL]\nPOWER=0.4\nCOAST=0.3\nPRELOAD=50\n[GEARBOX]\nCHANGE_UP_TIME=150\nCHANGE_DN_TIME=180\nAUTO_CUTOFF_TIME=150\nINERTIA=0.02\n[CLUTCH]\nMAX_TORQUE=800\n[AUTOCLUTCH]\nMIN_RPM=1500\nMAX_RPM=2500\n[DOWNSHIFT_PROFILE]\nPOINT_0=20\nPOINT_1=150\nPOINT_2=300\n[AUTOBLIP]\nLEVEL=0.6\nPOINT_0=30\n[AUTO_SHIFTER]\nUP=8200\nDOWN=5000\n`,
    'brakes.ini': '[DATA]\nMAX_TORQUE=2600\nFRONT_SHARE=0.62\nHANDBRAKE_TORQUE=0\nADJUST_STEP=1\n',
    'aero.ini': '[WING_0]\nNAME=BODY\nCHORD=1\nSPAN=1.4\nPOSITION=0,0,0\nLUT_AOA_CL=(-10=-0.1|0=0.1|10=0.2)\nCL_GAIN=1\nLUT_AOA_CD=(-10=0.35|0=0.32|10=0.35)\nCD_GAIN=1\nANGLE=0\n[WING_1]\nNAME=Rear Wing\nCHORD=0.4\nSPAN=1.6\nPOSITION=0,0.6,-2.0\nLUT_AOA_CL=(-5=0|0=0.3|10=0.8|15=0.9)\nLUT_AOA_CD=(-5=0.02|0=0.05|10=0.12|15=0.2)\nCL_GAIN=1\nCD_GAIN=1\nANGLE=8\nYAW_CL_GAIN=-0.2\n',
    'electronics.ini': '[ABS]\nSLIP_RATIO_LIMIT=0.12\nPRESENT=0\nRATE_HZ=50\n[TRACTION_CONTROL]\nSLIP_RATIO_LIMIT=0.1\nPRESENT=0\nRATE_HZ=100\nMIN_SPEED_KMH=20\n',
    'setup.ini': '[PRESSURE_LF]\nMIN=20\nMAX=34\n[CAMBER_LF]\nMIN=-3.0\nMAX=0\n',
    'colliders.ini': '[COLLIDER_0]\nCENTRE=0,-0.25,0.1\nSIZE=1.9,0.1,3.8\n',
  };
  const dataDir = join(tmp, 'synthetic', 'data');
  for (const [f, text] of Object.entries(INI)) write(join(dataDir, f), text);
  {
    const p = acPhysicsPatch(dataDir, { base: 'bmw-m1-procar' });
    const v = (path: string) => valueAt(p.file.profile, path);
    const base = VEHICLE_MODELS['bmw-m1-procar'].simProfile!;
    const eff = base.config.gearbox.efficiency;
    const soft = `config.tyreCompounds.${base.config.compoundSlots.soft}`;
    check('the patch passes the game\'s own check on its base', modSimProfile(base, p.file, 'mod:test/x').ok && p.profile.config.chassis.totalMassKg === 1100);
    check('mass, the inertia box, the steering lock and ratio', v('config.chassis.totalMassKg') === 1100 && near(v('config.chassis.inertia.yaw'), (1100 / 12) * (1.8 ** 2 + 4.2 ** 2), 1e-5) && near(v('config.chassis.maxRoadWheelDeg'), 18) && v('steerRatio') === 15);
    const boost = turboSteadyBoost({ maxBoost: 0.8, referenceRpm: 5000, gamma: 2, spoolUpS: 1, spoolRefRpm: 5000, spoolDownS: 1, displayMaxBoostBar: 1 }, 5000);
    const kw5000 = lutAt(v('config.engine.powerCurve') as [number, number][], 5000);
    check('power.lut as crank power: torque × the full boost ÷ the efficiency', near(kw5000, (((330 * (1 + boost)) / eff) * 5000 * Math.PI) / 30 / 1000, 1e-5), `${kw5000.toFixed(1)} kW at 5000 rpm`);
    check('a turbo on a base without one: its boost in the curve, its lag carried (the optional turbo)', near(v('config.engine.turbo.maxBoost'), 0.8) && (v('config.engine.turbo.spoolUpS') as number) > 0 && v('turbo') === true && !p.unmapped.some((u) => /TURBO_0/.test(u.from)));
    check('the gears, the final drive, the limiter and the shift points', JSON.stringify(v('config.gearbox.ratios')) === '[2.8,2,1.55,1.25,1.05]' && v('config.gearbox.finalDrive') === 3.9 && v('config.gearbox.gears.redline_rpm') === 8500 && v('config.gearbox.gears.upshift_rpm') === 8200);
    check('the overrun line from nothing at idle', JSON.stringify((v('config.engine.coastCurve') as number[][]).slice(0, 3)) === '[[0,0],[1000,0],[8000,100]]');
    check('the differential, the brakes and their bias', v('config.differential.settings.power') === 0.4 && v('config.brakes.maxTorqueNm') === 2600 && v('config.brakes.front_bias') === 0.62);
    check('springs, bars, dampers and the hardpoints', v('config.suspensions.front.springs.wheel_rate') === 120000 && v('config.suspensions.rear.arb') === 30000 && JSON.stringify((v('config.suspensions.front.hardpoints') as number[][])[4]) === '[0.1,0.18,0]' && v('config.suspensions.dampers_controller.front.base.slow_rebound') === 6000);
    check('the tyres: sizes per axle, grip at FZ0 and its load law', v(`${soft}.front.width`) === 0.25 && v(`${soft}.rear.width`) === 0.28 && near(v(`${soft}.modelData.Dy0`), 1.4, 1e-5) && near(v(`${soft}.modelData.lsExpY`), 0.85, 1e-5));
    check("the rear's own grip, where the base keeps a rear value", near(v(`${soft}.rearOverride.modelData.Dy0`), 1.38, 1e-5));
    check('the rear wing in the base\'s rear wing, with its tables; the body as constants', v('config.aero.wings[1].area') === 0.64 && v('config.aero.wings[1].angleDeg') === 8 && v('config.aero.wings[0].area') === 0 && near(v('config.aero.drag'), 1.4 * 0.32, 1e-5));
    check("the garage's pressures and front camber from setup.ini", JSON.stringify(v('coldPsiRange')) === '[20,34]' && JSON.stringify(v('frontCamberRange')) === '[-3,0]');
    check('the plank under the colliders', JSON.stringify(v('config.aero.plank')) === JSON.stringify({ y: -0.3, frontZ: 2, rearZ: -1.8 }), JSON.stringify(v('config.aero.plank')));
    const fwd = join(tmp, 'synthetic-fwd', 'data');
    for (const [f, text] of Object.entries(INI)) write(join(fwd, f), f === 'drivetrain.ini' ? text.replace('TYPE=RWD', 'TYPE=FWD') : text);
    const liana = acPhysicsPatch(fwd, { base: 'liana' });
    check('front-wheel drive on a base with the switch', valueAt(liana.file.profile, 'config.drivenAxle') === 'front');
    check(
      'a wishbone car on a base whose front is a strut: its own front geometry, and its kind',
      valueAt(liana.file.profile, 'config.suspensions.front.type') === 'SuspensionType_DoubleWishbone' &&
        JSON.stringify((valueAt(liana.file.profile, 'config.suspensions.front.hardpoints') as number[][])[4]) === '[0.1,0.18,0]' &&
        !liana.unmapped.some((u) => /\[FRONT\] TYPE=DWB hardpoints/.test(u.from)) &&
        valueAt(liana.file.profile, 'config.suspensions.rear.hardpoints') !== undefined,
    );
    check('wings on a base without any: folded into the body\'s lift and drag', near(valueAt(liana.file.profile, 'config.aero.drag'), 1.4 * 0.32 + 0.64 * 0.106, 1e-4), String(valueAt(liana.file.profile, 'config.aero.drag')));
    const r33 = acPhysicsPatch(dataDir, { base: 'nissan-r33-jgtc' });
    check("a base with a ride-height map: the body in the map's coefficients, flat grids", near(valueAt(r33.file.profile, 'config.aero.rhMap.cdA'), 1.4 * 0.32, 1e-5) && (valueAt(r33.file.profile, 'config.aero.rhMap.cl') as number[][]).every((row) => row.every((x) => x === 1)));
    check('a turbo on a base with one: its own boost law', valueAt(r33.file.profile, 'config.engine.turbo.maxBoost') === 0.8 && valueAt(r33.file.profile, 'turbo') === true);
    // A variant of the data folder: each file's text changed by its function
    const variant = (name: string, edits: Record<string, (text: string) => string>) => {
      const dir = join(tmp, `synthetic-${name}`, 'data');
      for (const [f, text] of Object.entries(INI)) write(join(dir, f), edits[f] ? edits[f](text) : text);
      return dir;
    };

    // No ers.ini on a hybrid base: no motor, no harvest, not only no HUD
    for (const model of ['f12026-car', 'lc-lmdh'] as const) {
      const e = acPhysicsPatch(dataDir, { base: model }).profile;
      const modes = Object.values(e.config.performanceModes);
      check(`no ers.ini on ${model}: no deploy, no harvest of any kind`, !e.hasErs && e.config.ers.ERS_MAX_DEPLOY === 0 && e.config.ers.maxHarvestW === 0 && e.config.ers.topGearLiftHarvestW === 0 && modes.every((x) => x.topGearClipHarvestW === 0 && x.partThrottleHarvestW === 0));
    }

    // The base's balance of performance and its differential are the base's, not the car's
    const lmdh = acPhysicsPatch(dataDir, { base: 'lc-lmdh' });
    const ownPeak = Math.max(...lmdh.profile.config.engine.powerCurve.map(([, kw]) => kw));
    const cap = lmdh.profile.config.engine.outputPowerCap!;
    check("the base's power cap lifted over the car's peak, the same at every speed", cap.curve.every(([, kw]) => kw >= 2 * ownPeak) && (cap.vsSpeedKmh ?? []).every(([, k]) => k === 1), `${JSON.stringify(cap.curve)} for ${ownPeak.toFixed(0)} kW`);
    const gt3 = acPhysicsPatch(dataDir, { base: 'amg-gt3' }).profile.config.engine.outputPowerCap!;
    check("... the GT3's too", gt3.curve.every(([, kw]) => kw >= 2 * ownPeak), JSON.stringify(gt3.curve));
    const ld = lmdh.profile.config.differential.settings;
    check("the LMDh's differential as AC's: one friction face, 45° ramps", ld.friction_faces === 1 && ld.power_ramp_deg === 45 && ld.coast_ramp_deg === 45 && ld.power === 0.4, JSON.stringify(ld));

    // Aero: wings alone, net lift, a wing of one value
    const wingsOnly = variant('wings', { 'aero.ini': (t) => t.slice(t.indexOf('[WING_1]')) });
    const m1Wings = acPhysicsPatch(wingsOnly, { base: 'bmw-m1-procar' }).profile.config.aero;
    check("wings alone: the body makes no lift or drag of the base's", m1Wings.front_lift === 0 && m1Wings.rear_lift === 0 && m1Wings.drag === 0 && m1Wings.wings[1].area === 0.64, `${m1Wings.front_lift} ${m1Wings.rear_lift} ${m1Wings.drag}`);
    const r33Wings = acPhysicsPatch(wingsOnly, { base: 'nissan-r33-jgtc' }).profile.config.aero.rhMap!;
    check('... nor the ride-height map\'s', r33Wings.clA === 0 && r33Wings.cdA === 0, `${r33Wings.clA} ${r33Wings.cdA}`);
    const lift = variant('lift', {
      'aero.ini': () =>
        '[WING_0]\nNAME=NOSE\nCHORD=1\nSPAN=1\nPOSITION=0,0,1.5\nLUT_AOA_CL=(-10=-0.3|10=-0.3)\nLUT_AOA_CD=(-10=0.1|10=0.1)\nANGLE=0\n' +
        '[WING_1]\nNAME=TAIL\nCHORD=1\nSPAN=1\nPOSITION=0,0,-1.5\nLUT_AOA_CL=(-10=-0.1|10=-0.1)\nLUT_AOA_CD=(-10=0.1|10=0.1)\nANGLE=0\n',
    });
    const r33Lift = acPhysicsPatch(lift, { base: 'nissan-r33-jgtc' }).profile.config.aero.rhMap!;
    const share = r33Lift.balance[0][0];
    check("net lift: the front's share of it, not half", r33Lift.clA < 0 && share > 0.6 && share < 1, `clA ${r33Lift.clA}, balance ${share}`);

    // An aero map (an extension's [MAP_n]): the one setup.ini picks, in a base's ride-height map, the body's
    // constant in it; on a base without a map, read at the static ride
    const mapDir = variant('aeromap', {
      'aero.ini': (t) =>
        t +
        '[MAP_0]\nNAME=Low\nMAP_CL_RH=MAP_CL.2Dlut\nCL_MULT=2\nCD_MULT=0.8\n' +
        '[MAP_1]\nNAME=High\nMAP_CL_RH=MAP_CL.2Dlut\nMAP_CD_RH=MAP_CD.2Dlut\nMAP_BALANCE_RH=MAP_BAL.2Dlut\nMAP_YAW_CL=YAW.lut\nCL_MULT=5\nCD_MULT=0.9\nBALANCE_OFFSET=0.02\nFRONT_FORCE_DELAY=0.04\n',
      'setup.ini': (t) => `${t}[AEROMAP]\nLUT=aero_map_setup.lut\nDEFAULT=1\n`,
    });
    write(join(mapDir, 'MAP_CL.2Dlut'), '\t0.02\t0.06\n0.03\t0.8\t1.0\n0.08\t0.9\t0.7\n');
    write(join(mapDir, 'MAP_CD.2Dlut'), '\t0.02\t0.06\n0.03\t1\t1\n0.08\t0.95\t0.9\n');
    write(join(mapDir, 'MAP_BAL.2Dlut'), '\t0.02\t0.06\n0.03\t0.40\t0.45\n0.08\t0.50\t0.55\n');
    write(join(mapDir, 'YAW.lut'), '-10|0.9\n0|1\n10|0.9\n');
    write(join(mapDir, 'aero_map_setup.lut'), 'Low|0\nHigh|1\n');
    const f1Map = acPhysicsPatch(mapDir, { base: 'f12026-car' });
    const rh = f1Map.profile.config.aero.rhMap!;
    const body = 1.4 * 0.1;
    check(
      "an aero map: the one setup.ini picks, its heights and tables, the body's constant in them",
      near(rh.clA, 5 + body, 1e-5) && JSON.stringify(rh.frontRh) === '[0.02,0.06]' && JSON.stringify(rh.rearRh) === '[0.03,0.08]' && near(rh.cl[1][1], (5 * 0.7 + body) / (5 + body), 1e-5) && near(rh.cdA, 0.9 + 1.4 * 0.32, 1e-5) && near(rh.cd[1][1], (0.9 * 0.9 + 1.4 * 0.32) / (0.9 + 1.4 * 0.32), 1e-5),
      `clA ${rh.clA}, cl ${JSON.stringify(rh.cl)}`,
    );
    const bodyFront = body * 0.45;
    check(
      "... its balance with BALANCE_OFFSET, its yaw table and its force delay",
      near(rh.balance[0][0], (5 * 0.8 * 0.42 + bodyFront) / (5 * 0.8 + body), 1e-5) && JSON.stringify(rh.yawCl) === '[[-10,0.9],[0,1],[10,0.9]]' && rh.frontDelayS === 0.04 && f1Map.mapped.some((x) => /MAP_1/.test(x.from)),
      `balance ${rh.balance[0][0]}`,
    );
    const m1Map = acPhysicsPatch(mapDir, { base: 'bmw-m1-procar' });
    const m1Aero = m1Map.profile.config.aero;
    check("... on a base without a ride-height map: its downforce at the static ride, said so", m1Aero.front_lift + m1Aero.rear_lift > 5 * 0.7 && m1Map.unmapped.some((u) => /MAP_1\]: its ride-height/.test(u.from)), `${m1Aero.front_lift} + ${m1Aero.rear_lift}`);

    // An extension's advanced brakes: the torque from the line pressure, pistons, discs and the pads' μ
    const advDir = variant('advbrakes', {
      'brakes.ini': () =>
        '[DATA]\nMAX_TORQUE=9999\nFRONT_SHARE=0.5\n[_EXTENSION]\nENABLE=1\nUSE_ADVANCED_SYSTEM=1\n[DATA2]\nMAX_PRESSURE_SUM=2000\nPRESSURE_THRESHOLD_REAR=500\nREDUCTION_RATIO_REAR=0.5\n' +
        '[FRONT]\nDISC_EFFECTIVE_RADIUS=0.15\nPISTON_DIAMETER_0=0.04\nPISTON_DIAMETER_1=0.04\n[REAR]\nDISC_EFFECTIVE_RADIUS=0.13\nPISTON_DIAMETER_0=0.035\nPISTON_DIAMETER_1=0.035\n' +
        '[TEMPS_FRONT]\nPERF_CURVE=(0=0.3|300=0.4|800=0.35)\n[TEMPS_REAR]\nPERF_CURVE=(0=0.3|300=0.4|800=0.35)\n',
    });
    const adv = acPhysicsPatch(advDir, { base: 'bmw-m1-procar' }).profile.config.brakes;
    const psi = 6894.757;
    const tf = 0.4 * 1000 * psi * 2 * ((Math.PI * 0.04 ** 2) / 4) * 0.15;
    const tr = 0.4 * (500 + 500 * 0.5) * psi * 2 * ((Math.PI * 0.035 ** 2) / 4) * 0.13;
    check(
      "advanced brakes: torque and bias from the pressure (the rear's held back), the pads' curve as a share of its best",
      near(adv.maxTorqueNm, tf + tr, 1e-5) && near(adv.front_bias, tf / (tf + tr), 1e-5) && near(Math.max(...adv.padMuCurve!.map(([, y]) => y)), 1, 1e-5),
      `${adv.maxTorqueNm.toFixed(0)} Nm, ${adv.front_bias.toFixed(3)} front`,
    );

    // A hybrid: its motor on a base with one (an F1 car's, the rules' ERS); on any other, the car's own drive
    const ersDir = variant('ers', {});
    write(join(ersDir, 'ers.ini'), '[KINETIC]\nTORQUE_CURVE=kers.lut\nCOAST_CURVE=kcoast.lut\nMAX_KJ_PER_LAP=4000\n[HEAT]\nCHARGE_K=0.01\n');
    write(join(ersDir, 'kers.lut'), '0|200\n6000|200\n12000|100\n');
    write(join(ersDir, 'kcoast.lut'), '0|100\n12000|50\n');
    const f1Ers = acPhysicsPatch(ersDir, { base: 'f12026-car' });
    const ersCfg = f1Ers.profile.config.ers;
    check(
      "ers.ini on a hybrid base: its motor's torque and power, its energy a lap, the MGU-H said not modelled",
      f1Ers.profile.hasErs && near(ersCfg.ERS_MAX_DEPLOY, (200 * 6000 * Math.PI) / 30, 1e-5) && near(ersCfg.maxHarvestW, (50 * 12000 * Math.PI) / 30, 1e-5) && ersCfg.deployPerLapJ === 4e6 && f1Ers.unmapped.some((u) => /ers\.ini \[HEAT\]/.test(u.from)),
      `${ersCfg.ERS_MAX_DEPLOY} W`,
    );
    const m1Eff = VEHICLE_MODELS['bmw-m1-procar'].simProfile!.config.gearbox.efficiency;
    const m1Boost = turboSteadyBoost({ maxBoost: 0.8, referenceRpm: 5000, gamma: 2, spoolUpS: 1, spoolRefRpm: 5000, spoolDownS: 1, displayMaxBoostBar: 1 }, 5000);
    // On a base without the F1 rules' ERS the car's own drive (`ElectricDriveData`): its motor beside the engine, not in
    // its curve, from one battery, in the modes its controllers make
    const iceOnly = (((330 * (1 + m1Boost)) / m1Eff) * 5000 * Math.PI) / 30 / 1000;
    const kersPeakW = lutPeakPowerW([[0, 200], [6000, 200], [12000, 100]]);
    const raceHybrid = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' });
    const raceEd = raceHybrid.profile.config.electricDrive;
    const raceOk = modSimProfile(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, raceHybrid.file, 'mod:test/race-hybrid');
    check(
      "... a race hybrid on a base without one: its own drive, its motor at the gearbox, its lap's ration, the engine's curve its own; it loads",
      near(lutAt(raceHybrid.profile.config.engine.powerCurve, 5000), iceOnly, 1e-5) &&
        raceEd?.deployPerLapJ === 4e6 &&
        raceEd.modes.length === 1 &&
        !raceEd.modes[0].engineChargeW &&
        near(raceHybrid.profile.config.ers.ERS_MAX_DEPLOY, kersPeakW, 1e-5) &&
        raceOk.ok,
      raceOk.ok ? JSON.stringify(raceEd?.modes) : raceOk.errors.join('; '),
    );
    write(join(ersDir, 'ers.ini'), '[KINETIC]\nTORQUE_CURVE=kers.lut\nMAX_KJ_PER_LAP=10000000000000\n');
    const roadHybrid = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' });
    const roadEd = roadHybrid.profile.config.electricDrive;
    check(
      "... a road hybrid's (no lap's ration): its motor beside the engine, a battery that never runs flat (no DISCHARGE_TIME), its one mode holding the charge from the engine at the motor's peak",
      near(lutAt(roadHybrid.profile.config.engine.powerCurve, 5000), iceOnly, 1e-5) &&
        roadEd?.deployPerLapJ === undefined &&
        roadHybrid.profile.config.ers.ERS_MAX_CHARGE >= 1e11 &&
        roadEd!.modes[0].engineChargeW === Math.round(kersPeakW) &&
        JSON.stringify(roadEd!.modes[0].crank) === JSON.stringify([{ input: 'throttle', combine: 'add', lut: [[0, 0], [1, 1]], min: 0, max: 1 }]),
      JSON.stringify(roadEd),
    );
    {
      const noDrive = structuredClone(roadHybrid.profile);
      delete noDrive.config.electricDrive;
      const [withMotor, withoutMotor] = await Promise.all([driveCheck(roadHybrid.profile), driveCheck(noDrive)]);
      // Off the line the M1's grip holds it back either way, and both top out at the limiter: from 100 km/h the motor's
      // push shows, at half throttle. Flat out this car spins its rears from 100 km/h with or without the motor (slip
      // ratio 0.5), and the speed 3 s later says which one spun out less, not which one pushes harder
      const { F12026CarSim } = await import('../../src/lib/sim/f12026-car/F12026CarSim');
      const { createFlatTestTrack } = await import('../lib/flat-track');
      const rollOn = (profile: typeof roadHybrid.profile) => {
        const sim = new F12026CarSim(createFlatTestTrack(30_000, 3000), null, profile);
        sim.assistPreset = 'pro';
        sim.teleportToDistance(1000, 100 / 3.6);
        for (let t = 0; t < 3; t += 1 / 120) sim.step(1 / 120, { throttle: 0.5 });
        return sim.telemetry.speedKmh;
      };
      const [rollWith, rollWithout] = [rollOn(roadHybrid.profile), rollOn(noDrive)];
      check(
        '... and its motor drives: no slower from 0 to 100 km/h, quicker from 100 at half throttle than without it',
        withMotor.ok && withMotor.t100 <= withoutMotor.t100 && rollWith > rollWithout + 3,
        `0-100 ${withMotor.t100.toFixed(2)} s against ${withoutMotor.t100.toFixed(2)} s; 3 s from 100 km/h at half throttle: ${rollWith.toFixed(0)} against ${rollWithout.toFixed(0)} km/h`,
      );
    }
    // Its modes: one for each controller number, named by the HEADER, starting in DEFAULT_CONTROLLER's; a mode named for
    // spending the battery gets no charge from the engine; an input the game reads as 0 read as 0 (its table at 0), said
    // so; FILTER the game's step gain, (1 − FILTER) × 4/3 a 3 ms step, as a time constant; no limits, not held
    write(join(ersDir, 'ers.ini'), '[KINETIC]\nTORQUE_CURVE=kers.lut\nMAX_KJ_PER_LAP=10000000000000\nDEFAULT_CONTROLLER=1\n');
    write(join(ersDir, 'ctrl_ers_0.ini'), '[HEADER]\nNAME=Sport Hybrid\n[CONTROLLER_0]\nCOMBINATOR=ADD\nINPUT=GAS\nLUT=(0=0|0.5=0|1=0.8)\nFILTER=0.96\nUP_LIMIT=1\nDOWN_LIMIT=0\n[CONTROLLER_1]\nCOMBINATOR=MULT\nINPUT=WATER_TEMP\nLUT=(0=1|100=1)\n');
    write(join(ersDir, 'ctrl_ers_1.ini'), '[HEADER]\nNAME=Hot Lap\n[CONTROLLER_0]\nCOMBINATOR=ADD\nINPUT=GAS\nLUT=(0=0|1=1)\n[CONTROLLER_1]\nCOMBINATOR=MULT\nINPUT=GEAR\nLUT=(0=0|1=0.5|3=1)\nUP_LIMIT=1\nDOWN_LIMIT=0\n');
    write(join(ersDir, 'ctrl_ers_2.ini'), '[HEADER]\nNAME=Hot Lap\n[CONTROLLER_0]\nCOMBINATOR=ADD\nINPUT=GAS\nLUT=(0=0|1=1)\n');
    const moded = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' });
    const modedEd = moded.profile.config.electricDrive;
    check(
      "... its modes from its controllers: named (a name twice told apart), the start DEFAULT_CONTROLLER's, Hot Lap spending the battery, an input the game reads as 0 its table at 0, FILTER the game's step gain, no limits not held",
      modedEd?.modes.map((x) => x.name).join('|') === 'Sport Hybrid|Hot Lap|Hot Lap 2' &&
        modedEd.defaultMode === 1 &&
        (modedEd.modes[0].engineChargeW ?? 0) > 0 &&
        !modedEd.modes[1].engineChargeW &&
        modedEd.modes[0].crank?.length === 2 &&
        near(modedEd.modes[0].crank[0].filterS, -0.003 / Math.log(1 - (1 - 0.96) * (4 / 3)), 1e-3) &&
        modedEd.modes[0].crank[1].input === 'none' &&
        modedEd.modes[0].crank[1].min < -1e5 &&
        modedEd.modes[0].crank[1].max > 1e5 &&
        modedEd.modes[1].crank?.[1]?.input === 'gear' &&
        modedEd.modes[1].crank[1].combine === 'mult' &&
        moded.unmapped.some((u) => /ctrl_ers_0\.ini/.test(u.from) && /WATER_TEMP/.test(u.why) && /as 0/.test(u.why)),
      JSON.stringify(modedEd?.modes.map((x) => [x.name, x.engineChargeW, x.crank?.length])),
    );
    rmSync(join(ersDir, 'ctrl_ers_0.ini'));
    rmSync(join(ersDir, 'ctrl_ers_1.ini'));
    rmSync(join(ersDir, 'ctrl_ers_2.ini'));
    // An electric car made the game's way (a Tesla's): an engine table of 0 and its motor in ers.ini [KINETIC]. Its motor
    // drives it alone (no engine runs), its torque in the engine's table for its rev range (no boost on it)
    const evDir = variant('ev', { 'power.lut': () => '0|0\n1000|0\n8500|0\n' });
    write(join(evDir, 'ers.ini'), '[KINETIC]\nTORQUE_CURVE=kers.lut\nMAX_KJ_PER_LAP=10000000000000\n');
    write(join(evDir, 'kers.lut'), '0|200\n6000|200\n12000|100\n');
    const ev = acPhysicsPatch(evDir, { base: 'bmw-m1-procar' });
    const evCheck = await driveCheck(ev.profile);
    check(
      "an electric car (an engine table of 0, its motor in ers.ini [KINETIC]): driven by its motor alone, said so; it drives",
      near(lutAt(ev.profile.config.engine.powerCurve, 5000), ((200 / m1Eff) * 5000 * Math.PI) / 30 / 1000, 1e-5) &&
        ev.profile.config.electricDrive?.electricOnly === true &&
        !ev.profile.config.electricDrive.modes[0].engineChargeW &&
        ev.mapped.some((x) => /an electric car/.test(x.from)) &&
        !ev.warnings.some((w) => /base model's engine/.test(w)) &&
        evCheck.ok,
      `${lutAt(ev.profile.config.engine.powerCurve, 5000).toFixed(1)} kW at 5000 rpm; 0-100 ${evCheck.t100.toFixed(2)} s; ${ev.warnings.join(' ')} ${evCheck.problems.join(' ')}`,
    );
    // The AI's plan of the car: the motors' power with the engine's, a race hybrid's too (it deploys them flat out until
    // its lap's ration is spent; a plan short of them has it lift on the straights), and an electric car's its motor's
    const planW = (profile: typeof ev.profile) => profile.speedProfile!.maxDrivePowerW;
    const iceOnlyPlan = planW(acPhysicsPatch(dataDir, { base: 'bmw-m1-procar' }).profile);
    check(
      "... the AI's plan: the motor's power with the engine's, a race hybrid's too; an electric car's its motor's",
      planW(raceHybrid.profile) > iceOnlyPlan + 50_000 && planW(roadHybrid.profile) > iceOnlyPlan + 50_000 && planW(ev.profile) > 100_000 && planW(ev.profile) <= kersPeakW + 1,
      `${(iceOnlyPlan / 1000).toFixed(0)} kW the engine alone, ${(planW(raceHybrid.profile) / 1000).toFixed(0)} kW the race hybrid, ${(planW(ev.profile) / 1000).toFixed(0)} kW the electric car (its motor's peak ${(kersPeakW / 1000).toFixed(0)} kW)`,
    );
    // A KERS that only pulls back at the limiter (mods' rev limiter trick) is no motor: no drive, said why
    write(join(ersDir, 'kers.lut'), '6500|0\n7000|-7520\n7200|0\n');
    write(join(ersDir, 'ers.ini'), '[KINETIC]\nTORQUE_CURVE=kers.lut\nMAX_KJ_PER_LAP=30000000\nHAS_BUTTON_OVERRIDE=1\n');
    const limiterKers = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' });
    check(
      "... a KERS that only pulls back (a mod's limiter trick): no motor, no drive of its own, said why",
      near(lutAt(limiterKers.profile.config.engine.powerCurve, 5000), iceOnly, 1e-5) &&
        lutAt(limiterKers.profile.config.engine.powerCurve, 7000) > 0 &&
        limiterKers.profile.config.electricDrive === undefined &&
        limiterKers.unmapped.some((u) => /limiter/.test(u.why)),
    );
    const f1Limiter = acPhysicsPatch(ersDir, { base: 'f12026-car' });
    check("... and on a hybrid base: its motor kept", f1Limiter.unmapped.some((u) => /ers\.ini \[KINETIC\]/.test(u.from) && /limiter/.test(u.why)));
    write(join(ersDir, 'kers.lut'), '0|200\n6000|200\n12000|100\n');

    // A hybrid's electric front axle (an extension's [FRONT_MOTORS]: the front wheels' rpm → Nm on the axle)
    write(join(ersDir, 'front.lut'), '0|1500\n1838|993\n2029|0\n');
    const frontIni = (kj: string) => `[KINETIC]\nTORQUE_CURVE=kers.lut\nMAX_KJ_PER_LAP=${kj}\n[FRONT_MOTORS]\nTORQUE_CURVE=front.lut\nFRONT_TORQUE_VECTORING_BIAS=0.6\n`;
    write(join(ersDir, 'ers.ini'), frontIni('10000000000000'));
    const eAxle = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' });
    const eAxleOk = modSimProfile(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, eAxle.file, 'mod:test/e-axle');
    check(
      "a road hybrid's front motors: the simulation's electric axle, its table as the data's, in the drive's mode; its torque vectoring",
      JSON.stringify(eAxle.profile.config.eAxle?.torqueLut) === JSON.stringify([[0, 1500], [1838, 993], [2029, 0]]) &&
        !!eAxle.profile.config.electricDrive?.modes[0].axle &&
        eAxle.profile.config.eAxle?.vectoring === 0.6 &&
        !eAxle.unmapped.some((u) => /VECTORING/.test(u.from)) &&
        eAxleOk.ok,
      eAxleOk.ok ? '' : eAxleOk.errors.join('; '),
    );
    const [withAxle, withoutAxle] = await Promise.all([driveCheck(eAxle.profile), driveCheck(roadHybrid.profile)]);
    check('... and it drives the front wheels: quicker from 0 to 100 km/h', withAxle.t100 < withoutAxle.t100 - 0.05, `${withAxle.t100.toFixed(2)} s against ${withoutAxle.t100.toFixed(2)} s`);
    {
      // Its torque vectoring by load, in a steady corner under power: each wheel's share 0.5 + 0.6 × (its share of the
      // axle's load − 0.5), the loaded outside wheel's the larger, turning the car in
      const { F12026CarSim } = await import('../../src/lib/sim/f12026-car/F12026CarSim');
      const { createFlatTestTrack } = await import('../lib/flat-track');
      const corner = (vectoring: number) => {
        const profile = structuredClone(eAxle.profile);
        profile.config.eAxle!.vectoring = vectoring;
        const sim = new F12026CarSim(createFlatTestTrack(30_000, 3000), null, profile);
        sim.assistPreset = 'pro';
        sim.teleportToDistance(1000, 60 / 3.6);
        let yaw = 0;
        let left = 0;
        let byLoad = 0;
        let n = 0;
        for (let t = 0; t < 3; t += 1 / 120) {
          const [lf, rf] = [sim.vehicle.wheels[0].fz, sim.vehicle.wheels[1].fz];
          sim.step(1 / 120, { throttle: 0.3, steerRight: 0.12 });
          if (t > 1.5) {
            yaw += Math.abs(sim.vehicle.angularVelocity.y);
            left += sim.vehicle.eAxleLeftShare;
            byLoad += 0.5 + vectoring * (lf / (lf + rf) - 0.5);
            n++;
          }
        }
        return { yaw: yaw / n, left: left / n, byLoad: byLoad / n };
      };
      const [on, off] = [corner(0.6), corner(0)];
      check(
        "... its torque vectoring by load: turning right under power the left (outside, loaded) wheel's share the larger, as its load gives it, the car turning in more",
        on.left > 0.55 && Math.abs(on.left - on.byLoad) < 0.02 && off.left === 0.5 && on.yaw > off.yaw,
        `left share ${on.left.toFixed(3)} (${on.byLoad.toFixed(3)} by its load), ${on.yaw.toFixed(3)} rad/s of yaw against ${off.yaw.toFixed(3)} without`,
      );
    }
    // Its battery kept as the game keeps it, where its motors have DISCHARGE_TIMEs: a share of full, each motor's time
    // to empty it at full delivery, CHARGE_K × 0.001 a joule at the game's start recovery (0.5), its rear brake correction,
    // the MGU-H's boost on a turbo engine, the push button; its size for the HUD each motor's seconds at its peak (the mean)
    write(
      join(ersDir, 'ers.ini'),
      frontIni('10000000000000').replace('[KINETIC]\n', '[KINETIC]\nCHARGE_K=0.0003\nDISCHARGE_TIME=1000\nBRAKE_REAR_CORRECTION=20\nHAS_BUTTON_OVERRIDE=1\n') + 'DISCHARGE_TIME=1000\n[HEAT]\nCHARGE_K=0.002\nTORQUE_PERC=0\n',
    );
    const eBattery = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' });
    const eBatteryOk = modSimProfile(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, eBattery.file, 'mod:test/e-axle-battery');
    const frontPeakW = lutPeakPowerW([[0, 1500], [1838, 993], [2029, 0]]);
    const batteryJ = (kersPeakW + frontPeakW) / 2;
    const acct = eBattery.profile.config.electricDrive?.accounting;
    check(
      "... its DISCHARGE_TIMEs: the battery kept as the game keeps it (1 s each, CHARGE_K × 0.001, recovery 0.5, the rear correction, the boost's charge, the button; no charge from the engine but the game's); its size for the HUD the mean of their seconds at peak; it loads",
      near(eBattery.profile.config.ers.ERS_MAX_CHARGE, batteryJ, 1e-5) &&
        acct?.crankDischargeS === 1 &&
        acct.axleDischargeS === 1 &&
        near(acct.chargePerJ, 3e-7, 1e-9) &&
        acct.recovery === 0.5 &&
        acct.brakeRearCorrectionNm === 20 &&
        acct.heatChargePerS === 0.002 &&
        acct.buttonOverride === true &&
        eBattery.profile.config.electricDrive!.modes.every((md) => !md.engineChargeW) &&
        !eBattery.unmapped.some((u) => /CHARGE_K/.test(u.from)) &&
        eBatteryOk.ok,
      eBatteryOk.ok ? JSON.stringify(acct) : eBatteryOk.errors.join('; '),
    );
    // In the simulation, against the game's closed forms: full delivery empties the battery in its DISCHARGE_TIME at any
    // speed, two motors in their rates' sum, a share past 1 held to 1; empty, the motors stop; a lap's ration stops them;
    // braking and the overrun fill it at about CHARGE_K × 0.001 × recovery a joule of half the brakes' work and the
    // overrun's; full, its coast drag is gone; at part throttle in a mode that holds the charge the engine fills it
    {
      const { F12026CarSim } = await import('../../src/lib/sim/f12026-car/F12026CarSim');
      const { createFlatTestTrack } = await import('../lib/flat-track');
      const pad = createFlatTestTrack(30_000, 3000);
      const DT = 1 / 120;
      type Profile = typeof eBattery.profile;
      const kept = (edit: (p: Profile) => void): Profile => {
        const p = structuredClone(eBattery.profile);
        for (const md of p.config.electricDrive!.modes) delete md.engineChargeW;
        p.config.electricDrive!.accounting!.chargePerJ = 0;
        delete p.config.electricDrive!.accounting!.heatChargePerS;
        edit(p);
        return p;
      };
      const soc = (sim: InstanceType<typeof F12026CarSim>, p: Profile) => sim.vehicle.ersEnergyJ / p.config.ers.ERS_MAX_CHARGE;
      const motorNm = (sim: InstanceType<typeof F12026CarSim>) => (sim.vehicle as unknown as { mgukTorque: number }).mgukTorque;
      // From a speed, flat out in the gear it is in (a manual box: no shift's gap), `s` seconds
      const flatOut = (p: Profile, kmh: number, s: number, start = 1) => {
        const sim = new F12026CarSim(pad, null, p);
        sim.assistPreset = 'pro';
        sim.autoGearbox = false;
        sim.teleportToDistance(1000, kmh / 3.6);
        sim.vehicle.ersEnergyJ = start * p.config.ers.ERS_MAX_CHARGE;
        const s0 = soc(sim, p);
        for (let t = 0; t < s; t += DT) sim.step(DT, { throttle: 1 });
        return { sim, drop: s0 - soc(sim, p) };
      };
      // The motor at the gearbox alone, 4 s to empty, its controller asking 2 (held to 1): a quarter in a second, at two speeds
      write(join(ersDir, 'ctrl_ers_0.ini'), '[HEADER]\nNAME=Two\n[CONTROLLER_0]\nCOMBINATOR=ADD\nINPUT=GAS\nLUT=(0=0|1=2)\nUP_LIMIT=0\nDOWN_LIMIT=0\n');
      const twoAsked = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' }).profile.config.electricDrive!.modes[0].crank!;
      rmSync(join(ersDir, 'ctrl_ers_0.ini'));
      const crankOnly = kept((p) => {
        delete p.config.eAxle;
        delete p.config.electricDrive!.accounting!.axleDischargeS;
        for (const md of p.config.electricDrive!.modes) {
          delete md.axle;
          md.crank = twoAsked;
        }
        p.config.electricDrive!.accounting!.crankDischargeS = 4;
      });
      const [slow, fast] = [flatOut(crankOnly, 60, 1), flatOut(crankOnly, 100, 1)];
      check(
        "... in the simulation: full delivery empties the battery in its DISCHARGE_TIME at any speed (a quarter of 4 s in a second), a share asked past 1 held to 1",
        near(slow.drop, 0.25, 0.01) && near(fast.drop, 0.25, 0.01),
        `${slow.drop.toFixed(4)} at 60 km/h, ${fast.drop.toFixed(4)} at 100 km/h`,
      );
      const both = kept((p) => {
        p.config.electricDrive!.accounting!.crankDischargeS = 4;
        p.config.electricDrive!.accounting!.axleDischargeS = 4;
      });
      const pair = flatOut(both, 60, 1);
      check(
        '... two motors at full delivery: the sum of their rates (half of the battery in a second, 4 s each)',
        near(pair.drop, 0.5, 0.01),
        `${pair.drop.toFixed(4)}`,
      );
      // The push button (HAS_BUTTON_OVERRIDE): held, full delivery from a controller that gives none, the driver's only
      // (the autopilot leaves it alone)
      const quiet = kept((p) => {
        delete p.config.eAxle;
        delete p.config.electricDrive!.accounting!.axleDischargeS;
        p.config.electricDrive!.accounting!.crankDischargeS = 4;
        for (const md of p.config.electricDrive!.modes) {
          delete md.axle;
          md.crank = [{ input: 'none', combine: 'add', lut: [[0, 0], [1, 0]], min: -1e6, max: 1e6 }];
        }
      });
      const buttoned = (autopilot: boolean) => {
        const sim = new F12026CarSim(pad, null, quiet);
        sim.assistPreset = 'pro';
        sim.autoGearbox = false;
        sim.aiAutopilot = autopilot;
        sim.teleportToDistance(1000, 60 / 3.6);
        for (let t = 0; t < 1; t += DT) sim.step(DT, { throttle: 1, manualOverride: true });
        return 1 - soc(sim, quiet);
      };
      const [held, byAi] = [buttoned(false), buttoned(true)];
      check("... the push button held: full delivery from a controller that gives none; not the autopilot's", near(held, 0.25, 0.01) && byAi < 1e-9, `${held.toFixed(4)} held, ${byAi.toFixed(4)} on the autopilot`);
      // The motor at the gearbox stops at the limiter and in neutral (draining nothing there)
      const limited = (() => {
        const sim = new F12026CarSim(pad, null, crankOnly);
        sim.assistPreset = 'pro';
        sim.autoGearbox = false;
        sim.teleportToDistance(1000, 60 / 3.6);
        for (let t = 0; t < 6; t += DT) sim.step(DT, { throttle: 1 });
        const s0 = soc(sim, crankOnly);
        const rpm0 = sim.vehicle.telemetry.rpm;
        for (let t = 0; t < 1; t += DT) sim.step(DT, { throttle: 1 });
        return { drop: s0 - soc(sim, crankOnly), rpm: rpm0, redline: crankOnly.config.gearbox.gears.redline_rpm };
      })();
      const neutral = (() => {
        const sim = new F12026CarSim(pad, null, crankOnly);
        sim.assistPreset = 'pro';
        sim.autoGearbox = false;
        sim.teleportToDistance(1000, 60 / 3.6);
        sim.step(DT, { neutral: true });
        const s0 = soc(sim, crankOnly);
        for (let t = 0; t < 1; t += DT) sim.step(DT, { throttle: 1 });
        return { drop: s0 - soc(sim, crankOnly), gear: sim.vehicle.gear, nm: motorNm(sim) };
      })();
      check(
        '... the motor at the gearbox stops on the limiter and in neutral, drawing nothing there',
        limited.rpm > 0.97 * limited.redline && limited.drop < 0.2 && neutral.gear === 0 && neutral.drop < 1e-9 && neutral.nm <= 0,
        `on the limiter (${limited.rpm.toFixed(0)} of ${limited.redline} rpm) ${limited.drop.toFixed(4)} a second; in neutral (gear ${neutral.gear}) ${neutral.drop.toFixed(4)}, ${neutral.nm.toFixed(0)} Nm`,
      );
      const empty = flatOut(both, 70, 1, 0.1);
      check(
        '... run flat: the motors stop',
        soc(empty.sim, both) < 1e-6 && empty.sim.vehicle.eAxleTorqueNm === 0 && motorNm(empty.sim) <= 0,
        `${soc(empty.sim, both)} left, ${empty.sim.vehicle.eAxleTorqueNm.toFixed(0)} Nm on the front axle, ${motorNm(empty.sim).toFixed(0)} Nm at the gearbox`,
      );
      const rationed = kept((p) => {
        p.config.electricDrive!.deployPerLapJ = 50_000;
        p.config.electricDrive!.accounting!.crankDischargeS = 40;
        p.config.electricDrive!.accounting!.axleDischargeS = 40;
      });
      const ration = flatOut(rationed, 70, 3);
      const rationWh = ration.sim.vehicle.lapDeployJ;
      check(
        "... a lap's ration (MAX_KJ_PER_LAP) spent: the motors stop, the battery keeps the rest",
        rationWh >= 50_000 && rationWh < 52_000 && ration.drop < 0.06 && ration.sim.vehicle.eAxleTorqueNm === 0,
        `${(rationWh / 1000).toFixed(1)} kJ delivered, ${(ration.drop * 100).toFixed(1)} % of the battery`,
      );
      // Braking at half the pedal from 150 km/h in the gear it is in, the battery at half: its gain against the car's
      // kinetic energy lost × CHARGE_K × 0.001 × recovery; half the brakes' work counts (and the overrun adds a little)
      const charging = kept((p) => {
        p.config.electricDrive!.accounting!.chargePerJ = 3e-7;
      });
      const brakeRun = (p: Profile, start: number) => {
        const sim = new F12026CarSim(pad, null, p);
        sim.assistPreset = 'pro';
        sim.autoGearbox = false;
        sim.teleportToDistance(1000, 150 / 3.6);
        sim.vehicle.ersEnergyJ = start * p.config.ers.ERS_MAX_CHARGE;
        const v0 = sim.vehicle.speedMs;
        const s0 = soc(sim, p);
        for (let t = 0; t < 1.5; t += DT) sim.step(DT, { brake: 0.5 });
        const keLost = 0.5 * sim.vehicle.totalMassKg * (v0 * v0 - sim.vehicle.speedMs ** 2);
        return { gain: soc(sim, p) - s0, keLost, kmh: sim.telemetry.speedKmh };
      };
      const braked = brakeRun(charging, 0.5);
      const share = braked.gain / (braked.keLost * 3e-7 * 0.5);
      check(
        "... braking fills it at CHARGE_K × 0.001 × recovery a joule of half the brakes' work and the overrun's",
        share > 0.35 && share < 0.8,
        `${(braked.gain * 100).toFixed(2)} % for ${(braked.keLost / 1000).toFixed(0)} kJ of the car's energy: ${share.toFixed(2)} of it counted`,
      );
      // Coasting in gear: the coast drag slows it short of full, not at full
      const coasted = (start: number) => {
        const p = kept((q) => {
          q.config.ers.coastLut = [[0, 300], [12000, 300]];
        });
        const sim = new F12026CarSim(pad, null, p);
        sim.assistPreset = 'pro';
        sim.autoGearbox = false;
        sim.teleportToDistance(1000, 120 / 3.6);
        sim.vehicle.ersEnergyJ = start * p.config.ers.ERS_MAX_CHARGE;
        for (let t = 0; t < 1; t += DT) sim.step(DT, {});
        return sim.telemetry.speedKmh;
      };
      const [coastHalf, coastFull] = [coasted(0.5), coasted(1)];
      check('... short of full its coast drag brakes the engine, full it lets go', coastHalf < coastFull - 0.5, `${coastHalf.toFixed(1)} km/h against ${coastFull.toFixed(1)} km/h full after 1 s off the throttle`);
      // Part throttle at speed, the battery at half (under the hold charge): the engine charges it, making up the load
      const cruise = (profile: Profile) => {
        const sim = new F12026CarSim(pad, null, profile);
        sim.assistPreset = 'pro';
        sim.teleportToDistance(1000, 90 / 3.6);
        sim.vehicle.ersEnergyJ = 0.5 * profile.config.ers.ERS_MAX_CHARGE;
        for (let t = 0; t < 2; t += DT) sim.step(DT, { throttle: 0.3 });
        return { soc: sim.vehicle.ersEnergyJ / profile.config.ers.ERS_MAX_CHARGE, kmh: sim.telemetry.speedKmh };
      };
      // (a mod's own: the importer gives a battery kept as the game keeps it none)
      const holding = structuredClone(eBattery.profile);
      for (const md of holding.config.electricDrive!.modes) md.engineChargeW = Math.round(holding.config.ers.ERS_MAX_DEPLOY);
      const charged = cruise(holding);
      const noCharge = cruise(eBattery.profile);
      check(
        "... at part throttle in a mode that holds the charge (a mod's engineChargeW), the engine fills it, making up the load",
        charged.soc > 0.55 && charged.soc > noCharge.soc + 0.05,
        `${(charged.soc * 100).toFixed(1)} % after 2 s from 50 %, ${charged.kmh.toFixed(1)} km/h; ${(noCharge.soc * 100).toFixed(1)} % spending it (${noCharge.kmh.toFixed(1)} km/h)`,
      );
    }
    // A race hybrid's front motors: carried, on the battery's lap ration
    write(join(ersDir, 'ers.ini'), frontIni('4000'));
    const raceFront = acPhysicsPatch(ersDir, { base: 'bmw-m1-procar' });
    check("... a race hybrid's front motors: carried, on its lap's ration", !!raceFront.profile.config.eAxle && raceFront.profile.config.electricDrive?.deployPerLapJ === 4e6);
    // A car converted before the shared battery (its electric axle's own, `eAxle.battery`) still loads
    const legacy = structuredClone(eAxle.file);
    const legacyCfg = (legacy.profile as { config: Record<string, unknown> }).config;
    delete legacyCfg.electricDrive;
    legacyCfg.eAxle = { torqueLut: [[0, 1500], [1838, 993], [2029, 0]], battery: { dischargeS: 80, engineChargeW: 100000 } };
    const legacyOk = modSimProfile(VEHICLE_MODELS['bmw-m1-procar'].simProfile!, legacy, 'mod:test/legacy-axle');
    check("... one converted before the shared battery (the electric axle's own) still loads", legacyOk.ok, legacyOk.ok ? '' : legacyOk.errors.join('; '));
    // A KERS (kers.ini [KERS], the game's 2009–2013 F1 cars' and the LaFerrari's): on any base, its motor at the crank;
    // with no CONTROLLER the push button's alone (the AI's too), from VERSION 3 a lap's ration; with one, its delivery
    // cut on the brakes; charged by braking only, CHARGE_K ÷ (MAX_TORQUE × BRAKE_LEVEL) a joule of half the brakes' work
    {
      const kersDir = variant('kers', {});
      write(join(kersDir, 'kers.lut'), '0|77\n6000|77\n18000|18\n18001|0\n');
      const kersIni = (version: number, controller: string) =>
        `[HEADER]\nVERSION=${version}\n[KERS]\nBRAKE_LEVEL=0.5\nCHARGE_K=0.0019\nTORQUE_CURVE=kers.lut\nDISCHARGE_TIME=6600\nCONTROLLER=${controller}\nATTACH=ENGINE\nNEGATIVE_INPUT_CHARGE_K=3\nHAS_BUTTON_OVERRIDE=1\nMAX_KJ_PER_LAP=400\n`;
      write(join(kersDir, 'kers.ini'), kersIni(3, ''));
      const buttonKers = acPhysicsPatch(kersDir, { base: 'f12026-car' });
      const bk = buttonKers.profile.config.electricDrive;
      const bkOk = modSimProfile(VEHICLE_MODELS['f12026-car'].simProfile!, buttonKers.file, 'mod:test/kers');
      check(
        "a KERS with no CONTROLLER on an F1 base: the push button's alone (the AI's too), its lap's ration, 6.6 s to empty, braking charging it at CHARGE_K ÷ (MAX_TORQUE × BRAKE_LEVEL); it loads",
        !!bk &&
          !buttonKers.profile.hasErs &&
          bk.deployPerLapJ === 400_000 &&
          bk.modes.length === 1 &&
          bk.modes[0].crank?.length === 1 &&
          bk.modes[0].crank[0].input === 'none' &&
          bk.accounting?.buttonOverride === true &&
          bk.accounting.aiButton === true &&
          bk.accounting.brakeChargeOnly === true &&
          bk.accounting.crankDischargeS === 6.6 &&
          near(bk.accounting.chargePerJ, 0.0019 / (2600 * 0.5), 1e-9) &&
          bkOk.ok,
        bkOk.ok ? JSON.stringify(bk?.accounting) : bkOk.errors.join('; '),
      );
      write(join(kersDir, 'controller_kers.ini'), '[HEADER]\nVERSION=1\n[CONTROLLER_0]\nINPUT=GAS\nCOMBINATOR=ADD\nLUT=(0=0|1=1)\nFILTER=0.96\nUP_LIMIT=1\nDOWN_LIMIT=0\n');
      write(join(kersDir, 'kers.ini'), kersIni(2, 'controller_kers.ini'));
      const ctrlKers = acPhysicsPatch(kersDir, { base: 'bmw-m1-procar' }).profile.config.electricDrive;
      const cut = ctrlKers?.modes[0].crank?.at(-1);
      check(
        "... with a CONTROLLER (VERSION 2): its delivery, none with the brake past 0.01; no button, no ration",
        ctrlKers?.modes[0].crank?.[0].input === 'throttle' && cut?.input === 'brake' && cut.combine === 'mult' && lutAt(cut.lut, 0.02) === 0 && lutAt(cut.lut, 0.005) === 1 && !ctrlKers.accounting?.buttonOverride && ctrlKers.deployPerLapJ === undefined,
        JSON.stringify(ctrlKers?.modes[0].crank?.map((x) => x.input)),
      );
      // On the F1 base with its battery empty and charging nothing, the car drives as it did with its KERS left out: the
      // base's F1 energy systems stay off it
      rmSync(join(kersDir, 'controller_kers.ini'));
      write(join(kersDir, 'kers.ini'), kersIni(3, ''));
      const { F12026CarSim } = await import('../../src/lib/sim/f12026-car/F12026CarSim');
      const { createFlatTestTrack } = await import('../lib/flat-track');
      const pad = createFlatTestTrack(30_000, 3000);
      const pinned = structuredClone(buttonKers.profile);
      pinned.config.electricDrive!.accounting!.chargePerJ = 0;
      rmSync(join(kersDir, 'kers.ini'));
      const without = acPhysicsPatch(kersDir, { base: 'f12026-car' }).profile;
      const trace = (profile: typeof pinned, empty: boolean) => {
        const sim = new F12026CarSim(pad, null, profile);
        sim.assistPreset = 'pro';
        sim.teleportToDistance(1000, 0);
        if (empty) sim.vehicle.ersEnergyJ = 0;
        const out: number[] = [];
        for (let t = 0; t < 9; t += 1 / 120) {
          sim.step(1 / 120, t < 5 ? { throttle: 1, manualOverride: true } : t < 7 ? { brake: 0.6 } : {});
          if (Math.round(t * 120) % 60 === 0) out.push(sim.telemetry.speedKmh, sim.sMeters);
        }
        return out;
      };
      const [a, b] = [trace(pinned, true), trace(without, false)];
      const worst = Math.max(...a.map((x, i) => Math.abs(x - b[i])));
      check("... on the F1 base, its battery empty and charging nothing: it drives as with its KERS left out (the base's F1 energy systems stay off it)", worst === 0, `worst difference ${worst}`);
      // Its button in the simulation: held, full delivery, 6.6 s to empty; braking fills it by the brakes' work
      const run = (inputs: { throttle?: number; brake?: number; manualOverride?: boolean }, kmh: number, s: number, start: number) => {
        const sim = new F12026CarSim(pad, null, buttonKers.profile);
        sim.assistPreset = 'pro';
        sim.autoGearbox = false;
        sim.teleportToDistance(1000, kmh / 3.6);
        const full = buttonKers.profile.config.ers.ERS_MAX_CHARGE;
        sim.vehicle.ersEnergyJ = start * full;
        for (let t = 0; t < s; t += 1 / 120) sim.step(1 / 120, inputs);
        return sim.vehicle.ersEnergyJ / full - start;
      };
      const [held, notHeld] = [run({ throttle: 1, manualOverride: true }, 80, 1, 1), run({ throttle: 1 }, 80, 1, 1)];
      check('... the push button held: full delivery, emptying it in its 6.6 s; not held, nothing', near(-held, 1 / 6.6, 0.01) && notHeld === 0, `${(-held).toFixed(4)} a second held (${(1 / 6.6).toFixed(4)}), ${notHeld} not`);
      // The pits, as the game has them: nothing from the battery with the pit limiter on, and full again at the crew's stop
      const pits = new F12026CarSim(pad, null, buttonKers.profile);
      pits.assistPreset = 'pro';
      pits.autoGearbox = false;
      pits.teleportToDistance(1000, 60 / 3.6);
      pits.speedLimiterMs = 80 / 3.6;
      const fullJ = buttonKers.profile.config.ers.ERS_MAX_CHARGE;
      pits.vehicle.ersEnergyJ = 0.5 * fullJ;
      for (let t = 0; t < 1; t += 1 / 120) pits.step(1 / 120, { throttle: 1, manualOverride: true });
      const limitedSoc = pits.vehicle.ersEnergyJ / fullJ;
      pits.rechargeInPits();
      const refilled = pits.vehicle.ersEnergyJ / fullJ;
      const f1 = new F12026CarSim(pad, null);
      f1.vehicle.ersEnergyJ = 0.5 * f1.vehicle.config.ers.ERS_MAX_CHARGE;
      f1.rechargeInPits();
      check(
        "... the pits: nothing from it with the pit limiter on, full again at the crew's stop (the F1 rules' battery isn't)",
        // (nothing drawn; engine overrun as the pit limiter closes the throttle may put a little back)
        limitedSoc >= 0.5 && limitedSoc < 0.505 && refilled === 1 && f1.vehicle.ersEnergyJ === 0.5 * f1.vehicle.config.ers.ERS_MAX_CHARGE,
        `${limitedSoc.toFixed(4)} after 1 s on the limiter with the button held, ${refilled} after the stop`,
      );
    }
    const oneValue = variant('one', { 'aero.ini': (t) => t.replace('LUT_AOA_CL=(-5=0|0=0.3|10=0.8|15=0.9)', 'LUT_AOA_CL=(0=0.5)') });
    const one = acPhysicsPatch(oneValue, { base: 'bmw-m1-procar' });
    check("a wing of one lift value: a constant in the body, not the base's wing left in its place", one.profile.config.aero.wings[1].area === 0 && near(one.profile.config.aero.rear_lift + one.profile.config.aero.front_lift, 1.4 * 0.1 + 0.64 * 0.5, 1e-4) && !one.unmapped.some((u) => /refused/.test(u.why)), one.unmapped.filter((u) => /refused/.test(u.why)).map((u) => u.why).join('; '));

    // Values the game's check passes that would break the simulation
    const edge = variant('edge', {
      'tyres.ini': (t) => t.replace(/FRICTION_LIMIT_ANGLE=8/g, 'FRICTION_LIMIT_ANGLE=50').replace(/PRESSURE_SPRING_GAIN=4000/g, 'PRESSURE_SPRING_GAIN=60000'),
      'engine.ini': (t) => t.replace('LAG_UP=0.997', 'LAG_UP=1.2').replace('LAG_DN=0.99', 'LAG_DN=1').replace('INERTIA=0.15', 'INERTIA=0').replace('LIMITER_HZ=30', 'LIMITER_HZ=0'),
      'drivetrain.ini': (t) => t.replace('INERTIA=0.02', 'INERTIA=0'),
      'power.lut': (t) => `${t}10000|900\n`,
    });
    const r33Edge = acPhysicsPatch(edge, { base: 'nissan-r33-jgtc' });
    const ec = r33Edge.profile.config;
    const md = ec.tyreCompounds[ec.compoundSlots.soft]!.modelData;
    const springs = ec.tyreCompounds[ec.compoundSlots.soft]!.pressureData.pressureSpringCurve;
    check('a friction angle of 50°: a peak slip ratio of at most 1, never below 0', md.slip_ratio_limit > 0 && md.slip_ratio_limit <= 1, String(md.slip_ratio_limit));
    check('a steep pressure gain: the radial rate never under a tenth of RATE', springs.every(([, k]) => k >= 28000), JSON.stringify(springs));
    check('a turbo lag of 1 or more: spool times above 0', ec.engine.turbo!.spoolUpS > 0 && ec.engine.turbo!.spoolDownS > 0, `${ec.engine.turbo!.spoolUpS} ${ec.engine.turbo!.spoolDownS}`);
    const r33Base = VEHICLE_MODELS['nissan-r33-jgtc'].simProfile!.config.engine;
    check("an engine inertia of 0: refused by the game's check, the base's kept", ec.engine.inertia === r33Base.inertia && r33Edge.unmapped.some((u) => /INERTIA/.test(u.from) && /must stay above 0/.test(u.why)));
    check("LIMITER_HZ 0: the base's limiter cut, said why", ec.engine.limiterCutS === r33Base.limiterCutS && r33Edge.unmapped.some((u) => /LIMITER_HZ/.test(u.from)));

    // An optional field of an optional object the base has without it: the game's check takes it as the object's own
    const refused = (x: { unmapped: { why: string }[] }) => x.unmapped.filter((u) => /refused by the game/.test(u.why)).map((u) => u.why);
    check(
      "a base's turbo short of throttleInBoostLaw takes the car's",
      r33.profile.config.engine.turbo!.throttleInBoostLaw === true && !refused(r33).length && modSimProfile(VEHICLE_MODELS['nissan-r33-jgtc'].simProfile!, r33.file, 'mod:test/r33').ok,
      refused(r33).join('; '),
    );
    // ...and nothing else: a field no turbo has, or one of the wrong kind, is refused as before
    const r33Turbo = (extra: Record<string, unknown>) => {
      const file = structuredClone(r33.file);
      Object.assign(valueAt(file.profile, 'config.engine.turbo') as Record<string, unknown>, extra);
      return modSimProfile(VEHICLE_MODELS['nissan-r33-jgtc'].simProfile!, file, 'mod:test/r33-bad');
    };
    const bogus = r33Turbo({ bogus: 1 });
    const notBool = r33Turbo({ throttleInBoostLaw: 'yes' });
    check(
      "a base's turbo refuses a field no turbo has, and a throttleInBoostLaw that isn't true or false",
      !bogus.ok && bogus.errors.some((e) => /turbo\.bogus: the base model has no such value/.test(e)) && !notBool.ok && notBool.errors.some((e) => /turbo\.throttleInBoostLaw: must be/.test(e)),
      `${bogus.ok ? 'bogus taken' : bogus.errors.join('; ')} | ${notBool.ok ? 'string taken' : notBool.errors.join('; ')}`,
    );
    const loadWear = acPhysicsPatch(variant('load-wear', { 'tyres.ini': (t) => `${t}[VIRTUALKM]\nUSE_LOAD=1\n` }), { base: 'liana' });
    const lianaSoft = loadWear.profile.config.tyreCompounds[loadWear.profile.config.compoundSlots.soft]!;
    check(
      "a base's tyre wear short of loadScaled takes the car's load wear",
      lianaSoft.wear?.loadScaled === true && !refused(loadWear).length && modSimProfile(VEHICLE_MODELS.liana.simProfile!, loadWear.file, 'mod:test/load-wear').ok,
      refused(loadWear).join('; '),
    );
    // A turbo's keys left out read as 0, as the game reads them; a reference of 0 is full boost at any speed; a gauge's
    // top under 0 is the full boost
    const bare = variant('bare-turbo', { 'engine.ini': (t) => t.replace('LAG_DN=0.99\n', '').replace('LAG_UP=0.997\n', '').replace('REFERENCE_RPM=5000', 'REFERENCE_RPM=0').replace('DISPLAY_MAX_BOOST=1', 'DISPLAY_MAX_BOOST=-1') });
    const bareP = acPhysicsPatch(bare, { base: 'bmw-m1-procar' });
    const bt = bareP.profile.config.engine.turbo;
    check(
      'a turbo without LAG_UP, LAG_DN, a REFERENCE_RPM of 0, a DISPLAY_MAX_BOOST under 0: spooled at once, full boost from 1 rpm, the gauge to full boost',
      !!bt && near(bt.spoolUpS, 1 / AC_PHYSICS_HZ, 1e-4) && near(bt.spoolDownS, 1 / AC_PHYSICS_HZ, 1e-4) && bt.referenceRpm === 1 && bt.spoolRefRpm === 1 && bt.displayMaxBoostBar === bt.maxBoost && near(turboSteadyBoost(bt, 1000), 0.8) && !refused(bareP).length,
      `${JSON.stringify(bt)} ${refused(bareP).join('; ')}`,
    );
    check('the limiter cut is one of its cycles', near(p.profile.config.engine.limiterCutS, 1 / 30));
    const plan = (dir: string) => acPhysicsPatch(dir, { base: 'nissan-r33-jgtc' }).profile.speedProfile!.maxDrivePowerW;
    check("the plan's power stops at the limiter", near(plan(edge), plan(dataDir), 1e-9), `${plan(edge)} vs ${plan(dataDir)}`);
    const v4 = variant('v4', { 'tyres.ini': (t) => t.replace('VERSION=10', 'VERSION=4').replace(/DY_REF=[\d.]+/g, 'DY0=1.5\nDY1=-0.05').replace(/DX_REF=[\d.]+/g, 'DX0=1.5\nDX1=-0.05') });
    const v4md = acPhysicsPatch(v4, { base: 'nissan-r33-jgtc' }).profile.config.tyreCompounds[ec.compoundSlots.soft]!;
    const v4Want = Math.tan((8 * Math.PI) / 180) / (1 - Math.tan((8 * Math.PI) / 180));
    // The rear's values: its own where it has them, else the front's
    check("an older tyre version: none of version 10's values left at the base's", [v4md.modelData, { ...v4md.modelData, ...v4md.rearOverride?.modelData }].every((x) => x.peakSlipLoadGain === 0 && x.peakSlipPressureGain === 0 && x.longStiffnessMult === 1 && x.brakeDxMod === 0 && near(x.slip_ratio_limit, v4Want, 1e-4)), String(v4md.modelData.slip_ratio_limit));

    const drive = await driveCheck(p.profile);
    check('it drives: no spin flat out, a plausible top speed, braking', drive.ok, `0–100 ${drive.t100.toFixed(2)} s, ${drive.topKmh.toFixed(0)} km/h, ${drive.brakeFromKmh}→0 in ${drive.brakeM.toFixed(0)} m (${drive.brakeG.toFixed(2)} g) ${drive.problems.join('; ')}`);
    const noBrakes = variant('nobrakes', { 'brakes.ini': (t) => t.replace('MAX_TORQUE=2600', 'MAX_TORQUE=1'), 'engine.ini': (t) => t.replace('TORQUE=100', 'TORQUE=0') });
    const coasting = await driveCheck(acPhysicsPatch(noBrakes, { base: 'bmw-m1-procar' }).profile);
    check("a car still moving when the braking ends fails, and isn't measured as stopped", !coasting.ok && !coasting.brakeStopped && coasting.problems.some((x) => /didn't stop/.test(x)) && Number.isNaN(coasting.brakeG), coasting.problems.join('; '));
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log("\n== Real cars' data onto their own models (REALISM_REF)");
  {
    // What the patch takes from a car's own data must be what the parity-checked config took from it, but for the values
    // its config notes it departs from (the third)
    const own: [string, VehicleModelId, string[]][] = [
      ['pddw_bmw_procar_m1', 'bmw-m1-procar', []],
      ['pfa_vw_scirocco_53b', 'vw-scirocco-gtx', []],
      // Its multi-link corners solved on their links, which the patch reads only roughly: the tracks at the tyres (the
      // data's are at the hubs, RIM_OFFSET outboard; the model's wheels stand at the tyres'), the coilovers' rates at their
      // own leverage, the ride height (and so the CG) they set and the dampers' top-out; the idle the engine's throttle
      // script holds (1100 rpm)
      ['a3dr_lambo_diablo_se30_jota', 'lamborghini-diablo-se30-jota', ['config.chassis.trackWidthFront', 'config.chassis.trackWidthRear', 'config.chassis.cgHeight', 'config.engine.idleRpm', 'config.suspensions.front.springs.wheel_rate', 'config.suspensions.rear.springs.wheel_rate', 'config.suspensions.front.droopTravel']],
      ['pfa_porsche_934t_rsr_rr', 'porsche-934-rsr', []],
      ['bm_bmw_m6_gt3', 'bmw-m6-gt3', []],
      ['mt_mtr_496r', 'mtr-496r', []],
      // Their yaw inertia from the car's own outer box (the configs' notes): the data's box is too small for it
      ['exzzeria_pagani_zonda_c12r', 'zonda-c12r', ['config.chassis.inertia.yaw']],
      ['ib13_ligier_jsp4', 'ligier-jsp4', ['config.chassis.inertia.yaw']],
      ['audi_r8_hit', 'audi-r8-hit', []],
      ['yzd_oreca_07_2022', 'oreca-07', []],
      ['yzd_vanwall_vandervell_680', 'vanwall-680', []],
      ['Yzd_Aston_Martin_V8_Vantage_GTE', 'aston-vantage-gte', []],
      ['yzd_porsche_911_rsr_gte_2018', 'porsche-911-rsr', []],
      // Its final drive is lengthened from the data's 14:48 to 11:35, for a top speed of 290 km/h instead of 269
      // (c8f0ce96d); verify-ferrari-488-gte compares the data's ratio with ours through 11:35
      ['yzd_ferrari_488_gte_evo', 'ferrari-488-gte', ['config.gearbox.finalDrive']],
      ['Yzd_Nissan_GTR_R35_GT1', 'nissan-gtr-gt1', []],
      // Its yaw inertia from the outer box (the data's box gave a dynamic index of 0.48), and the static ride from its
      // progressive springs, which the patch reads as a rocker's rising leverage: the CG 6 mm higher, the front droop
      // 9 mm shorter
      ['ib13_copa_montana', 'copa-montana', ['config.chassis.inertia.yaw', 'config.chassis.cgHeight', 'config.suspensions.front.droopTravel']],
      // Its live axle's HUB_MASS shared by the two rear wheels, where the patch puts it on each: the sprung loads, and so the
      // static ride, its CG height and front droop, follow
      ['pg_euronascar', 'euronascar', ['config.chassis.cgHeight', 'config.suspensions.front.droopTravel']],
      ['cim_2007_ferrari', 'f1-2007', []],
      // The data's progressive springs, which the patch reads as linear on a plain double wishbone (it reads them on a
      // COSMIC suspension alone): the config's wheel rates, the static ride they set, and so its CG height and front
      // droop, follow them
      ['vsf1_mclaren-mp413', 'mclaren-mp4-13', []],
      ['vsfr-formularenault35_2014_mdf', 'fr35-2014', []],
      ['etseibmotorsport_cat04', 'cat04', ['config.chassis.cgHeight', 'config.suspensions.front.springs.wheel_rate', 'config.suspensions.rear.springs.wheel_rate', 'config.suspensions.front.droopTravel']],
    ];
    const PATHS = [
      'config.chassis.totalMassKg', 'config.chassis.wheelbase', 'config.chassis.frontWeightFraction', 'config.chassis.trackWidthFront',
      'config.chassis.trackWidthRear', 'config.chassis.cgHeight', 'config.chassis.inertia.yaw', 'config.chassis.unsprungMassFront',
      'config.chassis.maxRoadWheelDeg', 'config.gearbox.finalDrive', 'config.gearbox.gears.redline_rpm', 'config.engine.idleRpm',
      'config.engine.inertia', 'config.suspensions.front.springs.wheel_rate', 'config.suspensions.rear.springs.wheel_rate',
      'config.suspensions.front.arb', 'config.suspensions.rear.arb', 'config.suspensions.front.droopTravel', 'config.brakes.maxTorqueNm',
    ];
    for (const [folder, model, departs] of own) {
      const dir = modDir(folder);
      if (!existsSync(dir)) {
        console.log(`SKIP  ${folder}: its data isn't on this machine`);
        continue;
      }
      const p = acPhysicsPatch(dir, { base: model });
      const base = VEHICLE_MODELS[model].simProfile!;
      const off = PATHS.filter((path) => !departs.includes(path) && !near(valueAt(p.file.profile, path), valueAt(base, path) as number, 2e-3));
      // The patch writes the ratios to 5 places; a config may keep the data's 6
      const patched = valueAt(p.file.profile, 'config.gearbox.ratios') as number[];
      const ratios = patched.length === base.config.gearbox.ratios.length && patched.every((r, i) => Math.abs(r - base.config.gearbox.ratios[i]) < 1e-5);
      // At the data's own points, where both curves are exact (a config may add points between them)
      const curve = p.profile.config.engine.powerCurve.filter(([rpm]) => rpm > 0 && rpm <= base.config.gearbox.gears.redline_rpm);
      // (A point with no power in both, as the CAT04's at 500 rpm, is a match)
      const worst = Math.max(...curve.map(([rpm, kw]) => {
        const want = lutAt(base.config.engine.powerCurve, rpm);
        return want === 0 ? (kw === 0 ? 0 : Infinity) : Math.abs(kw / want - 1);
      }));
      check(`${model} from its own data: ${PATHS.length - departs.length} values, the gears and the power curve as its config's`, !off.length && ratios && worst < 5e-3, off.map((path) => `${path} ${valueAt(p.file.profile, path)} vs ${valueAt(base, path)}`).join('; ') + ` power ±${(worst * 100).toFixed(2)} %`);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------
  console.log('\n== The automatic preset on real cars, against their presets (AC_CARS_DIR)');
  {
    const root = process.env.AC_CARS_DIR;
    if (!root || !existsSync(root) || !uv) console.log(`SKIP  ${!uv ? 'uv is not on this machine' : 'AC_CARS_DIR names no folder of Assetto Corsa cars'}`);
    else {
      for (const folder of readdirSync(root).sort()) {
        const d = detect(join(root, folder));
        const det = d?.detected as Record<string, unknown> | undefined;
        const preset = d?.preset as { paint: string[]; windscreen: string[]; tyreMaterials: string[]; tyrePrefix: string | null; paintByTable: string[] } | undefined;
        if (!det || !preset) {
          console.log(`SKIP  ${folder}: ${!d ? 'not read' : 'no preset of its own to compare with'}`);
          continue;
        }
        const paints = [...preset.paint, ...preset.paintByTable];
        const tyres = det.tyreMaterials as string[];
        const tyreOk = preset.tyreMaterials.length ? tyres.every((t) => preset.tyreMaterials.includes(t)) : (det.tyreNodes as string[]).every((n) => n.startsWith(preset.tyrePrefix ?? '\0'));
        check(`${folder}: the preset's paint, tyres and windscreen`, paints.includes(det.paint as string) && tyreOk && preset.windscreen.includes(det.windscreen as string), `paint ${det.paint}, tyres ${tyres.join('+')}, glass ${det.windscreen}`);
      }
    }
  }

  rmSync(tmp, { recursive: true, force: true });
  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll AC car importer checks passed');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
