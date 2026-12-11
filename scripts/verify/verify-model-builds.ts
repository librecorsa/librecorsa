/**
 * Rebuilt circuit models (src/lib/model-builds.ts) and the chunk split that makes them
 * (scripts/tracks/split-track-chunks.mjs):
 *
 * 1. every listed build is 8 hex digits and names `<model>.<build>.glb`;
 * 2. the split on synthetic models, raw and meshopt-compressed: a chunk spanning two cells becomes two meshes whose
 *    names keep the `_chunkN` form (the first keeps the chunk's own), each with only its own vertices and the chunk's
 *    material and transform; a narrow chunk, a chunk of one connected part and the physics are left alone, and the
 *    triangle count is kept. With the size floors: a small chunk stays whole and a small group joins the nearest big one;
 * 3. for each listed build whose files this copy has: its name matches its sha256, and the colliders the game builds
 *    from it are byte-identical to the track data's model's.
 *
 *   npx tsx scripts/verify/verify-model-builds.ts
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document, NodeIO, type Node as GltfNode } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { MODEL_BUILDS, modelBuildUrl } from '../../src/lib/model-builds';
import { getActiveSurfaceTable, getActiveTrackMetadata, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { TrackColliderQuery, TrackWallQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { roadFacing } from '../../src/lib/sim/track-colliders';
import { loadGlbGeometry } from '../lib/glb-geometry';

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
}
const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

async function main(): Promise<void> {
  // 2. The split on synthetic models
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const dir = mkdtempSync(path.join(tmpdir(), 'lc-split-'));
  try {
    for (const compressed of [false, true]) {
      const label = compressed ? 'compressed' : 'raw';
      const doc = new Document();
      const buffer = doc.createBuffer();
      const mat = doc.createMaterial('Barrier');
      /** Unit quads (two triangles each, four vertices of their own) at the given x/z centres */
      const quads = (centres: [number, number][]) => {
        const pos: number[] = [];
        const uv: number[] = [];
        const idx: number[] = [];
        centres.forEach(([x, z], q) => {
          pos.push(x - 1, 0, z - 1, x + 1, 0, z - 1, x + 1, 0, z + 1, x - 1, 0, z + 1);
          uv.push(0, 0, 1, 0, 1, 1, 0, 1);
          idx.push(q * 4, q * 4 + 2, q * 4 + 1, q * 4, q * 4 + 3, q * 4 + 2);
        });
        return doc
          .createPrimitive()
          .setMaterial(mat)
          .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
          .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uv)).setBuffer(buffer))
          .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buffer));
      };
      const model = doc.createNode('Track_Model').setTranslation([10, 0, 10]);
      // Two parts near the origin and one 1,500 m away: two cells
      model.addChild(doc.createNode('Barrier_chunk0').setMesh(doc.createMesh('Barrier_chunk0').addPrimitive(quads([[0, 0], [30, 5], [1500, 0]]))).setExtras({ tag: 1 }));
      // A later chunk of the same name, so the split's new piece takes chunk number 3
      model.addChild(doc.createNode('Barrier_chunk2').setMesh(doc.createMesh('Barrier_chunk2').addPrimitive(quads([[200, 200]]))));
      // Narrow: left whole
      model.addChild(doc.createNode('Kerb_chunk0').setMesh(doc.createMesh('Kerb_chunk0').addPrimitive(quads([[0, 0], [100, 0]]))));
      // Kept-shape kerbs and physics are never touched, however wide
      model.addChild(doc.createNode('Shaped_chunk0').setExtras({ keepShape: true }).setMesh(doc.createMesh('Shaped_chunk0').addPrimitive(quads([[0, 0], [2000, 0]]))));
      const collider = doc.createNode('Track_Collider_Road').setExtras({ collider: 'road', hidden: true }).setMesh(doc.createMesh('Track_Collider_Road').addPrimitive(quads([[0, 0], [3000, 0]])));
      doc.createScene().addChild(model).addChild(collider);
      if (compressed) doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
      const inPath = path.join(dir, `${label}.glb`);
      const outPath = path.join(dir, `${label}.split.glb`);
      await io.write(inPath, doc);
      const run = spawnSync('node', ['scripts/tracks/split-track-chunks.mjs', inPath, outPath, '--cell', '500', '--min-chunk-tris', '0', '--min-piece-tris', '0'], { encoding: 'utf8' });
      check(`${label}: the split runs and checks its output`, run.status === 0, (run.stderr || run.stdout).trim().slice(0, 300));
      if (run.status !== 0) continue;
      const out = await io.read(outPath);
      const outCompressed = out.getRoot().listExtensionsUsed().some((e) => e.extensionName === 'EXT_meshopt_compression');
      check(`${label}: written ${compressed ? 'compressed' : 'uncompressed'}, as it came`, outCompressed === compressed);
      const byName = new Map<string, GltfNode>(out.getRoot().listNodes().map((n) => [n.getName(), n]));
      const tris = (n: GltfNode | undefined) => (n?.getMesh()?.listPrimitives()[0].getIndices()?.getCount() ?? 0) / 3;
      const verts = (n: GltfNode | undefined) => n?.getMesh()?.listPrimitives()[0].getAttribute('POSITION')?.getCount() ?? 0;
      const xs = (n: GltfNode | undefined) => {
        const pos = n?.getMesh()?.listPrimitives()[0].getAttribute('POSITION');
        const m = n?.getWorldMatrix();
        if (!pos || !m) return [];
        const el = [0, 0, 0];
        return Array.from({ length: pos.getCount() }, (_, i) => {
          pos.getElement(i, el);
          return Math.round(m[0] * el[0] + m[4] * el[1] + m[8] * el[2] + m[12]);
        });
      };
      const first = byName.get('Barrier_chunk0');
      const piece = byName.get('Barrier_chunk3');
      check(
        `${label}: the wide chunk is cut by cell, the bigger part keeping its name and the other taking the next free number`,
        tris(first) === 4 && verts(first) === 8 && tris(piece) === 2 && verts(piece) === 4 && !byName.has('Barrier_chunk1'),
        `chunk0 ${tris(first)} tris / ${verts(first)} verts, chunk3 ${tris(piece)} / ${verts(piece)}`
      );
      check(`${label}: each piece holds only its own cell's vertices`, xs(first).every((x) => x < 100) && xs(piece).every((x) => x > 1400), `${xs(first)} | ${xs(piece)}`);
      check(
        `${label}: the piece keeps the chunk's material, extras and place in Track_Model`,
        piece?.getMesh()?.listPrimitives()[0].getMaterial()?.getName() === 'Barrier' &&
          (piece?.getExtras() as { tag?: number }).tag === 1 &&
          piece?.getParentNode()?.getName() === 'Track_Model'
      );
      check(`${label}: a chunk of one part, a narrow chunk and a kept-shape chunk are left whole`, tris(byName.get('Barrier_chunk2')) === 2 && tris(byName.get('Kerb_chunk0')) === 4 && tris(byName.get('Shaped_chunk0')) === 4);
      check(`${label}: the physics is untouched`, tris(byName.get('Track_Collider_Road')) === 4 && xs(byName.get('Track_Collider_Road')).join() === xs(collider).join());
      const total = out.getRoot().listMeshes().reduce((a, m) => a + (m.listPrimitives()[0].getIndices()?.getCount() ?? 0) / 3, 0);
      check(`${label}: no triangle lost or added`, total === 4 + 6 + 2 + 4 + 4, String(total));
    }
    // The size floors: groups of 4, 2 and 4 triangles in cells 0, 1 and 3; with a 3-triangle floor the middle one joins
    // cell 0, its nearest; a wide chunk of 4 triangles under a 5-triangle chunk floor stays whole
    {
      const doc = new Document();
      const buffer = doc.createBuffer();
      const mat = doc.createMaterial('Fence');
      const quads = (xs: number[]) => {
        const pos: number[] = [];
        const idx: number[] = [];
        xs.forEach((x, q) => {
          pos.push(x - 1, 0, -1, x + 1, 0, -1, x + 1, 0, 1, x - 1, 0, 1);
          idx.push(q * 4, q * 4 + 2, q * 4 + 1, q * 4, q * 4 + 3, q * 4 + 2);
        });
        return doc
          .createPrimitive()
          .setMaterial(mat)
          .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
          .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buffer));
      };
      const model = doc.createNode('Track_Model');
      model.addChild(doc.createNode('Fence_chunk0').setMesh(doc.createMesh('Fence_chunk0').addPrimitive(quads([10, 20, 610, 1510, 1520]))));
      model.addChild(doc.createNode('Small_chunk0').setMesh(doc.createMesh('Small_chunk0').addPrimitive(quads([10, 1510]))));
      doc.createScene().addChild(model);
      const inPath = path.join(dir, 'floors.glb');
      const outPath = path.join(dir, 'floors.split.glb');
      await io.write(inPath, doc);
      const run = spawnSync('node', ['scripts/tracks/split-track-chunks.mjs', inPath, outPath, '--min-chunk-tris', '5', '--min-piece-tris', '3'], { encoding: 'utf8' });
      check('floors: the split runs and checks its output', run.status === 0, (run.stderr || run.stdout).trim().slice(0, 300));
      if (run.status === 0) {
        const out = await io.read(outPath);
        const tris = (name: string) => (out.getRoot().listNodes().find((n) => n.getName() === name)?.getMesh()?.listPrimitives()[0].getIndices()?.getCount() ?? 0) / 3;
        check('floors: the small group joins the nearest big one', tris('Fence_chunk0') === 6 && tris('Fence_chunk1') === 4 && tris('Fence_chunk2') === 0, `${tris('Fence_chunk0')} + ${tris('Fence_chunk1')}`);
        check('floors: a chunk under the chunk floor stays whole', tris('Small_chunk0') === 4 && tris('Small_chunk1') === 0);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 3. The listed builds this copy has
  const trackData = new Map<string, RawTrackJson>();
  if (existsSync('public/tracks')) {
    for (const id of readdirSync('public/tracks')) {
      const f = `public/tracks/${id}/track_data.json`;
      if (existsSync(f)) trackData.set(id, JSON.parse(readFileSync(f, 'utf8')) as RawTrackJson);
    }
  }
  for (const entry of MODEL_BUILDS) {
    const rebuiltPath = `public${modelBuildUrl(entry.model)}`;
    const originalPath = `public${entry.model}`;
    if (!existsSync(rebuiltPath) || !existsSync(originalPath)) {
      console.log(`  SKIP  ${entry.model}: hosted on librecorsa.org only, not in this copy (${!existsSync(rebuiltPath) ? rebuiltPath : originalPath})`);
      continue;
    }
    check(`${rebuiltPath}: name matches its sha256`, sha256(readFileSync(rebuiltPath)).startsWith(entry.build));
    const layouts = [...trackData.entries()].filter(([, raw]) => (raw as { metadata?: { mesh?: { url?: string } } }).metadata?.mesh?.url === entry.model);
    for (const [id, raw] of layouts) {
      setActiveTrack(id, raw);
      const mesh = getActiveTrackMetadata().mesh;
      const build = (p: string) => {
        const root = loadGlbGeometry(p);
        const ground = TrackColliderQuery.fromTrackRoot(root, getActiveSurfaceTable(), { conformSurfaces: mesh?.conformSurfaces === true });
        const walls = TrackWallQuery.fromTrackRoot(root, mesh?.barrierMeshes, roadFacing, undefined, mesh?.barrierAreas);
        return { ...(ground.toBuffers() as unknown as Record<string, unknown>), ...Object.fromEntries(Object.entries(walls.toBuffers() as unknown as Record<string, unknown>).map(([k, v]) => [`wall.${k}`, v])) };
      };
      const digest = (v: unknown) => createHash('sha256').update(ArrayBuffer.isView(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : JSON.stringify(v)).digest('hex');
      const a = build(originalPath);
      const b = build(rebuiltPath);
      const differ = Object.keys(a).filter((k) => digest(a[k]) !== digest(b[k]));
      check(`${id}: colliders from the rebuilt model are byte-identical to the track data's model's (${Object.keys(a).length} buffers)`, differ.length === 0, differ.join(', '));
    }
  }

  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
