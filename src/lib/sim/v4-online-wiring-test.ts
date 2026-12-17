/**
 * What an online room reads of the player's car is the driven car's (npx tsx src/lib/sim/v4-online-wiring-test.ts):
 * V4's while it drives the drawn car (`?sim=v4`), through drive-session.ts's `onlineCar` (v4-online-car.ts) and
 * `playerLapS`, never the TS shadow, which soon leaves V4's line. A check on drive-session.ts's source, so a reader
 * changed back to the TS car shows here; what the readings are is v4-online-car-test.ts's.
 */
import { readFileSync } from "node:fs";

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

const src = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
/** The source from `from` to the first `to` after it ("" when either is missing) */
function between(from: string, to: string): string {
  const a = src.indexOf(from);
  if (a < 0) return "";
  const b = src.indexOf(to, a + from.length);
  return b < 0 ? "" : src.slice(a, b);
}
const has = (block: string, needle: string): boolean => block.includes(needle);

// 1. The state packet
{
  const packet = between("const interpolatedPeers = multiplayerSync.update(", "// A peer on another circuit");
  check("1. the packet block is where it was", packet.length > 0);
  check("1. its pose and velocity: the driven car's", has(src, "const oc = onlineCar(onlineFrameCar);") && has(src, "oc.fromV4 ? oc.pos : physics.worldPosition") && has(src, "oc.fromV4 ? oc.quat : physics.worldQuaternion") && has(src, "oc.fromV4 ? oc.vel : carVelocityWorld"));
  for (const field of ["angVel: [0, oc.yawRateRadS, 0]", "steerAngle: steerAngleOf(oc.steerNorm)", "oc.wheelRpms[0]", "throttle: oc.throttle", "brake: oc.brake", "speedKmh: oc.speedKmh", "trackS: oc.trackS", "off: oc.offTrack", "dist: Math.round(oc.trackS * 10) / 10"]) {
    check(`1. the packet's ${field.split(":")[0]}`, has(packet, field), field);
  }
  check("1. nothing of the TS car's motion in the packet", !/physics\.(yawRateRadS|steerAngleNorm|wheels|sMeters|telemetry\.(throttle|brake|speedKmh|offTrack))/.test(packet));
}

// 2. Race progress: the lap clock, a tow's and a pits order's rewind
{
  check("2. the race's lap clock counts the driven car's place", has(src, "mpRace.lapClock.update(playerLapS(), raceTimeS"));
  check("2. no lap clock fed the TS car's place", !has(src, "mpRace.lapClock.update(physics.sMeters"));
  const tow = between("const moveTowedCar = (", "pageAwaySinceFrame = false");
  check("2. a tow's distance back is from the driven car's place", has(tow, "const fromS = playerLapS();") && !has(tow, "const fromS = physics.sMeters"));
  const pits = between("if (mpRace.stewards.takePitsOrder()) {", "mpRace.compound = physics.tireCompound;");
  check("2. a pits order's distance back is from the driven car's place", has(pits, "(((playerLapS() - boxS) % L) + L) % L") && !has(pits, "physics.sMeters"));
  check("2. playerLapS is V4's place while V4 drives", has(src, "const playerLapS = (): number => (v4Reads() ? v4OnLap.s : physics.sMeters);"));
}

// 3. Contact with the other players: the verdict's inputs (where the car is, how fast it moves, its brake)
{
  const tail = between("const otc = onlineCar(onlineTailCar);", "// (drawn see-through as the tail judged them)");
  check("3. the contact tail is where it was", tail.length > 0);
  check("3. its pose and velocity: the driven car's", has(tail, "const pos = otc.fromV4 ? otc.pos : physics.worldPosition;") && has(tail, "const vel = otc.fromV4\n          ? otc.vel"));
  check("3. the guard's and the clear hold's view of the car: the driven car's", has(tail, "guardSelf.x = seenPos.x;") && has(tail, "guardSelf.vx = seenVel.x;") && has(tail, "guardSelf.brake = otc.brake;"));
  check("3. the closing speed from the driven car's velocity", /touchOtherPlayers\([\s\S]*?\n          vel,\n/.test(tail));
}

console.log(failures === 0 ? `All ${checks} V4 online wiring checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
