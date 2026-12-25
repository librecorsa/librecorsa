/**
 * The Sprint look, for GT, stock, classic and road cars: the order in a strip along the top that turns its pages, and
 * cards that open from the middle of the picture's foot.
 */
import { tokenColor } from "@/components/ui/token-color";
import { gapMode, type LowerThird } from "@/lib/broadcast/programme";
import type { TimingRow } from "@/lib/broadcast/replay-timing";
import { clamp01, inkOn, isStill, markOf, outCubic, outQuint, plate, reveal, SLANT, type Kit } from "./kit";
import { carOf, clockText, gapTrace, lapTime, raceClock, raceLap, rowNote, strokeMap, type Scene } from "./scene";

const LEFT = 48;
const TOP = 40;
const H = 56;
const CELL_W = 178;
/** The strip shows a page this long (s) */
const PAGE_S = 9;

export function tower(s: Scene): void {
  const { k, board, words, now } = s;
  if (!board || s.timingIn <= 0) return;
  const { g } = k;
  const { lap, total, final, over } = raceLap(s);
  g.save();
  g.translate(0, -(1 - s.timingIn) * (TOP + H + 20));
  const w = k.W - LEFT * 2;
  k.slab(LEFT, TOP, w, H, plate.deep(), 1, 1);

  // The name and the lap, at the left end
  const brand = 240;
  k.slab(LEFT, TOP, brand, H, tokenColor("volt"), 1, 1);
  k.wordmark(LEFT + 24, TOP + H / 2, 17, tokenColor("void"), tokenColor("void"));
  const lapW = 158;
  const lx = LEFT + brand - 10;
  k.slab(lx, TOP, lapW, H, over || final ? tokenColor("chalk") : plate.raised(), 1, 1);
  if (over) k.within(lx, TOP, lapW, H, () => k.chequers(lx, TOP, lapW, H, H / 4), 1, 1);
  else if (final) k.text(words.upper(words.finalLap), lx + lapW / 2, TOP + H / 2, { size: 22, align: "center", color: tokenColor("void"), max: lapW - 34 });
  else {
    k.text(words.upper(words.lap), lx + 26, TOP + H / 2, { size: 16, face: "body", weight: 700, color: tokenColor("slate"), max: 50 });
    const tail = total ? k.text(`/${total}`, lx + lapW - 20, TOP + H / 2 + 2, { size: 19, align: "right", color: tokenColor("slate") }) : 0;
    k.text(String(lap), lx + lapW - 22 - tail, TOP + H / 2, { size: 30, align: "right" });
  }

  // The leader stays at the left end and the rest of the field turns in pages after it, with the followed car on every one
  const from = lx + lapW + 2;
  const room = LEFT + w - 14 - from;
  const per = Math.max(2, Math.floor(room / CELL_W));
  const cell = room / per;
  const { mode, sinceS } = gapMode(now.tS);
  const turn = outCubic(sinceS / 0.4);
  const [first, ...others] = board.rows;
  const slots = per - 1;
  const followed = slots > 1 && others.length > slots ? others.find((r) => r.id === now.focusId) : undefined;
  const rest = followed ? others.filter((r) => r !== followed) : others;
  const turning = slots - (followed ? 1 : 0);
  const pages = Math.max(1, Math.ceil(rest.length / turning));
  const turnOf = Math.floor(now.tS / PAGE_S);
  const pageAt = (n: number) => {
    const from = (((n % pages) + pages) % pages) * turning;
    const rows = rest.slice(from, from + turning);
    return followed ? [...rows, followed].sort((a, b) => a.position - b.position) : rows;
  };
  const page = ((turnOf % pages) + pages) % pages;
  drawCell(s, first, from, cell, mode, turn);
  k.within(from + cell, TOP, slots * cell, H, () => {
    const leaving = pages > 1 ? pageAt(turnOf - 1) : [];
    const coming = pageAt(turnOf);
    for (let i = 0; i < slots; i++) {
      // (a car in the same place on both pages stays put)
      const turns = pages > 1 && !isStill() && leaving[i]?.id !== coming[i]?.id;
      const up = turns ? outQuint((now.tS - turnOf * PAGE_S - i * 0.035) / 0.55) : 1;
      const rows: [TimingRow | undefined, number][] = [
        [leaving[i], -up * H],
        [coming[i], (1 - up) * H],
      ];
      for (const [row, dy] of rows) {
        if (!row || Math.abs(dy) >= H) continue;
        g.save();
        g.translate(0, dy);
        drawCell(s, row, from + cell * (i + 1), cell, mode, turn);
        g.restore();
      }
    }
  });
  // Which page of the field this is
  if (pages > 1) {
    const span = slots * cell;
    k.rect(from + cell, TOP + H + 3, span, 3, tokenColor("void", 0.6));
    k.rect(from + cell + (span * page) / pages, TOP + H + 3, (span / pages) * clamp01((now.tS - turnOf * PAGE_S) / PAGE_S), 3, tokenColor("volt"));
  }
  g.restore();
}

function drawCell(s: Scene, row: TimingRow, x: number, w: number, mode: "interval" | "gap", turn: number): void {
  const { k, words, now, board } = s;
  const car = carOf(s, row.id);
  if (!car) return;
  const mine = row.id === now.focusId;
  const cy = TOP + H / 2;
  k.at(row.out ? 0.45 : 1, () => {
    if (mine) k.slab(x, TOP, w, H, tokenColor("chalk"), 1, 1);
    const ink = mine ? tokenColor("void") : tokenColor("chalk");
    k.slab(x + 2, TOP + H - 6, w - 4, 6, markOf(car.color), 1, 1);
    const px = x + 30;
    if (row.moved !== 0) k.arrow(px, cy + 17, 8, row.moved > 0, tokenColor(row.moved > 0 ? "gain" : "loss"));
    k.text(row.out ? "–" : String(row.position), px, cy - (row.moved !== 0 ? 6 : 2), { size: 28, align: "center", color: mine ? tokenColor("void") : tokenColor("slate") });
    const nw = k.text(car.code, x + 54, cy - 11, { size: 21, color: ink, max: w - 74 });
    if (board?.fastest?.id === row.id) {
      k.rect(x + 54 + nw + 8, cy - 20, 18, 18, tokenColor("best"));
      k.stopwatch(x + 54 + nw + 17, cy - 10, 6, tokenColor("chalk"));
    }
    const note = rowNote(row, mode, words);
    k.at(turn, () => {
      if (note.kind === "time") k.digits(note.text, x + 53, cy + 11, { size: 16, color: mine ? tokenColor("titanium") : tokenColor("fog") });
      else k.text(note.text, x + 53, cy + 11, { size: 13, face: "body", weight: 700, color: note.kind === "tag" && !row.out ? tokenColor("caution") : mine ? tokenColor("dim") : tokenColor("slate"), max: w - 72 });
    });
  });
}

/** Opens a card from its middle out */
function fromMiddle(k: Kit, cx: number, y: number, w: number, h: number, open: number, draw: () => void): void {
  const now = w * open;
  k.within(cx - now / 2, y, now, h, draw, 1, 1);
}

const CARD_H = 92;

export function lowerThird(s: Scene, lt: LowerThird): void {
  const { k, words, event } = s;
  const foot = k.H - s.now.bottom - 60;
  const cx = k.W / 2;
  const open = reveal(lt.inS, lt.leftS, 0, 0.6);
  const later = reveal(lt.inS, lt.leftS, 0.26);
  if (open <= 0) return;
  if (lt.kind === "title") {
    title(s, lt, cx, foot);
    return;
  }
  if (lt.kind === "battle") {
    battle(s, lt, cx, foot);
    return;
  }
  const car = carOf(s, lt.id);
  if (!car) return;
  const row = s.board?.rows.find((r) => r.id === lt.id) ?? null;
  const w = 760;
  const x = cx - w / 2;
  const y = foot - CARD_H - 34;
  const news = lt.kind === "winner" ? words.winner : lt.kind === "fastest" ? words.fastestLap : lt.kind === "pit" ? words.pitLane : null;
  const bar = lt.kind === "winner" ? tokenColor("volt") : lt.kind === "fastest" ? tokenColor("best") : lt.kind === "pit" ? tokenColor("chalk") : car.color;
  fromMiddle(k, cx, y, w, CARD_H, open, () => {
    k.rect(x, y, w, CARD_H, k.across(x, w, [[0, plate.base()], [0.5, plate.deep()], [1, plate.base()]]));
    k.stripes(x, y, w, CARD_H, tokenColor("chalk", 0.02), 26, 10);
    k.at(later, () => {
      const lead = row ? `P${row.position}` : car.number !== null ? String(car.number) : "";
      const lw = lead ? k.width(lead, { size: 50 }) + 30 : 0;
      const name = words.upper([car.first, car.last].filter(Boolean).join(" "));
      const nw = Math.min(w - lw - 110, k.width(name, { size: 46 }));
      const nx = cx - (lw + nw) / 2;
      if (lead) k.text(lead, nx, y + 38, { size: 50, color: tokenColor("slate") });
      k.text(name, nx + lw, y + 38, { size: 46, color: car.isPlayer ? tokenColor("volt") : tokenColor("chalk"), max: w - lw - 110 });
      const under = [car.number !== null ? `#${car.number}` : null, car.car].filter(Boolean).join("  ·  ");
      k.text(under, cx, y + 74, { size: 18, face: "body", weight: 500, align: "center", color: tokenColor("fog"), max: w - 130 });
    });
  });
  // The bar under it: the news, the best lap, or only the car's colour
  const best = news ? null : (row?.bestLapMs ?? event.timing.lapClock(car.id, s.now.tS)?.bestMs ?? null);
  const bh = news ? 40 : best !== null ? 30 : 7;
  // (alone, the colour is as wide as the card and leans on in line with its ends)
  const bw = news ? w - 60 : best !== null ? w - 180 : w - (CARD_H - bh) * SLANT;
  const bcx = news || best !== null ? cx - 8 : x - (bh + 2) * SLANT + bw / 2;
  fromMiddle(k, bcx, y + CARD_H + 2, bw, bh, reveal(lt.inS, lt.leftS, 0.18, 0.55), () => {
    const by = y + CARD_H + 2;
    k.rect(cx - w / 2, by, w, bh, bar);
    const ink = inkOn(bar);
    if (news) {
      const value = lt.kind === "fastest" ? lapTime(lt.ms) : lt.kind === "pit" ? lt.sinceS.toFixed(1) : clockText(raceClock(s));
      k.text(words.upper(news), cx - 14, by + bh / 2, { size: 24, align: "right", color: ink, max: 280 });
      k.digits(value, cx + 10, by + bh / 2, { size: 24, weight: 700, color: ink });
      if (lt.kind === "winner") k.chequers(cx - w / 2, by, 90, bh, 10, tokenColor("void"), tokenColor("volt"));
    } else if (best !== null) {
      k.text(words.upper(words.best), cx - 12, by + bh / 2, { size: 15, face: "body", weight: 800, align: "right", color: ink, max: 160 });
      k.digits(lapTime(best), cx + 8, by + bh / 2, { size: 18, weight: 700, color: ink });
    }
  });
}

function title(s: Scene, lt: LowerThird, cx: number, foot: number): void {
  const { k, event, words } = s;
  const open = reveal(lt.inS, lt.leftS, 0, 0.75);
  const later = reveal(lt.inS, lt.leftS, 0.32, 0.6);
  const w = 1060;
  const h = 196;
  const x = cx - w / 2;
  const y = foot - h;
  fromMiddle(k, cx, y, w, h, open, () => {
    k.rect(x, y, w, h, k.across(x, w, [[0, plate.base()], [0.5, plate.deep()], [1, plate.base()]]));
    k.stripes(x, y, w, h, tokenColor("chalk", 0.022), 30, 12);
    k.at(0.9 * outCubic(lt.leftS / 0.4), () =>
      strokeMap(s, x + 110, y + 20, w - 220, h - 40, outCubic((lt.inS - 0.35) / 1.8), [{ width: 5, color: tokenColor("volt", 0.24) }])
    );
    k.at(later, () => {
      k.wordmark(cx - 100, y + 38, 18);
      k.text(words.upper(event.venue), cx, y + 96, { size: 66, align: "center", max: w - 160 });
    });
    k.rect(x, y + h - 46, w, 46, tokenColor("volt"));
    k.at(later, () => {
      const line = [words.upper(event.timing.isRace ? words.race : words.practice), event.totalLaps && event.timing.isRace ? words.laps(event.totalLaps) : null, `${(event.lengthM / 1000).toFixed(3)} km`].filter(Boolean).join("   ·   ");
      k.text(line, cx, y + h - 23, { size: 22, face: "body", weight: 700, align: "center", color: tokenColor("void"), max: w - 120 });
    });
  });
}

function battle(s: Scene, lt: Extract<LowerThird, { kind: "battle" }>, cx: number, foot: number): void {
  const { k, words, board } = s;
  const rows = [lt.battle.ahead, lt.battle.behind].map((id) => board?.rows.find((r) => r.id === id) ?? null);
  if (!rows[0] || !rows[1]) return;
  const pair = rows[0].position < rows[1].position ? [rows[0], rows[1]] : [rows[1], rows[0]];
  const w = 860;
  const h = 64;
  const x = cx - w / 2;
  const y = foot - h - 34;
  const open = reveal(lt.inS, lt.leftS, 0, 0.6);
  const later = reveal(lt.inS, lt.leftS, 0.22);
  const label = words.upper(words.battleFor(pair[0].position));
  fromMiddle(k, cx, y, w, h, open, () => {
    pair.forEach((row, i) => {
      const car = carOf(s, row.id);
      if (!car) return;
      const sx = i === 0 ? x : cx;
      k.rect(sx, y, w / 2, h, plate.deep());
      k.rect(i === 0 ? x : x + w - 34, y, 34, h, markOf(car.color));
      k.at(later, () => {
        const align = i === 0 ? "left" : "right";
        const tx = i === 0 ? x + 54 : x + w - 54;
        const pw = k.text(`P${row.position}`, tx, y + h / 2, { size: 26, align, color: tokenColor("slate") });
        k.text(words.upper(car.last), i === 0 ? tx + pw + 14 : tx - pw - 14, y + h / 2, { size: 30, align, color: car.isPlayer ? tokenColor("volt") : tokenColor("chalk"), max: w / 2 - pw - 160 });
      });
    });
    const gap = s.event.timing.gapBetween(pair[0].id, pair[1].id, s.now.tS) ?? pair[1].intervalS ?? 0;
    k.slab(cx - 70, y, 140, h, tokenColor("volt"), 1, 1);
    k.digits(gap.toFixed(2), cx, y + h / 2, { size: 30, weight: 700, align: "center", color: tokenColor("void") });
  });
  // The gap as a bar that shortens as they close in
  const trace = gapTrace(s, pair[0].id, pair[1].id, 12);
  const most = Math.max(1, ...trace);
  fromMiddle(k, cx - 7, y + h + 2, w - 160, 32, later, () => {
    k.rect(cx - w / 2, y + h + 2, w, 32, plate.raised());
    const gap = trace.at(-1) ?? most;
    const bw = (w - 200) * clamp01(gap / most);
    k.rect(cx - 7 - bw / 2, y + h + 30, bw, 4, tokenColor("volt"));
    k.text(label, cx - 7, y + h + 16, { size: 17, face: "body", weight: 700, align: "center", max: w - 240 });
  });
}

/** The followed car's readings: speed and gear with the pedals as two upright bars */
export function gauge(s: Scene): void {
  const { k, now, words } = s;
  const v = now.gauge;
  const car = carOf(s, now.focusId);
  if (!v || !car) return;
  const w = 250;
  const h = 118;
  const x = k.W - LEFT - w;
  const y = k.H - now.bottom - 60 - h;
  const { g } = k;
  k.at(s.gaugeIn, () => {
    k.slab(x, y, w, h, tokenColor("void", 0.88), 1, 1);
    k.slab(x, y + h - 30, w - (h - 30) * SLANT, 30, plate.raised(), 1, 1);
    k.within(x, y, w, h, () => k.rect(x, y, w, 5, markOf(car.color)), 1, 1);
    k.digits(String(Math.round(v.speed)), x + 118, y + 47, { size: 46, weight: 700, align: "right" });
    k.text(v.unit, x + 124, y + 57, { size: 13, face: "body", weight: 600, color: tokenColor("slate") });
    if (v.gear !== null) k.text(v.gear, x + 178, y + 46, { size: 46, align: "center", color: tokenColor("volt") });
    const bar = (bx: number, value: number, color: string) => {
      const top = y + 14;
      const tall = h - 52;
      k.slab(bx, top, 20, tall, tokenColor("chalk", 0.13), 1, 1);
      const lit = tall * clamp01(value);
      if (lit > 0.5) {
        g.save();
        g.beginPath();
        g.rect(bx - 2, top + tall - lit, 26, lit);
        g.clip();
        k.slab(bx, top, 20, tall, color, 1, 1);
        g.restore();
      }
    };
    bar(x + 200, v.brake, tokenColor("brake"));
    bar(x + 217, v.throttle, tokenColor("throttle"));
    k.text(words.upper(car.last), x + 22, y + h - 15, { size: 18, max: w - 60 });
  });
}
