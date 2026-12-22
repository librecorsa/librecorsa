/**
 * V4 online (npx tsx src/lib/net/v4-online-guard-test.ts): a V4 page races the open (scheduled) races, saying its
 * physics revision on the socket; a room never mixes two physics revisions, and a page on another one (an older one
 * with the game's own physics too) is told to reload, `version`, which every build knows.
 */
import { readFileSync } from "node:fs";
import type { MultiplayerSyncManager as Manager } from "../sim/multiplayer-sync";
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

// (the API base is read when its module loads, so this goes before the dynamic import below)
process.env.NEXT_PUBLIC_ONLINE_API = "https://librecorsa.test/api";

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
g.fetch = async () => new Response(JSON.stringify({ rooms: true, relay: false, races: true, board: true, raceSlotS: 900 }));
g.localStorage = { getItem: () => null, setItem: () => undefined };
let MultiplayerSyncManager: typeof Manager;
const page = (search: string) => {
  g.window = { location: { search, origin: "http://localhost:3000", href: `http://localhost:3000/play${search}`, protocol: "http:", host: "localhost:3000", hostname: "localhost" } };
};
const OWN = V4_ROOM_SIM_BASE + V4_PHYSICS_REVISION;

// 1. Scheduled races: a V4 page joins, and says its revision on the socket
async function scheduled(): Promise<void> {
  page("?sim=v4");
  sockets = [];
  const mp = new MultiplayerSyncManager({ clock: () => 0 });
  mp.joinScheduledRace();
  for (let i = 0; i < 20 && sockets.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  check("1. a V4 page joins the open race", mp.raceStatus.state !== "error" && mp.inScheduledRace, mp.raceStatus.state);
  const url = sockets.find((u) => u.includes("/races/"));
  check("1. its socket says its physics revision", url !== undefined && url.includes(`&sim=${OWN}`), sockets.join());
  mp.leaveScheduledRace();
}

// 2. The physics revision a page says, and which pairs are on different physics
function revisions(): void {
  const ts = 12;
  const v4 = roomSimRevision(ts, true);
  check("2. a V4 page says a revision apart from the game's own", roomSimRevision(ts, false) === ts && v4 >= V4_ROOM_SIM_BASE && v4 <= 1e6);
  check("2. V4 against the game's own, either way, is the other physics", physicsApart(v4, ts) && physicsApart(ts, v4));
  check("2. the game's own on another revision is another version, not physics", !physicsApart(13, ts) && !physicsApart(undefined, ts) && !physicsApart(v4, v4));
  check("2. two V4 revisions are on different physics", physicsApart(v4 + 1, v4));
  // The loaded build's own revision (the worker's ready, `v4_physics_revision()`), the constant only until it has said
  check("2. before the build says: V4's revision is the constant", v4PhysicsRevision() === V4_PHYSICS_REVISION && v4 === OWN);
  noteV4PhysicsRevision(null);
  noteV4PhysicsRevision(2.5);
  noteV4PhysicsRevision(-3);
  noteV4PhysicsRevision("2");
  check("2. a build without it (null) or a nonsense number changes nothing", v4PhysicsRevision() === V4_PHYSICS_REVISION);
  noteV4PhysicsRevision(2);
  const v4r2 = roomSimRevision(ts, true);
  check("2. the build says 2: the page says V4 revision 2 in a room", v4r2 === V4_ROOM_SIM_BASE + 2 && roomSimRevision(ts, false) === ts, String(v4r2));
  check("2. ...apart from a page still on another revision, and from the game's own", physicsApart(v4, v4r2) && physicsApart(ts, v4r2));
  noteV4PhysicsRevision(V4_PHYSICS_REVISION);
  // The constant is what a page says before its build has, and what the race server holds sockets to
  const rust = readFileSync(new URL("../../../crates/lc-sim/src/lib.rs", import.meta.url), "utf8").match(/const V4_PHYSICS_REVISION: u32 = (\d+);/)?.[1];
  check("2. the constant is the Rust build's revision", rust === String(V4_PHYSICS_REVISION), `Rust ${rust}, TS ${V4_PHYSICS_REVISION}`);
  check("2. the `physics` refusal is gone: every build knows `version`", sanitizeControl({ type: "refuse", reason: "physics" }) === null);
}

// 3. The host refuses a guest on another revision, `version`; the same is taken; so is an older build's
type Private = { handleEnvelope(env: unknown, via: unknown): void; helloMessage(): { sim?: number } };
const refusalTo = (guestHello: Record<string, unknown>): string | null => {
  page("?sim=v4");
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
function hellos(): void {
  page("?sim=v4");
  const own = (new MultiplayerSyncManager({ clock: () => 0 }) as unknown as Private).helloMessage();
  const hello = (sim: number | undefined, more: Record<string, unknown> = {}) => ({ type: "hello", name: "G", code: "GGG", color: "#fff", proto: PROTOCOL_VERSION, sim, ai: true, aiMax: 8, timed: true, ...more });
  check("3. a page's hello says its physics", own.sim === OWN, String(own.sim));
  check("3. a host takes a guest on its own revision", refusalTo(hello(OWN)) === null);
  check("3. it refuses another V4 revision: version", refusalTo(hello(OWN + 1)) === "version");
  check("3. it refuses an older build on the game's own physics (sim 9, as the live one says): version", refusalTo(hello(9)) === "version");
  check("3. it refuses a build that says no revision: version", refusalTo(hello(undefined)) === "version");
  check("3. another version of the game is still told to update", refusalTo(hello(OWN, { proto: PROTOCOL_VERSION + 1 })) === "version");
}

// 4. A guest hearing a lobby from a host on another revision leaves and says so
function guestLeaves(): void {
  page("?sim=v4");
  const guest = new MultiplayerSyncManager({ clock: () => 0 });
  const via = { remoteId: "rtc-h", ctl: { readyState: "open", send: () => undefined }, dc: null };
  (guest as unknown as Private).handleEnvelope(
    { ctl: { type: "lobby", lobby: { hostId: "peer_h", settings: { trackId: "monza", laps: 3, collisions: "ghost_lap1" }, players: [], race: null, proto: PROTOCOL_VERSION, sim: 9 } }, from: "peer_h" },
    via,
  );
  check("4. a host on the old physics: left, the version notice", guest.status.left?.why === "version" && guest.status.state === "error", JSON.stringify(guest.status).slice(0, 200));
}

void (async () => {
  ({ MultiplayerSyncManager } = await import("../sim/multiplayer-sync"));
  await scheduled();
  revisions();
  hellos();
  guestLeaves();
  console.log(failures === 0 ? `All ${checks} V4 online guard checks passed.` : `${failures} of ${checks} checks failed.`);
  process.exit(failures > 0 ? 1 : 0);
})();
