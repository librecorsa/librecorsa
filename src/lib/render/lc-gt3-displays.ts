import type { CarTelemetry } from "@/types/f1";
import { damageBanner, raceControlBanner, type DashBanner } from "./dash-banner";
import type { AidKind, Box, DashState, Gt3DashExtra, PageSpec, Painter } from "./gt3-dash-display";
import { tyreTempColour, WheelPopupTracker, type WheelSettingPopup } from "./steering-display-state";
import { revLedBand, revLeds } from "@/lib/sim/rev-range";

/*
 * The LC-GT3's two screens, each with a job of its own, so that nothing stands on both:
 *   - the wheel's (`LcGt3WheelPage`): what the driver looks for on the straight. Gear, speed, the lap and how it compares,
 *     the revs along the top, race control, and a dial's new value for as long as it takes to read it;
 *   - the dash's (`LcGt3DashPage`): the car and the stint. Fuel and how far it goes, each tyre and its brake where they are
 *     on the car, the dials' settings, laps, position and the last lap, and what is broken.
 *
 * At 1920 x 1080 the dash's screen is about 180 pixels wide from the driver's seat and the wheel's 260, so a number is at
 * least 13 pixels high there and a name 7: few fields, and no small print. The still pages in the model, which show on the
 * cars nobody sits in, are laid out the same way (scripts/cars/lc_gt3_v3/screens.py).
 */

const PANEL = "#080b0f";
const INK = "#f3f6f8";
const NAME = "#3fc6d0";
const DIM = "#8793a0";
const DARK = "#05070a";
const GOOD = "#35e27c";
const BAD = "#ff4338";
const WARN = "#ffb224";
const SHIFT = "#2f7bff";
/** The rev bar's colours, by the shift lights' bands */
const BAND = { green: "#2fe070", yellow: "#ffcf24", red: "#ff3a30", shift: SHIFT } as const;
/** The dials' colours, as their rings on the wheel */
const DIAL: Record<AidKind, { name: string; back: string; ink: string }> = {
  // dark enough to keep their colour, and the white word on it, when the screen is lit against the sun
  tc: { name: "TC", back: "#0b3f96", ink: INK },
  abs: { name: "ABS", back: "#efb21a", ink: DARK },
  map: { name: "MAP", back: "#a5160e", ink: INK },
  bias: { name: "BB", back: "#2fb457", ink: DARK },
};
/** Race fuel, kg per litre */
const FUEL_KG_PER_L = 0.74;
/** Brake discs: cold under the first, too hot over the second (°C) */
const BRAKE_RANGE_C = [200, 750] as const;
/** Steps of the rev bar */
const REV_STEPS = 60;

const whole = (v: number | undefined): string => (Number.isFinite(v) ? String(Math.round(v as number)) : "--");

/** A lap time; `digits` after the point: one for a clock that runs, so that it can be read, three for a lap that is done */
function lapTime(ms: number | null | undefined, digits: 1 | 3): string {
  if (!(typeof ms === "number" && ms > 0)) return "-:--.-";
  // (cut, not rounded, or 59.96 s would read 0:60.0)
  const unit = digits === 1 ? 100 : 1;
  const left = Math.floor(ms / unit) * unit;
  return `${Math.floor(left / 60000)}:${((left % 60000) / 1000).toFixed(digits).padStart(digits + 3, "0")}`;
}

/** Text from its left or right end; `Painter.text` centres */
function side(p: Painter, x: number, y: number, value: string, size: number, color: string, align: "left" | "right", maxWidth?: number): void {
  p.ctx.font = `bold ${size}px Arial, Helvetica, sans-serif`;
  const w = Math.min(maxWidth ?? Infinity, p.ctx.measureText(value).width);
  p.text(align === "left" ? x + w / 2 : x - w / 2, y, value, size, color, maxWidth);
}

function message(p: Painter, box: Box, b: DashBanner, size: number): void {
  p.rect(box, b.tone === "critical" ? "#e3231a" : b.tone === "warning" ? "#ff8c1a" : "#ffe01a");
  p.text(box.x + box.w / 2, box.y + box.h / 2, b.text, size, b.tone === "critical" ? INK : DARK, box.w - 20);
}

const WHEEL = {
  revs: { x: 8, y: 8, w: 496, h: 24 },
  gear: { x: 8, y: 42, w: 188, h: 248 },
  speed: { x: 206, y: 42, w: 298, h: 108 },
  delta: { x: 206, y: 160, w: 298, h: 68 },
  lap: { x: 206, y: 238, w: 298, h: 52 },
  popup: { x: 206, y: 42, w: 298, h: 248 },
} satisfies Record<string, Box>;

interface WheelView {
  gear: string;
  speed: string;
  delta: string;
  /** Ahead of the best lap, behind it, or nothing to compare with */
  gain: "ahead" | "behind" | null;
  lap: string;
  revs: number;
  band: keyof typeof BAND;
  /** At the shift point the gear's field flashes */
  flash: boolean;
  /** The pit limiter's limit (km/h), while it holds the car */
  pit: number | null;
  control: DashBanner | null;
  popup: Pick<WheelSettingPopup, "title" | "value"> | null;
}

export class LcGt3WheelPage implements PageSpec {
  readonly width = 512;
  readonly height = 298;
  readonly canvasW = 512;
  readonly canvasH = 298;
  readonly redrawMs = 1000 / 30;
  readonly mipmaps = true;
  private readonly popups = new WheelPopupTracker();
  private view: WheelView | null = null;

  read(t: CarTelemetry, extra: Gt3DashExtra, nowMs: number, _s: DashState, revRange: readonly [number, number]): string {
    const rpm = Number.isFinite(t.rpm) ? t.rpm : 0;
    const { atShift, lit } = revLeds(rpm, revRange, 15);
    const delta = typeof extra.deltaMs === "number" && Number.isFinite(extra.deltaMs) ? Math.round(extra.deltaMs / 10) : null;
    const popup = this.popups.observe(t, nowMs, extra.presetNotice);
    this.view = {
      gear: t.gear < 0 ? "R" : t.gear === 0 ? "N" : String(t.gear),
      speed: whole(t.speedKmh),
      delta: delta === null ? "--.--" : `${delta > 0 ? "+" : delta < 0 ? "-" : ""}${(Math.abs(delta) / 100).toFixed(2)}`,
      gain: delta === null ? null : delta > 0 ? "behind" : "ahead",
      lap: lapTime(t.currentLapTimeMs, 1),
      revs: Math.round(Math.min(1, Math.max(0, rpm / revRange[1])) * REV_STEPS),
      band: atShift ? "shift" : revLedBand(Math.max(0, lit - 1), 15),
      flash: atShift && Math.floor(nowMs / 70) % 2 === 0,
      pit: t.pit?.limiterOn ? Math.round(t.pit.limitKmh) : null,
      control: raceControlBanner(t),
      popup: popup && { title: popup.title, value: popup.value },
    };
    return JSON.stringify(this.view);
  }

  draw(p: Painter): void {
    const v = this.view;
    p.rect(WHEEL.revs, PANEL);
    if (!v) return;
    p.rect({ ...WHEEL.revs, w: (WHEEL.revs.w * v.revs) / REV_STEPS }, v.band === "green" ? INK : BAND[v.band]);
    p.rect(WHEEL.gear, v.flash ? SHIFT : PANEL);
    p.text(WHEEL.gear.x + WHEEL.gear.w / 2, WHEEL.gear.y + WHEEL.gear.h / 2, v.gear, 236, INK);
    if (v.popup) {
      const { x, y, w, h } = WHEEL.popup;
      // Only its head is bright: a white field this large dazzled, and its dark figures went grey in the glow
      p.rect(WHEEL.popup, PANEL);
      p.rect({ x, y, w, h: 76 }, NAME);
      p.text(x + w / 2, y + 40, v.popup.title, 50, DARK, w - 20);
      p.text(x + w / 2, y + 76 + (h - 76) / 2, v.popup.value, 140, INK, w - 24);
      return;
    }
    p.rect(WHEEL.speed, PANEL);
    side(p, WHEEL.speed.x + 206, WHEEL.speed.y + 56, v.speed, 112, INK, "right", 196);
    side(p, WHEEL.speed.x + 214, WHEEL.speed.y + 82, "KM/H", 30, NAME, "left", 78);
    p.rect(WHEEL.delta, v.gain === "ahead" ? GOOD : v.gain === "behind" ? BAD : PANEL);
    p.text(WHEEL.delta.x + WHEEL.delta.w / 2, WHEEL.delta.y + WHEEL.delta.h / 2, v.delta, 64, v.gain ? DARK : DIM);
    if (v.control) message(p, WHEEL.lap, v.control, 38);
    else if (v.pit !== null) {
      p.rect(WHEEL.lap, SHIFT);
      p.text(WHEEL.lap.x + WHEEL.lap.w / 2, WHEEL.lap.y + WHEEL.lap.h / 2, `PIT ${v.pit}`, 46, INK);
    } else {
      p.rect(WHEEL.lap, PANEL);
      p.text(WHEEL.lap.x + WHEEL.lap.w / 2, WHEEL.lap.y + WHEEL.lap.h / 2, v.lap, 48, INK);
    }
  }
}

const DASH = {
  fuel: { x: 10, y: 10, w: 305, h: 112 },
  range: { x: 325, y: 10, w: 305, h: 112 },
  damage: { x: 10, y: 10, w: 620, h: 112 },
  tyres: { x: 10, y: 132, w: 398, h: 234 },
  dials: { x: 418, y: 132, w: 212, h: 234 },
  lap: { x: 10, y: 376, w: 152, h: 94 },
  position: { x: 172, y: 376, w: 112, h: 94 },
  last: { x: 294, y: 376, w: 336, h: 94 },
} satisfies Record<string, Box>;
const GAP = 10;

interface DashView {
  fuel: string;
  /** Laps the fuel lasts at the last lap's use, once there is one */
  range: string;
  rangeLow: "ok" | "low" | "out";
  tyres: { temp: string; back: string; brake: string; brakeInk: string }[];
  dials: { kind: AidKind; value: string; working: boolean; changed: boolean }[];
  lap: string;
  position: string;
  last: string;
  /** The last lap was the best */
  best: boolean;
  damage: DashBanner | null;
}

export class LcGt3DashPage implements PageSpec {
  readonly width = 640;
  readonly height = 480;
  readonly canvasW = 512;
  readonly canvasH = 384;
  readonly redrawMs = 100;
  readonly mipmaps = true;
  private view: DashView | null = null;

  read(t: CarTelemetry, _extra: Gt3DashExtra, nowMs: number, s: DashState): string {
    const litres = t.fuelKg / FUEL_KG_PER_L;
    const range = s.fuelPerLapL ? litres / s.fuelPerLapL : null;
    const tuner = t.liveTuner;
    const level = (v: number | undefined) => (v === undefined ? "--" : v > 0 ? String(v) : "OFF");
    const changed = s.popupAt(nowMs)?.kind;
    const laps = t.race?.totalLaps;
    const lap = Math.max(1, t.race?.lap ?? t.lapCount);
    this.view = {
      fuel: Number.isFinite(litres) ? litres.toFixed(1) : "--",
      range: range === null ? "--" : range.toFixed(1),
      rangeLow: range === null || range >= 3 ? "ok" : range >= 1.5 ? "low" : "out",
      tyres: [0, 1, 2, 3].map((i) => {
        const brake = t.brakeTempsC[i];
        return {
          temp: whole(t.tireTempsC[i]),
          back: Number.isFinite(t.tireTempsC[i]) ? tyreTempColour(Math.round(t.tireTempsC[i]), t.tireOptimalTempC) : PANEL,
          brake: whole(Math.round(brake / 5) * 5),
          brakeInk: brake > BRAKE_RANGE_C[1] ? BAD : brake < BRAKE_RANGE_C[0] ? "#6fb4ff" : INK,
        };
      }),
      dials: [
        { kind: "tc", value: level(tuner?.tcLevel), working: Boolean(t.f12026?.tcActive), changed: changed === "tc" },
        { kind: "abs", value: level(tuner?.absLevel), working: Boolean(t.f12026?.absActive), changed: changed === "abs" },
        { kind: "map", value: tuner ? String(tuner.engineMap) : "--", working: false, changed: changed === "map" },
        { kind: "bias", value: tuner ? tuner.brakeBiasPct.toFixed(1) : "--", working: false, changed: changed === "bias" },
      ],
      lap: laps ? `${Math.min(lap, laps)}/${laps}` : String(lap),
      position: t.race ? `P${t.race.position}` : "",
      last: lapTime(t.lastLapTimeMs, 3),
      best: t.lastLapTimeMs !== null && t.bestLapTimeMs !== null && t.lastLapTimeMs <= t.bestLapTimeMs,
      damage: damageBanner(t),
    };
    return JSON.stringify(this.view);
  }

  draw(p: Painter): void {
    const v = this.view;
    if (!v) return;
    if (v.damage) message(p, DASH.damage, v.damage, 62);
    else {
      this.amount(p, DASH.fuel, "FUEL", v.fuel, INK);
      this.amount(p, DASH.range, "LAPS", v.range, v.rangeLow === "out" ? BAD : v.rangeLow === "low" ? WARN : v.range === "--" ? DIM : INK);
    }
    // Four tyres at the corners of the car, each brake on its tyre's inner side
    const { x, y, w, h } = DASH.tyres;
    const tall = (h - GAP) / 2;
    p.rect(DASH.tyres, PANEL);
    p.rect({ x, y: y + tall, w, h: GAP }, "#000");
    v.tyres.forEach((c, i) => {
      const right = i % 2 === 1;
      const top = y + Math.floor(i / 2) * (tall + GAP);
      const wide = 122;
      p.rect({ x: right ? x + w - wide : x, y: top, w: wide, h: tall }, c.back);
      p.text(right ? x + w - wide / 2 : x + wide / 2, top + tall / 2, c.temp, 74, DARK, wide - 6);
      p.text(right ? x + w - wide - 38 : x + wide + 38, top + tall / 2, c.brake, 40, c.brakeInk, 70);
    });
    const cw = (DASH.dials.w - GAP) / 2;
    v.dials.forEach((d, i) => {
      const box = { x: DASH.dials.x + (i % 2) * (cw + GAP), y: DASH.dials.y + Math.floor(i / 2) * (tall + GAP), w: cw, h: tall };
      const look = DIAL[d.kind];
      const bright = d.working || d.changed;
      p.rect(box, bright ? INK : PANEL);
      p.rect({ ...box, h: 42 }, look.back);
      p.text(box.x + cw / 2, box.y + 22, look.name, 38, look.ink, cw - 8);
      p.text(box.x + cw / 2, box.y + 78, d.value, d.value.length > 2 ? 48 : 64, bright ? DARK : INK, cw - 6);
    });
    p.rect(DASH.lap, PANEL);
    side(p, DASH.lap.x + 10, DASH.lap.y + 50, "L", 44, NAME, "left");
    side(p, DASH.lap.x + DASH.lap.w - 10, DASH.lap.y + 48, v.lap, 58, INK, "right", 100);
    if (v.position) {
      p.rect(DASH.position, PANEL);
      p.text(DASH.position.x + DASH.position.w / 2, DASH.position.y + 48, v.position, 62, INK, DASH.position.w - 10);
    }
    const last = v.position ? DASH.last : { ...DASH.last, x: DASH.position.x, w: DASH.last.x + DASH.last.w - DASH.position.x };
    p.rect(last, PANEL);
    if (!v.position) side(p, last.x + 12, last.y + 50, "LAST", 44, NAME, "left");
    side(p, last.x + last.w - 14, last.y + 48, v.last, 68, v.best ? "#c08bff" : v.last.startsWith("-") ? DIM : INK, "right", v.position ? last.w - 28 : last.w - 150);
  }

  /** A name on the left and a large number on the right */
  private amount(p: Painter, box: Box, name: string, value: string, color: string): void {
    p.rect(box, PANEL);
    side(p, box.x + 12, box.y + box.h / 2 + 4, name, 40, NAME, "left", 104);
    side(p, box.x + box.w - 14, box.y + box.h / 2, value, 80, color, "right", 166);
  }
}
