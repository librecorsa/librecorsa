/**
 * The spectators along a hill climb's road: where they stand, how many are drawn, what they stand in and on, and their
 * cheer.
 *
 *   npx tsx scripts/verify/verify-roadside-crowd.ts
 */
import * as THREE from "three";
import { createCrowds, type Crowds, type CrowdUniforms } from "../../src/lib/render/crowds";
import { drawnMeshes, placeRoadsideCrowd, ROADSIDE_BUDGET, settleOnModel, type RoadsidePerson } from "../../src/lib/render/roadside-crowd";
import type { GroundHit, GroundQuery } from "../../src/lib/sim/f12026-car/TrackColliderQuery";
import { inDeadZone, type BuiltTrackData } from "../../src/lib/track-data";
import type { TrackSamplePoint } from "../../src/types/f1";
import { createFlatTestTrack } from "../lib/flat-track";
import { makeTestHill, TEST_HILL } from "../lib/test-hill";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
  if (!ok) failures.push(name);
};

// ── Made-up courses ────────────────────────────────────────────────────────────────────────────────────────────────
interface Line {
  ds: number;
  n: number;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  z: ArrayLike<number>;
  tx: ArrayLike<number>;
  tz: ArrayLike<number>;
  width: number;
  /** Barrier line from the centreline (m), as the track data has it */
  wall: (s: number, side: 1 | -1) => number;
  course: BuiltTrackData["pointToPoint"];
}

/** Track data of a line: a sample at every point, the ones between interpolated */
function trackOf(line: Line): BuiltTrackData {
  const lengthM = line.n * line.ds;
  const wrap = (s: number) => ((s % lengthM) + lengthM) % lengthM;
  const sampleAt = (s: number): TrackSamplePoint => {
    const w = wrap(s);
    const i = Math.floor(w / line.ds) % line.n;
    const j = (i + 1) % line.n;
    // (the loop's ends don't meet: nothing is interpolated across a jump)
    const jump = Math.hypot(line.x[j] - line.x[i], line.z[j] - line.z[i]) > line.ds * 1.5;
    const f = jump ? 0 : w / line.ds - i;
    const mix = (a: ArrayLike<number>) => a[i] + (a[j] - a[i]) * f;
    const tangent = new THREE.Vector3(mix(line.tx), 0, mix(line.tz)).normalize();
    return {
      index: i, s: w, t: w / lengthM,
      position: new THREE.Vector3(mix(line.x), mix(line.y), mix(line.z)),
      tangent, normal: new THREE.Vector3(0, 1, 0), binormal: new THREE.Vector3(-tangent.z, 0, tangent.x),
      bankingRad: 0, width: line.width, curvature: 0, verticalCurvature: 0, slopeSin: 0, sector: 1, turnNumber: 0, turnName: "",
      runoffStyle: "main_straight", kerbLeft: false, kerbRight: false, drsZone: false, racingLineOffset: 0, optimalSpeedKmh: 100, brakingZone: 0,
      wallLeftM: line.wall(w, -1), wallRightM: line.wall(w, 1),
    };
  };
  const project = (x: number, z: number) => {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < line.n; i++) {
      const d = (line.x[i] - x) ** 2 + (line.z[i] - z) ** 2;
      if (d < bestD) [best, bestD] = [i, d];
    }
    const along = (x - line.x[best]) * line.tx[best] + (z - line.z[best]) * line.tz[best];
    const s = wrap(best * line.ds + Math.max(-line.ds / 2, Math.min(line.ds / 2, along)));
    const sample = sampleAt(s);
    return { sample, s, lateralOffset: (x - sample.position.x) * sample.binormal.x + (z - sample.position.z) * sample.binormal.z, distSq: bestD };
  };
  return {
    pointToPoint: line.course,
    spawnGrid: [],
    samples: Array.from({ length: line.n }, (_, i) => sampleAt(i * line.ds)),
    totalLengthM: lengthM,
    spline: new THREE.CatmullRomCurve3([new THREE.Vector3(), new THREE.Vector3(0, 0, 1)]),
    getSampleAtDistance: sampleAt,
    projectWorldToTrack: project,
    locateWorldPoint: (x, z) => {
      const p = project(x, z);
      return { i0: p.sample.index, i1: (p.sample.index + 1) % line.n, t: 0, s: p.s, lateralH: p.lateralOffset };
    },
  };
}

/** The test hill with its climb, its barriers from 1 to 12 m past the edge, and none on the left for a while */
const HILL_HALF_M = 3.5;
const NO_WALL: readonly [number, number] = [610, 650];
function hillTrack(): BuiltTrackData {
  const { track: t } = makeTestHill();
  const y = new Float64Array(t.n);
  for (let i = 1; i < t.n; i++) y[i] = i * t.ds <= TEST_HILL.endS ? y[i - 1] + Math.tan(t.slope[i]) * t.ds : i >= t.n - 30 ? 0 : y[i - 1];
  const wall = (s: number, side: 1 | -1) => {
    if (side < 0 && s > NO_WALL[0] && s < NO_WALL[1]) return 47.8;
    // In steps, as a line of bales is
    return HILL_HALF_M + 1 + (Math.floor(s / 90) % 3) * (side > 0 ? 5.5 : 2.5);
  };
  return trackOf({ ds: t.ds, n: t.n, x: t.x, y, z: t.z, tx: t.tx, tz: t.tz, width: 2 * HILL_HALF_M, wall, course: { finishS: TEST_HILL.finishS, endS: TEST_HILL.endS, startS: TEST_HILL.lengthM - 60 } });
}

/** Up and back beside itself: two legs 18 m apart round a hairpin, the road ending at `endS` with the finish 80 m before */
function hairpinTrack(endS: number, wallM: number): BuiltTrackData {
  const ds = 2;
  const legM = 240;
  const radius = 9;
  const turnM = Math.PI * radius;
  const n = Math.round((2 * legM + turnM + 200) / ds);
  const x = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n), tx = new Float64Array(n), tz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = i * ds;
    const a = Math.min(Math.PI, Math.max(0, (s - legM) / radius));
    x[i] = -radius * (1 - Math.cos(a));
    z[i] = Math.min(s, legM) + radius * Math.sin(a) - Math.max(0, s - legM - turnM);
    tx[i] = -Math.sin(a);
    tz[i] = Math.cos(a);
  }
  // The road starts at the start line itself, and its end is short of the loop's
  return trackOf({ ds, n, x, y, z, tx, tz, width: 6, wall: () => wallM, course: { finishS: endS - 80, endS, startS: n * ds } });
}

/** The ground beside a track: the road's own height carried on out, with what `odd` says of a place */
const groundOf = (track: BuiltTrackData, odd: (s: number, lateral: number) => Partial<GroundHit> | null | undefined = () => undefined): GroundQuery => ({
  query(x, z, _probeY, out) {
    const p = track.projectWorldToTrack(x, z);
    const o = odd(p.s, p.lateralOffset);
    if (o === null) return false;
    Object.assign(out, { height: p.sample.position.y, nx: 0, ny: 1, nz: 0, surface: Math.abs(p.lateralOffset) < p.sample.width / 2 + 1.6 ? "road" : "grass", grip: 1, source: "Terrain" }, o);
    out.height = p.sample.position.y + (o?.height ?? 0);
    return true;
  },
});

/** The least room between anyone and a barrier line, over every stretch of road; and to the edge of the undriven line */
function clearances(track: BuiltTrackData, people: readonly RoadsidePerson[]): { barrier: number; edge: number; undriven: number } {
  let barrier = Infinity, edge = Infinity, undriven = Infinity;
  const ds = track.totalLengthM / track.samples.length;
  for (const p of people)
    for (const sp of track.samples) {
      const dx = p.x - sp.position.x, dz = p.z - sp.position.z;
      if (Math.abs(dx * sp.tangent.x + dz * sp.tangent.z) > ds / 2 + 0.01) continue;
      const lat = dx * sp.binormal.x + dz * sp.binormal.z;
      const past = Math.abs(lat) - sp.width / 2;
      if (inDeadZone(track.pointToPoint!, sp.s)) undriven = Math.min(undriven, past);
      else {
        const wall = lat > 0 ? sp.wallRightM! : sp.wallLeftM!;
        edge = Math.min(edge, past);
        if (wall < 40) barrier = Math.min(barrier, Math.abs(lat) - wall);
      }
    }
  return { barrier, edge, undriven };
}

// ── Where they stand ───────────────────────────────────────────────────────────────────────────────────────────────
const SEED = 77;
const hill = hillTrack();
const open = groundOf(hill);
const people = placeRoadsideCrowd(hill, open, SEED);
const course = hill.pointToPoint!;
const c = clearances(hill, people);
check("a hill climb has people along it, within the budget", people.length > 2000 && people.length <= ROADSIDE_BUDGET, people.length);
check("nobody is on the road or inside the barrier line, of any stretch", c.barrier >= 0.5 && c.edge >= 1.5, `${c.barrier.toFixed(2)} m past the barrier, ${c.edge.toFixed(2)} m past the edge`);
check("nobody is placed along the stretch with no road", c.undriven > 0.5 && people.every((p) => !inDeadZone(course, ((p.s % hill.totalLengthM) + hill.totalLengthM) % hill.totalLengthM)));
check("they line it from a little before the start to a little past the finish, both sides", ([-1, 1] as const).every((side) => {
  const s = people.filter((p) => p.side === side).map((p) => p.s);
  return Math.min(...s) < -30 && Math.min(...s) > -60 && Math.max(...s) > course.finishS + 40 && Math.max(...s) < course.finishS + 100;
}));
const toRoad = people.map((p) => {
  const sp = hill.getSampleAtDistance(p.s);
  // (0 facing straight at the road, across it)
  return Math.acos(Math.min(1, -(Math.sin(p.yaw) * sp.binormal.x + Math.cos(p.yaw) * sp.binormal.z) * p.side));
});
check("they face the road", Math.max(...toRoad) < 0.75, `at most ${((Math.max(...toRoad) * 180) / Math.PI).toFixed(0)}° off`);
check("the ground is under them", people.every((p) => Math.abs(p.y - hill.projectWorldToTrack(p.x, p.z).sample.position.y) < 1e-6));
let nearest = Infinity;
const byZ = [...people].sort((a, b) => a.z - b.z);
for (let i = 0; i < byZ.length; i++) for (let j = i + 1; j < byZ.length && byZ[j].z - byZ[i].z < 0.5; j++) nearest = Math.min(nearest, Math.hypot(byZ[i].x - byZ[j].x, byZ[i].z - byZ[j].z));
check("nobody stands in anybody else", nearest >= 0.4, `${nearest.toFixed(2)} m`);
check("nobody stands in the open where the barrier is far off", !people.some((p) => p.side < 0 && p.s > NO_WALL[0] && p.s < NO_WALL[1]));

check("the same course gives the same people", JSON.stringify(placeRoadsideCrowd(hill, open, SEED)) === JSON.stringify(people));
check("another seed gives others", JSON.stringify(placeRoadsideCrowd(hill, open, SEED + 1)) !== JSON.stringify(people));
const few = placeRoadsideCrowd(hill, open, SEED, { budget: 500 });
check("a smaller budget is held, spread over the whole course", few.length === 500 && [0, 500, 1000, 1500].every((s) => few.filter((p) => p.s >= s && p.s < s + 500).length > 40));
check("a circuit has none", placeRoadsideCrowd(createFlatTestTrack(3000, 12, 600), open, SEED).length === 0);

/** People per metre of one side of the road */
const density = (from: number, to: number, side?: 1 | -1) => people.filter((p) => p.s >= from && p.s < to && (side === undefined || p.side === side)).length / (to - from) / (side === undefined ? 2 : 1);
const straight = (density(130, 280) + density(1230, 1350) + density(1620, 1780)) / 3;
// The slow left at half distance: its outside is the right
const outside = density(985, 1040, 1);
const inside = density(985, 1040, -1);
const start = density(-10, 30);
const finish = density(course.finishS - 20, course.finishS + 20);
check("more at a corner than along the straights, most of them on its outside", outside > 1.8 * straight && outside > 1.3 * inside, `${outside.toFixed(1)} and ${inside.toFixed(1)} a metre, ${straight.toFixed(1)} along the straights`);
check("most at the start and the finish", Math.min(start, finish) > 1.2 * density(985, 1040), `${start.toFixed(1)} and ${finish.toFixed(1)} a metre of each side, ${density(985, 1040).toFixed(1)} at the corner`);
const straightBins = Array.from({ length: 30 }, (_, i) => people.filter((p) => p.side > 0 && p.s >= 130 + i * 5 && p.s < 135 + i * 5).length);
check("along a straight they stand in groups with gaps", Math.max(...straightBins) >= 10 && straightBins.filter((x) => x <= 2).length >= 3, straightBins.join(" "));
check("at the barrier first: more in the front row than behind it", [0, 1, 2].every((r) => people.filter((p) => p.row === r).length > people.filter((p) => p.row === r + 1).length));

// ── Ground that is no place to stand ───────────────────────────────────────────────────────────────────────────────
const between = (s: number, a: number, b: number) => s > a && s < b;
const broken = groundOf(hill, (s, lat) => {
  if (lat > 0 && between(s, 960, 1000)) return null;
  if (lat > 0 && between(s, 1000, 1030)) return { source: "flat" };
  if (lat > 0 && between(s, 1030, 1060)) return { height: -7 };
  if (lat < 0 && between(s, 960, 1000)) return { height: 6 };
  if (lat < 0 && between(s, 1000, 1030)) return { surface: "road" };
  if (lat < 0 && between(s, 1030, 1060)) return { ny: 0.6 };
  return undefined;
});
const rest = placeRoadsideCrowd(hill, broken, SEED);
const gap = rest.filter((p) => between(hill.projectWorldToTrack(p.x, p.z).s, 960, 1060)).length;
check("nobody without ground, far over or under the road, on a bank or on another road", gap === 0 && rest.length > 2000, `${gap} there, ${rest.length} elsewhere`);
const post = { s: 20, side: 1 as const };
const round = placeRoadsideCrowd(hill, open, SEED, { posts: [post] });
check("a marshal's post is kept clear", !round.some((p) => p.side === post.side && Math.abs(p.s - post.s) < 1.5) && round.some((p) => p.side === post.side && Math.abs(p.s - post.s) < 3));

const hairpin = hairpinTrack(500, 4.2);
const both = placeRoadsideCrowd(hairpin, groundOf(hairpin), SEED);
const h = clearances(hairpin, both);
const middle = both.filter((p) => p.x < -4.5 && p.x > -13.5 && p.z > 20 && p.z < 220).length;
check("between two legs of the road they stand behind both barriers", h.barrier >= 0.5 && middle > 50, `${middle} there, ${h.barrier.toFixed(2)} m past the nearer`);

// The second leg not driven, and where the back rows of the people beside the first would stand
const halfDriven = hairpinTrack(230, 10);
const beside = placeRoadsideCrowd(halfDriven, groundOf(halfDriven, () => ({ surface: "grass" })), SEED);
const b = clearances(halfDriven, beside);
const right = beside.filter((p) => p.side > 0).length;
check("nobody on undriven road that runs beside", b.undriven > 1.5 && b.undriven < 3 && right > 50 && right < 0.95 * (beside.length - right), `${b.undriven.toFixed(2)} m past its edge; ${right} on its side, ${beside.length - right} on the other`);

// ── On the circuit's model ─────────────────────────────────────────────────────────────────────────────────────────
const named = (g: THREE.BufferGeometry, name: string) => new THREE.Mesh(g, Object.assign(new THREE.MeshBasicMaterial(), { name }));
const model = new THREE.Group();
// The lawn, drawn 0.12 m over the colliders'; a parked car, a trunk of a forest's instances, a canopy over head height
const lawn = named(new THREE.PlaneGeometry(60, 60, 4, 4).rotateX(-Math.PI / 2).translate(0, 0.12, 0), "lawn");
const parked = named(new THREE.BoxGeometry(2, 1.4, 4).translate(0, 0.7, 0), "bodywork");
parked.position.set(5, 0, 5);
parked.rotation.y = 0.5;
const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.25, 0.25, 5, 8).translate(0, 2.5, 0), Object.assign(new THREE.MeshBasicMaterial(), { name: "oak" }), 2);
trunks.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-6, 0, 2));
trunks.setMatrixAt(1, new THREE.Matrix4().makeTranslation(400, 0, 2));
const canopy = named(new THREE.BoxGeometry(6, 1, 6).translate(-14, 3.4, 0), "leaves");
const tufts = named(new THREE.PlaneGeometry(4, 0.8).translate(12, 0.4, 0), "tall_grass");
const collider = named(new THREE.BoxGeometry(40, 4, 40), "wall");
collider.name = "Track_Collider_Wall_Left";
model.add(lawn, parked, trunks, canopy, tufts, collider);
model.updateMatrixWorld(true);
const spots: [string, number, number, boolean][] = [
  ["in the car", 5, 5, true],
  ["beside the car", 8, 5, false],
  ["in a trunk", -6, 2.1, true],
  ["beside the trunk", -6.7, 2, false],
  ["under a canopy", -14, 0, false],
  ["in the tall grass", 12, 0, false],
  ["off the lawn", 35, 0, false],
];
const places = new Float32Array(spots.flatMap(([, x, z]) => [x, 0, z, 0]));
const settled = { blocked: new Uint8Array(spots.length), groundY: new Float32Array(spots.length) };
const settling = settleOnModel(drawnMeshes(model), places, spots.map(() => 1), settled);
while (!settling.next().done);
check("whoever stands in a car or a trunk is found, nobody else", spots.every(([, , , inside], i) => Boolean(settled.blocked[i]) === inside), spots.filter((_, i) => settled.blocked[i]).map(([name]) => name).join(", "));
check("feet go onto the drawn ground, where there is any", spots.every(([name], i) => (name === "off the lawn" ? Number.isNaN(settled.groundY[i]) : Math.abs(settled.groundY[i] - 0.12) < 1e-4)));

// ── In the drawn crowd ─────────────────────────────────────────────────────────────────────────────────────────────
const CAPS = { medium: 1500, high: 4000, ultra: 9000 } as const;
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 5000);
const lookFrom = (s: number) => {
  camera.position.copy(hill.getSampleAtDistance(s).position).y += 1.2;
  const to = hill.getSampleAtDistance(s + 10).position;
  camera.lookAt(to.x, to.y + 1.2, to.z);
  camera.updateMatrixWorld(true);
};
const drawnOf = (crowds: Crowds) => (crowds.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
const world = new THREE.Group();
const van = named(new THREE.BoxGeometry(4, 2.5, 12).translate(0, 1.25, 0), "van");
const vanAt = people.find((p) => p.s > 10 && p.s < 20 && p.side > 0 && p.row === 1)!;
van.position.set(vanAt.x, vanAt.y, vanAt.z);
world.add(van);
let now = 5_000;
const crowds = createCrowds(world, hill, open, SEED)!;
const cars = [new THREE.Vector3(0, 0, 0)];
const tick = (ms = 16) => crowds.update((now += ms), camera, cars, 0);
check("the hill's crowd is in the survey", crowds.survey.roadside > 2000 && !crowds.survey.ownCrowd, crowds.survey.roadside);
lookFrom(0);
tick();
check("Low draws nobody", drawnOf(crowds) === 0 && !crowds.mesh.visible);
crowds.setTier("ultra");
for (let i = 0; i < 2000 && crowds.settled === null; i++) tick();
check("the ones in a parked van are left out", crowds.settled !== null && crowds.settled > 5 && crowds.settled < 120, crowds.settled);
const most: number[] = [];
for (const tier of ["medium", "high", "ultra"] as const) {
  crowds.setTier(tier);
  let top = 0;
  for (let s = 0; s < course.finishS; s += 60) {
    lookFrom(s);
    tick(300);
    top = Math.max(top, drawnOf(crowds));
  }
  most.push(top);
}
check("each quality draws more than the one under it, well within its limit", most[0] > 150 && most[0] < most[1] && most[1] < most[2] && most.every((x, i) => x < 0.75 * Object.values(CAPS)[i]), most.join(", "));
const look = crowds.mesh.geometry.getAttribute("aLook");
const modes = new Set(Array.from({ length: drawnOf(crowds) }, (_, i) => look.getY(i)));
check("they are drawn standing (mode 1), with the marshals among them (mode 2)", modes.has(1) && !modes.has(0) && !modes.has(3), [...modes].join());

const near = (s: number) => {
  const at = hill.getSampleAtDistance(s).position;
  return crowds.roadsideNear(at.x, at.z);
};
check("round the start there are as many as there get, fewer on a straight, none away from the road", near(10) > 0.9 && near(10) <= 1 && near(200) < 0.6 * near(10) && near(200) > 0 && crowds.roadsideNear(5000, 5000) === 0, `${near(10).toFixed(2)} and ${near(200).toFixed(2)}`);

// How a standing figure takes a passing car, by the shader's own numbers
const shader = { uniforms: {} as Record<string, unknown>, vertexShader: "#include <common>", fragmentShader: "" };
(crowds.mesh.material as THREE.Material).onBeforeCompile(shader as never, null as never);
const excite = /excite = clamp\(1\.0 - smoothstep\(([\d.]+), ([\d.]+), d\) \+ uCrowdCheer/.exec(shader.vertexShader);
const reacts = /react = clamp\(\(excite - thr \* ([\d.]+)\) \* ([\d.]+), 0\.0, 1\.0\) \* \(1\.0 - marshal\)/.exec(shader.vertexShader);
const reactAt = (d: number, shy: number, cheer = 0) => Math.min(1, Math.max(0, (Math.min(1, 1 - THREE.MathUtils.smoothstep(d, Number(excite?.[1]), Number(excite?.[2])) + cheer) - shy * Number(reacts?.[1])) * Number(reacts?.[2])));
check("a car 3 to 10 m away moves every one of them, one far off nobody", excite !== null && reacts !== null && [3, 6, 10].every((d) => reactAt(d, 1) > 0.7) && reactAt(90, 0) === 0, `the shyest ${reactAt(10, 1).toFixed(2)}`);
check("a small cheer moves a part of them, a whole one all", reactAt(500, 0.1, 0.3) > 0.5 && reactAt(500, 0.6, 0.3) === 0 && reactAt(500, 1, 1) > 0.7);

// ── The cheer ──────────────────────────────────────────────────────────────────────────────────────────────────────
const cheerNow = () => (crowds.mesh.userData.crowdUniforms as CrowdUniforms).uCrowdCheer.value;
tick();
check("no cheer of its own", cheerNow() === 0);
crowds.cheer(1);
const levels: number[] = [];
for (let i = 0; i < 600; i++) {
  tick(1000 / 60);
  levels.push(cheerNow());
}
const top = Math.max(...levels);
const topAt = levels.indexOf(top) / 60;
const over = levels.findIndex((x, i) => i > topAt * 60 && x === 0) / 60;
check("a cheer is up in under half a second and dies down over a few", top === 1 && topAt < 0.5 && over > 4 && over < 9, `${topAt.toFixed(2)} s up, over at ${over.toFixed(1)} s`);
check("it only goes up, holds and goes down", levels.every((x, i) => i === 0 || (i / 60 <= topAt ? x >= levels[i - 1] : x <= levels[i - 1])));
crowds.cheer(0.8);
for (let i = 0; i < 30; i++) tick(1000 / 60);
crowds.cheer(0.2);
tick();
check("a smaller cheer doesn't cut a bigger one short", cheerNow() === 0.8);
crowds.cheer(7);
for (let i = 0; i < 30; i++) tick(1000 / 60);
check("no cheer is over one", cheerNow() === 1);
tick(60_000);
check("a pause doesn't use it up", cheerNow() === 1);
crowds.setTier("off");
check("Low draws nobody again", drawnOf(crowds) === 0 && !crowds.mesh.visible);
crowds.dispose();
check("the next session starts quiet", cheerNow() === 0);

// ── A hill with people of its own ──────────────────────────────────────────────────────────────────────────────────
const ownWorld = new THREE.Group();
const at0 = hill.getSampleAtDistance(0).position;
ownWorld.add(named(new THREE.BoxGeometry(0.1, 2, 100).translate(at0.x - 8, at0.y + 1, at0.z), "spectators_card"));
const withOwn = createCrowds(ownWorld, hill, open, SEED)!;
check("where the circuit's own people stand nobody is added, elsewhere they are", withOwn.survey.ownCrowd && withOwn.survey.roadside < crowds.survey.roadside - 150 && withOwn.survey.roadside > 0.6 * crowds.survey.roadside, `${withOwn.survey.roadside} of ${crowds.survey.roadside}`);
withOwn.dispose();
const lap = createFlatTestTrack(3000, 12, 600);
const onLap = createCrowds(new THREE.Group(), lap, groundOf(lap, () => ({ surface: "grass" })), SEED);
check("a circuit's crowd is as it was: marshals, nobody along the road", onLap !== null && onLap.survey.roadside === 0 && onLap.survey.marshals > 0);
onLap?.dispose();

if (failures.length) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll roadside crowd checks passed");
