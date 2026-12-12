/**
 * The allocation-free track lookups (`getSampleAtDistanceInto`, `projectWorldToTrackInto`, `locateWorldPointInto`)
 * against the ones that build a new result each call: the same value in every field, to the last bit, with one buffer
 * reused through all the calls (a field the Into variant forgot to write would keep the last call's value). The AI field
 * and the autopilot read their hot lookups through the buffers, so a field added to one variant and not the other would
 * change how the AI races.
 *
 *   npx tsx scripts/verify/verify-track-sample-into.ts [trackId ...]
 *
 * With no circuits named, every circuit with its data here.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  createTrackSampleBuffer,
  getActiveTrackData,
  setActiveTrack,
  type RawTrackJson,
  type TrackLocationResult,
  type TrackProjectionResult,
} from '../../src/lib/track-data';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

/** The first difference between two values (null: none), numbers compared bit for bit (`Object.is`) */
function differs(a: unknown, b: unknown, path: string): string | null {
  if (a instanceof THREE.Vector3 || b instanceof THREE.Vector3) {
    if (!(a instanceof THREE.Vector3) || !(b instanceof THREE.Vector3)) return `${path}: ${String(a)} vs ${String(b)}`;
    for (const k of ['x', 'y', 'z'] as const) if (!Object.is(a[k], b[k])) return `${path}.${k}: ${a[k]} vs ${b[k]}`;
    return null;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return `${path}: array shape`;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return `${path}[${i}]: ${a[i]} vs ${b[i]}`;
    return null;
  }
  return Object.is(a, b) ? null : `${path}: ${String(a)} vs ${String(b)}`;
}

const named = process.argv.slice(2);
const ids = named.length
  ? named
  : readdirSync('public/tracks', { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(`public/tracks/${d.name}/track_data.json`))
      .map((d) => d.name)
      .sort();
if (ids.length === 0) {
  console.log('SKIP  no circuit data here');
  process.exit(0);
}

let rngState = 0x9e3779b9;
const rnd = () => {
  rngState = (Math.imul(rngState ^ (rngState >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
  return rngState / 2 ** 32;
};

for (const id of ids) {
  const path = `public/tracks/${id}/track_data.json`;
  if (!existsSync(path)) {
    console.log(`SKIP  ${id}: no track data here (a hosted circuit not downloaded)`);
    continue;
  }
  setActiveTrack(id, JSON.parse(readFileSync(path, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const L = track.totalLengthM;
  if (!track.getSampleAtDistanceInto || !track.projectWorldToTrackInto || !track.locateWorldPointInto) {
    check(`${id}: the circuit offers all allocation-free lookups`, false);
    continue;
  }
  // Distances round the lap, past both ends of it, exactly on samples and between them
  const ds = L / track.samples.length;
  const at: number[] = [0, L, -1e-9, L + 1e-9, -0.5 * L, 2.25 * L, ds, 7.5 * ds, L - 0.5 * ds];
  for (let i = 0; i < 3000; i++) at.push(rnd() * L);
  const buf = createTrackSampleBuffer();
  let firstSampleDiff: string | null = null;
  for (const s of at) {
    const want = track.getSampleAtDistance(s) as unknown as Record<string, unknown>;
    const got = track.getSampleAtDistanceInto(s, buf) as unknown as Record<string, unknown>;
    // Every field the new sample has, and every field the buffer holds (one the new sample lacks must be unset)
    for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) {
      const d = differs(want[k], got[k], `s=${s.toFixed(3)} ${k}`);
      if (d) {
        firstSampleDiff = d;
        break;
      }
    }
    if (firstSampleDiff) break;
  }
  check(`${id}: getSampleAtDistanceInto matches getSampleAtDistance (${at.length} distances)`, firstSampleDiff === null, firstSampleDiff ?? '');

  // World points across the road near the centre line, projected both ways
  const proj: TrackProjectionResult = { sample: createTrackSampleBuffer(), s: 0, lateralOffset: 0, distSq: 0 };
  let firstProjDiff: string | null = null;
  for (let i = 0; i < 1500 && !firstProjDiff; i++) {
    const s = rnd() * L;
    const smp = track.getSampleAtDistance(s);
    const off = (rnd() - 0.5) * smp.width * 1.6;
    const x = smp.position.x + smp.binormal.x * off;
    const z = smp.position.z + smp.binormal.z * off;
    const hint = rnd() < 0.5 ? undefined : (s + (rnd() - 0.5) * 40 + L) % L;
    const want = track.projectWorldToTrack(x, z, hint);
    const got = track.projectWorldToTrackInto(x, z, proj, hint);
    for (const k of ['s', 'lateralOffset', 'distSq'] as const) {
      const d = differs(want[k], got[k], `point ${i} ${k}`);
      if (d) {
        firstProjDiff = d;
        break;
      }
    }
  }
  check(`${id}: projectWorldToTrackInto matches projectWorldToTrack (1500 points)`, firstProjDiff === null, firstProjDiff ?? '');

  // Continuous world-point locator, compared bit for bit against the allocating variant
  const loc: TrackLocationResult = { i0: 0, i1: 0, t: 0, s: 0, lateralH: 0 };
  let firstLocDiff: string | null = null;
  for (let i = 0; i < 1500 && !firstLocDiff; i++) {
    const s = rnd() * L;
    const smp = track.getSampleAtDistance(s);
    const off = (rnd() - 0.5) * smp.width * 1.6;
    const x = smp.position.x + smp.binormal.x * off;
    const z = smp.position.z + smp.binormal.z * off;
    const hint = rnd() < 0.5 ? undefined : (s + (rnd() - 0.5) * 40 + L) % L;
    const want = track.locateWorldPoint(x, z, hint);
    const got = track.locateWorldPointInto(x, z, loc, hint);
    for (const k of ['i0', 'i1', 't', 's', 'lateralH'] as const) {
      const d = differs(want[k], got[k], `loc ${i} ${k}`);
      if (d) {
        firstLocDiff = d;
        break;
      }
    }
  }
  check(`${id}: locateWorldPointInto matches locateWorldPoint (1500 points)`, firstLocDiff === null, firstLocDiff ?? '');
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);
