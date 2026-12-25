/**
 * Driving about in free roam: the car it is driven in (settings/car-choice.ts), apart from the circuits' one, and back
 * on the road (back-on-road.ts): the place a car goes to, the watch for one on its side or roof, who can ask for it and
 * who hears of it, its key and buttons, and the other players' view of the jump (sim/multiplayer-sync.ts).
 *
 * On small street maps made here, so no map files are needed:
 *   npx tsx scripts/verify/verify-free-roam-drive.ts
 */
import { readFileSync } from "node:fs";

// The local-only maps are in a development build only (track-registry.ts DEV_TRACKS), the road cars in the hosted one
const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "development";
env.NEXT_PUBLIC_HOSTED_CONTENT = "1";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(98)} ${detail}`);
  if (!ok) failed++;
}
const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) < eps;

const MAP = "carla_town13_slice";

async function main(): Promise<void> {
  const road = await import("../../src/lib/back-on-road");
  const { parseStreets, streetPlaceAt } = await import("../../src/lib/streets");
  const { STREET_END_M, PLACE_STEP_M } = road;

  console.log("Back on the road: the place");
  // A crossing at (0, 0): four 100 m streets, each starting 12 m from its middle. East and west are 12 m wide with
  // parking (one lane each way), north (-z) has two lanes each way, south is one-way, away from the crossing
  const crossing = parseStreets({
    version: 1,
    bounds: [-200, -200, 200, 200],
    junctions: [[0, 5, 0]],
    streets: [
      { a: 0, b: -1, widthM: 12, lanes: [1, 1], points: [12, 5, 0, 112, 5, 0] },
      { a: 0, b: -1, widthM: 12, lanes: [1, 1], points: [-12, 5, 0, -112, 5, 0] },
      { a: 0, b: -1, widthM: 15.2, lanes: [2, 2], points: [0, 5, -12, 0, 5, -112] },
      { a: 0, b: -1, widthM: 6.5, lanes: [1, 0], points: [0, 5, 12, 0, 5, 112] },
    ],
  });
  const flat = { groundY: () => 5.1, others: [] as { x: number; z: number }[] };
  const at = (x: number, z: number, lookX: number, lookZ: number, probe: Parameters<typeof road.placeOnRoad>[5] = flat) => road.placeOnRoad(crossing, x, z, lookX, lookZ, probe);
  const east = at(60, 30, 0.3, -1)!;
  check("off the road, the nearest street beside it, on the ground there", east.street === 0 && near(east.x, 60) && near(east.y, 5.1), JSON.stringify(east));
  check("... in the right-hand lane of the way it looked, in the middle of the driving lane, not the parking", east.dirX === 1 && near(east.z, 1.5), `z ${east.z}`);
  const back = at(60, 30, -0.3, -1)!;
  check("... or of the other way, when it looked that way", back.dirX === -1 && near(back.z, -1.5), `z ${back.z}`);
  const wide = at(-9, -60, 0.1, -1)!;
  check("two lanes each way: the outer one", wide.street === 2 && wide.dirZ === -1 && near(wide.x, 4.5), `x ${wide.x}`);
  const oneWay = at(3, 60, 0, -1)!;
  check("a one-way street: its own way round, whatever way it looked, down its middle", oneWay.street === 3 && oneWay.dirZ === 1 && near(oneWay.x, 0), JSON.stringify(oneWay));
  const atEnd = at(111, 4, 1, 0)!;
  check("never at the very end of a street", near(atEnd.x, 112 - STREET_END_M), `x ${atEnd.x}`);

  const inMiddle = [
    { look: [1, 0.1], street: 0 },
    { look: [-1, 0.1], street: 1 },
    { look: [0.1, -1], street: 2 },
    { look: [0.1, 1], street: 3 },
  ].map(({ look, street }) => {
    // (a little into the junction on the side it is going to)
    const p = at(look[0] * 2, look[1] * 2, look[0], look[1])!;
    return { ok: p.street === street && near(p.s, STREET_END_M) && Math.hypot(p.x, p.z) >= 12 + STREET_END_M - 1e-3, p };
  });
  check("in a junction: onto the street it was making for, clear of the junction", inMiddle.every((r) => r.ok), inMiddle.map((r) => `${r.p.street}@${r.p.s.toFixed(0)}`).join(" "));
  const across = at(4, -6, 1, 0.2)!;
  check("... even from nearer the end of a street that crosses its way", across.street === 0, `street ${across.street}`);
  const beyond = at(1, -11, 1, 0.2)!;
  check("... but not from the mouth of that street", beyond.street === 2, `street ${beyond.street}`);

  const standing = (x: number, z: number) => ({ x, z });
  const ahead = at(60, 30, 1, 0, { ...flat, others: [standing(60, 1.5)] })!;
  const behind = at(60, 30, 1, 0, { ...flat, others: [standing(61, 1.5)] })!;
  check("a car already there: the nearest place clear of it, ahead first", near(ahead.x, 60 + PLACE_STEP_M) && near(ahead.z, 1.5) && near(behind.x, 60 - PLACE_STEP_M), `x ${ahead.x} ${behind.x}`);
  const beside = at(60, 30, 1, 0, { ...flat, others: [standing(60, -1.5)] })!;
  check("a car in the lane beside takes nothing", near(beside.x, 60));
  const row = at(60, 30, 1, 0, { ...flat, others: [60, 68, 76, 84, 92, 100, 108].map((x) => standing(x, 1.5)) })!;
  check("a queue ahead to the end of the street: behind it", row.street === 0 && row.x <= 52 + 1e-3 && row.dirX === 1, `x ${row.x}`);
  const full = at(60, 30, 1, 0, { ...flat, others: Array.from({ length: 13 }, (_, i) => standing(12 + i * 8, 1.5)) })!;
  check("a street with no place left: another one", full.street !== 0, `street ${full.street}`);

  const hole = at(60, 30, 1, 0, { ...flat, groundY: (x) => (x > 50 && x < 70 ? null : 5) })!;
  check("no ground on a stretch: past it, all of the car on the ground", hole.x >= 72 && hole.street === 0, `x ${hole.x}`);
  const bridge = at(60, 30, 1, 0, { ...flat, groundY: (x) => (x > 50 && x < 70 ? 12 : 5) })!;
  check("a bridge over a stretch: not up on it", bridge.x >= 72 && near(bridge.y, 5), `x ${bridge.x} y ${bridge.y}`);
  check("no ground anywhere: no place", at(60, 30, 1, 0, { ...flat, groundY: () => null }) === null);
  const bend = parseStreets({ version: 1, bounds: [0, 0, 1, 1], junctions: [], streets: [{ a: -1, b: -1, widthM: 7, lanes: [1, 1], points: [0, 0, 0, 40, 0, 0, 40, 0, 40, 0, 0, 40] }] });
  const round = road.placeOnRoad(bend, 20, 1, 1, 0, { groundY: () => 0, others: [8, 12, 20, 28, 36].map((x) => standing(x, 1.5)).concat([standing(38.5, 4), standing(38.5, 12)]) })!;
  check("past a bend it still faces along its own lane, not turned round halfway", round !== null && near(round.dirZ, 1) && near(round.x, 38.5), JSON.stringify(round));
  const again = at(east.x, east.z, east.dirX, east.dirZ)!;
  check("asked again from there: the same place", near(again.x, east.x) && near(again.z, east.z) && again.dirX === east.dirX);
  check("no streets: no place", road.placeOnRoad({ ...crossing, streets: [] }, 0, 0, 1, 0, flat) === null);
  check("the street's own direction is a unit one", near(Math.hypot(streetPlaceAt(crossing.streets[2], 30).dirX, streetPlaceAt(crossing.streets[2], 30).dirZ), 1));

  console.log("On its side or its roof");
  const lie = (up: (t: number) => number, x: (t: number) => number, forS: number) => {
    const watch = new road.LyingCarWatch();
    for (let t = 0; t < forS; t += 0.02) if (watch.step(0.02, up(t), x(t), 0)) return t;
    return null;
  };
  const roof = lie(() => -1, () => 5, 10);
  check("on its roof and still: after a few seconds", roof !== null && near(roof, road.LYING_S, 0.1), `${roof?.toFixed(2)} s`);
  const side = lie(() => 0.05, () => 5, 10);
  check("on its side too", side !== null && near(side, road.LYING_S, 0.1));
  const slides = lie(() => -1, (t) => (t < 4 ? t * 6 : 24), 10);
  check("still sliding on it: only once it has stopped", slides !== null && slides > 4 + road.LYING_S - 0.5, `${slides?.toFixed(2)} s`);
  check("on its wheels, on a steep bank or for a moment in the air: never", lie(() => 0.8, () => 5, 60) === null && lie((t) => (t % 4 < 2 ? 0.1 : 1), () => 5, 60) === null);

  console.log("Asking for it, and hearing of it");
  check("no drive on: nothing to put back", road.putBackOnRoad() === false);
  let moves = 0;
  const takeBack = road.setRoadMover(() => ++moves > 0);
  const heard: string[] = [];
  const stop = road.onBackOnRoad((p) => heard.push(`${p.reason}@${p.street}`));
  check("the drive's mover is asked", road.putBackOnRoad() && moves === 1);
  road.announceBackOnRoad({ ...east, reason: "fell" });
  stop();
  road.announceBackOnRoad({ ...east, reason: "asked" });
  check("a listener hears of each, why and where, until it stops", heard.join() === "fell@0", heard.join());
  const next = road.setRoadMover(() => true);
  takeBack();
  check("a drive that ends after the next has begun leaves the next one's", road.putBackOnRoad());
  next();
  check("... and the last one leaves none", !road.putBackOnRoad());

  console.log("Its key and buttons");
  const { DEFAULT_KEY_BINDINGS, KEY_ACTIONS, KEY_LAYOUTS, PAD_ACTIONS, PAD_LAYOUTS } = await import("../../src/lib/input/bindings");
  const { defaultPlayerSettings, parsePlayerSettings } = await import("../../src/lib/settings/player-settings");
  const key = DEFAULT_KEY_BINDINGS.backOnRoad[0];
  check("Back on the road is a keyboard action and a controller action", KEY_ACTIONS.some((a) => a.id === "backOnRoad") && PAD_ACTIONS.some((a) => a.id === "backOnRoad"));
  const clash = Object.entries(KEY_LAYOUTS).flatMap(([id, keys]) => Object.entries(keys).filter(([a, codes]) => a !== "backOnRoad" && codes.includes(key)).map(([a]) => `${id}: ${a}`));
  check("its key is free on both keyboard layouts", clash.length === 0, `${key} ${clash.join()}`);
  check("no controller layout has a button free for it: Restart, held, does it", Object.values(PAD_LAYOUTS).every((l) => l.buttons.backOnRoad === null && l.buttons.restart !== null));
  const old = JSON.parse(JSON.stringify(defaultPlayerSettings()));
  delete old.keys.backOnRoad;
  delete old.padButtons.backOnRoad;
  const parsed = parsePlayerSettings(old);
  check("settings saved before it: the default key, no button", parsed.keys.backOnRoad[0] === key && parsed.padButtons.backOnRoad === null);
  old.keys.camera = [key];
  check("... and a player who has that key on something else keeps it there", parsePlayerSettings(old).keys.camera[0] === key && !parsePlayerSettings(old).keys.backOnRoad.includes(key));

  console.log("Free roam's car");
  const { carById } = await import("../../src/lib/cars/car-registry");
  const stored = new Map<string, string>();
  const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
  const page = { location: { search: "" }, localStorage: storage };
  Object.assign(globalThis, { window: page, localStorage: storage });
  // A page of its own each time: the module remembers which map the page opened on
  const openPage = (search = "") => {
    page.location.search = search;
    delete require.cache[require.resolve("../../src/lib/settings/car-choice")];
    return require("../../src/lib/settings/car-choice") as typeof import("../../src/lib/settings/car-choice");
  };
  let choice = openPage();
  check("the first time, a road car, while the circuits open with theirs", carById(choice.loadCarChoice(true)).classId === "road" && choice.loadCarChoice(false) === "lc26", choice.loadCarChoice(true));
  choice.saveCarChoice("amg-gt3", false);
  check("a car picked on a circuit changes nothing in free roam", choice.loadCarChoice(false) === "amg-gt3" && choice.loadCarChoice(true) === "vw-scirocco-gtx");
  choice.saveCarChoice("liana", true);
  check("a car picked in free roam is the next one there, and the circuits keep theirs", choice.loadCarChoice(true) === "liana" && choice.loadCarChoice(false) === "amg-gt3");
  stored.set("librecorsa.freeRoamCar", "no-such-car");
  check("a saved car this copy doesn't have: the first one again", choice.loadCarChoice(true) === "vw-scirocco-gtx");
  choice = openPage("?car=lc25");
  check("a link's car to a circuit isn't put on the streets", choice.loadCarChoice(false) === "lc25" && choice.loadCarChoice(true) === "vw-scirocco-gtx");
  choice = openPage("?car=lc25");
  check("... a link that opens free roam has its own", choice.loadCarChoice(true) === "lc25");
  const { KEY_CLASSES } = await import("../../src/lib/account/save-model");
  const { STORAGE_KEYS } = await import("../../src/components/settings/storage");
  check("its key goes with the account's save and is in the list of saved data", KEY_CLASSES["librecorsa.freeRoamCar"] === "synced" && STORAGE_KEYS.some((k) => k.key === "librecorsa.freeRoamCar"));

  console.log("The other players' view");
  const { setActiveTrack } = await import("../../src/lib/track-data");
  const { MultiplayerSyncManager } = await import("../../src/lib/sim/multiplayer-sync");
  const { encodeState, stateInfoJson } = await import("../../src/lib/net/wire");
  type Raw = Parameters<typeof setActiveTrack>[1];
  const raw = { metadata: { lengthMeters: 1000, baseAltitudeM: 0 }, samples: [{}], drsZones: [], cameras: [], spawnGrid: [], turns: [] } as unknown as Raw;
  /** A car that stands, then is put `jumpM` aside: how many drawn frames show it on the way there */
  const onTheWay = (trackId: string, jumpM: number): number => {
    setActiveTrack(trackId, raw);
    let clock = 0;
    const m = new MultiplayerSyncManager({ clock: () => clock });
    const inner = m as unknown as { takePeerState(id: string, bytes: Uint8Array): void };
    m.setPeerRttMs("p1", 40);
    const local = { driverCode: "TST", teamColorHex: "#00FF00", pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 0, brake: 0, trackS: 0, speedKmh: 0 } as Parameters<typeof m.update>[1];
    let between = 0;
    let seq = 0;
    for (let t = 0; t < 4000; t += 1000 / 60) {
      clock = t;
      const x = t > 2000 ? jumpM : 0;
      const packet = { peerId: "p1", driverCode: "ONE", teamColorHex: "#FF0000", timestampMs: Math.max(0, t - 20), seq: ++seq, pos: [x, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 0, brake: 0, trackS: 0, speedKmh: 0 } as unknown as Parameters<typeof encodeState>[0];
      inner.takePeerState("host", new Uint8Array(encodeState(packet, stateInfoJson(packet))));
      for (const p of m.update(t, local)) if (p.position.x > 0.05 && p.position.x < jumpM - 0.05) between++;
    }
    return between;
  };
  const streets = [6, 10, 14, 40].map((d) => onTheWay(MAP, d));
  check("in free roam a car put back on the road is there at once, however near", streets.every((n) => n === 0), streets.join(" "));
  const circuit = [6, 10, 14, 40].map((d) => onTheWay("rwanda_official", d));
  check("on a circuit a correction glides as before, and only a far one jumps", circuit.slice(0, 3).every((n) => n > 5) && circuit[3] === 0, circuit.join(" "));

  console.log("The drive");
  const session = readFileSync("src/lib/drive-session.ts", "utf8");
  check("nothing but a free-roam map has streets to go back to", /const streets = freeRoam \? activeStreets\(\) : null;/.test(session));
  check("V4's own car is moved and repaired, its tyres and fuel kept, and only a wreck or an empty tank gets a new one",
    /v4CarMoved = !asNew;/.test(session) && /if \(!asNew\) \{\s*v4Play\?\.moveCar\(at\);\s*v4Play\?\.servicePit\(\{ newSet: false, repair: true \}\);\s*\}/.test(session));

  console.log(failed ? `\n${failed} check(s) failed` : "\nall free roam drive checks passed");
  if (failed) process.exit(1);
}

void main();
