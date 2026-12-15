/**
 * A lap driven on the V4 physics never reaches a board: the game does not send it (`lapGoesOnBoards`), and the API
 * refuses one sent anyway (cloudflare/api/lap-check.ts `checkLap`), with its ghost.
 *
 * Run: npx tsx src/lib/sim/v4-lap-off-boards-test.ts
 */
import { checkLap } from "../../../cloudflare/api/lap-check";
import { lapGoesOnBoards, type LapRecording } from "./lap-types";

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

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 off-boards checks passed.`);
process.exit(failures ? 1 : 0);
