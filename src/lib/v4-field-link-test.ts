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
function rig(has: ReadonlySet<string>) {
  const calls: string[] = [];
  const controller = {
    transport: { view: { load: () => 7 } },
    coordinator: null,
    async fieldCall(name: string, args: readonly unknown[]) {
      // The first number given (a grid place, a line id), else how many arguments
      calls.push(`${name}(${typeof args[0] === "number" ? args[0] : args.length})`);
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
  const quiet = { info: () => undefined, warn: () => undefined };
  return { calls, link: new V4FieldLink(() => session, track, quiet) };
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
