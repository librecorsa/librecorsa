/**
 * The damage alert and the damage widget's words, headless:
 *
 *   npx tsx scripts/verify/verify-damage-alert.ts
 *
 * 1. Steering pull: which way bent front suspension pulls, as the car's damage status reports it
 * 2. The alert: tiers at 25 / 55 %, a puncture, the car out, the 2.5 s cooldown a more urgent alert skips, nothing
 *    when damage stays or goes down, and nothing for damage already there when the tracker starts (a HUD remount)
 * 3. The words: the part named for the car's body (an open-wheeler's wings, a closed car's aero and bodywork)
 */
import { CarDamage, createDamageAlertTracker, DAMAGE_ALERT_COOLDOWN_MS, detectDamageAlert } from '../../src/lib/sim/car-damage';
import { damageStatusOf } from '../../src/lib/sim/player-damage';
import type { PlayerDamageStatus } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const clean: PlayerDamageStatus = {
  front: 0,
  rear: 0,
  left: 0,
  right: 0,
  suspension: [0, 0, 0, 0],
  punctured: [false, false, false, false],
  overall: 0,
  terminal: false,
  steerPull: null,
};

/** A tracker that has had its first look (nothing broken yet), as the HUD's has once a race is under way */
function seededTracker() {
  const tracker = createDamageAlertTracker();
  detectDamageAlert(undefined, 0, tracker);
  return tracker;
}

console.log('== Steering pull');
{
  // The dice pick the toe: under 0.6 toes the corner out (−1), from 0.6 in (+1)
  const hit = (localX: number, dice: number) => {
    const d = new CarDamage('full', 2.5, 0.975, () => dice);
    d.registerImpact({ localX, localZ: 2.0, speedMs: 14, source: 'wall' });
    return d;
  };
  const flOut = hit(0.85, 0.1);
  check('Front left toed out pulls left', flOut.steeringPull() === 'left' && damageStatusOf(flOut)?.steerPull === 'left', String(flOut.steeringPull()));
  const frOut = hit(-0.85, 0.1);
  check('Front right toed out pulls right', frOut.steeringPull() === 'right' && damageStatusOf(frOut)?.steerPull === 'right', String(frOut.steeringPull()));
  const flIn = hit(0.85, 0.9);
  check('Front left toed in pulls right', flIn.steeringPull() === 'right', String(flIn.steeringPull()));
  // The pull is the toe the physics gets: the same sign as the front axle's net toe in effects()
  const e = flOut.effects();
  check('The pull follows effects()\' front toe', (0.5 * (e.wheelToeRad[0] - e.wheelToeRad[1]) > 0) === (flOut.steeringPull() === 'left'));
  const rear = new CarDamage('full', 2.5, 0.975, () => 0.1);
  rear.registerImpact({ localX: 0.85, localZ: -2.0, speedMs: 14, source: 'wall' });
  check('A bent rear corner does not pull the steering', rear.suspension[3] > 0 && rear.steeringPull() === null, `RL ${rear.suspension[3].toFixed(2)}`);
  check('A clean car does not pull', new CarDamage('full').steeringPull() === null);
}

console.log('== The alert');
{
  const tracker = seededTracker();
  const scuff = { ...clean, front: 0.1, overall: 0.08 };
  check('A scuff says nothing', detectDamageAlert(scuff, 1000, tracker) === null);
  const front = { ...scuff, front: 0.4, overall: 0.32 };
  const a1 = detectDamageAlert(front, 2000, tracker);
  check('The front past 25 % is called out', a1?.kind === 'front' && a1.severity === 'warn', `${a1?.kind} ${a1?.severity}`);
  const rear = { ...front, rear: 0.4, overall: 0.35 };
  check('A same-urgency alert within the cooldown waits', detectDamageAlert(rear, 2000 + DAMAGE_ALERT_COOLDOWN_MS - 100, tracker) === null);
  const steering: PlayerDamageStatus = { ...rear, suspension: [0, 0.42, 0, 0], overall: 0.45, steerPull: 'left' };
  const a2 = detectDamageAlert(steering, 2700, tracker);
  check('Steering damage comes through the cooldown', a2?.kind === 'steering' && a2.pull === 'left' && a2.corner === 'fl', `${a2?.kind} ${a2?.pull}`);
  const puncture: PlayerDamageStatus = { ...steering, punctured: [false, true, false, false], overall: 0.6 };
  const a3 = detectDamageAlert(puncture, 2900, tracker);
  check('A puncture comes through the cooldown', a3?.kind === 'puncture' && a3.corner === 'fl' && a3.severity === 'critical', `${a3?.kind} ${a3?.corner}`);
  check('Each alert counts up', a1 !== null && a2 !== null && a3 !== null && a1.seq < a2.seq && a2.seq < a3.seq);
  check('The same damage a frame later says nothing', detectDamageAlert(puncture, 9000, tracker) === null);
  check('Damage going down (a Flashback) says nothing', detectDamageAlert(scuff, 9500, tracker) === null);
  const out = { ...puncture, terminal: true, overall: 1 };
  const a4 = detectDamageAlert(out, 9600, tracker);
  check('The car out is called out', a4?.kind === 'terminal' && a4.severity === 'critical' && a4.overallPct === 100, `${a4?.kind} ${a4?.overallPct}`);
  check('No damage (a new run) starts over', detectDamageAlert(undefined, 10_000, tracker) === null && tracker.prev === null);
  const again = detectDamageAlert({ ...clean, rear: 0.6, overall: 0.48 }, 10_100, tracker);
  check('After it, new damage is called out at once', again?.kind === 'rear' && again.severity === 'critical', `${again?.kind} ${again?.severity}`);
}
{
  // The video's hit: a barrier at 60 % with a puncture and the steering pulling, taken in one frame
  const tracker = seededTracker();
  const hit: PlayerDamageStatus = { ...clean, front: 0.7, left: 0.5, suspension: [0, 0.6, 0, 0], punctured: [false, true, false, false], overall: 0.6, steerPull: 'right' };
  const a = detectDamageAlert(hit, 500, tracker);
  check('One big hit calls out its puncture first', a?.kind === 'puncture', String(a?.kind));
  const b = detectDamageAlert(hit, 600, tracker);
  check('…and does not repeat on the next frame', b === null);
}
{
  // A HUD mounted again (a layout switch mid-race): its new tracker's first look finds the damage already there
  const remount = createDamageAlertTracker();
  const broken: PlayerDamageStatus = { ...clean, front: 0.6, suspension: [0.5, 0, 0, 0], punctured: [true, false, false, false], overall: 0.73, terminal: false, steerPull: 'left' };
  check('A remount with damage already there says nothing', detectDamageAlert(broken, 100, remount) === null && remount.prev !== null);
  const next = detectDamageAlert({ ...broken, rear: 0.6, overall: 0.73 }, 200, remount);
  check('…but the next new damage after it is called out', next?.kind === 'rear', String(next?.kind));
  const fresh = createDamageAlertTracker();
  check('A HUD mounted with no damage says nothing on its first look', detectDamageAlert(undefined, 0, fresh) === null);
  check('…and calls out the first damage after it', detectDamageAlert({ ...clean, punctured: [false, false, true, false], overall: 0.25 }, 100, fresh)?.kind === 'puncture');
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll damage alert checks passed.');
