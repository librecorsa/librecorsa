/**
 * The HUD's street map on a free-roam map (src/lib/street-map.ts, street-map-painter.ts): the car stays where it is on
 * the map with ahead up, the map does not jitter, streets and junctions close into one pavement, nothing in sight is
 * culled, marks stay inside every layout's frame, and a circuit keeps its own map.
 *
 * On a small made-up network, and on the Town13 slice too where its (gitignored) files are:
 *   npx tsx scripts/verify/verify-free-roam-map.ts
 */
import { existsSync, readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl/react";
import { CityMapPanel } from "../../src/components/hud/CityMapPanel";
import { STREET_CIRCLE, STREET_COLOURS, StreetMapPainter, type StreetMapLook } from "../../src/components/hud/styles/street-map-painter";
import { STREET_CELL_M, STREET_MAP_ZOOM, StreetHere, StreetMapView, StreetShapes, feedStreetMap, streetMapNet, watchStreetMap, type StreetMapFrame, type StreetShape } from "../../src/lib/street-map";
import { setStreetMarkers, type StreetMarker } from "../../src/lib/street-markers";
import { parseStreets, streetPlaceAt, type StreetNetwork } from "../../src/lib/streets";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(88)} ${detail}`);
  if (!ok) failed++;
}

const DEG = Math.PI / 180;
/** A car on level ground whose nose (+z) points this way, clockwise from north (-z) */
const facing = (deg: number) => ({ x: 0, y: Math.sin((180 - deg) * DEG * 0.5), z: 0, w: Math.cos((180 - deg) * DEG * 0.5) });
const copy = (f: StreetMapFrame): StreetMapFrame => ({ ...f, cars: f.cars.slice(0, f.count).map((c) => ({ ...c })) });
const frameAt = (x: number, z: number, deg: number, speedKmh = 40): StreetMapFrame => ({ x, z, bearing: deg * DEG, speedKmh, cars: [], count: 0 });

console.log("The cars");
let seen: StreetMapFrame | null = null;
const car = (peerId: string, x: number, z: number, ghost = false) => ({ peerId, position: { x, z }, teamColorHex: `#${peerId}`, ghost });
const field = [car("aaaaaa", 10, 0), car("bbbbbb", 0, 20), car("cccccc", 5, 5, true)];
feedStreetMap({ x: 1, z: 2 }, facing(0), 50, field, null, null);
check("with no street map on screen the session's line does nothing", seen === null);
const stop = watchStreetMap((f) => (seen = copy(f)));
const fed = (deg: number, followed: string | null = null, own: { x: number; z: number } | null = null): StreetMapFrame => {
  feedStreetMap({ x: 1, z: 2 }, facing(deg), 50, field, followed, own);
  return seen!;
};
check("the bearing is the way the car's nose points", [0, 37, 90, 179, -90].every((d) => Math.abs(fed(d).bearing - d * DEG) < 1e-9));
check("the other cars are on it, ghosts are not", fed(0).cars.map((c) => c.color).join() === "#aaaaaa,#bbbbbb");
const watched = fed(0, "aaaaaa", { x: 7, z: 8 });
check("watching another car: that one is the car on the map, and the player's is among the others", watched.cars.length === 2 && watched.cars[0].color === "#bbbbbb" && watched.cars[1].x === 7);
const nose = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 };
fed(90);
feedStreetMap({ x: 1, z: 2 }, nose, 0, [], null, null);
check("a car on its nose keeps the bearing it had", Math.abs(seen!.bearing - 90 * DEG) < 1e-9);
stop();
seen = null;
feedStreetMap({ x: 1, z: 2 }, facing(0), 50, field, null, null);
check("off the screen again, it hears no more", seen === null);

console.log("The view");
const view = new StreetMapView();
view.follow(frameAt(100, 50, 90), 0);
check("ahead of the car is up, its right is right", Math.abs(view.down(110, 50) + 10) < 1e-9 && Math.abs(view.right(100, 60) - 10) < 1e-9, "facing east");
let worst = 0;
for (let i = 1; i <= 120; i++) {
  view.follow(frameAt(100 + i * 0.2, 50, 90 + i * 0.75), 1 / 60);
  worst = Math.max(worst, Math.abs(view.bearing / DEG - (90 + i * 0.75)));
}
check("through a 45°/s corner it is never far behind the car", worst < 5, `${worst.toFixed(1)}°`);
view.follow(frameAt(124, 50, 180), 0.001);
view.follow(frameAt(124, 50, -179), 1);
check("past south it goes on the short way round", Math.abs(Math.abs(view.bearing / DEG) - 179) < 0.1, `${(view.bearing / DEG).toFixed(2)}°`);
view.follow(frameAt(400, 50, 10), 1 / 60);
check("a car put back somewhere else is there at once", view.x === 400 && Math.abs(view.bearing - 10 * DEG) < 1e-9);
const zooms = [0, 30, 50, 79].map((kmh) => {
  const v = new StreetMapView();
  v.follow(frameAt(0, 0, 0, kmh), 0);
  return v.zoom;
});
check("in town, at any speed up to 80 km/h, the scale is the same", zooms.every((z) => z === 1));
const fast = new StreetMapView();
fast.follow(frameAt(0, 0, 0, 80), 0);
let step = 0;
for (let i = 0, was = fast.zoom; i < 600; i++, was = fast.zoom) {
  // Up to 250 km/h, braking and going again as traffic has it
  fast.follow(frameAt(0, 0, 0, i < 300 ? Math.min(80 + i, 250) : 150 + 40 * Math.sin(i / 10)), 1 / 60);
  step = Math.max(step, Math.abs(fast.zoom - was));
}
check("faster, it opens smoothly and no further than its limit", step < 0.01 && fast.zoom > 1.1 && fast.zoom < STREET_MAP_ZOOM, `${(step * 100).toFixed(2)} % a frame at most`);

/** How often the outlines go round a point: 0 is off the pavement (a canvas fills what is not) */
function winding(shapes: readonly StreetShape[], x: number, z: number): number {
  let n = 0;
  for (const { points: p, minX, maxX, minZ, maxZ } of shapes) {
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      const side = (p[j] - p[i]) * (z - p[i + 1]) - (x - p[i]) * (p[j + 1] - p[i + 1]);
      if (p[i + 1] <= z && p[j + 1] > z && side > 0) n++;
      else if (p[i + 1] > z && p[j + 1] <= z && side < 0) n--;
    }
  }
  return n;
}

// A crossroads of a wide and a narrow street with a bend in one arm, the streets ending short of the middle as the
// map's do, and one street that leads back to where it came from
const made = parseStreets({
  version: 1,
  bounds: [-300, -300, 300, 300],
  junctions: [[0, 0, 0], [200, 0, 0]],
  streets: [
    { a: -1, b: 0, widthM: 12, lanes: [1, 1], points: [-200, 0, 0, -12, 0, 0] },
    { a: 0, b: 1, widthM: 12, lanes: [1, 1], points: [12, 0, 0, 188, 0, 0] },
    { a: 0, b: -1, widthM: 6, lanes: [1, 0], points: [0, 0, 14, 0, 0, 80, 60, 0, 140] },
    { a: 0, b: -1, widthM: 6, lanes: [1, 0], points: [0, 0, -14, 0, 0, -200] },
    { a: 1, b: 1, widthM: 6, lanes: [1, 1], points: [212, 0, 3, 240, 0, 30, 275, 0, 30, 290, 0, 0, 275, 0, -30, 240, 0, -30, 212, 0, -3] },
  ],
});
const nets: [string, StreetNetwork][] = [["made up", made]];
const FILE = "public/tracks/carla_town13_slice/track_data.json";
if (existsSync(FILE)) nets.push(["Town13", parseStreets(JSON.parse(readFileSync(FILE, "utf8")).streets)]);
else console.log("      (the Town13 slice's files are not here: only the made-up streets are checked)");

const look = (over: Partial<StreetMapLook>): StreetMapLook => ({ ...STREET_COLOURS, w: 200, h: 170, acrossM: 320, carAt: 0.66, ...over });
/** (the street the car is on in a colour of its own, to tell its fill from north's and the finish's) */
const TOLD = { here: "here" };
/** The frames the layouts have: a circle, a box, cut corners */
const LOOKS: [string, StreetMapLook][] = [
  ["a circle", { ...look({ w: 232, h: 232, carAt: 0.62, acrossM: 330 }), ...STREET_CIRCLE, ...TOLD }],
  ["a box", look({ w: 280, h: 224, acrossM: 380, ...TOLD })],
  ["a box with its corners cut", look({ w: 202, h: 180, corner: 12, acrossM: 310, ...TOLD })],
];

// What a canvas was asked to draw: every path with the transform it was drawn at
class FakePath {
  constructor(readonly d = "") {}
  arc(): void {}
  rect(): void {}
  moveTo(): void {}
  lineTo(): void {}
  closePath(): void {}
}
(globalThis as Record<string, unknown>).Path2D = FakePath;
interface Drawn {
  path: FakePath;
  fill: string;
  a: number;
  b: number;
  x: number;
  y: number;
}
function canvas() {
  const drawn: Drawn[] = [];
  let m = [1, 0, 0, 1, 0, 0];
  const ctx: Record<string, unknown> = {
    fillStyle: "",
    setTransform: (...t: number[]) => (m = t),
    clearRect: () => {},
    fillRect: () => {},
    stroke: () => {},
    beginPath: () => {},
    arc: () => {},
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };
  ctx.fill = (path: FakePath) => drawn.push({ path, fill: String(ctx.fillStyle), a: m[0], b: m[1], x: m[4], y: m[5] });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

for (const [name, net] of nets) {
  console.log(`The streets: ${name} (${net.streets.length} streets, ${net.junctions.length} junctions)`);
  const shapes = new StreetShapes(net);
  const all = [...shapes.streets, ...shapes.junctions];
  let off = 0;
  let against = 0;
  let points = 0;
  for (const street of net.streets) {
    for (let s = 0; s <= street.lengthM; s += 2) {
      const at = streetPlaceAt(street, s);
      for (const across of [-0.47, 0, 0.47]) {
        const n = winding(all, at.x - at.dirZ * across * street.widthM, at.z + at.dirX * across * street.widthM);
        points++;
        if (n === 0) off++;
        if (n < 0) against++;
      }
    }
  }
  check("every street is paved over its whole width, all outlines one way round", off <= points * 0.002 && against === 0, `${off} of ${points} points bare`);
  const open: number[] = [];
  for (const j of net.junctions) {
    if (new Set(j.streets).size < 2) continue;
    // Straight from each street's end to the middle of the junction
    for (const id of j.streets) {
      const { points: p, a } = net.streets[id];
      const k = a === j.id ? 0 : p.length - 3;
      for (let t = 0.05; t < 1; t += 0.1) if (winding(all, p[k] + (j.x - p[k]) * t, p[k + 2] + (j.z - p[k + 2]) * t) === 0) open.push(j.id);
    }
  }
  check("no gap between a street's end and the middle of its junction", new Set(open).size === 0, `${new Set(open).size} junctions with one`);

  let missing = 0;
  for (const [, l] of LOOKS) {
    const reachM = (Math.hypot(l.w / 2, l.h * l.carAt) * l.acrossM * STREET_MAP_ZOOM) / l.w;
    for (let i = 0; i < 40; i++) {
      const at = streetPlaceAt(net.streets[(i * 7) % net.streets.length], (i * 37) % 90);
      const near = new Set(shapes.near(Math.floor(at.x / STREET_CELL_M), Math.floor(at.z / STREET_CELL_M), reachM));
      for (const s of all) {
        if (near.has(s)) continue;
        for (let k = 0; k < s.points.length; k += 2) if (Math.hypot(s.points[k] - at.x, s.points[k + 1] - at.z) < reachM) missing++;
      }
    }
  }
  check("nothing within sight of the car is left out of what is drawn", missing === 0);

  let worstPlace = 0;
  let worstLean = 0;
  let outside = "";
  let finishes = 0;
  let marksDrawn = 0;
  const marks: StreetMarker[] = [{ id: "t", kind: "trap", x: 0, z: 0 }, { id: "s", kind: "sprint", x: 0, z: 0 }, { id: "f", kind: "finish", x: 0, z: 0 }];
  for (const [frameName, l] of LOOKS) {
    const { ctx, drawn } = canvas();
    const painter = new StreetMapPainter(ctx, net, l, (css) => css);
    painter.resized(1);
    const start = streetPlaceAt(net.streets[0], 20);
    for (let i = 0; i < 720; i++) {
      const deg = i * 7;
      const f = frameAt(start.x + (i % 90), start.z, deg);
      // Cars and marks all round it, from beside the car to far off
      f.cars = [40, 120, 200, 900].map((far, k) => ({ x: f.x + far * Math.sin(i * 0.31 + k), z: f.z + far * Math.cos(i * 0.31 + k), color: `car${k}` }));
      f.count = 4;
      marks.forEach((m, k) => {
        const far = k === 2 ? 60 + (i % 40) * 30 : 30 + (i % 50) * 5;
        m.x = f.x + far * Math.sin(i * 0.17 + 2 * k);
        m.z = f.z + far * Math.cos(i * 0.17 + 2 * k);
      });
      drawn.length = 0;
      painter.paint(f, marks, i * 16);
      const own = drawn.find((d) => d.fill === l.car)!;
      worstPlace = Math.max(worstPlace, Math.hypot(own.x - l.w / 2, own.y - l.h * l.carAt));
      if (i > 0) worstLean = Math.max(worstLean, Math.abs(Math.atan2(own.b, own.a)) / DEG);
      for (const d of drawn) {
        const isMark = d.fill === l.trap || d.fill === l.sprint || d.fill === l.light || /^car\d/.test(d.fill);
        if (!isMark) continue;
        marksDrawn++;
        if (d.fill === l.light) finishes++;
        // Half a mark's size in from the frame, and from its cut corner
        const dx = Math.abs(d.x - l.w / 2);
        const dy = Math.abs(d.y - l.h / 2);
        const inside = l.round ? Math.hypot(dx, dy) < l.w / 2 - 6 : dx < l.w / 2 - 6 && dy < l.h / 2 - 6 && (l.w / 2 + l.h / 2 - (l.corner ?? 0) - dx - dy) / Math.SQRT2 > 5;
        if (!inside) outside ||= `${frameName}: ${d.fill} at ${d.x.toFixed(0)}, ${d.y.toFixed(0)}`;
      }
    }
    // North and the finish, in each of the 720
    if (finishes < 2 * 720) outside ||= `${frameName}: ${finishes} of north and the finish`;
    finishes = 0;
  }
  check("the car is always at the same place on the map", worstPlace < 1e-6);
  // 7° a frame is 420°/s: the arrow itself shows what the map is behind by
  check("... and north, the finish, the cars and the marks never leave the frame", outside === "", outside || `${marksDrawn} marks, the arrow at most ${worstLean.toFixed(0)}° off up in a 420°/s spin`);
}

console.log("The street the car is on");
const here = new StreetHere();
const lit = (x: number, z: number): number => {
  here.update(made, x, z, 1);
  return here.id;
};
check("it is the one under the car", lit(-40, 2) === 0 && lit(-20, 2) === 0);
check("across a junction it stays the one the car came from, and then is the new one", lit(-4, 1) === 0 && lit(2, 6) === 0 && lit(1, 22) === 2);
check("off every street none is", lit(20, 30) === -1);

console.log("The layouts");
check("on a circuit there is no street map: every layout draws what it drew", streetMapNet() === null);
const WITH_MAP = ["styles/BladeHud", "styles/TracksideHud", "styles/EnduranceHud", "styles/RacingLineHud", "styles/F1LikeHud", "styles/TinyPedalHud", "styles/IrDashiesHud", "styles/RetroHud", "styles/GrandPrixHud", "gt-like/GtSide"];
const without = WITH_MAP.filter((f) => {
  const source = readFileSync(`src/components/hud/${f}.tsx`, "utf8");
  return !/streetMapNet\(\)/.test(source) || !/<StreetMap /.test(source);
});
check("every layout with a circuit map draws the streets on a free-roam one", without.length === 0, without.join(", "));

console.log("The pause menu");
{
  const messages = { hud: JSON.parse(readFileSync("src/i18n/messages/en/hud.json", "utf8")) };
  const draw = () => renderToStaticMarkup(React.createElement(IntlProvider, { locale: "en", messages, timeZone: "UTC", children: React.createElement(CityMapPanel, { net: made }) }));
  const words = (html: string) => html.slice(html.indexOf("<ul")).replace(/<[^>]*>/g, " ").trim().replace(/\s+/g, " ");
  const bare = draw();
  const [, w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(bare)!.map(Number);
  const drawnAt = [.../<path d="([^"]+)" fill="none"/.exec(bare)![1].matchAll(/[ML]([-\d.]+) ([-\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  check("its map holds the whole city", drawnAt.length > 40 && drawnAt.every(([x, y]) => x >= 0 && y >= 0 && x <= w && y <= h), `${w} x ${h}`);
  check("with nothing marked its key has the car alone", words(bare) === "You", words(bare));
  const { minX, minZ, maxX, maxZ } = made.bounds;
  // A trap in the north-west corner of the city, a sprint's start in the south-east one
  setStreetMarkers("test", [{ id: "nw", kind: "trap", x: minX, z: minZ }, { id: "se", kind: "sprint", x: maxX, z: maxZ }]);
  const marked = draw();
  setStreetMarkers("test", []);
  const places = [...marked.matchAll(/<g transform="translate\(([-\d.]+) ([-\d.]+)\)/g)].map((m) => [+m[1], +m[2]]);
  check("the marks are on it, north at the top", places.length === 2 && places[0][0] > w - 20 && places[0][1] > h - 20 && places[1][0] < 20 && places[1][1] < 20, places.join(" | "));
  check("... and in its key", words(marked) === "You Sprint start Speed trap", words(marked));
}

console.log(failed ? `\n${failed} street map check(s) failed` : "\nall street map checks passed");
if (failed) process.exit(1);
