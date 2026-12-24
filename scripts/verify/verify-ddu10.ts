/**
 * The DDU 10 (src/lib/render/ddu10) against the rules of Bosch's operation manual (chapters 9 and 17).
 *
 *   npx tsx scripts/verify/verify-ddu10.ts
 *
 * - Page and brightness switches: a channel at n - 0.5 up to n + 0.5 is position n; the last position holds above that.
 * - Page buttons act once a press and wrap round.
 * - Alarms: one message at a time in an area, several take turns every 1.5 s; the minimum display time; a reset puts
 *   away only the message on show, which stays away until a page change or, with a retrigger lock, until the lock is
 *   over and the condition comes true anew.
 * - Conditional formatting and the shift lights hold until the value is back by their hysteresis.
 * - LED patterns: the higher one covers the lower ones, and transparent LEDs let these show.
 * - The menu stays shut while its close condition is true, and a menu-triggered event lasts 100 ms.
 * - Lap trigger: best and last laps, the running difference, and a prediction that moves only when a segment ends.
 * - The RS 5's own set-up: every page and alarm draws with every channel and with only the needed ones, every
 *   character it writes has a glyph, no element leaves the screen, and the shift lights rise in every gear.
 */
import { readFileSync } from "node:fs";
import { Ddu10, DDU10_HEIGHT, DDU10_WIDTH, LED_COUNT, formatLapTime, switchPosition, type Ddu10Channels, type Ddu10Config } from "../../src/lib/render/ddu10/device";
import { LapTrigger } from "../../src/lib/render/ddu10/lap-trigger";
import { RS5_DTM_DDU10, RS5_DTM_SHIFT_RPM } from "../../src/lib/render/ddu10/rs5-dtm-pages";
import { hasGlyph, type Ctx2D } from "../../src/lib/render/ddu10/stroke-font";

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === "" ? "" : `: ${JSON.stringify(detail)}`}`);
}

const BASE: Ddu10Channels = { rpm: 6000, gear: 3, speedKmh: 150, lapCount: 0, lapTimeMs: 5000, lapFraction: 0.1 };

/** A stand-in canvas that notes the text strokes' reach and any number that isn't one */
function spyContext(): { ctx: Ctx2D; bad: () => number; calls: () => number } {
  let bad = 0;
  let calls = 0;
  const gradient = { addColorStop: (k: number) => void (k >= 0 && k <= 1 ? 0 : bad++) };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_, key) => (...args: unknown[]) => {
      calls++;
      if (args.some((a) => typeof a === "number" && !Number.isFinite(a))) bad++;
      return String(key).startsWith("create") ? gradient : undefined;
    },
    set: () => true,
  });
  return { ctx: ctx as unknown as Ctx2D, bad: () => bad, calls: () => calls };
}

const quiet: Ddu10Config = {
  pages: [1, 2, 3].map((n) => ({ name: String(n), elements: [] })),
  pageSets: [{ name: "ALL", pages: [0, 1, 2] }, { name: "ONE", pages: [2] }],
  allPages: [],
  alarms: [[], [], [], []],
  leds: ["shift"],
  shiftLights: { steps: [{ leds: ["green"] }, { leds: ["green", "red"] }], thresholds: [[5000, 6000], [7000, 8000]], hysteresisRpm: 100 },
  brightness: [[10, 5], [100, 100]],
  menu: { title: "MENU", items: [{ name: "GO", event: "go" }, { name: "RESTART", pageSet: 1 }] },
  menuBlocked: (r) => r.rpm > 300,
};

// ---- switches ------------------------------------------------------------------------------------------------------
check("switch positions round at n - 0.5", [0, 1, 1.49, 1.5, 2.49, 2.5, 40].map((v) => switchPosition(v, 12)).join() === "1,1,1,2,2,3,12");
{
  const d = new Ddu10(quiet);
  const names: string[] = [];
  for (let i = 0; i < 4; i++) {
    d.update(BASE, i * 20, { pageUp: true });
    d.update(BASE, i * 20 + 5, { pageUp: true });
    names.push(d.pageName);
    d.update(BASE, i * 20 + 10);
  }
  d.update(BASE, 100, { pageDown: true });
  check("page buttons act once a press and wrap", names.join() === "2,3,1,2" && d.pageName === "1", names);
  d.setBrightness(1);
  check("the brightness switch sets screen and LEDs", d.screenLevel === 0.1 && d.ledLevel === 0.05);
}

// ---- alarms --------------------------------------------------------------------------------------------------------
{
  const on = { a: false, b: false };
  const d = new Ddu10({
    ...quiet,
    alarms: [[], [], [], [
      { text: "A <value>", when: () => on.a, value: () => 1.26, decimals: 1, color: "#ff0000", minDisplayMs: 400 },
      { text: "B", when: () => on.b, color: "#ff0000", resettable: true },
    ]],
  });
  const shown = (t: number, buttons = {}) => (d.update(BASE, t, buttons), d.alarmTexts[3]);
  on.a = true;
  check("an alarm shows its value", shown(0) === "A 1.3");
  on.a = false;
  check("it stays for its minimum time", shown(300) === "A 1.3" && shown(400) === null);
  on.a = on.b = true;
  check("active alarms take turns every 1.5 s", [3000, 4499, 4500, 5999, 6000].map((t) => shown(t)).join() === "A 1.3,A 1.3,B,B,A 1.3");
  shown(6100, { alarmReset: true });
  check("a reset leaves an alarm that can't be put away", shown(6200) === "A 1.3" && shown(7600) === "B");
  shown(7700, { alarmReset: true });
  on.a = false;
  check("a reset puts away the one on show", shown(7800) === null);
  on.b = false;
  shown(7900);
  on.b = true;
  check("and it stays away when the condition comes back", shown(8000) === null);
  shown(8100, { pageUp: true });
  check("until the page changes", shown(8200) === "B");
}
{
  let on = true;
  const d = new Ddu10({ ...quiet, alarms: [[{ text: "C", when: () => on, color: "#ff0000", resettable: true, retriggerLockMs: 1000 }], [], [], []] });
  const shown = (t: number, buttons = {}) => (d.update(BASE, t, buttons), d.alarmTexts[0]);
  shown(0);
  shown(10, { alarmReset: true });
  on = false;
  shown(20);
  on = true;
  check("a retrigger lock holds the alarm back", shown(500) === null && shown(1500) === null);
  on = false;
  shown(1600);
  on = true;
  check("after the lock a new alarm counts", shown(1700) === "C");
  on = false;
  check("and goes when its condition does", shown(1800) === null);
}
{
  const d = new Ddu10({ ...quiet, alarms: [[{ text: "D", when: () => true, color: "#ff0000", resettable: true, autoResetMs: 700 }], [], [], []] });
  d.update(BASE, 0);
  const before = d.alarmTexts[0];
  d.update(BASE, 700);
  check("auto reset puts an alarm away while its condition lasts", before === "D" && d.alarmTexts[0] === null);
}

// ---- LEDs ----------------------------------------------------------------------------------------------------------
{
  const d = new Ddu10(quiet);
  const lit = (rpm: number, gear = 1) => (d.update({ ...BASE, rpm, gear }, 0), d.leds.filter(Boolean).length);
  check("shift lights hold by their hysteresis", [4999, 5000, 6000, 5950, 5899, 4901, 4899].map((n) => lit(n)).join() === "0,1,2,2,1,1,0");
  check("shift lights follow the gear", lit(6500, 2) === 0 && lit(7500, 6) === 1);
}
{
  const d = new Ddu10({ ...quiet, leds: [{ when: () => true, on: ["red", null] }, { when: () => true, on: ["blue", "blue"], off: ["green", "green"], blinkHz: 1 }] });
  d.update(BASE, 0);
  const first = d.leds.slice(0, 2).join();
  d.update(BASE, 500);
  check("a higher pattern covers, transparent LEDs let through", first === "red,blue" && d.leds.slice(0, 2).join() === "red,green", [first, d.leds]);
}

// ---- menu ----------------------------------------------------------------------------------------------------------
{
  const seen: number[] = [];
  let now = 0;
  const d = new Ddu10({
    ...quiet,
    allPages: [{ rect: { x: 0, y: 0, w: 1, h: 1 }, spec: { kind: "text", size: 1 }, value: (r) => (r.events.has("go") && seen.push(now), 0) }],
  });
  const step = (t: number, buttons = {}, rpm = 0) => d.update({ ...BASE, rpm }, (now = t), buttons);
  step(0, { menu: true }, 5000);
  check("the menu stays shut while its close condition is true", !d.menuOpen);
  step(10);
  step(20, { menu: true });
  const opened = d.menuOpen;
  step(30, { select: true });
  for (let t = 40; t < 200; t += 10) step(t);
  check("a menu event is true for 100 ms", opened && seen[0] === 40 && seen[seen.length - 1] === 120, seen);
  step(210, {}, 5000);
  check("an open menu closes with the condition", !d.menuOpen);
  step(220);
  step(230, { menu: true });
  step(240);
  step(250, { pageDown: true });
  step(260, { select: true });
  check("a page set brings its own pages", d.pageName === "3" && !d.menuOpen);
}

// ---- lap trigger ---------------------------------------------------------------------------------------------------
{
  const trigger = new LapTrigger(10);
  const lap = (n: number, ms: number, until = 1, valid = true) => {
    for (let f = 0; f < until - 1e-9; f += 0.001) trigger.update({ lapCount: n, lapTimeMs: f * ms, lapFraction: f, lastLapMs: null, lapValid: valid });
  };
  lap(0, 100_000);
  lap(1, 90_000);
  lap(2, 80_000, 1, false);
  lap(3, 91_000, 0.55);
  const out = trigger.out;
  check("best and last laps, a spoilt lap never the best", Math.abs(out.bestMs! - 90_000) < 200 && Math.abs(out.lastMs! - 80_000) < 200 && out.lap === 3, out);
  check("the running difference", Math.abs(out.diffBestMs! - 549) < 12, out.diffBestMs);
  check("the prediction is the best lap and the segments' loss", Math.abs(out.predictedMs! - out.bestMs! - 500) < 12, out.predictedMs! - out.bestMs!);
  check("the last segment's loss", Math.abs(out.segmentDiffMs! - 100) < 12, out.segmentDiffMs);
  const held = out.predictedMs;
  trigger.update({ lapCount: 3, lapTimeMs: 52_000, lapFraction: 0.57 });
  check("the prediction waits for the segment to end", out.predictedMs === held && out.diffBestMs! > 600);
  trigger.resetBest();
  check("resetting the best lap clears what hangs on it", out.bestMs === null && out.predictedMs === null && out.diffBestMs === null);
}
check("lap times carry over at the minute", formatLapTime(59_999.6) === "1:00.000" && formatLapTime(88_405) === "1:28.405" && formatLapTime(null) === "-:--.---");

// ---- the RS 5's set-up ---------------------------------------------------------------------------------------------
{
  const full: Ddu10Channels = {
    ...BASE, raceLap: 14, raceLaps: 36, position: 3, raceControl: "green", pitLimiter: false,
    p2pLeft: 12, p2pReady: true, p2pActive: false, drsLeft: 30, drsLeftLap: 2, drsReady: true, drsOpen: false,
    map: 2, antiLag: true, biasFrontPct: 58.5, boostBar: 3.4, waterC: 90, oilC: 105, oilBar: 5.5, fuelBar: 5.8, gearboxC: 110,
    batteryV: 13.8, fuelFlowKgH: 90, fuelKg: 50, tyreBar: [1.7, 1.7, 1.7, 1.7], tyreC: [90, 90, 90, 90], brakeC: [500, 500, 450, 450],
  };
  const trouble: Ddu10Channels = { ...full, waterC: 120, oilC: 150, oilBar: 1, fuelBar: 2, gearboxC: 150, batteryV: 11, fuelKg: 1, tyreBar: [0.5, 0.5, 0.5, 0.5], brakeC: [990, 990, 990, 990] };
  for (const [name, c] of [["every channel", full], ["only the needed channels", BASE], ["everything going wrong", trouble]] as const) {
    const d = new Ddu10(RS5_DTM_DDU10);
    const spy = spyContext();
    const perPage: number[] = [];
    for (let p = 1; p <= RS5_DTM_DDU10.pages.length; p++) {
      d.setPage(p);
      for (let t = 0; t < 12_000; t += 250) d.update(c, p * 20_000 + t), d.draw(spy.ctx);
      perPage.push(spy.calls());
    }
    check(`every page draws with ${name}`, spy.bad() === 0 && perPage.every((n, i) => n > (perPage[i - 1] ?? 0)), spy.bad());
  }
  const quietCar = new Ddu10(RS5_DTM_DDU10);
  quietCar.update(full, 0);
  check("a healthy car raises no alarm", quietCar.alarmTexts.every((t) => t === null), quietCar.alarmTexts);
  quietCar.update({ ...BASE, rpm: 0, speedKmh: 0 }, 10);
  check("nor does a stopped one", quietCar.alarmTexts.every((t) => t === null), quietCar.alarmTexts);

  const outside = [...RS5_DTM_DDU10.pages.flatMap((p) => p.elements), ...RS5_DTM_DDU10.allPages].filter(
    ({ rect: r }) => r.x < 0 || r.y < 0 || r.x + r.w > DDU10_WIDTH || r.y + r.h > DDU10_HEIGHT
  );
  check("no element leaves the screen", outside.length === 0, outside);
  const words = JSON.stringify(RS5_DTM_DDU10, (_, v) => (typeof v === "function" ? undefined : v));
  const texts = [...words.matchAll(/"(?:title|unit|text|name)":"([^#"][^"]*)"/g)].map((m) => m[1]).join("");
  const missing = [...new Set(texts)].filter((ch) => ch !== " " && !hasGlyph(ch));
  check("every character has a glyph", missing.length === 0, missing);
  check("at most twelve pages and six brightness steps", RS5_DTM_DDU10.pages.length <= 12 && RS5_DTM_DDU10.brightness.length === 6);
  const { steps, thresholds } = RS5_DTM_DDU10.shiftLights;
  check("a threshold for each shift light step, rising", thresholds.every((row) => row.length === steps.length && row.every((n, i) => !i || n > row[i - 1])), thresholds);
  const toml = readFileSync(new URL("../cars/audi_rs5_dtm/physics.toml", import.meta.url), "utf8");
  const upshift = /^upshift_rpm = \[([^\]]+)\]/m.exec(toml)?.[1].split(",").map(Number);
  check("the shift lights come on where physics.toml shifts", !!upshift && upshift.join() === RS5_DTM_SHIFT_RPM.slice(0, 5).join(), upshift);
  const rows = RS5_DTM_DDU10.leds.flatMap((p) => (p === "shift" ? [] : [p.on, ...(p.off ? [p.off] : [])]));
  check("every LED pattern covers the twenty LEDs", rows.every((r) => r.length === LED_COUNT));
}

console.log(failures ? `\n${failures} failed` : "\nAll DDU 10 checks passed");
process.exitCode = failures ? 1 : 0;
