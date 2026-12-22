/**
 * A page on the V4 test physics online (npx tsx src/lib/net/v4-online-guard-test.ts): it races no open (scheduled)
 * race, whose result the race server stores with the open races' results and ratings as one on the game's own physics,
 * and a page without `?sim=` still can; and a room never mixes the two physics: a host refuses a guest on the other one
 * with the reason `physics` (not "update the game"), and a guest that hears a host on the other physics leaves, saying so.
 */
import { MultiplayerSyncManager } from "../sim/multiplayer-sync";
import { PROTOCOL_VERSION, sanitizeControl } from "./wire";
import { noteV4PhysicsRevision, physicsApart, roomSimRevision, v4PhysicsRevision, V4_PHYSICS_REVISION, V4_ROOM_SIM_BASE } from "../sim/v4-realism";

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

const g = globalThis as unknown as Record<string, unknown>;
let sockets: string[] = [];
class FakeSocket {
  readyState = 0;
  binaryType = "arraybuffer";
  onopen: unknown = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
  constructor(url: string) {
    sockets.push(url);
  }
  send(): void {}
  close(): void {}
}
g.WebSocket = FakeSocket;
const page = (search: string) => {
  g.window = { location: { search, origin: "http://localhost:3000", href: `http://localhost:3000/play${search}`, protocol: "http:", host: "localhost:3000", hostname: "localhost" } };
};

// 1. Scheduled races
for (const search of ["?sim=v4", "?sim=v4&v4field=1", "?sim=sidecar", "?sim=wasm-mt", "?sim=wasm-st"]) {
  page(search);
  sockets = [];
  const mp = new MultiplayerSyncManager({ clock: () => 0 });
  mp.joinScheduledRace();
  check(`1. ${search}: no open race joined, said so`, sockets.length === 0 && mp.raceStatus.state === "error" && mp.raceStatus.text.length > 0 && !mp.inScheduledRace, `${sockets.join()} ${mp.raceStatus.state}`);
}
{
  page("?car=lc26");
  sockets = [];
  const mp = new MultiplayerSyncManager({ clock: () => 0 });
  mp.joinScheduledRace();
  check("1. a page without ?sim= joins the open race as ever", sockets.length > 0 || mp.raceStatus.state === "joining", `${sockets.join()} ${mp.raceStatus.state}`);
  mp.leaveScheduledRace();
}
{
  // A window with no location (a test harness's): no V4 physics asked, nothing thrown
  g.window = {};
  sockets = [];
  const mp = new MultiplayerSyncManager({ clock: () => 0 });
  let threw: unknown = null;
  try {
    mp.joinScheduledRace();
  } catch (e) {
    threw = e;
  }
  check("1. a window without a location: the open race joined, nothing thrown", threw === null && mp.raceStatus.state !== "error", String(threw));
  mp.leaveScheduledRace();
}

// 2. The physics revision a page says, and which pairs are on different physics
{
  const ts = 12;
  const v4 = roomSimRevision(ts, true);
  check("2. a V4 page says a revision apart from the game's own", roomSimRevision(ts, false) === ts && v4 >= V4_ROOM_SIM_BASE && v4 <= 1e6);
  check("2. V4 against the game's own, either way, is the other physics", physicsApart(v4, ts) && physicsApart(ts, v4));
  check("2. the game's own on another revision is another version, not physics", !physicsApart(13, ts) && !physicsApart(undefined, ts) && !physicsApart(v4, v4));
  check("2. two V4 revisions are on different physics", physicsApart(v4 + 1, v4));
  // The loaded build's own revision (the worker's ready, `v4_physics_revision()`), the constant only until it has said
  check("2. before the build says: V4's revision is the constant", v4PhysicsRevision() === V4_PHYSICS_REVISION && v4 === V4_ROOM_SIM_BASE + V4_PHYSICS_REVISION);
  noteV4PhysicsRevision(null);
  noteV4PhysicsRevision(2.5);
  noteV4PhysicsRevision(-3);
  noteV4PhysicsRevision("2");
  check("2. a build without it (null) or a nonsense number changes nothing", v4PhysicsRevision() === V4_PHYSICS_REVISION);
  noteV4PhysicsRevision(2);
  const v4r2 = roomSimRevision(ts, true);
  check("2. the build says 2: the page says V4 revision 2 in a room", v4r2 === V4_ROOM_SIM_BASE + 2 && roomSimRevision(ts, false) === ts, String(v4r2));
  check("2. ...apart from a page still on revision 1, and from the game's own", physicsApart(v4, v4r2) && physicsApart(ts, v4r2));
  noteV4PhysicsRevision(V4_PHYSICS_REVISION);
  const parsed = sanitizeControl({ type: "refuse", reason: "physics" });
  check("2. the refusal crosses the wire", parsed !== null && parsed.type === "refuse" && parsed.reason === "physics", JSON.stringify(parsed));
}

// 3. The host refuses a guest on the other physics, as `physics`; the same physics is taken; another version is `version`
type Private = { handleEnvelope(env: unknown, via: unknown): void; helloMessage(): { sim?: number } };
const helloOf = (search: string): { sim?: number } => {
  page(search);
  return (new MultiplayerSyncManager({ clock: () => 0 }) as unknown as Private).helloMessage();
};
const refusalTo = (hostSearch: string, guestHello: Record<string, unknown>): string | null => {
  page(hostSearch);
  const host = new MultiplayerSyncManager({ clock: () => 0 });
  host.isHost = true;
  const sent: string[] = [];
  const via = { remoteId: "rtc-g1", ctl: { readyState: "open", send: (m: string) => void sent.push(m) }, dc: null };
  (host as unknown as Private).handleEnvelope({ ctl: guestHello, from: "peer_g1" }, via);
  for (const m of sent) {
    const ctl = (JSON.parse(m) as { ctl?: { type?: string; reason?: string } }).ctl;
    if (ctl?.type === "refuse") return ctl.reason ?? "?";
  }
  return null;
};
{
  const v4Hello = { type: "hello", name: "V", code: "VVV", color: "#fff", ...helloOf("?sim=v4"), proto: PROTOCOL_VERSION, ai: true, aiMax: 8, timed: true };
  const tsHello = { type: "hello", name: "T", code: "TTT", color: "#fff", ...helloOf("?car=lc26"), proto: PROTOCOL_VERSION, ai: true, aiMax: 8, timed: true };
  check("3. a page's hello says its physics", (v4Hello.sim ?? 0) >= V4_ROOM_SIM_BASE && (tsHello.sim ?? 0) < V4_ROOM_SIM_BASE, `${v4Hello.sim} ${tsHello.sim}`);
  check("3. a host on the game's physics refuses a V4 guest: physics", refusalTo("?car=lc26", v4Hello) === "physics");
  check("3. a V4 host refuses a guest on the game's physics: physics", refusalTo("?sim=v4", tsHello) === "physics");
  check("3. a V4 host takes a V4 guest", refusalTo("?sim=v4&v4field=1", v4Hello) === null);
  check("3. a host takes a guest on its own physics", refusalTo("?car=lc26", tsHello) === null);
  check("3. another version of the game is still told to update", refusalTo("?car=lc26", { ...tsHello, proto: PROTOCOL_VERSION + 1 }) === "version");
}

// 4. A guest told `physics` by its host, or hearing a host's lobby on the other physics, leaves and says so
{
  page("?sim=v4");
  const guest = new MultiplayerSyncManager({ clock: () => 0 });
  const via = { remoteId: "rtc-h", ctl: { readyState: "open", send: () => undefined }, dc: null };
  (guest as unknown as Private).handleEnvelope({ ctl: { type: "refuse", reason: "physics" }, from: "peer_h" }, via);
  check("4. refused for its physics: left, the physics notice", guest.status.left?.why === "physics" && guest.status.state === "error", JSON.stringify(guest.status).slice(0, 200));
}

console.log(failures === 0 ? `All ${checks} V4 online guard checks passed.` : `${failures} of ${checks} checks failed.`);
process.exit(failures > 0 ? 1 : 0);
