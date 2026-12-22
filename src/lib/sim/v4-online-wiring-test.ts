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

// 5. V4 drives in a room, the others ghosted to it, and says so only on a V4 page
{
  check("5. V4 drives the drawn car online too (not kept off in a room or a race)", has(src, "const v4Drives = !replaying && !watching;") && !/const v4Drives = [^;]*(mpRace|isInOnlineRoom)/.test(src));
  const tail = between("const otc = onlineCar(onlineTailCar);", "// (drawn see-through as the tail judged them)");
  check(
    "5. the others are ghosts to V4's car unless they go to V4 as bodies (`?v4remote`): no half-applied contact",
    has(tail, "const v4Remote = otc.fromV4 && v4RemoteOn && v4Play !== null ? v4Play : null;") &&
      has(tail, "const v4GhostsOthers = otc.fromV4 && v4Remote === null;") &&
      has(tail, "localSafetyGhost: localSafety.ghost || away || watching || v4GhostsOthers,")
  );
  check(
    "5. with `?v4remote` the solid ones go to V4 (set_remote_cars), not as a push on the TS shadow",
    has(tail, "v4Feed: v4Remote ? { feed: v4RemoteFeed,") && has(tail, "if (v4Remote) v4Remote.setRemoteCars(v4RemoteFeed.end());")
  );
  check(
    "5. with `?v4remote` and no AI field, car-0 remote incidents drain before begin() into the shared onPeerHit callback and carContact",
    has(tail, "if (v4Remote && !aiField)") &&
      has(tail, "v4RemoteIncidents.drain(v4Remote.controller.transport?.view, v4RemoteFeed,") &&
      tail.indexOf("v4RemoteIncidents.drain(") < tail.indexOf("if (v4Remote) v4RemoteFeed.begin();") &&
      has(tail, "v4RemoteIncidents.reset();") &&
      has(src, "field instanceof V4AiField ? field.playerCarContact : v4RemoteIncidents.carContact")
  );
  check("5. a V4 host's car is a ghost to the room's AI cars too, bodies or not", has(tail, "hostSafetyGhost: localSafety.ghost || away || otc.fromV4,"));
  check("5. a room's qualifying and practice laps are the driven car's", (src.match(/const t = v4Reads\(\) \? v4CarTel! : physics\.telemetry;/g) ?? []).length >= 2);
  const panel = readFileSync(new URL("../../components/hud/MultiplayerPanel.tsx", import.meta.url), "utf8");
  check("5. the room's rules say so, on a V4 page only", has(panel, "const v4Ghosts = typeof window !== \"undefined\" && v4PhysicsRequested(window.location.search);") && (panel.match(/v4Ghosts \? tx\("v4GhostsHint"\)|v4Ghosts\n            \? tx\("v4GhostsHint"\)/g) ?? []).length === 2);
  const locales = ["ar", "de", "en", "es", "fr", "id", "it", "ja", "ko", "pt-BR", "tr", "vi", "zh-Hans", "zh-Hant"];
  const said = locales.filter((l) => {
    const hud = JSON.parse(readFileSync(new URL(`../../i18n/messages/${l}/hud.json`, import.meta.url), "utf8")) as { multiplayerPanel?: { settings?: Record<string, string> } };
    return (hud.multiplayerPanel?.settings?.v4GhostsHint ?? "").length > 0;
  });
  check("5. in all 14 languages", said.length === locales.length, locales.filter((l) => !said.includes(l)).join());
}

console.log(failures === 0 ? `All ${checks} V4 online wiring checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
