/**
 * The loading screen's circuit (src/components/menu/track-relief.ts), on circuits made up here, so it needs no hosted
 * file:
 *  - a lap joins up and a hill climb stops at its finish; a long circuit is thinned to at most 481 points; too little to
 *    draw is null;
 *  - the heights are stretched by 4 at most, a flat circuit still stands on a foot, and the rise it names is the real one;
 *  - the circuit's long way lies across the screen;
 *  - at every angle of its turn, everything it draws (road, walls, posts, numbers) is inside its box, on a wide screen, a
 *    phone and a landscape phone;
 *  - no two corner numbers it shows overlap at any angle, a complex is marked once, and a run's corners end at its finish;
 *  - the road is lit as far as the value goes, the rest is not, and the dot is where the light ends.
 *
 *   node scripts/verify/run-verify.mjs track-relief
 */
import { buildRelief, fitRelief, paintRelief, RELIEF_SWING, type Relief, type ReliefTrack, type ReliefTurn } from "../../src/components/menu/track-relief";
import { tokenColor } from "../../src/components/ui/token-color";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

/** A closed circuit of `n` samples through (x, height, z) at each share of the lap */
function lap(n: number, at: (t: number) => [number, number, number]): ReliefTrack {
  const p = Array.from({ length: n }, (_, i) => at(i / n));
  let s = 0;
  return {
    samples: p.map(([x, y, z], i) => {
      if (i > 0) s += Math.hypot(x - p[i - 1][0], z - p[i - 1][2]);
      return { s, position: { x, y, z } };
    }),
  };
}
const TAU = Math.PI * 2;
const lengthOf = (t: ReliefTrack) => t.samples[t.samples.length - 1].s;
const corners = (t: ReliefTrack, n: number): ReliefTurn[] =>
  Array.from({ length: n }, (_, i) => ({ number: i + 1, sApprox: (lengthOf(t) * (i + 0.5)) / n }));

// Taller than wide on the map, hilly, with a wiggle for corners; one the size of the Nordschleife; an airfield; a climb
const hilly = lap(1200, (t) => [420 * Math.cos(TAU * t) + 90 * Math.sin(TAU * 5 * t), 30 * Math.sin(TAU * 2 * t), 1100 * Math.sin(TAU * t)]);
const long = lap(6900, (t) => [3000 * Math.cos(TAU * t) + 300 * Math.sin(TAU * 9 * t), 145 * Math.sin(TAU * t + 1), 1900 * Math.sin(TAU * t)]);
const flat = lap(700, (t) => [800 * Math.cos(TAU * t), 12, 300 * Math.sin(TAU * t)]);
const closing = lap(900, (t) => [900 * Math.cos(TAU * t), 90 * Math.sin(TAU * t), 500 * Math.sin(TAU * t)]);
const climb: ReliefTrack = { ...closing, pointToPoint: { finishS: lengthOf(closing) * 0.4 } };

const CIRCUITS: [string, ReliefTrack, ReliefTurn[]][] = [
  ["hilly", hilly, corners(hilly, 17)],
  ["long", long, corners(long, 68)],
  ["flat", flat, corners(flat, 6)],
  ["climb", climb, corners(climb, 10)],
];
const BOXES: [string, number, number][] = [
  ["wide", 1648, 620],
  ["phone", 350, 234],
  ["landscape phone", 360, 226],
];
const built = CIRCUITS.map(([name, track, turns]) => ({ name, track, relief: buildRelief(track, turns) as Relief }));
const of = (name: string) => built.find((b) => b.name === name)!.relief;

// ---- the solid ---------------------------------------------------------------------------------------------------

check("every circuit builds", built.every((b) => b.relief !== null));
check("a lap is closed, a hill climb is not", of("hilly").closed && !of("climb").closed);
check("at most 481 points, on a 6,900-sample circuit too", built.every((b) => b.relief.count <= 481), built.map((b) => b.relief.count).join(" "));
{
  const finish = climb.samples.filter((s) => s.s <= climb.pointToPoint!.finishS).at(-1)!.position;
  const r = of("climb");
  const run = climb.samples.filter((s) => s.s <= climb.pointToPoint!.finishS).map((s) => s.position.x);
  const middle = (Math.min(...run) + Math.max(...run)) / 2;
  check("a climb's last point is its finish", Math.abs(r.x[r.count - 1] + middle - finish.x) < 0.01);
}
check("two points, or all in one place, draw nothing", buildRelief({ samples: hilly.samples.slice(0, 2) }, []) === null && buildRelief(lap(50, () => [3, 4, 5]), []) === null);
{
  const spread = (r: Relief) => Math.max(...r.h) - Math.min(...r.h);
  check("the rise is the real one", Math.abs(of("hilly").riseM - 60) < 0.1 && of("flat").riseM === 0, `${of("hilly").riseM.toFixed(2)} m`);
  check("heights are stretched, by 4 at most", built.every((b) => spread(b.relief) >= b.relief.riseM - 0.01 && spread(b.relief) <= 4 * b.relief.riseM + 0.01));
  check("a flat circuit stands on a foot", Math.min(...of("flat").h) > 50, `${Math.min(...of("flat").h).toFixed(0)} m`);
}
{
  const r = of("hilly");
  const across = Array.from(r.x, (x, i) => x * Math.cos(r.yaw) - r.z[i] * Math.sin(r.yaw));
  const away = Array.from(r.x, (x, i) => x * Math.sin(r.yaw) + r.z[i] * Math.cos(r.yaw));
  const span = (v: number[]) => Math.max(...v) - Math.min(...v);
  check("a tall circuit lies across the screen", span(across) > 1.8 * span(away), `${span(across).toFixed(0)} × ${span(away).toFixed(0)} m`);
}

// ---- the corners' marks ------------------------------------------------------------------------------------------

{
  const esses = corners(hilly, 8).map((t) => (t.number >= 3 && t.number <= 5 ? { ...t, complexName: "Esses" } : t));
  check("a complex is marked at its first corner only", buildRelief(hilly, esses)!.marks.map((m) => m.label).join(" ") === "1 2 3 6 7 8");
  check("a run's corners end at its finish", of("climb").marks.map((m) => m.label).join(" ") === "1 2 3 4", of("climb").marks.map((m) => m.label).join(" "));
}

// ---- what is drawn -----------------------------------------------------------------------------------------------

interface Drawn {
  /** Every point of every shape, with half its line's width round it */
  points: [number, number, number][];
  fills: { colour: string; x: number; y: number }[];
  texts: { text: string; x: number; y: number }[];
  dot: { x: number; y: number } | null;
}
function draw(relief: Relief, w: number, h: number, value: number, turn: number, head = true): Drawn & { size: number } {
  const out: Drawn = { points: [], fills: [], texts: [], dot: null };
  let path: [number, number][] = [];
  const g = {
    lineWidth: 1, fillStyle: "", strokeStyle: "", font: "", textAlign: "", textBaseline: "", lineCap: "", lineJoin: "",
    beginPath: () => void (path = []),
    closePath: () => {},
    moveTo: (x: number, y: number) => void path.push([x, y]),
    lineTo: (x: number, y: number) => void path.push([x, y]),
    stroke: () => out.points.push(...path.map(([x, y]): [number, number, number] => [x, y, g.lineWidth / 2])),
    fill: () => {
      if (path.length) out.fills.push({ colour: g.fillStyle, x: path[0][0], y: path[0][1] });
    },
    arc: (x: number, y: number, r: number) => {
      out.dot = { x, y };
      out.points.push([x, y, r]);
    },
    strokeText: () => {},
    fillText: (text: string, x: number, y: number) => void out.texts.push({ text, x, y }),
  };
  const fit = fitRelief(relief, w, h);
  paintRelief(g as unknown as CanvasRenderingContext2D, relief, fit, value, turn, { font: "monospace", head });
  return { ...out, size: fit.text };
}
/** A corner number's box: a monospace figure is 0.6 em wide, a capital 0.73 em high */
const boxOf = (t: { text: string; x: number; y: number }, size: number) => ({ l: t.x - t.text.length * 0.3 * size, r: t.x + t.text.length * 0.3 * size, t: t.y - 0.73 * size, b: t.y });

const TURNS = Array.from({ length: 41 }, (_, i) => i / 20 - 1);
for (const [box, w, h] of BOXES) {
  for (const { name, relief } of built) {
    let out = -Infinity;
    let bad = 0;
    let meet = "";
    let shown = 0;
    const labels = new Set<string>();
    for (const turn of TURNS) {
      const d = draw(relief, w, h, 0.6, turn);
      for (const [x, y, r] of d.points) {
        if (!Number.isFinite(x + y)) bad++;
        out = Math.max(out, r - x, x + r - w, r - y, y + r - h);
      }
      const boxes = d.texts.map((t) => boxOf(t, d.size));
      for (const b of boxes) out = Math.max(out, -b.l, b.r - w, -b.t, b.b - h);
      boxes.forEach((a, i) =>
        boxes.slice(0, i).forEach((b, k) => {
          if (a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) meet = `${d.texts[k].text} and ${d.texts[i].text} at ${turn}`;
        }),
      );
      shown = d.texts.length;
      labels.add(d.texts.map((t) => t.text).join(" "));
    }
    check(`${name}, ${box}: inside its box at every angle`, bad === 0 && out <= 0, `${(-out).toFixed(1)} px to spare`);
    check(`${name}, ${box}: its numbers never meet, and none comes or goes`, !meet && labels.size === 1 && shown > 0, meet || `${shown} shown`);
  }
}
check("the swing is what the drawing turns by", RELIEF_SWING > 0 && RELIEF_SWING < Math.PI / 4);

{
  const volt = tokenColor("volt");
  const off = tokenColor("keyline");
  const road = (value: number, name = "hilly") => {
    const d = draw(of(name), 1200, 500, value, 0);
    return { lit: d.fills.filter((f) => f.colour === volt).length, unlit: d.fills.filter((f) => f.colour === off).length, d };
  };
  const n = of("hilly").count;
  check("nothing is lit at 0, all of it at 1", road(0).lit === 0 && road(0).unlit === n && road(1).lit === n && road(1).unlit === 0);
  const part = road(0.37);
  check("the road is lit as far as the value", part.lit === Math.ceil(0.37 * n) && part.unlit === n - Math.floor(0.37 * n), `${part.lit} of ${n}`);
  const share = (0.37 * n) % 1;
  const seam = part.d.dot!;
  const before = draw(of("hilly"), 1200, 500, Math.floor(0.37 * n) / n, 0).dot!;
  const after = draw(of("hilly"), 1200, 500, Math.ceil(0.37 * n) / n, 0).dot!;
  check("the dot is where the light ends", Math.hypot(seam.x - before.x - (after.x - before.x) * share, seam.y - before.y - (after.y - before.y) * share) < 0.01);
  check("no dot once it is done", draw(of("hilly"), 1200, 500, 1, 1, false).dot === null);
  const start = draw(of("climb"), 1200, 500, 0, 0).dot!;
  const end = draw(of("climb"), 1200, 500, 1, 0).dot!;
  check("a climb's light runs from its start to its finish", Math.hypot(start.x - end.x, start.y - end.y) > 300);
}

console.log(failures.length ? `\n${failures.length} FAILED:\n  ${failures.join("\n  ")}` : "\nAll track-relief checks passed.");
process.exit(failures.length ? 1 : 0);
