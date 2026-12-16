/**
 * V4FieldLink (node --import tsx src/lib/v4-field-link-test.ts): it puts each placed AI car into V4 (the AI track and
 * the field's line once, the car, its driver), says which cars the field may put back when stuck (driven, not held),
 * holds and frees them, and carries on where the sim lacks a call (told once, never sent again). On a fake V4 session
 * and RISE Motordrome's track data (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "./track-data";
import type { V4FieldCar } from "./sim/v4-field-car";
import type { V4DriveController } from "./v4-drive-controller";
import { aiTrackJson, fieldLine, V4FieldLink, type V4FieldSession } from "./v4-field-link";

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
function rig(has: ReadonlySet<string>, refuses: ReadonlySet<string> = new Set()) {
  const calls: string[] = [];
  const warned: string[] = [];
  const controller = {
    transport: { view: { load: () => 7 } },
    coordinator: null,
    async fieldCall(name: string, args: readonly unknown[]) {
      // The first number given (a grid place, a line id), else how many arguments
      calls.push(`${name}(${typeof args[0] === "number" ? args[0] : args.length})`);
      if (refuses.has(name)) throw new Error("RuntimeError: memory access out of bounds");
      return has.has(name) ? { applied: true, result: null } : { applied: false, result: null };
    },
    async registerCarConfigJson(code: number) {
      calls.push(`register(${code})`);
    },
    async spawnCar(slot: number) {
      calls.push(`spawn(${slot})`);
    },
  };
  const session: V4FieldSession = { controller: controller as unknown as V4DriveController, ready: true, drawnLeadS: 0, carPoseLive: true };
  const quiet = { info: () => undefined, warn: (...a: unknown[]) => void warned.push(a.map(String).join(" ")) };
  return { calls, warned, link: new V4FieldLink(() => session, track, quiet) };
}
/** What `place` reads of a field car */
const car = (s: number) => {
  const smp = track.getSampleAtDistance(s);
  return { vehicleId: "amg-gt3", racingLineId: "gt3", worldQuaternion: { x: 0, y: 0, z: 0, w: 1 }, worldPosition: smp.position, vxMs: 0 } as unknown as V4FieldCar;
};
const settle = () => new Promise((r) => setTimeout(r, 0));

const ALL = new Set(["load_ai_track_json", "load_ai_line", "enable_ai_driver", "set_car_hold", "retire_car"]);

async function main(): Promise<void> {
  // 1. A sim with the field calls: AI track and line once, then each car and its driver, in order
  {
    const { calls, link } = rig(ALL);
    link.place(3, car(100));
    link.place(4, car(120));
    await settle();
    await settle();
    check("1. the AI track and the line go once, before the first car", calls.slice(0, 2).join() === "load_ai_track_json(1),load_ai_line(1)", calls.join());
    check("1. each car spawned, then its driver", calls.slice(2).join() === "spawn(3),enable_ai_driver(3),spawn(4),enable_ai_driver(4)", calls.join());
    check("1. counted", link.stats.spawns === 2 && link.stats.drivers === 2 && link.stats.lacking.length === 0, JSON.stringify(link.stats));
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
    check("3. driven again once spawned anew", link.recoverable(4) && calls.at(-1) === "enable_ai_driver(4)", calls.join());

    // 4. Leaving the race takes the cars out
    link.dispose();
    await settle();
    check("4. each spawned car retired", calls.filter((c) => c.startsWith("retire_car")).length === 2, calls.join());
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

  // 7. The race's holds: wanted before the car is in V4, sent right after its driver; for a car in V4, sent at once
  {
    const { calls, link } = rig(ALL);
    link.place(2, car(60));
    link.setHold(2, 1);
    for (let k = 0; k < 4; k++) await settle();
    check("7. a hold asked before the spawn goes after the car and its driver", calls.slice(-3).join() === "spawn(2),enable_ai_driver(2),set_car_hold(2)", calls.join());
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

  // 6. What goes to V4: the AI track's samples and the line, evenly along the lap
  {
    const j = JSON.parse(aiTrackJson(track)) as { metadata: { lengthMeters: number }; samples: { p: number[]; w: number }[] };
    check("6. the AI track: the lap's length, a sample every ~5 m", Math.abs(j.metadata.lengthMeters - track.totalLengthM) < 1e-9 && Math.abs(track.totalLengthM / j.samples.length - 5) < 0.1, `${j.samples.length}`);
    check("6. every sample finite, a road width", j.samples.every((s) => s.p.every(Number.isFinite) && s.w > 3));
    const line = fieldLine(track, "gt3");
    let ok = line.length === j.samples.length * 2;
    for (let i = 1; ok && i < line.length / 2; i++) ok = line[i * 2] > line[i * 2 - 2] && Number.isFinite(line[i * 2 + 1]);
    check("6. the line: [s, n] pairs, s rising, n finite", ok);
  }

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 field link checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
