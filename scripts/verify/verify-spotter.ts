/**
 * Checks the spotter's calls without a browser (src/lib/sim/spotter.ts): which side a car alongside is called on, in
 * the player's car frame; three wide and the clears; "still there" once; nothing below walking pace, with the spotter
 * off or for a ghost; that time away (a pause, a hidden tab) never counts as time alongside; a blue flag said between
 * the side calls without upsetting them, and cut with its radio click when one comes before it starts; and every voice
 * has every clip:
 *   npx tsx scripts/verify/verify-spotter.ts
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { SpotterEngine, type SpotterClipKey, type SpotterConfig } from "../../src/lib/sim/spotter";
import type { InterpolatedPeerState } from "../../src/lib/sim/multiplayer-sync";
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_PLAYER_SETTINGS,
  defaultPlayerSettings,
  loadPlayerSettings,
  parsePlayerSettings,
  savePlayerSettings,
  SETTINGS_STORAGE_KEY,
  SPOTTER_DEFAULT_OFF_V2_KEY,
} from "../../src/lib/settings/player-settings";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const ON: SpotterConfig = { enabled: true, volume: 1, voice: "jim", radioFilter: true };
const NO_OUTPUT = { context: null, output: null };
const FRAME_MS = 16;
const SPEED = 40;
const ORIGIN = new THREE.Vector3();
const AHEAD_Z = new THREE.Quaternion();

/** A peer at (x, y, z) in world space; only what the spotter reads is filled */
const peer = (x: number, z: number, extra: Partial<InterpolatedPeerState> = {}) =>
  ({ position: new THREE.Vector3(x, 0, z), ...extra }) as unknown as InterpolatedPeerState;

/** A spotter whose calls are recorded instead of played (no AudioContext in node) */
function spotter() {
  const s = new SpotterEngine();
  const calls: SpotterClipKey[] = [];
  (s as unknown as { play: (k: SpotterClipKey) => void }).play = (k) => calls.push(k);
  let t = 100_000;
  const run = (ms: number, peers: InterpolatedPeerState[], opts: { q?: THREE.Quaternion; speed?: number; config?: SpotterConfig } = {}) => {
    const end = t + ms;
    let state = s.update(t, ORIGIN, opts.q ?? AHEAD_Z, opts.speed ?? SPEED, peers, opts.config ?? ON, NO_OUTPUT);
    while (t < end) {
      t += FRAME_MS;
      state = s.update(t, ORIGIN, opts.q ?? AHEAD_Z, opts.speed ?? SPEED, peers, opts.config ?? ON, NO_OUTPUT);
    }
    return state;
  };
  const away = (ms: number) => {
    t += ms;
  };
  return { s, calls, run, away };
}

console.log("Spotter");

check("heading +z, a car at +x is on the left; at -x on the right", () => {
  const a = spotter();
  assert.equal(a.run(100, [peer(2, 0)]), "left");
  assert.deepEqual(a.calls, ["car_left"]);
  const b = spotter();
  assert.equal(b.run(100, [peer(-2, 1)]), "right");
  assert.deepEqual(b.calls, ["car_right"]);
});

check("heading +x (yawed 90°), a car at -z is on the left", () => {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const a = spotter();
  assert.equal(a.run(100, [peer(0, -2)], { q }), "left");
  assert.deepEqual(a.calls, ["car_left"]);
});

check("three wide, then the clears name the side that cleared", () => {
  const a = spotter();
  a.run(100, [peer(2, 0), peer(-2, 0)]);
  assert.deepEqual(a.calls, ["three_wide"]);
  a.run(2000, [peer(2, 0)]);
  assert.deepEqual(a.calls, ["three_wide", "car_left"]);
  a.run(100, []);
  assert.deepEqual(a.calls, ["three_wide", "car_left", "clear_left"]);
});

check("a car well ahead, behind or two lanes over is not alongside", () => {
  const a = spotter();
  assert.equal(a.run(500, [peer(2, 9), peer(-2, -9), peer(6, 0)]), "clear");
  assert.deepEqual(a.calls, []);
});

check("nothing called below walking pace, with the spotter off, or for a ghost, a stale or a pass-through car", () => {
  const slow = spotter();
  assert.equal(slow.run(500, [peer(2, 0)], { speed: 2 }), "clear");
  const off = spotter();
  assert.equal(off.run(500, [peer(2, 0)], { config: { ...ON, enabled: false } }), "clear");
  const ghosts = spotter();
  assert.equal(ghosts.run(500, [peer(2, 0, { ghost: true }), peer(-2, 0, { stale: true }), peer(2, 1, { passThrough: true })]), "clear");
  assert.deepEqual([...slow.calls, ...off.calls, ...ghosts.calls], []);
});

check('"still there" once, after 2.8 s alongside', () => {
  const a = spotter();
  a.run(2500, [peer(2, 0)]);
  assert.deepEqual(a.calls, ["car_left"]);
  a.run(6000, [peer(2, 0)]);
  assert.deepEqual(a.calls, ["car_left", "still_there"]);
});

check('time away (no updates: a hidden tab) is not time alongside: the car is called afresh, no instant "still there"', () => {
  const a = spotter();
  a.run(1000, [peer(2, 0)]);
  a.away(20_000);
  a.run(0, [peer(2, 0)]);
  assert.deepEqual(a.calls, ["car_left", "car_left"]);
});

check("reset() (the drive loop's pause, replay, menus, show and podium) starts from clear", () => {
  const a = spotter();
  a.run(1000, [peer(2, 0)]);
  a.s.reset();
  a.run(1000, [peer(2, 0)]);
  assert.deepEqual(a.calls, ["car_left", "car_left"]);
});

check("a blue flag is said between the side calls, which go on as before; nothing with the spotter off", () => {
  const a = spotter();
  a.run(1000, [peer(2, 0)]);
  a.s.say("blue_flag", ON, NO_OUTPUT);
  a.s.say("blue_flag", { ...ON, enabled: false }, NO_OUTPUT);
  a.run(1000, [peer(2, 0)]);
  a.run(500, []);
  assert.deepEqual(a.calls, ["car_left", "blue_flag", "clear_left"]);
});

check("a delayed call cut before its moment (a side call, a reset) takes its radio click along", () => {
  // A Web Audio stand-in that records each source: the clip or the radio's click, and whether it was stopped
  const CLIP = { clip: true };
  const sources: { clip: boolean; at: number; stopped: boolean }[] = [];
  const node = () => ({ connect() {}, disconnect() {} });
  const param = () => ({ value: 0 });
  const ctx = {
    currentTime: 10,
    state: "running",
    sampleRate: 24_000,
    createGain: () => ({ ...node(), gain: param() }),
    createBiquadFilter: () => ({ ...node(), type: "", frequency: param(), Q: param(), gain: param() }),
    createBuffer: (_channels: number, len: number) => ({ getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => {
      const rec = { clip: false, at: -1, stopped: false };
      sources.push(rec);
      return {
        ...node(),
        buffer: null as unknown,
        onended: null as unknown,
        start(at: number) {
          rec.clip = this.buffer === CLIP;
          rec.at = at;
        },
        stop() {
          rec.stopped = true;
        },
      };
    },
  };
  const s = new SpotterEngine();
  // Every clip loaded
  Object.defineProperty(s, "buffers", { value: { get: () => CLIP, has: () => true, set() {}, clear() {}, delete() {} } });
  const out = { context: ctx, output: node() } as unknown as Parameters<SpotterEngine["say"]>[2];
  s.say("blue_flag", ON, out, 0.4);
  assert.deepEqual(sources.map((r) => [r.clip, r.at]), [[true, 10.4], [false, 10.4]], "the blue flag and its click, 0.4 s on");
  (s as unknown as { play: (k: SpotterClipKey, c: SpotterConfig) => void }).play("car_left", ON);
  assert.deepEqual(sources.map((r) => r.stopped), [true, true, false, false], "a side call in the delay cuts the blue flag and its click");
  s.reset();
  assert.deepEqual(sources.map((r) => r.stopped), [true, true, true, true], "a reset cuts the call and its click");
});

check("every voice has every clip, 24 kHz mono 16-bit", () => {
  const keys: SpotterClipKey[] = ["car_left", "car_right", "three_wide", "clear_left", "clear_right", "clear", "still_there", "blue_flag"];
  for (const dir of ["", "clare/", "geoffrey/"]) {
    for (const key of keys) {
      const path = `public/audio/spotter/${dir}${key}.wav`;
      assert.ok(existsSync(path), `${path} is there`);
      const wav = readFileSync(path);
      assert.equal(wav.toString("ascii", 0, 4), "RIFF", path);
      assert.equal(wav.readUInt16LE(22), 1, `${path} is mono`);
      assert.equal(wav.readUInt32LE(24), 24_000, `${path} is 24 kHz`);
      assert.equal(wav.readUInt16LE(34), 16, `${path} is 16-bit`);
    }
  }
});

check("disabling spotter mid-callout resets alongside state cleanly", () => {
  const a = spotter();
  a.run(2000, [peer(2, 0)]);
  a.run(100, [peer(2, 0)], { config: { ...ON, enabled: false } });
  a.run(1000, [peer(2, 0)]);
  assert.deepEqual(a.calls, ["car_left", "car_left"]);
});

check("spotter is disabled by default across fresh profiles, parsed saves and legacy pre-migration saves", () => {
  assert.equal(DEFAULT_AUDIO_SETTINGS.spotter, false, "DEFAULT_AUDIO_SETTINGS.spotter must be false");
  assert.equal(DEFAULT_PLAYER_SETTINGS.audio.spotter, false, "DEFAULT_PLAYER_SETTINGS.audio.spotter must be false");
  assert.equal(defaultPlayerSettings().audio.spotter, false, "defaultPlayerSettings().audio.spotter must be false");
  assert.equal(parsePlayerSettings({}).audio.spotter, false, "empty save defaults spotter to false");
  assert.equal(parsePlayerSettings({ audio: {} }).audio.spotter, false, "unconfigured audio object defaults spotter to false");

  // Simulate localStorage with a legacy save created before spotter defaulted to off
  const store = new Map<string, string>();
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (k: string) => void store.delete(k),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
  };
  try {
    store.set(SETTINGS_STORAGE_KEY, JSON.stringify({ audio: { spotter: true, spotterVoice: "clare" } }));
    const migrated = loadPlayerSettings();
    assert.equal(migrated.audio.spotter, false, "legacy unmigrated save resets inherited spotter: true to false");
    assert.equal(migrated.audio.spotterVoice, "clare", "other spotter fields remain untouched");
    assert.equal(store.get(SPOTTER_DEFAULT_OFF_V2_KEY), "1", "migration flag stamped");
    assert.equal(JSON.parse(store.get(SETTINGS_STORAGE_KEY)!).audio.spotter, false, "reset persisted to storage");

    // Once migrated, explicitly enabling spotter in Settings > Audio sticks across reloads
    savePlayerSettings({ ...migrated, audio: { ...migrated.audio, spotter: true } });
    const reloaded = loadPlayerSettings();
    assert.equal(reloaded.audio.spotter, true, "explicit opt-in after migration is preserved");
  } finally {
    if (prevStorage === undefined) delete (globalThis as { localStorage?: Storage }).localStorage;
    else (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
  }
});

console.log(`\n${passed} checks passed`);
