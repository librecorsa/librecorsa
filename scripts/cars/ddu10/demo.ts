/**
 * The RS 5 DTM's DDU 10 running by itself in a browser, on a made-up lap: `render-ddu10.ts` bundles this into a
 * stand-alone page and takes its stills from it. The lap only feeds the display plausible numbers; it is no physics.
 */
import { DDU10_HEIGHT, DDU10_WIDTH, Ddu10, LED_RGB, type Ddu10Buttons, type Ddu10Channels, type RaceControl } from "../../../src/lib/render/ddu10/device";
import { RS5_DTM_DDU10, RS5_DTM_SHIFT_RPM } from "../../../src/lib/render/ddu10/rs5-dtm-pages";

/** Total ratios of the six gears (gearbox x drop 26/18 x final 31/10) and the driven tyre's rolling radius, m */
const RATIOS = [32 / 14, 28 / 16, 27 / 19, 24 / 20, 21 / 20, 24 / 26].map((g) => (g * 26 * 31) / (18 * 10));
const RADIUS = 0.353;
/** Distance round the lap (m) and speed (km/h) of a lap's corners, roughly the Hockenheim GP circuit's */
const LAP_M = 4574;
const CORNERS = [
  [270, 195],
  [800, 118],
  [1020, 165],
  [2180, 62],
  [2560, 178],
  [2760, 108],
  [2900, 150],
  [3380, 158],
  [3760, 88],
  [4090, 126],
  [4260, 140],
] as const;

const STEP = 5;
const SPEEDS = (() => {
  const n = Math.round(LAP_M / STEP);
  const v = new Float64Array(n).fill(85);
  for (const [d, kmh] of CORNERS) for (let k = -4; k <= 4; k++) v[(Math.round(d / STEP) + k + n) % n] = kmh / 3.6;
  // Twice round, so the lap's start and end meet
  for (let i = 2 * n; i-- > 0; ) {
    const next = v[(i + 1) % n];
    v[i % n] = Math.min(v[i % n], Math.sqrt(next ** 2 + 2 * STEP * (13 + 0.0032 * next ** 2)));
  }
  for (let i = 0; i < 2 * n; i++) {
    const u = v[i % n];
    const drive = Math.min(11.5 + 0.0016 * u ** 2, 420_000 / (1150 * u)) - (0.735 * u ** 2) / 1150;
    v[(i + 1) % n] = Math.min(v[(i + 1) % n], Math.sqrt(u ** 2 + 2 * STEP * Math.max(0, drive)));
  }
  return v;
})();
const speedAt = (d: number): number => {
  const x = (((d % LAP_M) + LAP_M) % LAP_M) / STEP;
  const i = Math.floor(x) % SPEEDS.length;
  return SPEEDS[i] + (SPEEDS[(i + 1) % SPEEDS.length] - SPEEDS[i]) * (x - Math.floor(x));
};
const rpmIn = (gear: number, v: number): number => ((v / RADIUS) * RATIOS[gear - 1] * 30) / Math.PI;

export class DemoDrive {
  readonly device = new Ddu10(RS5_DTM_DDU10);
  readonly channels: Ddu10Channels = {
    rpm: 2200, gear: 1, speedKmh: 0, lapCount: 0, lapTimeMs: 0, lapFraction: 0, lastLapMs: null,
    raceLap: 1, raceLaps: 36, position: 3, raceControl: "green",
    p2pLeft: 24, p2pReady: true, drsLeft: 54, drsLeftLap: 3, drsReady: true, map: 2, antiLag: true, biasFrontPct: 58.5,
    boostBar: 2.2, waterC: 88, oilC: 104, oilBar: 5.6, fuelBar: 5.8, gearboxC: 112, batteryV: 13.9, fuelFlowKgH: 40, fuelKg: 74,
    tyreBar: [1.72, 1.74, 1.68, 1.69], tyreC: [92, 95, 94, 96], brakeC: [420, 430, 360, 370],
  };
  private distance = 0;
  private now = 0;
  private lapStart = 0;
  private shiftedAt = 0;
  /** Channels a still or the page's switches hold at a value */
  readonly hold: Partial<Ddu10Channels> = {};

  step(dtMs: number, buttons?: Ddu10Buttons): void {
    const c = this.channels;
    this.now += dtMs;
    // The third lap is the quickest, so the difference and the prediction have something to say
    const lapsDone = Math.floor(this.distance / LAP_M);
    const pace = 0.984 + 0.0022 * Math.min(2, lapsDone) + 0.004 * Math.sin(this.distance / 560 + lapsDone);
    const v = speedAt(this.distance) * pace;
    const pushing = speedAt(this.distance + 30) >= speedAt(this.distance) - 0.2;
    this.distance += (v * dtMs) / 1000;
    const lap = Math.floor(this.distance / LAP_M);
    if (lap !== c.lapCount) {
      c.lastLapMs = this.now - this.lapStart;
      this.lapStart = this.now;
      c.lapCount = lap;
      c.raceLap = lap + 1;
      c.drsLeftLap = 3;
      c.p2pReady = true;
    }
    c.lapFraction = this.distance / LAP_M - lap;
    c.lapTimeMs = this.now - this.lapStart;
    c.speedKmh = v * 3.6;
    if (this.now - this.shiftedAt > 180) {
      const g = c.gear;
      if (pushing && g < 6 && rpmIn(g, v) > RS5_DTM_SHIFT_RPM[g - 1]) [c.gear, this.shiftedAt] = [g + 1, this.now];
      else if (g > 1 && rpmIn(g - 1, v) < (pushing ? 6600 : 7800)) [c.gear, this.shiftedAt] = [g - 1, this.now];
    }
    c.rpm = Math.max(2200, rpmIn(c.gear, v));

    // Everything else only has to move the way it would
    const at = c.lapFraction;
    const drs = pushing && v > 45 && ((at > 0.3 && at < 0.47) || (at > 0.64 && at < 0.73) || at > 0.95);
    if (c.drsOpen && !drs) [c.drsLeftLap, c.drsLeft] = [(c.drsLeftLap ?? 1) - 1, (c.drsLeft ?? 1) - 1];
    c.drsOpen = drs;
    c.drsReady = (c.drsLeftLap ?? 0) > 0;
    const p2p = pushing && at > 0.64 && at < 0.71;
    if (c.p2pActive && !p2p) [c.p2pLeft, c.p2pReady] = [(c.p2pLeft ?? 1) - 1, false];
    c.p2pActive = p2p;
    const k = 1 - Math.exp(-dtMs / 150);
    const flow = pushing ? (p2p ? 100 : 90) * Math.min(1, c.rpm / 6500) : 12;
    c.fuelFlowKgH! += (flow - c.fuelFlowKgH!) * k;
    c.boostBar! += ((pushing ? Math.min(3.5, 3.5 - Math.max(0, c.rpm - 6400) * 0.00021) : 2.6) - c.boostBar!) * k;
    c.fuelKg! -= (c.fuelFlowKgH! * dtMs) / 3.6e6;
    c.oilBar = 3.2 + c.rpm / 3600;
    const braking = pushing ? 0 : 1;
    const slow = dtMs / 2500;
    c.brakeC = c.brakeC!.map((t, i) => t + ((braking ? (i < 2 ? 820 : 640) : i < 2 ? 330 : 290) - t) * slow) as unknown as Ddu10Channels["brakeC"];
    Object.assign(c, this.hold);
    this.device.update(c, this.now, buttons);
  }

  /** Runs on for `ms` */
  run(ms: number): void {
    for (let t = 0; t < ms; t += 8) this.step(8);
  }

  press(button: keyof Ddu10Buttons): void {
    this.step(8, { [button]: true });
    this.step(8, {});
  }
}

/** The bezel's measures in mm from its centre, y up, from the offer drawing in Bosch's manual */
const PX = 6;
const TOP_LEDS = [
  [-47.4, 54.8], [-38.4, 55.6], [-22.5, 56.8], [-13.5, 57.1], [-4.5, 57.2],
  [4.5, 57.2], [13.5, 57.1], [22.5, 56.8], [38.4, 55.6], [47.4, 54.8],
] as const;
const SIDE_LED_Y = [40.4, 31.5, 22.5, 13.5, 4.4] as const;
const LEDS = [...TOP_LEDS, ...SIDE_LED_Y.map((y) => [-89.2, y] as const), ...SIDE_LED_Y.map((y) => [89.2, y] as const)];
export const BEZEL_W = 206 * PX;
export const BEZEL_H = 142 * PX;

/** The whole unit: its case, the LEDs with their glow, and the screen */
export function drawUnit(ctx: CanvasRenderingContext2D, device: Ddu10, screen: HTMLCanvasElement): void {
  device.draw(screen.getContext("2d")!);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, BEZEL_W, BEZEL_H);
  ctx.setTransform(PX, 0, 0, PX, BEZEL_W / 2, BEZEL_H / 2);
  const outline = (inset: number) => {
    const [w, h] = [99 - inset, 66.9 - inset];
    ctx.beginPath();
    ctx.moveTo(0, -h);
    ctx.quadraticCurveTo(w * 0.5, -h, w - 4, -(h - 9.7));
    ctx.quadraticCurveTo(w, -(h - 10.6), w, -(h - 15));
    ctx.lineTo(w, 31);
    ctx.lineTo(w - 7.6, h - 5);
    ctx.quadraticCurveTo(w - 9, h, w - 14, h);
    ctx.lineTo(-(w - 14), h);
    ctx.quadraticCurveTo(-(w - 9), h, -(w - 7.6), h - 5);
    ctx.lineTo(-w, 31);
    ctx.lineTo(-w, -(h - 15));
    ctx.quadraticCurveTo(-w, -(h - 10.6), -(w - 4), -(h - 9.7));
    ctx.quadraticCurveTo(-w * 0.5, -h, 0, -h);
    ctx.closePath();
  };
  const shell = ctx.createLinearGradient(0, -67, 0, 67);
  shell.addColorStop(0, "#4d5158");
  shell.addColorStop(0.2, "#2a2d31");
  shell.addColorStop(1, "#17191c");
  ctx.fillStyle = shell;
  outline(0);
  ctx.fill();
  ctx.fillStyle = "#06070a";
  outline(3);
  ctx.fill();
  LEDS.forEach(([x, y], i) => {
    const lit = device.leds[i];
    const rgb = lit ? LED_RGB[lit].map((c) => Math.round(255 * c)).join() : "";
    ctx.save();
    if (lit) {
      ctx.shadowColor = `rgba(${rgb},${device.ledLevel})`;
      ctx.shadowBlur = 5 * PX;
    }
    ctx.fillStyle = lit ? `rgba(${rgb},${0.4 + 0.6 * device.ledLevel})` : "#2b2e33";
    for (let k = lit ? 3 : 1; k-- > 0; ) ctx.fillRect(x - 2.75, -y - 0.85, 5.5, 1.7);
    ctx.restore();
  });
  ctx.fillStyle = "#14161b";
  ctx.beginPath();
  ctx.arc(89.2, 15.7, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(screen, -76.2, 5.8 - 45.7, 152.4, 91.4);
  if (device.screenLevel < 1) {
    ctx.fillStyle = `rgba(0,0,0,${1 - device.screenLevel})`;
    ctx.fillRect(-76.2, 5.8 - 45.7, 152.4, 91.4);
  }
}

// ---- stills --------------------------------------------------------------------------------------------------------

const TWO_LAPS_MS = 218_000;
const STILLS: Record<string, (d: DemoDrive) => void> = {
  race: () => {},
  qualifying: (d) => d.press("pageUp"),
  engine: (d) => d.device.setPage(3),
  chassis: (d) => d.device.setPage(4),
  strategy: (d) => d.device.setPage(5),
  start: (d) => {
    d.device.setPage(6);
    d.hold.raceControl = "green";
  },
  alarms: (d) => {
    d.hold.waterC = 111;
    d.hold.tyreBar = [1.72, 1.74, 0.71, 1.69];
    d.hold.raceControl = "yellow";
    d.run(400);
  },
  menu: (d) => {
    Object.assign(d.hold, { rpm: 0, speedKmh: 0 });
    d.press("menu");
    d.press("pageDown");
    d.press("pageDown");
    d.press("select");
  },
  zoom: (d) => {
    d.hold.map = 3;
    d.run(80);
  },
  limiter: (d) => {
    d.hold.pitLimiter = true;
    d.run(80);
  },
};

function makeScreen(): HTMLCanvasElement {
  const screen = document.createElement("canvas");
  [screen.width, screen.height] = [DDU10_WIDTH, DDU10_HEIGHT];
  return screen;
}

/** PNG data URLs of a still: the screen alone and the whole unit. `extraMs` is where on the third lap it is taken */
function still(name: string, extraMs = 0): { screen: string; unit: string } {
  const drive = new DemoDrive();
  drive.run(TWO_LAPS_MS + extraMs);
  STILLS[name](drive);
  const screen = makeScreen();
  const unit = document.createElement("canvas");
  [unit.width, unit.height] = [BEZEL_W, BEZEL_H];
  drawUnit(unit.getContext("2d")!, drive.device, screen);
  return { screen: screen.toDataURL("image/png"), unit: unit.toDataURL("image/png") };
}

// ---- the live page -------------------------------------------------------------------------------------------------

function live(canvas: HTMLCanvasElement, controls: HTMLElement): void {
  [canvas.width, canvas.height] = [BEZEL_W, BEZEL_H];
  const drive = new DemoDrive();
  drive.run(TWO_LAPS_MS);
  const screen = makeScreen();
  const ctx = canvas.getContext("2d")!;
  const button = (group: string, label: string, run: () => void) => {
    let row = controls.querySelector<HTMLElement>(`[data-group="${group}"]`);
    if (!row) {
      row = document.createElement("fieldset");
      row.dataset.group = group;
      const legend = document.createElement("legend");
      legend.textContent = group;
      row.append(legend);
      controls.append(row);
    }
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", () => {
      run();
      // The menu only opens in a stationary car, so the page says what the last press did
      const status = document.getElementById("status");
      if (status) status.textContent = drive.device.menuOpen ? "Menu open" : `Page: ${drive.device.pageName}`;
    });
    row.append(b);
  };
  const toggle = (group: string, label: string, held: Partial<Ddu10Channels>) => {
    let on = false;
    button(group, label, () => {
      on = !on;
      if (on) Object.assign(drive.hold, held);
      else for (const key of Object.keys(held) as (keyof Ddu10Channels)[]) {
        delete drive.hold[key];
        if (key in RESTING) Object.assign(drive.channels, { [key]: RESTING[key] });
      }
    });
  };
  button("Pages", "Previous", () => drive.press("pageDown"));
  button("Pages", "Next", () => drive.press("pageUp"));
  const step = (key: "map" | "biasFrontPct", by: number, lo: number, hi: number) => () => {
    drive.channels[key] = Math.min(hi, Math.max(lo, drive.channels[key]! + by));
  };
  button("Settings", "Map +", step("map", 1, 1, 4));
  button("Settings", "Map −", step("map", -1, 1, 4));
  button("Settings", "Bias +", step("biasFrontPct", 0.5, 50, 65));
  button("Settings", "Bias −", step("biasFrontPct", -0.5, 50, 65));
  for (const [label, state] of [["Green", "green"], ["Yellow", "yellow"], ["Safety car", "safetyCar"], ["Red", "red"], ["Blue", "blue"], ["Chequered", "chequered"]] as [string, RaceControl][]) {
    button("Race control", label, () => (drive.channels.raceControl = state));
  }
  toggle("Alarms", "Water 111 °C", { waterC: 111 });
  toggle("Alarms", "Oil pressure", { oilBar: 1.4 });
  toggle("Alarms", "Puncture RL", { tyreBar: [1.72, 1.74, 0.71, 1.69] });
  button("Alarms", "Alarm reset", () => drive.press("alarmReset"));
  toggle("Car", "Stop", { rpm: 0, speedKmh: 0 });
  toggle("Car", "Pit limiter", { pitLimiter: true });
  button("Menu (stop the car first)", "Open / back", () => drive.press("menu"));
  button("Menu (stop the car first)", "Up", () => drive.press("pageUp"));
  button("Menu (stop the car first)", "Down", () => drive.press("pageDown"));
  button("Menu (stop the car first)", "Select", () => drive.press("select"));
  RS5_DTM_DDU10.brightness.forEach(([screenPct], i) => button("Brightness", `${screenPct}%`, () => drive.device.setBrightness(i + 1)));

  let last = performance.now();
  let drawn = 0;
  const frame = (t: number) => {
    let dt = Math.min(100, t - last);
    last = t;
    for (; dt > 0; dt -= 8) drive.step(Math.min(8, dt));
    if (t - drawn >= 45) {
      drawn = t;
      drawUnit(ctx, drive.device, screen);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** What a switched-off alarm's channel goes back to */
const RESTING: Partial<Ddu10Channels> = { waterC: 88, tyreBar: [1.72, 1.74, 1.68, 1.69], pitLimiter: false };

declare global {
  interface Window {
    ddu10: { still: typeof still; names: string[] };
  }
}
window.ddu10 = { still, names: Object.keys(STILLS) };
const canvas = document.getElementById("unit");
const controls = document.getElementById("controls");
if (canvas instanceof HTMLCanvasElement && controls) live(canvas, controls);
