/**
 * Checks Music replay: the cut times of every track (src/lib/audio/music-cuts.json, made by scripts/audio/music_cuts.py)
 * and the director that cuts the replay camera on them (src/lib/replay/music-cut-director.ts): on the frame the music
 * reaches a cut, never the same view twice running, picking up at the next cut after a seek, another track or a pause,
 * and nothing while there is no music to follow. Also a view picked by hand, the shots a clip plays back, and each shot's
 * own helicopter and trackside placements (the car stays in shot; no trackside camera behind a wall). The files' own lengths are checked where the MP3s are (they are hosted,
 * not committed) and ffprobe is on the PATH.
 * Run: npx tsx scripts/verify/verify-music-replay.ts
 */
import { spawnSync } from 'node:child_process';
import * as THREE from 'three';
import cutData from '../../src/lib/audio/music-cuts.json';
import { MUSIC_TRACKS } from '../../src/lib/audio/music-catalog';
import { CAMERA_MODES } from '../../src/lib/render/camera-modes';
import { mulberry32 } from '../../src/lib/audio/ui-sound';
import { MIN_SHOT_S, MUSIC_CUT_CAMERAS, MusicCutDirector, shotAt } from '../../src/lib/replay/music-cut-director';
import { CameraRig, TracksideBroadcastDirector, type CameraRigCar } from '../../src/lib/render/camera-rig';
import type { BuiltTrackData } from '../../src/lib/track-data';
import type { TrackSamplePoint } from '../../src/types/f1';
import { parsePlayerSettings } from '../../src/lib/settings/player-settings';
import type { CameraMode } from '../../src/types/f1';
import { hasFile, noteSkip } from '../lib/hosted-files';

let passed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ''}`);
}

const DATA: Record<string, { durationS: number; cutsS: number[] }> = cutData;
const cutsOf = (id: string) => DATA[id]?.cutsS;
const gaps = (t: readonly number[]) => t.slice(1).map((x, i) => x - t[i]);
const median = (x: readonly number[]) => [...x].sort((a, b) => a - b)[x.length >> 1];

console.log('The cut times');
{
  const ids = MUSIC_TRACKS.map((t) => t.id);
  const absent = ids.filter((id) => !DATA[id]);
  check('every track of the catalogue has its cuts', absent.length === 0, absent.join(', ') || `${ids.length} tracks`);
  check('and no others', Object.keys(DATA).every((id) => ids.includes(id)));
  const bad = (name: string, fn: (id: string) => boolean) => {
    const failing = ids.filter((id) => !fn(id));
    check(name, failing.length === 0, failing.join(', '));
  };
  bad('times sorted, positive and inside the file', (id) => {
    const { durationS, cutsS } = DATA[id];
    return durationS > 0 && cutsS.length > 0 && cutsS.every((t, i) => t > 0 && t < durationS && (i === 0 || t > cutsS[i - 1]));
  });
  bad('no two cuts under 1.5 s apart', (id) => gaps(DATA[id].cutsS).every((g) => g >= 1.5));
  bad('none over 8 s apart', (id) => gaps(DATA[id].cutsS).every((g) => g <= 8.001));
  bad('a typical shot of 2 to 8 s', (id) => median(gaps(DATA[id].cutsS)) >= 2 && median(gaps(DATA[id].cutsS)) <= 8);
  bad('cuts through the whole track', (id) => {
    const t = MUSIC_TRACKS.find((m) => m.id === id)!;
    const { durationS, cutsS } = DATA[id];
    return cutsS[0] <= (t.startS ?? 0) + 10 && cutsS[cutsS.length - 1] >= (t.endS ?? durationS) - 12;
  });

  const files = ids.filter((id) => hasFile(`public/music/${id}.mp3`));
  const probe = spawnSync('ffprobe', ['-version']);
  if (files.length < ids.length || probe.status !== 0) {
    noteSkip("the files' own lengths", files.length < ids.length ? 'public/music/*.mp3' : 'ffprobe');
  } else {
    bad('the lengths are the files’ own', (id) => {
      const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', `public/music/${id}.mp3`], { encoding: 'utf8' });
      const length = Number(r.stdout.trim());
      return Math.abs(length - DATA[id].durationS) < 0.15 && DATA[id].cutsS.every((t) => t < length);
    });
  }
}

/** Frame times as a 60 Hz display gives them, a little uneven */
function frames(random: () => number): () => number {
  return () => 1 / 60 + (random() - 0.5) * 0.004;
}

interface Cut {
  atS: number;
  frameS: number;
  mode: CameraMode;
}

/** Plays `id` from `fromS` to `toS` through the director, one frame at a time */
function play(d: MusicCutDirector, id: string, fromS: number, toS: number, onScreen: CameraMode = 'tv_pod'): Cut[] {
  const dt = frames(mulberry32(7));
  const cuts: Cut[] = [];
  let step = 0;
  for (let t = fromS; t < toS; t += (step = dt())) {
    const mode = d.update({ id, timeS: t }, onScreen);
    if (mode) cuts.push({ atS: t, frameS: step, mode });
  }
  return cuts;
}

const make = (seed = 1, of: (id: string) => readonly number[] | undefined = cutsOf) => new MusicCutDirector(of, mulberry32(seed));
const results = MUSIC_TRACKS.filter((t) => t.pool === 'results');

console.log('The director');
{
  for (const track of results) {
    const d = make();
    const got = play(d, track.id, track.startS ?? 0, DATA[track.id].durationS);
    const want = DATA[track.id].cutsS;
    const onTheBeat = got.slice(1);
    const late = Math.max(...onTheBeat.map((c, i) => c.atS - want[i]));
    check(
      `${track.id}: a cut at once, then one on each cut time, within a frame`,
      got[0].atS === (track.startS ?? 0) && onTheBeat.length === want.length && onTheBeat.every((c, i) => c.atS >= want[i] && c.atS - want[i] <= 0.0187),
      `${onTheBeat.length} cuts, at most ${(late * 1000).toFixed(1)} ms late`
    );
    check(`${track.id}: never the same view twice running`, got.every((c, i) => i === 0 || c.mode !== got[i - 1].mode));
  }

  const long = results.flatMap((t) => play(make(3), t.id, 0, DATA[t.id].durationS));
  const seen = new Set(long.map((c) => c.mode));
  check('every view of the set comes up', MUSIC_CUT_CAMERAS.every((c) => seen.has(c.mode)) && seen.size === MUSIC_CUT_CAMERAS.length);
  check('only real views, never the free camera', MUSIC_CUT_CAMERAS.every((c) => c.mode in CAMERA_MODES && c.mode !== 'free'));
  check('the first view is not the one already up', Array.from({ length: 40 }, (_, seed) => make(seed).update({ id: 'canon-in-d', timeS: 10 }, 'tv_side')).every((m) => m !== null && m !== 'tv_side'));
  const sequence = (seed: number) => play(make(seed), 'canon-in-d', 0, 120).map((c) => c.mode).join();
  check('the same seed, the same views; another, others', sequence(5) === sequence(5) && sequence(5) !== sequence(6));
}

console.log('Breaks in the music');
{
  const id = 'canon-in-d';
  const cuts = DATA[id].cutsS;
  const after = (t: number) => cuts.find((c) => c > t)!;
  /**
   * The music jumps to 2.2 s before a cut near `nearS`: no cut on that frame, none caught up, and the next one on that
   * cut time (more than the shortest shot ahead, so it is not held back)
   */
  const picksUp = (name: string, d: MusicCutDirector, trackId: string, nearS: number) => {
    const t = DATA[trackId].cutsS;
    const next = t.find((c, i) => i > 0 && c >= nearS && c - t[i - 1] > 2.6)!;
    const atS = next - 2.2;
    check(`${name}: no cut on that frame`, d.update({ id: trackId, timeS: atS }, 'tv_pod') === null);
    const got = play(d, trackId, atS + 0.016, next + 0.1);
    check(`${name}: the next cut is the next one ahead`, got.length === 1 && Math.abs(got[0].atS - next) <= 0.0187, `${got.length} cuts`);
  };
  let d = make();
  play(d, id, 0, 20);
  picksUp('a seek ahead', d, id, 90.5);
  d = make();
  play(d, id, 0, 90);
  picksUp('a seek back', d, id, 30.5);
  d = make();
  play(d, id, 0, 30);
  picksUp('another track', d, 'haydn-lark-allegro', 100.2);
  d = make();
  play(d, id, 0, 30);
  picksUp('a skip to another track’s start', d, 'brahms-2-finale', 3);
  d = make();
  play(d, id, 0, 30);
  const held = d.camera;
  const quiet = Array.from({ length: 600 }, () => d.update(null, 'tv_pod'));
  check('paused: nothing, and the view holds', quiet.every((m) => m === null) && d.camera === held && held !== null);
  // The music plays on under a paused replay
  picksUp('after a pause', d, id, 45.3);

  const stall = make();
  play(stall, id, 0, after(20) - 0.3);
  const late = [stall.update({ id, timeS: after(20) + 0.4 }, 'tv_pod'), stall.update({ id, timeS: after(20) + 0.416 }, 'tv_pod')];
  check('a stalled frame over a cut: one cut, not two', late[0] !== null && late[1] === null);

  const dense = make(1, () => Array.from({ length: 40 }, (_, i) => 1 + i * 0.5));
  const spaced = gaps(play(dense, id, 0, 20).map((c) => c.atS));
  check('never two shots closer than the shortest allowed', spaced.length > 3 && spaced.every((g) => g >= MIN_SHOT_S - 0.02), `${Math.min(...spaced).toFixed(2)} s`);

  const none = make();
  check('a track with no cuts: nothing', play(none, 'not-a-track', 0, 30).length === 0 && none.camera === null);
  check('no music at all: nothing', make().update(null, 'tv_pod') === null);
  const off = make();
  play(off, id, 0, 30);
  check('released: no view held, and it says it had one', off.release() && off.camera === null && !off.release());
  check('taking over again cuts at once', off.update({ id, timeS: 31 }, 'tv_pod') !== null);
}

console.log('A view picked by hand, and the shots');
{
  const id = 'canon-in-d';
  const every = () => Array.from({ length: 40 }, (_, i) => 2.5 * (i + 1));
  const d = make(1, every);
  const first = play(d, id, 0, 5.5);
  check('each cut draws where its shot stands', d.shot !== null && d.shot >= 0 && d.shot < 1 && first.length === 3);
  const drawn = d.shot;
  d.pick('cockpit');
  check('a pick shows, from its own standard place', d.camera === 'cockpit' && d.shot === null && drawn !== null);
  const next = play(d, id, 5.516, 9);
  check('and holds until the next cut, where the music takes over', next.length === 1 && Math.abs(next[0].atS - 7.5) <= 0.0187 && d.camera !== 'cockpit');
  play(d, id, 9.016, 14.5);
  d.pick('nose');
  const soon = play(d, id, 14.516, 18);
  check('a pick just before a cut is not cut away from at once', soon.length === 1 && Math.abs(soon[0].atS - 17.5) <= 0.0187, soon.map((c) => c.atS.toFixed(2)).join());
  const idle = make(1, every);
  idle.pick('nose');
  check('a pick while it holds nothing leaves it so', idle.camera === null);
  d.release();
  check('released: no shot held', d.shot === null);

  const shots = [
    { atS: 10, mode: 'nose' as const, shot: 0.1 },
    { atS: 14, mode: 'tv_side' as const, shot: 0.9 },
  ];
  check('a clip films the shot on air at each time, the first one before them all', shotAt(shots, 9) === shots[0] && shotAt(shots, 13.99) === shots[0] && shotAt(shots, 14) === shots[1] && shotAt([], 1) === null);
}

console.log('Where each shot stands');
{
  // A level ring of constant right-hand curvature, as verify-tv-stations.ts has: stations are built inside, 32 m in
  const R = 640;
  const L = 2 * Math.PI * R;
  const samples = Array.from({ length: 2000 }, (_, i) => {
    const a = (i / 2000) * 2 * Math.PI;
    const outward = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    return { position: outward.clone().multiplyScalar(R), binormal: outward, curvature: 1 / R } as unknown as TrackSamplePoint;
  });
  const track = { samples, totalLengthM: L } as unknown as BuiltTrackData;
  const at = (s: number) => new THREE.Vector3(Math.cos((s / L) * 2 * Math.PI), 0, Math.sin((s / L) * 2 * Math.PI)).multiplyScalar(R);
  const still = new THREE.Vector3();
  const radius = (director: TracksideBroadcastDirector, s: number, shot: number | null) => {
    director.reset();
    const p = director.update(1 / 60, at(s), s, still, false, shot).position;
    return Math.hypot(p.x, p.z);
  };
  const shotsOf = Array.from({ length: 20 }, (_, i) => i / 20);
  const scene = (wallRadius: number | null) => {
    const root = new THREE.Group();
    if (wallRadius !== null) {
      const wall = new THREE.Mesh(new THREE.CylinderGeometry(wallRadius, wallRadius, 40, 256, 1, true), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      wall.position.y = 10;
      root.add(wall);
    }
    root.updateMatrixWorld(true);
    const director = new TracksideBroadcastDirector(track);
    for (const _ of director.occlusionSteps(root)) void _;
    return director;
  };
  const open = scene(null);
  const radii = new Set(shotsOf.map((shot) => Math.round(radius(open, 100, shot))));
  check('TV: shots stand in several places round an open corner', open.stationVariants(0) > 0 && radii.size > 1, `${radii.size} places`);
  check('TV: no shot drawn, the station as it always films', radius(open, 100, null) === radius(scene(null), 100, 0) && radius(open, 100, null) < R);
  // A wall 6.5 m inside the ring, nearer than any inside placement: only the outside sees the road
  const walled = scene(R - 6.5);
  check('TV: never a place that cannot see the car', shotsOf.every((shot) => radius(walled, 100, shot) > R));

  const car = {
    worldPosition: new THREE.Vector3(),
    worldQuaternion: new THREE.Quaternion(),
    telemetry: { speedKmh: 280, suspensionTravelMm: [0, 0, 0, 0] },
    rollRad: 0,
    pitchRad: 0,
    yawRateRadS: 0,
    rideHeightOffsetM: 0,
    sMeters: 0,
    vxMs: 0,
    vyMs: 0,
    wheelbaseM: 3.6,
    cgHeightM: 0.3,
  } as unknown as CameraRigCar;
  // An upright phone, the narrowest screen: the car must stay in the middle of the shot from every side it is filmed
  const camera = new THREE.PerspectiveCamera(52, 9 / 19.5, 0.1, 5000);
  const rig = new CameraRig(camera, track);
  const chassis = new THREE.Group();
  const up = new THREE.Vector3(0, 1, 0);
  let worst = 0;
  const places = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const heading = (i % 8) * (Math.PI / 4);
    const velocity = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading)).multiplyScalar(80);
    car.worldQuaternion.setFromAxisAngle(up, heading);
    rig.reset();
    for (let f = 0; f < 120; f++) {
      car.worldPosition.copy(velocity).multiplyScalar(f / 60);
      rig.update({ dt: 1 / 60, nowMs: (f * 1000) / 60, mode: 'helicopter', car, carPos: car.worldPosition, carVelocity: velocity, anchor: null, chassis, onboardFovShift: 0, headMovement: 'natural', driving: false, inVr: false, menu: null, shot: i / 40 });
      camera.updateMatrixWorld(true);
      const seen = car.worldPosition.clone().project(camera);
      worst = Math.max(worst, Math.abs(seen.x), Math.abs(seen.y), seen.z > 1 ? 2 : 0);
    }
    places.add(camera.position.clone().sub(car.worldPosition).toArray().map((v) => Math.round(v / 5)).join());
  }
  check('helicopter: the car stays in the shot on an upright screen, from every side', worst < 0.8, `at most ${worst.toFixed(2)} of the way to an edge`);
  check('helicopter: shots stand in different places', places.size > 20, `${places.size} places`);
}

console.log('The setting');
{
  check('off unless switched on', parsePlayerSettings({}).hud.musicReplay === false);
  check('a saved switch survives', parsePlayerSettings({ hud: { musicReplay: true } }).hud.musicReplay === true);
  check('nonsense falls back to off', parsePlayerSettings({ hud: { musicReplay: 'yes' } }).hud.musicReplay === false);
}

console.log(`\nAll ${passed} Music replay checks passed.`);
