/**
 * A lap of RISE Motordrome (or another circuit) on V4, its vertical accelerations traced at 500 Hz (npx tsx src/lib/sim/v4-bump-trace.ts
 * [rwanda_official | rwanda_official_short | <layout>] [--ts] [--stretch <from>-<to>] [--json]): the AMG GT3 on the real st WASM build, on the circuit's ground
 * and barriers as the page builds them (`trackColliders`, encoded by track-codec.ts), driven round its racing line by a
 * pure-pursuit driver at a speed its curvature allows.
 *
 * Every 500 Hz step, the vertical acceleration of the body above each wheel (the second difference of its height,
 * from V4's pose), and of each wheel's hub (`wheel_hub_y`). The road's own vertical curve accelerates the car too (a
 * crest, a compression: v² times the line's vertical curvature): a bump is what is left over. An event is a run of
 * steps whose body residual passes 5 m/s² at some corner; each is listed with its lap distance, world position, corner,
 * peak, the hub's peak there and the surfaces under the wheels. Last, the run from the last corner to the line, 10 m
 * at a time.
 *
 * `--ts`: the game's own car (`createAmgGt3Sim`) on the same ground, same start and same driver, for comparison (it
 * publishes no hub heights, so those columns are blank).
 *
 * The circuit is hosted, not in git: `npm run fetch-dev-content` (local development only).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadGlbGeometry } from "../../../scripts/lib/glb-geometry";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { trackColliders } from "./track-colliders";
import type * as THREE from "three";
import type { BuiltTrackData } from "../track-data";
import type { TrackColliderQuery, TrackWallQuery } from "./f12026-car/TrackColliderQuery";
import type { TrackSurfaceKind } from "./track-surfaces";
import { createAmgGt3Sim } from "./gt3/AmgGt3Sim";
import { CarPoseFrame, HudFrame, InputCommand, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_POSES_OFFSET, SAB_TOTAL_BYTES } from "./transport/abi";
import { SURFACE_CODES, encodeTrackCollider, encodeTrackWalls } from "./transport/track-codec";
import { VEHICLE_CODE_AMG_GT3 } from "./transport/vehicle-codes";
import type { WasmSimWorldLike } from "./transport/wasm-loader";
import { serializeDriverAidsJson } from "../v4-aids-serializer";
import { VEHICLE_MODELS } from "../cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../settings/player-settings";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DT = 0.002;
const THRESHOLD = 5;
const LAYOUT = process.argv.slice(2).find((a) => !a.startsWith("--") && !/^\d/.test(a)) ?? "rwanda_official";
/** `--ts`: the game's own car (`createAmgGt3Sim`) on the same ground with the same driver, for comparison (no hub heights) */
const TS = process.argv.includes("--ts");
/** `--stretch 300-340`: the 10 m table for that stretch of the lap instead of the last corner to the line */
const STRETCH_AT = process.argv.indexOf("--stretch");
const STRETCH = STRETCH_AT > 0 && process.argv[STRETCH_AT + 1] ? (process.argv[STRETCH_AT + 1].split("-").map(Number) as [number, number]) : null;
const CORNERS = ["FL", "FR", "RL", "RR"] as const;
/** The body points above the wheels in the car's frame (m: +X left, +Z forward), the AMG GT3's track and wheelbase */
const CORNER_AT: readonly (readonly [number, number])[] = [
  [0.8, 1.45],
  [-0.8, 1.45],
  [0.8, -1.3],
  [-0.8, -1.3],
];

interface Glue {
  initSync(init: { module: BufferSource }): unknown;
  WasmSimWorld: new () => WasmSimWorldLike;
}

interface Sample {
  t: number;
  s: number;
  x: number;
  y: number;
  z: number;
  kmh: number;
  /** Body above each wheel, hub of each wheel (m/s²) */
  body: number[];
  hub: number[];
  /** The road's own vertical acceleration under the car (m/s²) */
  road: number;
  surf: number[];
  gear: number;
}

interface Step {
  x: number;
  y: number;
  z: number;
  /** [x, y, z, w] */
  q: [number, number, number, number];
  vx: number;
  vz: number;
  hub: number[];
  surf: number[];
  gear: number;
}
interface Car {
  step(throttle: number, brake: number, steer: number): Step;
  free?(): void;
}

async function v4Car(ground: TrackColliderQuery, walls: TrackWallQuery, x: number, y: number, z: number, yaw: number): Promise<Car> {
  const glue = (await import(pathToFileURL(path.join(ROOT, "public/wasm/st/lc-sim-st.js")).href)) as Glue;
  glue.initSync({ module: readFileSync(path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm")) });
  const world = new glue.WasmSimWorld();
  world.load_track_lctg(encodeTrackCollider(ground.toBuffers()));
  world.load_walls_lctw(encodeTrackWalls(walls.toBuffers()));
  const dials = VEHICLE_MODELS["amg-gt3"].simProfile!.assistDials.semi_pro;
  world.set_driver_aids!(
    0,
    serializeDriverAidsJson("amg-gt3", { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro" }, { tcLevel: dials.tcLevel, tc2Level: dials.tc2Level, tcSlipAngleLevel: dials.tcSlipAngleLevel ?? 0, absLevel: dials.absLevel }, true, true)
  );
  world.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, 150 / 3.6);
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  const C = InputCommand.f;
  const P = CarPoseFrame.f;
  const pose = (k: number) => dv.getFloat64(SAB_POSES_OFFSET + P.pos.offset + 8 * k, true);
  const quat = (k: number) => dv.getFloat64(SAB_POSES_OFFSET + P.quat.offset + 8 * k, true);
  const vel = (k: number) => dv.getFloat32(SAB_POSES_OFFSET + P.vel.offset + 4 * k, true);
  let seq = 0;
  return {
    step(throttle, brake, steer) {
      image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
      dv.setUint32(SAB_CMD_OFFSET + C.seq.offset, ++seq, true);
      dv.setFloat64(SAB_CMD_OFFSET + C.frame_dt_s.offset, DT, true);
      dv.setFloat32(SAB_CMD_OFFSET + C.throttle.offset, throttle, true);
      dv.setFloat32(SAB_CMD_OFFSET + C.brake.offset, brake, true);
      dv.setFloat32(SAB_CMD_OFFSET + C.steer.offset, steer, true);
      dv.setUint32(SAB_CMD_OFFSET + C.folded_frames.offset, 1, true);
      world.step_500hz(image, 1);
      return {
        x: pose(0),
        y: pose(1),
        z: pose(2),
        q: [quat(0), quat(1), quat(2), quat(3)],
        vx: vel(0),
        vz: vel(2),
        hub: [0, 1, 2, 3].map((w) => dv.getFloat32(SAB_POSES_OFFSET + P.wheel_hub_y.offset + 4 * w, true)),
        surf: [0, 1, 2, 3].map((w) => dv.getUint8(SAB_POSES_OFFSET + P.surface_codes.offset + w)),
        gear: dv.getInt8(SAB_HUD_OFFSET + HudFrame.f.gear.offset),
      };
    },
    free: () => world.free(),
  };
}

function tsCar(track: BuiltTrackData, root: THREE.Object3D, s: number, lateral: number): Car {
  const sim = createAmgGt3Sim(track, root);
  sim.assistPreset = "semi_pro";
  sim.resetToStartGrid(false);
  sim.teleportToDistance(s, 150 / 3.6, lateral);
  return {
    step(throttle, brake, steer) {
      const t = sim.step(DT, { throttle, brake, analogSteer: steer });
      const p = sim.worldPosition;
      const q = sim.worldQuaternion;
      return {
        x: p.x,
        y: p.y,
        z: p.z,
        q: [q.x, q.y, q.z, q.w],
        vx: sim.worldVelocity.x,
        vz: sim.worldVelocity.z,
        hub: [NaN, NaN, NaN, NaN],
        surf: (t.wheelSurfaces ?? []).map((k) => Math.max(0, SURFACE_CODES.indexOf(k as TrackSurfaceKind))),
        gear: t.gear,
      };
    },
  };
}

async function main(): Promise<void> {
  const raw = JSON.parse(readFileSync(path.join(ROOT, `public/tracks/${LAYOUT}/track_data.json`), "utf8")) as RawTrackJson;
  setActiveTrack(LAYOUT, raw);
  const track = getActiveTrackData();
  const L = track.totalLengthM;
  // The layout's own model; RISE's short layout has none of its own and runs on the full circuit's
  const own = path.join(ROOT, `public/tracks/${LAYOUT}/${LAYOUT}.glb`);
  const root = loadGlbGeometry(existsSync(own) ? own : path.join(ROOT, "public/tracks/rwanda_official/rwanda_official.glb"));
  const { ground, walls } = trackColliders(root);
  if (!ground) throw new Error("no road collider");

  // 400 m before the line on the racing line, at 150 km/h along it
  const s0 = L - 400;
  const at0 = track.getSampleAtDistance(s0);
  const p0 = at0.racingLinePos!;
  const car = TS ? tsCar(track, root, s0, at0.racingLineOffset) : await v4Car(ground, walls, p0.x, p0.y, p0.z, Math.atan2(at0.tangent.x, at0.tangent.z));

  // The last three steps' body-corner and hub heights, for second differences
  const hist: { body: number[]; hub: number[] }[] = [];
  const samples: Sample[] = [];
  let hint: number | undefined = s0;
  let lastS = s0;
  let recording = false;
  let lapDone = false;
  let lapStartT = 0;
  let throttle = 0.5;
  let brake = 0;
  let steer = 0;
  let maxOff = 0;
  let maxOffS = 0;
  /** Lap distance where a wheel was off the drivable surfaces (grass or gravel), each 10 m once */
  const offAt = new Set<number>();
  for (let i = 0; i < 500 * 260 && !lapDone; i++) {
    const t = i * DT;
    const st = car.step(throttle, brake, steer);
    const { x, y, z } = st;
    const [qx, qy, qz, qw] = st.q;
    // The car's +Z (forward) and +X (left) in the world, and the world height of a point in the car's frame
    const fwd = [2 * (qx * qz + qw * qy), 2 * (qy * qz - qw * qx), 1 - 2 * (qx * qx + qy * qy)];
    const left = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qw * qz), 2 * (qx * qz - qw * qy)];
    const body = CORNER_AT.map(([cx, cz]) => y + left[1] * cx + fwd[1] * cz);
    const hub = st.hub;
    hist.push({ body, hub });
    if (hist.length > 3) hist.shift();

    const pr = track.projectWorldToTrack(x, z, hint);
    hint = pr.s;
    if (recording && Math.abs(pr.lateralOffset) > maxOff) {
      maxOff = Math.abs(pr.lateralOffset);
      maxOffS = pr.s;
    }
    const v = Math.hypot(st.vx, st.vz);
    // Pure pursuit on the racing line
    const look = 7 + 0.45 * v;
    const tp = track.getSampleAtDistance(pr.s + look).racingLinePos!;
    const dx = tp.x - x;
    const dz = tp.z - z;
    const lat = dx * left[0] + dz * left[2];
    const lon = dx * fwd[0] + dz * fwd[2];
    const delta = Math.atan((2 * Math.sin(Math.atan2(lat, lon)) * 2.7) / Math.hypot(dx, dz));
    steer = Math.max(-1, Math.min(1, -delta / 0.3));
    let vt = 90;
    const reach = (v * v) / 22 + 40;
    for (let d = 0; d <= reach; d += 5) {
      const k = Math.abs(track.sampleCurvatureAtDistance ? track.sampleCurvatureAtDistance(pr.s + d) : track.getSampleAtDistance(pr.s + d).curvature);
      const vl = k > 1e-4 ? Math.sqrt(12 / k) : 90;
      vt = Math.min(vt, Math.sqrt(vl * vl + 22 * d));
    }
    const e = vt - v;
    throttle = e > 0 ? Math.min(1, 0.35 + e * 0.25) : 0;
    brake = e < -1.5 ? Math.min(1, (-e - 1.5) * 0.25) : 0;

    // The lap: from the first crossing of the line to the next
    const crossed = pr.s < lastS - L / 2;
    lastS = pr.s;
    if (crossed) {
      if (recording) lapDone = true;
      else {
        recording = true;
        lapStartT = t;
      }
    }
    if (recording && hist.length === 3) {
      const [a, b, c] = hist;
      const dd = (k: "body" | "hub", w: number) => (c[k][w] - 2 * b[k][w] + a[k][w]) / (DT * DT);
      const smp = track.getSampleAtDistance(pr.s);
      samples.push({
        t: t - lapStartT,
        s: pr.s,
        x,
        y,
        z,
        kmh: v * 3.6,
        body: [0, 1, 2, 3].map((w) => dd("body", w)),
        hub: [0, 1, 2, 3].map((w) => dd("hub", w)),
        road: v * v * smp.verticalCurvature,
        surf: st.surf,
        gear: st.gear,
      });
    }
  }
  car.free?.();

  // Events: runs of steps whose body residual passes the threshold at any corner (a gap of 20 ms or more ends one)
  interface Ev {
    from: Sample;
    peak: Sample;
    corner: number;
    peakBody: number;
    peakHub: number;
    steps: number;
  }
  const events: Ev[] = [];
  let cur: Ev | null = null;
  let quiet = 0;
  for (const sm of samples) {
    let worst = -1;
    let mag = 0;
    for (let w = 0; w < 4; w++) {
      const r = Math.abs(sm.body[w] - sm.road);
      if (r > mag) {
        mag = r;
        worst = w;
      }
    }
    if (mag > THRESHOLD) {
      quiet = 0;
      if (!cur) cur = { from: sm, peak: sm, corner: worst, peakBody: 0, peakHub: 0, steps: 0 };
      cur.steps++;
      if (mag > Math.abs(cur.peakBody)) {
        cur.peak = sm;
        cur.corner = worst;
        cur.peakBody = sm.body[worst] - sm.road;
      }
      cur.peakHub = Math.max(cur.peakHub, ...sm.hub.map((h) => Math.abs(h - sm.road)));
    } else if (cur && ++quiet >= 10) {
      events.push(cur);
      cur = null;
    }
  }
  if (cur) events.push(cur);

  const lapS = samples.length ? samples[samples.length - 1].t : NaN;
  const surfName = (c: number) => SURFACE_CODES[c] ?? String(c);
  const f = (v: number, d = 1) => v.toFixed(d);
  console.log(`# ${TS ? "The game's own physics" : "V4"} bump trace: AMG GT3 round ${LAYOUT} (${f(L, 0)} m)\n`);
  for (const sm of samples) if (sm.surf.some((c) => SURFACE_CODES[c] === "grass" || SURFACE_CODES[c] === "gravel")) offAt.add(Math.floor(sm.s / 10) * 10);
  console.log(`Lap ${f(lapS, 2)} s, ${samples.length} steps at 500 Hz; the car at most ${f(maxOff, 1)} m off the centreline (lap m ${f(maxOffS, 0)}); a wheel on grass or gravel at lap m ${offAt.size ? [...offAt].join(", ") : "none"}.`);
  console.log(`Events (|body − road| > ${THRESHOLD} m/s² at a corner): ${events.length}\n`);
  console.log("| # | lap m | x | y | z | km/h | corner | body − road m/s² | hub peak m/s² | ms | surfaces FL FR RL RR |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|");
  events.forEach((e, k) => {
    const p = e.peak;
    console.log(`| ${k + 1} | ${f(p.s, 0)} | ${f(p.x)} | ${f(p.y)} | ${f(p.z)} | ${f(p.kmh, 0)} | ${CORNERS[e.corner]} | ${f(e.peakBody)} | ${TS ? "–" : f(e.peakHub)} | ${e.steps * 2} | ${p.surf.map(surfName).join(" ")} |`);
  });
  const lastTurn = (raw.turns ?? []).reduce((m, t) => Math.max(m, (t as { sApprox?: number }).sApprox ?? 0), 0);
  const [from, to] = STRETCH ?? [lastTurn, L];
  console.log(STRETCH ? `\n## Lap m ${from} to ${to}, 10 m at a time\n` : `\n## Last corner (lap m ${f(lastTurn, 0)}) to the line, 10 m at a time\n`);
  console.log("| lap m | km/h | gear | road m/s² | body max |·−road| m/s² (corner) | hub max |·−road| m/s² (wheel) | surfaces |");
  console.log("|---|---|---|---|---|---|---|");
  for (let s = from; s < to; s += 10) {
    const win = samples.filter((sm) => sm.s >= s && sm.s < s + 10);
    if (!win.length) continue;
    let bm = 0;
    let bw = 0;
    let hm = 0;
    let hw = 0;
    for (const sm of win)
      for (let w = 0; w < 4; w++) {
        const b = Math.abs(sm.body[w] - sm.road);
        const h = Math.abs(sm.hub[w] - sm.road);
        if (b > bm) [bm, bw] = [b, w];
        if (h > hm) [hm, hw] = [h, w];
      }
    const mid = win[win.length >> 1];
    console.log(`| ${f(s, 0)} | ${f(mid.kmh, 0)} | ${mid.gear} | ${f(mid.road)} | ${f(bm)} (${CORNERS[bw]}) | ${TS ? "–" : `${f(hm)} (${CORNERS[hw]})`} | ${[...new Set(win.flatMap((sm) => sm.surf))].map(surfName).join(" ")} |`);
  }
  if (process.argv.includes("--json")) console.log(JSON.stringify({ layout: LAYOUT, lapS, events: events.map((e) => ({ s: e.peak.s, x: e.peak.x, y: e.peak.y, z: e.peak.z, corner: CORNERS[e.corner], bodyMs2: e.peakBody, hubMs2: TS ? null : e.peakHub })) }));
}

void main();
