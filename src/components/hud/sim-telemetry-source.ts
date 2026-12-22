/**
 * The canvas layer's source (hud-canvas-layer.ts `HudCanvasSource`) under the TS physics, for the Telemetry layout:
 * the car's telemetry as it is now, sampled once a display frame into the same 4 s trace rings a V4 runtime keeps,
 * with the rev range the driving layouts use. Under V4 the layout draws from the `SabHudRuntime` itself.
 *
 * No DOM, no React, no three.js; no allocation per sample.
 */
import type { CarTelemetry } from "@/types/f1";
import { TRACE_LEN, createSabHudSnapshot, type SabHudSnapshot } from "./sab-hud-source";
import type { HudCanvasSource } from "./hud-canvas-layer";

export class TelemetryCanvasSource implements HudCanvasSource {
  readonly raw: SabHudSnapshot = createSabHudSnapshot();
  private t: CarTelemetry;

  constructor(
    private readonly read: () => CarTelemetry,
    private readonly revRange: (t: CarTelemetry) => readonly [number, number]
  ) {
    this.t = read();
  }

  getSnapshot = (): CarTelemetry => this.t;

  /** The layer is driven by `sample()`, not by a subscription */
  subscribe = (): (() => void) => () => {};

  /** One display frame: the telemetry now, one sample of each trace, and a new tick for the layer */
  sample(): CarTelemetry {
    const t = this.read();
    this.t = t;
    const r = this.raw;
    r.tickSeq++;
    const [, redline] = this.revRange(t);
    r.redlineRpm = redline;
    r.shiftRpm = 0;
    for (let c = 0; c < 4; c++) r.brakeDiscTempC[c] = t.brakeTempsC[c];
    const tr = r.traces;
    const at = tr.head;
    tr.throttle[at] = t.throttle;
    tr.brake[at] = t.brake;
    tr.steer[at] = t.steering;
    tr.latG[at] = t.lateralG;
    tr.lonG[at] = t.longitudinalG;
    tr.head = (at + 1) % TRACE_LEN;
    if (tr.count < TRACE_LEN) tr.count++;
    return t;
  }
}
