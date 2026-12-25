/**
 * What the AC car porter (scripts/cars/port_ac_car.py) reads as a model's surface, on files written here (no mod is
 * needed):
 * - a kn5 an extension has encrypted is refused, not ported: what it holds as a kn5 is a decoy (every
 *   triangle joining the wrong vertices, every texture a 1 x 1 blue PNG) that drew the car as a shattered blue crystal.
 *   Found by the blocks the encryption appends after the model (`ext_encrypted_tail`), else by the decoy's look
 *   (`decoy_kn5`); a plain model, or one of odd geometry with real textures, reads as before;
 * - a two-channel normal map (BC5 / ATI2: X and Y alone, B read as 0) gets its Z rebuilt (`normal_image`), where it
 *   pointed into the surface; a three-channel one is left as it is;
 * - a damage shader's dents normal map (AC fades it in with the damage) is dropped by its name, `dmg_nm` as well as
 *   `damage_nm` (`_DENTS`): kept, it dented the undamaged car's paint.
 *
 *   npx tsx scripts/verify/verify-ac-car-textures.ts
 *
 * Runs Python through uv, and is skipped without it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kn5IsPlain, kn5Refusal, kn5State } from '../cars/ac-car-info';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
}

// Writes kn5 files as AC lays them out (port_ac_car.py `read_kn5`), reads them back through the porter, and prints JSON
const CODE = String.raw`
import io, json, os, struct, sys
sys.path.insert(0, 'scripts/cars')
import numpy as np
from PIL import Image
import port_ac_car as p

out = sys.argv[1]
s = lambda t: struct.pack('<i', len(t.encode())) + t.encode()

def png(rgb, size=(1, 1)):
    buf = io.BytesIO()
    Image.new('RGB', size, rgb).save(buf, format='PNG')
    return buf.getvalue()

def sphere():
    """A closed UV sphere, its triangles wound outward and its normals radial"""
    pos, idx = [], []
    rings, segs = 24, 48
    for i in range(rings + 1):
        th = np.pi * i / rings
        for j in range(segs):
            ph = 2 * np.pi * j / segs
            pos.append((np.sin(th) * np.cos(ph), np.cos(th), np.sin(th) * np.sin(ph)))
    for i in range(rings):
        for j in range(segs):
            a, b = i * segs + j, i * segs + (j + 1) % segs
            c, d = a + segs, b + segs
            idx += [a, b, c, b, d, c]
    pos = np.array(pos, np.float32)
    return pos, pos.copy(), idx

def kn5(path, textures, mesh, tail=b''):
    pos, nrm, idx = mesh
    b = b'sc6969' + struct.pack('<ii', 6, 0) + struct.pack('<i', len(textures))
    for name, raw in textures.items():
        b += struct.pack('<i', 1) + s(name) + struct.pack('<i', len(raw)) + raw
    first = next(iter(textures))
    b += struct.pack('<i', 1) + s('body') + s('ksPerPixel') + bytes([0, 0]) + struct.pack('<i', 0)
    b += struct.pack('<i', 1) + s('ksDiffuse') + struct.pack('<10f', 0.4, *([0.0] * 9))
    b += struct.pack('<i', 1) + s('txDiffuse') + struct.pack('<i', 0) + s(first)
    b += struct.pack('<i', 1) + s('root') + struct.pack('<i', 1) + bytes([1]) + struct.pack('<16f', *np.eye(4).ravel())
    vert = np.zeros((len(pos), 11), np.float32)
    vert[:, 0:3], vert[:, 3:6] = pos, nrm
    b += struct.pack('<i', 2) + s('body_mesh') + struct.pack('<i', 0) + bytes([1, 1, 1, 0])
    b += struct.pack('<i', len(pos)) + vert.tobytes() + struct.pack('<i', len(idx)) + np.array(idx, '<u2').tobytes()
    b += struct.pack('<ii', 0, 0) + bytes(8) + bytes(16) + bytes([1])
    open(path, 'wb').write(b + tail)
    return path

def read(path):
    try:
        t, m, n = p.read_kn5(path)
        return {'read': True, 'meshes': sum(1 for x in n if x['mesh'] is not None)}
    except p.EncryptedKn5 as err:
        return {'read': False, 'sentence': p.failure_sentence(err)}

real = {f'tex{i}.dds': png((200, 40 * i, 30), (8, 8)) for i in range(5)}
decoy_tex = {f'tex{i}.dds': png((0, 0, 255)) for i in range(5)}
good = sphere()
rng = np.random.default_rng(1)
# The decoy's look: triangles at random to their vertices' normals
n = len(good[0])
noise = rng.normal(size=(n, 3)).astype(np.float32)
bad = (rng.uniform(-1, 1, (n, 3)).astype(np.float32), noise / np.linalg.norm(noise, axis=1, keepdims=True), good[2])
block = lambda name, data: s(name) + struct.pack('<i', len(data)) + data
res = {
    'plain': read(kn5(os.path.join(out, 'plain.kn5'), real, good)),
    'blocks': read(kn5(os.path.join(out, 'blocks.kn5'), decoy_tex, bad, block('ver.body_mesh.i', bytes(16)) + block('ver.body_mesh.x', bytes(64)))),
    'acd': read(kn5(os.path.join(out, 'acd.kn5'), real, good, block('acd.checksum.e', bytes(84)))),
    'decoy': read(kn5(os.path.join(out, 'decoy.kn5'), decoy_tex, bad)),
    'odd': read(kn5(os.path.join(out, 'odd.kn5'), real, bad)),
    'tiny': read(kn5(os.path.join(out, 'tiny.kn5'), decoy_tex, good)),
}
# The track importer's own check (scripts/tracks/ac_mod_entry.py), on the same files
sys.path.insert(0, 'scripts/tracks')
import ac_mod_entry
res['track'] = {f: ac_mod_entry.ext_encrypted_kn5(os.path.join(out, f + '.kn5')) for f in ('plain', 'blocks', 'acd', 'odd', 'tiny')}

def dds(dxgi, block_bytes, w=4, h=4):
    head = struct.pack('<7I', 124, 0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, h, w, len(block_bytes), 0, 1) + bytes(44)
    pf = struct.pack('<II4s5I', 32, 0x4, b'DX10', 0, 0, 0, 0, 0)
    caps = struct.pack('<5I', 0x1000, 0, 0, 0, 0)
    return b'DDS ' + head + pf + caps + struct.pack('<5I', dxgi, 3, 0, 1, 0) + block_bytes

# BC5: a red block of 200 all over (endpoints 200 and 50, every index 0), a green one of 128
bc5 = dds(83, bytes([200, 50]) + bytes(6) + bytes([128, 128]) + bytes(6))
nm = np.asarray(p.normal_image(bc5))
rgb_nm = io.BytesIO()
Image.new('RGB', (4, 4), (150, 110, 240)).save(rgb_nm, format='PNG')
res['bc5'] = {'raw': np.asarray(p.decode(bc5))[0, 0].tolist(), 'normal': nm[0, 0].tolist()}
res['rgbNormal'] = np.asarray(p.normal_image(rgb_nm.getvalue()))[0, 0].tolist()

# A damage shader's normal map, kept or not as the material's own (every texture patterned, none flat)
st = lambda name: {'mean': np.array([128.0, 128.0, 200.0]), 'alpha': 255.0, 'amin': 255, 'flat': False}
def kept(shader, nrm):
    m = {'name': 'EXT_carpaint', 'shader': shader, 'blend': 0, 'alpha_tested': False, 'props': {'ksSpecularEXP': 50.0},
         'maps': {'txDiffuse': 'skin.dds', 'txNormal': nrm}}
    return 'normal' in p.auto_spec(m, st, {})[0]
res['dents'] = {n: kept('ksPerPixelMultiMap_damage_dirt', n) for n in ('damage_nm.dds', 'carpaint_dmg_nm.dds', 'damamge_nm.dds', 'carbon_nm.dds')}
res['dentsOtherShader'] = kept('ksPerPixelMultiMap', 'carpaint_dmg_nm.dds')

# Damaged models: what a cut download or a broken exporter leaves, through both readers
import contextlib, port_ac_track as t
t.MOD_IMPORT = True
def damaged(name, mesh=good, change=None):
    f = kn5(os.path.join(out, name + '.kn5'), real, mesh)
    if change:
        b = bytearray(open(f, 'rb').read())
        b = change(b) or b
        open(f, 'wb').write(b)
    got = []
    for read_one, why in ((p.read_kn5, p.failure_sentence), (t.read_kn5_full, t.plain_failure)):
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                me = read_one(f)[2][1]['mesh']
            got.append([len(me['idx']) // 3, bool(np.isfinite(me['pos']).all() and np.isfinite(me['nrm']).all() and np.isfinite(me['uv']).all()), int(me['idx'].max()) < len(me['pos'])])
        except (Exception, SystemExit) as err:
            got.append(why(err))
    return got
def at(find, off, fmt, *v):
    def change(b):
        struct.pack_into(fmt, b, b.index(find) + off, *v)
    return change
tris = len(good[2]) // 3
wild = good[0].copy(); wild[5] = np.nan; wild[6, 1] = 1e30
res['damaged'] = {
    'tris': tris,
    'sound': damaged('sound'),
    'index': damaged('index', (good[0], good[1], [60000] + good[2][1:])),
    'nan': damaged('nan', (wild, good[1], good[2])),
    'normal': damaged('normal', (good[0], np.where(np.arange(n)[:, None] == 9, np.nan, good[1]).astype(np.float32), good[2])),
    'cut': damaged('cut', change=lambda b: b[:len(b) // 2]),
    # A texture count of 2 000 000 000 whose names' lengths go backwards: read round and round for hours before
    'backwards': damaged('backwards', change=lambda b: b[:14] + struct.pack('<iiii', 2000000000, 1, -8, 0) + b[18:]),
    'material': damaged('material', change=lambda b: struct.pack_into('<i', b, len(b) - 33, 7)),
}
tex, mats = {'Body.dds': real['tex0.dds']}, [{'maps': {'txDiffuse': 'body.DDS', 'txMaps': 'gone_maps.dds'}}, {'maps': {'txDiffuse': 'gone.dds', 'txNormal': ''}}]
p.UNREADABLE.clear()
p.fill_missing_textures(tex, mats)
res['missing'] = [mats[0]['maps'], mats[1]['maps'], sorted(tex), p.decode(tex['gone.dds']).getpixel((0, 0)), list(p.UNREADABLE)]
print(json.dumps(res))
`;

function main(): void {
  console.log('\n== The AC porter on encrypted models, two-channel normal maps and dents maps');
  if (spawnSync('uv', ['--version']).status !== 0) {
    console.log('SKIP  uv is not on this machine');
    return;
  }
  const tmp = mkdtempSync(join(tmpdir(), 'ac-car-textures-'));
  try {
    const r = spawnSync('uv', ['run', '--python', '3.14', '--no-project', '--with-requirements', 'scripts/tracks/requirements.txt', 'python', '-P', '-c', CODE, tmp], {
      encoding: 'utf8',
    });
    if (r.status !== 0) {
      check('the porter ran', false, r.stderr.slice(-1200));
      return;
    }
    type Read = { read: boolean; meshes?: number; sentence?: string };
    const got = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}') as Record<string, Read> & {
      bc5: { raw: number[]; normal: number[] };
      rgbNormal: number[];
      dents: Record<string, boolean>;
      dentsOtherShader: boolean;
      track: Record<string, boolean>;
    };
    check('a plain kn5 (a sphere, real textures) reads as before', got.plain.read && got.plain.meshes === 1, JSON.stringify(got.plain));
    check('Extension-encrypted: the blocks after the model (ver.<mesh>.x ...) refuse it', !got.blocks.read, JSON.stringify(got.blocks));
    check('... and so do the data.acd-tied encrypter\'s (acd.checksum.e)', !got.acd.read);
    check('the decoy alone (1 x 1 PNGs, triangles at random), with no blocks after it, is refused', !got.decoy.read);
    check('odd geometry with real textures is not taken for a decoy', got.odd.read);
    check('1 x 1 textures on a sound model are not taken for a decoy', got.tiny.read);
    const plain = (f: string) => kn5IsPlain(join(tmp, f));
    check(
      "the importer's own check (kn5IsPlain) refuses the encrypted ones before converting, and passes the rest",
      !plain('blocks.kn5') && !plain('acd.kn5') && plain('plain.kn5') && plain('odd.kn5') && plain('tiny.kn5'),
      ['blocks', 'acd', 'plain', 'odd', 'tiny'].map((f) => `${f} ${plain(`${f}.kn5`)}`).join(', '),
    );
    const t = got.track as unknown as Record<string, boolean>;
    check("... and so does the track importer's (ac_mod_entry ext_encrypted_kn5)", t.blocks && t.acd && !t.plain && !t.odd && !t.tiny, JSON.stringify(t));
    const [x, y, z] = got.bc5.normal;
    check('a BC5 normal map decodes as X and Y with B 0', got.bc5.raw[0] === 200 && got.bc5.raw[1] === 128 && got.bc5.raw[2] === 0, JSON.stringify(got.bc5.raw));
    check('... and gets its Z rebuilt: pointing out of the surface, a unit vector', x === 200 && y === 128 && z >= 228 && z <= 236, JSON.stringify(got.bc5.normal));
    check('a three-channel normal map is left as it is', JSON.stringify(got.rgbNormal) === '[150,110,240]', JSON.stringify(got.rgbNormal));
    const d = got.dents;
    check(
      "a damage shader's dents (damage_nm, dmg_nm, damamge_nm) are not the undamaged car's normal map",
      !d['damage_nm.dds'] && !d['carpaint_dmg_nm.dds'] && !d['damamge_nm.dds'],
      JSON.stringify(d),
    );
    check("... its other normal maps are, and so is a dmg map on another shader", d['carbon_nm.dds'] && got.dentsOtherShader, JSON.stringify(d));

    type Mesh = [number, boolean, boolean];
    const dm = (got as unknown as { damaged: Record<string, (Mesh | string)[]> & { tris: number } }).damaged;
    const reads = (k: string, lost: (n: number) => boolean) => dm[k].every((m) => typeof m !== 'string' && lost(dm.tris - m[0]) && m[1] && m[2]);
    check('a sound model keeps every triangle, in both readers', reads('sound', (n) => n === 0), JSON.stringify(dm.sound));
    check('a triangle naming a vertex its mesh has not is left out, the rest read', reads('index', (n) => n === 1), JSON.stringify(dm.index));
    check('... and those at a vertex that is no number, or far past any model', reads('nan', (n) => n > 0 && n <= 12), JSON.stringify(dm.nan));
    check('a normal that is no number costs no triangle', reads('normal', (n) => n === 0), JSON.stringify(dm.normal));
    check(
      'a model cut short, one whose lengths run backwards and one naming a material it has not: refused in words, at once',
      ['cut', 'backwards', 'material'].every((k) => /damaged/.test(String(dm[k][0])) && /its model \w+\.kn5 is damaged/.test(String(dm[k][1]))),
      ['cut', 'backwards', 'material'].map((k) => dm[k].join(' / ')).join(' | '),
    );
    writeFileSync(join(tmp, 'nothing.kn5'), '');
    writeFileSync(join(tmp, 'zeros.kn5'), Buffer.alloc(4096));
    writeFileSync(join(tmp, 'locked.kn5'), Buffer.alloc(4096, 7));
    const states = ['sound', 'cut', 'nothing', 'zeros', 'locked', 'blocks'].map((f) => kn5State(join(tmp, `${f}.kn5`)));
    check(
      '... and the importer says so before anything else: a cut or empty model is no encrypted one',
      states.join() === 'plain,cut,empty,empty,encrypted,encrypted' &&
        kn5Refusal(join(tmp, 'sound.kn5')) === null &&
        /cut\.kn5 is damaged .* get it again$/.test(kn5Refusal(join(tmp, 'cut.kn5')) ?? '') &&
        /^refused: locked\.kn5 is encrypted/.test(kn5Refusal(join(tmp, 'locked.kn5')) ?? ''),
      states.join(),
    );
    const miss = (got as unknown as { missing: [Record<string, string>, Record<string, string>, string[], number[], string[]] }).missing;
    check(
      "a texture the model names and hasn't: found in another case, else its colour drawn grey and named, any other map unused",
      JSON.stringify(miss) === '[{"txDiffuse":"Body.dds"},{"txDiffuse":"gone.dds"},["Body.dds","gone.dds"],[128,128,128,255],["gone.dds is not in the model"]]',
      JSON.stringify(miss),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

main();
if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll AC car texture checks passed');
