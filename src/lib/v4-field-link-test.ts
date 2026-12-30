/**
 * V4FieldLink (node --import tsx src/lib/v4-field-link-test.ts): it puts each placed AI car into V4 (the AI track and
 * the field's line once, the car, its driver), says which cars the field may put back when stuck (driven, not held),
 * holds and frees them, says when every car is in (a race's start waits for it), leaves no car behind when the race is
 * left meanwhile, and carries on where the sim lacks a call (told once, never sent again). Where the sim has threads it
 * has the waiting cars settled on them first, and a car put on a spot again goes where it first went. On a fake V4 session
 * and RISE Motordrome's track data (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, planCheckFor, setActiveTrack, type AiPlanCheck, type RawTrackJson } from "./track-data";
import { readPlayerLines, type PlayerLines, type PlayerLinesFile } from "./sim/player-lines";
import type { V4FieldCar } from "./sim/v4-field-car";
import { DEFAULT_PLAN_GRIP, OWN_PHYSICS_PLAN_GRIP, v4PlanGrip } from "./sim/v4-plan-grip";
import type { V4DriveController } from "./v4-drive-controller";
import { aiTrackJson, fieldLine, fieldTrackJson, V4FieldLink, type V4FieldSession } from "./v4-field-link";
import { CONE_LANE_EDGES, coneLaneRangeAt } from "./sim/cone-lanes";
import { LINE_MOVE_STEP_M, V4_LINE_MOVES } from "./sim/v4-line-moves";
import type { V4SessionInput } from "./sim/transport/session-inputs";
import { modVehicleCodeOf, VEHICLE_CODES } from "./sim/transport/vehicle-codes";
import type { CarSimProfile } from "./sim/f12026-car/F12026CarSim";
import { VEHICLE_MODELS } from "./cars/vehicle-models";
import { MOD_PHYSICS_FORMAT, modSimProfile } from "./mods/mod-physics";
import { serializeCarConfigEnvelopeJson } from "./v4-aids-serializer";
import type { VehicleModelId } from "@/types/f1";
import type { SimBackend } from "./sim/transport/select-transport";
import { newV4SessionState, type V4SessionState } from "./v4-session-inputs";
import { CarStatusEntry, FieldCommand, FieldCommandView, FieldFrame, IncidentEntry, MAX_GRID_CARS, SAB_FIELD_CMD_OFFSET, SimSharedBufferView } from "./sim/transport/abi";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const id = "rwanda_official";
setActiveTrack(id, JSON.parse(readFileSync(new URL(`../../public/tracks/${id}/track_data.json`, import.meta.url), "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);

/** A fake V4 session: `has` lists the world calls this sim has; every call is logged in order */
function rig(has: ReadonlySet<string>, refuses: ReadonlySet<string> = new Set(), results: Record<string, number | string | Float32Array | Float64Array> = {}, session0: Partial<V4FieldSession> & { drawnLeadS?: number } = {}, circuit = track, backend?: SimBackend, playerLines: Promise<PlayerLines | null> | null = null, lineOf: V4FieldCar | null = null, models: VehicleModelId[] = []) {
  const calls: string[] = [];
  /** `settle_ahead`'s places, a call each, and what V4 answers (how many are still to settle) */
  const ahead: number[][] = [];
  /** Where each spawn put its car */
  const poses: { slot: number; x: number; y: number; z: number; yawRad: number; speedMs: number }[] = [];
  /** `ai_plan_limits` asks, kept apart (the call orders below are the field's own) */
  const limitAsks: number[] = [];
  /** `tyre_radii_m` asks, kept apart too: every sim here has the call, unless `has` names "!tyre_radii_m" */
  const radiusAsks: number[] = [];
  /** `set_car_fuel` calls, kept apart to inspect slot, kg, and mode */
  const fuelCalls: [number, number, number][] = [];
  /** What happens in V4 on the way: as a spawn is asked for, once V4 has the new car, as its driver goes on */
  const during: { asked?: (slot: number) => void; spawned?: (slot: number) => void; driver?: (slot: number) => void; ahead?: (places: number[]) => number } = {};
  const warned: string[] = [];
  /** Each AI line V4 was given, by its id */
  const lines = new Map<number, Float64Array>();
  /** The cars registered (code, envelope), and the code each grid place's car was last spawned by */
  const registered = new Map<number, string>();
  const spawnCodes: number[] = [];
  /** What each driver was told (`enable_ai_driver`, `set_ai_driver_json`): its place and the json */
  const drivers: [number, string][] = [];
  /** What the AI cars were told of the session (a sim with "session") */
  const inputs: V4SessionInput[] = [];
  // A real buffer: the field command is written into it, field frames are published from it
  const view = SimSharedBufferView.create(false);
  let commands = 0;
  const controller = {
    failed: null,
    disposed: false,
    transport: {
      view,
      backend,
      writeFieldCommand(write: (c: FieldCommandView) => void) {
        commands++;
        write(new FieldCommandView(view.view));
        return true;
      },
    },
    coordinator: null,
    async fieldCall(name: string, args: readonly unknown[]) {
      if (name === "tyre_radii_m") {
        radiusAsks.push(args[0] as number);
        return has.has("!tyre_radii_m") ? { applied: false, result: null } : { applied: true, result: results[name] ?? new Float64Array([0.34, 0.3525]) };
      }
      if (name === "ai_plan_limits") {
        limitAsks.push(args[0] as number);
        return has.has(name) ? { applied: true, result: results[name] ?? null } : { applied: false, result: null };
      }
      if (name === "set_car_fuel") {
        fuelCalls.push([args[0] as number, args[1] as number, args[2] as number]);
        return has.has(name) ? { applied: true, result: null } : { applied: false, result: null };
      }
      if (name === "settle_ahead") {
        const places = Array.from(args[0] as Float64Array);
        ahead.push(places);
        calls.push("settle_ahead");
        return has.has(name) ? { applied: true, result: during.ahead?.(places) ?? 0 } : { applied: false, result: null };
      }
      if (name === "enable_ai_driver") during.driver?.(args[0] as number);
      if (name === "load_ai_line") lines.set(args[0] as number, args[1] as Float64Array);
      if (name === "enable_ai_driver" || name === "set_ai_driver_json") drivers.push([args[0] as number, args[args.length - 1] as string]);
      // The first number given (a grid place, a line id), else how many arguments
      calls.push(`${name}(${typeof args[0] === "number" ? args[0] : args.length})`);
      if (refuses.has(name)) throw new Error("RuntimeError: memory access out of bounds");
      return has.has(name) ? { applied: true, result: results[name] ?? null } : { applied: false, result: null };
    },
    async sessionInput(m: V4SessionInput) {
      if (!has.has("session")) return false;
      calls.push("session");
      inputs.push(m);
      return true;
    },
    async registerCarConfigJson(code: number, json: string) {
      calls.push(`register(${code})`);
      if (refuses.has(`register(${code})`)) throw new Error("bad config");
      registered.set(code, json);
    },
    async spawnCar(slot: number, code: number, pose: { x: number; y: number; z: number; yawRad: number; speedMs: number }) {
      calls.push(`spawn(${slot})`);
      spawnCodes[slot] = code;
      poses.push({ slot, x: pose.x, y: pose.y, z: pose.z, yawRad: pose.yawRad, speedMs: pose.speedMs });
      during.asked?.(slot);
      await Promise.resolve();
      during.spawned?.(slot);
    },
  };
  const session: V4FieldSession = { controller: controller as unknown as V4DriveController, ready: true, polledLeadS: () => 0, carPoseLive: true, ...session0 };
  const quiet = { info: () => undefined, warn: (...a: unknown[]) => void warned.push(a.map(String).join(" ")) };
  return { calls, lines, registered, spawnCodes, drivers, inputs, warned, view, limitAsks, radiusAsks, fuelCalls, ahead, poses, during, commands: () => commands, link: new V4FieldLink(() => session, circuit, quiet, playerLines, lineOf, models) };
}
/** What `place` reads of a field car */
const car = (s: number) => {
  const smp = track.getSampleAtDistance(s);
  return { vehicleId: "amg-gt3", racingLineId: "gt3", worldQuaternion: { x: 0, y: 0, z: 0, w: 1 }, worldPosition: smp.position, vxMs: 0 } as unknown as V4FieldCar;
};
const settle = () => new Promise((r) => setTimeout(r, 0));

const ALL = new Set(["load_ai_track_json", "load_ai_line", "load_pit_lane_json", "enable_ai_driver", "set_page_racecraft", "set_car_hold", "retire_car", "withdraw_car", "settle_ahead", "ai_plan_limits"]);

async function main(): Promise<void> {
  // 1. A sim with the field calls: AI track and line once, then each car and its driver, in order
  {
    const { calls, link } = rig(ALL);
    link.place(3, car(100));
    link.place(4, car(120));
    await settle();
    await settle();
    check("1. the AI track, the line and the pit lane go once, before the first car", calls.slice(0, 3).join() === "load_ai_track_json(1),load_ai_line(1),load_pit_lane_json(1)", calls.join());
    check("1. each car spawned, then its driver on the page's racecraft", calls.slice(3).join() === "spawn(3),enable_ai_driver(3),set_page_racecraft(3),spawn(4),enable_ai_driver(4),set_page_racecraft(4)", calls.join());
    check("1. counted", link.stats.spawns === 2 && link.stats.drivers === 2 && link.stats.pageRacecraft === 2 && link.stats.lacking.length === 0, JSON.stringify(link.stats));
    check("1. a driven car with no hold may be put back when stuck", link.recoverable(3) && link.recoverable(4));
    check("1. a grid place with no car may not", !link.recoverable(5));

    // 2. Held, it may not; freed, it may again
    check("2. a hold is sent", await link.hold(3, 2), calls.join());
    check("2. a held car may not be put back", !link.recoverable(3) && link.recoverable(4));
    await link.hold(3, 0, 120);
    check("2. freed (FREE after 120 steps), it may again", link.recoverable(3) && calls.at(-1) === "set_car_hold(3)", calls.join());
    check("2. no hold on a grid place with no car", !(await link.hold(9, 1)));

    // 3. Placed again: not driven until its driver is on again
    link.place(4, car(400));
    check("3. placed again, not put back before its new driver is on", !link.recoverable(4));
    await settle();
    await settle();
    check("3. driven again once spawned anew, on the page's racecraft again (a spawn turns it off)", link.recoverable(4) && calls.slice(-2).join() === "enable_ai_driver(4),set_page_racecraft(4)", calls.join());

    // 4. Leaving the race takes the cars out
    link.dispose();
    await settle();
    check("4. each spawned car taken out, by both calls in this order", calls.slice(-4).join() === "withdraw_car(3),retire_car(3),withdraw_car(4),retire_car(4)", calls.join());
  }

  // 4a. The lines out of the quickest players' laps (player-lines.ts): the field drives its first car's, the Autopilot its
  // own car's, each as its own line, so the rubber under the player's hands stays on the circuit's, and each on the share
  // of grip its file gives. The circuit's own line for a car better on that, without a file, or while it isn't in
  {
    const raw = JSON.parse(readFileSync(new URL(`../../public/racing-lines/${id}.json`, import.meta.url), "utf8")) as PlayerLinesFile;
    raw.cars["amg-gt3"].ai = 1.01;
    raw.cars["bmw-m6-gt3"].ai = 0.92;
    raw.cars.lc26.ai = 0.99;
    delete raw.cars["lc-gt3"].ai;
    const file = readPlayerLines(raw, track);
    const own = file?.lineFor("amg-gt3", "gt3") ?? null;
    const has = new Set([...ALL, "disable_ai_driver"]);
    const grips = (drivers: [number, string][]) => drivers.map(([slot, json]) => `${slot}:${(JSON.parse(json) as { gripScale?: number }).gripScale}`).join();
    const { lines, calls, drivers, link } = rig(has, new Set(), {}, {}, track, undefined, Promise.resolve(file));
    check("4a. none before V4 has it", link.playersPath === null);
    link.place(1, car(100));
    for (let k = 0; k < 4; k++) await settle();
    const sent = lines.get(1) ?? new Float64Array();
    let off = 0;
    for (let i = 0; i < sent.length; i += 2) off = Math.max(off, Math.abs(sent[i + 1] - (own?.offsetM({ s: sent[i] }) ?? NaN)));
    check("4a. the field's line is the players' of its first car", own !== null && link.playersPath === own && sent.length > 32 && off < 1e-9, `${off} m off it`);
    link.drivePlayer({ vehicle: "lc26", line: "f1", coolDownCapMs: null }, 1);
    for (let k = 0; k < 4; k++) await settle();
    check("4a. the Autopilot's is its own car's", lines.get(3) === fieldLine(track, "f1", file?.lineFor("lc26", "f1")) && link.drivesPlayer(1), calls.join());
    check("4a. each on its share of grip", grips(drivers) === "1:1.01,0:0.99", grips(drivers));
    link.dispose();
    const none = async (what: string, playerLines: Promise<PlayerLines | null>, waitMs: number, vehicleId = "amg-gt3") => {
      const r = rig(has, new Set(), {}, {}, track, undefined, playerLines);
      r.link.place(1, Object.assign(car(100), { vehicleId }));
      await new Promise((done) => setTimeout(done, waitMs));
      const grip = v4PlanGrip(vehicleId as VehicleModelId, track.id, planCheckFor(vehicleId as VehicleModelId, "gt3"));
      check(`4a. ${what}: the circuit's own line, on its share`, r.lines.get(1) === fieldLine(track, "gt3") && r.link.playersPath === null && r.link.recoverable(1) && grips(r.drivers) === `1:${grip}`, grips(r.drivers));
      r.link.dispose();
    };
    await none("a car better on it", Promise.resolve(file), 20, "lc-gt3");
    await none("a circuit without a file", Promise.resolve(null), 20);
    await none("a file that doesn't come", new Promise(() => undefined), 2100);

    // A field of several cars: all of it on the line of the car named, whichever car is placed first, and each car on
    // its own share, or the lower of that line's and its own on the circuit's line where it has none on the players'.
    // On the circuit's where the named car is better on that, or has a low share on the players' and another car none
    const mixed = async (what: string, lineOf: VehicleModelId, other: VehicleModelId, line: Float64Array | undefined, want: string) => {
      const as = (vehicleId: string, s: number) => Object.assign(car(s), { vehicleId });
      const r = rig(has, new Set(), {}, {}, track, undefined, Promise.resolve(file), as(lineOf, 0), [other, lineOf]);
      r.link.place(1, as(other, 100));
      r.link.place(2, as(lineOf, 120));
      for (let k = 0; k < 6; k++) await settle();
      check(`4a. several cars, ${what}`, line !== undefined && r.lines.get(1) === line && grips(r.drivers) === want, `${grips(r.drivers)}, not ${want}`);
      r.link.dispose();
    };
    const circuits = (vehicle: VehicleModelId) => v4PlanGrip(vehicle, track.id, planCheckFor(vehicle, "gt3"));
    await mixed("all better on the players' line: the one of the player's car", "amg-gt3", "bmw-m6-gt3", fieldLine(track, "gt3", own), "1:0.92,2:1.01");
    await mixed("an AI's better on the circuit's line, the player's with its full share on the players': that one", "amg-gt3", "lc-gt3", fieldLine(track, "gt3", own), `1:${Math.min(1.01, circuits("lc-gt3") ?? DEFAULT_PLAN_GRIP)},2:1.01`);
    await mixed("... the player's with a low share on the players': the circuit's", "bmw-m6-gt3", "lc-gt3", fieldLine(track, "gt3"), `1:${circuits("lc-gt3")},2:${circuits("bmw-m6-gt3")}`);
    await mixed("all better on the players' line, the player's with a low share: still that one", "bmw-m6-gt3", "amg-gt3", fieldLine(track, "gt3", file?.lineFor("bmw-m6-gt3", "gt3")), "1:1.01,2:0.92");
    await mixed("the player's better on the circuit's line: that one", "lc-gt3", "amg-gt3", fieldLine(track, "gt3"), `1:${circuits("amg-gt3")},2:${circuits("lc-gt3")}`);
  }

  // 4b. The field's cars are drawn at the frame's time: their poses' lead is worked out in the field's frame, for the
  // poses they read then (`polledLeadS`), not car 0's drawn lead (that of the last draw's pose to the last draw's time,
  // which drew every field car a frame behind: each frame moved on by the frame before's length, back and forth)
  {
    let polled = 0.0042;
    let asked = 0;
    const { link } = rig(ALL, new Set(), {}, { drawnLeadS: 0.0123, polledLeadS: () => (asked++, polled) });
    link.frame();
    check("4b. the lead is the polled poses' at the field's frame", link.leadS === 0.0042 && asked === 1, `${link.leadS} (${asked} asked)`);
    polled = 0.0171;
    check("4b. read once a frame: the cars' reads in the frame all get the frame's", link.leadS === 0.0042 && link.leadS === 0.0042 && asked === 1, `${link.leadS}`);
    link.frame();
    check("4b. the next frame's is the next frame's", link.leadS === 0.0171 && asked === 2, `${link.leadS}`);
    link.dispose();
  }

  // 4c. The player's damage is the session's readout of V4's car 0 (the field takes it as its record of the player's car)
  {
    const verdict = { front: 0.5 } as unknown as ReturnType<V4FieldLink["playerDamage"]>;
    const { link } = rig(ALL, new Set(), {}, { damageStatus: () => verdict });
    check("4c. the field's readout of car 0 is the session's", link.playerDamage() === verdict);
    link.dispose();
    const without = rig(ALL);
    check("4c. none without one", without.link.playerDamage() === null);
    without.link.dispose();
  }

  // 4d. Where barriers stand in the road, as the engine answers the AI track: its points are 2 m apart, each edge its own
  {
    const { link } = rig(ALL, new Set(), { load_ai_track_json: new Float64Array([100, 1.5, 0, 102, 3.5, 0.25]) });
    check("4d. none before the engine has the circuit", link.roadCutAt(100) === null);
    link.place(3, car(100));
    await settle();
    await settle();
    const at = (s: number) => JSON.stringify(link.roadCutAt(s));
    check("4d. what the nearest point loses at each edge", at(100.9) === '{"left":1.5,"right":0}' && at(101.9) === '{"left":3.5,"right":0.25}', `${at(100.9)} ${at(101.9)}`);
    check("4d. none away from it", link.roadCutAt(98) === null && link.roadCutAt(104) === null, `${at(98)} ${at(104)}`);
    link.dispose();
    const older = rig(ALL);
    older.link.place(3, car(100));
    await settle();
    await settle();
    check("4d. an engine that answers nothing cuts nothing, and its cars are driven", older.link.roadCutAt(100) === null && older.link.recoverable(3));
    older.link.dispose();
  }

  // 5. A sim without the field's AI line (build 8): cars spawned, no driver, none put back; the missing call told once
  {
    const { calls, link } = rig(new Set(["load_ai_track_json"]));
    for (let slot = 1; slot <= 3; slot++) link.place(slot, car(slot * 30));
    for (let k = 0; k < 6; k++) await settle();
    check("5. every car spawned", link.stats.spawns === 3, JSON.stringify(link.stats));
    check("5. no driver asked for", !calls.some((c) => c.startsWith("enable_ai_driver")), calls.join());
    check("5. load_ai_line asked once, listed once", calls.filter((c) => c.startsWith("load_ai_line")).length === 1 && link.stats.lacking.join() === "load_ai_line", calls.join());
    check("5. no undriven car may be put back", !link.recoverable(1) && !link.recoverable(2) && !link.recoverable(3));
    check("5. a hold the sim lacks: false, and the car stays undriven", !(await link.hold(1, 2)) && link.stats.lacking.includes("set_car_hold"));
  }

  // 5a. What each car's V4 driver plans on (`ai_plan_limits`), read once its driver is on after each spawn; a sim
  // without the call: none, asked once and listed
  {
    const lim = new Float32Array([1, 2, 20, 1.5, 1.4, 0.5, 80, 2.2, 2.1, 0.2]);
    const { link, limitAsks } = rig(ALL, new Set(), { ai_plan_limits: lim });
    link.place(3, car(100));
    await settle();
    await settle();
    check("5a. a car's plan limits read once its driver is on", limitAsks.join() === "3" && link.planLimits[3] === lim && link.planLimits[4] === null, `${limitAsks.join()} ${link.planLimits[3]}`);
    link.place(3, car(300));
    await settle();
    await settle();
    check("5a. spawned anew: read again", limitAsks.join() === "3,3" && link.planLimits[3] === lim, limitAsks.join());
    const short = rig(ALL, new Set(), { ai_plan_limits: new Float32Array([1, 3, 20, 1, 1]) });
    short.link.place(2, car(100));
    await settle();
    await settle();
    check("5a. limits shorter than their rows: none taken", short.limitAsks.join() === "2" && short.link.planLimits[2] === null);
    const old = rig(new Set([...ALL].filter((n) => n !== "ai_plan_limits")));
    old.link.place(2, car(100));
    old.link.place(5, car(140));
    await settle();
    await settle();
    check("5a. a sim without ai_plan_limits: none, asked once and listed", old.limitAsks.join() === "2" && old.link.planLimits[2] === null && old.link.stats.lacking.includes("ai_plan_limits"), `${old.limitAsks.join()} ${old.link.stats.lacking.join()}`);
  }

  // 5c. Each car's tyre size as V4 runs it (`tyre_radii_m`), read after each spawn for the drawn wheels; a sim without
  // the call, or an empty grid place's empty answer: none
  {
    const r0 = new Float64Array([0.2888, 0.2888]);
    const { link, radiusAsks } = rig(ALL, new Set(), { tyre_radii_m: r0 });
    link.place(3, car(100));
    await settle();
    await settle();
    check("5c. a car's tyre radii read after its spawn", radiusAsks.join() === "3" && link.tyreR0[3] === r0 && link.tyreR0[4] === null, `${radiusAsks.join()} ${link.tyreR0[3]}`);
    link.place(3, car(300));
    await settle();
    await settle();
    check("5c. spawned anew: read again", radiusAsks.join() === "3,3" && link.tyreR0[3] === r0, radiusAsks.join());
    const empty = rig(ALL, new Set(), { tyre_radii_m: new Float64Array(0) });
    empty.link.place(2, car(100));
    await settle();
    await settle();
    check("5c. an empty answer: none taken", empty.radiusAsks.join() === "2" && empty.link.tyreR0[2] === null);
    const old = rig(new Set([...ALL, "!tyre_radii_m"]));
    old.link.place(2, car(100));
    old.link.place(5, car(140));
    await settle();
    await settle();
    check("5c. a sim without tyre_radii_m: none, asked once and listed", old.radiusAsks.join() === "2" && old.link.tyreR0[2] === null && old.link.tyreR0[5] === null && old.link.stats.lacking.includes("tyre_radii_m"), `${old.radiusAsks.join()} ${old.link.stats.lacking.join()}`);
  }

  // 5b. A sim without set_page_racecraft (before 693ec1962): each car still driven, the call told once and not sent again
  {
    const { calls, link } = rig(new Set([...ALL].filter((n) => n !== "set_page_racecraft")));
    link.place(1, car(40));
    link.place(2, car(70));
    for (let k = 0; k < 6; k++) await settle();
    check("5b. driven all the same", link.stats.drivers === 2 && link.recoverable(1) && link.recoverable(2), JSON.stringify(link.stats));
    check("5b. set_page_racecraft asked once, listed once", calls.filter((c) => c.startsWith("set_page_racecraft")).length === 1 && link.stats.lacking.join() === "set_page_racecraft" && link.stats.pageRacecraft === 0, calls.join());
  }

  // 7. The race's holds: wanted before the car is in V4, sent right after its driver; for a car in V4, sent at once
  {
    const { calls, link } = rig(ALL);
    link.place(2, car(60));
    link.setHold(2, 1);
    for (let k = 0; k < 4; k++) await settle();
    check("7. a hold asked before the spawn goes after the car and its driver", calls.slice(-4).join() === "spawn(2),enable_ai_driver(2),set_page_racecraft(2),set_car_hold(2)", calls.join());
    check("7. held: not put back when stuck", !link.recoverable(2));
    link.setHold(2, 0, 90);
    await settle();
    check("7. lights out: the FREE goes at once, and the car may be put back again", calls.at(-1) === "set_car_hold(2)" && link.recoverable(2), calls.join());
    link.setHold(0, 1);
    link.setHold(20, 1);
    await settle();
    check("7. no hold for the player's grid place or past the grid", calls.filter((c) => c === "set_car_hold(0)" || c === "set_car_hold(20)").length === 0);
  }

  // 8. A world call that throws names itself in the log (the call and its numbers), and nothing goes unhandled
  {
    const { warned, link } = rig(ALL, new Set(["set_car_hold"]));
    link.place(3, car(80));
    for (let k = 0; k < 3; k++) await settle();
    link.setHold(3, 2, 0);
    for (let k = 0; k < 3; k++) await settle();
    check("8. the refused call is named with its arguments and message", warned.some((w) => w.includes("set_car_hold(3, 2, 0) failed: RuntimeError: memory access out of bounds")), warned.join(" | "));
    check("8. then the hold's own warning", warned.some((w) => w.includes("car 3's hold was refused")), warned.join(" | "));
    check("8. a refused call is not taken for a missing one", !link.stats.lacking.includes("set_car_hold"));
  }

  // 9. Each frame: the field's targets go to V4's drivers (no cap and no bias as NaN, the bias held to ±6 m, the
  // player's place never), and V4's field frame comes back: each place's flags, damage and laps, and each contact once
  {
    const { view, link, commands } = rig(ALL);
    link.place(3, car(100));
    for (let k = 0; k < 3; k++) await settle();
    link.capMs[3] = 12.5;
    link.biasM[3] = 9;
    link.capMs[4] = Infinity;
    link.biasM[4] = -1.25;
    link.capMs[0] = 3;
    link.frame();
    const at = (f: typeof FieldCommand.f.cap_ms, i: number) => view.view.getFloat32(SAB_FIELD_CMD_OFFSET + f.offset + i * 4, true);
    check("9. a command written once a frame", commands() === 1 && link.stats.commands === 1);
    check("9. car 3: its cap, its bias held to +6 m", at(FieldCommand.f.cap_ms, 3) === 12.5 && at(FieldCommand.f.line_bias_m, 3) === 6, `${at(FieldCommand.f.cap_ms, 3)} ${at(FieldCommand.f.line_bias_m, 3)}`);
    check("9. car 4: no cap (Infinity) is NaN, its bias as set", Number.isNaN(at(FieldCommand.f.cap_ms, 4)) && at(FieldCommand.f.line_bias_m, 4) === -1.25);
    check("9. the player's place and empty places: NaN", Number.isNaN(at(FieldCommand.f.cap_ms, 0)) && Number.isNaN(at(FieldCommand.f.cap_ms, 7)) && Number.isNaN(at(FieldCommand.f.line_bias_m, 7)));

    /** Publishes a field frame: car 3's flags, damage and laps, and contacts [from, total) in the ring */
    const publish = (flags: number, total: number, from = Math.max(0, total - 32)) => {
      const slot = view.backSlot("field");
      const base = view.fieldOffset(slot);
      const dv = view.view;
      new Uint8Array(view.buffer, base, FieldFrame.size).fill(0);
      dv.setUint32(base + FieldFrame.f.incident_total.offset, total, true);
      const c3 = base + FieldFrame.f.cars.offset + 3 * CarStatusEntry.size;
      dv.setUint32(c3 + CarStatusEntry.f.flags.offset, flags, true);
      dv.setFloat32(c3 + CarStatusEntry.f.damage_overall.offset, 0.25, true);
      dv.setUint16(c3 + CarStatusEntry.f.laps.offset, 4, true);
      dv.setFloat32(c3 + CarStatusEntry.f.last_lap_s.offset, 136.5, true);
      dv.setFloat32(c3 + CarStatusEntry.f.best_lap_s.offset, 135.25, true);
      dv.setFloat32(c3 + CarStatusEntry.f.current_lap_s.offset, 12.75, true);
      for (let k = from; k < total; k++) {
        const e = base + FieldFrame.f.incidents.offset + (k % 32) * IncidentEntry.size;
        dv.setUint8(e + IncidentEntry.f.car_a.offset, 3);
        dv.setUint8(e + IncidentEntry.f.car_b.offset, k % 2 ? 255 : 5);
        dv.setFloat32(e + IncidentEntry.f.impact_ms.offset, k, true);
      }
      view.publish("field", slot);
    };
    const seen: number[][] = [];
    link.onIncident = (a, b, kind, sev, impact) => void seen.push([a, b, kind, sev, impact]);
    publish(1 | (1 << 8), 3);
    link.frame();
    check("9. car 3's status read: flags, damage, laps", link.carFlags[3] === (1 | (1 << 8)) && link.carDamage[3] === 0.25 && link.carLaps[3] === 4 && link.carFlags[2] === 0);
    check(
      "9b. car 3's lap times read: last, best, so far (V4's lap clock)",
      link.carLastLapS[3] === 136.5 && link.carBestLapS[3] === 135.25 && link.carCurrentLapS[3] === 12.75 && link.carBestLapS[2] === 0
    );
    check("9. the race's first 3 contacts, oldest first", seen.map((x) => x[4]).join() === "0,1,2" && seen[1][1] === 255 && seen[0][1] === 5, JSON.stringify(seen));
    link.frame();
    check("9. the same frame again: nothing handed on twice", seen.length === 3 && link.stats.fieldFrames === 1);
    publish(0, 40);
    link.frame();
    check("9. 37 more, past the ring's 32: the 32 it holds, 5 counted as missed", seen.length === 35 && seen[3][4] === 8 && seen.at(-1)![4] === 39 && link.stats.incidentsMissed === 5, `${seen.length} ${seen[3]?.[4]} ${link.stats.incidentsMissed}`);
    publish(0, 2);
    link.frame();
    check("9. fewer than read (a restore): read again from the ring's start", seen.length === 37 && seen.at(-1)![4] === 1, `${seen.length}`);
    // Out of the race: taken out of V4 once
    link.retire(3);
    link.retire(3);
    await settle();
    check("9. retire_car sent once", link.stats.retired === 1);
  }

  // 6. What goes to V4: the AI track's samples and the line, evenly along the lap
  {
    const j = JSON.parse(aiTrackJson(track)) as { metadata: { lengthMeters: number }; samples: { p: number[]; w: number }[] };
    check("6. the AI track: the lap's length, a sample every ~5 m", Math.abs(j.metadata.lengthMeters - track.totalLengthM) < 1e-9 && Math.abs(track.totalLengthM / j.samples.length - 5) < 0.1, `${j.samples.length}`);
    check("6. every sample finite, a road width", j.samples.every((s) => s.p.every(Number.isFinite) && s.w > 3));
    check("6. the drivers' road is the same where no cones mark a lane", fieldTrackJson(track) === aiTrackJson(track));
    const line = fieldLine(track, "gt3");
    let ok = line.length === j.samples.length * 2;
    for (let i = 1; ok && i < line.length / 2; i++) ok = line[i * 2] > line[i * 2 - 2] && Number.isFinite(line[i * 2 + 1]);
    check("6. the line: [s, n] pairs, s rising, n finite", ok);
    const elsewhere = Object.assign(Object.create(track) as typeof track, { id: "elsewhere" });
    check("6. the line is worked out once for each circuit and line", fieldLine(track, "gt3") === line && fieldLine(track, "f1") !== line && fieldLine(elsewhere, "gt3") !== line);
  }

  // 6b. A line V4's driver is moved off (v4-line-moves.ts): each circuit's own stretches alone, each on its own line
  {
    const at = (trackId: string, line: "f1" | "gt3" | "road") => fieldLine(Object.assign(Object.create(track) as typeof track, { id: trackId }), line);
    for (const [id, stretches] of Object.entries(V4_LINE_MOVES)) {
      for (const line of ["f1", "gt3"] as const) {
        const mine = stretches.filter((st) => st.line === line);
        const own = at("elsewhere", line);
        const moved = at(id, line);
        if (mine.length === 0) {
          check(`6b. ${id}: the ${line} line as it is`, moved.join() === own.join());
          continue;
        }
        let most = 0;
        let jump = 0;
        let outside = 0;
        for (let i = 0; i < own.length / 2; i++) {
          const move = (k: number) => moved[k * 2 + 1] - own[k * 2 + 1];
          const s = own[i * 2];
          if (!mine.some((st) => s > st.from && s < st.from + (st.moves.length - 1) * LINE_MOVE_STEP_M)) outside = Math.max(outside, Math.abs(move(i)));
          most = Math.max(most, Math.abs(move(i)));
          if (i > 0) jump = Math.max(jump, Math.abs(move(i) - move(i - 1)));
        }
        check(`6b. ${id}'s ${line} line on V4: moved, by 3 m at most, eased`, most > 0.1 && most <= 3.01 && jump < 0.5, `${most.toFixed(3)} m, ${jump.toFixed(3)} m a sample`);
        check(`6b. ${id}'s ${line} line: and nowhere else`, outside === 0, `${outside}`);
        check(`6b. ${id}'s ${line} line: each stretch starts and ends on it`, mine.every((st) => st.moves[0] === 0 && st.moves.at(-1) === 0));
      }
      // (this circuit has no road line: a stretch on one would go unchecked here)
      check(`6b. ${id}: no stretch on a line this check doesn't drive`, stretches.every((st) => st.line !== "road"));
      check(`6b. ${id}: the road cars' line, the GT3s' there, moved with it`, at(id, "road").join() === at(id, "gt3").join());
    }
  }

  // 6b2. A course laid out in cones (cone-lanes.ts): V4's road is the lane between them, and the line keeps a car's middle
  // in it (this circuit's own line, on each such circuit's lane)
  for (const laneId of Object.keys(CONE_LANE_EDGES)) {
    const coned = Object.assign(Object.create(track) as typeof track, { id: laneId });
    const L = coned.totalLengthM;
    const { samples } = JSON.parse(fieldTrackJson(coned)) as { samples: { p: [number, number, number]; w: number }[] };
    let past = -Infinity;
    let narrow = Infinity;
    let line = -Infinity;
    const offsets = fieldLine(coned, "gt3");
    samples.forEach(({ p, w }, i) => {
      const s = (i * L) / samples.length;
      const at = coned.getSampleAtDistance(s);
      const [lo, hi] = coneLaneRangeAt(laneId, s, L)!;
      const middle = (p[0] - at.position.x) * at.binormal.x + (p[1] - at.position.y) * at.binormal.y + (p[2] - at.position.z) * at.binormal.z;
      past = Math.max(past, lo - (middle - w / 2), middle + w / 2 - hi);
      narrow = Math.min(narrow, w);
      line = Math.max(line, Math.abs(offsets[i * 2 + 1]) - w / 2);
    });
    check(`6b2. ${laneId}: V4's road ends at the cones`, past < 1e-6 && narrow > 2.2, `${past.toFixed(3)} m past them, ${narrow.toFixed(2)} m wide at the narrowest`);
    check(`6b2. ${laneId}: the line stays 1.1 m inside them`, line <= -1.1 + 1e-6, `${line.toFixed(3)} m`);
    check(`6b2. ${laneId}: a player's car alone is placed on the whole road`, aiTrackJson(coned) === aiTrackJson(track));
  }

  // 6c. The grip a driver plans on (v4-plan-grip.ts): a car's cap holds over the circuit's own figure, others keep theirs
  {
    const told = async (vehicleId: string, trackId: string) => {
      const { drivers, link } = rig(ALL, new Set(), {}, {}, Object.assign(Object.create(track) as typeof track, { id: trackId }));
      link.place(1, Object.assign(car(100), { vehicleId }));
      await settle();
      await settle();
      link.dispose();
      return (JSON.parse(drivers[0]?.[1] ?? "{}") as { gripScale?: number }).gripScale;
    };
    const ok = (maxGrip?: number) => ({ ok: true, maxGrip }) as AiPlanCheck;
    const amg = planCheckFor("amg-gt3", "gt3");
    check("6c. a car with no cap plans on its plan check's grip", (await told("amg-gt3", id)) === v4PlanGrip("amg-gt3", id, amg) && v4PlanGrip("amg-gt3", id, ok(1.05)) === 1.05 && v4PlanGrip("amg-gt3", id, undefined) === undefined, `${await told("amg-gt3", id)}`);
    check("6c. the M1 Procar no higher than its cap, anywhere", (await told("bmw-m1-procar", id)) === 0.94 && (await told("bmw-m1-procar", "elsewhere")) === 0.94);
    check("6c. ... over a higher plan check, under a lower one", v4PlanGrip("bmw-m1-procar", "okayama", ok(1.08)) === 0.94 && v4PlanGrip("bmw-m1-procar", "okayama", ok(0.9)) === 0.9);
    check("6c. a cap for one circuit there alone: the LC26 at Grobnik, the R33 at Oschersleben", (await told("lc26", "grobnik")) === 0.9 && v4PlanGrip("lc26", id, ok(1)) === 1 && (await told("nissan-r33-jgtc", "oschersleben")) === 0.94 && v4PlanGrip("nissan-r33-jgtc", "okayama", ok(1.04)) === 1.04 && v4PlanGrip("nissan-r33-jgtc", "chang", undefined) === undefined);
  }

  // 10. Flashback (M3): the slots asked once, saves held once V4 has them (a newer save supersedes), a restore drops
  // waiting places, sends none until the next frame, and follows each car again from the poses after it
  {
    const SNAP = new Set([...ALL, "snapshot_capacity", "snapshot_save", "snapshot_restore"]);
    const { calls, link, view } = rig(SNAP, new Set(), { snapshot_capacity: 140 });
    link.place(2, car(60));
    for (let k = 0; k < 4; k++) await settle();
    link.frame();
    link.frame();
    await settle();
    check("10. snapshot_capacity asked once: 140 slots", link.snapshotSlots === 140 && calls.filter((c) => c.startsWith("snapshot_capacity")).length === 1, calls.join());
    link.snapshotSave(7);
    check("10. not held before V4 answers", !link.snapshotHeld(7));
    await settle();
    check("10. held once it has", link.snapshotHeld(7) && calls.at(-1) === "snapshot_save(7)");
    link.snapshotSave(200);
    check("10. no save past the slots", calls.at(-1) === "snapshot_save(7)");
    check("10. no restore of a slot it doesn't hold", !link.snapshotRestore(9));
    const spawnsBefore = link.stats.spawns;
    check("10. a restore is sent", link.snapshotRestore(7));
    link.place(2, car(500));
    for (let k = 0; k < 4; k++) await settle();
    check("10. a place during the rewind is not sent", link.stats.spawns === spawnsBefore && !calls.slice(calls.indexOf("snapshot_restore(7)")).some((c) => c.startsWith("spawn")), calls.join());
    check("10. after the restore each car it drives is on the page's racecraft again", calls.slice(-2).join() === "snapshot_restore(7),set_page_racecraft(2)", calls.join());
    link.frame();
    link.place(2, car(700));
    for (let k = 0; k < 4; k++) await settle();
    check("10. after the next frame, places go again", link.stats.spawns === spawnsBefore + 1, calls.join());
    void view;
  }

  // 10c. After a restore no field frame of before it is read (a car out of the race after the moment, back in it as V4
  // has it now, is not taken out again): no place's status until V4's first frame with a later pose publish
  {
    const SNAP = new Set([...ALL, "snapshot_capacity", "snapshot_save", "snapshot_restore"]);
    const { calls, link, view } = rig(SNAP, new Set(), { snapshot_capacity: 140 });
    link.place(3, car(60));
    for (let k = 0; k < 4; k++) await settle();
    link.frame();
    await settle();
    /** A pose publish (its sequence), and a field frame of car 3's flags and pit state going with pose publish `poseSeq` */
    const pose = () => view.publish("pose", view.backSlot("pose"));
    const field = (flags: number, pit: number, poseSeq: number) => {
      const slot = view.backSlot("field");
      const base = view.fieldOffset(slot);
      new Uint8Array(view.buffer, base, FieldFrame.size).fill(0);
      view.view.setUint32(base + FieldFrame.f.pose_seq.offset, poseSeq, true);
      const c3 = base + FieldFrame.f.cars.offset + 3 * CarStatusEntry.size;
      view.view.setUint32(c3 + CarStatusEntry.f.flags.offset, flags, true);
      view.view.setUint8(c3 + CarStatusEntry.f.pit_state.offset, pit);
      view.publish("field", slot);
    };
    link.snapshotSave(4);
    await settle();
    const OUT = 1 | 8 | 16 | 32; // AI_DRIVEN, PAGE_RACECRAFT, RETIRED, TERMINAL_DAMAGE
    field(OUT, 2, pose());
    link.frame();
    check("10c. before the restore: car 3 out of the race, in the lane", link.carFlags[3] === OUT && link.carPitState[3] === 2);
    check("10c. a restore is sent", link.snapshotRestore(4));
    check("10c. at the restore: no status for any place", link.carFlags[3] === 0 && link.carPitState[3] === 0);
    field(OUT, 2, view.load("pose_seq"));
    link.frame();
    check("10c. a frame while the restore is under way: not read", link.carFlags[3] === 0 && link.carPitState[3] === 0);
    await settle();
    check("10c. (the restore went)", calls.includes("snapshot_restore(4)"), calls.join());
    field(OUT, 2, view.load("pose_seq"));
    link.frame();
    check("10c. a frame with the pose publish of the restore's time: not read", link.carFlags[3] === 0);
    field(1 | 8, 0, pose());
    link.frame();
    check("10c. V4's first frame after the restore: read (car 3 back in the race, on the page's racecraft)", link.carFlags[3] === (1 | 8) && link.carPitState[3] === 0, String(link.carFlags[3]));
    field(OUT, 3, view.load("pose_seq") + 0);
    link.frame();
    check("10c. …and the frames after it as ever", link.carFlags[3] === OUT && link.carPitState[3] === 3, String(link.carFlags[3]));
  }

  // 10b. A race's ring set before its first save: V4's earlier snapshots dropped, the count kept, the sim's own count no
  // longer read; a sim without the calls keeps its own
  {
    const SNAP = new Set([...ALL, "snapshot_capacity", "snapshot_save", "snapshot_restore", "snapshot_clear", "snapshot_set_capacity"]);
    const { calls, link } = rig(SNAP, new Set(), { snapshot_capacity: 140 });
    link.place(2, car(60));
    for (let k = 0; k < 4; k++) await settle();
    link.frame();
    await settle();
    link.snapshotSave(3);
    await settle();
    check("10b. a save of the race before", link.snapshotHeld(3));
    link.prepareSnapshots(88);
    check("10b. the new race's ring: what V4 held dropped at once, 88 slots", !link.snapshotHeld(3) && link.snapshotSlots === 88);
    await settle();
    const i = calls.findIndex((c) => c.startsWith("snapshot_clear"));
    check("10b. snapshot_clear then snapshot_set_capacity(88), in that order", i >= 0 && calls[i + 1] === "snapshot_set_capacity(88)", calls.join());
    link.frame();
    await settle();
    check("10b. the sim's own count is not read over it", link.snapshotSlots === 88 && calls.filter((c) => c.startsWith("snapshot_capacity")).length === 1, calls.join());
    link.snapshotSave(100);
    check("10b. no save past the race's ring", !calls.includes("snapshot_save(100)"));
    const old = rig(new Set([...ALL, "snapshot_capacity", "snapshot_save", "snapshot_restore"]), new Set(), { snapshot_capacity: 140 });
    old.link.place(2, car(60));
    for (let k = 0; k < 4; k++) await settle();
    old.link.prepareSnapshots(88);
    for (let k = 0; k < 3; k++) await settle();
    old.link.frame();
    for (let k = 0; k < 3; k++) await settle();
    check("10b. a sim without the calls: its own count, as asked", old.link.snapshotSlots === 140, String(old.link.snapshotSlots));
  }

  // 11. Zero-fuel respawn sentinel: respawn before any live FieldFrame keeps wantFuelKg; respawn after a live FieldFrame
  // reporting 0 kg preserves 0 kg; respawn after 12.5 kg preserves 12.5 kg; non-live frames do not clobber fuel status
  {
    const FUEL_ALL = new Set([...ALL, "set_car_fuel"]);
    const { link, view, fuelCalls } = rig(FUEL_ALL);
    const publishFuel = (carsLive: number, slot: number, fuelKg: number) => {
      const fSlot = view.backSlot("field");
      const base = view.fieldOffset(fSlot);
      new Uint8Array(view.buffer, base, FieldFrame.size).fill(0);
      view.view.setUint32(base + FieldFrame.f.cars_live.offset, carsLive, true);
      const entry = base + FieldFrame.f.cars.offset + slot * CarStatusEntry.size;
      view.view.setFloat32(entry + CarStatusEntry.f.fuel_kg.offset, fuelKg, true);
      view.publish("field", fSlot);
    };

    link.place(3, car(100));
    link.setCarFuel(3, 50);
    for (let k = 0; k < 4; k++) await settle();
    check("11. initial spawn sends configured race fuel", fuelCalls.length === 1 && fuelCalls[0][0] === 3 && fuelCalls[0][1] === 50 && fuelCalls[0][2] === 1, JSON.stringify(fuelCalls));

    // 11a. Respawn BEFORE any FieldFrame arrives keeps wantFuelKg (50), does not overwrite with 0
    link.place(3, car(200));
    for (let k = 0; k < 4; k++) await settle();
    check("11a. respawn before any FieldFrame keeps wantFuelKg (50)", fuelCalls.length === 2 && fuelCalls[1][1] === 50, JSON.stringify(fuelCalls));

    // 11b. A FieldFrame where slot 3 is NOT live (cars_live bit clear) does not mark fuel as reported
    publishFuel(0, 3, 0);
    link.frame();
    link.place(3, car(250));
    for (let k = 0; k < 4; k++) await settle();
    check("11b. respawn after non-live FieldFrame still keeps wantFuelKg (50)", fuelCalls.length === 3 && fuelCalls[2][1] === 50, JSON.stringify(fuelCalls));

    // 11c. Respawn AFTER a live FieldFrame reports 0.0 kg preserves 0 kg
    publishFuel(1 << 3, 3, 0);
    link.frame();
    link.place(3, car(300));
    for (let k = 0; k < 4; k++) await settle();
    check("11c. respawn after live FieldFrame reporting 0 kg sends set_car_fuel(3, 0, 1)", fuelCalls.length === 4 && fuelCalls[3][0] === 3 && fuelCalls[3][1] === 0 && fuelCalls[3][2] === 1, JSON.stringify(fuelCalls));

    // 11d. Respawn AFTER a live FieldFrame reports 12.5 kg preserves 12.5 kg
    publishFuel(1 << 3, 3, 12.5);
    link.frame();
    link.place(3, car(350));
    for (let k = 0; k < 4; k++) await settle();
    check("11d. respawn after live FieldFrame reporting 12.5 kg sends set_car_fuel(3, 12.5, 1)", fuelCalls.length === 5 && fuelCalls[4][0] === 3 && fuelCalls[4][1] === 12.5 && fuelCalls[4][2] === 1, JSON.stringify(fuelCalls));

    // 11e. A subsequent non-live FieldFrame does not clobber the last live 12.5 kg reading
    publishFuel(0, 3, 0);
    link.frame();
    link.place(3, car(400));
    for (let k = 0; k < 4; k++) await settle();
    check("11e. non-live FieldFrame does not overwrite reported 12.5 kg", fuelCalls.length === 6 && fuelCalls[5][1] === 12.5, JSON.stringify(fuelCalls));

    // 11f. setCarFuel clears hasFieldStatus so a fresh fuel load is not overwritten before the next live frame
    link.setCarFuel(3, 40);
    for (let k = 0; k < 2; k++) await settle();
    link.place(3, car(450));
    for (let k = 0; k < 4; k++) await settle();
    check("11f. respawn after new setCarFuel(40) keeps 40 until next live FieldFrame", fuelCalls.length === 8 && fuelCalls[6][1] === 40 && fuelCalls[7][1] === 40, JSON.stringify(fuelCalls));
    link.dispose();
  }

  // 11g.-11m. V4 steps on while a car is spawned (0.1 s and more in a browser), and its frames then show the new car on
  // its garage's load, 30 kg. The rig's V4: what each place's car has is what the last call left it, a spawn's 30 kg,
  // and a frame of it is read at every step of the way, before the calls' answers are
  {
    const slots = [3, 4, 5];
    const start = (has: ReadonlySet<string> = new Set([...ALL, "set_car_fuel"])) => {
      const r = rig(has);
      const kg = new Map<number, number>();
      let seen = 0;
      const frame = () => {
        for (; seen < r.fuelCalls.length; seen++) kg.set(r.fuelCalls[seen][0], r.fuelCalls[seen][1]);
        const at = r.view.backSlot("field");
        const base = r.view.fieldOffset(at);
        new Uint8Array(r.view.buffer, base, FieldFrame.size).fill(0);
        let live = 0;
        for (const [slot, fuel] of kg) {
          live |= 1 << slot;
          r.view.view.setFloat32(base + FieldFrame.f.cars.offset + slot * CarStatusEntry.size + CarStatusEntry.f.fuel_kg.offset, fuel, true);
        }
        r.view.view.setUint32(base + FieldFrame.f.cars_live.offset, live, true);
        r.view.publish("field", at);
        r.link.frame();
      };
      r.during.spawned = (slot) => {
        for (; seen < r.fuelCalls.length; seen++) kg.set(r.fuelCalls[seen][0], r.fuelCalls[seen][1]);
        kg.set(slot, 30);
        frame();
      };
      r.during.driver = frame;
      const run = async () => {
        for (let k = 0; k < 8; k++) {
          await settle();
          frame();
        }
      };
      return { ...r, kg, frame, run };
    };
    const has = (kg: ReadonlyMap<number, number>, want: readonly number[]) => slots.every((slot, i) => kg.get(slot) === want[i]);
    const told = (kg: ReadonlyMap<number, number>) => JSON.stringify([...kg]);

    const g = start();
    // (the race's order: every car placed, then each given its fuel)
    for (const slot of slots) g.link.place(slot, car(100 * slot));
    for (const slot of slots) g.link.setCarFuel(slot, 16.5);
    await g.run();
    check("11g. a race's first spawn: every car on the race's load, frames of it on its garage's load coming in meanwhile", has(g.kg, [16.5, 16.5, 16.5]), told(g.kg));

    // Driven down to 4 kg; the same session's next race asks for 12 kg, each place's status still the last race's
    for (const slot of slots) g.kg.set(slot, 4);
    g.frame();
    for (const slot of slots) g.link.place(slot, car(100 * slot));
    for (const slot of slots) g.link.setCarFuel(slot, 12);
    await g.run();
    check("11h. a second race in the same session: its own load, not what the last one left", has(g.kg, [12, 12, 12]), told(g.kg));

    // Car 4 has 7.25 kg left, and is put back
    g.kg.set(4, 7.25);
    g.frame();
    g.link.place(4, car(700));
    await g.run();
    check("11i. a car put back keeps what it had left", has(g.kg, [12, 7.25, 12]), told(g.kg));

    // Put back, and again while V4 is still spawning it
    g.kg.set(4, 6.5);
    g.frame();
    let again = 1;
    g.during.asked = (slot) => {
      if (slot === 4 && again-- > 0) g.link.place(4, car(800));
    };
    g.link.place(4, car(750));
    await g.run();
    check("11i. ... and placed again while that spawn is under way", has(g.kg, [12, 6.5, 12]) && g.calls.filter((c) => c === "spawn(4)").length === 5, `${told(g.kg)} ${g.calls.filter((c) => c === "spawn(4)").length}`);

    // A stop puts fuel in: a later put-back has it, not what the car came in with
    g.kg.set(5, 1.5);
    g.frame();
    g.kg.set(5, 21.5);
    g.frame();
    g.link.place(5, car(900));
    await g.run();
    check("11j. refuelled at a stop, then put back: with what the stop put in", has(g.kg, [12, 6.5, 21.5]), told(g.kg));

    // New loads while a spawn is under way: as it is asked for, once the new car is there, and as its driver goes on
    for (const [when, load] of [["asked", 9], ["spawned", 10], ["driver", 11]] as const) {
      const was = g.during[when];
      g.during.asked = undefined;
      g.during[when] = (slot) => {
        was?.(slot);
        if (slot === 3) g.link.setCarFuel(3, load);
        g.frame();
      };
      g.link.place(3, car(1000));
      await g.run();
      check(`11k. a load set during a spawn (${when}) wins over what the car had and what a new one has`, g.kg.get(3) === load, told(g.kg));
      g.during[when] = when === "asked" ? undefined : was;
    }

    // Fuel use off after a race with it: the garage's load back in, burning none, also asked during a spawn
    for (const slot of slots) g.link.setCarFuel(slot, 30, false);
    for (const slot of slots) g.link.place(slot, car(100 * slot));
    await g.run();
    const last = (slot: number) => g.fuelCalls.filter((c) => c[0] === slot).at(-1);
    check("11l. fuel use off after a race with it: the garage's load, burning none", has(g.kg, [30, 30, 30]) && slots.every((slot) => last(slot)?.[2] === 0), `${told(g.kg)} ${JSON.stringify(slots.map(last))}`);
    g.link.setCarFuel(4, 8);
    await g.run();
    g.during.asked = (slot) => {
      if (slot === 4) g.link.setCarFuel(4, 30, false);
    };
    g.link.place(4, car(1100));
    await g.run();
    check("11l. ... also when it is taken out during a spawn", g.kg.get(4) === 30 && last(4)?.[2] === 0, `${told(g.kg)} ${JSON.stringify(last(4))}`);
    g.link.dispose();

    // A frame V4 wrote before the load was in the car, read only after its answer
    const late = start();
    late.link.place(3, car(300));
    await late.run();
    late.link.setCarFuel(3, 16.5);
    const at = late.view.backSlot("field");
    const entry = late.view.fieldOffset(at) + FieldFrame.f.cars.offset + 3 * CarStatusEntry.size;
    late.view.view.setUint32(late.view.fieldOffset(at) + FieldFrame.f.cars_live.offset, 1 << 3, true);
    late.view.view.setFloat32(entry + CarStatusEntry.f.fuel_kg.offset, 30, true);
    late.view.publish("field", at);
    await settle();
    late.link.frame();
    late.link.place(3, car(400));
    await late.run();
    check("11n. a frame from before the load went in is not what the car has left", late.kg.get(3) === 16.5, told(late.kg));
    late.link.dispose();

    const off = start();
    for (const slot of slots) off.link.place(slot, car(100 * slot));
    for (const slot of slots) off.link.setCarFuel(slot, 30, false);
    await off.run();
    off.link.place(4, car(700));
    await off.run();
    check("11m. a race without fuel use: V4 is told no fuel, the cars on their garage's load", off.fuelCalls.length === 0 && has(off.kg, [30, 30, 30]), `${told(off.kg)} ${JSON.stringify(off.fuelCalls)}`);
    off.link.dispose();
  }

  // 11o. A place's flags are its car's: what the car of the last race was (out of it) is not told of the new one, however
  // long V4 takes to spawn it; nor of a car that comes back out of a snapshot with its place still waiting
  {
    const OUT = 1 << 4;
    const { link, view, during } = rig(new Set([...ALL, "snapshot_capacity", "snapshot_save", "snapshot_restore"]), new Set(), { snapshot_capacity: 8 });
    const flagged = (...slots: number[]) => {
      const at = view.backSlot("field");
      const base = view.fieldOffset(at);
      new Uint8Array(view.buffer, base, FieldFrame.size).fill(0);
      view.view.setUint32(base + FieldFrame.f.cars_live.offset, (1 << 3) | (1 << 4), true);
      view.view.setUint32(base + FieldFrame.f.pose_seq.offset, view.load("pose_seq") + 1, true);
      for (const slot of slots) view.view.setUint32(base + FieldFrame.f.cars.offset + slot * CarStatusEntry.size + CarStatusEntry.f.flags.offset, OUT, true);
      view.publish("field", at);
      link.frame();
    };
    const run = async () => {
      for (let k = 0; k < 6; k++) await settle();
    };
    link.place(3, car(100));
    link.place(4, car(120));
    await run();
    flagged(3);
    check("11o. a car V4 has out of the race is told so", link.carFlags[3] === OUT && link.carFlags[4] === 0, `${link.carFlags[3]} ${link.carFlags[4]}`);
    const seen: number[] = [];
    during.asked = (slot) => {
      if (slot !== 3) return;
      flagged(3, 4);
      seen.push(link.carFlags[3]);
    };
    link.place(3, car(100));
    seen.push(link.carFlags[3]);
    flagged(3, 4);
    seen.push(link.carFlags[3]);
    check("11o. placed for a new race: the last race's flag is gone at once, and stays gone until the new car is there", (await run(), seen.join() === "0,0,0"), seen.join());
    check("11o. ... another place's flag goes on being told", link.carFlags[4] === OUT, String(link.carFlags[4]));
    flagged();
    check("11o. the new car is in the race", link.carFlags[3] === 0);
    flagged(3);
    check("11o. ... and told out when it is", link.carFlags[3] === OUT, String(link.carFlags[3]));

    link.snapshotSave(0);
    await run();
    // (place 4 takes V4 a while; place 3 waits behind it as the flashback comes)
    during.asked = undefined;
    link.place(4, car(500));
    link.place(3, car(520));
    check("11o. a flashback with a place still waiting", link.snapshotRestore(0));
    await run();
    flagged();
    flagged(3);
    check("11o. ... that car's flags are told again", link.carFlags[3] === OUT, String(link.carFlags[3]));
    link.dispose();
  }

  // 12. startRaceClock calls start_race_clock with no args and degrades gracefully on older sims
  {
    const { link, calls } = rig(new Set([...ALL, "start_race_clock"]));
    link.startRaceClock();
    await settle();
    check("12. startRaceClock sends start_race_clock(0)", calls.includes("start_race_clock(0)") && link.stats.lacking.length === 0, JSON.stringify(calls));
    link.dispose();

    const old = rig(ALL);
    old.link.startRaceClock();
    await settle();
    old.link.startRaceClock();
    await settle();
    check("12b. sim without start_race_clock records it lacking once", old.link.stats.lacking.filter((n) => n === "start_race_clock").length === 1, JSON.stringify(old.link.stats.lacking));
    old.link.dispose();
  }

  // 13. The player's car in the hands of V4's driver (the Autopilot key, the cool-down), and back
  {
    const has = new Set([...ALL, "disable_ai_driver", "set_ai_driver_json"]);
    const { calls, link, view, commands } = rig(has);
    const cap = () => new FieldCommandView(view.view).get(FieldCommand.f.cap_ms, 0);
    const auto = { vehicle: "amg-gt3" as const, line: "gt3" as const, coolDownCapMs: null };
    link.drivePlayer(null, 1);
    await settle();
    check("13. the player drives: V4 is asked nothing", calls.length === 0 && commands() === 0, calls.join());
    link.drivePlayer(auto, 1);
    link.drivePlayer(auto, 1);
    for (let k = 0; k < 4; k++) await settle();
    check("13. the autopilot: the AI track once, the car's own line, its driver on car 0", calls.join() === "load_ai_track_json(1),load_ai_line(1),load_pit_lane_json(1),load_ai_line(3),enable_ai_driver(0)" && link.drivesPlayer(1), calls.join());
    link.drivePlayer(auto, 1);
    await settle();
    check("13. nothing sent twice, no pace cap", calls.length === 5 && Number.isNaN(cap()), `${calls.join()} ${cap()}`);
    link.drivePlayer({ ...auto, coolDownCapMs: 45 }, 1);
    link.drivePlayer({ ...auto, coolDownCapMs: 45 }, 1);
    await settle();
    check("13. the cool-down: a slower pace, capped", calls.at(-1) === "set_ai_driver_json(0)" && calls.length === 6 && cap() === 45, `${calls.join()} ${cap()}`);
    // In a race the field plans the player's car on the autopilot too: its following cap and its line go to V4's driver
    const bias = () => new FieldCommandView(view.view).get(FieldCommand.f.line_bias_m, 0);
    link.capMs[0] = 30;
    link.biasM[0] = 1.5;
    link.drivePlayer({ ...auto, coolDownCapMs: 45 }, 1);
    check("13. in the cool-down, behind a slower car: the field's lower cap, and its line", cap() === 30 && bias() === 1.5, `${cap()} ${bias()}`);
    link.capMs[0] = 60;
    link.drivePlayer({ ...auto, coolDownCapMs: 45 }, 1);
    check("13. ... the cool-down's where it is the lower", cap() === 45, `${cap()}`);
    link.capMs[0] = Infinity;
    link.drivePlayer({ ...auto, coolDownCapMs: 45 }, 1);
    check("13. ... and with nobody ahead", cap() === 45, `${cap()}`);
    link.capMs[0] = NaN;
    link.biasM[0] = NaN;
    check("13. a car spawned since has no driver yet", !link.drivesPlayer(2));
    link.drivePlayer(auto, 2);
    for (let k = 0; k < 3; k++) await settle();
    check("13. ... and gets it", calls.slice(6).join() === "load_ai_line(3),enable_ai_driver(0)" && link.drivesPlayer(2), calls.join());
    link.drivePlayer(null, 2);
    await settle();
    link.drivePlayer(null, 2);
    await settle();
    check("13. handed back once", calls.slice(8).join() === "disable_ai_driver(0)" && !link.drivesPlayer(2), calls.join());

    // The same in a race's own frame: the field's cap for the player's car goes out while V4's driver has it, not before
    // or after
    link.place(3, car(100));
    for (let k = 0; k < 3; k++) await settle();
    link.capMs[0] = 20;
    link.biasM[0] = -1;
    link.frame();
    check("13. a race, the player drives: no target for their car", Number.isNaN(cap()) && Number.isNaN(bias()), `${cap()} ${bias()}`);
    link.drivePlayer(auto, 2);
    link.frame();
    check("13. a race, the autopilot: the field's cap and line for it", cap() === 20 && bias() === -1, `${cap()} ${bias()}`);
    link.drivePlayer(null, 2);
    link.frame();
    check("13. ... and gone when the player takes the car back", Number.isNaN(cap()) && Number.isNaN(bias()), `${cap()} ${bias()}`);
    for (let k = 0; k < 6; k++) await settle();
    link.dispose();

    const refused = rig(has, new Set(["enable_ai_driver"]));
    for (let k = 0; k < 6; k++) {
      refused.link.drivePlayer(auto, 1);
      await settle();
    }
    // A converted car: on what V4 measured of it, none of its base's own figures; and none measured, no driver
    const measured = rig(has, new Set(), {}, { carPlan: "measured" });
    measured.link.drivePlayer({ ...auto, vehicle: "bmw-m1-procar" }, 1);
    for (let k = 0; k < 4; k++) await settle();
    const told = measured.drivers.map(([, json]) => json).join();
    check("13c. a converted car V4 has measured: driven, at a careful share of its grip", measured.link.drivesPlayer(1) && (JSON.parse(told) as { gripScale?: number }).gripScale === OWN_PHYSICS_PLAN_GRIP, told);
    measured.link.dispose();
    const none = rig(has, new Set(), {}, { carPlan: "none" });
    for (let k = 0; k < 4; k++) {
      none.link.drivePlayer(auto, 1);
      await settle();
    }
    check("13c. one V4 couldn't measure stays the player's: V4 is asked nothing", none.calls.length === 0 && !none.link.drivesPlayer(1), none.calls.join());
    none.link.dispose();
    check("13b. refused: asked once, not every frame", refused.calls.filter((c) => c.startsWith("enable_ai_driver")).length === 1 && !refused.link.drivesPlayer(1), refused.calls.join());
    refused.link.dispose();
  }

  // 14. V4 keeps a stop's compound for the place, so a car placed after one is given the field's own slicks first
  {
    const { link, calls } = rig(new Set([...ALL, "ai_pit_request", "set_tyres_json"]));
    const on = (tireCompound: string, s: number) => ({ ...car(s), tireCompound }) as unknown as V4FieldCar;
    link.place(3, on("medium", 100));
    for (let k = 0; k < 3; k++) await settle();
    check("14. a car that has not stopped starts on V4's own start", calls.includes("spawn(3)") && !calls.includes("set_tyres_json(3)"), calls.join());
    link.pits = "sent";
    check("14. a stop is asked for", link.pitRequest(3, 0, { compound: "hard", serviceS: 3, repair: false, fuelKg: 0 }), calls.join());
    link.place(3, on("medium", 100));
    for (let k = 0; k < 3; k++) await settle();
    check("14. placed again after it: its slicks, then the car", calls.join().includes("ai_pit_request(3),set_tyres_json(3),spawn(3)"), calls.join());
    link.place(3, on("wet", 100));
    for (let k = 0; k < 3; k++) await settle();
    check("14. on rain tyres: told them before the car", calls.join().endsWith("spawn(3)") === false && calls.filter((c) => c === "set_tyres_json(3)").length === 2 && calls.lastIndexOf("set_tyres_json(3)") < calls.lastIndexOf("spawn(3)"), calls.join());
    link.dispose();
  }

  // 15. Each AI car is told its session as the player's is: before its spawn, then what changed
  {
    const { link, inputs, calls } = rig(new Set([...ALL, "session"]));
    const st = { rules: "straight-mode-2026", inRace: true, waterMm: 0 };
    const told = (s: number, over: Partial<typeof st>) =>
      ({
        ...car(s),
        v4SessionState: (out: V4SessionState) => void Object.assign(out, { ...newV4SessionState(), hasWeather: true }, st, over),
      }) as unknown as V4FieldCar;
    link.setDamageLevel("off");
    const wet = told(100, { waterMm: 1.2 });
    link.tellSession(3, wet);
    check("15. nothing for a place with no car yet", inputs.length === 0, JSON.stringify(inputs));
    link.place(3, wet);
    for (let k = 0; k < 12; k++) await settle();
    const of = (type: string) => inputs.filter((m) => m.type === type) as (V4SessionInput & { carIdx: number })[];
    const sent = inputs.map((m) => m.type).sort().join();
    check("15. its aids, fuel use, race, race control, damage and weather, not its tyres or the world's road", sent === "setDamageLevel,setFuelUse,setOvertakingRules,setRaceControl,setRaceSession,setWeather", sent);
    check("15. for its own grid place", inputs.every((m) => (m as { carIdx?: number }).carIdx === 3), JSON.stringify(inputs));
    check("15. before its spawn", calls.indexOf("session") >= 0 && calls.lastIndexOf("session") < calls.indexOf("spawn(3)"), calls.join());
    check("15. the race's damage level and its own rules", JSON.stringify(of("setDamageLevel")).includes('"off"') && JSON.stringify(of("setOvertakingRules")).includes("straight-mode-2026"), JSON.stringify(inputs));
    check("15. the water on its stretch of road", JSON.stringify(of("setWeather")).includes("1.2"), JSON.stringify(of("setWeather")));
    const n = inputs.length;
    link.tellSession(3, wet);
    check("15. nothing again while nothing changes", inputs.length === n, JSON.stringify(inputs.slice(n)));
    link.setDamageLevel("full");
    link.tellSession(3, wet);
    check("15. a change goes, alone", inputs.length === n + 1 && inputs[n].type === "setDamageLevel", JSON.stringify(inputs.slice(n)));
    link.tellSession(3, told(100, { waterMm: 1.5 }));
    check("15. its weather at most once a second", inputs.length === n + 1, JSON.stringify(inputs.slice(n)));
    link.dispose();
  }

  // 16. What the racecraft asks of a car's battery goes to its driver when it changes, and to a driver new to the car
  {
    const store = new Float32Array(MAX_GRID_CARS).fill(-1);
    store[3] = 0.5;
    const { link, drivers, calls } = rig(new Set([...ALL, "set_ai_driver_json", "battery_shares"]), new Set(), { battery_shares: store });
    link.frame();
    await settle();
    check("16. no battery read without a hybrid here", !calls.includes("battery_shares(0)"), calls.join());
    link.setErsIntent(3, "attack");
    link.place(3, car(100));
    for (let k = 0; k < 12; k++) await settle();
    const asks = () => drivers.filter(([slot, json]) => slot === 3 && json.includes("ersIntent")).map(([, json]) => (JSON.parse(json) as { ersIntent: string }).ersIntent).join();
    check("16. nothing to a car with no driver yet", asks() === "", asks());
    for (const i of [null, "attack", "attack", "balanced"] as const) link.setErsIntent(3, i);
    await settle();
    check("16. told once each time it changes", asks() === "attack,balanced", asks());
    link.place(3, car(200));
    for (let k = 0; k < 12; k++) await settle();
    link.setErsIntent(3, "balanced");
    await settle();
    check("16. told again to the driver new to the car", asks() === "attack,balanced,balanced", asks());
    link.setErsIntent(0, "attack");
    link.frame();
    await settle();
    // How full each battery is: read for a car that has one to look after
    check("16. the batteries are read", calls.includes("battery_shares(0)"), calls.join());
    check("16. as V4 has them", link.battery[3] === 0.5 && link.battery[4] === -1, String(link.battery));
    check("16. never to the player's place", drivers.every(([slot]) => slot !== 0), JSON.stringify(drivers));

    // A pace set while the driver goes on reaches it
    link.setDriver(3, 0.98, 0.5);
    link.place(3, car(300));
    await settle();
    const before = drivers.length;
    for (let k = 0; k < 12 && drivers.length === before; k++) {
      link.setDriver(3, 0.93, 0.5);
      await settle();
    }
    for (let k = 0; k < 12; k++) await settle();
    const last = drivers.filter(([, json]) => json.includes("skill")).at(-1);
    check("16. a pace changed while the driver goes on is not lost", !!last && (JSON.parse(last[1]) as { skill: number }).skill === 0.93, JSON.stringify(drivers));
    link.dispose();
  }

  // 17. V4's car on the rain tyres the field has it on, and in a wet race its driver's limits as the water leaves them
  {
    const limits = Float32Array.from([1, 1, 20, 1.4, 1.3, 0.5]);
    const { link, calls, view, limitAsks } = rig(new Set([...ALL, "session", "set_tyres_json"]), new Set(), { ai_plan_limits: limits });
    const on = (tireCompound: string, waterMm: number) =>
      ({ ...car(100), tireCompound, v4SessionState: (out: V4SessionState) => void Object.assign(out, newV4SessionState(), { hasWeather: true, waterMm }) }) as unknown as V4FieldCar;
    /** A field frame: grid place 3 on V4's compound slot `compound` (255: none told), in pit state `pit` */
    const publish = (compound: number, pit = 0) => {
      const slot = view.backSlot("field");
      const base = view.fieldOffset(slot);
      new Uint8Array(view.buffer, base, FieldFrame.size).fill(0);
      view.view.setUint32(base + FieldFrame.f.cars_live.offset, 1 << 3, true);
      const entry = base + FieldFrame.f.cars.offset + 3 * CarStatusEntry.size;
      view.view.setUint8(entry + CarStatusEntry.f.tyre_compound.offset, compound);
      view.view.setUint8(entry + CarStatusEntry.f.pit_state.offset, pit);
      view.publish("field", slot);
    };
    const run = (tyre: string, waterMm: number, frames: number) => {
      const c = on(tyre, waterMm);
      for (let k = 0; k < frames; k++) {
        link.frame();
        link.tellSession(3, c);
      }
    };
    const told = () => calls.filter((c) => c === "set_tyres_json(3)").length;
    link.place(3, on("medium", 0));
    for (let k = 0; k < 6; k++) await settle();
    publish(255);
    run("medium", 0, 200);
    check("17. on slicks: V4 is told none, and its limits are read once", told() === 0 && limitAsks.length === 1, `${calls.join()} ${limitAsks.length}`);
    run("wet", 2.4, 10);
    check("17. the field's car on wets: not at once", told() === 0, calls.join());
    run("wet", 2.4, 25);
    check("17. told, once the difference has lasted", told() === 1, calls.join());
    publish(5);
    run("wet", 2.4, 200);
    check("17. not again once V4 has them on", told() === 1, calls.join());
    for (let k = 0; k < 6; k++) await settle();
    check("17. in a wet race its driver's limits are read again as it goes", limitAsks.length > 3 && link.planLimits[3] === limits, String(limitAsks.length));
    publish(5, 3);
    run("intermediate", 0.5, 200);
    check("17. nothing while it is in its stop: V4 fits the stop's own", told() === 1, calls.join());
    publish(2, 0);
    run("soft", 0.1, 200);
    check("17. other slicks than the field's stay as V4 has them", told() === 1, calls.join());
    publish(4, 0);
    run("soft", 0, 40);
    check("17. slicks for rain tyres are told too", told() === 2, calls.join());
    link.dispose();
  }

  // 18. Cars on their way into V4 (a race's start waits for them): from the place asked for to the driver and the hold on
  {
    const { calls, link } = rig(ALL);
    check("18. nothing on its way", !link.placing && !link.placed(3) && link.answers === 0);
    link.place(3, car(100));
    link.place(4, car(120));
    link.setHold(3, 1);
    link.setHold(4, 1);
    check("18. two places asked for: both on their way", link.placing && !link.placed(3) && !link.placed(4));
    const seen: string[] = [];
    let last = link.answers;
    for (let k = 0; k < 400 && link.placing; k++) {
      await Promise.resolve();
      if (link.answers < last) seen.push("answers fell");
      last = link.answers;
      if (link.placed(3) && !link.placed(4) && seen.length === 0) seen.push(calls.at(-1)!);
    }
    check("18. the first in once its hold is on, the second still on its way", seen[0] === "set_car_hold(3)", seen.join());
    const then = link.answers;
    await settle();
    check("18. nothing on its way: V4 has answered the last car's hold too", link.answers === then, `${then} ${link.answers}`);
    check("18. both in, each held; V4's answers were counted", !link.placing && link.placed(3) && link.placed(4) && calls.at(-1) === "set_car_hold(4)" && link.answers >= 10, `${calls.join()} ${link.answers}`);
    link.place(3, car(300));
    check("18. placed again: on its way again", link.placing && !link.placed(3) && link.placed(4));
    link.dispose();
    check("18. the race left: nothing is", !link.placing);
  }
  {
    // Refused: not in, and nothing waits for it
    const { during, link } = rig(ALL);
    during.asked = (slot) => {
      if (slot === 3) throw new Error("no ground there");
    };
    link.place(3, car(100));
    link.place(4, car(120));
    for (let k = 0; k < 6; k++) await settle();
    check("18. a car V4 refuses: not in, the next one is, and nothing waits", !link.placing && !link.placed(3) && link.placed(4) && link.stats.placeFailures === 1, JSON.stringify(link.stats));
    during.asked = undefined;
    link.place(3, car(100));
    for (let k = 0; k < 6; k++) await settle();
    check("18. placed again, and taken: in", link.placed(3));
  }
  {
    // Out of the race before it went in: it doesn't
    const { calls, link } = rig(ALL);
    link.place(3, car(100));
    link.place(4, car(120));
    link.retire(4);
    for (let k = 0; k < 6; k++) await settle();
    check("18. a car out of the race before its turn: never put in", !link.placing && calls.includes("spawn(3)") && !calls.includes("spawn(4)"), calls.join());
  }

  // 19. The race restarted while its cars are still going in: every car ends up where the second start put it, once each
  // more at most (the one V4 was busy with), held as the second start wants it
  {
    const { calls, during, link } = rig(ALL);
    const slots = [1, 2, 3, 4, 5];
    const grid = (s0: number) => {
      for (const s of slots) link.place(s, car(s0 - s * 8));
      for (const s of slots) link.setHold(s, 1);
    };
    during.asked = (slot) => {
      if (slot !== 3) return;
      during.asked = undefined;
      grid(400);
    };
    grid(200);
    for (let k = 0; k < 20; k++) await settle();
    const spawns = slots.map((s) => calls.filter((c) => c === `spawn(${s})`).length);
    check("19. every car of the second start in, driven and held", !link.placing && slots.every((s) => link.placed(s) && !link.recoverable(s)) && link.stats.placeFailures === 0, JSON.stringify(link.stats));
    check("19. the three that had gone in went in again, the others once", spawns.join() === "2,2,2,1,1", spawns.join());
    check("19. each car's last word is its driver's, then its hold", slots.every((s) => calls.lastIndexOf(`set_car_hold(${s})`) > calls.lastIndexOf(`enable_ai_driver(${s})`) && calls.lastIndexOf(`enable_ai_driver(${s})`) > calls.lastIndexOf(`spawn(${s})`)), calls.join());
  }

  // 20. The race left while a car is on its way: no car of it stays behind in V4
  {
    const { calls, during, link } = rig(ALL);
    during.asked = (slot) => {
      if (slot === 4) link.dispose();
    };
    for (const s of [3, 4, 5]) link.place(s, car(100 + s * 8));
    for (let k = 0; k < 8; k++) await settle();
    check("20. left while V4 puts car 4 in: it leaves again, with no driver", calls.indexOf("retire_car(4)") > calls.indexOf("spawn(4)") && !calls.includes("enable_ai_driver(4)"), calls.join());
    check("20. ...as does the one already in, and the next never goes in", calls.includes("retire_car(3)") && !calls.includes("spawn(5)") && !link.placing, calls.join());
    const early = rig(ALL);
    early.link.place(3, car(100));
    early.link.dispose();
    for (let k = 0; k < 8; k++) await settle();
    check("20. left before its spawn was asked for: never put in", !early.calls.some((c) => c.startsWith("spawn")), early.calls.join());
  }

  // 21. On a sim with threads the waiting cars are settled on them before the first goes in, one a thread a call
  {
    const { calls, ahead, during, link } = rig(ALL, new Set(), {}, {}, track, "wasm-mt");
    let left = 5;
    during.ahead = () => (left = Math.max(0, left - 2));
    for (let s = 1; s <= 5; s++) link.place(s, car(200 - s * 8));
    for (let k = 0; k < 20; k++) await settle();
    const own = calls.filter((c) => c === "settle_ahead" || c.startsWith("spawn"));
    check("21. asked again until none is left, then the cars go in", own.join() === "settle_ahead,settle_ahead,settle_ahead,spawn(1),spawn(2),spawn(3),spawn(4),spawn(5)", own.join());
    const at = track.getSampleAtDistance(200 - 3 * 8).position;
    check("21. each asked with all five, six numbers a car", ahead.every((a) => a.length === 30 && [1, 2, 3, 4, 5].every((s, k) => a[k * 6] === s)), JSON.stringify(ahead[0]));
    check("21. ...its place, code, x, z, heading and speed", ahead[0][12] === 3 && ahead[0][14] === at.x && ahead[0][15] === at.z && ahead[0][16] === 0 && ahead[0][17] === 0, JSON.stringify(ahead[0].slice(12, 18)));
    link.place(2, car(300));
    for (let k = 0; k < 6; k++) await settle();
    check("21. a car put back alone is not settled ahead", ahead.length === 3 && calls.filter((c) => c === "spawn(2)").length === 2, calls.join());
    link.dispose();

    const single = rig(ALL, new Set(), {}, {}, track, "wasm-st");
    for (let s = 1; s <= 3; s++) single.link.place(s, car(200 - s * 8));
    for (let k = 0; k < 12; k++) await settle();
    check("21. a sim with one thread is not asked", single.ahead.length === 0 && single.link.stats.spawns === 3, single.calls.join());
    const older = rig(new Set([...ALL].filter((c) => c !== "settle_ahead")), new Set(), {}, {}, track, "native-sidecar");
    for (let s = 1; s <= 3; s++) older.link.place(s, car(200 - s * 8));
    for (let k = 0; k < 12; k++) await settle();
    check("21. a sim without the call is asked once, and every car goes in", older.ahead.length === 1 && older.link.stats.spawns === 3, older.calls.join());
    const stuck = rig(ALL, new Set(), {}, {}, track, "wasm-mt");
    stuck.during.ahead = () => 3;
    for (let s = 1; s <= 3; s++) stuck.link.place(s, car(200 - s * 8));
    for (let k = 0; k < 20; k++) await settle();
    check("21. a sim that never says it is done is asked once a car at most", stuck.ahead.length === 3 && stuck.link.stats.spawns === 3, String(stuck.ahead.length));
    const gone = rig(ALL, new Set(), {}, {}, track, "wasm-mt");
    gone.during.ahead = () => (gone.link.dispose(), 2);
    for (let s = 1; s <= 3; s++) gone.link.place(s, car(200 - s * 8));
    for (let k = 0; k < 12; k++) await settle();
    check("21. left meanwhile: not asked again, no car goes in", gone.ahead.length === 1 && !gone.calls.some((c) => c.startsWith("spawn")), gone.calls.join());
  }

  // 22. A car goes into V4 on the spot it was put on: V4 settles it itself, so where its TS car came to rest (the old
  // model settles a car down a slope, up to millimetres off) is not V4's car's
  {
    const { poses, link } = rig(ALL);
    const on = (spot: number, x: number, z: number, speedMs = 0, extra: object = {}) =>
      ({ ...car(100), worldPosition: { x, y: 0, z }, placedOn: { x: spot, z: 50, yawRad: 0, speedMs }, ...extra }) as unknown as V4FieldCar;
    const put = async (slot: number, c: V4FieldCar) => {
      link.place(slot, c);
      for (let k = 0; k < 6; k++) await settle();
      return poses.at(-1)!;
    };
    const first = await put(1, on(10, 10.000012, 50.000003));
    check("22. goes in on the spot it was put on, not where its TS car came to rest", first.x === 10 && first.z === 50 && first.yawRad === 0, JSON.stringify(first));
    const again = await put(1, on(10, 10.000004, 49.999995));
    check("22. the same spot again: the same place, bit for bit", again.x === first.x && again.z === first.z && again.yawRad === first.yawRad, JSON.stringify(again));
    const other = await put(2, on(10, 9.99999, 50.000001));
    check("22. ...for any car of the field", other.slot === 2 && other.x === first.x && other.z === first.z, JSON.stringify(other));
    const next = await put(1, on(14, 14.00001, 50.00001));
    check("22. another spot is its own", next.x === 14 && next.z === 50, JSON.stringify(next));
    const rolled = await put(1, on(10, 10.004, 50));
    check("22. however far its TS car rolled, still the spot", rolled.x === 10 && rolled.z === 50, JSON.stringify(rolled));
    // (the ground's height depends on where it is asked, so a query where the car came to rest shows)
    const groundQuery = { query: (x: number, z: number, _y: number, hit: { height: number }) => ((hit.height = x + z / 100), true) };
    const grounded = await put(1, on(10, 10.004, 50.002, 0, { groundQuery }));
    check("22. its height is the ground's at the spot", grounded.y === 10.5, JSON.stringify(grounded));
    const rolling = await put(1, on(10, 10.3, 50, 16.5, { vxMs: 16.45 }));
    check("22. a rolling spot's speed is the one asked, not the TS car's by then", rolling.speedMs === 16.5 && rolling.x === 10, JSON.stringify(rolling));
    const plain = await put(3, car(100));
    check("22. a car that says no spot is put where it is", plain.x === track.getSampleAtDistance(100).position.x, JSON.stringify(plain));
    link.dispose();
  }

  // 23. Cars on physics of their own (a mod's): each in V4 on its own, beside the model they are made on, and driven on
  // what V4 measured of it
  {
    const base = VEHICLE_MODELS["bmw-m1-procar"].simProfile!;
    const make = (modId: string, totalMassKg: number): CarSimProfile => {
      const r = modSimProfile(base, { format: MOD_PHYSICS_FORMAT, profile: { config: { chassis: { totalMassKg } } } }, modId);
      if (!r.ok) throw new Error(r.errors.join("; "));
      return r.profile;
    };
    const [a, b] = [make("mod:a", 1100), make("mod:b", 1300)];
    const has = new Set([...ALL, "car_limits_json"]);
    const on = (s: number, ownPhysics: CarSimProfile | null, vehicleId: VehicleModelId = "bmw-m1-procar") => ({ ...car(s), vehicleId, ownPhysics }) as unknown as V4FieldCar;
    const codes = { a: modVehicleCodeOf(a), b: modVehicleCodeOf(b), base: VEHICLE_CODES["bmw-m1-procar"] };
    const seat = async (link: V4FieldLink) => {
      link.place(1, on(100, a));
      link.place(2, on(120, b));
      link.place(3, on(140, null));
      link.place(4, on(160, a));
      link.place(5, car(180));
      for (let k = 0; k < 60; k++) await settle();
    };
    const lim = { car_limits_json: "{}" };
    const { link, spawnCodes, registered, drivers, calls } = rig(has, new Set(), lim);
    await seat(link);
    check("23. two mods, the car they are made on and a built-in one in one field, each its own car", spawnCodes.slice(1).join() === [codes.a, codes.b, codes.base, codes.a, 1].join(), spawnCodes.join());
    check(
      "23. each registered from its own physics, once",
      registered.get(codes.a) === serializeCarConfigEnvelopeJson("bmw-m1-procar", a) &&
        registered.get(codes.b) === serializeCarConfigEnvelopeJson("bmw-m1-procar", b) &&
        registered.get(codes.base) === serializeCarConfigEnvelopeJson("bmw-m1-procar") &&
        calls.filter((c) => c === `register(${codes.a})`).length === 1,
      calls.join()
    );
    check("23. ...and measured before it is spawned", calls.indexOf(`car_limits_json(${codes.a})`) > calls.indexOf(`register(${codes.a})`) && calls.indexOf(`car_limits_json(${codes.a})`) < calls.indexOf("spawn(1)"), calls.join());
    const grip = new Map(drivers.map(([slot, json]) => [slot, (JSON.parse(json) as { gripScale?: number }).gripScale]));
    const model = v4PlanGrip("bmw-m1-procar", track.id, planCheckFor("bmw-m1-procar", "gt3"));
    check("23. a mod's driver takes a careful share of what was measured, not its base's figure", grip.get(1) === OWN_PHYSICS_PLAN_GRIP && grip.get(2) === OWN_PHYSICS_PLAN_GRIP && grip.get(3) === model && model !== OWN_PHYSICS_PLAN_GRIP, JSON.stringify([...grip]));
    link.dispose();

    // Put on one spot, a mod, another mod and their base each go in on the spot itself (check 22's rule: no place is kept
    // from one car for the next), each as its own car
    const spots = rig(has, new Set(), lim);
    const at = (own: CarSimProfile | null, x: number) => ({ ...on(100, own), worldPosition: { x, y: 0, z: 50 }, placedOn: { x: 10, z: 50, yawRad: 0, speedMs: 0 } }) as unknown as V4FieldCar;
    for (const [slot, own, x] of [[1, a, 10.00001], [2, b, 10.00002], [3, null, 10.00003]] as const) {
      spots.link.place(slot, at(own, x));
      for (let k = 0; k < 20; k++) await settle();
    }
    check(
      "23. on one spot, each goes in on the spot itself and as its own car",
      spots.poses.map((p) => `${p.slot}:${p.x},${p.z},${p.yawRad},${p.speedMs}`).join(" ") === "1:10,50,0,0 2:10,50,0,0 3:10,50,0,0" && spots.spawnCodes.slice(1).join() === [codes.a, codes.b, codes.base].join(),
      `${JSON.stringify(spots.poses)} ${spots.spawnCodes.join()}`
    );
    spots.link.dispose();

    // Settled ahead of the spawns under the codes they are spawned by
    const mt = rig(has, new Set(), lim, {}, track, "wasm-mt");
    await seat(mt.link);
    const seats = mt.ahead[0] ?? [];
    check("23. settled ahead under its own code", [0, 6, 12, 18, 24].map((k) => seats[k + 1]).join() === [codes.a, codes.b, codes.base, codes.a, 1].join(), seats.join());
    mt.link.dispose();

    // Physics V4 refuses, or a sim that can't measure them: the field drives the model, never on an F1 car's limits
    const refused = rig(has, new Set([`register(${codes.a})`]), lim);
    await seat(refused.link);
    check("23. physics V4 refuses: its base, on its base's figures, and said once", refused.spawnCodes[1] === codes.base && refused.spawnCodes[4] === codes.base && refused.spawnCodes[2] === codes.b && refused.warned.filter((w) => w.includes("mod:a's own physics")).length === 1, `${refused.spawnCodes.join()} ${refused.warned.join(" | ")}`);
    refused.link.dispose();
    const old = rig(ALL, new Set(), {});
    await seat(old.link);
    check("23. a sim that can't measure a car: its base drives", old.spawnCodes.slice(1).join() === [codes.base, codes.base, codes.base, codes.base, 1].join(), old.spawnCodes.join());
    old.link.dispose();
  }

  // 24. A room race's contact rules: sent when they change, and taken back when the race is left
  {
    const has = new Set([...ALL, "set_contact_rules"]);
    const { calls, link } = rig(has);
    const rules = new Float64Array(41);
    const sent = () => calls.filter((c) => c.startsWith("set_contact_rules")).length;
    link.setContactRules(rules);
    link.setContactRules(rules);
    check("24. sent once while they stay the same", sent() === 1, calls.join());
    rules[0] = 1;
    link.setContactRules(rules);
    check("24. and again once they change", sent() === 2);
    link.dispose();
    await settle();
    check("24. taken back when the race is left, none after it", sent() === 3 && (link.setContactRules(new Float64Array(41)), sent() === 3));
    check("24. a sim with them lacks nothing", !link.lacksCall("set_contact_rules"));
    const solo = rig(has);
    solo.link.dispose();
    await settle();
    check("24. a race that never had any sends none", !solo.calls.some((c) => c.startsWith("set_contact_rules")), solo.calls.join());
    const old = rig(ALL);
    old.link.setContactRules(rules);
    await settle();
    check("24. a sim without them says so", old.link.lacksCall("set_contact_rules") && !old.link.lacksCall("enable_ai_driver"));
    old.link.dispose();
    // V4 refuses them: sent again though they are the same, a few times, and once it takes them no more
    const refusing = new Set(["set_contact_rules"]);
    const no = rig(has, refusing);
    const asked = () => no.calls.filter((c) => c.startsWith("set_contact_rules")).length;
    const frame = async () => {
      no.link.setContactRules(rules);
      await settle();
    };
    await frame();
    await frame();
    check("24. refused, they are sent again", asked() === 2, String(asked()));
    refusing.clear();
    for (let i = 0; i < 4; i++) await frame();
    check("24. until V4 has them", asked() === 3, String(asked()));
    refusing.add("set_contact_rules");
    rules[0] = 2;
    for (let i = 0; i < 9; i++) await frame();
    check("24. refused for good, not every frame", asked() === 6, String(asked()));
    rules[0] = 3;
    for (let i = 0; i < 9; i++) await frame();
    check("24. others after them are tried as often", asked() === 9, String(asked()));
    no.link.dispose();
  }

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 field link checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
