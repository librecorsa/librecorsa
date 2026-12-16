/**
 * The tyre temperatures V4's driving HUD shows (sab-hud-source.ts) and how its canvas layer colours them
 * (hud-canvas-layer.ts), from HUD frames written as V4 writes them:
 *
 *  1. The share of the surface in the grip temperature, and the tread bulk's heat capacity, are V4's (lc-sim
 *     helpers.rs), and V4 reads its grip and writes its HUD frame as the HUD takes it back out (substep.rs,
 *     thermal.rs, lc-ai world.rs). Every car V4 drives has brush tyres; each car's compounds agree on the tread bulk's
 *     capacity share, which the page gives the HUD per car (the F1 2007 car's is its own, the rest the default).
 *  2. A GT3 Medium (80-95 °C) at surface 60 °C over a 95 °C tread bulk grips near its best (84.5 °C): the HUD reads it
 *     in its window, in the window's colour, where the old 0.6 / 0.4 reading said 72 °C, cold.
 *  3. Wets and inters at their peak read in their window's colour, not cold; a strip's own surface still shows.
 *  4. The colours follow the fitted compound's window as the page's telemetry gives it (a pit stop's new compound), and
 *     the other tyre widgets' default without one.
 *  5. A tyre at one temperature through reads that temperature; a tyre that is not a brush tyre, its surface; the F1
 *     2007 car, with its own tread bulk capacity, its grip temperature.
 *  6. The live game's HUD is untouched: the TS car still reports its own 0.6 / 0.4 figure, the TS car's grip reads the
 *     same share from the same place, and the V4 HUD's runtime and canvas layer are made only by V4's drive controller
 *     and V4's canvas overlay, on V4's runtime.
 *
 * Run: npx tsx src/components/hud/v4-tyre-grip-temp-test.ts
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { CarTelemetry } from "@/types/f1";
import { HudFrame, HudFrameView } from "@/lib/sim/transport/abi";
import { GRIP_TEMP_SURFACE_SHARE, TYRE_SUBSURFACE_CAPACITY_SHARE, gripTempC, tyreGripLayers, v4TreadBulkMeanC, type TyreGripLayers } from "@/lib/sim/tyre-grip-temp";
import { serializeCarConfigJson, v4HudTyreGrip } from "@/lib/v4-session-adapter";
import { SabHudRuntime } from "./sab-hud-source";
import { HudCanvasLayer, type Canvas2DLike } from "./hud-canvas-layer";
import { tyreHeatColor } from "./hud-format";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "../../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const F = HudFrame.f;

type Window = [number, number];
/** A built-in V4 car's compound windows by slot (crates/lc-sim/data) */
function windows(car: string): Record<string, Window> {
  const d = JSON.parse(read(`crates/lc-sim/data/${car}.json`)) as {
    compoundSlots: Record<string, string>;
    tyreCompounds: Record<string, { thermalData: { optimalTempC: Window } }>;
  };
  const out: Record<string, Window> = {};
  for (const [slot, name] of Object.entries(d.compoundSlots)) out[slot] = d.tyreCompounds[name].thermalData.optimalTempC;
  return out;
}
const amg = windows("amg_gt3");
const lc26 = windows("lc26_tuned");

/** Keeps the colour of every tyre strip drawn (the strips: a third of 22 % of the widget wide, less a pixel, 30 % high) */
class StripCtx implements Canvas2DLike {
  fillStyle: unknown = "";
  strokeStyle: unknown = "";
  lineWidth = 1;
  font = "";
  textAlign = "left";
  textBaseline = "alphabetic";
  globalAlpha = 1;
  direction = "inherit";
  strips: string[] = [];
  texts: string[] = [];
  constructor(private readonly stripW: number, private readonly stripH: number) {}
  save(): void {}
  restore(): void {}
  clearRect(): void {}
  fillRect(_x: number, _y: number, w: number, h: number): void {
    if (Math.abs(w - this.stripW) < 1e-6 && Math.abs(h - this.stripH) < 1e-6) this.strips.push(String(this.fillStyle));
  }
  strokeRect(): void {}
  beginPath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  arc(): void {}
  closePath(): void {}
  fill(): void {}
  stroke(): void {}
  fillText(text: string): void {
    this.texts.push(text);
  }
}

/** One HUD frame, a V4 runtime on it with the page's telemetry giving the window, and its canvas layer */
function rig(window: Window | undefined, layers: TyreGripLayers | null = null) {
  const buf = new ArrayBuffer(HudFrame.size);
  const fv = new HudFrameView(buf, 0);
  const rt = new SabHudRuntime(buf, { speedKmh: 0 } as unknown as CarTelemetry, { scheduler: null });
  const page = { tireOptimalTempC: window } as unknown as CarTelemetry;
  rt.setSessionSource(() => page);
  rt.setTyreGrip(layers);
  // (the canvas layer draws its widgets wherever its layout puts them: only the tyre strips are kept)
  const probe = new HudCanvasLayer(new StripCtx(0, 0), rt, 1280, 720);
  const r = probe.layout.tyres!;
  const ctx = new StripCtx((r.w * 0.22) / 3 - 1, r.h * 0.3);
  const layer = new HudCanvasLayer(ctx, rt, 1280, 720);
  let tick = 0;
  /**
   * Every corner as V4 writes it (lc-sim thermal.rs, lc-ai world.rs): each strip's surface (inner, mid, outer), the
   * liner under the tread in every bulk slot, and in the carcass slot the tread bulk's mean and the liner by their heat
   * capacities
   */
  const frame = (surf: [number, number, number], bulkC: number, linerC: number) => {
    const subCap = layers?.subShare ?? TYRE_SUBSURFACE_CAPACITY_SHARE;
    const coreCap = 1;
    for (let c = 0; c < 4; c++) {
      for (let s = 0; s < 3; s++) {
        fv.set(F.tyre_surface_temp_c, surf[s], c * 3 + s);
        fv.set(F.tyre_bulk_temp_c, linerC, c * 3 + s);
      }
      fv.set(F.tyre_carcass_temp_c, (subCap * bulkC + coreCap * linerC) / (subCap + coreCap), c);
    }
    fv.set(F.tick_seq, ++tick);
    rt.poll();
    ctx.strips.length = 0;
    ctx.texts.length = 0;
    layer.draw();
    return { t: rt.getSnapshot(), strips: ctx.strips.slice(), labels: ctx.texts.slice(0, 4) };
  };
  return { frame, page, rt };
}

const ideal = (w: Window) => tyreHeatColor((w[0] + w[1]) / 2, w);
const inWindow = (tC: number, w: Window) => tC >= w[0] && tC <= w[1];

// 1. V4's numbers and the frame's layout
{
  const helpers = read("crates/lc-sim/src/vehicle/helpers.rs");
  const share = /pub const GRIP_TEMP_SURFACE_SHARE: f64 = ([0-9.]+);/.exec(helpers)?.[1];
  check("the surface's share is V4's (lc-sim GRIP_TEMP_SURFACE_SHARE)", share !== undefined && Number(share) === GRIP_TEMP_SURFACE_SHARE, `Rust ${share}, TS ${GRIP_TEMP_SURFACE_SHARE}`);
  const sub = /c_sub: th\.subsurface_heat_capacity\.unwrap_or\(([0-9.]+) \* th\.core_heat_capacity\)/.exec(helpers)?.[1];
  check("the tread bulk's default capacity share is V4's (lc-sim tyre_layers)", sub !== undefined && Number(sub) === TYRE_SUBSURFACE_CAPACITY_SHARE, `Rust ${sub}, TS ${TYRE_SUBSURFACE_CAPACITY_SHARE}`);
  const substep = read("crates/lc-sim/src/vehicle/substep.rs");
  check(
    "V4's grip is read per strip at carcass + share × (surface - carcass), the share on a brush tyre only",
    /let k = if tyre\.brush\.is_some\(\) \{ GRIP_TEMP_SURFACE_SHARE \} else \{ 1\.0 \};/.test(substep) &&
      [0, 1, 2].every((b) => substep.includes(`tyre.thermal.evaluate(w.band_carcass_temps_c[${b}] + k * (w.band_temps_c[${b}] - w.band_carcass_temps_c[${b}]))`))
  );
  const thermal = read("crates/lc-sim/src/vehicle/thermal.rs");
  check(
    "V4 writes back: the strips' carcass the tread bulk, the liner on every strip, the wheel's carcass the two by capacity",
    thermal.includes("w.band_carcass_temps_c = c.t_bulk;") &&
      thermal.includes("w.band_core_temps_c = [c.t_carcass; 3];") &&
      thermal.includes("w.core_temp_c = (sub_cap * (c.t_bulk[0] + c.t_bulk[1] + c.t_bulk[2]) / 3.0 + core_cap * c.t_carcass) / (sub_cap + core_cap);")
  );
  const world = read("crates/lc-ai/src/world.rs");
  check(
    "the HUD frame carries the strips' surface, the liner and the wheel's carcass (not the strips' tread bulk)",
    world.includes("h.tyre_surface_temp_c[i] = x.band_temps_c.map(|c| c as f32);") &&
      world.includes("h.tyre_bulk_temp_c[i] = x.band_core_temps_c.map(|c| c as f32);") &&
      world.includes("h.tyre_carcass_temp_c[i] = x.core_temp_c as f32;") &&
      !world.includes("band_carcass_temps_c")
  );
  for (const car of ["amg_gt3", "lc26_tuned"]) {
    const json = read(`crates/lc-sim/data/${car}.json`);
    const curves = [...json.matchAll(/"curve": *"([a-z_]+)"/g)].map((m) => m[1]);
    check(`${car}: every tyre a brush tyre, none with a tread bulk capacity of its own`, curves.length > 0 && curves.every((c) => c === "brush") && !json.includes("subsurfaceHeatCapacity"), curves.join(","));
  }
}

{
  const adapter = read("src/lib/v4-session-adapter.ts");
  const ids = [...adapter.matchAll(/^\s+"?([a-z0-9-]+)"?: [A-Z0-9_]+_CONFIG as unknown as CarPhysicsConfig,$/gm)].map((m) => m[1]);
  const odd: string[] = [];
  for (const id of ids) {
    const json = JSON.parse(serializeCarConfigJson(id as never)) as { tyreCompounds: Record<string, Parameters<typeof tyreGripLayers>[0]> };
    const given = v4HudTyreGrip(id as never);
    for (const [name, c] of Object.entries(json.tyreCompounds)) {
      const l = tyreGripLayers(c);
      if (!given || !l.brush || l.brush !== given.brush || Math.abs(l.subShare - given.subShare) > 1e-12) odd.push(`${id}/${name}: ${JSON.stringify(l)} vs ${JSON.stringify(given)}`);
    }
  }
  check(`every car V4 drives (${ids.length}): brush tyres, its compounds agreeing with what the HUD is given`, ids.length >= 30 && odd.length === 0, odd.slice(0, 3).join(" | "));
  const f07 = v4HudTyreGrip("f1-2007");
  check("the F1 2007 car's tread bulk share is its own (31.1 / 2000), the AMG's the default", f07 !== null && Math.abs(f07.subShare - 31.1 / 2000) < 1e-12 && v4HudTyreGrip("amg-gt3")?.subShare === TYRE_SUBSURFACE_CAPACITY_SHARE);
  check(
    "the page gives the HUD the driven car's tyres",
    /hud\.setTyreGrip\(v4HudTyreGrip\(this\.spawnedVehicle \?\? this\.opts\.car\(\)\.vehicle\)\);/.test(adapter)
  );
}

// 2. A GT3 Medium at surface 60 °C over a 95 °C tread bulk
{
  const w = amg.medium;
  check("the GT3 Medium's window is 80-95 °C", w[0] === 80 && w[1] === 95, JSON.stringify(w));
  const { frame } = rig(w);
  const { t, strips, labels } = frame([60, 60, 60], 95, 90);
  const want = 95 + GRIP_TEMP_SURFACE_SHARE * (60 - 95);
  check("reads near its grip temperature (84.5 °C)", Math.abs(t.tireTempsC[0] - want) <= 0.5 && t.tireTempsC.every((x) => x === t.tireTempsC[0]), `${t.tireTempsC.join(",")}`);
  check("... in its window", t.tireTempsC.every((x) => inWindow(x, w)) && t.tireBandTempsC!.every((b) => b.every((x) => inWindow(x, w))), JSON.stringify(t.tireBandTempsC));
  check("... every strip in the window's colour", strips.length === 12 && strips.every((s) => s === ideal(w)), `${strips[0]} vs ${ideal(w)}`);
  check("... the label says so", labels.every((l) => l === String(t.tireTempsC[0])), labels.join(","));
  const old = 0.6 * 60 + 0.4 * 90;
  check("(the old 0.6 / 0.4 reading of the same frame said cold: 72 °C)", old < w[0], `${old}`);
}

// 3. Wets and inters at their peak
{
  for (const [car, ws] of [
    ["GT3", amg],
    ["LC26", lc26],
  ] as const) {
    for (const slot of ["wet", "intermediate"]) {
      const w = ws[slot];
      const mid = (w[0] + w[1]) / 2;
      const { frame } = rig(w);
      // the tread a little under its peak, the surface a little over it
      const { t, strips } = frame([mid + 1, mid + 2, mid + 3], mid - 1, mid - 3);
      check(
        `${car} ${slot} (${w[0]}-${w[1]} °C) at its peak: in its window, in the window's colour`,
        t.tireTempsC.every((x) => inWindow(x, w)) && strips.length === 12 && strips.every((s) => s === ideal(w)),
        `${t.tireTempsC.join(",")} ${strips[0]}`
      );
      check(`... not cold`, !strips.includes(tyreHeatColor(w[0] - 10, w)));
    }
  }
  const { frame } = rig(amg.wet);
  const { t } = frame([40, 50, 60], 45, 44);
  // FL (a left wheel): its inner strip is on its right as seen from behind; FR: on its left
  check(
    "each strip keeps its own surface (a hotter outer strip reads hotter)",
    t.tireBandTempsC![1][0] < t.tireBandTempsC![1][1] && t.tireBandTempsC![1][1] < t.tireBandTempsC![1][2] && t.tireBandTempsC![0][0] > t.tireBandTempsC![0][2],
    JSON.stringify(t.tireBandTempsC)
  );
}

// 4. The window the colours follow
{
  const { frame, page } = rig(amg.wet);
  const a = frame([46, 46, 46], 46, 46);
  (page as { tireOptimalTempC?: Window }).tireOptimalTempC = amg.medium;
  const b = frame([46, 46, 46], 46, 46);
  check("a wet at 46 °C in its window's colour, the same tyre once Mediums are fitted cold", a.strips.every((s) => s === ideal(amg.wet)) && b.strips.every((s) => s === tyreHeatColor(46, amg.medium)) && b.strips[0] !== a.strips[0]);
  check("... and the number the same", a.t.tireTempsC[0] === 46 && b.t.tireTempsC[0] === 46);
  check("the window is the page's", b.t.tireOptimalTempC === amg.medium);
  const none = rig(undefined).frame([95, 95, 95], 95, 95);
  check("no window given: the other tyre widgets' default (85-105 °C)", none.strips.every((s) => s === tyreHeatColor(95)), none.strips[0]);
  const hot = rig(amg.medium).frame([120, 120, 120], 110, 100);
  check("above the window: not the window's colour", hot.strips.every((s) => s === tyreHeatColor(hot.t.tireBandTempsC![0][0], amg.medium) && s !== ideal(amg.medium)));
}

// 5. A tyre at one temperature; a tyre that is not a brush tyre
{
  const spawn = rig(amg.medium).frame([28, 28, 28], 28, 28);
  check("a tyre at 28 °C through (a cold spawn) reads 28 °C", spawn.t.tireTempsC.every((x) => x === 28) && spawn.t.tireBandTempsC!.every((b) => b.every((x) => x === 28)), spawn.t.tireTempsC.join(","));
  check("the tread bulk's mean comes back out of the wheel's carcass", Math.abs(v4TreadBulkMeanC((0.62 * 95 + 90) / 1.62, 90) - 95) < 1e-9);
  check("not a brush tyre: its surface", gripTempC(95, 60, false) === 60 && gripTempC(95, 60) === 95 + GRIP_TEMP_SURFACE_SHARE * (60 - 95));
}

{
  const f07 = v4HudTyreGrip("f1-2007")!;
  const { t } = rig(undefined, f07).frame([60, 60, 60], 95, 90);
  check("the F1 2007 car (its own bulk share) at surface 60 / tread 95 reads 84.5 °C", Math.abs(t.tireTempsC[0] - 84.5) <= 0.5, t.tireTempsC.join(","));
  const off = rig(undefined, f07);
  off.rt.setTyreGrip(null);
  const wrong = off.frame([60, 60, 60], 95, 90);
  check("(read with the default share it would be off by over 2 °C)", Math.abs(wrong.t.tireTempsC[0] - 84.5) > 2, `${wrong.t.tireTempsC[0]}`);
  const flat = rig(undefined, { brush: false, subShare: 0.62 }).frame([60, 61, 62], 95, 90);
  check("a car without brush tyres: its surface", flat.t.tireTempsC[0] === 61 && flat.t.tireBandTempsC![1].join(",") === "60,61,62", JSON.stringify(flat.t.tireBandTempsC));
}

// 6. The live game's HUD
{
  const sim = read("src/lib/sim/f12026-car/F12026CarSim.ts");
  check("the TS car still reports its own 0.6 / 0.4 tyre figure", (sim.match(/0\.6 \* w\.surfaceTempC \+ 0\.4 \* w\.coreTempC/g) ?? []).length === 2);
  const vp = read("src/lib/sim/f12026-car/VehiclePhysics.ts");
  check(
    "the TS car's grip reads the share, and its layers the bulk's capacity, from tyre-grip-temp.ts (none of its own)",
    vp.includes("import { GRIP_TEMP_SURFACE_SHARE, TYRE_SUBSURFACE_CAPACITY_SHARE } from '../tyre-grip-temp';") &&
      !/const GRIP_TEMP_SURFACE_SHARE\s*=/.test(vp) &&
      vp.includes("cSub: th.subsurfaceHeatCapacity ?? TYRE_SUBSURFACE_CAPACITY_SHARE * th.coreHeatCapacity,")
  );
  const makers: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = path.join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e) && !/-test\.tsx?$/.test(e) && /new (SabHudRuntime|HudCanvasLayer)\(/.test(readFileSync(p, "utf8"))) makers.push(path.relative(root, p));
    }
  };
  walk(path.join(root, "src"));
  const hud = read("src/components/F1TelemetryHud.tsx");
  check(
    "the V4 HUD's runtime is made only by V4's drive controller, the canvas layer by the canvas overlay and the Telemetry layout (on V4's runtime under V4), and no driving layout mounts the overlay",
    makers.join(",") === "src/components/hud/V4HudCanvasOverlay.tsx,src/components/hud/sim-telemetry-painter.ts,src/lib/v4-drive-controller.ts" &&
      !/<V4HudCanvasOverlay\b/.test(hud) &&
      /sabHud=\{props\.sabHud \?\? null\}/.test(hud),
    makers.join(",")
  );
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
