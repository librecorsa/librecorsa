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

// 4. Race control's and the fair-play guard's inputs, the car's own contact safety, the flags
{
  const guard = between("const gc = onlineCar(onlineTailCar);", "const retiredAtS = ");
  check("4. the guard block is where it was", guard.length > 0);
  check("4. the guard judges the driven car", has(guard, "speedMs: gc.speedKmh / 3.6") && has(guard, "trackS: gcS") && has(guard, "offTrack: gc.offTrack") && has(guard, "vehicleOwnSpeedMs(track, physics.vehicleId, gcS)"));
  check("4. its own contact safety (input, speed, place, nearest player) is the driven car's", has(guard, "Math.abs(gc.steerNorm) > 0.05") && has(guard, "gc.throttle > 0.05") && has(guard, "speedMs: gc.speedKmh / 3.6,\n          hasInput") && has(guard, "const pos = gc.fromV4 ? gc.pos"));
  check("4. nothing of the TS car's motion in it", !/physics\.(steerAngleNorm|sMeters|telemetry\.(throttle|brake|speedKmh|offTrack))/.test(guard));
  const ingest = between("mpRace.stewardIngest(", "mpRace.stewardTick(hostMs);");
  check("4. a host's race control takes the driven car's state", has(ingest, "otc.fromV4 ? [otc.quat.x") && ["angVel: [0, otc.yawRateRadS, 0]", "speedKmh: otc.speedKmh", "brake: otc.brake", "throttle: otc.throttle", "trackS: otc.trackS", "off: otc.offTrack"].every((f) => has(ingest, f)));
  check("4. the flags (the director's, the yellows) read the driven car", has(src, "mpRace.flagTick(dtSeconds, Math.abs(otc.vxMs)") && has(src, "mpFrame.raceTimeS, otc.trackS, (v, s) =>"));
  check("4. no online damage from the TS shadow while V4 drives", has(src, `mpFrame.phase === "racing" && !otc.fromV4) damageFeed.update(mpRace.damage, physics);`));
  check("4. the start judges read the driven car (jump start, rolling speed)", has(src, "v4Reads() ? v4CarTel!.speedMs : physics.telemetry.speedMs") && has(src, "v4Reads() ? Math.abs(v4CarTel!.speedMs) * 3.6 : physics.telemetry.speedKmh"));
}

// 5. V4 drives in a room, and the other players go to it as bodies where the room's rule makes them solid
{
  check("5. V4 drives the drawn car online too (not kept off in a room or a race)", has(src, "const v4Drives = !replaying && !watching;") && !/const v4Drives = [^;]*(mpRace|isInOnlineRoom)/.test(src));
  const tail = between("const otc = onlineCar(onlineTailCar);", "// (drawn see-through as the tail judged them)");
  check(
    "5. the others go to V4's car as bodies for every page, no address switch",
    has(tail, "const v4Remote = v4Play !== null && (otc.fromV4 || roomAi !== null) ? v4Play : null;") &&
      !has(src, "v4remote") && !has(src, "v4GhostsOthers") &&
      has(tail, "localSafetyGhost: localSafety.ghost || away || watching,")
  );
  check(
    "5. the solid ones go to V4 (set_remote_cars), not as a push on the TS shadow",
    has(tail, "v4Feed: v4Remote ? { feed: v4RemoteFeed,") && has(tail, "if (v4Remote) v4Remote.setRemoteCars(v4RemoteFeed.end());")
  );
  check(
    "5. and car-0 remote incidents drain before begin() into the shared onPeerHit callback and carContact",
    has(tail, "if (v4Remote && !aiField)") &&
      /v4RemoteIncidents\.drain\(\s*v4Remote\.controller\.transport\?\.view,\s*v4RemoteFeed,/.test(tail) &&
      tail.indexOf("v4RemoteIncidents.drain(") < tail.indexOf("if (v4Remote) v4RemoteFeed.begin();") &&
      has(tail, "v4RemoteIncidents.reset();") &&
      has(src, "field instanceof V4AiField ? field.playerCarContact : v4RemoteIncidents.carContact")
  );
  check(
    "5. a room's AI cars are in the host's V4 world: its car touches them while V4 drives it, a ghost to them else",
    has(tail, "hostSafetyGhost: localSafety.ghost || away || !otc.fromV4,") && has(tail, "hostPaused: !driving,")
  );
  check("5. their contacts with it are the host's, by the grid place V4 names", has(tail, "(place) => roomAi?.idAt(place) ?? null"));
  check(
    "5. V4 hears which cars touch before the bodies it goes by",
    has(tail, "if (v4Remote) roomAi?.judgeContacts(") && tail.indexOf("roomAi?.judgeContacts(") > tail.indexOf("touchOtherPlayers(") && tail.indexOf("roomAi?.judgeContacts(") < tail.indexOf("v4Remote.setRemoteCars(v4RemoteFeed.end())")
  );
  check(
    "5. the host's car not driven, V4 and the room's AI cars run on",
    /else if \(roomAiHost\.running\) \{[\s\S]{0,500}?v4Play\?\.frame\(\{\}, dtSeconds, nowMs\);/.test(src)
  );
  check(
    "5. a host who leaves after its flag: its race's AI cars hear of the book it keeps",
    /roomAiHost\.sync\(mpRace, mpFrame, \{[\s\S]{0,500}?kept: keptBook,/.test(src)
  );
  check("5. a room's qualifying and practice laps are the driven car's", (src.match(/const t = v4Reads\(\) \? v4CarTel! : physics\.telemetry;/g) ?? []).length >= 2);
  const panel = readFileSync(new URL("../../components/hud/MultiplayerPanel.tsx", import.meta.url), "utf8");
  check("5. the room's contact rule is said as it is (no `the others are ghosts` hint)", !has(panel, "v4GhostsHint") && has(panel, "collisionHint(settings.collisions)"));
}

// 6. A room race's damage, standing, HUD reads
{
  check("6. a room race's damage rule is V4's level for the car", (src.match(/mpRace \? \(mpRace\.start\.rules\?\.damage \?\? "off"\)/g) ?? []).length === 2);
  check("6. and its readout and wreck are V4's while it drives", has(src, "const v4RoomDamage = mpRace?.damage && v4Reads()") && has(src, "v4Play?.damageStatus()?.terminal === true : mpRace?.damage?.terminal === true"));
  check("6. the race's status gets the driven car's speed", has(src, "mpRace.status(mpFrame, drivenSpeedMs())"));
  check("6. the radar, the tower's gaps and the flag panels read the driven car", has(src, "radarInvQ.copy(drivenQuat())") && has(src, "radarRel.copy(p.position).sub(drivenPos())") && has(src, "let deltaS = p.trackS - drivenS;") && has(src, "self.s = playerLapS();") && !has(src, "p.trackS - physics.sMeters"));
}

console.log(failures === 0 ? `All ${checks} V4 online wiring checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
