/**
 * Saved replays (src/lib/sim/replay-file.ts): the file format and the recording it goes to and from.
 *   1. A round trip: every field of every car at every frame within half its step, times within 10 µs, events and
 *      damage as recorded, the header readable without unpacking, a recording whose window has scrolled and whose
 *      chunks grew as cars joined.
 *   2. Versions: an older file of this version opens, a newer format is said so, anything else is not a replay.
 *   3. Untrusted input: cut short at any length, any byte changed, headers and payloads made up to be too big or wrong.
 *      Every one is refused with a `ReplayFileError` (or read as a valid replay), never another exception or a hang.
 *   4. The sizes a race really makes.
 *   5. In and out of the game: what a capture puts in the file about other players, what opening needs of this copy,
 *      the car's paint while it plays, and a download's name.
 *
 * Run: npx tsx scripts/verify/verify-replay-file.ts
 */
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import {
  decodeReplayFile,
  encodeReplayFile,
  readReplayHeader,
  replayFieldError,
  REPLAY_FILE_LIMITS,
  REPLAY_TIME_STEP_S,
  ReplayFileError,
  type ReplayHeader,
  type SavedReplayCar,
} from "../../src/lib/sim/replay-file";
import { REPLAY_CAR_STRIDE, REPLAY_CHUNK_SIZE, REPLAY_FIELD } from "../../src/lib/sim/replay-fields";
import { REPLAY_FLAG_OFF_TRACK, REPLAY_FLAG_PIT, ReplayBuffer } from "../../src/lib/sim/replay-buffer";
import { DEFAULT_SESSION_CONDITIONS } from "../../src/lib/sim/weather";
import { packReplay, type ReplayCapture } from "../../src/lib/replay/replay-capture";
import { afterSavedReplay, planReplayOpen, savedViewOf } from "../../src/lib/replay/replay-open";
import { replayFileName } from "../../src/lib/replay/replay-library";
import { replayOverlay } from "../../src/lib/sim/session-rules";
import { carSkinFor, showCarSkin } from "../../src/lib/cars/car-skins";
import { CARS } from "../../src/lib/cars/car-registry";
import { TRACKS } from "../../src/lib/track-registry";
import type { ReplayCarLook } from "../../src/lib/drive-session";
import type { ReplayCarState } from "../../src/lib/sim/lap-types";

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

/** Deterministic noise */
let seed = 1;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};

/** A car lapping an oval about 3.6 km long, its speed rising and falling, with the small jitter a physics step has */
function drive(id: string, t: number, k: number, extra: Partial<ReplayCarState> = {}): ReplayCarState {
  const speed = 55 + 30 * Math.sin((t + k) / 7) + (rnd() - 0.5) * 0.4;
  const distM = 55 * t - 210 * Math.cos((t + k) / 7) + k * 25;
  const a = (distM / 3600) * Math.PI * 2;
  const yaw = a + Math.PI / 2;
  const roll = 0.02 * Math.sin(t * 3) + (rnd() - 0.5) * 0.002;
  const cy = Math.cos(yaw / 2);
  const sy = Math.sin(yaw / 2);
  return {
    id,
    x: Math.cos(a) * 600 + k * 0.7 + (rnd() - 0.5) * 0.003,
    y: 0.35 + Math.sin(a * 3) * 4 + (rnd() - 0.5) * 0.002,
    z: Math.sin(a) * 500 + (rnd() - 0.5) * 0.003,
    qx: cy * Math.sin(roll / 2),
    qy: sy * Math.cos(roll / 2),
    qz: -sy * Math.sin(roll / 2),
    qw: cy * Math.cos(roll / 2),
    speedKmh: speed * 3.6,
    steer: 0.12 * Math.sin(t * 1.3 + k) + (rnd() - 0.5) * 0.004,
    throttle: Math.max(0, Math.min(1, Math.sin((t + k) / 3) * 2)),
    brake: Math.max(0, Math.min(1, -Math.sin((t + k) / 3) * 2 - 0.4)),
    gear: 3 + Math.floor(speed / 20),
    rpm: 7000 + ((speed * 400) % 5000),
    s: ((distM % 3600) + 3600) % 3600,
    lap: Math.floor(distM / 3600) + 1,
    distM,
    ...extra,
  };
}

interface Built {
  buffer: ReplayBuffer;
  ids: string[];
}

/** Records `seconds` of `cars` cars at jittery frame spacing, as a 60 fps game's recorder does */
function record(seconds: number, cars: number, maxSeconds = 1200, joinAt = 0): Built {
  seed = 12345;
  const buffer = new ReplayBuffer({ maxSeconds, hz: 20 });
  const ids = ["player", ...Array.from({ length: cars - 1 }, (_, i) => `ai-${i + 1}`)];
  let t = 3;
  while (t < seconds + 3) {
    const present = ids.filter((_, i) => i === 0 || t >= 3 + (i > cars / 2 ? joinAt : 0));
    buffer.push(t, present.map((id, i) => drive(id, t, i, i === 1 ? { s: undefined, lap: undefined, distM: undefined } : {})));
    t += 0.05 + rnd() * 0.017;
  }
  return { buffer, ids };
}

const car = (id: string): SavedReplayCar => ({
  id,
  code: id === "player" ? "ALP" : "BOT",
  color: "#CCFF00",
  vehicle: "amg-gt3",
  carId: "amg-gt3",
});

function header(cars: SavedReplayCar[], over: Partial<ReplayHeader> = {}): ReplayHeader {
  return {
    app: "abc1234",
    savedAtMs: 1_790_000_000_000,
    track: { id: "test_pad", name: "Test Pad", layout: "Full", geometry: "0a1b2c3d" },
    kind: "ai",
    durationS: 0,
    hz: 20,
    windowed: false,
    totalLaps: 5,
    conditions: { ...DEFAULT_SESSION_CONDITIONS },
    driver: { code: "ALP", color: "#CCFF00", name: "Alp", carId: "amg-gt3", vehicle: "amg-gt3" },
    cars,
    ...over,
  };
}

/** Packs a recording as the game does: every column of the snapshot, renamed "player", "c1"… */
async function pack(built: Built, over: Partial<ReplayHeader> = {}) {
  const snap = built.buffer.snapshot()!;
  const present = new Set(built.buffer.carIds());
  const keep = snap.ids.map((id, col) => ({ id, col })).filter((c) => present.has(c.id));
  let n = 0;
  const cars = keep.map((c) => car(c.id === "player" ? "player" : `c${++n}`));
  return {
    snap,
    keep,
    ...(await encodeReplayFile({
      header: header(cars, { windowed: snap.windowed, ...over }),
      ids: snap.ids,
      keep: keep.map((c) => c.col),
      parts: snap.parts,
      damage: snap.damage,
      events: snap.events,
    })),
  };
}

async function open(bytes: Uint8Array) {
  const d = await decodeReplayFile(bytes);
  const ids = d.header.cars.map((c) => c.id);
  return { decoded: d, buffer: ReplayBuffer.restore({ ids, parts: d.parts, frames: d.frames, damage: d.damage, events: d.events, windowed: d.header.windowed, hz: d.header.hz }) };
}

/** Every stored value of every car at every frame, against the original */
function compare(a: ReplayBuffer, b: ReplayBuffer, keepIds: string[], newIds: string[]): number {
  assert.equal(b.frameCount, a.frameCount);
  let worstPos = 0;
  for (let k = 0; k < keepIds.length; k++) {
    const ca = a.columnOf(keepIds[k]);
    const cb = b.columnOf(newIds[k]);
    assert.ok(ca >= 0 && cb >= 0, `column of ${keepIds[k]}`);
    for (let i = 0; i < a.frameCount; i++) {
      for (let f = 0; f < REPLAY_CAR_STRIDE; f++) {
        const va = a.field(i, ca, f);
        const vb = b.field(i, cb, f);
        if (Number.isNaN(va)) assert.ok(Number.isNaN(vb), `${keepIds[k]} frame ${i} field ${f}: ${vb} where none was`);
        else {
          // (and the Float32 the ring holds: ~1e-7 of the value)
          const allowed = replayFieldError(f) + Math.abs(va) * 2e-7;
          assert.ok(Math.abs(va - vb) <= allowed, `${keepIds[k]} frame ${i} field ${f}: ${va} became ${vb}`);
          if (f <= REPLAY_FIELD.z) worstPos = Math.max(worstPos, Math.abs(va - vb));
        }
      }
    }
  }
  for (let i = 0; i < a.frameCount; i++) assert.ok(Math.abs(a.timeAt(i) - b.timeAt(i)) <= REPLAY_TIME_STEP_S, `time of frame ${i}`);
  return worstPos;
}

const code = async (bytes: Uint8Array): Promise<string> => {
  try {
    await decodeReplayFile(bytes);
    return "ok";
  } catch (err) {
    assert.ok(err instanceof ReplayFileError, `not a ReplayFileError: ${String(err)}`);
    return err.code;
  }
};

async function main(): Promise<void> {
  console.log("Saved replay file:");

  const built = record(90, 4, 1200, 20);
  built.buffer.pushEvent(10, "contact", "player", "ai-1", 3.5);
  built.buffer.pushEvent(20, "wall", "ai-2", undefined, 12);
  built.buffer.pushEvent(40, "best", "player", undefined, 92_345);
  built.buffer.pushEvent(41, "contact", "ai-9", "player", 1);
  built.buffer.pushPlayerDamage(3, undefined);
  built.buffer.pushPlayerDamage(30, { front: 0.4, rear: 0, left: 0.1, right: 0, suspension: [0.2, 0, 0, 0], punctured: [false, true, false, false], overall: 0.2, terminal: false, steerPull: "left" });

  await check("round trip within half a step of every field, times within 10 µs", async () => {
    const packed = await pack(built);
    const { buffer, decoded } = await open(packed.bytes);
    const worst = compare(built.buffer, buffer, packed.keep.map((c) => c.id), decoded.header.cars.map((c) => c.id));
    assert.ok(worst <= 0.0006, `positions off by ${worst} m`);
    assert.deepEqual([...buffer.carIds()], ["player", "c1", "c2", "c3"]);
    assert.ok(Math.abs(decoded.header.durationS - built.buffer.durationS) < 1e-3);
  });

  await check("what the camera draws between frames matches too", async () => {
    const packed = await pack(built);
    const { buffer } = await open(packed.bytes);
    for (let t = built.buffer.startS; t < built.buffer.endS; t += 3.7137) {
      const a = built.buffer.frameAt(t)!;
      const b = buffer.frameAt(t)!;
      assert.equal(b.cars.length, a.cars.length);
      const pa = a.cars.find((c) => c.id === "player")!;
      const pb = b.cars.find((c) => c.id === "player")!;
      assert.ok(Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) < 0.003, `player off by more than 3 mm at ${t}`);
      assert.equal(pb.gear, pa.gear);
      assert.equal(pb.lap, pa.lap);
    }
  });

  await check("events and damage, a car the file doesn't hold left out", async () => {
    const packed = await pack(built);
    const { buffer } = await open(packed.bytes);
    const events = buffer.events();
    assert.deepEqual(
      events.map((e) => [e.kind, e.a, e.b ?? "", Math.round(e.value * 10) / 10]),
      [
        ["contact", "player", "c1", 3.5],
        ["wall", "c2", "", 12],
        ["best", "player", "", 92345],
      ]
    );
    assert.equal(buffer.playerDamageAt(10), undefined);
    const d = buffer.playerDamageAt(31)!;
    assert.equal(d.punctured[1], true);
    assert.equal(d.steerPull, "left");
    assert.ok(Math.abs(d.front - 0.4) < 1e-6 && Math.abs(d.suspension[0] - 0.2) < 1e-6);
  });

  await check("a scrolled window, chunks that grew as cars joined, flags and an absent gap", async () => {
    const long = record(130, 3, 70, 90);
    assert.equal(long.buffer.windowFull, true);
    // Flags on a few frames, and the parts with fewer columns than the recording's end
    const t = long.buffer.endS;
    long.buffer.push(t + 0.06, [drive("player", t, 0, { pit: true, offTrack: true, outLap: true, lap: 0 })]);
    const packed = await pack(long);
    assert.equal(packed.header.windowed, true);
    const { buffer } = await open(packed.bytes);
    compare(long.buffer, buffer, packed.keep.map((c) => c.id), packed.header.cars.map((c) => c.id));
    assert.equal(buffer.windowFull, true);
    const last = buffer.frameAt(buffer.endS)!.cars.find((c) => c.id === "player")!;
    assert.ok(last.pit && last.offTrack && last.outLap, "flags and out lap kept");
    assert.equal(buffer.field(buffer.frameCount - 1, buffer.columnOf("player"), REPLAY_FIELD.flags), REPLAY_FLAG_PIT | REPLAY_FLAG_OFF_TRACK);
  });

  await check("the header reads without unpacking, with control characters and markup out of its strings", async () => {
    const packed = await pack(built, {
      driver: { code: "A‮L", color: "javascript:alert(1)", name: "  <img src=x>\u0000 Alp​ Yalay ".padEnd(80, "z"), carId: "amg-gt3" },
      track: { id: "test_pad", name: "Test\nPad", layout: "", geometry: "nonsense" },
    });
    const h = readReplayHeader(packed.bytes.subarray(0, 2000));
    assert.equal(h.driver.code, "A L");
    assert.equal(h.driver.color, "#CCFF00");
    assert.ok(!/[<>\u0000​‮]/.test(h.driver.name) && h.driver.name.length <= 32, h.driver.name);
    assert.equal(h.track.name, "Test Pad");
    assert.equal(h.track.geometry, "");
  });

  const good = (await pack(built)).bytes;

  await check("versions: a newer format is said so, anything else is not a replay", async () => {
    const newer = good.slice();
    newer[4] = 2;
    assert.equal(await code(newer), "newer");
    assert.equal(await code(new TextEncoder().encode("{\"magic\":\"bugesera-lap\"}")), "notReplay");
    assert.equal(await code(new Uint8Array(0)), "notReplay");
    assert.equal(await code(good), "ok");
  });

  await check("cut short at any length: refused, never a crash", async () => {
    const step = Math.max(1, Math.floor(good.length / 600));
    for (let n = 0; n < good.length; n += n < 200 ? 1 : step) assert.notEqual(await code(good.subarray(0, n)), "ok", `opened cut to ${n}`);
    const longer = new Uint8Array(good.length + 3);
    longer.set(good);
    assert.equal(await code(longer), "damaged");
  });

  await check("changed bytes anywhere: refused or still a valid replay", async () => {
    seed = 99;
    const counts: Record<string, number> = {};
    const started = Date.now();
    for (let i = 0; i < 700; i++) {
      const copy = good.slice();
      const n = 1 + Math.floor(rnd() * 4);
      for (let k = 0; k < n; k++) {
        // Half of them in the header and the sizes, where a change does the most
        const at = i % 2 === 0 ? Math.floor(rnd() * 600) : Math.floor(rnd() * copy.length);
        copy[at] = rnd() < 0.3 ? 255 : Math.floor(rnd() * 256);
      }
      const c = await code(copy);
      counts[c] = (counts[c] ?? 0) + 1;
    }
    assert.ok(Date.now() - started < 30_000, "slow on damaged files");
    console.log(`      ${JSON.stringify(counts)}`);
  });

  /** A file with a chosen header and payload, however wrong */
  const forge = (head: unknown, raw: Uint8Array, rawLength = raw.length): Uint8Array => {
    const h = new TextEncoder().encode(JSON.stringify(head));
    const packed = gzipSync(raw);
    const out = new Uint8Array(12 + h.length + 8 + packed.length);
    const view = new DataView(out.buffer);
    out.set([0x4c, 0x43, 0x52, 0x50], 0);
    view.setUint16(4, 1, true);
    view.setUint32(8, h.length, true);
    out.set(h, 12);
    view.setUint32(12 + h.length, rawLength, true);
    view.setUint32(16 + h.length, packed.length, true);
    out.set(packed, 20 + h.length);
    return out;
  };
  const sane = header([car("player")]);
  const uint = (v: number): number[] => {
    const out: number[] = [];
    while (v >= 128) {
      out.push((v % 128) | 128);
      v = Math.floor(v / 128);
    }
    out.push(v);
    return out;
  };

  await check("headers made up: no cars, too many, a car twice, no player, no track, not an object", async () => {
    for (const head of [
      null,
      [],
      "x",
      { ...sane, cars: [] },
      { ...sane, cars: Array.from({ length: 33 }, (_, i) => car(`c${i}`)) },
      { ...sane, cars: [car("player"), car("player")] },
      { ...sane, cars: [car("c1")] },
      { ...sane, cars: [{ ...car("player"), id: "<script>" }] },
      { ...sane, track: { id: "../../etc" + " x".repeat(100) } },
      { ...sane, driver: { ...sane.driver, carId: undefined } },
      { ...sane, durationS: 1e12 },
    ]) {
      assert.equal(await code(forge(head, new Uint8Array(100))), "damaged", JSON.stringify(head)?.slice(0, 80));
    }
  });

  await check("payloads made up: huge claims, time going back, values out of range, a gzip bomb", async () => {
    assert.equal(await code(forge(sane, new Uint8Array([...uint(1e12), 0, 0]))), "damaged");
    assert.equal(await code(forge(sane, new Uint8Array([...uint(REPLAY_FILE_LIMITS.frames), 0]))), "damaged");
    assert.equal(await code(forge(sane, new Uint8Array(10), REPLAY_FILE_LIMITS.rawBytes + 1)), "tooBig");
    // Unpacks to 64 MB from a few kB while saying it is 1 kB
    assert.equal(await code(forge(sane, new Uint8Array(64 * 1024 * 1024), 1024)), "damaged");
    const clock = [...uint(3), 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1];
    assert.equal(await code(forge(sane, new Uint8Array([...clock, ...new Array(200).fill(0)]))), "damaged");
    const many = header(Array.from({ length: 32 }, (_, i) => car(i === 0 ? "player" : `c${i}`)));
    const frames = new Uint8Array([...uint(72_500), ...new Array(90_000).fill(0)]);
    await assert.rejects(decodeReplayFile(forge(many, frames), { maxCarFrames: REPLAY_FILE_LIMITS.carFramesPhone }), (e: unknown) => e instanceof ReplayFileError && e.code === "tooBig");
  });

  /** 200 frames at 20 Hz of the player, each field as `fill` leaves it */
  const written = async (fill: (d: Float32Array, o: number, i: number) => void): Promise<Uint8Array> => {
    const data = new Float32Array(200 * REPLAY_CAR_STRIDE).fill(Number.NaN);
    for (let i = 0; i < 200; i++) fill(data, i * REPLAY_CAR_STRIDE, i);
    const times = Float64Array.from({ length: 200 }, (_, i) => i / 20);
    return (await encodeReplayFile({ header: sane, ids: ["player"], keep: [0], parts: [{ times, data, cols: 1 }], damage: [], events: [] })).bytes;
  };
  const place = (d: Float32Array, o: number, i: number): void => d.set([i, 0, 0, 0, 0, 0, 1], o);

  await check("a car with no place is refused, one with no speed or pedals stands still", async () => {
    assert.equal(await code(await written((d, o, i) => void (d[o] = i))), "damaged");
    // Its height missing from one frame on
    assert.equal(await code(await written((d, o, i) => (place(d, o, i), i > 90 && (d[o + REPLAY_FIELD.y] = Number.NaN)))), "damaged");
    const { buffer } = savedViewOf(await decodeReplayFile(await written(place)));
    for (const tS of [0, 3.33, 9.9]) {
      const shown = buffer.frameAt(tS)!.cars[0];
      for (const [k, v] of Object.entries(shown)) if (typeof v === "number") assert.ok(Number.isFinite(v), `${k} is ${v} at ${tS} s`);
      assert.equal(shown.speedKmh, 0);
      assert.equal(shown.distM, undefined, "a distance nobody recorded");
    }
  });

  await check("a car that went further than one can drive is refused", async () => {
    const at = (perFrame: number) => written((d, o, i) => (place(d, o, i), void (d[o + REPLAY_FIELD.distM] = i * perFrame)));
    assert.equal(await code(await at(5)), "ok");
    assert.equal(await code(await at(5000)), "damaged");
  });

  await check("names: no invisible characters, and no pile of marks on one letter", () => {
    const named = readReplayHeader(forge({ ...sane, driver: { ...sane.driver, name: `A\u061cB\ufeffC\u2060D e${"\u0301".repeat(30)} \u0e17\u0e35\u0e48` } }, new Uint8Array(0))).driver.name;
    assert.doesNotMatch(named, /[\u061c\ufeff\u2060]/);
    assert.ok((named.match(/\u0301/g) ?? []).length <= 4, named);
    assert.ok(named.includes("\u0e17\u0e35\u0e48"), "a Thai syllable with its vowel and tone kept");
  });

  await check("a race that starts over a saved replay is not left", () => {
    assert.equal(afterSavedReplay("mp"), "stay");
    assert.equal(afterSavedReplay("ai"), "stay");
    assert.equal(afterSavedReplay("practice"), "leave");
    assert.equal(afterSavedReplay(undefined), "leave");
  });

  await check("a phone's cap is smaller than a desktop's", async () => {
    await assert.rejects(decodeReplayFile(good, { maxCarFrames: 100 }), (e: unknown) => e instanceof ReplayFileError && e.code === "tooBig");
    // It isn't even unpacked past what that many frames could take
    const raw = Math.ceil(REPLAY_FILE_LIMITS.rawBytes / 2);
    await assert.rejects(decodeReplayFile(forge(sane, new Uint8Array(10), raw), { maxCarFrames: REPLAY_FILE_LIMITS.carFramesPhone }), (e: unknown) => e instanceof ReplayFileError && e.code === "tooBig");
  });

  await check("too short to watch is said so", async () => {
    const tiny = new ReplayBuffer({ hz: 20 });
    tiny.push(0, [drive("player", 0, 0)]);
    await assert.rejects(pack({ buffer: tiny, ids: ["player"] }), (e: unknown) => e instanceof ReplayFileError && e.code === "empty");
  });

  console.log("\nIn and out of the game:");
  const peer = "7f3a9c1e-22b1-4c0d";
  const online = new ReplayBuffer({ hz: 20 });
  for (let i = 0; i < 60; i++) online.push(i * 0.05, [drive("player", i * 0.05, 0), drive(peer, i * 0.05, 1), drive("ai_1", i * 0.05, 2)]);
  const real = CARS[0].id;
  const capture: ReplayCapture = {
    snapshot: online.snapshot()!,
    present: online.carIds(),
    looks: new Map<string, ReplayCarLook>([
      [peer, { code: "ZED", color: "#112233", carId: real, name: "Zed", liveryId: "custom", customLivery: { primary: "#000000", secondary: "#111111", accent: "#222222", image: "data:image/png;base64,AAAA" } as never, isAiPeer: false }],
      ["ai_1", { code: "BOT", color: "#445566", isAiPeer: true }],
    ]),
    driver: { code: "ALP", color: "#CCFF00", name: "Alp", carId: real },
    totalLaps: 5,
    race: "online",
    hz: 20,
    geometry: "0a1b2c3d",
  };
  const { track, kind, conditions, app } = header([]);
  const saved = await packReplay(capture, { track, kind, conditions, app });
  const reopened = await decodeReplayFile(saved.bytes);

  await check("another player's network id is not kept, their name and colours are, and no image", async () => {
    assert.deepEqual(reopened.header.cars.map((c) => c.id), ["player", "c1", "ai_1"]);
    assert.equal(reopened.header.cars[1].name, "Zed");
    assert.deepEqual(reopened.header.cars[1].customLivery, { primary: "#000000", secondary: "#111111", accent: "#222222" });
    assert.ok(!JSON.stringify(reopened.header).includes(peer) && !JSON.stringify(reopened.header).includes("data:image"));
  });

  await check("the session gets the recording and each car's look back", () => {
    const view = savedViewOf(reopened);
    assert.equal(view.buffer.frameCount, online.frameCount);
    assert.equal(view.looks.get("c1")?.name, "Zed");
    assert.equal(view.looks.get("ai_1")?.isAiPeer, true);
    assert.equal(view.driver.name, "Alp");
    const a = online.frameAt(1.5)!.cars.find((c) => c.id === peer)!;
    const b = view.buffer.frameAt(1.5)!.cars.find((c) => c.id === "c1")!;
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.002, "a car plays where it was");
  });

  await check("a circuit this copy lacks is refused by name; a car it lacks is stood in for", () => {
    // (a circuit every copy lists: the Test Pad isn't one, run as the live site's build)
    const h = { ...reopened.header, track: { ...reopened.header.track, id: TRACKS[0].id } };
    const known = planReplayOpen(h);
    assert.ok(known.ok && !known.standIn && known.trackId === TRACKS[0].id);
    const gone = planReplayOpen({ ...h, track: { ...h.track, id: "nowhere", name: "Nowhere", layout: "Long" } });
    assert.deepEqual(gone, { ok: false, circuit: "Nowhere Long" });
    const mod = planReplayOpen({ ...h, track: { ...h.track, id: "mod_x", name: "Mod circuit", layout: "", mod: { id: "pack", name: "The Pack", version: "1" } } });
    assert.deepEqual(mod, { ok: false, circuit: "Mod circuit", mod: "The Pack" });
    const car = planReplayOpen({ ...h, driver: { ...h.driver, carId: "a_car_of_a_mod" } });
    assert.ok(car.ok && car.standIn && CARS.some((c) => c.id === car.carId));
  });

  await check("a replay's weather is held for the drive, its paint never saved", () => {
    const overlay = replayOverlay({ ...DEFAULT_SESSION_CONDITIONS, weather: "heavy_rain", timeOfDay: "dusk" });
    assert.equal(overlay.source, "replay");
    assert.equal(overlay.conditions?.weather, "heavy_rain");
    assert.equal(overlay.conditions?.timeOfDay, "dusk");
    assert.equal(overlay.conditions?.timeScale, 0);
    const painted = CARS.find((c) => (c.skins?.length ?? 0) > 1)!;
    const own = carSkinFor(painted.id)!.id;
    const other = painted.skins!.find((s) => s.id !== own)!.id;
    showCarSkin(painted.id, other);
    assert.equal(carSkinFor(painted.id)!.id, other);
    showCarSkin(null);
    assert.equal(carSkinFor(painted.id)!.id, own);
  });

  await check("a download's name is a safe file name", () => {
    assert.match(replayFileName(saved.header), /^Test Pad \d{4}-\d\d-\d\d\.lcreplay$/);
    const odd = replayFileName(saved.header, "../..\\ <b>:*?\"| " + "x".repeat(200));
    assert.ok(!/[\\/<>:*?"|]/.test(odd) && odd.length <= 70 && odd.endsWith(".lcreplay"), odd);
    assert.equal(replayFileName(saved.header, "///"), "replay.lcreplay");
  });

  console.log("\nSizes (synthetic driving, jittery frame spacing):");
  for (const [cars, seconds] of [
    [1, 120],
    [8, 600],
    [16, 1200],
  ] as const) {
    const made = record(seconds, cars);
    const raw = made.buffer.byteLength;
    const started = performance.now();
    const packed = await pack(made);
    const encodeMs = performance.now() - started;
    const t1 = performance.now();
    await open(packed.bytes);
    const openMs = performance.now() - t1;
    const perFrame = packed.bytes.length / (cars * made.buffer.frameCount);
    console.log(
      `  ${String(cars).padStart(2)} cars ${seconds / 60} min: ${made.buffer.frameCount} frames, ${(raw / 1e6).toFixed(1)} MB in memory, ${(packed.bytes.length / 1e6).toFixed(2)} MB file (${perFrame.toFixed(1)} bytes per car per frame), packed ${encodeMs.toFixed(0)} ms, opened ${openMs.toFixed(0)} ms`
    );
    assert.ok(perFrame < 20, "a car's frame stays under 20 bytes");
    assert.ok(packed.header.cars.length === cars);
  }
  assert.ok(REPLAY_CHUNK_SIZE === 512);
  console.log(`\n${passed} checks passed`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
