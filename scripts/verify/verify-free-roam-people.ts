/**
 * The people on a free-roam city's pavements (src/lib/people, render/city-people.ts): there are more of them by day and
 * with more traffic asked for, fewer in rain and on phones, none on Low; they come and go out of sight; the same seed
 * gives the same people; a planted foot stays where it is put; a car is never touched; nothing stays behind. Then, where
 * the map's files are here, the whole map: every place one may walk or step to is pavement, on the ground and clear of
 * everything that stands there, and the figures keep to their sizes.
 *
 *   npx tsx scripts/verify/verify-free-roam-people.ts
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import * as THREE from "three";
import { hourShare, MOST_DRAWN, peoplePerKm, peopleShare } from "../../src/lib/people/level";
import { AROUND_M, DODGES, GUARD_M, PeopleSim, STANDS, type Threat, type Walker } from "../../src/lib/people/sim";
import { type PeopleJson, parseWalks, walkAt, walkPlace, type Walks } from "../../src/lib/people/walks";
import { CityPeople } from "../../src/lib/render/city-people";
import { BONE_COUNT, BONES, bakeClips, CLIPS, DUTY, strideOf } from "../../src/lib/render/people-gait";
import type { PeopleModels } from "../../src/lib/render/people-models";
import { bedShares } from "../../src/lib/audio/city/beds";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}

// --- A street of our own: a road along x, a pavement each side (z = -6 and +6), joined round at the ends ----------------
/** Edges from corners: each walkway's points every 4 m; the corridor 1.2 m wide, 1.6 m more to step aside on the side away from the road */
function street(length: number): PeopleJson {
  const corners: [number, number][] = [
    [0, -6],
    [length, -6],
    [length, 6],
    [0, 6],
  ];
  const edges = corners.map(([ax, az], i) => {
    const [bx, bz] = corners[(i + 1) % 4];
    const long = Math.hypot(bx - ax, bz - az);
    const n = Math.ceil(long / 4) + 1;
    // (which side of the way the road is on: the middle of the square)
    const road = Math.sign((bx - ax) * (0 - az) - (bz - az) * (length / 2 - ax)) as -1 | 0 | 1;
    const row = [i, (i + 1) % 4, road];
    let [px, pz] = [0, 0];
    for (let k = 0; k < n; k++) {
      const [x, z] = [Math.round((ax + ((bx - ax) * k) / (n - 1)) * 100), Math.round((az + ((bz - az) * k) / (n - 1)) * 100)];
      const far = road > 0 ? -1 : 1;
      row.push(x - px, 0, z - pz, -12, 12, far < 0 ? -44 : -28, far < 0 ? 28 : 44);
      [px, pz] = [x, z];
    }
    return row;
  });
  return { version: 1, edges, waits: [0, 2].flatMap((walk) => Array.from({ length: 12 }, (_, i) => [walk, 20 + i * 40, walk ? -90 : 90])), hides: { x: 0, z: 0, cell: 10, nx: 1, nz: 1, bits: Buffer.from([0]).toString("base64") } };
}

const FIGURES = 8;
const walks = (): Walks => parseWalks(street(500));
function crowd(seed: number, eyeX: number, w = walks()): PeopleSim {
  const sim = new PeopleSim(w, FIGURES, seed);
  sim.perKm = peoplePerKm("normal", 12.5, 0);
  sim.most = MOST_DRAWN;
  sim.eyeX = eyeX;
  sim.eyeZ = 0;
  sim.advance(0);
  return sim;
}
const on = (sim: PeopleSim): Walker[] => sim.walkers.filter((w) => w.on);
const car = (x: number, z: number, vx: number, vz = 0): Threat => {
  const long = Math.hypot(vx, vz) || 1;
  return { x, y: 0, z, dirX: vx ? vx / long : 1, dirZ: vz / long, vx, vz, turnRate: 0, halfLengthM: 2.4, halfWidthM: 1 };
};

// --- How many ---------------------------------------------------------------------------------------------------------
{
  const at = (h: number) => peoplePerKm("normal", h, 0);
  check("by day there are far more than in the small hours", at(12.5) > at(3) * 8, `${at(12.5)} and ${at(3).toFixed(1)} per km`);
  check("the hours run into one another", Array.from({ length: 240 }, (_, i) => Math.abs(hourShare(i / 10) - hourShare((i + 1) / 10))).every((d) => d < 0.08));
  check("the traffic setting: none, light, normal, heavy", peoplePerKm("off", 12, 0) === 0 && peoplePerKm("light", 12, 0) < peoplePerKm("normal", 12, 0) && peoplePerKm("normal", 12, 0) < peoplePerKm("heavy", 12, 0));
  check("few in rain", peoplePerKm("normal", 12, 0.6) < peoplePerKm("normal", 12, 0) * 0.25);
  check("none on Low; phones far fewer", peopleShare("low", false) === 0 && peopleShare("low", true) === 0 && peopleShare("high", true) <= 0.35 && peopleShare("medium", true) < peopleShare("medium", false));
}

// --- Coming and going -------------------------------------------------------------------------------------------------
{
  const sim = crowd(7, 100);
  const first = on(sim).length;
  check("the pavements round a new place are full at once", first > 8 && Math.abs(first - sim.wanted) <= 3, `${first} of ${sim.wanted}`);
  const seen = new Map(on(sim).map((w) => [w.id, { x: w.x, z: w.z }]));
  let [nearestCome, nearestGone] = [Infinity, Infinity];
  for (let step = 0; step < 30 * 25; step++) {
    sim.eyeX = 100 + step * (12 / 30);
    sim.step(1 / 30);
    const now = new Set<number>();
    for (const w of on(sim)) {
      now.add(w.id);
      if (!seen.has(w.id)) nearestCome = Math.min(nearestCome, Math.hypot(w.x - sim.eyeX, w.z - sim.eyeZ));
      seen.set(w.id, { x: w.x, z: w.z });
    }
    for (const [id, at] of seen) {
      if (now.has(id)) continue;
      nearestGone = Math.min(nearestGone, Math.hypot(at.x - sim.eyeX, at.z - sim.eyeZ));
      seen.delete(id);
    }
  }
  check("they come only beyond 115 m in the open (at 43 km/h along the street)", nearestCome >= 112, `nearest ${nearestCome.toFixed(0)} m`);
  check("...and go only as far", nearestGone >= 112, `nearest ${nearestGone.toFixed(0)} m`);
  check("...and the pavements stay peopled", on(sim).length > sim.wanted * 0.5, `${on(sim).length} of ${sim.wanted}`);
  const all = on(sim).map((w) => Math.hypot(w.x - sim.eyeX, w.z - sim.eyeZ));
  check("nobody is kept far outside", Math.max(...all) <= AROUND_M + 25, `${Math.max(...all).toFixed(0)} m`);
  sim.perKm = 0;
  sim.clear();
  check("none asked for, none there", on(sim).length === 0 && sim.count === 0);
}
{
  const [a, b] = [crowd(5, 100), crowd(5, 100)];
  for (let i = 0; i < 600; i++) {
    a.step(1 / 30);
    b.step(1 / 30);
  }
  const print = (s: PeopleSim) => on(s).map((w) => `${w.id}:${w.figure}:${w.x.toFixed(4)}:${w.z.toFixed(4)}:${w.state}`).join(" ");
  check("the same seed gives the same people, 20 s on", print(a) === print(b) && on(a).length > 5);
  check("...and another seed others", print(crowd(6, 100)) !== print(crowd(5, 100)));
}

// --- On the pavement --------------------------------------------------------------------------------------------------
{
  const sim = crowd(11, 100);
  let [off, turned, waited, nearest] = [0, 0, false, Infinity];
  const was = new Map<number, number>();
  for (let i = 0; i < 30 * 90; i++) {
    sim.step(1 / 30);
    for (const w of on(sim)) {
      // the square's four sides: |z| = 6 along x, or x = 0 / 500 across
      const d = Math.min(Math.abs(Math.abs(w.z) - 6), Math.abs(w.x), Math.abs(w.x - 500));
      off = Math.max(off, d);
      if (was.has(w.id) && was.get(w.id) !== w.walk) turned++;
      was.set(w.id, w.walk);
      if (w.state === 1) waited = true;
    }
    const kerb = on(sim).filter((w) => w.state === 1 && w.move === 0);
    for (const [k, a] of kerb.entries()) for (const b of kerb.slice(k + 1)) if (a.group !== b.group) nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.z - b.z));
  }
  check("nobody leaves the pavement's width in 90 s (the road starts 4 m in from it)", off < 2.3, `${off.toFixed(2)} m from the walkway at most`);
  check("they turn the corners onto the next walkway", turned > 0, `${turned} times`);
  check("some wait at the crossing", waited);
  check("...apart from each other, not in one another", nearest > 0.45, `${nearest.toFixed(2)} m at the nearest`);
}

// --- The car ----------------------------------------------------------------------------------------------------------
/** A car driven along the pavement itself from 80 m back; returns what happened to those ahead */
function drive(speed: number, seed: number): { near: number; dodged: number; left: number; before: number } {
  const sim = crowd(seed, 250);
  const t = car(170, 6, speed);
  sim.threats[0] = t;
  sim.threatCount = 1;
  const ahead = on(sim).filter((w) => Math.abs(w.z - 6) < 2 && w.x > 175 && w.x < 330).map((w) => w.id);
  const dodged = new Set<number>();
  let near = Infinity;
  // (who the car itself took out of sight: others walk off in the meantime, as they would anyway)
  let lost = 0;
  const remove = sim.remove.bind(sim);
  sim.remove = (w) => {
    if (w.on && ahead.includes(w.id) && Math.hypot(w.x - t.x, w.z - t.z) < 30) lost++;
    remove(w);
  };
  for (let i = 0; i < (160 / speed) * 30; i++) {
    t.x += t.vx / 30;
    sim.step(1 / 30);
    for (const w of on(sim)) {
      if (w.state === DODGES) dodged.add(w.id);
      const gap = Math.max(Math.abs(w.x - t.x) - t.halfLengthM, Math.abs(w.z - t.z) - t.halfWidthM);
      near = Math.min(near, gap);
    }
  }
  return { near, dodged: dodged.size, left: ahead.length - lost, before: ahead.length };
}
{
  let [near, dodged, slowLeft, slowBefore] = [Infinity, 0, 0, 0];
  for (const speed of [4, 8, 14, 25, 35]) {
    for (let seed = 1; seed <= 12; seed++) {
      const r = drive(speed, seed);
      near = Math.min(near, r.near);
      dodged += r.dodged;
      if (speed <= 8) [slowLeft, slowBefore] = [slowLeft + r.left, slowBefore + r.before];
    }
  }
  check("on the pavement at 14 to 126 km/h, nobody is ever within the car's margin", near >= GUARD_M - 1e-6, `nearest ${near.toFixed(2)} m`);
  check("people step or run aside", dodged > 30, `${dodged} times in 60 runs`);
  check("at a slow car they stay and get out of its way, mostly", slowLeft > slowBefore * 0.9, `${slowLeft} of ${slowBefore}`);
}
{
  const sim = crowd(3, 100);
  const w = on(sim)[0];
  w.state = STANDS;
  w.t = 100;
  sim.threats[0] = car(w.x, w.z, 0);
  sim.threatCount = 1;
  sim.step(1 / 30);
  check("someone a car is put on top of is gone at once", !w.on || w.id !== on(sim)[0]?.id);
  const still = crowd(3, 100);
  still.threats[0] = car(100, 0, 0);
  still.threatCount = 1;
  for (let i = 0; i < 300; i++) still.step(1 / 30);
  check("a car standing in the road scatters nobody", on(still).every((p) => p.state !== DODGES));
}

// --- The feet ---------------------------------------------------------------------------------------------------------
/** A grown figure's joints, arms out, as the figures' files have them */
const JOINTS: number[] = (
  [
    [0, 0.98, 0], [0, 1.09, 0], [0, 1.27, 0], [0, 1.52, 0], [0, 1.62, 0.02],
    [0.19, 1.45, 0], [0.45, 1.45, 0], [0.71, 1.45, 0], [-0.19, 1.45, 0], [-0.45, 1.45, 0], [-0.71, 1.45, 0],
    [0.1, 0.94, 0], [0.11, 0.52, 0], [0.12, 0.09, -0.02], [0.12, 0.02, 0.11], [-0.1, 0.94, 0], [-0.11, 0.52, 0], [-0.12, 0.09, -0.02], [-0.12, 0.02, 0.11],
  ] as number[][]
).flat();
{
  const figure = { joints: JOINTS };
  const clips = bakeClips(figure);
  const bone = (name: (typeof BONES)[number]) => BONES.indexOf(name);
  const moved = (frame: number, b: number, p: number[]) => {
    const k = (frame * BONE_COUNT + b) * 12;
    return [0, 1, 2].map((r) => clips[k + r * 4] * p[0] + clips[k + r * 4 + 1] * p[1] + clips[k + r * 4 + 2] * p[2] + clips[k + r * 4 + 3]);
  };
  for (const clip of ["walk", "run"] as const) {
    const { from, frames } = CLIPS[clip];
    const stride = strideOf(figure, clip);
    const ankle = bone("footL");
    const at = [JOINTS[ankle * 3], JOINTS[ankle * 3 + 1], JOINTS[ankle * 3 + 2]];
    // while it is planted flat, the ankle goes back as fast as the body goes on
    const ground: number[] = [];
    let under = 0;
    for (let i = 0; i < frames; i++) {
      const p = i / frames;
      const [, y, z] = moved(from + i, ankle, at);
      if (p > DUTY[clip] * 0.2 && p < DUTY[clip] * (clip === "walk" ? 0.6 : 0.42)) ground.push(z + stride * p);
      under = Math.min(under, y - at[1]);
    }
    const slide = Math.max(...ground) - Math.min(...ground);
    check(`${clip}: a planted foot stays where it is (a figure moved ${stride.toFixed(2)} m a cycle)`, ground.length >= 2 && slide < 0.03, `${(slide * 100).toFixed(1)} cm over ${ground.length} frames`);
    check(`${clip}: no ankle sinks`, under > -0.03, `${(under * 100).toFixed(1)} cm`);
  }
  check("every number of every frame is a number", clips.every((v) => Number.isFinite(v)));
}

// --- Drawn, heard and gone --------------------------------------------------------------------------------------------
{
  const data = () => new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  const geometry = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
    return g;
  };
  const models: PeopleModels = { figures: FIGURES, stride: Array.from({ length: FIGURES }, () => ({ walk: 1.4, run: 2.6 })), mesh: data(), anim: new THREE.DataTexture(new Float32Array(BONE_COUNT * 12), BONE_COUNT * 3, 1, THREE.RGBAFormat, THREE.FloatType), map: null, levels: [geometry(), geometry(), geometry()] };
  const people = new CityPeople(walks(), models, 9, 1);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  camera.position.set(100, 1.2, 0);
  camera.lookAt(200, 1.2, 0);
  const scene = new THREE.Scene();
  scene.add(people.draw.group);
  people.begin();
  people.frame(camera, 1 / 30, "normal", 12.5, 0);
  const drawn = () => people.draw.drawn.reduce((a, b) => a + b, 0);
  const shown = drawn();
  check("one draw a level of detail, at most 5 draws in all", people.draw.group.children.length <= 5 && shown > 5 && shown <= MOST_DRAWN, `${people.draw.group.children.length} draws, ${people.draw.drawn.join("+")} drawn`);
  const near = on(people.sim)
    .filter((w) => Math.hypot(w.x - 100, w.z) < 150)
    .sort((a, b) => Math.hypot(a.x - 100, a.z) - Math.hypot(b.x - 100, b.z))[0];
  people.sim.threats[0] = car(near.x, near.z, 0);
  people.sim.threatCount = 1;
  people.draw.update(people.sim, camera, 0);
  check("nobody a car reaches is drawn, even before the next step", drawn() < shown, `${shown} then ${drawn()}`);
  check("a crowd nearby is heard", people.crowd(near.x, near.z) > 0 && people.crowd(1e5, 1e5) === 0);
  const beds = { day: 0, night: 0, people: 0 };
  bedShares({ night: 0, rain: 0, speedMs: 0, streetM: 0, heightM: 0, crowd: 0 }, beds);
  const nobody = beds.people;
  bedShares({ night: 0, rain: 0, speedMs: 0, streetM: 0, heightM: 0, crowd: 0.8 }, beds);
  check("the city's murmur follows who is near", nobody === 0 && beds.people > 0.5, beds.people.toFixed(2));
  people.begin();
  people.frame(camera, 1 / 30, "off", 12.5, 0);
  check("the setting off: nobody", drawn() === 0 && people.sim.count === 0);
  let freed = 0;
  for (const t of [models.mesh, models.anim]) t.addEventListener("dispose", () => freed++);
  for (const g of models.levels) g.addEventListener("dispose", () => freed++);
  people.dispose();
  check("disposed: out of the scene, textures and geometries freed", scene.children.length === 0 && freed === 5, `${freed} of 5`);
}

// --- The map's own files ----------------------------------------------------------------------------------------------
async function wholeMap(): Promise<void> {
  const id = "carla_town13_slice";
  const dir = `public/tracks/${id}`;
  if (!existsSync(`${dir}/people.json`) || !existsSync(`${dir}/${id}.physics.glb`)) {
    console.log("SKIP  the map's walkways are not here");
    return;
  }
  const made = JSON.parse(readFileSync(`${dir}/people.json`, "utf8")) as PeopleJson;
  if (!made.edges) {
    console.log("SKIP  people.json is not on the ground yet (walks-ground.ts)");
    return;
  }
  const { setActiveTrack } = await import("../../src/lib/track-data");
  const { trackColliders } = await import("../../src/lib/sim/track-colliders");
  const { createGroundHit, WALL_SEGMENT_STRIDE } = await import("../../src/lib/sim/f12026-car/TrackColliderQuery");
  const { loadTrackGeometry } = await import("../lib/glb-geometry");
  const { cityObstacles } = await import("../tracks/walks-obstacles");
  const raw = JSON.parse(readFileSync(`${dir}/track_data.json`, "utf8"));
  setActiveTrack(id, raw);
  const { ground, walls } = trackColliders(loadTrackGeometry({ id, meshUrl: raw.metadata.mesh.url }));
  const grid = await cityObstacles(dir, raw);
  const seg = walls.segments;
  for (let o = 0; o < seg.length; o += WALL_SEGMENT_STRIDE) grid.line(seg[o], seg[o + 1], seg[o + 2], seg[o + 3]);
  const map = parseWalks(made);
  const hit = createGroundHit();
  const place = walkPlace();
  let [samples, road, noGround, sunk, inSomething, km] = [0, 0, 0, 0, 0, 0];
  let worst = 0;
  for (const walk of map.walks) {
    km += walk.lengthM / 1000;
    let hint = 1;
    for (let s = 0; s <= walk.lengthM; s += 0.5) {
      hint = walkAt(walk, s, hint, place);
      // (to the right of the way the walkway runs)
      for (const offset of new Set([place.lo, (place.lo + place.hi) / 2, place.hi, place.out0, place.out1])) {
        const x = place.x - place.dirZ * offset;
        const z = place.z + place.dirX * offset;
        samples++;
        // (the collider's pieces leave hairline seams a ray can pass through: a hole is one 5 cm round has too)
        if (![[0, 0], [0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05]].some(([dx, dz]) => ground!.query(x + dx, z + dz, place.y + 1, hit))) noGround++;
        else {
          if (hit.surface === "road") road++;
          const off = Math.abs(hit.height - place.y);
          worst = Math.max(worst, off);
          if (off > 0.12) sunk++;
        }
        if (grid.near(x, z, 0.15)) inSomething++;
      }
    }
  }
  const share = (n: number) => `${n} of ${samples} (${((100 * n) / samples).toFixed(3)} %)`;
  check(`the map: ${map.walks.length} walkways, ${km.toFixed(1)} km, waits ${map.waits.length}`, km > 50 && map.waits.length > 200);
  check("nowhere one may walk or step to is on the road", road <= samples * 0.0005, share(road));
  check("...or has no ground", noGround === 0, share(noGround));
  check("...or floats or sinks more than 12 cm", sunk <= samples * 0.001, `${share(sunk)}, worst ${(worst * 100).toFixed(0)} cm`);
  check("...or goes through a wall, tree, post, bench or parked car (within 15 cm of one)", inSomething <= samples * 0.001, share(inSomething));

  // The sim on the map itself, a minute round a busy place
  const sim = new PeopleSim(map, FIGURES, 4);
  sim.perKm = peoplePerKm("heavy", 12.5, 0);
  [sim.eyeX, sim.eyeZ] = [142, -676];
  sim.advance(0);
  // (the quickest of sixty seconds: the rest is whatever else the machine was doing)
  let each = Infinity;
  for (let second = 0; second < 60; second++) {
    const started = performance.now();
    for (let i = 0; i < 30; i++) sim.step(1 / 30);
    each = Math.min(each, (performance.now() - started) / 30);
  }
  check("round a junction in heavy traffic there are people, at most 120", sim.count > 30 && sim.wanted <= MOST_DRAWN, `${sim.count} (of ${sim.wanted})`);
  // (a step is one frame in two at 60 Hz)
  check("a step costs little (under 0.15 ms in its quickest second)", each < 0.15, `${each.toFixed(3)} ms`);
}

async function figuresFile(): Promise<void> {
  const file = "public/tracks/carla_town13_slice/people.glb";
  if (!existsSync(file)) {
    console.log("SKIP  the figures are not here");
    return;
  }
  const bytes = statSync(file).size;
  const compressed = file.replace(".glb", ".ktx2.glb");
  check("the figures' files are small (under 1.5 MB each)", bytes < 1.5e6 && (!existsSync(compressed) || statSync(compressed).size < 1.5e6), `${(bytes / 1024).toFixed(0)} KB`);
  const json = JSON.parse(readFileSync(file).subarray(20, 20 + readFileSync(file).readUInt32LE(12)).toString()) as { nodes: { extras?: { personFigure: number; level: number; joints: number[] }; mesh?: number }[]; meshes: { primitives: { indices: number }[] }[]; accessors: { count: number }[] };
  const most = [3000, 500, 150];
  const tris = json.nodes.filter((n) => n.extras && n.mesh !== undefined).map((n) => ({ ...n.extras!, tris: json.accessors[json.meshes[n.mesh!].primitives[0].indices].count / 3 }));
  check("eight figures at three levels", new Set(tris.map((t) => t.personFigure)).size === FIGURES && tris.length === FIGURES * 3);
  check("...each within its level's triangles", tris.every((t) => t.tris <= most[t.level]), most.map((_, l) => Math.max(...tris.filter((t) => t.level === l).map((t) => t.tris))).join(" / "));
  check("...with the joints the gait needs", tris.every((t) => t.joints.length === BONE_COUNT * 3));
}

wholeMap()
  .then(figuresFile)
  .then(() => {
    console.log(failed ? `${failed} FAILED` : "all passed");
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
