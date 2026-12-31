/**
 * Mouse steering's curves (mouse-steer.ts), headlessly:
 *
 *  1. The pointer's share of its travel: the middle 0, the travel's ends ±1 and beyond them no more; a travel out of its
 *     range is clamped and a missing one is the default.
 *  2. Off V4 the steering is the pointer's share to the power 1.18 at every speed, as it always was.
 *  3. On V4 a slow car steers as off V4. Faster, for every car's lock: no more steering than off V4 anywhere, full lock
 *     still at the travel's end, always more steering further out, and over the first 55 % of the travel never more than
 *     the angle a car corners hardest with at that speed; an F1 car has just that angle there from 100 km/h up.
 *  4. The steering for a pointer held still changes smoothly with the car's speed, and is the same left and right.
 *  5. The page steers a V4 car with the V4 curve, at the speed and the lock of the car it drives.
 *
 * Run: npx tsx src/lib/input/mouse-steer-test.ts
 */
import { readFileSync } from "node:fs";
import { VEHICLE_MODELS } from "../cars/vehicle-models";
import { serializeCarConfigJson } from "../v4-session-adapter";
import { MOUSE_STEER_TRAVEL_DEFAULT, mousePointerShare, mouseSteer, v4BestSteerDeg, v4MouseSteer, V4_MOUSE_BEST_AT } from "./mouse-steer";
import type { VehicleModelId } from "@/types/f1";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
}
const near = (a: number, b: number, by = 1e-12) => Math.abs(a - b) <= by;

console.log("The pointer");
check("the middle is 0, the travel's ends ±1", near(mousePointerShare(960, 1920, 0.65), 0) && near(mousePointerShare(960 + 624, 1920, 0.65), 1) && near(mousePointerShare(960 - 312, 1920, 0.65), -0.5));
check("past the ends it stays there", mousePointerShare(1919, 1920, 0.65) === 1 && mousePointerShare(0, 1920, 0.65) === -1);
check("a travel out of range is clamped, a missing one the default", near(mousePointerShare(960 + 96, 1920, 0.01), 0.5) && near(mousePointerShare(1440, 1920, 7), 0.5) && mousePointerShare(1100, 1920, Number.NaN) === mousePointerShare(1100, 1920, MOUSE_STEER_TRAVEL_DEFAULT));

const SHARES = Array.from({ length: 101 }, (_, i) => i / 100);
console.log("Off V4");
check("the pointer's share to the power 1.18", SHARES.every((x) => near(mouseSteer(x), Math.pow(x, 1.18)) && near(mouseSteer(-x), -Math.pow(x, 1.18))));

console.log("On V4");
const locks = (Object.keys(VEHICLE_MODELS) as VehicleModelId[]).map((id) => ({
  id: id as string,
  deg: (JSON.parse(serializeCarConfigJson(id)) as { chassis: { maxRoadWheelDeg: number } }).chassis.maxRoadWheelDeg,
}));
check("every car has a lock", locks.length > 20 && locks.every((c) => c.deg > 5 && c.deg < 60), JSON.stringify(locks.filter((c) => !(c.deg > 5 && c.deg < 60))));
const KMH = [0, 20, 40, 60, 80, 100, 130, 160, 200, 250, 300, 340];
const every = (ok: (deg: number, ms: number) => boolean): string => locks.flatMap((c) => KMH.filter((kmh) => !ok(c.deg, kmh / 3.6)).map((kmh) => `${c.id} at ${kmh}`)).join(", ");
const slow = locks.filter((c) => !SHARES.every((x) => v4MouseSteer(x, 20 / 3.6, c.deg) === mouseSteer(x)));
check("at 20 km/h it is the curve off V4", slow.length === 0, slow.map((c) => c.id).join(", "));
let bad = every((deg, ms) => SHARES.every((x) => v4MouseSteer(x, ms, deg) <= mouseSteer(x) + 1e-12));
check("never more steering than off V4", bad === "", bad);
bad = every((deg, ms) => near(v4MouseSteer(1, ms, deg), 1) && near(v4MouseSteer(-1, ms, deg), -1) && v4MouseSteer(0, ms, deg) === 0);
check("full lock at the travel's ends, none in the middle", bad === "", bad);
bad = every((deg, ms) => SHARES.slice(1).every((x) => v4MouseSteer(x, ms, deg) > v4MouseSteer(x - 0.01, ms, deg)));
check("further out always steers more", bad === "", bad);
bad = every((deg, ms) => v4MouseSteer(V4_MOUSE_BEST_AT, ms, deg) * deg <= v4BestSteerDeg(ms) + 1e-9);
check("55 % of the travel is never past the angle a car corners hardest with", bad === "", bad);
const f1 = locks.find((c) => c.id === "lc26")!.deg;
check("the LC26 has that angle there from 100 to 340 km/h", [100, 160, 250, 340].every((kmh) => near(v4MouseSteer(V4_MOUSE_BEST_AT, kmh / 3.6, f1) * f1, v4BestSteerDeg(kmh / 3.6), 1e-9)));
check("the same left and right", SHARES.every((x) => near(v4MouseSteer(-x, 50, f1), -v4MouseSteer(x, 50, f1))));
let jump = 0;
for (const c of locks) for (const x of [0.2, 0.5, 0.8, 0.95]) for (let kmh = 1; kmh <= 340; kmh++) jump = Math.max(jump, Math.abs(v4MouseSteer(x, kmh / 3.6, c.deg) - v4MouseSteer(x, (kmh - 1) / 3.6, c.deg)) * c.deg);
check("a pointer held still turns the wheels less than 1.2° for each km/h", jump < 1.2, jump.toFixed(2));
check("a car with no lock or no speed yet steers as off V4", v4MouseSteer(0.5, 60, 0) === mouseSteer(0.5) && v4MouseSteer(0.5, Number.NaN, 20) === mouseSteer(0.5));

console.log("The page");
const page = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
check("a V4 car steers with the V4 curve, at its own speed and lock", /v4Reads\(\)\s*\? v4MouseSteer\(mouseSteering\.share, drivenSpeedMs\(\), physics\.maxSteerAngleRad \* \(180 \/ Math\.PI\)\)\s*: mouseSteer\(mouseSteering\.share\)/.test(page));

console.log(`${checks - failures}/${checks} checks passed`);
process.exit(failures === 0 ? 0 : 1);
