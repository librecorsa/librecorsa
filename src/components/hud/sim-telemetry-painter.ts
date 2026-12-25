/**
 * The Telemetry HUD layout (`sim-telemetry`) drawn on one Canvas 2D context: the readings of sim-telemetry-model.ts
 * as hard flat plates on the left and right edges, the centre of the view left clear.
 *
 *  - left edge: the car (speed, gear, rpm, pedals and steering, g, yaw, attitude, ride height, aero, coolant, fuel), the hybrid
 *    rows on a car with a battery, the aids and the lap; under it the 4 s input trace
 *  - right edge: the four tyres (each strip's grip temperature coloured against the fitted compound's window, its
 *    surface and the tread bulk under it, the liner, pressure, wear, load, slip ratio and angle, travel, brake disc);
 *    under them the g-g meter and, under V4, the radar
 *  - top centre: the rev lights
 *
 * The trace, g-g meter, radar and rev lights are hud-canvas-layer.ts' own drawing, placed in this layout's boxes.
 * Numbers are drawn left-to-right in a monospaced face; a label's string is made again only when what it shows
 * changes, so a frame builds no strings while the readings hold.
 *
 * No DOM at import, no React, no three.js.
 */
import { tokenColor } from "@/components/ui/token-color";
import { HUD_OVERTAKE_STATE } from "@/lib/sim/transport/abi";
import { HudCanvasLayer, TyreColours, type Canvas2DLike, type HudCanvasLayout, type HudCanvasSource, type HudRect } from "./hud-canvas-layer";
import type { SimTelemetryModel } from "./sim-telemetry-model";

/** The words the plates use (the layout's translations, read once per language) */
export interface SimTelemetryWords {
  car: string;
  tyres: string;
  hybrid: string;
  aids: string;
  lap: string;
  speed: string;
  gear: string;
  rpm: string;
  throttle: string;
  brake: string;
  clutch: string;
  steer: string;
  gLon: string;
  gLat: string;
  gVert: string;
  yawRate: string;
  roll: string;
  pitch: string;
  rideFront: string;
  rideRear: string;
  downforceFront: string;
  downforceRear: string;
  drag: string;
  coolant: string;
  powerCut: string;
  fuel: string;
  charge: string;
  deploy: string;
  harvest: string;
  ersMode: string;
  overtake: string;
  overtakeStates: [string, string, string, string];
  tc: string;
  abs: string;
  bias: string;
  current: string;
  last: string;
  best: string;
  laps: string;
  damage: string;
  overall: string;
  body: string;
  suspension: string;
  /** A punctured tyre, in place of its suspension's share */
  flat: string;
  /** The body zones' initials: front, rear, left, right */
  bodyZones: [string, string, string, string];
  surface: string;
  carcass: string;
  liner: string;
  pressure: string;
  wear: string;
  load: string;
  slipRatio: string;
  slipAngle: string;
  travel: string;
  disc: string;
  corners: [string, string, string, string];
}

/** The English words, for tests and before the translations load */
export const SIM_TELEMETRY_WORDS_EN: SimTelemetryWords = {
  car: "CAR",
  tyres: "TYRES",
  hybrid: "HYBRID",
  aids: "AIDS",
  lap: "LAP",
  speed: "Speed",
  gear: "Gear",
  rpm: "RPM",
  throttle: "Throttle",
  brake: "Brake",
  clutch: "Clutch",
  steer: "Steer",
  gLon: "G long",
  gLat: "G lat",
  gVert: "G vert",
  yawRate: "Yaw rate",
  roll: "Roll",
  pitch: "Pitch",
  rideFront: "Ride F",
  rideRear: "Ride R",
  downforceFront: "Downf F",
  downforceRear: "Downf R",
  drag: "Drag",
  coolant: "Coolant",
  powerCut: "Power cut",
  fuel: "Fuel",
  charge: "Charge",
  deploy: "Deploy",
  harvest: "Harvest",
  ersMode: "ERS mode",
  overtake: "Overtake",
  overtakeStates: ["", "Not yet", "Ready", "In use"],
  tc: "TC",
  abs: "ABS",
  bias: "Bias",
  current: "Current",
  last: "Last",
  best: "Best",
  laps: "Laps",
  damage: "DAMAGE",
  overall: "Overall",
  body: "Body",
  suspension: "Susp",
  flat: "flat",
  bodyZones: ["F", "R", "L", "R"],
  surface: "Surf",
  carcass: "Bulk",
  liner: "Liner",
  pressure: "Press",
  wear: "Wear",
  load: "Load",
  slipRatio: "SR",
  slipAngle: "SA",
  travel: "Travel",
  disc: "Disc",
  corners: ["FL", "FR", "RL", "RR"],
};

/** This layout's boxes on a canvas of `w` × `h` CSS pixels: the left and right edges and the top centre */
export interface SimTelemetryLayout extends HudCanvasLayout {
  car: HudRect;
  tyreGrid: HudRect;
}

export function simTelemetryLayout(w: number, h: number, v4: boolean, menuRoom = 0): SimTelemetryLayout {
  const pad = Math.max(8, Math.round(Math.min(w, h) * 0.015));
  const lw = Math.round(Math.min(300, Math.max(210, w * 0.2)));
  const rw = Math.round(Math.min(400, Math.max(270, w * 0.27)));
  const traceH = Math.round(h * 0.17);
  const lowerH = Math.round(Math.min(rw / 2 - pad, h * 0.24));
  const rx = w - pad - rw;
  return {
    leds: { x: w * 0.38, y: pad, w: w * 0.24, h: Math.round(h * 0.03) },
    car: { x: pad, y: pad, w: lw, h: h - pad * 3 - traceH },
    trace: { x: pad, y: h - pad - traceH, w: lw, h: traceH },
    // (left of a touch screen's menu button, which holds the corner)
    tyreGrid: { x: rx - menuRoom, y: pad, w: rw, h: h - pad * 3 - lowerH },
    gMeter: { x: rx, y: h - pad - lowerH, w: v4 ? (rw - pad) / 2 : rw, h: lowerH },
    radar: v4 ? { x: rx + (rw + pad) / 2, y: h - pad - lowerH, w: (rw - pad) / 2, h: lowerH } : null,
    tyres: null,
  };
}

/** A cached label: the number it shows (in its last digit's units) and its text */
const NO_VALUE = -2147483648;
const SLOTS = 256;

/** A corner's three strip columns: from this share of its box (clear of a row's label) to its right edge */
const STRIP_X = 0.3;
const stripWidth = (box: HudRect): number => (box.w * (1 - STRIP_X) - 8) / 3;

export class SimTelemetryPainter {
  readonly layout: SimTelemetryLayout;
  private readonly layer: HudCanvasLayer;
  private readonly colours = new TyreColours();
  private readonly keys = new Float64Array(SLOTS).fill(NO_VALUE);
  private readonly texts: string[] = new Array<string>(SLOTS).fill("");
  private slot = 0;
  private fontPx = -1;
  private font = "";
  private boldFont = "";

  constructor(
    private readonly ctx: Canvas2DLike,
    source: HudCanvasSource,
    readonly width: number,
    readonly height: number,
    v4: boolean,
    private readonly words: SimTelemetryWords = SIM_TELEMETRY_WORDS_EN,
    /** The Lap rows are drawn (not on a free-roam map) */
    private readonly laps = true,
    menuRoom = 0
  ) {
    this.layout = simTelemetryLayout(width, height, v4, menuRoom);
    this.layer = new HudCanvasLayer(ctx, source, width, height, this.layout);
  }

  /** The whole layout from the model (`force`: even when the source has no new tick) */
  draw(m: SimTelemetryModel, force = false): void {
    this.layer.draw(force);
    this.slot = 0;
    const ctx = this.ctx;
    ctx.save();
    if ("direction" in ctx) ctx.direction = "ltr";
    this.drawCar(m, this.layout.car);
    this.drawTyres(m, this.layout.tyreGrid);
    ctx.restore();
  }

  // ---- plates and rows

  private plate(r: HudRect): void {
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.fillStyle = tokenColor("carbon", 0.86);
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = tokenColor("keyline");
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
  }

  private useFont(px: number): void {
    if (px !== this.fontPx) {
      this.fontPx = px;
      this.font = `${px}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      this.boldFont = `bold ${px}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    }
  }

  /** `value` with `decimals` decimals and `unit`, the string made again only when the shown digits change */
  private num(value: number, decimals: number, unit = "", signed = false): string {
    const s = this.slot++ % SLOTS;
    const scale = decimals === 0 ? 1 : decimals === 1 ? 10 : decimals === 2 ? 100 : 1000;
    const key = Number.isFinite(value) ? Math.round(value * scale) : NO_VALUE;
    if (key !== this.keys[s] || this.texts[s] === "") {
      this.keys[s] = key;
      const body = key === NO_VALUE ? "--" : (signed && key > 0 ? "+" : "") + (key / scale).toFixed(decimals);
      this.texts[s] = unit ? `${body} ${unit}` : body;
    }
    return this.texts[s];
  }

  /** A lap time m:ss.mmm, cached like `num` */
  private lapTime(ms: number): string {
    const s = this.slot++ % SLOTS;
    const key = Number.isFinite(ms) ? Math.floor(ms) : NO_VALUE;
    if (key !== this.keys[s] || this.texts[s] === "") {
      this.keys[s] = key;
      if (key === NO_VALUE) this.texts[s] = "-:--.---";
      else {
        const min = Math.floor(key / 60000);
        const sec = Math.floor((key % 60000) / 1000);
        const milli = key % 1000;
        this.texts[s] = `${min}:${sec < 10 ? "0" : ""}${sec}.${String(milli).padStart(3, "0")}`;
      }
    }
    return this.texts[s];
  }

  private rowY = 0;
  private rowH = 0;

  private header(r: HudRect, text: string): void {
    const ctx = this.ctx;
    ctx.font = this.boldFont;
    ctx.fillStyle = tokenColor("volt");
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, r.x + 8, this.rowY + this.rowH / 2);
    ctx.fillStyle = tokenColor("keyline");
    ctx.fillRect(r.x + 8, this.rowY + this.rowH - 2, r.w - 16, 1);
    this.rowY += this.rowH;
  }

  private row(r: HudRect, label: string, value: string, color?: string): void {
    const ctx = this.ctx;
    const y = this.rowY + this.rowH / 2;
    ctx.font = this.font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = tokenColor("slate");
    ctx.fillText(label, r.x + 8, y);
    ctx.textAlign = "right";
    ctx.fillStyle = color ?? tokenColor("chalk");
    ctx.fillText(value, r.x + r.w - 8, y);
    this.rowY += this.rowH;
  }

  /** A 0..1 (or, centred, −1..1) bar with its reading */
  private bar(r: HudRect, label: string, v: number, color: string, centred = false): void {
    const ctx = this.ctx;
    const x0 = r.x + r.w * 0.36;
    const bw = r.w * 0.34;
    const y = this.rowY + this.rowH * 0.25;
    const bh = this.rowH * 0.5;
    ctx.fillStyle = tokenColor("line");
    ctx.fillRect(x0, y, bw, bh);
    ctx.fillStyle = color;
    const c = Number.isFinite(v) ? (centred ? Math.max(-1, Math.min(1, v)) : Math.max(0, Math.min(1, v))) : 0;
    if (centred) ctx.fillRect(c < 0 ? x0 + bw / 2 + c * (bw / 2) : x0 + bw / 2, y, Math.abs(c) * (bw / 2), bh);
    else ctx.fillRect(x0, y, c * bw, bh);
    this.row(r, label, this.num(v * 100, 0, "%", centred));
  }

  // ---- the car

  private drawCar(m: SimTelemetryModel, r: HudRect): void {
    const w = this.words;
    const sh = m.show;
    const rows =
      3 + 4 + 3 + 1 + (sh.yawRate ? 1 : 0) + (sh.attitude ? 2 : 0) + (sh.rideHeight ? 2 : 0) + (sh.aero ? 3 : 0) + (sh.coolant ? 2 : 0) + 1 +
      (sh.hybrid ? 1 + 3 + (sh.ersMode ? 1 : 0) : sh.overtake ? 1 : 0) + (sh.overtake ? 1 : 0) +
      1 + 2 + (sh.bias ? 1 : 0) +
      (sh.damage ? 4 : 0) +
      1 + 4;
    this.plate(r);
    this.rowH = Math.max(11, Math.min(24, (r.h - 8) / rows));
    this.useFont(Math.max(9, Math.min(15, Math.round(this.rowH * 0.66))));
    this.rowY = r.y + 4;

    this.header(r, w.car);
    this.row(r, w.speed, this.num(m.speedKmh, 1, "km/h"));
    this.row(r, w.gear, m.gear < 0 ? "R" : m.gear === 0 ? "N" : this.num(m.gear, 0));
    this.row(r, w.rpm, this.num(m.rpm, 0));
    this.bar(r, w.throttle, m.throttle, tokenColor("throttle"));
    this.bar(r, w.brake, m.brake, tokenColor("brake"));
    this.bar(r, w.clutch, m.clutch, tokenColor("info"));
    this.bar(r, w.steer, m.steer, tokenColor("chalk"), true);
    this.row(r, w.gLon, this.num(m.lonG, 2, "g", true));
    this.row(r, w.gLat, this.num(m.latG, 2, "g", true));
    this.row(r, w.gVert, this.num(m.vertG, 2, "g", true));
    if (sh.yawRate) this.row(r, w.yawRate, this.num(m.yawRateDegS, 1, "°/s", true));
    if (sh.attitude) {
      this.row(r, w.roll, this.num(m.rollDeg, 2, "°", true));
      this.row(r, w.pitch, this.num(m.pitchDeg, 2, "°", true));
    }
    if (sh.rideHeight) {
      this.row(r, w.rideFront, this.num(m.rideFrontMm, 1, "mm"));
      this.row(r, w.rideRear, this.num(m.rideRearMm, 1, "mm"));
    }
    if (sh.aero) {
      this.row(r, w.downforceFront, this.num(m.downforceFrontN, 0, "N"));
      this.row(r, w.downforceRear, this.num(m.downforceRearN, 0, "N"));
      this.row(r, w.drag, this.num(m.dragN, 0, "N"));
    }
    if (sh.coolant) {
      this.row(r, w.coolant, this.num(m.coolantC, 1, "°C"));
      this.row(r, w.powerCut, this.num(m.powerCut * 100, 1, "%"), m.powerCut > 0 ? tokenColor("caution") : undefined);
    }
    this.row(r, w.fuel, this.num(m.fuelKg, 2, "kg"));

    if (sh.hybrid || sh.overtake) {
      this.header(r, w.hybrid);
      if (sh.hybrid) {
        this.row(r, w.charge, this.num(m.socPct, 1, "%"));
        this.row(r, w.deploy, this.num(m.deployKw, 0, "kW"));
        this.row(r, w.harvest, this.num(m.harvestKw, 0, "kW"));
        if (sh.ersMode) this.row(r, w.ersMode, m.ersMode);
      }
      if (sh.overtake) {
        const state = m.overtake;
        this.row(r, w.overtake, w.overtakeStates[state] ?? "", state === HUD_OVERTAKE_STATE.IN_USE ? tokenColor("volt") : state === HUD_OVERTAKE_STATE.AVAILABLE ? tokenColor("gain") : undefined);
      }
    }

    this.header(r, w.aids);
    this.row(r, w.tc, sh.aidLevels ? this.num(m.tcLevel, 0) : "", m.tcActive ? tokenColor("caution") : undefined);
    this.lamp(r, m.tcActive);
    this.row(r, w.abs, sh.aidLevels ? this.num(m.absLevel, 0) : "", m.absActive ? tokenColor("caution") : undefined);
    this.lamp(r, m.absActive);
    if (sh.bias) this.row(r, w.bias, this.num(m.biasPct, 1, "%"));

    if (sh.damage) {
      this.header(r, w.damage);
      this.row(r, w.overall, this.num(m.damageOverall * 100, 0, "%"), m.damageOverall > 0 ? tokenColor("caution") : undefined);
      this.quad(r, w.body, w.bodyZones, m.damageBody, null);
      this.quad(r, w.suspension, w.corners, m.damageSusp, m.damageFlat);
    }

    if (!this.laps) return;
    this.header(r, w.lap);
    this.row(r, w.current, this.lapTime(m.currentLapMs));
    this.row(r, w.last, this.lapTime(m.lastLapMs));
    this.row(r, w.best, this.lapTime(m.bestLapMs), tokenColor("best"));
    this.row(r, w.laps, this.num(m.lapCount, 0));
  }

  /** The aid's lamp on the row just drawn: lit while the aid is working */
  private lamp(r: HudRect, on: boolean): void {
    const ctx = this.ctx;
    const y = this.rowY - this.rowH / 2;
    ctx.fillStyle = on ? tokenColor("caution") : tokenColor("line");
    ctx.beginPath();
    ctx.arc(r.x + r.w * 0.42, y, this.rowH * 0.22, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- the tyres

  private drawTyres(m: SimTelemetryModel, r: HudRect): void {
    this.plate(r);
    const w = this.words;
    const layers = m.show.layers;
    // Per corner: the label and strips, then the rows
    const rowsPerCorner = 2 + (layers ? 3 : 0) + 7;
    this.rowH = Math.max(10, Math.min(22, (r.h - 8) / (rowsPerCorner * 2 + 1)));
    this.useFont(Math.max(9, Math.min(14, Math.round(this.rowH * 0.64))));
    this.rowY = r.y + 4;
    this.header(r, w.tyres);
    this.colours.use(m.window);
    const top = this.rowY;
    const cw = (r.w - 6) / 2;
    const ch = (r.y + r.h - top - 4) / 2;
    for (let c = 0; c < 4; c++) {
      const box: HudRect = { x: r.x + 2 + (c % 2) * (cw + 2), y: top + (c < 2 ? 0 : ch), w: cw, h: ch };
      this.drawCorner(m, c, box, layers);
    }
  }

  private drawCorner(m: SimTelemetryModel, c: number, box: HudRect, layers: boolean): void {
    const ctx = this.ctx;
    const w = this.words;
    const wh = m.wheels[c];
    this.rowY = box.y;
    // The corner's name, and its three strips as seen from behind with the grip temperature in each
    ctx.font = this.boldFont;
    ctx.fillStyle = tokenColor("chalk");
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(w.corners[c], box.x + 8, this.rowY + this.rowH);
    const sx = box.x + box.w * STRIP_X;
    const sw = stripWidth(box);
    const sh = this.rowH * 2 - 4;
    for (let s = 0; s < 3; s++) {
      const temp = wh.gripC[s];
      ctx.fillStyle = this.colours.of(temp);
      ctx.fillRect(sx + s * sw, this.rowY + 2, sw - 2, sh);
      ctx.fillStyle = tokenColor("well");
      ctx.textAlign = "center";
      ctx.font = this.boldFont;
      ctx.fillText(this.num(temp, 0), sx + s * sw + (sw - 2) / 2, this.rowY + 2 + sh / 2);
    }
    this.rowY += this.rowH * 2;
    ctx.font = this.font;
    if (layers) {
      this.triple(box, w.surface, wh.surfaceC);
      this.triple(box, w.carcass, wh.gripCarcassC);
      this.row(box, w.liner, this.num(wh.linerC, 1, "°C"));
    }
    this.row(box, w.pressure, this.num(wh.pressurePsi, 1, "psi"));
    this.row(box, w.wear, this.num(wh.wearPct, 1, "%"));
    this.row(box, w.load, this.num(wh.loadN, 0, "N"));
    this.row(box, w.slipRatio, this.num(wh.slipRatio, 3, "", true));
    this.row(box, w.slipAngle, this.num(wh.slipAngleDeg, 2, "°", true));
    this.row(box, w.travel, this.num(wh.travelMm, 1, "mm"));
    this.row(box, w.disc, this.num(wh.brakeDiscC, 0, "°C"));
  }

  /** Three strips' readings in a row, left to right as seen from behind */
  /**
   * A row of four shares (0..1) as whole percents, each after its initial: a damaged one in the caution colour, a
   * flat tyre's (`flat[i]`) as the word in the loss colour
   */
  private quad(r: HudRect, label: string, initials: readonly string[], v: Float64Array, flat: readonly boolean[] | null): void {
    const ctx = this.ctx;
    const y = this.rowY + this.rowH / 2;
    ctx.font = this.font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = tokenColor("slate");
    ctx.fillText(label, r.x + 8, y);
    const x0 = r.x + r.w * 0.36;
    const cw = (r.x + r.w - 8 - x0) / 4;
    for (let i = 0; i < 4; i++) {
      const cx = x0 + i * cw;
      ctx.textAlign = "left";
      ctx.fillStyle = tokenColor("slate");
      ctx.fillText(initials[i] ?? "", cx, y);
      ctx.textAlign = "right";
      const isFlat = flat?.[i] === true;
      ctx.fillStyle = isFlat ? tokenColor("loss") : v[i] > 0 ? tokenColor("caution") : tokenColor("chalk");
      ctx.fillText(isFlat ? this.words.flat : this.num(v[i] * 100, 0), cx + cw - 4, y);
    }
    this.rowY += this.rowH;
  }

  private triple(box: HudRect, label: string, v: Float64Array): void {
    const ctx = this.ctx;
    const y = this.rowY + this.rowH / 2;
    ctx.font = this.font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = tokenColor("slate");
    ctx.fillText(label, box.x + 8, y);
    const sx = box.x + box.w * STRIP_X;
    const sw = stripWidth(box);
    ctx.textAlign = "center";
    ctx.fillStyle = tokenColor("chalk");
    for (let s = 0; s < 3; s++) ctx.fillText(this.num(v[s], 1), sx + s * sw + (sw - 2) / 2, y);
    this.rowY += this.rowH;
  }
}
