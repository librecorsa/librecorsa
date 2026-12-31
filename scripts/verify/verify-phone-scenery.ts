/**
 * The phones' version of a circuit's trees (scripts/tracks/phone-foliage.mjs, `phone` in ktx2-models.ts): who gets it,
 * and that it is the same forest, thinned: every tree in it stands in the full file, bit for bit.
 *
 *   node scripts/verify/run-verify.mjs phone-scenery
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { MeshoptDecoder } from 'meshoptimizer';
import { KTX2_SCENERY, ktx2SceneryUrl, phoneSceneryUrl } from '../../src/lib/ktx2-models';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

const NORD = '/tracks/nordschleife/scenery/foliage.glb';
check('The Nordschleife has one, beside the full file', /^\/tracks\/nordschleife\/scenery\/foliage\.phone\.[0-9a-f]{8}\.glb$/.test(phoneSceneryUrl(NORD) ?? ''), phoneSceneryUrl(NORD));
check('Everyone else keeps the full KTX2 file', /\.ktx2\.[0-9a-f]{8}\.glb$/.test(ktx2SceneryUrl(NORD) ?? ''));
check('A file without one has none', phoneSceneryUrl('/tracks/rwanda_official/scenery/foliage.glb') === undefined);
const loader = readFileSync('src/lib/render/scenery-instances.ts', 'utf8');
const early = readFileSync('src/lib/loading/start-files.ts', 'utf8');
check('Both the loader and the early download ask for it on phones only', /mobileClassGpu\(\) \? phoneSceneryUrl/.test(loader) && /mobileClassGpu\(\) \? phoneSceneryUrl/.test(early));

interface Gltf {
  asset: { extras?: { phone?: { share: number; sourceSha256: string } } };
  scenes: { nodes: number[] }[];
  nodes: { mesh?: number; children?: number[]; extras?: Record<string, unknown>; extensions?: { EXT_mesh_gpu_instancing?: { attributes: Record<string, number> } } }[];
  meshes: { name?: string }[];
  accessors: { bufferView: number; count: number }[];
  bufferViews: { byteLength: number; extensions?: { EXT_meshopt_compression?: { byteOffset?: number; byteLength: number; byteStride: number; count: number; mode: 'ATTRIBUTES'; filter?: string } } }[];
}
const open = (bytes: Buffer): { json: Gltf; bin: Buffer } => {
  const n = bytes.readUInt32LE(12);
  return { json: JSON.parse(bytes.toString('utf8', 20, 20 + n)) as Gltf, bin: bytes.subarray(28 + n) };
};
/** Per mesh name, its trees: position, turn, size and tint as bytes */
const trees = ({ json, bin }: { json: Gltf; bin: Buffer }): Map<string, { list: string[]; tile: string; level: number }[]> => {
  const out = new Map<string, { list: string[]; tile: string; level: number }[]>();
  const read = new Map<number, Uint8Array>();
  const of = (i: number) => {
    if (!read.has(i)) {
      const p = json.bufferViews[json.accessors[i].bufferView].extensions!.EXT_meshopt_compression!;
      const data = new Uint8Array(p.count * p.byteStride);
      MeshoptDecoder.decodeGltfBuffer(data, p.count, p.byteStride, bin.subarray(p.byteOffset ?? 0, (p.byteOffset ?? 0) + p.byteLength), p.mode, p.filter as never);
      read.set(i, data);
    }
    return read.get(i)!;
  };
  for (const l of json.nodes[json.scenes[0].nodes[0]].children!) {
    const level = json.nodes[l];
    for (const c of level.children ?? []) {
      const node = json.nodes[c];
      const attributes = Object.entries(node.extensions!.EXT_mesh_gpu_instancing!.attributes).sort();
      const count = json.accessors[attributes[0][1]].count;
      const list = Array.from({ length: count }, (_, i) => attributes.map(([, a]) => { const d = of(a); const s = d.length / count; return Buffer.from(d.buffer, i * s, s).toString('base64'); }).join('|'));
      const name = json.meshes[node.mesh!].name!;
      if (!out.has(name)) out.set(name, []);
      out.get(name)!.push({ list, tile: String(level.extras!.tile), level: Number(level.extras!.level) });
    }
  }
  return out;
};

async function files(): Promise<void> {
  await MeshoptDecoder.ready;
  for (const entry of KTX2_SCENERY.filter((m) => m.phone)) {
    const phonePath = `public${phoneSceneryUrl(entry.model)}`;
    const fullPath = `public${ktx2SceneryUrl(entry.model)}`;
    if (!existsSync(phonePath) || !existsSync(fullPath)) {
      console.log(`SKIP  ${entry.model}: hosted on librecorsa.org only, not in this copy (${existsSync(phonePath) ? fullPath : phonePath})`);
      continue;
    }
    const phoneBytes = readFileSync(phonePath);
    const fullBytes = readFileSync(fullPath);
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const phone = open(phoneBytes);
    const full = open(fullBytes);
    check('Its name matches its bytes, and it was made from the full file beside it', sha(phoneBytes).startsWith(entry.phone!) && phone.json.asset.extras?.phone?.sourceSha256 === sha(fullBytes));
    check('A quarter of the objects or fewer', phone.json.nodes.length * 4 <= full.json.nodes.length, `${phone.json.nodes.length} of ${full.json.nodes.length}, ${(phoneBytes.length / 1e6).toFixed(1)} of ${(fullBytes.length / 1e6).toFixed(1)} MB`);
    const share = phone.json.asset.extras!.phone!.share;
    check('Its root says how much of the forest it holds', phone.json.nodes[phone.json.scenes[0].nodes[0]].extras?.share === share, String(share));

    const a = trees(phone);
    const b = trees(full);
    check('No close-up models', ![...a.keys()].some((k) => /_LOD0$/.test(k)) && [...b.keys()].some((k) => /_LOD0$/.test(k)));
    let strangers = 0;
    let doubles = 0;
    let worst = 0;
    let [kept, whole] = [0, 0];
    for (const [name, lists] of a) {
      const all = new Map<string, number>();
      for (const { list } of b.get(name) ?? []) for (const t of list) all.set(t, (all.get(t) ?? 0) + 1);
      let drawn = 0;
      for (const { list } of lists)
        for (const t of list) {
          const left = all.get(t);
          if (left === undefined) strangers++;
          else if (left === 0) doubles++;
          else all.set(t, left - 1);
          drawn++;
        }
      const total = (b.get(name) ?? []).reduce((n, l) => n + l.list.length, 0);
      kept += drawn;
      whole += total;
      if (total > 400) worst = Math.max(worst, Math.abs(drawn / total - share));
    }
    check('Every tree in it stands in the full file, bit for bit, and none twice', strangers === 0 && doubles === 0, `${strangers} strangers, ${doubles} doubles`);
    check('The forest keeps its share', Math.abs(kept / whole - share) < 0.02, `${((kept / whole) * 100).toFixed(1)} %`);
    // (a list always keeps one tree, so the kinds that stand alone keep a little more)
    check('And so does each kind, within a tenth', worst < 0.1, `at most ${(worst * 100).toFixed(1)} points off`);

    const levels = new Map<string, { level: number; from: number; until: number; shadow: boolean }[]>();
    for (const l of phone.json.nodes[phone.json.scenes[0].nodes[0]].children!) {
      const x = phone.json.nodes[l].extras as { tile: string; level: number; from: number; until: number; shadow: boolean };
      levels.set(x.tile, [...(levels.get(x.tile) ?? []), x]);
    }
    const gaps = [...levels.values()].filter((l) => l.sort((p, q) => p.level - q.level).some((x, i) => x.level !== i || x.from !== (i ? l[i - 1].until : 0)));
    check('Each tile is drawn from the camera out, without a gap', gaps.length === 0, `${levels.size} tiles`);
  }
}

files().then(() => {
  console.log(failures.length ? `\nFAIL: ${failures.length} check(s)` : '\nPASS');
  process.exit(failures.length ? 1 : 0);
});
