/**
 * Checks the Save all file (src/lib/net/profile-file.ts) and its import (driver-key.ts importDriverKeyFile): which keys
 * it carries and which stay on the device, that a file can write nothing else, that a refused write puts everything
 * back, that a save made before the settings' migrations takes their marks off, a round trip from one storage to
 * another, the import of key files and Save all files (key only, no key, a key the storage refuses, an unknown
 * version, a bad key, a key file larger than older builds read), and the name-taken sentence in the desktop app.
 * Run: node scripts/verify/run-verify.mjs profile-file
 */
import type { StorageLike } from "../../src/lib/account/save-model";
import { SETTINGS_KEY } from "../../src/lib/account/save-model";
import { FFB_POLARITY_V2_KEY, SPOTTER_DEFAULT_OFF_V2_KEY } from "../../src/lib/settings/player-settings";
import {
  applyProfileEntries,
  collectProfileEntries,
  isProfileFile,
  PROFILE_FILE_TYPE,
  profileFileBody,
  profileKeyAllowed,
  readProfileEntries,
} from "../../src/lib/net/profile-file";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? `: ${detail}` : ""}`);
}

/** localStorage in memory, holding at most `quota` characters (keys and values) as a browser's does */
function memoryStorage(init: Record<string, string> = {}, quota = Infinity): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(init));
  const size = () => [...data].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      const grown = size() - (data.has(k) ? k.length + (data.get(k) ?? "").length : 0) + k.length + String(v).length;
      if (grown > quota) throw new Error("QuotaExceededError");
      data.set(k, String(v));
    },
    removeItem: (k) => void data.delete(k),
  };
}

const KEY = "k".repeat(43);
const OTHER_KEY = "o".repeat(43);

/** A browser's storage as a player who drove on the website has it */
const WEBSITE: Record<string, string> = {
  [SETTINGS_KEY]: JSON.stringify({ profile: { name: "Alice", code: "ALI" }, wheel: { ffbEnabled: true } }),
  "bugesera.vehicle": "amg-gt3",
  "bugesera.track": "rbr",
  "bugesera.tyreSetup.amg-gt3": "{\"p\":1}",
  "lc.garage.presets.amg-gt3": "[]",
  "librecorsa.career": "{\"round\":3}",
  "librecorsa.raceHistory": "[]",
  [FFB_POLARITY_V2_KEY]: "1",
  [SPOTTER_DEFAULT_OFF_V2_KEY]: "1",
  "bugesera.onboarded": "1",
  "librecorsa.ownRules": "{}",
  // Stay behind
  "bugesera.driverKey": KEY,
  "bugesera.turn": "turn:secret",
  "lc.roomHostToken": "host-token",
  "librecorsa.adminKey": "admin",
  "librecorsa.syncState": "{}",
  "bugesera.gpu": "x",
  "librecorsa.mods.disabled": "[]",
  "librecorsa.ai-learn.v1.rbr.gt3.ai1": "{}",
  "someone.else": "y",
};

function collecting(): void {
  const entries = collectProfileEntries(memoryStorage(WEBSITE));
  const carried = Object.keys(entries).sort();
  const want = [
    SETTINGS_KEY,
    "bugesera.vehicle",
    "bugesera.track",
    "bugesera.tyreSetup.amg-gt3",
    "lc.garage.presets.amg-gt3",
    "librecorsa.career",
    "librecorsa.raceHistory",
    FFB_POLARITY_V2_KEY,
    SPOTTER_DEFAULT_OFF_V2_KEY,
    "bugesera.onboarded",
    "librecorsa.ownRules",
  ].sort();
  check("collect: the settings, progress and their marks", JSON.stringify(carried) === JSON.stringify(want), carried.join(", "));
  for (const k of ["bugesera.driverKey", "bugesera.turn", "lc.roomHostToken", "librecorsa.adminKey", "librecorsa.syncState", "bugesera.gpu", "librecorsa.mods.disabled", "librecorsa.ai-learn.v1.rbr.gt3.ai1", "someone.else"]) {
    check(`collect: ${k} stays on the device`, !(k in entries));
  }
}

function reading(): void {
  check("read: not an object", readProfileEntries(null) === null && readProfileEntries([]) === null && readProfileEntries("x") === null);
  const hostile = JSON.parse(
    JSON.stringify({
      "bugesera.vehicle": "lc25",
      "bugesera.driverKey": OTHER_KEY,
      "bugesera.turn": "turn:evil",
      "lc.roomHostToken": "t",
      "librecorsa.adminKey": "a",
      "librecorsa.syncState": "{}",
      "librecorsa.career": 5,
      "bugesera.track": null,
      "unknown.key": "z",
    }),
  );
  hostile["__proto__"] = "p";
  const read = readProfileEntries(hostile) ?? {};
  check("read: only keys a file may carry, string values only", JSON.stringify(Object.keys(read)) === JSON.stringify(["bugesera.vehicle"]), JSON.stringify(read));
  check("read: the driver key is never an entry", !profileKeyAllowed("bugesera.driverKey"));

  const old = readProfileEntries({ [SETTINGS_KEY]: "{}", [SPOTTER_DEFAULT_OFF_V2_KEY]: "1" }) ?? {};
  check("read: settings saved before the force migration take its mark off", FFB_POLARITY_V2_KEY in old && old[FFB_POLARITY_V2_KEY] === null && old[SPOTTER_DEFAULT_OFF_V2_KEY] === "1");
  check("read: settings without own rules take this device's off", "librecorsa.ownRules" in old && old["librecorsa.ownRules"] === null);
  const noSettings = readProfileEntries({ "bugesera.vehicle": "lc25" }) ?? {};
  check("read: no settings, no marks touched", !(FFB_POLARITY_V2_KEY in noSettings) && !("librecorsa.ownRules" in noSettings));
}

function applying(): void {
  const s = memoryStorage({ [FFB_POLARITY_V2_KEY]: "1", "bugesera.vehicle": "lc25" });
  const ok = applyProfileEntries(s, { "bugesera.vehicle": "amg-gt3", [FFB_POLARITY_V2_KEY]: null });
  check("apply: writes and takes off", ok && s.data.get("bugesera.vehicle") === "amg-gt3" && !s.data.has(FFB_POLARITY_V2_KEY));

  const before = { "bugesera.vehicle": "lc25", "bugesera.track": "monaco" };
  // Room for the car's longer name, not for the career after it
  const full = memoryStorage(before, 50);
  const refused = applyProfileEntries(full, { "bugesera.vehicle": "amg-gt3", "bugesera.track": "rbr", "librecorsa.career": "{\"round\":3}" });
  check(
    "apply: a refused write puts everything back",
    !refused && JSON.stringify(Object.fromEntries(full.data)) === JSON.stringify(before),
    JSON.stringify(Object.fromEntries(full.data)),
  );
}

function roundTrip(): void {
  const site = memoryStorage(WEBSITE);
  const body = profileFileBody(collectProfileEntries(site), "Alice", "ALI", KEY);
  const parsed = JSON.parse(JSON.stringify(body)) as typeof body;
  check("file: type, version, key", parsed.type === PROFILE_FILE_TYPE && parsed.version === 1 && parsed.key === KEY && parsed.code === "ALI");
  const app = memoryStorage({ "bugesera.gpu": "app-gpu", "bugesera.vehicle": "lc25" });
  const ok = applyProfileEntries(app, readProfileEntries(parsed.entries) ?? {});
  const same = Object.keys(parsed.entries).every((k) => app.data.get(k) === WEBSITE[k]);
  check("round trip: the app holds the website's settings and progress", ok && same);
  check("round trip: the app keeps its own device keys", app.data.get("bugesera.gpu") === "app-gpu" && !app.data.has("bugesera.turn"));
  check("file: no key without one", !("key" in profileFileBody({}, "A", undefined, null)));
}

async function importing(): Promise<void> {
  const storage = memoryStorage();
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  const { importDriverKeyFile } = await import("../../src/lib/net/driver-key");
  const fileOf = (body: unknown, pad = 0) => new File([JSON.stringify(body) + " ".repeat(pad)], "f.json", { type: "application/json" });
  const keyFile = { type: "librecorsa-driver-key", version: 1, name: "Alice", code: "ALI", key: KEY };
  const save = profileFileBody({ "bugesera.vehicle": "amg-gt3", "librecorsa.career": "{\"round\":3}" }, "Alice", "ALI", OTHER_KEY);

  let res = await importDriverKeyFile(fileOf(keyFile));
  check("import: a key file", res.ok && !("restored" in res && res.restored) && storage.data.get("bugesera.driverKey") === KEY);

  res = await importDriverKeyFile(fileOf(keyFile, 5000));
  check("import: a key file larger than older builds read is refused", !res.ok);

  res = await importDriverKeyFile(fileOf(save), true);
  check(
    "import: key only takes the Save all file's key and nothing else",
    res.ok && !res.restored && storage.data.get("bugesera.driverKey") === OTHER_KEY && !storage.data.has("librecorsa.career"),
  );

  storage.data.set("bugesera.driverKey", KEY);
  res = await importDriverKeyFile(fileOf(save));
  check(
    "import: a Save all file writes its entries and key",
    res.ok && res.restored === true && res.name === "Alice" && storage.data.get("librecorsa.career") === "{\"round\":3}" && storage.data.get("bugesera.driverKey") === OTHER_KEY,
  );

  // Room for the settings and progress, not for the key after them: nothing written, as for a refused entry
  const tight = memoryStorage({}, 60);
  (globalThis as { localStorage?: unknown }).localStorage = tight;
  res = await importDriverKeyFile(fileOf(save));
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  check("import: a Save all file whose key the storage refuses writes nothing", !res.ok && tight.data.size === 0, JSON.stringify(Object.fromEntries(tight.data)));

  storage.data.set("bugesera.driverKey", KEY);
  res = await importDriverKeyFile(fileOf(profileFileBody({ "bugesera.track": "rbr" }, "Alice", undefined, null)));
  check("import: a Save all file without a key leaves this one's", res.ok && storage.data.get("bugesera.driverKey") === KEY && storage.data.get("bugesera.track") === "rbr");

  res = await importDriverKeyFile(fileOf(profileFileBody({ "bugesera.track": "keyOnly" }, "Alice", undefined, null)), true);
  check("import: key only with no key in the file is refused", !res.ok && storage.data.get("bugesera.track") === "rbr");

  res = await importDriverKeyFile(fileOf({ ...save, version: 2, entries: { "bugesera.track": "v2" } }));
  check("import: an unknown version is refused and writes nothing", !res.ok && storage.data.get("bugesera.track") === "rbr");

  res = await importDriverKeyFile(fileOf({ ...save, key: "short", entries: { "bugesera.track": "bad" } }));
  check("import: a bad key is refused and writes nothing", !res.ok && storage.data.get("bugesera.track") === "rbr");

  check("sniff: a Save all file", await isProfileFile(fileOf(save)));
  check("sniff: a key file is not one", !(await isProfileFile(fileOf(keyFile))));
  check("sniff: not JSON", !(await isProfileFile(new File(["nope"], "x.json"))));
}

async function main(): Promise<void> {
  collecting();
  reading();
  applying();
  roundTrip();
  await importing();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
