/**
 * The cars and driver layers of the slide audit (crates/lc-ai/tests/slide_audit.rs), as the page sends them to V4: each
 * car's envelope (config, garage, id) and its `set_driver_aids` JSON for the default controller settings at the Semi-pro
 * and Pro dials.
 *
 *   npx tsx scripts/physics/slide-audit-cars.ts <out folder> <car> …
 */
import { mkdirSync, writeFileSync } from "node:fs";
import type { VehicleModelId } from "../../src/types/f1";
import { serializeCarConfigEnvelopeJson, serializeDriverAidsJson, DEFAULT_RIM_STEER_RATIO } from "../../src/lib/v4-aids-serializer";
import { VEHICLE_MODELS } from "../../src/lib/cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../../src/lib/settings/player-settings";

const [out, ...cars] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
for (const c of cars as VehicleModelId[]) {
  const profile = VEHICLE_MODELS[c].simProfile!;
  const aids: Record<string, unknown> = {};
  for (const preset of ["semi_pro", "pro"] as const) {
    const d = profile.assistDials[preset];
    const levels = { tcLevel: d.tcLevel, tc2Level: d.tc2Level, tcSlipAngleLevel: d.tcSlipAngleLevel ?? 0, absLevel: d.absLevel };
    aids[preset] = JSON.parse(serializeDriverAidsJson(c, { ...DEFAULT_PLAYER_SETTINGS, assistPreset: preset }, levels, true, true));
  }
  const lockDeg = profile.config.chassis.maxRoadWheelDeg;
  writeFileSync(`${out}/${c}.json`, serializeCarConfigEnvelopeJson(c));
  writeFileSync(`${out}/${c}.aids.json`, JSON.stringify({ lockDeg, steerRatio: profile.steerRatio ?? DEFAULT_RIM_STEER_RATIO, aids }));
  const p = aids.semi_pro as { levels: unknown; steering: { controller: unknown }; car: { tc_slip_angle_dial: boolean; factory_tc: boolean } };
  console.log(c, "lock", lockDeg, "ratio", profile.steerRatio, "semi", JSON.stringify(p.levels), "pro", JSON.stringify((aids.pro as { levels: unknown }).levels), "dial", p.car.tc_slip_angle_dial, "ctl", JSON.stringify(p.steering.controller));
}
