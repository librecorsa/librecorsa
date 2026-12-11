/**
 * Checks that the zoomed, heading-up circuit map lands where it always did.
 *
 * Its viewBox used to be the window around the car, written again on every frame along with the rotate about the car,
 * which laid the whole drawing out again. The window sits on the origin now and the circuit is slid under it, so a
 * frame writes one attribute and nothing is laid out again. The two have to put every point of the circuit on exactly
 * the same pixel, which is what this works out: the reference is the SVG the HUD drew, viewBox fitting and all.
 *
 *   npx tsx scripts/verify/verify-hud-minimap.ts
 */
import assert from 'node:assert/strict';
import { localMapTransform, localMapViewBox } from '../../src/components/hud/styles/local-map';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

type Point = readonly [number, number];
type Box = readonly [number, number];

const rotate = (p: Point, about: Point, deg: number): Point => {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dx = p[0] - about[0];
  const dy = p[1] - about[1];
  return [about[0] + dx * cos - dy * sin, about[1] + dx * sin + dy * cos];
};

/** A viewBox string fitted into `box` the way `preserveAspectRatio="xMidYMid meet"` does: user units → screen px */
function fit(viewBox: string, box: Box): (p: Point) => Point {
  const [vx, vy, vw, vh] = viewBox.split(/\s+/).map(Number);
  assert.ok([vx, vy, vw, vh].every(Number.isFinite), `bad viewBox ${viewBox}`);
  const scale = Math.min(box[0] / vw, box[1] / vh);
  const left = (box[0] - vw * scale) / 2;
  const top = (box[1] - vh * scale) / 2;
  return (p) => [left + (p[0] - vx) * scale, top + (p[1] - vy) * scale];
}

/** Where a map point landed with the viewBox the HUD used to write: the window around the car, rotated about it */
function was(box: Box, radius: number, car: Point, deg: number, u: Point): Point {
  const onScreen = fit(`${car[0] - radius} ${car[1] - radius} ${2 * radius} ${2 * radius}`, box);
  // The drawing was inside `transform="rotate(deg carX carY)"`
  return onScreen(rotate(u, car, deg));
}

/** The same point with what the HUD writes now: a fixed window, and the circuit slid and turned under it */
function now(box: Box, radius: number, car: Point, deg: number, u: Point): Point {
  const onScreen = fit(localMapViewBox(radius), box);
  // `rotate(a) translate(-carX -carY)`: SVG applies the list left to right, so the slide happens first
  const t = localMapTransform(deg, car[0], car[1]);
  const m = /^rotate\((-?\d+(?:\.\d+)?)\) translate\((-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)\)$/.exec(t);
  assert.ok(m, `the transform is not the shape this check reads: ${t}`);
  const slid: Point = [u[0] + Number(m[2]), u[1] + Number(m[3])];
  return onScreen(rotate(slid, [0, 0], Number(m[1])));
}

/** The HUD boxes the zoomed map is given, in the layouts that offer it */
const BOXES: Box[] = [
  [204, 204], // Racing Line
  [184, 184], // Trackside
  [320, 180], // Broadcast, a wide panel
  [260, 150], // irDashies
  [240, 168], // F1-Like
  [150, 260], // taller than it is wide
];

/** A circuit's drawing: its size in map units, the units per metre, and where the car is on it */
const MAPS = [
  { full: [1400, 900] as Point, unitsPerM: 1, car: [320, 640] as Point },
  { full: [220, 160] as Point, unitsPerM: 0.1, car: [90, 40] as Point },
  { full: [4000, 2600] as Point, unitsPerM: 2.5, car: [3900, 2500] as Point },
];
const LOCAL_RADIUS_M = 360;
/** The turn is written to two decimals, as it always was: a point this far out on a 2 m car is nothing */
const SLACK_PX = 0.02;

check('a point of the circuit lands on the pixel the moving viewBox put it on', () => {
  for (const box of BOXES) {
    for (const m of MAPS) {
      const radius = LOCAL_RADIUS_M * m.unitsPerM;
      for (const deg of [0, -90, -37.25, 123.5, 359.9, -312.57]) {
        const points: Point[] = [
          m.car,
          [m.car[0] + radius * 0.9, m.car[1]],
          [m.car[0], m.car[1] - radius * 0.9],
          [m.car[0] - radius * 0.4, m.car[1] + radius * 0.6],
          [0, 0],
          m.full,
        ];
        for (const u of points) {
          const a = was(box, radius, m.car, deg, u);
          const b = now(box, radius, m.car, deg, u);
          const off = Math.hypot(a[0] - b[0], a[1] - b[1]);
          assert.ok(off < SLACK_PX, `box ${box} map ${m.full} point ${u} at ${deg}°: ${off.toFixed(6)} px out`);
        }
      }
    }
  }
});

check('the car is still at the middle of the box, whatever shape it is', () => {
  for (const box of BOXES) {
    for (const m of MAPS) {
      const radius = LOCAL_RADIUS_M * m.unitsPerM;
      const at = now(box, radius, m.car, -90, m.car);
      assert.ok(Math.abs(at[0] - box[0] / 2) < 1e-9 && Math.abs(at[1] - box[1] / 2) < 1e-9, `${box}: ${at}`);
      // Which is where the marker is drawn: the origin of the window
      const origin = fit(localMapViewBox(radius), box)([0, 0]);
      assert.ok(Math.abs(origin[0] - box[0] / 2) < 1e-9 && Math.abs(origin[1] - box[1] / 2) < 1e-9, `${box}: ${origin}`);
    }
  }
});

check('a map unit is the same size on screen as the moving viewBox drew it', () => {
  for (const box of BOXES) {
    for (const m of MAPS) {
      const radius = LOCAL_RADIUS_M * m.unitsPerM;
      const a = now(box, radius, m.car, 0, m.car);
      const b = now(box, radius, m.car, 0, [m.car[0] + 100, m.car[1]]);
      const scale = Math.min(box[0], box[1]) / (2 * radius);
      assert.ok(Math.abs(b[0] - a[0] - 100 * scale) < 1e-9, `${box} ${m.full}: ${b[0] - a[0]} against ${100 * scale}`);
    }
  }
});

check('the window never moves as the car goes round, so nothing is laid out again', () => {
  const radius = LOCAL_RADIUS_M * 1.2;
  const first = localMapViewBox(radius);
  for (const car of [[0, 0], [500, 900], [-40, 2000]] as Point[]) {
    assert.equal(localMapViewBox(radius), first, 'the viewBox is the circuit’s scale alone');
    assert.notEqual(localMapTransform(12, car[0], car[1]), localMapTransform(12, car[0] + 1, car[1]), 'the car moves the circuit under it');
  }
});

console.log(`\n${passed} checks passed`);
