/**
 * The circuit's ground on its way from the page to the sim: in shared memory where the page has it (a site with the
 * isolation headers), and into the sim's memory array by array (`load_track_parts`) rather than as a blob. Neither may
 * change a number: the same ground, and a car that ends in the same state to the last bit.
 *
 *   node scripts/verify/run-verify.mjs ground-handover     (the sim part needs public/wasm/st, bash scripts/build-wasm.sh)
 */
import '../lib/needs-rise';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { TrackColliderQuery, TrackWallQuery, type TrackColliderBuffers } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { encodeTrackCollider, encodeTrackColliderHead, encodeTrackWalls } from '../../src/lib/sim/transport/track-codec';
import type { WasmSimWorldLike } from '../../src/lib/sim/transport/wasm-loader';
import { InputCommand, SAB_CMD_OFFSET, SAB_TOTAL_BYTES } from '../../src/lib/sim/transport/abi';
import { loadGlbGeometry } from '../lib/glb-geometry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

setActiveTrack('rwanda_official', JSON.parse(readFileSync('public/tracks/rwanda_official/track_data.json', 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
const root = loadGlbGeometry(`public${track.meshUrl}`);
const isolated = globalThis as { crossOriginIsolated?: boolean };
const build = (shared: boolean): TrackColliderBuffers => {
  isolated.crossOriginIsolated = shared;
  try {
    // As the game does: a draft first, then finished, the draft let go of
    return TrackColliderQuery.fromTrackRoot(root, undefined, { conformSurfaces: true, skipConformPass: shared, draft: true }).withAdded([], true).toBuffers();
  } finally {
    delete isolated.crossOriginIsolated;
  }
};
const plain = build(false);
const shared = build(true);

const arrays = (b: TrackColliderBuffers) => Object.entries(b).filter((e): e is [string, Float32Array] => ArrayBuffer.isView(e[1]));
const bytes = (v: ArrayBufferView) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
check('Ten arrays, none of them empty', arrays(plain).length === 10 && arrays(plain).every(([, v]) => v.length > 0), arrays(plain).map(([k]) => k).join(' '));
check('Without the headers no array is shared', arrays(plain).every(([, v]) => v.buffer instanceof ArrayBuffer));
check('With them every array is', arrays(shared).every(([, v]) => v.buffer instanceof SharedArrayBuffer));
const differs = arrays(plain).filter(([k, v]) => !bytes(v).equals(bytes((shared as unknown as Record<string, Float32Array>)[k]))).map(([k]) => k);
check('Both hold the same bytes', differs.length === 0, differs.join(' ') || `${(arrays(plain).reduce((n, [, v]) => n + v.byteLength, 0) / 1e6).toFixed(1)} MB`);
check('A posted copy of the shared one shares its memory', (() => {
  const there = structuredClone(shared);
  const was = shared.tris[0];
  there.tris[0] = was + 1;
  const seen = shared.tris[0] === there.tris[0];
  there.tris[0] = was;
  return seen;
})());
check('Its blob is the plain one\'s', Buffer.from(encodeTrackCollider(plain)).equals(Buffer.from(encodeTrackCollider(shared))));

async function sim(): Promise<void> {
  const js = path.join(process.cwd(), 'public/wasm/st/lc-sim-st.js');
  if (!existsSync(js)) {
    console.log('SKIP  the sim: public/wasm/st is not built (bash scripts/build-wasm.sh)');
  } else {
    type World = WasmSimWorldLike & { state_sha256_hex(): string; spawn_car(i: number, code: number, x: number, y: number, z: number, yaw: number, v: number): void; step_500hz(image: Uint8Array, steps: number): void };
    const glue = (await import(pathToFileURL(js).href)) as { initSync(init: { module: BufferSource }): unknown; WasmSimWorld: new () => World };
    glue.initSync({ module: readFileSync(js.replace(/\.js$/, '_bg.wasm')) });
    const walls = encodeTrackWalls(TrackWallQuery.fromTrackRoot(root).toBuffers());
    const s = track.samples[40].position;
    const next = track.samples[41].position;
    const drive = (load: (w: World) => void): string[] => {
      const world = new glue.WasmSimWorld();
      load(world);
      world.load_walls_lctw(walls);
      world.spawn_car(0, 1, s.x, s.y + 0.4, s.z, Math.atan2(next.x - s.x, next.z - s.z), 40);
      const image = new Uint8Array(SAB_TOTAL_BYTES);
      const dv = new DataView(image.buffer);
      const C = InputCommand.f;
      const hashes: string[] = [];
      for (let i = 1; i <= 600; i++) {
        dv.setUint32(SAB_CMD_OFFSET + C.seq.offset, i, true);
        dv.setFloat64(SAB_CMD_OFFSET + C.frame_dt_s.offset, 0.01, true);
        dv.setFloat32(SAB_CMD_OFFSET + C.throttle.offset, i % 200 < 140 ? 0.7 : 0, true);
        dv.setFloat32(SAB_CMD_OFFSET + C.brake.offset, i % 200 < 160 ? 0 : 0.5, true);
        dv.setFloat32(SAB_CMD_OFFSET + C.steer.offset, 0.25 * Math.sin(i / 60), true);
        dv.setUint32(SAB_CMD_OFFSET + C.folded_frames.offset, 1, true);
        world.step_500hz(image, 5);
        if (i % 100 === 0) hashes.push(world.state_sha256_hex());
      }
      return hashes;
    };
    const parts = (g: TrackColliderBuffers) => (w: World) =>
      w.load_track_parts!(encodeTrackColliderHead(g), g.tris, g.triLayer, g.triUVAt, g.triUV, g.triNormal, g.triVertNormal, g.cellStart, g.cellTris, g.cellSplit, g.cellSplitK);
    const blob = drive((w) => w.load_track_lctg(encodeTrackCollider(plain)));
    check('The car moves through different states', new Set(blob).size === blob.length, `${blob.length} states`);
    check('Array by array, the car ends in the blob\'s states', String(drive(parts(plain))) === String(blob), blob[blob.length - 1].slice(0, 12));
    check('From shared memory as well', String(drive(parts(shared))) === String(blob));
    let refused = '';
    try {
      drive((w) => parts({ ...plain, triLayer: plain.triLayer.slice(1) })(w));
    } catch (err) {
      refused = String(err);
    }
    check('Arrays that do not belong together are refused', refused.length > 0, refused.slice(0, 80));
  }
}

sim().then(() => {
  console.log(failures.length ? `\nFAIL: ${failures.length} check(s)` : '\nPASS');
  process.exit(failures.length ? 1 : 0);
});
