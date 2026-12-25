/**
 * The circuit's own TV cameras on air (src/lib/replay/circuit-cameras.ts and src/lib/render/circuit-tv.ts), on a made-up
 * lap: who films which stretch (the circuit's cameras first, the game's stations where they leave a gap or are blind),
 * no shot too short to watch, no camera too far to see anything; then a whole lap filmed by them, frame by frame: the
 * car stays in the picture, at a size worth looking at, the lens moves like a hand on a ring, and the picture is the same
 * at any frame rate and replay speed, still while the replay is paused.
 *
 * Run: npx tsx scripts/verify/verify-circuit-tv.ts
 */
import * as THREE from "three";
import { CircuitTv, ROADSIDE_ID, STATION_ID, type TvCar } from "../../src/lib/render/circuit-tv";
import { SegmentOccluder } from "../../src/lib/render/segment-occluder";
import { authoredSources, CircuitCameraPlan, type LapPoint, type TvSource } from "../../src/lib/replay/circuit-cameras";
import type { CamToolDocument } from "../../src/lib/replay/camtool/types";
import type { BuiltTrackData, TracksideTvCameraDef } from "../../src/lib/track-data";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`FAIL ${name} ${detail}`);
  }
}

// ── A lap: two 1,200 m straights and two half circles of 150 m, 250 km/h on the straights and 130 in the corners ──
const STRAIGHT = 1200;
const RADIUS = 150;
const ARC = Math.PI * RADIUS;
const LENGTH = 2 * (STRAIGHT + ARC);
interface Point extends LapPoint {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  binormal: THREE.Vector3;
  width: number;
}
function pointAt(sM: number): Point {
  const s = ((sM % LENGTH) + LENGTH) % LENGTH;
  const second = s >= STRAIGHT + ARC;
  const u = second ? s - STRAIGHT - ARC : s;
  const flip = second ? -1 : 1;
  const straight = u < STRAIGHT;
  const a = (u - STRAIGHT) / RADIUS;
  const x = straight ? u : STRAIGHT + RADIUS * Math.sin(a);
  const z = straight ? 0 : RADIUS * (1 - Math.cos(a));
  const tangent = straight ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
  const position = second ? new THREE.Vector3(STRAIGHT - x, 0, 2 * RADIUS - z) : new THREE.Vector3(x, 0, z);
  tangent.multiplyScalar(flip);
  return { position, tangent, binormal: new THREE.Vector3(-tangent.z, 0, tangent.x), width: 12, optimalSpeedKmh: straight ? 250 : 130 };
}
const samples = Array.from({ length: Math.round(LENGTH) }, (_, i) => pointAt((i / Math.round(LENGTH)) * LENGTH));
const track = { samples, totalLengthM: LENGTH } as unknown as BuiltTrackData;

const camera = (name: string, fromM: number, toM: number, position: [number, number, number], minFov = 6, maxFov = 40): TracksideTvCameraDef =>
  ({ name, position, minFov, maxFov, inPoint: fromM / LENGTH, outPoint: toM / LENGTH }) as TracksideTvCameraDef;
/** The circuit's own: the main straight, the first corner (across from a gap), and one over the start line */
const OWN: TracksideTvCameraDef[] = [
  camera("Main straight", 250, 900, [600, 4, -25]),
  camera("Turn 1", 900, 1500, [1330, 6, 40]),
  camera("Back straight", 2000, 2500, [500, 5, 325]),
  camera("Last corner", 2900, 300, [-120, 7, 60]),
];
const station = (k: number, atM: number, offM: number): TvSource => {
  const p = pointAt(atM);
  return {
    id: STATION_ID + k,
    name: "",
    authored: false,
    fromM: (atM - 200 + LENGTH) % LENGTH,
    toM: (atM + 200) % LENGTH,
    stand: [{ x: p.position.x - p.tangent.z * offM, y: 5, z: p.position.z + p.tangent.x * offM }],
    minFovDeg: 3.5,
    maxFovDeg: 42,
  };
};
const STATIONS = Array.from({ length: 10 }, (_, k) => station(k, (k * LENGTH) / 10, -18));

function secondsOf(fromM: number, toM: number): number {
  let s = 0;
  for (let m = fromM; m < toM; m += 5) s += 5 / (pointAt(m).optimalSpeedKmh / 3.6);
  return s;
}
/** The plan as shots: which camera from where, for how far and how long */
function shotsOf(doc: CamToolDocument) {
  return doc.pos.map((c, i) => {
    const next = doc.pos[(i + 1) % doc.pos.length].camera_in;
    const fromM = c.camera_in * LENGTH;
    const lengthM = ((next - c.camera_in + 1) % 1 || 1) * LENGTH;
    return { id: c.id!, fromM, lengthM, seconds: secondsOf(fromM, fromM + lengthM) };
  });
}
/** The camera on air at a place on the lap */
function filmed(doc: CamToolDocument, atM: number): number {
  return shotsOf(doc).find((x) => (atM - x.fromM + LENGTH) % LENGTH < x.lengthM)!.id;
}

// ── Who films what ──
console.log("The plan");
{
  const plan = new CircuitCameraPlan(samples, LENGTH);
  const own = authoredSources(OWN, LENGTH);
  const doc = plan.document([...own, ...STATIONS])!;
  check("the circuit's cameras film their own stretches", filmed(doc, 600) === 1 && filmed(doc, 1200) === 2 && filmed(doc, 2250) === 3 && filmed(doc, 100) === 4);
  check("the gaps between them go to the game's stations", filmed(doc, 1750) >= STATION_ID && filmed(doc, 2700) >= STATION_ID, `${filmed(doc, 1750)}, ${filmed(doc, 2700)}`);
  check("where two overlap, the one that came on last has it", filmed(doc, 280) === 1);
  const shortest = Math.min(...shotsOf(doc).map((x) => x.seconds));
  check("no shot is over before it can be watched", shortest >= 1.9, `shortest ${shortest.toFixed(1)} s`);

  const blind = plan.document([...own, ...STATIONS], (source) => (source.id !== 2 ? "clear" : "blind"))!;
  // 100 m of the main straight, 1.4 s, that neither its own camera nor a station sees
  const patch = (from: number, to: number) => (source: TvSource, cell: number) => (source.id === 1 && cell * plan.cellM > from && cell * plan.cellM < to ? "blind" : "clear");
  check("a camera keeps its shot when the car is hidden for a moment", filmed(plan.document([...own, ...STATIONS], patch(500, 540))!, 520) === 1);
  const hidden = plan.document([...own, ...STATIONS], patch(500, 680))!;
  check("hidden for longer, another one that sees it has the stretch", filmed(hidden, 590) !== 1 && filmed(hidden, 400) === 1 && filmed(hidden, 800) === 1, `${filmed(hidden, 590)}`);
  const hemmed = plan.document([...own, ...STATIONS], (source) => (source.id === 1 ? "hemmed" : "clear"))!;
  check("one with a board across its picture gives way to one without", !hemmed.pos.some((c) => c.id === 1));
  const alone = plan.document([...own, ...STATIONS], (source) => (source.id === 1 ? "hemmed" : "blind"))!;
  check("and still films what nobody else sees", filmed(alone, 600) === 1);
  check("a camera that sees nothing of its stretch is left out", !blind.pos.some((c) => c.id === 2) && blind.pos.length > 0);
  const half = plan.document([...own, ...STATIONS], (source, cell) => (source.id !== 1 || cell * plan.cellM > 420 ? "clear" : "blind"))!;
  check("one that sees the end of it comes on when it sees the car", filmed(half, 340) !== 1 && filmed(half, 600) === 1, `${filmed(half, 340)}, ${filmed(half, 600)}`);
  const far = plan.document([...authoredSources([camera("Far", 0, 3000, [600, 90, -900])], LENGTH), ...STATIONS])!;
  check("one too far from the road never goes on air", !far.pos.some((c) => c.id === 1));
  check("a circuit without cameras gets the stations alone", plan.document(STATIONS)!.pos.every((c) => c.id! >= STATION_ID));
  check("cameras its import made up don't count as its own", authoredSources([camera("TV 3", 0, 100, [0, 5, 20], 12, 48)], LENGTH).length === 0);
  check("a lap nobody can film has no plan", plan.document([]) === null);
}

// ── What a camera sees, with a wall in front of one ──
console.log("Sight lines");
{
  const wall = new THREE.Mesh(new THREE.BoxGeometry(900, 40, 2));
  wall.position.set(600, 20, -12);
  wall.updateMatrixWorld(true);
  const occluder = new SegmentOccluder();
  for (const step = occluder.build([wall]); !step.next().done; );
  const tv = new CircuitTv(track, OWN);
  tv.setStations(STATIONS);
  const had = tv.document!.pos.some((c) => c.id === 1);
  for (const step = tv.sightLines(occluder, STATIONS); !step.next().done; );
  check("a grandstand in front of a camera takes it off air", had && !tv.document!.pos.some((c) => c.id === 1));
  check("and leaves the others on", [2, 3, 4].every((id) => tv.document!.pos.some((c) => c.id === id)));
}
{
  /** The lap's plan with these things standing by the road */
  const among = (things: THREE.Mesh[], lap = track) => {
    const occluder = new SegmentOccluder();
    for (const thing of things) thing.updateMatrixWorld(true);
    for (const step = occluder.build(things); !step.next().done; );
    const tv = new CircuitTv(lap, OWN);
    tv.setStations(STATIONS);
    for (const step = tv.sightLines(occluder, STATIONS); !step.next().done; );
    return tv.document!;
  };
  const box = (size: [number, number, number], at: [number, number, number]) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size));
    mesh.position.set(...at);
    return mesh;
  };
  check("on an open circuit they stay as planned", filmed(among([box([1, 1, 1], [600, 1, 5000])]), 480) === 1);
  // Beside the main straight's camera, 2.5 m off: across the left of its picture, never over the car
  const board = among([box([0.1, 3, 2.6], [598.2, 4, -23.4])]);
  check("a board beside a camera takes it off the stretch it stands across", filmed(board, 480) !== 1, `${filmed(board, 480)}`);

  // Fences along the main straight, close to the road, with every camera of the plan behind them
  const fences = [box([1000, 30, 0.5], [600, 15, -14]), box([1000, 30, 0.5], [600, 15, 14])];
  const fenced = among(fences);
  const id = filmed(fenced, 600);
  const off = fenced.pos.find((c) => c.id === id)!.keyframes[0].interpolation.loc_y!;
  check("where no camera sees the car, one stands by the road", id >= ROADSIDE_ID, `${id}`);
  check("on this side of the fence", Math.abs(off) < 13.75, `${off.toFixed(1)} m from the middle of the road`);
  check("and nowhere else", !shotsOf(fenced).some((x) => x.id >= ROADSIDE_ID && x.fromM > 1300 && x.fromM < 2800));
  // The same fences where a hill climb has no road: nobody drives between them
  const climb = among(fences, { ...track, pointToPoint: { finishS: 60, endS: 90, startS: 1300 } } as unknown as BuiltTrackData);
  check("a stretch without a road, on a hill climb, needs none", !climb.pos.some((c) => c.id! >= ROADSIDE_ID));
}

// ── A lap on air ──
console.log("A lap on air");
interface Seen {
  t: number;
  id: number;
  cut: boolean;
  fov: number;
  position: THREE.Vector3;
  look: THREE.Vector3;
  /** The car in the picture: 0 the middle, ±1 the edge, and its share of the width */
  x: number;
  y: number;
  share: number;
}
/** Films the lap from `fromS` for `seconds`, the car at the lap's own speed, `rate` replay seconds per screen second */
function film(fps: number, rate: number, seconds: number, startM: number): Seen[] {
  const tv = new CircuitTv(track, OWN);
  tv.setStations(STATIONS);
  const out: Seen[] = [];
  let s = startM;
  let t = 0;
  const step = rate / fps;
  const car: TvCar = { position: new THREE.Vector3(), velocity: new THREE.Vector3(), s };
  const view = new THREE.PerspectiveCamera(20, 16 / 9, 0.1, 2000);
  // Where the car is at a time, the same whatever the step
  const FINE = 1 / 960;
  let done = 0;
  while (t <= seconds) {
    while (done < Math.round(t / FINE)) {
      s += (pointAt(s).optimalSpeedKmh / 3.6) * FINE;
      done++;
    }
    const p = pointAt(s);
    car.position.copy(p.position);
    car.velocity.copy(p.tangent).multiplyScalar(p.optimalSpeedKmh / 3.6);
    car.s = ((s % LENGTH) + LENGTH) % LENGTH;
    const shot = tv.update(1 / fps, car, t);
    if (!shot) throw new Error(`nobody films ${car.s.toFixed(0)} m`);
    view.position.copy(shot.position);
    view.up.copy(shot.up);
    view.lookAt(shot.position.clone().addScaledVector(shot.look, 10));
    view.fov = shot.fovDeg;
    view.updateProjectionMatrix();
    view.updateMatrixWorld(true);
    const at = p.position.clone().setY(0.55).project(view);
    const nose = p.position.clone().addScaledVector(p.tangent, 2.6).setY(0.55).project(view);
    const tail = p.position.clone().addScaledVector(p.tangent, -2.6).setY(0.55).project(view);
    out.push({ t, id: shot.cameraId, cut: shot.cut, fov: shot.fovDeg, position: shot.position.clone(), look: shot.look.clone(), x: at.x, y: at.y, share: Math.abs(nose.x - tail.x) / 2 });
    t += step;
  }
  return out;
}
{
  const lap = film(60, 1, 62, 0);
  const settled = lap.filter((f, i) => i > 30);
  const outside = settled.filter((f) => Math.abs(f.x) > 0.75 || Math.abs(f.y) > 0.75);
  check("the car is in every frame of the lap", outside.length === 0, `${settled.length} frames, ${outside.length} out${outside[0] ? `, first at ${outside[0].t.toFixed(2)} s, camera ${outside[0].id}, ${outside[0].x.toFixed(2)}` : ""}`);
  const widest = Math.max(...settled.map((f) => f.share));
  check("and all of it fits", widest < 0.95, `at most ${(widest * 100).toFixed(0)} % of the width`);
  const cuts = lap.filter((f) => f.cut);
  check("every camera of the plan has its turn", new Set(cuts.map((f) => f.id)).size >= 6, `${cuts.length} shots`);
  const zooms = lap.filter((f, i) => i > 0 && !f.cut).map((f) => {
    const before = lap[lap.indexOf(f) - 1];
    return Math.abs(Math.log(Math.tan((f.fov * Math.PI) / 360) / Math.tan((before.fov * Math.PI) / 360))) * 60;
  });
  const fastest = Math.max(...zooms);
  check("the lens turns like a hand on a ring", fastest < 1.7, `at most ×${Math.exp(fastest).toFixed(1)} in a second`);
  const stands = lap.filter((f, i) => i > 0 && !f.cut && f.position.distanceTo(lap[i - 1].position) > 0.02);
  check("a camera on its tripod stays there", stands.length === 0, `${stands.length} moves`);

  const compare = (name: string, other: Seen[], everyA: number, everyB: number, limitPct: number) => {
    let worst = 0;
    let n = 0;
    for (let i = 0; i * everyA < lap.length && i * everyB < other.length; i++) {
      const a = lap[i * everyA];
      const b = other[i * everyB];
      if (a.t < 1 || a.id !== b.id) continue;
      // As shares of the picture: a degree is nothing in a wide lens and the car's length in a long one
      worst = Math.max(worst, ((a.look.angleTo(b.look) * 180) / Math.PI / a.fov) * 100);
      n++;
    }
    check(name, n > 500 && worst < limitPct, `${n} moments, at most ${worst.toFixed(1)} % of the picture's height apart`);
  };
  compare("the same picture at 120 frames a second", film(120, 1, 62, 0), 1, 2, 6);
  compare("the same picture at 30 frames a second", film(30, 1, 62, 0), 2, 1, 6);
  compare("the same picture in quarter speed", film(60, 0.25, 62, 0), 1, 4, 6);
}
{
  const tv = new CircuitTv(track, OWN);
  tv.setStations(STATIONS);
  const car: TvCar = { position: new THREE.Vector3(), velocity: new THREE.Vector3(), s: 600 };
  const at = (m: number) => {
    const p = pointAt(m);
    car.position.copy(p.position);
    car.velocity.copy(p.tangent).multiplyScalar(60);
    car.s = m;
  };
  for (let i = 0; i < 120; i++) {
    at(480 + i);
    tv.update(1 / 60, car, 10 + i / 60);
  }
  const first = tv.update(1 / 60, car, 12)!;
  const look = first.look.clone();
  const fov = first.fovDeg;
  let moved = 0;
  for (let i = 0; i < 60; i++) {
    const f = tv.update(1 / 60, car, 12)!;
    moved = Math.max(moved, f.look.angleTo(look), Math.abs(f.fovDeg - fov));
  }
  check("a paused replay holds the picture still", moved < 1e-9, `${moved}`);
  const { facing, position } = first;
  const mid = pointAt(560).position.sub(position).setY(0).normalize();
  check("it knows which way its stretch lies, for the sound", Math.abs(facing.length() - 1) < 1e-6 && facing.dot(mid) > 0.5, `${facing.dot(mid).toFixed(2)}`);
  at(1300);
  const jumped = tv.update(1 / 60, car, 30)!;
  check("a seek cuts to the camera there", jumped.cut && jumped.cameraId === 2);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
