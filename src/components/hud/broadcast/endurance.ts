/**
 * The Endurance look, for prototypes and grids of several classes: a wide order down the left with the race clock over
 * it and every row on its class's colour, the circuit's map with every car on the right, and full-width cards built like
 * a timing screen. Upright edges throughout, where the Grand Prix look leans.
 */
import { tokenColor } from "@/components/ui/token-color";
import { gapMode, rowsAround, type BroadcastCar, type LowerThird } from "@/lib/broadcast/programme";
import type { TimingRow } from "@/lib/broadcast/replay-timing";
import { clamp01, fade, inkOn, markOf, outCubic, outQuint, plate, reveal } from "./kit";
import { carOf, clockText, gapTrace, lapTime, mapIn, raceClock, raceLap, rowNote, strokeMap, type Scene } from "./scene";

const LEFT = 48;
const TOP = 44;
const W = 384;
const HEAD_H = 56;
const CLASS_H = 28;

/** A driver's place among their own class */
function classPlace(s: Scene, row: TimingRow): number {
  const own = carOf(s, row.id)?.classId;
  let place = 0;
  for (const r of s.board?.rows ?? []) {
    if (carOf(s, r.id)?.classId === own) place++;
    if (r.id === row.id) break;
  }
  return place;
}
const mixed = (s: Scene) => new Set([...s.event.cars.values()].map((c) => c.classId)).size > 1;

/** What stands in a car's number box: its number, or its letters */
const numberOf = (car: BroadcastCar) => (car.number !== null ? String(car.number) : car.code);
const named = (car: BroadcastCar) => car.number !== null || car.last !== car.code;
/** The name beside that box: a driver known only by the letters in it goes by the car */
const nameOf = (car: BroadcastCar) => (named(car) ? car.last : car.car);
/** ...as a title: in capitals, a car's as it is written */
const titleOf = (car: BroadcastCar, words: Scene["words"]) => (named(car) ? words.upper(car.last) : car.car);

export function tower(s: Scene): void {
  const { k, board, words, now } = s;
  if (!board || s.timingIn <= 0) return;
  const { g } = k;
  const { lap, total, final, over } = raceLap(s);
  const many = mixed(s);
  const classes = [...new Map([...s.event.cars.values()].map((c) => [c.classId, c])).values()];
  g.save();
  g.translate(0, -(1 - s.timingIn) * (TOP + HEAD_H + 30));

  // The clock, with the lap beside it
  k.rect(LEFT, TOP, W, HEAD_H, plate.deep());
  k.wordmark(LEFT + 16, TOP + 17, 12);
  k.digits(clockText(raceClock(s)), LEFT + W - 14, TOP + 21, { size: 26, weight: 700, align: "right", color: over ? tokenColor("volt") : tokenColor("chalk") });
  const lapText = over ? words.upper(words.finished) : final ? words.upper(words.finalLap) : `${words.upper(words.lap)} ${lap}${total ? ` / ${total}` : ""}`;
  k.text(lapText, LEFT + 16, TOP + 40, { size: 16, face: "body", weight: 700, color: final || over ? tokenColor("volt") : tokenColor("fog"), max: 210 });
  // One stripe for each class racing
  classes.forEach((c, i) => k.rect(LEFT + (W * i) / classes.length, TOP + HEAD_H - 4, W / classes.length, 4, c.classColor));

  const listTop = TOP + HEAD_H + 3;
  const headed = many ? 0 : CLASS_H + 2;
  if (!many && classes[0]) {
    const c = classes[0];
    k.rect(LEFT, listTop, W, CLASS_H, c.classColor);
    k.text(words.upper(c.className), LEFT + 14, listTop + CLASS_H / 2, { size: 18, color: inkOn(c.classColor), max: W - 140 });
    const { mode } = gapMode(now.tS);
    k.text(words.upper(mode === "interval" ? words.interval : words.gap), LEFT + W - 14, listTop + CLASS_H / 2, { size: 13, face: "body", weight: 700, align: "right", color: inkOn(c.classColor), max: 110 });
  }
  const top = listTop + headed;
  const room = k.H - top - now.bottom - 24;
  const count = board.rows.length;
  const rowH = Math.min(36, Math.max(30, room / Math.max(1, count)));
  const focus = board.rows.findIndex((r) => r.id === now.focusId);
  const shown = rowsAround(count, Math.max(3, Math.floor(room / rowH)), focus);
  const whole = shown.length === count;
  const slotOf = new Map(shown.map((i, at) => [i, at]));
  const { mode, sinceS } = gapMode(now.tS);
  const turn = outCubic(sinceS / 0.45);
  g.save();
  g.beginPath();
  g.rect(LEFT - 12, top, W + 24, shown.length * rowH + 2);
  g.clip();
  const order = shown.map((i) => board.rows[i]).sort((a, b) => Number(a.id === now.focusId) - Number(b.id === now.focusId));
  for (const row of order) {
    const car = carOf(s, row.id);
    if (!car) continue;
    const at = whole ? s.slot(row) : slotOf.get(row.position - 1)!;
    const y = top + at * rowH;
    const h = rowH;
    const cy = y + h / 2;
    const mine = row.id === now.focusId;
    const open = outQuint((s.timingIn - 0.35 - row.position * 0.012) / 0.4);
    k.at(open * (row.out ? 0.5 : 1), () => {
      k.rect(LEFT, y, W, h, mine ? plate.raised() : k.across(LEFT, W, [[0, plate.deep()], [1, tokenColor("carbon", 0.76)]]));
      if (mine) {
        k.rect(LEFT + 98, y, W - 98, h, tokenColor("chalk", 0.94));
        k.rect(LEFT - 8, y, 5, h, tokenColor("volt"));
      }
      if (row.moved !== 0) k.rect(LEFT, y, 38, h, tokenColor(row.moved > 0 ? "gain" : "loss", 0.36));
      k.text(row.out ? "–" : String(row.position), LEFT + 19, cy, { size: 19, face: "mono", weight: 700, align: "center" });
      // The number on its class's colour, the car's own colour along its edge
      k.rect(LEFT + 38, y, 54, h, car.classColor);
      k.text(numberOf(car), LEFT + 65, cy, { size: car.number !== null ? 22 : 18, align: "center", color: inkOn(car.classColor), italic: car.number !== null, max: 46 });
      k.rect(LEFT + 92, y, 6, h, markOf(car.color));
      const ink = mine ? tokenColor("void") : tokenColor("chalk");
      const nameW = k.text(nameOf(car), LEFT + 112, cy, {
        size: 18,
        face: "body",
        weight: 650,
        color: ink,
        // (up to the marks that follow it, and the last column)
        max: W - 190 - (row.moved !== 0 ? 22 : 0) - (board.fastest?.id === row.id ? 26 : 0),
      });
      let mark = LEFT + 112 + nameW + 16;
      if (row.moved !== 0) {
        k.arrow(mark, cy, 10, row.moved > 0, tokenColor(row.moved > 0 ? "gain" : "loss"));
        mark += 18;
      }
      if (board.fastest?.id === row.id) {
        k.rect(mark - 7, cy - 9, 19, 19, tokenColor("best"));
        k.stopwatch(mark + 2.5, cy + 1, 6.5, tokenColor("chalk"));
      }
      k.rect(LEFT, y + h - 1, W, 1, tokenColor("void", 0.55));
      const note = rowNote(row, mode, words);
      const right = LEFT + W - 14;
      if (note.kind === "tag") k.text(note.text, right, cy, { size: 15, face: "body", weight: 800, align: "right", color: row.out ? tokenColor("slate") : mine ? tokenColor("void") : tokenColor("caution") });
      else if (note.kind === "word") {
        // The leader's column names what the others' numbers are, when there is no class bar to
        if (many) k.text(note.text, right, cy, { size: 13, face: "body", weight: 700, align: "right", color: mine ? tokenColor("dim") : tokenColor("slate"), max: 90 });
        else k.digits(clockText(raceClock(s)), right, cy, { size: 17, align: "right", color: mine ? tokenColor("void") : tokenColor("fog") });
      } else k.at(turn, () => k.digits(note.text, right, cy + (1 - turn) * 7, { size: 18, align: "right", color: mine ? tokenColor("void") : tokenColor("fog") }));
    });
  }
  g.restore();
  g.restore();
  map(s);
}

/** The circuit from above with every car on it, top right */
function map(s: Scene): void {
  const { k, event, now, words } = s;
  if (event.outline.length < 8 || now.places.length === 0) return;
  const w = 268;
  const h = 214;
  const x = k.W - LEFT - w;
  const y = TOP;
  const { g } = k;
  k.at(s.timingIn, () => {
    k.rect(x, y, w, h, tokenColor("void", 0.62));
    k.rect(x, y, w, 28, plate.deep());
    k.text(words.upper(event.venue), x + 12, y + 14, { size: 16, max: w - 24 });
    const mx = x + 22;
    const my = y + 44;
    const mw = w - 44;
    const mh = h - 62;
    strokeMap(s, mx, my, mw, mh, outCubic((s.timingIn - 0.2) / 0.8), [
      { width: 8, color: tokenColor("void", 0.85) },
      { width: 3.5, color: tokenColor("chalk", 0.9) },
    ]);
    const { at, points } = mapIn(event, mw, mh);
    // The line
    if (points.length > 2) {
      const [ax, ay] = points[0];
      const [bx, by] = points[2];
      const d = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (-(by - ay) / d) * 7;
      const ny = ((bx - ax) / d) * 7;
      g.beginPath();
      g.moveTo(mx + ax - nx, my + ay - ny);
      g.lineTo(mx + ax + nx, my + ay + ny);
      g.lineWidth = 3;
      g.strokeStyle = tokenColor("crimson");
      g.stroke();
    }
    for (const pass of [false, true]) {
      for (const p of now.places) {
        const mine = p.id === now.focusId;
        const car = carOf(s, p.id);
        if (!car || mine !== pass) continue;
        const [px, py] = at(p.x, p.z);
        g.beginPath();
        g.arc(mx + px, my + py, mine ? 8 : 5, 0, Math.PI * 2);
        g.fillStyle = mine ? tokenColor("volt") : car.classColor;
        g.fill();
        g.lineWidth = mine ? 3 : 1.5;
        g.strokeStyle = tokenColor("void");
        g.stroke();
      }
    }
  });
}

const CARD_H = 96;

export function lowerThird(s: Scene, lt: LowerThird): void {
  const { k, words, event } = s;
  const foot = k.H - s.now.bottom - 58;
  const x = LEFT + W + 44;
  const w = Math.min(960, k.W - x - 420);
  const y = foot - CARD_H;
  const open = reveal(lt.inS, lt.leftS, 0, 0.6);
  const later = reveal(lt.inS, lt.leftS, 0.24);
  if (open <= 0) return;
  if (lt.kind === "title") {
    title(s, lt, foot);
    return;
  }
  if (lt.kind === "battle") {
    battle(s, lt, x, y, w);
    return;
  }
  const car = carOf(s, lt.id);
  if (!car) return;
  const row = s.board?.rows.find((r) => r.id === lt.id) ?? null;

  k.within(x, y, w * open, CARD_H, () => {
    k.rect(x, y, w, CARD_H, k.across(x, w, [[0, plate.deep()], [0.7, plate.base()], [1, plate.deep()]]));
    k.rect(x, y, 128, CARD_H, k.down(y, CARD_H, [[0, car.classColor], [1, fade(car.classColor, 0.82)]]));
    k.rect(x + 128, y, 8, CARD_H, markOf(car.color));
    k.text(numberOf(car), x + 64, y + CARD_H / 2, { size: 56, align: "center", color: inkOn(car.classColor), max: 108 });
    k.at(later, () => {
      const tx = x + 160 + (1 - later) * 22;
      const name = [car.first, titleOf(car, words)].filter(Boolean).join(" ");
      k.text(name, tx, y + 34, { size: 36, color: car.isPlayer ? tokenColor("volt") : tokenColor("chalk"), max: w - 160 - 400 });
      const cw = k.width(words.upper(car.className), { size: 15, face: "body", weight: 800 }) + 18;
      k.rect(tx, y + 60, cw, 22, car.classColor);
      k.text(words.upper(car.className), tx + 9, y + 71, { size: 15, face: "body", weight: 800, color: inkOn(car.classColor) });
      if (named(car)) k.text(car.car, tx + cw + 14, y + 71, { size: 18, face: "body", weight: 500, color: tokenColor("fog"), max: w - 160 - 400 - cw - 14 });
    });
  });

  // The columns at the right, or the news in one block
  const right = x + w;
  const news = (label: string, value: string, color: string, ink: string) => {
    const bw = 280;
    k.within(right - bw, y, bw, CARD_H * reveal(lt.inS, lt.leftS, 0.35, 0.45), () => {
      k.rect(right - bw, y, bw, CARD_H, color);
      k.text(label, right - bw + 22, y + 27, { size: 18, face: "body", weight: 800, color: ink, max: bw - 40 });
      k.digits(value, right - 22, y + 63, { size: 38, weight: 700, align: "right", color: ink });
    });
  };
  if (lt.kind === "fastest") news(words.upper(words.fastestLap), lapTime(lt.ms), tokenColor("best"), tokenColor("chalk"));
  else if (lt.kind === "pit") news(words.upper(words.pitLane), lt.sinceS.toFixed(1), tokenColor("chalk"), tokenColor("void"));
  else if (lt.kind === "winner") {
    news(words.upper(words.winner), clockText(raceClock(s)), tokenColor("volt"), tokenColor("void"));
    k.at(later, () => k.chequers(right - 280, y - 14, 280, 14, 7));
  } else
    k.at(later, () => {
      const clock = event.timing.lapClock(car.id, s.now.tS);
      const cols: [string, string][] = [
        [words.last, lapTime(row?.lastLapMs ?? clock?.lastMs ?? null) || "–"],
        [words.best, lapTime(row?.bestLapMs ?? clock?.bestMs ?? null) || "–"],
      ];
      cols.forEach(([label, value], i) => {
        const cx = right - 24 - i * 148 - (row ? 92 : 0);
        k.text(words.upper(label), cx, y + 30, { size: 14, face: "body", weight: 700, align: "right", color: tokenColor("slate"), max: 130 });
        k.digits(value, cx, y + 61, { size: 24, align: "right" });
      });
      if (row) {
        k.rect(right - 86, y, 86, CARD_H, tokenColor("chalk", 0.07));
        k.text(`P${mixed(s) ? classPlace(s, row) : row.position}`, right - 43, y + CARD_H / 2, { size: 40, align: "center", max: 76 });
      }
    });
}

function title(s: Scene, lt: LowerThird, foot: number): void {
  const { k, event, words } = s;
  const open = reveal(lt.inS, lt.leftS, 0, 0.75);
  const later = reveal(lt.inS, lt.leftS, 0.35, 0.6);
  const h = 150;
  const x = LEFT;
  const w = k.W - LEFT * 2;
  const y = foot - h;
  const classes = [...new Map([...event.cars.values()].map((c) => [c.classId, c])).values()];
  k.within(x, y, w * open, h, () => {
    k.rect(x, y, w, h, k.across(x, w, [[0, plate.deep()], [0.6, plate.base()], [1, plate.deep()]]));
    classes.forEach((c, i) => k.rect(x + (w * i) / classes.length, y, w / classes.length, 6, c.classColor));
    k.at(later, () => {
      const tx = x + 40 + (1 - later) * 30;
      k.wordmark(tx, y + 38, 16);
      k.text(words.upper(event.venue), tx, y + 86, { size: 56, max: w - 700 });
      const facts = [event.totalLaps && event.timing.isRace ? words.laps(event.totalLaps) : null, `${(event.lengthM / 1000).toFixed(3)} km`].filter(Boolean).join("  ·  ");
      k.text(facts, tx + 2, y + 126, { size: 19, face: "body", weight: 600, color: tokenColor("fog"), max: w - 700 });
      // The classes on the grid, and how many of each
      let cx = x + w - 330;
      for (const c of [...classes].reverse()) {
        const n = [...event.cars.values()].filter((o) => o.classId === c.classId).length;
        const label = words.upper(c.className);
        const cw = Math.max(120, k.width(label, { size: 17, face: "body", weight: 800 }) + 30);
        cx -= cw + 14;
        k.rect(cx, y + 56, cw, 28, c.classColor);
        k.text(label, cx + cw / 2, y + 70, { size: 17, face: "body", weight: 800, align: "center", color: inkOn(c.classColor) });
        k.digits(String(n), cx + cw / 2, y + 106, { size: 26, weight: 700, align: "center" });
      }
    });
    strokeMap(s, x + w - 290, y + 24, 250, h - 44, outCubic((lt.inS - 0.4) / 1.5), [
      { width: 7, color: tokenColor("void", 0.9) },
      { width: 3.5, color: tokenColor("chalk") },
    ]);
  });
}

function battle(s: Scene, lt: Extract<LowerThird, { kind: "battle" }>, x: number, y: number, w: number): void {
  const { k, words, board } = s;
  const rows = [lt.battle.ahead, lt.battle.behind].map((id) => board?.rows.find((r) => r.id === id) ?? null);
  if (!rows[0] || !rows[1]) return;
  const pair = rows[0].position < rows[1].position ? [rows[0], rows[1]] : [rows[1], rows[0]];
  const open = reveal(lt.inS, lt.leftS, 0, 0.6);
  const later = reveal(lt.inS, lt.leftS, 0.24);
  const w1 = Math.min(820, w);
  const chartW = 250;
  k.within(x, y - 30, w1, 30 * later, () => {
    k.rect(x, y - 30, w1, 30, plate.deep());
    k.rect(x, y - 30, 6, 30, tokenColor("volt"));
    k.text(words.upper(words.battleFor(pair[0].position)), x + 20, y - 15, { size: 17, max: w1 - 40 });
  });
  k.within(x, y, w1 * open, CARD_H, () => {
    k.rect(x, y, w1, CARD_H, plate.base());
    pair.forEach((row, i) => {
      const car = carOf(s, row.id);
      if (!car) return;
      const ry = y + i * (CARD_H / 2);
      const h = CARD_H / 2;
      k.rect(x, ry, w1 - chartW, h, i === 0 ? plate.deep() : plate.base());
      k.text(String(row.position), x + 26, ry + h / 2, { size: 22, face: "mono", weight: 700, align: "center" });
      k.rect(x + 52, ry, 64, h, car.classColor);
      k.text(numberOf(car), x + 84, ry + h / 2, { size: 27, align: "center", color: inkOn(car.classColor), max: 54 });
      k.rect(x + 116, ry, 6, h, markOf(car.color));
      k.text(titleOf(car, words), x + 140, ry + h / 2, { size: 27, color: car.isPlayer ? tokenColor("volt") : tokenColor("chalk"), max: w1 - chartW - 160 });
    });
    k.rect(x, y + CARD_H / 2 - 0.5, w1 - chartW, 1, tokenColor("chalk", 0.14));
    // The gap over the last while
    const gx = x + w1 - chartW;
    k.rect(gx, y, chartW, CARD_H, tokenColor("chalk", 0.95));
    const gap = s.event.timing.gapBetween(pair[0].id, pair[1].id, s.now.tS) ?? pair[1].intervalS ?? 0;
    const trace = gapTrace(s, pair[0].id, pair[1].id, 18);
    const { g } = k;
    const most = Math.max(0.6, ...trace);
    if (trace.length > 2) {
      const px = (i: number) => gx + chartW - 8 - ((chartW - 16) * (trace.length - 1 - i)) / 36;
      const py = (v: number) => y + CARD_H - 4 - (v / most) * 38;
      g.beginPath();
      trace.forEach((v, i) => (i === 0 ? g.moveTo(px(i), py(v)) : g.lineTo(px(i), py(v))));
      g.lineWidth = 3;
      g.lineJoin = "round";
      g.strokeStyle = tokenColor("void", 0.8);
      g.stroke();
    }
    k.text(words.upper(words.gap), gx + 16, y + 26, { size: 15, face: "body", weight: 800, color: tokenColor("dim"), max: 90 });
    k.digits(gap.toFixed(2), gx + chartW - 16, y + 27, { size: 34, weight: 700, align: "right", color: tokenColor("void") });
  });
}

/** The followed car's readings as a block: revs along the top, speed and gear, the pedals under them */
export function gauge(s: Scene): void {
  const { k, now, words } = s;
  const v = now.gauge;
  const car = carOf(s, now.focusId);
  if (!v || !car) return;
  const w = 348;
  const h = 128;
  const x = k.W - LEFT - w;
  const y = k.H - now.bottom - 58 - h;
  k.at(s.gaugeIn, () => {
    k.rect(x, y, w, h, tokenColor("void", 0.88));
    k.rect(x, y, 70, 34, car.classColor);
    k.text(numberOf(car), x + 35, y + 17, { size: 22, align: "center", color: inkOn(car.classColor), max: 60 });
    k.rect(x + 70, y, 5, 34, markOf(car.color));
    k.rect(x + 75, y, w - 75, 34, plate.raised());
    k.text(titleOf(car, words), x + 88, y + 17, { size: 19, max: w - 104 });
    const lit = v.revs === null ? 0 : clamp01((v.revs - 0.3) / 0.7) * 20;
    for (let i = 0; i < 20; i++) {
      const cx = x + 12 + i * ((w - 24) / 20);
      const on = clamp01(lit - i);
      k.rect(cx, y + 42, (w - 24) / 20 - 3, 9, tokenColor("chalk", 0.13));
      if (on > 0) k.rect(cx, y + 42, (w - 24) / 20 - 3, 9, tokenColor(i >= 17 ? "hot" : i >= 12 ? "caution" : "gain", on));
    }
    k.digits(String(Math.round(v.speed)), x + 118, y + 77, { size: 42, weight: 700, align: "right" });
    k.text(v.unit, x + 126, y + 86, { size: 14, face: "body", weight: 600, color: tokenColor("slate") });
    if (v.gear !== null) k.text(v.gear, x + 200, y + 77, { size: 44, align: "center", color: tokenColor("volt"), italic: false });
    const bar = (by: number, value: number, color: string) => {
      const bx = x + 236;
      const bw = w - 236 - 12;
      k.rect(bx, by, bw, 12, tokenColor("chalk", 0.13));
      k.rect(bx, by, bw * clamp01(value), 12, color);
    };
    bar(y + 62, v.throttle, tokenColor("throttle"));
    bar(y + 80, v.brake, tokenColor("brake"));
    const row = s.board?.rows.find((r) => r.id === now.focusId);
    const last = lapTime(row?.lastLapMs ?? s.event.timing.lapClock(now.focusId, now.tS)?.lastMs ?? null);
    k.rect(x, y + h - 24, w, 24, tokenColor("chalk", 0.06));
    k.text(words.upper(words.last), x + 12, y + h - 12, { size: 13, face: "body", weight: 700, color: tokenColor("slate"), max: 80 });
    k.digits(last || "–", x + w - 12, y + h - 12, { size: 16, align: "right", color: tokenColor("fog") });
  });
}
