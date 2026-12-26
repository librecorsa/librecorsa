/**
 * The Grand Prix look, for single-seaters: a narrow running order down the left with the lap count over it, a driver's
 * card and the fights along the bottom, and the followed car's speed, gear and pedals in a dial on the right.
 */
import { tokenColor } from "@/components/ui/token-color";
import { gapMode, rowsAround, type LowerThird } from "@/lib/broadcast/programme";
import { clamp01, fade, inkOn, lerp, markOf, outCubic, outQuint, plate, reveal, shade, type Kit } from "./kit";
import { carOf, clockText, gapTrace, lapTime, raceClock, raceLap, rowNote, strokeMap, type Scene } from "./scene";

const LEFT = 52;
const TOP = 46;
const W = 296;
const HEAD_H = 50;
const LAP_H = 46;
const GAP = 3;

export function tower(s: Scene): void {
  const { k, board, words, now } = s;
  if (!board || s.timingIn <= 0) return;
  const { lap, total, final, over } = raceLap(s);
  const { g } = k;
  g.save();
  g.translate(-(1 - s.timingIn) * (W + LEFT + 20), 0);

  // The name on the door, and the lap
  k.rect(LEFT, TOP, W, HEAD_H, plate.deep());
  k.rect(LEFT, TOP, 6, HEAD_H, tokenColor("volt"));
  k.wordmark(LEFT + 24, TOP + HEAD_H / 2, 21);
  const lapY = TOP + HEAD_H + GAP;
  if (over) {
    k.rect(LEFT, lapY, W, LAP_H, tokenColor("chalk"));
    k.chequers(LEFT, lapY, 92, LAP_H, LAP_H / 4);
    k.text(words.upper(words.finished), LEFT + 108, lapY + LAP_H / 2, { size: 24, color: tokenColor("void"), max: W - 122 });
  } else {
    k.rect(LEFT, lapY, W, LAP_H, final ? tokenColor("chalk") : plate.base());
    const ink = final ? tokenColor("void") : tokenColor("chalk");
    if (final) k.text(words.upper(words.finalLap), LEFT + 20, lapY + LAP_H / 2, { size: 24, color: ink, max: 160 });
    else k.text(words.upper(words.lap), LEFT + 20, lapY + LAP_H / 2, { size: 20, color: tokenColor("slate"), max: 100 });
    const tail = total ? k.text(`/${total}`, LEFT + W - 18, lapY + LAP_H / 2 + 2, { size: 22, align: "right", color: final ? tokenColor("dim") : tokenColor("slate") }) : 0;
    k.text(String(lap), LEFT + W - 20 - tail, lapY + LAP_H / 2, { size: 32, align: "right", color: ink });
    // How much of the race is run, along the plate's foot
    if (total) {
      const done = clamp01(s.event.timing.isRace ? raceDone(s, total) : 0);
      k.rect(LEFT, lapY + LAP_H - 3, W * done, 3, tokenColor("volt"));
    }
  }

  // The order
  const top = lapY + LAP_H + GAP;
  const room = k.H - top - now.bottom - 24;
  const count = board.rows.length;
  const rowH = Math.min(38, Math.max(31, room / Math.max(1, count)));
  const focus = board.rows.findIndex((r) => r.id === now.focusId);
  const shown = rowsAround(count, Math.max(3, Math.floor(room / rowH)), focus);
  const slotOf = new Map(shown.map((i, at) => [i, at]));
  const whole = shown.length === count;
  const { mode, sinceS } = gapMode(now.tS);
  const turn = outCubic(sinceS / 0.45);
  const order = shown.map((i) => board.rows[i]).sort((a, b) => Number(a.id === now.focusId) - Number(b.id === now.focusId) || Math.abs(s.slot(a) - a.position + 1) - Math.abs(s.slot(b) - b.position + 1));
  g.save();
  g.beginPath();
  g.rect(LEFT - 4, top, W + 60, shown.length * rowH + 2);
  g.clip();
  for (const row of order) {
    const car = carOf(s, row.id);
    if (!car) continue;
    const at = whole ? s.slot(row) : slotOf.get(row.position - 1)!;
    // The plates open one after another, from the top
    const open = outQuint((s.timingIn - 0.4 - row.position * 0.012) / 0.45);
    const y = top + at * rowH;
    const cy = y + rowH / 2;
    const mine = row.id === now.focusId;
    const h = rowH;
    k.at(open * (row.out ? 0.5 : 1), () => {
      if (mine) {
        k.slab(LEFT, y, W + 16, h, k.across(LEFT, W, [[0, tokenColor("chalk")], [1, tokenColor("fog")]]), 0, 1);
        k.rect(LEFT, y, 44, h, tokenColor("volt"));
      } else {
        k.rect(LEFT, y, W, h, k.across(LEFT, W, [[0, plate.deep()], [0.55, plate.base()], [1, tokenColor("carbon", 0.72)]]));
        // A place won or lost shows behind the number while it is news
        if (row.moved !== 0) k.rect(LEFT, y, 44, h, tokenColor(row.moved > 0 ? "gain" : "loss", 0.3));
        k.rect(LEFT, y + h - 1, W, 1, plate.hair());
      }
      const ink = mine ? tokenColor("void") : tokenColor("chalk");
      k.text(row.out ? "–" : String(row.position), LEFT + 22, cy - 1, { size: 21, align: "center", color: ink, italic: false });
      k.slab(LEFT + 50, y + h * 0.18, 9, h * 0.64, mine ? shade(car.color, 0.22) : markOf(car.color));
      const codeW = k.text(car.code, LEFT + 70, cy - 1, { size: 23, color: ink, max: 92 });
      let mark = LEFT + 70 + codeW + 16;
      if (row.moved !== 0) {
        k.arrow(mark, cy - 1, 11, row.moved > 0, tokenColor(row.moved > 0 ? "gain" : "loss"));
        mark += 20;
      }
      if (board.fastest?.id === row.id) {
        k.rect(mark - 7, cy - 11, 20, 20, tokenColor("best"));
        k.stopwatch(mark + 3, cy, 7, tokenColor("chalk"));
      }
      const note = rowNote(row, mode, words);
      const right = LEFT + W - 14;
      if (note.kind === "tag") {
        const w = k.width(note.text, { size: 15, face: "body", weight: 700 }) + 16;
        k.rect(right - w + 4, cy - 11, w, 20, row.out ? tokenColor("dim", 0.55) : tokenColor("chalk", mine ? 0 : 0.92));
        k.text(note.text, right + 4 - w / 2, cy - 1, { size: 15, face: "body", weight: 700, align: "center", color: row.out ? tokenColor("chalk") : tokenColor("void") });
      } else {
        k.at(turn, () => {
          if (note.kind === "word") k.text(note.text, right, cy - 1, { size: 14, face: "body", weight: 600, align: "right", color: mine ? tokenColor("titanium") : tokenColor("slate"), max: 92 });
          else k.digits(note.text, right, cy - 1 + (1 - turn) * 8, { size: 19, weight: 600, align: "right", color: mine ? tokenColor("void") : tokenColor("fog") });
        });
      }
    });
  }
  g.restore();
  g.restore();
}

/** The race run so far: the leader's laps and the part of this one (0..1) */
function raceDone(s: Scene, total: number): number {
  const lead = s.board?.rows[0];
  if (!lead) return 0;
  const clock = s.event.timing.lapClock(lead.id, s.now.tS);
  const best = s.event.timing.fastestLaps.at(-1)?.ms ?? null;
  const part = clock?.currentMs != null && best ? Math.min(0.99, clock.currentMs / best) : 0;
  return (Math.max(0, lead.lap - 1) + part) / total;
}

const CARD_W = 700;
const CARD_H = 104;

/** The colour field a driver's graphics open with: their colour, leaning stripes, and what goes on it */
function colourField(k: Kit, x: number, y: number, w: number, h: number, color: string, open: number): void {
  k.within(x, y, w * open, h, () => {
    k.rect(x, y, w, h, k.across(x, w, [[0, color], [1, shade(color, 0.45)]]));
    k.stripes(x, y, w, h, fade("#000000", 0.14), 18, 7); // ui-allow: hex-in-style shade over a car's own colour
  }, 1, 1);
}

export function lowerThird(s: Scene, lt: LowerThird): void {
  const { k, words, event } = s;
  const foot = k.H - s.now.bottom - 62;
  const mid = (LEFT + W + (k.W - 330)) / 2;
  const x = Math.round(mid - CARD_W / 2);
  const y = foot - CARD_H;
  const open = reveal(lt.inS, lt.leftS);
  const words2 = reveal(lt.inS, lt.leftS, 0.22);
  if (open <= 0) return;

  if (lt.kind === "title") {
    title(s, lt, foot);
    return;
  }
  if (lt.kind === "battle") {
    battle(s, lt, mid, foot);
    return;
  }
  const car = carOf(s, lt.id);
  if (!car) return;
  const row = s.board?.rows.find((r) => r.id === lt.id) ?? null;
  const field = 118;

  // The plate runs out from behind the colour field
  k.within(x + field - 30, y, (CARD_W - field + 30) * open, CARD_H, () => {
    k.slab(x + field - 30, y, CARD_W - field + 30, CARD_H, k.across(x, CARD_W, [[0, plate.deep()], [0.7, plate.base()], [1, tokenColor("carbon", 0.82)]]), 1, 1);
  });
  colourField(k, x, y, field, CARD_H, car.color, outQuint(lt.inS / 0.35) * outCubic(lt.leftS / 0.3));
  const ink = inkOn(car.color);
  k.at(words2, () => {
    const big = car.number !== null ? String(car.number) : row ? `P${row.position}` : car.code;
    k.text(big, x + field / 2, y + CARD_H / 2, { size: 54, align: "center", color: ink, max: field - 34 });
    const tx = x + field + 22 + (1 - words2) * 26;
    k.text(car.first || car.className, tx + 10, y + 27, { size: 19, face: "body", weight: 500, color: tokenColor("fog"), max: 330 });
    k.text(words.upper(car.last), tx, y + 65, { size: 48, color: car.isPlayer ? tokenColor("volt") : tokenColor("chalk"), max: 372 });
  });

  // The right of the card: what it is about
  const right = x + CARD_W - 34;
  const strip = (label: string, value: string, color: string, valueInk: string) => {
    const w = 196;
    const sx = x + CARD_W - w - 4;
    k.within(sx, y, w * reveal(lt.inS, lt.leftS, 0.3, 0.45), CARD_H, () => {
      k.slab(sx, y, w, CARD_H, color, 1, 1);
      k.text(label, sx + w / 2 + 4, y + 30, { size: 17, face: "body", weight: 700, align: "center", color: valueInk, max: w - 46 });
      k.digits(value, sx + w / 2, y + 66, { size: 32, weight: 700, align: "center", color: valueInk });
    });
  };
  if (lt.kind === "fastest") strip(words.upper(words.fastestLap), lapTime(lt.ms), tokenColor("best"), tokenColor("chalk"));
  else if (lt.kind === "pit") strip(words.upper(words.pitLane), lt.sinceS.toFixed(1), tokenColor("chalk"), tokenColor("void"));
  else if (lt.kind === "winner") {
    const w = 210;
    const sx = x + CARD_W - w - 4;
    k.within(sx, y, w * reveal(lt.inS, lt.leftS, 0.3, 0.45), CARD_H, () => {
      k.slab(sx, y, w, CARD_H, tokenColor("volt"), 1, 1);
      k.chequers(sx, y + CARD_H - 22, w, 22, 11, tokenColor("void"), tokenColor("volt"));
      k.text(words.upper(words.winner), sx + w / 2 + 4, y + 30, { size: 30, align: "center", color: tokenColor("void"), max: w - 44 });
      k.text(clockText(raceClock(s)), sx + w / 2, y + 62, { size: 22, face: "mono", align: "center", color: tokenColor("void") });
    });
  } else if (lt.kind === "driver") {
    k.at(words2, () => {
      if (row && car.number !== null) k.text(`P${row.position}`, right, y + 42, { size: 44, align: "right", color: tokenColor("chalk") });
      else k.text(car.car, right, y + 32, { size: 19, face: "body", align: "right", color: tokenColor("slate"), max: 170 });
      const best = row?.bestLapMs ?? event.timing.lapClock(car.id, s.now.tS)?.bestMs ?? null;
      if (best !== null) {
        const w = k.digits(lapTime(best), right - 8, y + 80, { size: 19, align: "right", color: tokenColor("fog") });
        k.text(words.upper(words.best), right - 18 - w, y + 80, { size: 14, face: "body", align: "right", color: tokenColor("slate"), max: 80 });
      }
    });
  }
}

function title(s: Scene, lt: LowerThird, foot: number): void {
  const { k, event, words } = s;
  const open = reveal(lt.inS, lt.leftS, 0, 0.7);
  const later = reveal(lt.inS, lt.leftS, 0.3, 0.6);
  const h = 168;
  const w = 980;
  const x = (k.W - w) / 2;
  const y = foot - h;
  k.within(x, y, w * open, h, () => {
    k.slab(x, y, w, h, k.across(x, w, [[0, plate.deep()], [1, plate.base()]]), 1, 1);
    k.stripes(x + w - 420, y, 420, h, tokenColor("chalk", 0.025), 22, 9);
  });
  k.within(x - 6, y, 26 * outQuint(lt.inS / 0.4) * outCubic(lt.leftS / 0.3), h, () => k.slab(x - 6, y, 46, h, tokenColor("volt"), 1, 1));
  k.at(later, () => {
    const slide = (1 - later) * 40;
    k.wordmark(x + 74 + slide, y + 38, 17);
    k.text(words.upper(event.venue), x + 58 + slide, y + 88, { size: 60, max: w - 390 });
    const line = [words.upper(event.timing.isRace ? words.race : words.practice), event.totalLaps && event.timing.isRace ? words.laps(event.totalLaps) : null, `${(event.lengthM / 1000).toFixed(3)} km`].filter(Boolean).join("  ·  ");
    k.text(line, x + 46 + slide, y + 138, { size: 21, face: "body", weight: 600, color: tokenColor("fog"), max: w - 390 });
  });
  k.at(outCubic(lt.leftS / 0.4), () =>
    strokeMap(s, x + w - 292, y + 22, 236, h - 44, outCubic((lt.inS - 0.35) / 1.5), [
      { width: 7, color: tokenColor("void", 0.9) },
      { width: 3.5, color: tokenColor("volt") },
    ])
  );
}

const TRACE_S = 18;

function battle(s: Scene, lt: Extract<LowerThird, { kind: "battle" }>, mid: number, foot: number): void {
  const { k, words, board } = s;
  // Who is ahead now: a pass turns the graphic round
  const rows = [lt.battle.ahead, lt.battle.behind].map((id) => board?.rows.find((r) => r.id === id) ?? null);
  if (!rows[0] || !rows[1]) return;
  const [ahead, behind] = rows[0].position < rows[1].position ? [rows[0], rows[1]] : [rows[1], rows[0]];
  const cars = [carOf(s, ahead.id), carOf(s, behind.id)];
  if (!cars[0] || !cars[1]) return;
  const w = 720;
  const h = 78;
  const x = Math.round(mid - w / 2);
  const y = foot - h;
  const open = reveal(lt.inS, lt.leftS);
  const later = reveal(lt.inS, lt.leftS, 0.2);

  // What they fight for, on a tab over the plate
  const label = words.upper(words.battleFor(ahead.position));
  const tabW = k.width(label, { size: 18 }) + 44;
  k.within(mid - tabW / 2, y - 32, tabW, 33, () => {
    const up = (1 - later) * 34;
    k.slab(mid - tabW / 2, y - 32 + up, tabW, 32, tokenColor("volt"), 1, -1);
    k.text(label, mid, y - 16 + up, { size: 18, align: "center", color: tokenColor("void") });
  });

  // The two halves close in on the gap between them
  const gapW = 176;
  const side = (w - gapW) / 2;
  for (const [i, car] of ([cars[0], cars[1]] as const).entries()) {
    const sx = i === 0 ? x + (1 - open) * side : x + side + gapW;
    k.within(i === 0 ? sx : sx, y, side * open, h, () => {
      const px = i === 0 ? x : x + side + gapW;
      k.rect(px - 20, y, side + 40, h, i === 0 ? k.across(px, side, [[0, plate.base()], [1, plate.deep()]]) : k.across(px, side, [[0, plate.deep()], [1, plate.base()]]));
      const row = i === 0 ? ahead : behind;
      const markX = i === 0 ? px : px + side - 10;
      k.rect(markX, y, 10, h, markOf(car!.color));
      const align = i === 0 ? "left" : "right";
      const tx = i === 0 ? px + 28 : px + side - 28;
      k.at(later, () => {
        const pw = k.text(String(row.position), tx, y + h / 2, { size: 40, align, color: tokenColor("slate"), italic: true });
        const nx = i === 0 ? tx + pw + 18 : tx - pw - 18;
        k.text(words.upper(car!.last), nx, y + h / 2, { size: 32, align, color: car!.isPlayer ? tokenColor("volt") : tokenColor("chalk"), max: side - pw - 70 });
      });
    });
  }

  // The gap, and how it has gone lately
  const gx = x + side;
  k.at(open, () => {
    k.rect(gx, y - 6, gapW, h + 12, tokenColor("chalk"));
    const gap = s.event.timing.gapBetween(ahead.id, behind.id, s.now.tS) ?? behind.intervalS ?? 0;
    const trace = gapTrace(s, ahead.id, behind.id, TRACE_S);
    k.digits(gap.toFixed(2), gx + gapW / 2, y + 26, { size: 36, weight: 700, align: "center", color: tokenColor("void") });
    const most = Math.max(0.6, ...trace);
    const { g } = k;
    const base = y + h;
    const tall = 26;
    if (trace.length > 2) {
      const px = (i: number) => gx + 10 + ((gapW - 20) * (i + (Math.ceil(TRACE_S / 0.5) + 1 - trace.length))) / Math.ceil(TRACE_S / 0.5);
      const py = (v: number) => base - (v / most) * tall;
      g.beginPath();
      g.moveTo(px(0), base + 2);
      trace.forEach((v, i) => g.lineTo(px(i), py(v)));
      g.lineTo(px(trace.length - 1), base + 2);
      g.closePath();
      g.fillStyle = tokenColor("void", 0.16);
      g.fill();
      g.beginPath();
      trace.forEach((v, i) => (i === 0 ? g.moveTo(px(i), py(v)) : g.lineTo(px(i), py(v))));
      g.lineWidth = 2.5;
      g.lineJoin = "round";
      g.strokeStyle = tokenColor("void");
      g.stroke();
    }
  });
}

/** The followed car's dial: revs round the rim, pedals inside it, speed and gear in the middle */
export function gauge(s: Scene): void {
  const { k, now, words } = s;
  const v = now.gauge;
  const car = carOf(s, now.focusId);
  if (!v || !car) return;
  const { g } = k;
  const r = 104;
  const cx = k.W - 60 - r;
  const cy = k.H - now.bottom - 66 - r;
  k.at(s.gaugeIn, () => {
    g.beginPath();
    g.arc(cx, cy, r + 10, 0, Math.PI * 2);
    const glow = g.createRadialGradient(cx, cy, r * 0.2, cx, cy, r + 10);
    glow.addColorStop(0, tokenColor("void", 0.92));
    glow.addColorStop(0.82, tokenColor("void", 0.84));
    glow.addColorStop(1, tokenColor("void", 0.6));
    g.fillStyle = glow;
    g.fill();

    // The rim: 28 cells over 252 degrees, the last ones hot
    const from = Math.PI * 0.8;
    const sweep = Math.PI * 1.4;
    const cells = 28;
    const lit = v.revs === null ? 0 : clamp01((v.revs - 0.25) / 0.75) * cells;
    for (let i = 0; i < cells; i++) {
      const a0 = from + (sweep * i) / cells + 0.012;
      const a1 = from + (sweep * (i + 1)) / cells - 0.012;
      g.beginPath();
      g.arc(cx, cy, r, a0, a1);
      g.lineWidth = 10;
      g.lineCap = "butt";
      const on = clamp01(lit - i);
      g.strokeStyle = tokenColor("chalk", 0.12);
      g.stroke();
      if (on > 0) {
        g.strokeStyle = i >= cells - 5 ? tokenColor("hot", on) : tokenColor("chalk", on * lerp(0.55, 1, i / cells));
        g.stroke();
      }
    }
    // The pedals: throttle climbs the right side, brake the left
    const pedal = (value: number, a: number, dir: 1 | -1, color: string) => {
      const span = Math.PI * 0.62;
      g.lineWidth = 9;
      g.lineCap = "butt";
      g.strokeStyle = tokenColor("chalk", 0.1);
      g.beginPath();
      g.arc(cx, cy, r - 17, a, a + dir * span, dir < 0);
      g.stroke();
      if (value > 0.01) {
        g.strokeStyle = color;
        g.beginPath();
        g.arc(cx, cy, r - 17, a, a + dir * span * clamp01(value), dir < 0);
        g.stroke();
      }
    };
    pedal(v.throttle, Math.PI * 0.21, -1, tokenColor("throttle"));
    pedal(v.brake, Math.PI * 0.79, 1, tokenColor("brake"));

    k.digits(String(Math.round(v.speed)), cx, cy - 20, { size: 50, weight: 700, align: "center" });
    k.text(v.unit, cx, cy + 14, { size: 15, face: "body", weight: 600, align: "center", color: tokenColor("slate") });
    if (v.gear !== null) k.text(v.gear, cx, cy + 56, { size: 44, align: "center", color: tokenColor("volt"), italic: false });

    // Whose it is, on a tab under the dial
    const label = words.upper(car.last);
    const w = Math.min(230, k.width(label, { size: 21 }) + 58);
    const ty = cy + r - 8;
    k.slab(cx - w / 2, ty, w, 34, plate.raised(), 1, 1);
    k.slab(cx - w / 2 - 2, ty, 18, 34, markOf(car.color), 1, 1);
    k.text(label, cx + 8, ty + 17, { size: 21, align: "center", max: w - 46 });
  });
  lapTag(s, cx + r + 10, cy - r - 30);
}

/** The followed car's lap as it crosses the line, over the dial; right-aligned on `right` */
export function lapTag(s: Scene, right: number, foot: number): void {
  const { k, now, words } = s;
  const lap = s.event.timing.lapClock(now.focusId, now.tS);
  if (!lap || lap.lastAtS === null || lap.lastMs === null) return;
  const inS = now.tS - lap.lastAtS;
  if (inS > 6) return;
  const open = reveal(inS, 6 - inS);
  const w = 236;
  const h = 62;
  const x = right - w;
  const y = foot - h;
  const best = lap.bestMs !== null && lap.lastMs <= lap.bestMs + 0.5;
  const overall = s.board?.fastest?.id === now.focusId && Math.abs((s.board.fastest.ms ?? 0) - lap.lastMs) < 0.5;
  k.within(x, y, w * open, h, () => {
    k.rect(x, y, w, h, plate.deep());
    k.rect(x, y, 6, h, tokenColor(overall ? "best" : best ? "gain" : "caution"));
    k.text(s.event.oneWay ? words.upper(words.finished) : `${words.upper(words.lap)} ${lap.lastLap}`, x + 22, y + 17, { size: 15, face: "body", weight: 700, color: tokenColor("slate") });
    if (best) k.text(words.upper(words.best), x + w - 14, y + 17, { size: 14, face: "body", weight: 700, align: "right", color: tokenColor(overall ? "best-ink" : "gain") });
    k.digits(lapTime(lap.lastMs), x + 22, y + 42, { size: 27, weight: 700 });
  });
}

/** Outside a race: the followed car's running lap, where the order would be */
export function lapTimer(s: Scene): void {
  const { k, now, words, event } = s;
  if (event.timing.isRace || s.timingIn <= 0) return;
  const lap = event.timing.lapClock(now.focusId, now.tS);
  const car = carOf(s, now.focusId);
  if (!car) return;
  const { g } = k;
  g.save();
  g.translate(-(1 - s.timingIn) * (W + LEFT + 20), 0);
  k.rect(LEFT, TOP, W, HEAD_H, plate.deep());
  k.rect(LEFT, TOP, 6, HEAD_H, tokenColor("volt"));
  k.wordmark(LEFT + 24, TOP + HEAD_H / 2, 21);
  const y = TOP + HEAD_H + GAP;
  k.rect(LEFT, y, W, 82, plate.base());
  k.rect(LEFT, y, 6, 82, markOf(car.color));
  k.text(words.upper(car.last), LEFT + 24, y + 22, { size: 21, max: 160 });
  if (lap && lap.lap > 0 && !event.oneWay) k.text(`${words.upper(words.lap)} ${lap.lap}`, LEFT + W - 16, y + 22, { size: 15, face: "body", weight: 700, align: "right", color: tokenColor("slate") });
  const running = lap?.currentMs ?? null;
  k.digits(running === null ? "–:––.–" : lapTime(running).slice(0, -2), LEFT + 24, y + 56, { size: 36, weight: 700, color: running === null ? tokenColor("dim") : tokenColor("chalk") });
  const rows: [string, number | null, "fog" | "best-ink"][] = [
    [words.last, lap?.lastMs ?? null, "fog"],
    [words.best, lap?.bestMs ?? null, "best-ink"],
  ];
  rows.forEach(([label, ms, color], i) => {
    const ry = y + 82 + GAP + i * 36;
    k.rect(LEFT, ry, W, 34, plate.soft());
    k.text(words.upper(label), LEFT + 24, ry + 17, { size: 15, face: "body", weight: 700, color: tokenColor("slate"), max: 110 });
    k.digits(ms === null ? "–:––.–––" : lapTime(ms), LEFT + W - 16, ry + 17, { size: 20, align: "right", color: ms === null ? tokenColor("dim") : tokenColor(color) });
  });
  g.restore();
}
