/**
 * Max visible cars (src/lib/render/visible-cars.ts, Settings > Graphics; #378): with a big field only the cars nearest
 * the camera are drawn and the rest skip their per-frame visual work, while they keep racing.
 *   1. The setting: "auto" by default and for old saves, a saved number kept, a bad value back to auto; auto draws every
 *      car on High and Ultra and fewer on Medium and Low (fewer still on phones); a number the player picked stays
 *      through a preset change.
 *   2. The rules: the limit drawn, nearest the camera first; always drawn whatever the limit: the car the camera
 *      follows, every car within ALWAYS_NEAR_PLAYER_M of the player's (wider than the proximity radar's reach, read
 *      from drive-session.ts) and every car within ALWAYS_NEAR_CAMERA_M of the camera.
 *   3. No popping: two cars trading places at the cut don't flicker (KEEP_BIAS), a car keeps its state HOLD_S after a
 *      change (the always-drawn rules still win at once).
 *   4. In the effects manager (SimVisualFxManager, node: the models never attach): a hidden car is invisible, out of
 *      the scene's matrix walk and its rig not updated; a car drawn again is posed that frame where it is; a replay
 *      that turns to a hidden car gets it drawn and posed at once; a limit of 0 draws all; `drawnOnly` leaves the
 *      hidden ones out of what is drawn at a car (names, Ultra's particles) and keeps every car when none is hidden.
 *
 *   npx tsx scripts/verify/verify-max-visible-cars.ts
 */
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  ALWAYS_NEAR_CAMERA_M,
  ALWAYS_NEAR_PLAYER_M,
  HOLD_S,
  KEEP_BIAS,
  MAX_VISIBLE_CARS_CHOICES,
  RADAR_REACH_M,
  autoMaxVisibleCars,
  parseMaxVisibleCars,
  resolveMaxVisibleCars,
  selectVisibleCars,
  type VisibleCarSlot,
} from '../../src/lib/render/visible-cars';
import { DEFAULT_GRAPHICS_SETTINGS, parsePlayerSettings } from '../../src/lib/settings/player-settings';
import { SimVisualFxManager } from '../../src/lib/sim/visual-fx';
import type { InterpolatedPeerState } from '../../src/lib/sim/multiplayer-sync';

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
};

// 1. The setting
{
  check('the default is auto', DEFAULT_GRAPHICS_SETTINGS.maxVisibleCars === 'auto');
  check('a save from before the setting: auto', parsePlayerSettings({ graphics: { quality: 'low' } }).graphics.maxVisibleCars === 'auto');
  check('an empty save: auto', parsePlayerSettings({}).graphics.maxVisibleCars === 'auto');
  const kept = MAX_VISIBLE_CARS_CHOICES.every((n) => parsePlayerSettings({ graphics: { maxVisibleCars: n } }).graphics.maxVisibleCars === n);
  check('every saved choice is kept (All = 0 included)', kept, MAX_VISIBLE_CARS_CHOICES.join(' '));
  const bad = [7, -1, 'all', '8', null, 1.5].every((v) => parseMaxVisibleCars(v, 'auto') === 'auto');
  check('a value that is not a choice goes back to auto', bad);
  check('the choices are All, 20, 12, 8 and 4', MAX_VISIBLE_CARS_CHOICES.join() === '0,20,12,8,4');
  for (const touch of [false, true]) {
    const tag = touch ? 'phone' : 'desktop';
    check(`auto on High and Ultra draws every car (${tag})`, autoMaxVisibleCars('high', touch) === 0 && autoMaxVisibleCars('ultra', touch) === 0);
    const med = autoMaxVisibleCars('medium', touch);
    const low = autoMaxVisibleCars('low', touch);
    check(`auto on Medium and Low draws fewer, Low no more than Medium (${tag})`, med > 0 && low > 0 && low <= med, `medium ${med}, low ${low}`);
    check(`auto stands for one of the choices (${tag})`, MAX_VISIBLE_CARS_CHOICES.includes(med) && MAX_VISIBLE_CARS_CHOICES.includes(low));
  }
  check('auto never goes below 8 (4 measured no better than 8)', (['low', 'medium'] as const).every((q) => autoMaxVisibleCars(q, true) >= 8 && autoMaxVisibleCars(q, false) >= 8));
  check('a phone draws no more than a desktop on auto', (['low', 'medium'] as const).every((q) => autoMaxVisibleCars(q, true) <= autoMaxVisibleCars(q, false)));
  const own = (['low', 'medium', 'high', 'ultra'] as const).every((q) => resolveMaxVisibleCars(8, q, true) === 8 && resolveMaxVisibleCars(0, q, true) === 0);
  check("the player's own number stays through a preset change", own);
  check('auto follows the preset as it changes', resolveMaxVisibleCars('auto', 'high', false) === 0 && resolveMaxVisibleCars('auto', 'low', false) === autoMaxVisibleCars('low', false));
}

// 2. The rules
const slot = (camDistM: number, playerDistM = camDistM, followed = false): VisibleCarSlot => ({ camDistM, playerDistM, followed, drawn: true, changedAtS: -Infinity });
const drawnOf = (cars: VisibleCarSlot[]) => cars.map((c, i) => (c.drawn ? i : -1)).filter((i) => i >= 0);
{
  // The radar's reach as drive-session.ts tests it (every car within 30 m: lengthSq() > 900 left out)
  const src = readFileSync('src/lib/drive-session.ts', 'utf8');
  const m = /radarRel\.lengthSq\(\) > (\d+)/.exec(src);
  const radarM = m ? Math.sqrt(Number(m[1])) : NaN;
  check('the radar reach in drive-session.ts is the one the rules assume', radarM === RADAR_REACH_M, `${radarM} m`);
  const third = /RADAR_DISTANCE_THRESHOLD_M = ([\d.]+)/.exec(readFileSync('src/components/hud/third-party-data.ts', 'utf8'));
  check('a car on any radar is always drawn (always-drawn reach past both radars)', ALWAYS_NEAR_PLAYER_M > RADAR_REACH_M && ALWAYS_NEAR_PLAYER_M > Number(third?.[1]), `${ALWAYS_NEAR_PLAYER_M} m vs ${RADAR_REACH_M} m and ${third?.[1]} m`);

  // 24 cars strung out from the player's car, 40 m apart from 40 m (none within the always-drawn reaches)
  const cars = Array.from({ length: 24 }, (_, i) => slot(40 + 40 * i));
  const n = selectVisibleCars(cars, 8, 0);
  check('a limit of 8 in a field of 24: the 8 nearest drawn', n === 8 && drawnOf(cars).join() === '0,1,2,3,4,5,6,7', drawnOf(cars).join());
  const all = Array.from({ length: 24 }, (_, i) => slot(40 + 40 * i));
  check('a limit of 0 draws every car', selectVisibleCars(all, 0, 0) === 24 && all.every((c) => c.drawn));
  const few = Array.from({ length: 4 }, (_, i) => slot(400 + i));
  check('fewer cars than the limit: all drawn', selectVisibleCars(few, 8, 0) === 4 && few.every((c) => c.drawn));

  // Always drawn
  const pack = Array.from({ length: 12 }, (_, i) => slot(5 + i * 2.5));
  pack.push(slot(300));
  selectVisibleCars(pack, 4, 0);
  check('a bunched pack inside the always-drawn reach: every car of it drawn past the limit', pack.slice(0, 12).every((c) => c.drawn) && !pack[12].drawn);
  const followed = [...Array.from({ length: 10 }, (_, i) => slot(40 + i)), slot(900, 900, true)];
  selectVisibleCars(followed, 4, 0);
  check('the car the camera follows is drawn however far', followed[10].drawn && drawnOf(followed).length === 4, drawnOf(followed).join());
  const radar = [...Array.from({ length: 10 }, (_, i) => slot(40 + i, 200)), slot(400, RADAR_REACH_M)];
  selectVisibleCars(radar, 4, 0);
  check('a car at the edge of the radar is drawn even far from the camera (a TV camera)', radar[10].drawn);
  const nearCam = [...Array.from({ length: 10 }, (_, i) => slot(40 + i)), slot(ALWAYS_NEAR_CAMERA_M - 1, 600)];
  selectVisibleCars(nearCam, 2, 0);
  check('a car next to the camera is drawn however far from the player', nearCam[10].drawn);
}

// 3. No popping
{
  // Car 7 drawn at 300 m, car 8 hidden at 310 m; they trade places by a few percent each frame for 5 s
  const cars = Array.from({ length: 12 }, (_, i) => slot(40 + 30 * i));
  selectVisibleCars(cars, 8, 0);
  let flips = 0;
  let prev = drawnOf(cars).join();
  for (let f = 1; f <= 300; f++) {
    const t = f / 60;
    const swing = 1 + 0.08 * Math.sin(f / 4);
    cars[7].camDistM = 250 * swing;
    cars[8].camDistM = 250 / swing;
    selectVisibleCars(cars, 8, t);
    const now = drawnOf(cars).join();
    if (now !== prev) flips++;
    prev = now;
  }
  check('two cars trading places by a few percent at the cut: no flicker', flips === 0, `${flips} changes`);
  // One clearly nearer takes the place: the drawn car must be passed by more than KEEP_BIAS
  cars[8].camDistM = 250 * KEEP_BIAS * 0.9;
  cars[7].camDistM = 250;
  selectVisibleCars(cars, 8, 10);
  check('a car clearly nearer than one drawn takes its place', cars[8].drawn && !cars[7].drawn);
  // Straight back within HOLD_S: held
  cars[7].camDistM = 100;
  cars[8].camDistM = 400;
  selectVisibleCars(cars, 8, 10 + HOLD_S * 0.5);
  check(`a change within ${HOLD_S} s of the last waits`, cars[8].drawn && !cars[7].drawn);
  selectVisibleCars(cars, 8, 10 + HOLD_S * 1.01);
  check('... and happens once the hold is over', !cars[8].drawn && cars[7].drawn);
  // The always-drawn rules win over the hold
  cars[8].playerDistM = 10;
  selectVisibleCars(cars, 8, 10 + HOLD_S * 1.02);
  check('a car that comes alongside is drawn at once, hold or not', cars[8].drawn);
}

// 4. In the effects manager
{
  interface Entry {
    rig: { root: THREE.Object3D; updateFromTelemetry: (...a: unknown[]) => void };
    vis: VisibleCarSlot;
  }
  interface Inside {
    opponentCars: Map<string, Entry>;
    /** The first render's camera this frame (a mirror's, the probe's) */
    viewPos: THREE.Vector3;
    viewPosValid: boolean;
  }
  const fx = new SimVisualFxManager();
  fx.setGraphicsQuality('high');
  const inside = fx as unknown as Inside;
  const wheel = (x: number, z: number) => ({
    worldPos: new THREE.Vector3(x, 0.33, z),
    zRoad: 0,
    fzN: 4000,
    spinVel: 0,
    combinedSlipNorm: 0,
    slideSpeedMs: 0,
    lockShare: 0,
    surfaceType: 'asphalt',
  });
  const wheels = [wheel(-0.8, 1.5), wheel(0.8, 1.5), wheel(-0.8, -1.5), wheel(0.8, -1.5)];
  const quat = new THREE.Quaternion();
  const codes = ['KIG', 'MUS', 'NYA', 'RUB', 'HUY', 'ABC', 'DEF', 'GHI'];
  // 20 cars ahead of the player's (at the origin) from 50 m, 25 m apart
  const peers: InterpolatedPeerState[] = Array.from({ length: 20 }, (_, i) => ({
    peerId: `ai-${i}`,
    driverCode: codes[i % codes.length],
    teamColorHex: '#ff0000',
    vehicle: 'amg-gt3',
    position: new THREE.Vector3(0, 0, 50 + 25 * i),
    quaternion: new THREE.Quaternion(),
    linearVelocity: new THREE.Vector3(),
    steerAngle: 0,
    wheelRPMs: [600, 600, 600, 600],
    throttle: 1,
    brake: 0,
    trackS: 50 + 25 * i,
    speedKmh: 120,
    isAiPeer: true,
  }));
  // The manager's clock (the hold) runs on performance.now: a frame here is 1/60 s of it, however fast the suite runs
  let clockMs = 0;
  performance.now = () => clockMs;
  const step = (driven = true) => {
    clockMs += 1000 / 60;
    fx.update(1 / 60, quat, driven ? 30 : 0, wheels as never, peers, driven);
  };
  fx.setMaxVisibleCars(6);
  step();
  const calls = new Map<string, number>();
  for (const [id, e] of inside.opponentCars) {
    const orig = e.rig.updateFromTelemetry.bind(e.rig);
    e.rig.updateFromTelemetry = (...a: unknown[]) => {
      calls.set(id, (calls.get(id) ?? 0) + 1);
      orig(...a);
    };
  }
  step();
  const entries = [...inside.opponentCars.values()];
  const drawn = entries.filter((e) => e.vis.drawn).length;
  check('20 cars, a limit of 6: 6 drawn', drawn === 6 && fx.visibleCarStats().drawn === 6 && fx.visibleCarStats().hidden === 14, `${drawn}`);
  const hiddenOk = entries.every((e) => e.vis.drawn === e.rig.root.visible && e.rig.root.userData.lcCulled === !e.vis.drawn);
  check('a hidden car is invisible and marked out of the matrix walk; a drawn one visible', hiddenOk);
  const posedOnlyDrawn = [...inside.opponentCars].every(([id, e]) => (calls.get(id) ?? 0) === (e.vis.drawn ? 1 : 0));
  check("only the drawn cars' rigs are updated", posedOnlyDrawn, [...calls.values()].join(','));
  check('the nearest six are the ones drawn', [...inside.opponentCars].every(([id, e]) => e.vis.drawn === Number(id.slice(3)) < 6));
  check("a hidden car is not drawn at by name or particles", fx.drawnOnly(peers, []).length === 6 && fx.isOpponentDrawn('ai-0') && !fx.isOpponentDrawn('ai-19'));

  // Matrix walk: a hidden rig's nodes keep their world matrices through the scene's walk
  const far = inside.opponentCars.get('ai-19')!;
  const before = far.rig.root.matrixWorld.clone();
  far.rig.root.position.x += 5;
  fx.group.updateMatrixWorld();
  check("a hidden rig is left out of the scene's matrix walk", far.rig.root.matrixWorld.equals(before));
  far.rig.root.position.x -= 5;

  // Drawn again: posed the same frame where it is now
  const back = peers[19];
  back.position.set(3, 0, 20);
  step();
  fx.group.updateMatrixWorld();
  const p = new THREE.Vector3().setFromMatrixPosition(far.rig.root.matrixWorld);
  check('a hidden car that comes alongside is drawn that frame, at its place', far.vis.drawn && far.rig.root.visible && p.distanceTo(back.position) < 1e-6, p.toArray().map((v) => v.toFixed(2)).join(','));
  check('... and its rig updated that frame', (calls.get('ai-19') ?? 0) === 1);

  // A replay turning to a hidden car
  const target = [...inside.opponentCars].find(([, e]) => !e.vis.drawn)!;
  const tPeer = peers.find((q) => q.peerId === target[0])!;
  tPeer.position.set(0, 0, 777);
  const callsBefore = calls.get(target[0]) ?? 0;
  const rig = fx.getOpponentRig(target[0]);
  check('a replay turning to a hidden car: drawn at once', rig !== null && target[1].vis.drawn && target[1].rig.root.visible);
  check('... posed where its peer is now, before the camera takes it', target[1].rig.root.position.distanceTo(tPeer.position) < 1e-6 && (calls.get(target[0]) ?? 0) === callsBefore + 1);
  for (let i = 0; i < 5; i++) step();
  check('... and stays drawn while the replay follows it', target[1].vis.drawn);

  // Paused (the player's car not driven this frame): the cars around it stay drawn, nothing pops on pause or resume
  peers[5].position.set(-2, 0, ALWAYS_NEAR_PLAYER_M - 3);
  inside.viewPos.set(0, 5, 2000);
  inside.viewPosValid = true;
  step();
  const pausedNear = inside.opponentCars.get('ai-5')!;
  const drawnBefore = pausedNear.vis.drawn;
  fx.setMaxVisibleCars(2);
  for (let i = 0; i < 90; i++) step(false);
  check('paused: a car beside the player stays drawn (the 35 m rule holds)', drawnBefore && pausedNear.vis.drawn && pausedNear.rig.root.visible);
  fx.setMaxVisibleCars(6);

  // The camera away from the player's car (a trackside camera at the far end): the cars by it are drawn. The mirrors
  // and the probe render first each frame, near the player's car: the main view's camera is the one that counts
  inside.viewPos.set(0, 1, -2);
  inside.viewPosValid = true;
  const tv = new THREE.PerspectiveCamera();
  tv.position.set(0, 5, 500);
  tv.updateMatrixWorld();
  fx.noteMainView(tv);
  for (let i = 0; i < 60; i++) step();
  const byCam = peers.filter((q) => Math.abs(q.position.z - 500) < ALWAYS_NEAR_CAMERA_M).every((q) => fx.isOpponentDrawn(q.peerId));
  check("with a trackside camera: the cars next to it drawn (the main view's camera, not a mirror's)", byCam);
  check('... and still the ones near the player', fx.isOpponentDrawn('ai-19'));

  fx.setMaxVisibleCars(0);
  step();
  check('a limit of 0 (All): every car drawn and updated', [...inside.opponentCars.values()].every((e) => e.vis.drawn && e.rig.root.visible && e.rig.root.userData.lcCulled === false));
  check('... and drawnOnly hands back the same list', fx.drawnOnly(peers, []) === peers);
  // Online peers switch between solid and ghost at pit entry, on a stale link and on return.
  const peer = peers[0];
  peer.isAiPeer = false;
  const solid = entries[0].rig.root;
  const solidMatrix = solid.matrixWorld.clone();
  peer.passThrough = true;
  step();
  const ghost = entries[0].rig.root;
  solid.position.x += 10;
  fx.group.updateMatrixWorld(true);
  check('the spare solid rig skips even a forced scene walk', solid !== ghost && !solid.visible && solid.matrixWorld.equals(solidMatrix));
  const ghostMatrix = ghost.matrixWorld.clone();
  peer.position.x += 15;
  peer.passThrough = false;
  step();
  ghost.position.x += 5;
  fx.group.updateMatrixWorld(true);
  check('the spare ghost skips the walk and the original solid rig resumes at the live pose',
    entries[0].rig.root === solid && solid.visible && !ghost.visible && ghost.matrixWorld.equals(ghostMatrix)
    && new THREE.Vector3().setFromMatrixPosition(solid.matrixWorld).distanceTo(peer.position) < 1e-6);
}

if (failed > 0) {
  console.error(`\n${failed} max-visible-cars check(s) failed`);
  process.exit(1);
}
console.log('\nmax-visible-cars: all checks passed');
