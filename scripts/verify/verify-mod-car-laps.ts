/**
 * Mod cars' saved laps (Discussion #444): a mod car shares its vehicle model's id, so its laps used to be saved under
 * that model's own car's key. Against an in-memory IndexedDB, through the game's own store (src/lib/sim/ghost-store.ts):
 *   - the recorder names the mod car on its laps (`LapRecording.modCar`), and validation keeps it (and `mod` with it);
 *   - a stock lap and a mod lap on the same circuit and vehicle model are kept apart: best, ghost lookup, latest lap,
 *     neither blocking the other's save;
 *   - the listing behind Lap times (listBestLaps → lapToEntry, localLeaderboard, selectCarBestLap, the summaries behind
 *     the circuit cards) names each mod car, on a built-in and on a mod circuit, and never posts one;
 *   - an old mod lap saved under the stock key (marked `mod` on a built-in circuit, naming no mod car) is skipped for the
 *     stock car and moved to its own key, by a listing or by the stock car's next save; one on a mod circuit can't be told
 *     apart and stays the stock car's;
 *   - the cloud save's download path keeps a mod lap under its own key ("skipped", not "failed", the second time);
 *   - the summary index (v2) names mod cars, and a v1 index is dropped.
 *
 *   npx tsx scripts/verify/verify-mod-car-laps.ts
 */
import assert from "node:assert/strict";

// ---- An in-memory IndexedDB: transactions run one at a time in the order they were made, requests in order ------------

type Key = string;
type Cb = (() => void) | null;
const tick = () => new Promise<void>((r) => setImmediate(r));

class FakeRequest {
  result: unknown = undefined;
  error: unknown = null;
  onsuccess: Cb = null;
  onerror: Cb = null;
}

class FakeTx {
  oncomplete: Cb = null;
  onabort: Cb = null;
  onerror: Cb = null;
  readonly queue: { req: FakeRequest; op: () => unknown }[] = [];
  done = false;
  constructor(
    readonly db: FakeDb,
    readonly names: string[],
    readonly mode: IDBTransactionMode,
  ) {}
  objectStore(name: string): FakeStore {
    if (!this.names.includes(name)) throw new Error(`store ${name} not in this transaction`);
    return new FakeStore(this, this.db.data.get(name)!);
  }
  request(op: () => unknown, write = false): FakeRequest {
    if (this.done) throw new Error("TransactionInactiveError");
    if (write && this.mode !== "readwrite") throw new Error("ReadOnlyError");
    const req = new FakeRequest();
    this.queue.push({ req, op });
    return req;
  }
}

const sortedKeys = (m: Map<Key, unknown>) => [...m.keys()].sort();
/** Reads of a whole store's recordings in one go */
let wholeStoreReads = 0;

class FakeStore {
  constructor(
    readonly tx: FakeTx,
    readonly map: Map<Key, unknown>,
  ) {}
  get(key: Key) {
    return this.tx.request(() => (this.map.has(key) ? structuredClone(this.map.get(key)) : undefined));
  }
  put(value: unknown, key: Key) {
    return this.tx.request(() => {
      this.map.set(key, structuredClone(value));
      return key;
    }, true);
  }
  delete(key: Key) {
    return this.tx.request(() => {
      this.map.delete(key);
      return undefined;
    }, true);
  }
  getAll() {
    wholeStoreReads++;
    return this.tx.request(() => sortedKeys(this.map).map((k) => structuredClone(this.map.get(k))));
  }
  getAllKeys() {
    return this.tx.request(() => sortedKeys(this.map));
  }
}

class FakeDb {
  readonly data = new Map<string, Map<Key, unknown>>();
  version = 0;
  onversionchange: Cb = null;
  readonly objectStoreNames = { contains: (n: string) => this.data.has(n) };
  constructor(readonly factory: FakeIdb) {}
  createObjectStore(name: string) {
    this.data.set(name, new Map());
  }
  transaction(names: string | string[], mode: IDBTransactionMode = "readonly"): FakeTx {
    const tx = new FakeTx(this, typeof names === "string" ? [names] : names, mode);
    this.factory.schedule(tx);
    return tx;
  }
  close() {}
}

class FakeIdb {
  readonly dbs = new Map<string, FakeDb>();
  private readonly pending: FakeTx[] = [];
  private running = false;
  open(name: string, version: number) {
    const req = new FakeRequest() as FakeRequest & { onupgradeneeded: Cb; onblocked: Cb };
    req.onupgradeneeded = null;
    req.onblocked = null;
    setImmediate(() => {
      let db = this.dbs.get(name);
      if (!db) {
        db = new FakeDb(this);
        this.dbs.set(name, db);
      }
      req.result = db;
      if (version > db.version) {
        db.version = version;
        req.onupgradeneeded?.();
      }
      req.onsuccess?.();
    });
    return req;
  }
  schedule(tx: FakeTx) {
    this.pending.push(tx);
    if (!this.running) {
      this.running = true;
      setImmediate(() => void this.run());
    }
  }
  /** Settles once every transaction made so far (and those they lead to) has committed */
  async idle() {
    for (let i = 0; i < 50; i++) {
      await tick();
      if (!this.running && this.pending.length === 0) return;
    }
    throw new Error("transactions never settled");
  }
  private async run() {
    while (this.pending.length) {
      const tx = this.pending.shift()!;
      while (tx.queue.length) {
        const { req, op } = tx.queue.shift()!;
        req.result = op();
        req.onsuccess?.();
        // Callbacks may queue more requests; promise reactions run before the transaction commits
        await tick();
      }
      tx.done = true;
      tx.oncomplete?.();
      await tick();
    }
    this.running = false;
  }
  /** The raw records of a store, by key */
  dump(db: string, store: string): Map<Key, Record<string, unknown>> {
    return (this.dbs.get(db)?.data.get(store) ?? new Map()) as Map<Key, Record<string, unknown>>;
  }
}

const idb = new FakeIdb();
(globalThis as { indexedDB?: unknown }).indexedDB = idb;

// ---- The checks -------------------------------------------------------------------------------------------------------

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  await idb.idle();
  passed++;
  console.log(`  ok  ${name}`);
}

async function main() {
  const store = await import("../../src/lib/sim/ghost-store");
  const summaries = await import("../../src/lib/sim/ghost-summaries");
  const { LapRecorder, validateLapRecording } = await import("../../src/lib/sim/lap-recorder");
  const { lapBoardClass, lapGoesOnBoards, lapModCar, lapPhysicsVersion, UNNAMED_MOD_CAR, LAP_SAMPLE_STRIDE } = await import("../../src/lib/sim/lap-types");
  const { boardStatusOf, lapToEntry, localLeaderboard } = await import("../../src/lib/net/leaderboard");
  const { selectCarBestLap } = await import("../../src/lib/sim/lap-analysis");
  const { browserGhosts } = await import("../../src/lib/account/sync-engine");
  type LapRecording = import("../../src/lib/sim/lap-types").LapRecording;

  const DB = "bugesera-laps";
  const BEST = "bestLaps";
  const LATEST = "latestLaps";
  const TRACK = "rwanda_official_short";
  const MOD_TRACK = "mod:jdoe.tracks/oval";
  const VEHICLE = "lc26" as const;
  const MOD_CAR = "mod:jdoe.cars/mx5-cup";
  const OTHER_MOD_CAR = "mod:jdoe.cars/mx5-gt";
  const conditions = (trackId: string) => ({
    assists: "pro",
    compound: "medium",
    surface: "dry",
    realism: "full",
    physicsVersion: lapPhysicsVersion(VEHICLE, trackId),
  });

  /** A lap that passes validateLapRecording: two samples, the last at the lap time */
  let recorded = 1_700_000_000_000;
  const lap = (trackId: string, lapTimeMs: number, extra: Record<string, unknown> = {}): LapRecording => {
    const sample = (t: number, s: number) => [t, s, s, 0, 0, 0, 0, 0, 1, 200, 1, 0, 0, 6];
    const raw = {
      version: 1,
      trackId,
      vehicle: VEHICLE,
      driverName: "Test Driver",
      driverCode: "TST",
      lapTimeMs,
      sectorTimesMs: [lapTimeMs / 3, lapTimeMs / 3, lapTimeMs / 3],
      recordedAt: recorded++,
      sampleHz: 20,
      data: [...sample(0, 0), ...sample(lapTimeMs / 2000, 2000), ...sample(lapTimeMs / 1000, 4000)],
      conditions: conditions(trackId),
      ...extra,
    };
    const valid = validateLapRecording(raw);
    assert.ok(valid, "test lap must validate");
    return valid;
  };
  const board = lapBoardClass(conditions(TRACK) as Parameters<typeof lapBoardClass>[0]);
  const modBoard = lapBoardClass(conditions(MOD_TRACK) as Parameters<typeof lapBoardClass>[0]);
  const stockKey = `${TRACK}|${VEHICLE}|${board}`;
  const modKey = `${TRACK}|${VEHICLE}|${board}|${MOD_CAR}`;
  const unnamedKey = `${TRACK}|${VEHICLE}|${board}|${UNNAMED_MOD_CAR}`;
  const best = () => idb.dump(DB, BEST);

  console.log("The recorder and validation");

  await check("the recorder names the mod car on its laps, and stops once the game's own car is back", () => {
    const TRACK_M = 4000;
    const rec = new LapRecorder({ trackLengthM: TRACK_M, turns: [], trackId: TRACK, vehicle: VEHICLE, driverName: "Test Driver", driverCode: "TST", modCar: MOD_CAR });
    const laps: LapRecording[] = [];
    let s = 3000;
    let lapCount = 0;
    let elapsed = 30_000;
    const dt = 1 / 30;
    const driveTo = (count: number) => {
      while (lapCount < count) {
        s += 80 * dt;
        elapsed += dt * 1000;
        if (s >= TRACK_M) {
          s -= TRACK_M;
          lapCount++;
          elapsed = 0;
        }
        const done = rec.update({
          telemetry: { lapCount, currentLapTimeMs: elapsed, lastLapTimeMs: lapCount > 1 ? 50_000 : null, trackDistanceM: s, speedKmh: 288, throttle: 1, brake: 0, steering: 0, gear: 6, offTrack: false, sectorTimesMs: [16_000, 17_000, 17_000] },
          position: { x: s, y: 0, z: 0 },
          quaternion: { x: 0, y: 0, z: 0, w: 1 },
        });
        if (done) laps.push(done.recording);
      }
    };
    driveTo(2);
    rec.setContext({ modCar: null });
    driveTo(3);
    assert.equal(laps.length, 2, "two timed laps");
    assert.equal(laps[0].modCar, MOD_CAR);
    assert.equal(laps[0].mod, true);
    assert.equal(lapGoesOnBoards(laps[0]), false);
    assert.equal(laps[1].modCar, undefined);
    assert.equal(laps[1].mod, undefined);
    // Through validation as the store takes it
    assert.equal(validateLapRecording(laps[0])?.modCar, MOD_CAR);
  });

  await check("validation keeps a package car's id (and marks the lap mod), drops anything else", () => {
    const named = validateLapRecording({ ...lap(TRACK, 80_000), modCar: MOD_CAR });
    assert.equal(named?.modCar, MOD_CAR);
    assert.equal(named?.mod, true, "a lap naming a mod car is a mod lap");
    for (const bad of ["mx5-cup", "mod:nopackage", `${MOD_CAR}|x`, UNNAMED_MOD_CAR, 42]) {
      const v = validateLapRecording({ ...lap(TRACK, 80_000), modCar: bad });
      assert.ok(v, `still a lap with modCar ${String(bad)}`);
      assert.equal(v.modCar, undefined);
      assert.equal(v.mod, undefined);
    }
  });

  console.log("A stock lap and a mod lap on one circuit and vehicle model");

  const stock90 = lap(TRACK, 90_000);
  const mod85 = lap(TRACK, 85_000, { mod: true, modCar: MOD_CAR });

  await check("each is saved under its own key; the mod car's key ends with its id, the stock key is unchanged", async () => {
    assert.equal(await store.saveBestLapIfFaster(stock90), true);
    assert.equal(await store.saveBestLapIfFaster(mod85), true);
    assert.deepEqual(sortedKeys(best()), [stockKey, modKey].sort());
  });

  await check("best and ghost lookups never cross: the stock car gets its own lap, the mod car its own", async () => {
    assert.equal((await store.loadBestLap(TRACK, VEHICLE, board))?.lapTimeMs, 90_000);
    assert.equal((await store.loadBestLap(TRACK, VEHICLE, board, MOD_CAR))?.lapTimeMs, 85_000);
    assert.equal(await store.loadBestLap(TRACK, VEHICLE, board, OTHER_MOD_CAR), null, "another mod car on the same model has none");
    // The board-less fallback (laps from before boards were split) doesn't cross either
    assert.equal(await store.loadBestLap(TRACK, VEHICLE, null, OTHER_MOD_CAR), null);
  });

  await check("neither blocks the other: a stock lap slower than the mod lap still beats the stock best", async () => {
    assert.equal(await store.saveBestLapIfFaster(lap(TRACK, 88_000)), true, "88 s stock (mod best 85 s)");
    assert.equal(await store.saveBestLapIfFaster(lap(TRACK, 89_000)), false, "slower than the stock best");
    assert.equal(await store.saveBestLapIfFaster(lap(TRACK, 86_000, { mod: true, modCar: MOD_CAR })), false, "slower than the mod best");
    assert.equal(await store.saveBestLapIfFaster(lap(TRACK, 84_000, { mod: true, modCar: MOD_CAR })), true, "faster mod lap");
    assert.equal((await store.loadBestLap(TRACK, VEHICLE, board))?.lapTimeMs, 88_000);
    assert.equal((await store.loadBestLap(TRACK, VEHICLE, board, MOD_CAR))?.lapTimeMs, 84_000);
  });

  await check("latest laps are kept apart too", async () => {
    await store.saveLatestLap(lap(TRACK, 91_000));
    await store.saveLatestLap(lap(TRACK, 87_000, { mod: true, modCar: MOD_CAR }));
    assert.equal((await store.loadLatestLap(TRACK, VEHICLE))?.lapTimeMs, 91_000);
    assert.equal((await store.loadLatestLap(TRACK, VEHICLE, MOD_CAR))?.lapTimeMs, 87_000);
    assert.equal(await store.loadLatestLap(TRACK, VEHICLE, OTHER_MOD_CAR), null);
    assert.deepEqual(sortedKeys(idb.dump(DB, LATEST)), [`${TRACK}|${VEHICLE}`, `${TRACK}|${VEHICLE}||${MOD_CAR}`].sort());
  });

  console.log("The listing behind Lap times");

  await check("mod laps on a mod circuit get their own key and entry beside the stock car's", async () => {
    assert.equal(await store.saveBestLapIfFaster(lap(MOD_TRACK, 70_000, { mod: true })), true, "stock car on a mod circuit");
    assert.equal(await store.saveBestLapIfFaster(lap(MOD_TRACK, 65_000, { mod: true, modCar: MOD_CAR })), true, "mod car on a mod circuit");
    assert.ok(best().has(`${MOD_TRACK}|${VEHICLE}|${modBoard}`));
    assert.ok(best().has(`${MOD_TRACK}|${VEHICLE}|${modBoard}|${MOD_CAR}`));
    assert.equal((await store.loadBestLap(MOD_TRACK, VEHICLE, modBoard))?.lapTimeMs, 70_000);
    assert.equal((await store.loadBestLap(MOD_TRACK, VEHICLE, modBoard, MOD_CAR))?.lapTimeMs, 65_000);
  });

  await check("every best is listed, each mod lap naming its mod car (Lap times lists it as that car)", async () => {
    const entries = (await store.listBestLaps()).map((l) => lapToEntry(l, "local"));
    const on = (trackId: string) => entries.filter((e) => e.trackId === trackId).map((e) => [e.lapTimeMs, lapModCar(e)]);
    assert.deepEqual(on(TRACK), [
      [84_000, MOD_CAR],
      [88_000, null],
    ]);
    assert.deepEqual(on(MOD_TRACK), [
      [65_000, MOD_CAR],
      [70_000, null],
    ]);
    for (const e of entries) {
      if (lapModCar(e)) {
        assert.equal(e.mod, true);
        // Your best laps offers no Post for it
        assert.equal(boardStatusOf(e), null);
      }
    }
  });

  await check("the game's per-car lists take only their own car's laps", async () => {
    assert.deepEqual((await localLeaderboard(TRACK, VEHICLE)).map((e) => e.lapTimeMs), [88_000]);
    assert.deepEqual((await localLeaderboard(TRACK, VEHICLE, MOD_CAR)).map((e) => e.lapTimeMs), [84_000]);
    assert.deepEqual((await localLeaderboard(TRACK)).map((e) => e.lapTimeMs), [84_000, 88_000], "all cars");
    const all = await store.listBestLaps();
    assert.equal(selectCarBestLap(all, TRACK, VEHICLE)?.lapTimeMs, 88_000);
    assert.equal(selectCarBestLap(all, TRACK, VEHICLE, MOD_CAR)?.lapTimeMs, 84_000);
    assert.equal(selectCarBestLap(all, TRACK, VEHICLE, OTHER_MOD_CAR), null);
  });

  await check("circuit cards: the stock car's best is its own, a mod car's only for that mod car", async () => {
    summaries.notifyBestLapsChanged(false);
    const before = wholeStoreReads;
    const list = await store.listBestLapSummaries();
    assert.equal(wholeStoreReads, before, "the summaries read one recording at a time, never the whole store at once");
    assert.equal(list.length, best().size, "every saved lap has its summary");
    assert.equal(list.find((s) => s.lapTimeMs === 84_000)?.modCar, MOD_CAR);
    const stockPb = store.bestLapForCircuit(list, TRACK, VEHICLE);
    assert.equal(stockPb?.lapTimeMs, 88_000);
    assert.equal(stockPb?.forCurrentCar, true);
    const modPb = store.bestLapForCircuit(list, TRACK, VEHICLE, MOD_CAR);
    assert.equal(modPb?.lapTimeMs, 84_000);
    assert.equal(modPb?.forCurrentCar, true);
    // Another car selected: the fallback is a game car's lap, never a mod car's (its tag would name the model's car)
    assert.equal(store.bestLapForCircuit(list, TRACK, "amg-gt3")?.lapTimeMs, 88_000);
    assert.deepEqual(store.bestLapsByVehicleForCircuit(list, TRACK).map((b) => b.lapTimeMs), [88_000]);
  });

  console.log("Old mod laps under the stock key");

  // Saved before laps named their mod car: marked `mod` on a built-in circuit, under the stock car's key
  const TRACK2 = "le_mans_82";
  const board2 = lapBoardClass(conditions(TRACK2) as Parameters<typeof lapBoardClass>[0]);
  const stockKey2 = `${TRACK2}|${VEHICLE}|${board2}`;
  const unnamedKey2 = `${TRACK2}|${VEHICLE}|${board2}|${UNNAMED_MOD_CAR}`;
  const plant = (key: string, l: LapRecording) => best().set(key, structuredClone(l) as unknown as Record<string, unknown>);

  await check("the stock car's lookups skip it (its best, its ghost, the circuit card)", async () => {
    plant(stockKey2, lap(TRACK2, 200_000, { mod: true }));
    summaries.notifyBestLapsChanged(false);
    assert.equal(await store.loadBestLap(TRACK2, VEHICLE, board2), null);
    assert.equal(store.bestLapForCircuit(await store.listBestLapSummaries(), TRACK2, VEHICLE), null);
  });

  await check("the stock car's next lap, slower or not, is saved; the old mod lap moves to its own key", async () => {
    assert.equal(await store.saveBestLapIfFaster(lap(TRACK2, 210_000)), true, "slower than the old mod lap");
    assert.equal((await store.loadBestLap(TRACK2, VEHICLE, board2))?.lapTimeMs, 210_000);
    assert.equal(best().get(unnamedKey2)?.lapTimeMs, 200_000);
    assert.equal((await store.loadBestLap(TRACK2, VEHICLE, board2, UNNAMED_MOD_CAR))?.lapTimeMs, 200_000);
  });

  await check("a listing moves one it finds, and lists it as an unnamed mod car's", async () => {
    plant(stockKey, lap(TRACK, 80_000, { mod: true }));
    const listed = await store.listBestLaps();
    const old = listed.find((l) => l.trackId === TRACK && l.lapTimeMs === 80_000);
    assert.ok(old);
    assert.equal(lapModCar(old), UNNAMED_MOD_CAR);
    await idb.idle();
    assert.equal(best().has(stockKey), false, "off the stock key");
    assert.equal(best().get(unnamedKey)?.lapTimeMs, 80_000);
    // The stock car has no best on that board now (its 88 s was where the old lap was planted), and finds no mod lap
    assert.equal(await store.loadBestLap(TRACK, VEHICLE, board), null);
    assert.equal((await store.loadBestLap(TRACK, VEHICLE, board, MOD_CAR))?.lapTimeMs, 84_000);
  });

  await check("a slower old mod lap found later doesn't replace the faster one already moved", async () => {
    plant(stockKey, lap(TRACK, 81_000, { mod: true }));
    await store.listBestLaps();
    await idb.idle();
    assert.equal(best().has(stockKey), false);
    assert.equal(best().get(unnamedKey)?.lapTimeMs, 80_000);
  });

  await check("an old latest lap of a mod car is skipped for the stock car, and the next one replaces it", async () => {
    idb.dump(DB, LATEST).set(`${TRACK2}|${VEHICLE}`, structuredClone(lap(TRACK2, 205_000, { mod: true })) as unknown as Record<string, unknown>);
    assert.equal(await store.loadLatestLap(TRACK2, VEHICLE), null);
    await store.saveLatestLap(lap(TRACK2, 215_000));
    assert.equal((await store.loadLatestLap(TRACK2, VEHICLE))?.lapTimeMs, 215_000);
  });

  await check("on a mod circuit an old lap can't be told apart: it stays the stock car's", async () => {
    const key = `${MOD_TRACK}|${VEHICLE}|${modBoard}`;
    plant(key, lap(MOD_TRACK, 60_000, { mod: true }));
    await store.listBestLaps();
    await idb.idle();
    assert.equal(best().get(key)?.lapTimeMs, 60_000);
    assert.equal((await store.loadBestLap(MOD_TRACK, VEHICLE, modBoard))?.lapTimeMs, 60_000);
  });

  console.log("The cloud save's download path");

  await check("a downloaded mod lap goes under its mod car's key, and a second copy is settled, not retried", async () => {
    const ghosts = browserGhosts();
    const text = JSON.stringify(lap(TRACK2, 190_000, { mod: true, modCar: OTHER_MOD_CAR }));
    assert.equal(await ghosts.save(text), "kept");
    assert.ok(best().has(`${TRACK2}|${VEHICLE}|${board2}|${OTHER_MOD_CAR}`));
    assert.equal(await ghosts.save(text), "skipped");
    assert.equal((await store.loadBestLap(TRACK2, VEHICLE, board2))?.lapTimeMs, 210_000, "the stock best untouched");
    const listedKeys = (await ghosts.list()).map((l) => l.key);
    assert.ok(listedKeys.includes(`${TRACK2}|${VEHICLE}|${board2}|${OTHER_MOD_CAR}`));
  });

  console.log("The summary index (localStorage)");

  await check("v2 entries name the mod car; a v1 index is dropped and built again", async () => {
    const ls = new Map<string, string>();
    const g = globalThis as Record<string, unknown>;
    const broadcast = g.BroadcastChannel;
    delete g.BroadcastChannel;
    g.localStorage = {
      getItem: (k: string) => ls.get(k) ?? null,
      setItem: (k: string, v: string) => void ls.set(k, String(v)),
      removeItem: (k: string) => void ls.delete(k),
    };
    g.window = { setTimeout: (fn: () => void) => setTimeout(fn, 0), addEventListener() {} };
    try {
      // A v1 index that still has the old mod lap as the stock car's
      ls.set("librecorsa.bestLapSummaries.v1", JSON.stringify({ [stockKey]: { trackId: TRACK, vehicle: VEHICLE, lapTimeMs: 80_000, recordedAt: 1 } }));
      summaries.notifyBestLapsChanged(false);
      const list = await store.listBestLapSummaries();
      assert.equal(ls.has("librecorsa.bestLapSummaries.v1"), false);
      const index = JSON.parse(ls.get("librecorsa.bestLapSummaries.v2") ?? "{}") as Record<string, { modCar?: string }>;
      assert.equal(index[modKey]?.modCar, MOD_CAR);
      assert.equal(index[unnamedKey]?.modCar, UNNAMED_MOD_CAR);
      assert.equal(index[stockKey], undefined);
      assert.equal(store.bestLapForCircuit(list, TRACK, VEHICLE)?.forCurrentCar ?? false, false, "no stock best on TRACK's board");
      // A save patches the index with the mod car's entry
      assert.equal(await store.saveBestLapIfFaster(lap(TRACK, 83_000, { mod: true, modCar: MOD_CAR })), true);
      const patched = JSON.parse(ls.get("librecorsa.bestLapSummaries.v2") ?? "{}") as Record<string, { lapTimeMs: number; modCar?: string }>;
      assert.equal(patched[modKey]?.lapTimeMs, 83_000);
      assert.equal(patched[modKey]?.modCar, MOD_CAR);
    } finally {
      delete g.window;
      delete g.localStorage;
      g.BroadcastChannel = broadcast;
    }
  });

  assert.ok(LAP_SAMPLE_STRIDE === 14, "test samples use the 14-field stride");
  console.log(`\n${passed} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
