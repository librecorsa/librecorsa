/**
 * The desktop app's page side (src/lib/desktop), without a browser:
 *
 *   npx tsx src/lib/desktop/desktop-test.ts
 *
 *  1. Discord presence words: each activity, the lap and place, the menus and the garage; the clock's session key
 *  2. Wheel notices: plugged in, unplugged, held by another app; a drive's end says nothing
 *  3. A player's file: downloaded at once on the web and where the launcher lists no "save-file"; saved in the desktop
 *     app (with the folder and name in the headers); downloaded after all when the app refuses it
 *  4. The Join button: the room offered only when it is open to anyone with its code (connected, hosted or joined as a
 *     driver, no password, no broadcast feed or spectator, not a scheduled race), streamer mode is off, and presence and
 *     the setting are both on; the setting off until turned on
 */
import { spawnSync } from "node:child_process";
import { launcherFeatures } from "../mods/launcher-imports";
import { deliverFile, onPlayerFile } from "./player-files";
import {
  JOIN_BUTTON_SETTING_KEY,
  joinableRoom,
  joinButtonWanted,
  presenceFor,
  presenceSessionKey,
  presenceWanted,
  setJoinButtonWanted,
  type JoinRoomView,
  type PresenceInput,
} from "./presence";
import { wheelNotices } from "./wheel-notices";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

/** English words for the keys, as game.desktop.presence has them */
const EN: Record<string, string> = {
  menu: "In the menus",
  garage: "In the garage",
  hotLap: "Hot lap at {circuit}",
  practice: "Practice at {circuit}",
  freeRoam: "Free roam in {circuit}",
  qualifying: "Qualifying at {circuit}",
  race: "Race at {circuit}",
  onlineRace: "Online race at {circuit}",
  replay: "Watching a replay at {circuit}",
  lap: "Lap {lap}",
  lapOf: "Lap {lap}/{total}",
  position: "P{position}/{field}",
};
const t = (key: string, values?: Record<string, string | number>) =>
  (EN[key] ?? `?${key}`).replace(/\{(\w+)\}/g, (_, k: string) => String(values?.[k] ?? `{${k}}`));

const base: PresenceInput = {
  phase: "driving",
  titlePanel: null,
  raceKind: "practice",
  qualifying: false,
  replay: false,
  career: false,
  solo: "hotLap",
  circuit: "Monza",
  car: "LC26 Prototype",
};

function presenceWords() {
  const practice = presenceFor(base, t);
  check("hot lap", practice.activity === "practice" && practice.details === "Hot lap at Monza" && practice.state === "LC26 Prototype", JSON.stringify(practice));
  const room = presenceFor({ ...base, solo: "practice" }, t);
  check("a room's practice", room.details === "Practice at Monza", JSON.stringify(room));
  const roam = presenceFor({ ...base, solo: "freeRoam" }, t);
  check("free roam", roam.activity === "practice" && roam.details === "Free roam in Monza", JSON.stringify(roam));
  const race = presenceFor({ ...base, raceKind: "ai", lap: 3, totalLaps: 10, position: 4, field: 20 }, t);
  check("race: lap and place", race.activity === "race" && race.details === "Race at Monza" && race.state === "LC26 Prototype · Lap 3/10 · P4/20", JSON.stringify(race));
  const over = presenceFor({ ...base, raceKind: "ai", lap: 11, totalLaps: 10, position: 1, field: 20 }, t);
  check("race: the lap never past the laps", over.state === "LC26 Prototype · Lap 10/10 · P1/20", over.state);
  const timed = presenceFor({ ...base, raceKind: "ai", lap: 5, position: 2, field: 1 }, t);
  check("timed race: lap alone, no place in a field of one", timed.state === "LC26 Prototype · Lap 5", timed.state);
  const career = presenceFor({ ...base, raceKind: "ai", career: true, lap: 1, totalLaps: 5 }, t);
  check("career race", career.activity === "career" && career.details === "Race at Monza", JSON.stringify(career));
  const quali = presenceFor({ ...base, raceKind: "ai", qualifying: true, position: 3, field: 12, lap: 2 }, t);
  check("qualifying: place, no lap", quali.activity === "qualifying" && quali.state === "LC26 Prototype · P3/12", JSON.stringify(quali));
  const online = presenceFor({ ...base, raceKind: "mp", lap: 2, totalLaps: 8, position: 7, field: 16 }, t);
  check("online race", online.activity === "online" && online.details === "Online race at Monza" && online.state === "LC26 Prototype · Lap 2/8 · P7/16", JSON.stringify(online));
  const replay = presenceFor({ ...base, raceKind: "mp", replay: true }, t);
  check("replay", replay.activity === "replay" && replay.details === "Watching a replay at Monza", JSON.stringify(replay));
  const menu = presenceFor({ ...base, phase: "title" }, t);
  check("menus: no circuit, no car", menu.activity === "menu" && menu.details === "In the menus" && menu.state === undefined, JSON.stringify(menu));
  const garage = presenceFor({ ...base, phase: "title", titlePanel: "garage" }, t);
  check("garage: the car", garage.activity === "garage" && garage.state === "LC26 Prototype", JSON.stringify(garage));
  // Nothing personal: only what the input holds can be said, and it holds no name or account
  check("no field for a name", !Object.keys(base).some((k) => /name|account|code|room/i.test(k)));
  // The clock: a new lap keeps it, a new session or circuit starts it again, the menus share one
  const k = (i: PresenceInput) => presenceSessionKey(presenceFor(i, t), i);
  check("clock: kept over laps", k({ ...base, raceKind: "ai", lap: 1 }) === k({ ...base, raceKind: "ai", lap: 2 }));
  check("clock: a new session", k({ ...base, raceKind: "ai" }) !== k(base) && k(base) !== k({ ...base, circuit: "Spa" }));
  check("clock: menus and garage share it", k({ ...base, phase: "title" }) === k({ ...base, phase: "title", titlePanel: "garage", circuit: "Spa" }));
}

/** A room open to anyone with its code, everything on: the room is offered */
const open: JoinRoomView = {
  presence: true,
  joinButton: true,
  streamer: false,
  broadcast: false,
  watching: false,
  scheduled: false,
  connection: { mode: "room_host", state: "connected", roomCode: "K7Q2XD" },
  hostRoomOpen: true,
  password: false,
};

function joinOffer() {
  check("join: an open room hosted", joinableRoom(open) === "K7Q2XD");
  check("join: a host alone in its open room, waiting for a guest", joinableRoom({ ...open, connection: { ...open.connection, state: "signaling" } }) === "K7Q2XD");
  check("join: an open room joined as a driver", joinableRoom({ ...open, hostRoomOpen: false, connection: { ...open.connection, mode: "room_guest" } }) === "K7Q2XD");
  check("join: a custom code", joinableRoom({ ...open, connection: { ...open.connection, roomCode: "LC1" } }) === "LC1");
  // Each condition alone takes it away
  const none: [string, JoinRoomView][] = [
    ["a password", { ...open, password: true }],
    ["a broadcast feed", { ...open, broadcast: true }],
    ["a spectator (or a host running it from outside)", { ...open, watching: true }],
    ["streamer mode", { ...open, streamer: true }],
    ["the setting off", { ...open, joinButton: false }],
    ["presence off", { ...open, presence: false }],
    ["a scheduled race", { ...open, scheduled: true }],
    ["a scheduled race's connection", { ...open, connection: { mode: "race_server", state: "connected", roomCode: "" } }],
    ["a host's room still opening", { ...open, hostRoomOpen: false, connection: { ...open.connection, state: "signaling" } }],
    ["a host's room dropped by the server, put back shortly", { ...open, hostRoomOpen: false }],
    ["a host whose last guest failed", { ...open, connection: { ...open.connection, state: "error" } }],
    ["a guest still connecting", { ...open, connection: { ...open.connection, mode: "room_guest", state: "signaling" } }],
    ["a refused join", { ...open, connection: { mode: "room_guest", state: "error", roomCode: "K7Q2XD" } }],
    ["the room left (its code still in the status)", { ...open, connection: { mode: "local", state: "idle", roomCode: "K7Q2XD" } }],
    ["the browser tabs' own room", { ...open, connection: { mode: "local", state: "connected", roomCode: "" } }],
    ["a pasted offer", { ...open, connection: { mode: "manual_sdp", state: "connected", roomCode: "" } }],
    ["no code", { ...open, connection: { ...open.connection, roomCode: "" } }],
    ["the invite's prefix", { ...open, connection: { ...open.connection, roomCode: "LC-K7Q2XD" } }],
    ["lower case", { ...open, connection: { ...open.connection, roomCode: "k7q2xd" } }],
    ["too long", { ...open, connection: { ...open.connection, roomCode: "K7Q2XDA" } }],
    ["a link for a code", { ...open, connection: { ...open.connection, roomCode: "https://evil.example" } }],
  ];
  for (const [name, view] of none) check(`join: none with ${name}`, joinableRoom(view) === null, String(joinableRoom(view)));

  // The setting: off until turned on, on this device only, and apart from presence itself
  const store = new Map<string, string>();
  const fake = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  const g = globalThis as { localStorage?: unknown };
  const had = Object.getOwnPropertyDescriptor(g, "localStorage");
  Object.defineProperty(g, "localStorage", { value: fake, configurable: true, writable: true });
  try {
    check("join setting: off by default", !joinButtonWanted() && presenceWanted());
    setJoinButtonWanted(true);
    check("join setting: turned on", joinButtonWanted() && store.get(JOIN_BUTTON_SETTING_KEY) === "on");
    setJoinButtonWanted(false);
    check("join setting: turned off leaves nothing", !joinButtonWanted() && !store.has(JOIN_BUTTON_SETTING_KEY));
    store.set(JOIN_BUTTON_SETTING_KEY, "1");
    check("join setting: only \"on\" is on", !joinButtonWanted());
  } finally {
    if (had) Object.defineProperty(g, "localStorage", had);
    else delete g.localStorage;
  }
  check("join setting: off without storage", !joinButtonWanted());
}

function wheelChanges() {
  const none = { device: null, busy: false };
  const fanatec = { device: "Fanatec CSL DD", busy: false };
  const plugged = wheelNotices(none, fanatec);
  check("plugged in", plugged.length === 1 && plugged[0].kind === "connected" && plugged[0].name === "Fanatec CSL DD", JSON.stringify(plugged));
  const unplugged = wheelNotices(fanatec, none);
  check("unplugged", unplugged.length === 1 && unplugged[0].kind === "disconnected", JSON.stringify(unplugged));
  check("nothing changed: nothing said", wheelNotices(fanatec, fanatec).length === 0);
  const busy = wheelNotices(fanatec, { ...fanatec, busy: true });
  check("another app", busy.length === 1 && busy[0].kind === "busy", JSON.stringify(busy));
  check("still busy: said once", wheelNotices({ ...fanatec, busy: true }, { ...fanatec, busy: true }).length === 0);
  const swapped = wheelNotices(fanatec, { device: "Moza R9", busy: false });
  check("another wheel", swapped.length === 1 && swapped[0].kind === "connected", JSON.stringify(swapped));
}

type FetchCall = { url: string; headers: Record<string, string> };

/**
 * The page in `where` over a fetch that answers as the launcher would: its identity with `features` (and the
 * session, unless `session` is false), and a save that works or not. Each scenario runs in a process of its own, so
 * the launcher's identity (asked once per page) starts unknown in each.
 */
function page(where: "web" | "app", features: string[], save: { ok: boolean }, session = true): FetchCall[] {
  const calls: FetchCall[] = [];
  const g = globalThis as Record<string, unknown>;
  g.window = { location: { hostname: where === "web" ? "librecorsa.org" : "127.0.0.1" } };
  (process.env as Record<string, string>).NODE_ENV = "production";
  g.fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const identity = url === "/__launcher";
    const ok = identity || save.ok;
    const body = identity
      ? { app: "librecorsa-launcher", imports: true, session, features }
      : save.ok
        ? { folder: "setups", name: "setup-x.json", path: "/D/LibreCorsa/Setups/setup-x.json", dir: "/D/LibreCorsa/Setups" }
        : { code: "write", error: "disk full" };
    return { ok, status: ok ? (identity ? 200 : 201) : 500, statusText: "", json: async () => body } as unknown as Response;
  };
  return calls;
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const SCENARIOS: Record<string, () => Promise<void>> = {
  // The web: downloaded at once, nothing asked
  async web() {
    const calls = page("web", [], { ok: true });
    const lates: boolean[] = [];
    deliverFile("setups", "setup-x.json", new Blob(["{}"]), (late) => lates.push(late));
    check("web: downloaded at once (not late)", lates.length === 1 && lates[0] === false, JSON.stringify(lates));
    await settle();
    check("web: the launcher never asked", calls.length === 0, JSON.stringify(calls));
  },
  // A launcher without "save-file" (the Go launcher): downloaded
  async older() {
    page("app", ["items", "upload"], { ok: true });
    await launcherFeatures();
    let downloaded = 0;
    deliverFile("setups", "setup-x.json", new Blob(["{}"]), () => downloaded++);
    check("older launcher: downloaded", downloaded === 1);
  },
  // The desktop app: saved, the notice told, no download
  async app() {
    const calls = page("app", ["save-file", "user-folders"], { ok: true });
    await launcherFeatures();
    let downloaded = 0;
    const heard: string[] = [];
    onPlayerFile((e) => heard.push(e.kind === "saved" ? `saved ${e.file.name} in ${e.file.dir}` : `failed ${e.error}`));
    deliverFile("setups", "setup lc26 #1.json", new Blob(["{}"]), () => downloaded++);
    await settle();
    const save = calls.find((c) => c.url === "/__launcher/save-file");
    check("app: saved, not downloaded", downloaded === 0 && heard[0] === "saved setup-x.json in /D/LibreCorsa/Setups", JSON.stringify({ downloaded, heard }));
    check(
      "app: folder and name in the headers",
      save?.headers["X-LibreCorsa-Folder"] === "setups" && save.headers["X-LibreCorsa-File"] === encodeURIComponent("setup lc26 #1.json") && save.headers["X-LibreCorsa-Launcher"] === "1",
      JSON.stringify(save),
    );
  },
  // The desktop app refuses: downloaded after all, and said
  async refused() {
    page("app", ["save-file"], { ok: false });
    await launcherFeatures();
    let downloaded = 0;
    const heard: string[] = [];
    onPlayerFile((e) => heard.push(e.kind));
    let late = false;
    deliverFile("setups", "setup-x.json", new Blob(["{}"]), (l) => {
      downloaded++;
      late = l;
    });
    await settle();
    check("app refused: downloaded after all, late", downloaded === 1 && late && heard[0] === "failed", JSON.stringify({ downloaded, late, heard }));
  },
  // Another window of the app (no session): its features don't count
  async nosession() {
    page("app", ["save-file"], { ok: true }, false);
    check("no session: no features", (await launcherFeatures()).length === 0);
    let downloaded = 0;
    deliverFile("setups", "setup-x.json", new Blob(["{}"]), () => downloaded++);
    check("no session: downloaded", downloaded === 1);
  },
};

async function main() {
  const only = process.argv[2];
  if (only) {
    await SCENARIOS[only]();
    process.exit(failures ? 1 : 0);
  }
  presenceWords();
  joinOffer();
  wheelChanges();
  for (const name of Object.keys(SCENARIOS)) {
    const r = spawnSync(process.execPath, [...process.execArgv, process.argv[1], name], { encoding: "utf8" });
    process.stdout.write(r.stdout + r.stderr);
    for (const line of r.stdout.split("\n")) {
      if (line.startsWith("PASS") || line.startsWith("FAIL")) checks++;
      if (line.startsWith("FAIL")) failures++;
    }
    if (r.status !== 0 && !r.stdout.includes("FAIL")) {
      checks++;
      failures++;
      console.log(`FAIL  scenario ${name} didn't run (${r.status})`);
    }
  }
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} desktop checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
