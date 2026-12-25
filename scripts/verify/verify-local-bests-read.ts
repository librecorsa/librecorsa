/**
 * The drive's saved bests (src/lib/net/leaderboard.ts `loadCircuitBests`, read on a car change, a circuit load and a
 * new best at the line): one read of this circuit's key range, never every circuit's recordings. Against an in-memory
 * IndexedDB with key ranges, through the game's own store:
 *   - its board and reference lap are byte for byte what reading every recording gave, for every circuit and car:
 *     old-physics laps, laps from before boards had classes, the old "vf26" id, mod cars, strays under the stock key,
 *     broken records and equal times included;
 *   - it reads this circuit's rows only, once, and a circuit whose id begins another's is not read with it;
 *   - a stray mod lap on this circuit is moved to its own key; one on another circuit waits for that circuit, or a full
 *     listing;
 *   - no storage, or storage that won't open, gives an empty board and no lap.
 *
 *   npx tsx scripts/verify/verify-local-bests-read.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ---- An in-memory IndexedDB: one store map per name, requests answered in order, then the transaction completes -------

type Cb = (() => void) | null;
const tick = () => new Promise<void>((r) => setImmediate(r));
const data = new Map<string, Map<string, unknown>>();
/** Records handed out by get and getAll since the last reset, and getAll calls */
const reads = { rows: 0, getAll: 0 };

interface Range {
  lower: string;
  upper: string;
}
(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = { bound: (lower: string, upper: string): Range => ({ lower, upper }) };

const keysIn = (map: Map<string, unknown>, range?: Range) =>
  [...map.keys()].sort().filter((k) => !range || (k >= range.lower && k <= range.upper));

let queue: Promise<void> = Promise.resolve();
function transaction(name: string) {
  const map = data.get(name)!;
  const requests: (() => void)[] = [];
  const tx = { oncomplete: null as Cb, onabort: null as Cb, onerror: null as Cb, objectStore: () => store };
  const request = (op: () => unknown) => {
    const req = { result: undefined as unknown, onsuccess: null as Cb, onerror: null as Cb };
    requests.push(() => {
      req.result = op();
      req.onsuccess?.();
    });
    return req;
  };
  const read = (key: string) => {
    if (!map.has(key)) return undefined;
    reads.rows++;
    return structuredClone(map.get(key));
  };
  const store = {
    get: (key: string) => request(() => read(key)),
    getAll: (range?: Range) =>
      request(() => {
        reads.getAll++;
        return keysIn(map, range).map(read);
      }),
    getAllKeys: (range?: Range) => request(() => keysIn(map, range)),
    put: (value: unknown, key: string) => request(() => void map.set(key, structuredClone(value))),
    delete: (key: string) => request(() => void map.delete(key)),
  };
  // Transactions run one at a time in the order they were made
  queue = queue.then(async () => {
    await tick();
    while (requests.length) {
      requests.shift()!();
      await tick();
    }
    tx.oncomplete?.();
  });
  return tx;
}

/** `fail`: the open answers with an error, as with blocked site data */
function fakeIndexedDb(fail: boolean) {
  const db = {
    objectStoreNames: { contains: (n: string) => data.has(n) },
    createObjectStore: (n: string) => data.set(n, new Map()),
    transaction,
    close() {},
  };
  return {
    open() {
      const req = { result: db, onsuccess: null as Cb, onerror: null as Cb, onupgradeneeded: null as Cb, onblocked: null as Cb };
      setImmediate(() => {
        if (fail) return req.onerror?.();
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

// ---- The checks -------------------------------------------------------------------------------------------------------

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  await queue;
  passed++;
  console.log(`  ok  ${name}`);
}

async function main() {
  const board = await import("../../src/lib/net/leaderboard");
  const store = await import("../../src/lib/sim/ghost-store");
  const { selectCarBestLap } = await import("../../src/lib/sim/lap-analysis");
  const { isLapOfCurrentPhysics, lapBoardClass, lapPhysicsVersion, LAP_SAMPLE_STRIDE, UNNAMED_MOD_CAR } = await import("../../src/lib/sim/lap-types");
  type VehicleModelId = import("../../src/types/f1").VehicleModelId;
  type Conditions = import("../../src/lib/sim/lap-types").LapConditions;

  await check("no storage, or storage that won't open: an empty board and no lap", async () => {
    const empty = { local: [], best: null };
    assert.deepEqual(await board.loadCircuitBests("le_mans_82", "lc26"), empty);
    (globalThis as { indexedDB?: unknown }).indexedDB = fakeIndexedDb(true);
    assert.deepEqual(await board.loadCircuitBests("le_mans_82", "lc26"), empty);
  });
  (globalThis as { indexedDB?: unknown }).indexedDB = fakeIndexedDb(false);

  // ---- Fixture: circuits whose ids begin each other, a mod circuit, and every kind of stored record

  const CIRCUITS = ["rwanda_official", "rwanda_official_short", "le_mans_82", "monaco", "mod:jdoe.tracks/oval"];
  const CARS: VehicleModelId[] = ["lc26", "lc25"];
  const MOD_CAR = "mod:jdoe.cars/mx5-cup";
  const cond = (trackId: string, vehicle: VehicleModelId, assists: string, old = false) =>
    ({
      assists,
      compound: "medium",
      surface: "dry",
      realism: "full",
      physicsVersion: lapPhysicsVersion(vehicle, trackId) - (old ? 1 : 0),
    }) as Conditions;
  const planted = new Map<string, unknown>();
  let stamp = 1_700_000_000_000;
  function plant(trackId: string, vehicle: string, lapTimeMs: number, opts: { conditions?: Conditions; extra?: object; key?: string } = {}) {
    const lapData: number[] = [];
    for (let i = 0; i < 4; i++) lapData.push((i * lapTimeMs) / 3000, ...new Array(LAP_SAMPLE_STRIDE - 1).fill(i + 1));
    const lap = {
      version: 1,
      trackId,
      vehicle,
      driverName: `Driver ${++stamp % 100}`,
      driverCode: "DRV",
      lapTimeMs,
      sectorTimesMs: [lapTimeMs / 3, lapTimeMs / 3, lapTimeMs / 3],
      recordedAt: stamp,
      sampleHz: 20,
      data: lapData,
      ...(opts.conditions ? { conditions: opts.conditions } : {}),
      ...opts.extra,
    };
    const key = opts.key ?? `${trackId}|${vehicle}${opts.conditions ? `|${lapBoardClass(opts.conditions)}` : ""}`;
    assert.ok(!planted.has(key), `two fixtures on ${key}`);
    planted.set(key, lap);
  }
  for (const [i, t] of CIRCUITS.entries()) {
    const base = 80_000 + i * 1000;
    // Equal times on two classes and two cars: the order between them has to stay
    plant(t, "lc26", base, { conditions: cond(t, "lc26", "pro") });
    plant(t, "lc26", base, { conditions: cond(t, "lc26", "semi_pro") });
    plant(t, "lc25", base, { conditions: cond(t, "lc25", "pro") });
    plant(t, "lc26", base - 5000, { conditions: cond(t, "lc26", "assisted", true) });
    plant(t, "lc25", base - 6000);
    plant(t, "vf26", base - 100, { conditions: cond(t, "lc26", "assisted") }); // keep-old-id
    plant(t, "lc26", base - 200, {
      conditions: cond(t, "lc26", "pro"),
      extra: { mod: true, modCar: MOD_CAR },
      key: `${t}|lc26|${lapBoardClass(cond(t, "lc26", "pro"))}|${MOD_CAR}`,
    });
  }
  // Mod laps saved before mod cars had keys of their own, under the stock car's key
  plant("monaco", "lc26", 70_000, { extra: { mod: true } });
  plant("le_mans_82", "lc26", 71_000, { extra: { mod: true } });
  planted.set("monaco|broken|a", null);
  planted.set("monaco|broken|b", "not a lap");
  planted.set("monaco|broken|c", { version: 1, trackId: "monaco", vehicle: "lc26", lapTimeMs: 1 });

  const reset = async () => {
    await queue;
    data.set("bestLaps", new Map([...planted].map(([k, v]) => [k, structuredClone(v)])));
  };
  const rowsOf = (trackId: string) => [...planted.keys()].filter((k) => k.startsWith(`${trackId}|`)).length;
  const json = (v: unknown) => JSON.stringify(v);

  await check("same board and same reference lap as reading every recording, for every circuit and car", async () => {
    let listed = 0;
    for (const t of CIRCUITS) {
      for (const [vehicle, modCar] of [...CARS.map((c) => [c, null] as const), ["lc26", MOD_CAR] as const, ["lc26", UNNAMED_MOD_CAR] as const]) {
        await reset();
        const [local, all] = await Promise.all([board.localLeaderboard(t, vehicle, modCar), store.listBestLaps()]);
        const best = selectCarBestLap(all.filter(isLapOfCurrentPhysics), t, vehicle, modCar);
        await reset();
        const now = await board.loadCircuitBests(t, vehicle, modCar);
        assert.equal(json(now.local), json(local), `board, ${t} ${vehicle} ${modCar}`);
        assert.equal(json(now.best), json(best), `reference lap, ${t} ${vehicle} ${modCar}`);
        listed += now.local.length;
      }
    }
    assert.ok(listed > 20, "the fixture has laps to compare");
  });

  await check("it reads this circuit's records, once, and no other circuit's", async () => {
    for (const t of CIRCUITS) {
      await reset();
      reads.rows = reads.getAll = 0;
      await board.loadCircuitBests(t, "lc25");
      assert.equal(reads.getAll, 1, `${t}: one getAll`);
      // Counted as the list arrives: a stray's move reads it again in a later transaction
      assert.equal(reads.rows, rowsOf(t), `${t}: rows`);
    }
    assert.ok(rowsOf("rwanda_official") < planted.size / 4);
    const all = await store.listBestLaps("rwanda_official");
    assert.ok(all.length > 0 && all.every((l) => l.trackId === "rwanda_official"), "not rwanda_official_short's");
  });

  await check("a stray mod lap on this circuit moves to its own key; another circuit's waits for its turn", async () => {
    await reset();
    await board.loadCircuitBests("monaco", "lc26");
    await queue;
    const best = data.get("bestLaps")!;
    assert.equal(best.has("monaco|lc26"), false);
    assert.ok(best.has(`monaco|lc26||${UNNAMED_MOD_CAR}`));
    assert.ok(best.has("le_mans_82|lc26"), "not read, so not moved yet");
    await store.listBestLaps();
    await queue;
    assert.equal(best.has("le_mans_82|lc26"), false);
  });

  await check("the drive reads its bests through it", () => {
    const source = readFileSync(join(__dirname, "../../src/components/LibreCorsaSimulator.tsx"), "utf8");
    const refresh = source.slice(source.indexOf("const refreshLeaderboard"), source.indexOf("const loadPbGhost"));
    assert.match(refresh, /loadCircuitBests\(trackId,/);
    assert.doesNotMatch(refresh, /listBestLaps\(|localLeaderboard\(/);
  });

  console.log(`\n${passed} checks passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
