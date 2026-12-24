/**
 * Crashes with the free-roam city's traffic: how deep a dent goes and where, what breaks, that both cars and a wall
 * leave theirs, what is told of it, what flies off, a knocked-in radiator's steam, how hard the player's own car hit a
 * wall, and the player's setting for its damage. (How it sounds: verify-free-roam-sound.ts.)
 *
 *   npx tsx scripts/verify/verify-free-roam-damage.ts
 */
import { WallKnocks } from "../../src/lib/audio/city/crashes";
import { CrashPieces, piecesOf } from "../../src/lib/render/crash-pieces";
import type { DebrisChunk, DebrisPuff } from "../../src/lib/render/offtrack-debris";
import { DRIVES, STRUCK, TrafficCar } from "../../src/lib/traffic/car";
import type { TrafficCrash } from "../../src/lib/traffic/crash";
import { BREAKS, deepest, DENT_FLOATS, dentCar, dentShift, DENTS, hurtAt } from "../../src/lib/traffic/dents";
import type { TrafficNet } from "../../src/lib/traffic/net";
import type { ParkedCars } from "../../src/lib/traffic/parked";
import { STEP_S, TrafficState } from "../../src/lib/traffic/state";
import { StruckCars } from "../../src/lib/traffic/struck";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}

const shape = (car: TrafficCar, at: Partial<TrafficCar> = {}): TrafficCar =>
  Object.assign(car, { on: true, kind: "car", lengthM: 4.6, halfWidthM: 0.92, heightM: 1.45, baseM: 2.7, massKg: 1450, dirX: 1, dirZ: 0, paint: 0.5, ...at });
const made = (at: Partial<TrafficCar> = {}) => shape(new TrafficCar(0), at);
const cm = (m: number) => `${(m * 100).toFixed(0)} cm`;

console.log("How deep");
{
  // Nose first into something, at a speed
  const nose = (ms: number, kg: number, kind: TrafficCar["kind"] = "car") => {
    const car = made({ kind });
    dentCar(car, 2.3, 0, -1, 0, ms, kg);
    return deepest(car.dents);
  };
  const speeds = [1, 3, 6, 9, 12, 16, 20, 30].map((ms) => nose(ms, Infinity));
  check("walking pace leaves nothing, and faster is deeper until there is no more to give", speeds[0] === 0 && speeds.every((d, i) => i === 0 || d >= speeds[i - 1]) && speeds[7] === speeds[6] && speeds[6] < 0.9, speeds.map(cm).join(", "));
  check("50 km/h into a wall costs a nose about half a metre", Math.abs(nose(50 / 3.6, Infinity) - 0.55) < 0.12, cm(nose(50 / 3.6, Infinity)));
  check("another car takes its half, a lorry leaves more of it to the car", nose(12, 1450) < nose(12, 9000) && nose(12, 9000) < nose(12, Infinity), [1450, 9000, Infinity].map((kg) => cm(nose(12, kg))).join(", "));
  check("nothing that is not a number gets in", [NaN, -4, 0].every((ms) => nose(ms, 1450) === 0));
}

console.log("Where");
{
  // The car looks along +z here; its left is +x
  const at = (x: number, z: number, nx: number, nz: number, ms = 14, car = made({ x: 100, z: 50, dirX: 0, dirZ: 1 })) => {
    dentCar(car, 100 + x, 50 + z, nx, nz, ms, Infinity);
    return car;
  };
  const front = at(0.5, 2.1, 0, -1);
  check("a dent sits on the outline where it was hit, and goes into the car", Math.abs(front.dents[0] - 0.5) < 1e-5 && Math.abs(front.dents[1] - 2.3) < 1e-5 && Math.abs(front.dents[2]) < 1e-5 && front.dents[3] < -0.3);
  check("the lamp on that side breaks, the other end is as new", hurtAt(front.dents, 0.65, 0.65, 2.2) > BREAKS.lamp && hurtAt(front.dents, 0.65, 0.65, -2.2) === 0);
  const side = at(0.8, 0.3, -1, 0);
  const moved = { x: 0, z: 0 };
  dentShift(side.dents, 0.92, 0.6, 0.3, moved);
  check("a door goes in, never through to the other side", side.dents[0] > 0.9 && moved.x < -0.15 && moved.x > -0.45 && Math.abs(moved.z) < 1e-5, cm(-moved.x));
  dentShift(side.dents, -0.92, 0.6, 0.3, moved);
  check("... and leaves the far door where it was", Math.abs(moved.x) < 1e-6);

  const car = at(0, 2.3, 0, -1, 7);
  const once = deepest(car.dents);
  at(0.1, 2.3, 0, -1, 7, car);
  check("the same place hit again is one dent, and deeper", car.dents[DENT_FLOATS + 2] === 0 && car.dents[DENT_FLOATS + 3] === 0 && deepest(car.dents) > once * 1.2, `${cm(once)}, ${cm(deepest(car.dents))}`);
  at(0, -2.3, 0, 1, 9, car);
  at(0.92, 0, -1, 0, 6, car);
  const full = car.dents.slice();
  const depths = (d: Float32Array) => Array.from({ length: DENTS }, (_, i) => Math.hypot(d[i * DENT_FLOATS + 2], d[i * DENT_FLOATS + 3]));
  at(-0.92, 0.5, 1, 0, 3, car);
  check("a fourth place, hardly hit, changes nothing", depths(full).every((d) => d > 0) && car.dents.every((v, i) => v === full[i]));
  const knocks = car.knocks;
  at(-0.92, 0.5, 1, 0, 14, car);
  check("... hit hard it takes the place of the shallowest, and the drawing hears of it", Math.min(...depths(car.dents)) > Math.min(...depths(full)) && car.knocks === knocks + 1);
  car.reset(9);
  check("the next car in its place in the pool is as new", car.dents.every((v) => v === 0) && deepest(car.dents) === 0);
}

console.log("Cars against cars and walls");
{
  // An empty square with a wall at x = 60
  const net = { lanes: [], junctions: 0, hides: { inside: (x: number) => x > 60 } } as unknown as TrafficNet;
  const state = new TrafficState(net, 1, 8);
  const struck = new StruckCars(
    state,
    { near: () => 0 } as unknown as ParkedCars,
    (car, vx, vz, spin) => void Object.assign(car, { mode: STRUCK, vx, vz, spin, v: 0, stillS: 0, hitAt: state.timeS }),
    () => null
  );
  const crashes: TrafficCrash[] = [];
  state.onCrash = (c) => void crashes.push({ ...c });
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += STEP_S) for (let i = 0; i < state.used; i++) if (state.cars[i].mode === STRUCK) struck.move(state.cars[i]);
  };
  const slider = shape(state.take()!, { x: 0, z: 0, mode: STRUCK, vx: 15 });
  const waiting = shape(state.take()!, { x: 9, z: 0.3, dirX: 0, dirZ: 1, mode: DRIVES, v: 0 });
  run(3);
  check("a car that slides into another leaves both bent", deepest(slider.dents) > 0.05 && deepest(waiting.dents) > 0.05, `${cm(deepest(slider.dents))}, ${cm(deepest(waiting.dents))}`);
  check("... the one in the nose, the other in the door", slider.dents[1] > 2 && slider.dents[3] < 0 && Math.abs(waiting.dents[0]) > 0.8);
  check("it is told once, with how fast they met and who", crashes.length === 1 && crashes[0].car === waiting && crashes[0].other === slider && !crashes[0].own && crashes[0].ms > 8 && crashes[0].ms < 15 && crashes[0].nx > 0.9, `${crashes.length} told, ${crashes[0]?.ms.toFixed(1)} m/s`);
  state.drop(slider);
  state.drop(waiting);
  crashes.length = 0;

  const lost = shape(state.take()!, { x: 50, z: 0, mode: STRUCK, vx: 14 });
  run(3);
  check("a wall bends it too, and is told with nobody else in it", deepest(lost.dents) > 0.2 && lost.x < 60 && crashes.length >= 1 && crashes[0].other === null && crashes[0].nx < -0.9, `${cm(deepest(lost.dents))}, ${crashes[0]?.ms.toFixed(1)} m/s`);
  crashes.length = 0;
  Object.assign(lost, { vx: 0.6, stillS: 0 });
  run(2);
  check("leaning on it is no crash", crashes.length === 0);
}

console.log("What flies off");
{
  const chunks: DebrisChunk[] = [];
  const puffs: DebrisPuff[] = [];
  const sink = { chunk: (c: DebrisChunk) => void chunks.push({ ...c }), puff: (p: DebrisPuff) => void puffs.push({ ...p }) };
  const pieces = new CrashPieces();
  pieces.ground = (x) => (x > 3 ? 0.15 : 0);
  const crash = (ms: number, more: Partial<TrafficCrash> = {}, share = 1): DebrisChunk[] => {
    chunks.length = puffs.length = 0;
    pieces.crash({ car: made({ mode: STRUCK, vx: 4 }), other: null, own: true, x: -2.3, y: 0, z: 0, nx: 1, nz: 0, ms, ...more }, sink, share, 0);
    return chunks.slice();
  };
  check("a bump breaks nothing off", crash(3).length === 0 && puffs.length === 0);
  const hard = crash(14);
  check("harder is more, up to a limit", crash(6).length < hard.length && crash(60).length === piecesOf(1e9) && piecesOf(1e9) <= 40, `${crash(6).length}, ${hard.length}, ${crash(60).length}`);
  check("a preset that throws half gets half", Math.abs(crash(14, {}, 0.5).length - hard.length / 2) <= 1);
  check("every piece starts at the car, above the road, and has a size, a speed and an end", hard.every((c) => Object.values(c).every(Number.isFinite) && Math.hypot(c.x + 2.3, c.z) < 1 && c.y > 0.2 && c.y < 1.3 && c.size > 0.005 && c.size < 0.15 && c.vy > 0 && Math.hypot(c.vx, c.vz) < 20 && c.life > 5 && c.life < 30));
  check("on a pavement they lie on the pavement", crash(14, { x: 8 }).every((c) => c.ground === 0.15));
  const reds = (list: DebrisChunk[]) => list.filter((c) => c.r > 0.3 && c.g < 0.05).length;
  let [rear, nose] = [0, 0];
  for (let i = 0; i < 20; i++) {
    rear += reds(crash(12));
    nose += reds(crash(12, { x: 2.3, nx: -1 }));
  }
  const paint = made();
  check("rear lamps are red, headlamps are not", rear > 20 && nose < rear / 4, `${rear} red pieces against ${nose}, paint ${paint.paint}`);

  // A nose pushed in
  const steams = made({ mode: STRUCK, x: 10, id: 5 });
  dentCar(steams, 12.3, 0, -1, 0, 12, Infinity);
  crash(12, { car: steams, x: 12.3, nx: -1 });
  puffs.length = 0;
  const DT = 1 / 60;
  const steamed = (from: number, to: number) => {
    puffs.length = 0;
    for (let t = from; t < to; t += DT) pieces.update(sink, t, DT);
    return puffs.length;
  };
  const [first, last, after] = [steamed(0, 5), steamed(20, 25), steamed(60, 65)];
  check("a radiator pushed in steams, less and less, and stops", first > 20 && last > 0 && last < first && after === 0, `${first}, ${last}, ${after} puffs in 5 s`);
  crash(12, { car: steams, x: 12.3, nx: -1 });
  steams.on = false;
  check("a car that is taken away takes its steam along", steamed(0, 3) === 0);
  crash(12);
  check("one hit from behind does not steam", steamed(0, 3) === 0);
}

console.log("The player's own car against a wall");
{
  const DT = 1 / 60;
  const drive = (frames: [vx: number, vz: number, touches: boolean, againstS?: number][]) => {
    const knocks = new WallKnocks();
    return frames.map(([vx, vz, t, againstS]) => knocks.step(vx, vz, t, againstS ?? 0, DT)).filter((ms) => ms > 0);
  };
  const cruise = Array.from({ length: 20 }, () => [15, 0, false] as [number, number, boolean]);
  const stop = drive([...cruise, [1, 0, false], [1, 0, true], [1, 0, true], [0.9, 0, true]]);
  check("into a wall: heard once, about as hard as the speed that went", stop.length === 1 && Math.abs(stop[0] - 14) < 1, stop.map((v) => v.toFixed(1)).join());
  const glance = drive([...cruise, [12, 4, false, 0.002], ...cruise.map(() => [12, 4, false, 0.002] as [number, number, boolean, number])]);
  check("a glance off one between two frames is heard too", glance.length === 1 && glance[0] > 4 && glance[0] < 5, glance.map((v) => v.toFixed(1)).join());
  check("braking hard is no hit, nor is rubbing along a wall", drive([...cruise, ...Array.from({ length: 60 }, (_, i) => [15 - i * 0.2, 0, i > 20] as [number, number, boolean])]).length === 0);
  check("a car put somewhere else has hit nothing", drive([...cruise, [0, 0, false], ...Array.from({ length: 15 }, () => [0, 0, false] as [number, number, boolean]), [0, 0, true]]).length === 0);
}

console.log("The setting");
{
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  void import("../../src/lib/settings/free-roam-damage").then(async ({ freeRoamDamage, saveFreeRoamDamage, subscribeFreeRoamDamage }) => {
    const { CLEARED } = await import("../../src/components/settings/storage").then(
      (m) => ({ CLEARED: m.STORAGE_KEYS.some((k: { key: string }) => k.key === "librecorsa.freeRoamDamage") }),
      () => ({ CLEARED: false })
    );
    let heard = 0;
    const off = subscribeFreeRoamDamage(() => heard++);
    const before = freeRoamDamage();
    saveFreeRoamDamage("full");
    off();
    saveFreeRoamDamage("off");
    check("hits hurt the car a little until the player says otherwise, and that is kept", before === "reduced" && freeRoamDamage() === "off" && store.get("librecorsa.freeRoamDamage") === "off" && heard === 1);
    check("its key is among those a reset clears", CLEARED);
    console.log(failed ? `\n${failed} free roam damage check(s) failed` : "\nall free roam damage checks passed");
    if (failed) process.exit(1);
  });
}
