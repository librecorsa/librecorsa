/**
 * A lap driven on the V4 physics never reaches a board: the game does not send it (`lapGoesOnBoards`), and the API
 * refuses one sent anyway (cloudflare/api/lap-check.ts `checkLap`), with its ghost. Every lap of a page that asked for
 * V4 (`?sim=v4|sidecar|wasm-mt|wasm-st`) is marked so (`v4LapMark`, drive-session.ts), whichever car drew it, and the
 * upload path (`postLap`, the only way a lap and a weekly challenge lap go up, retries included) sends none of them.
 *
 * Run: npx tsx src/lib/sim/v4-lap-off-boards-test.ts
 */
import { checkLap } from "../../../cloudflare/api/lap-check";
import { lapGoesOnBoards, type LapRecording } from "./lap-types";
import { V4_SIM_MODES, v4LapMark, v4PhysicsRequested } from "./v4-realism";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

const conditions = { assists: "semi_pro", realism: "standard", surface: "dry", compound: "medium", physicsVersion: 8 };
const rec = (sim?: "v4") => ({ version: 1, trackId: "daytona", vehicle: "ferrari-488-gte", lapTimeMs: 103_800, conditions: { ...conditions, ...(sim ? { sim } : {}) } });

check("the game does not send a V4 lap", lapGoesOnBoards(rec("v4") as unknown as LapRecording) === false);
const refused = checkLap(rec("v4"));
check("the API refuses one sent anyway", !refused.ok && /V4/.test(refused.ok ? "" : refused.error), JSON.stringify(refused));
const plain = checkLap(rec());
check("a lap on the game's physics is not refused for that", plain.ok || !/V4/.test(plain.error), JSON.stringify(plain).slice(0, 160));

// Every lap of a page that asked for V4 is marked, whichever car drew it; a page that did not marks none
for (const mode of V4_SIM_MODES) {
  const marked = { ...rec(), conditions: { ...conditions, ...v4LapMark(v4PhysicsRequested(`?sim=${mode}&car=lc26`)) } };
  const sent = checkLap(marked);
  check(`?sim=${mode}: the lap is marked V4, the game does not send it and the API refuses it`, "sim" in marked.conditions && marked.conditions.sim === "v4" && !lapGoesOnBoards(marked as unknown as LapRecording) && !sent.ok);
}
for (const search of ["", "?car=lc26", "?sim=ts", "?v4field=1"]) {
  const lap = { ...rec(), conditions: { ...conditions, ...v4LapMark(v4PhysicsRequested(search)) } };
  check(`"${search}": not marked, not kept off for it`, !("sim" in lap.conditions) && lapGoesOnBoards(lap as unknown as LapRecording));
}

// The upload itself: a V4 lap (and a weekly challenge's) is never sent, nor kept to send again
void (async () => {
  let fetches = 0;
  const g = globalThis as unknown as { fetch: typeof fetch; localStorage?: Storage };
  const realFetch = g.fetch;
  g.fetch = (async () => {
    fetches++;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const store = new Map<string, string>();
  g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: () => null, length: 0 } as Storage;
  try {
    const { postLap } = await import("../net/board-queue");
    const lap = { ...rec("v4"), driverName: "Test", driverCode: "TST", recordedAt: Date.now(), sampleHz: 10, sectorTimesMs: [34_600, 34_600, 34_600], data: [] } as unknown as LapRecording;
    const res = await postLap(lap, { name: "Test", code: "TST" }, "auto" as never);
    const res2 = await postLap(lap, { name: "Test", code: "TST" }, "auto" as never, { event: "2026-W51" });
    check("postLap sends no V4 lap, to a board or a weekly challenge, and keeps none to retry", !res.ok && !res2.ok && fetches === 0 && [...store.keys()].every((k) => !/miss|queue/i.test(k)), `fetches ${fetches} keys ${[...store.keys()].join()}`);
  } finally {
    g.fetch = realFetch;
  }

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 off-boards checks passed.`);
  process.exit(failures ? 1 : 0);
})();
