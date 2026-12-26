/**
 * A converted car's full force at the wheel (`config.chassis.ffbReferenceNm`, the rack torque the wheel's full force
 * stands for), fitted as the game's own ports' are: on its autopilot lap of RISE Motordrome's short layout, driven as
 * the fleet's FFB audit drives one (scripts/verify/verify-fleet-parity.ts: standard realism, from the grid, no
 * collider), the lap's 98th-percentile rack torque is set at `FFB_P98_TARGET` of full force. Without it a converted car
 * took its base's (most bases have none and take the game's 600 Nm), so a heavy car with downforce clipped the wheel
 * through every fast corner and a light one barely moved it.
 *
 * Run on the game's own fitted cars (10 Dec 2026) it gives their references within 20 Nm: the M1 Procar 430 (its 450),
 * the LC-LMDH 360 (350), the R8 Hypercar 540 (550), the JS P4 400 (400), the Scirocco 280 (300). The reference moves
 * nothing but the wheel's force.
 *
 * The lap needs RISE Motordrome's track data, which is hosted, all rights reserved, and never carried in the launcher's
 * converter: it is read from this copy's public/tracks when a clone has it, else fetched from the launcher's own
 * server (`LIBRECORSA_SITE`, which the launcher passes on: its site mirror, which keeps a copy for offline play),
 * else from librecorsa.org, and only held in memory for the fit. Without it the car keeps its base's force, and the
 * import says why.
 */
import { existsSync, readFileSync } from "node:fs";
import type { CarSimProfile } from "../../../src/lib/sim/f12026-car/F12026CarSim";
import type { RawTrackJson } from "../../../src/lib/track-data";
import { HOSTED_ORIGIN } from "../../../src/lib/hosted-content";

/** RISE Motordrome's short layout's track data, under a site's root */
export const RISE_TRACK_PATH = "/tracks/rwanda_official_short/track_data.json";

/** How long a site has to send the track data */
const FETCH_TIMEOUT_MS = 20_000;

/** Where the track data came from, or why it couldn't be had, in words */
export type RiseTrackData = { raw: RawTrackJson; from: string } | { why: string };

const isTrackJson = (v: unknown): v is RawTrackJson => {
  const t = v as { samples?: unknown; metadata?: { lengthMeters?: unknown } } | null;
  return !!t && Array.isArray(t.samples) && t.samples.length > 10 && typeof t.metadata?.lengthMeters === "number";
};

/**
 * RISE Motordrome's track data for the fit: this copy's file (`localFile`), else each of `sites` in turn (the
 * launcher's own server, then librecorsa.org). Held in memory only; nothing is written
 */
export async function riseTrackData(
  opts: { localFile?: string | null; sites?: { url: string; name: string }[] } = {},
): Promise<RiseTrackData> {
  const { DEFAULT_TRACK_FILE } = await import("../../../src/lib/track-data");
  const local = opts.localFile === undefined ? DEFAULT_TRACK_FILE : opts.localFile;
  if (local && existsSync(local)) {
    try {
      const raw = JSON.parse(readFileSync(local, "utf8")) as unknown;
      if (isTrackJson(raw)) return { raw, from: "this copy's RISE Motordrome" };
    } catch {
      // Read from a site instead
    }
  }
  const sites =
    opts.sites ??
    [
      ...(process.env.LIBRECORSA_SITE ? [{ url: process.env.LIBRECORSA_SITE, name: "the launcher's copy of the site" }] : []),
      { url: HOSTED_ORIGIN, name: "librecorsa.org" },
    ];
  const failed: string[] = [];
  for (const site of sites) {
    try {
      const res = await fetch(`${site.url.replace(/\/+$/, "")}${RISE_TRACK_PATH}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) {
        failed.push(`${site.name} answered ${res.status}`);
        continue;
      }
      const raw = (await res.json()) as unknown;
      if (isTrackJson(raw)) return { raw, from: `RISE Motordrome from ${site.name}` };
      failed.push(`${site.name} sent something that isn't the circuit's data`);
    } catch (err) {
      failed.push(`${site.name} couldn't be reached (${(err as Error).name === "TimeoutError" ? "no answer" : (err as Error).message})`);
    }
  }
  return { why: `RISE Motordrome's circuit data, which the fit laps, couldn't be had: ${failed.join("; ") || "no site to ask"}` };
}

/** The fetched data, once a run: both car importers, their drive checks and the fit ask for it */
let riseOnce: Promise<RiseTrackData> | null = null;
export const riseForFit = (): Promise<RiseTrackData> => (riseOnce ??= riseTrackData());

/** Where a RISE lap's 98th-percentile wheel force sits once fitted: the game's own cars' (0.57-0.62) */
export const FFB_P98_TARGET = 0.6;

/** The full force the game gives a car whose profile names none (VehiclePhysics FFB_REFERENCE_NM) */
const GAME_REFERENCE_NM = 600;

export interface FfbFit {
  /** The rack torque the wheel's full force stands for (Nm, to 10) */
  referenceNm: number;
  /** The lap's 98th-percentile rack torque (Nm) */
  p98Nm: number;
  /** That as a share of the full force the car had before (its base's): where its wheel sat */
  before: number;
  /** Where the lap's circuit data came from (`RiseTrackData.from`) */
  from: string;
}

/**
 * The fit on `profile`, on RISE Motordrome's data (`rise`, else `riseTrackData`'s); why not, in words, when the data
 * couldn't be had or the lap wasn't finished
 */
export async function fitFfbReference(profile: CarSimProfile, rise?: RiseTrackData): Promise<FfbFit | { why: string }> {
  const data = rise ?? (await riseForFit());
  if ("why" in data) return data;
  const { DEFAULT_TRACK_ID, getActiveTrackData, setActiveTrack } = await import("../../../src/lib/track-data");
  const { F12026CarSim } = await import("../../../src/lib/sim/f12026-car/F12026CarSim");
  const { SIM_REALISM_FLAGS } = await import("../../../src/lib/sim/sim-realism");
  setActiveTrack(DEFAULT_TRACK_ID, data.raw);
  const track = getActiveTrackData(1200);
  const own = profile.config.chassis.ffbReferenceNm ?? GAME_REFERENCE_NM;
  // Far above anything the lap reaches, so no sample clips at full force
  const wide = 8 * own;
  const measured: CarSimProfile = { ...profile, config: { ...profile.config, chassis: { ...profile.config.chassis, ffbReferenceNm: wide } } };
  const sim = new F12026CarSim(track, null, measured);
  (sim as unknown as { setSimRealism?: (f: (typeof SIM_REALISM_FLAGS)["standard"]) => void }).setSimRealism?.(SIM_REALISM_FLAGS.standard);
  sim.resetToStartGrid(true);
  sim.aiAutopilot = true;
  const lap0 = sim.telemetry.lapCount;
  const samples: number[] = [];
  for (let t = 0; t < 240 && sim.telemetry.lapCount < lap0 + 1; t += 1 / 60) {
    sim.step(1 / 60, {});
    if (![sim.vxMs, sim.vyMs, sim.sMeters].every(Number.isFinite)) return { why: "its simulation stopped being numbers on the fit's lap of RISE" };
    samples.push(Math.abs(sim.telemetry.ffbTorqueNorm ?? 0) * wide);
  }
  if (sim.telemetry.lapCount < lap0 + 1 || !samples.length) return { why: "the autopilot didn't finish the fit's lap of RISE" };
  samples.sort((a, b) => a - b);
  const p98Nm = samples[Math.min(samples.length - 1, Math.floor(0.98 * (samples.length - 1)))];
  if (!(p98Nm > 0)) return { why: "its wheel gave no force on the fit's lap of RISE" };
  return { referenceNm: Math.min(3000, Math.max(150, Math.round(p98Nm / FFB_P98_TARGET / 10) * 10)), p98Nm, before: p98Nm / own, from: data.from };
}

/** A physics patch with the fitted full force in it */
export function withFfbReference<T extends Record<string, unknown>>(patch: T, referenceNm: number): T {
  const config = (patch.config ?? {}) as Record<string, unknown>;
  const chassis = (config.chassis ?? {}) as Record<string, unknown>;
  return { ...patch, config: { ...config, chassis: { ...chassis, ffbReferenceNm: referenceNm } } };
}

/** The fit, a line for the import's log; or, when there is none, a warning saying why */
export const ffbWords = (fit: FfbFit | { why: string }): string =>
  "why" in fit
    ? `warning: Its wheel force isn't fitted, so it keeps its base's: ${fit.why}.`
    : ffbFitWords(fit);
const ffbFitWords = (fit: FfbFit): string =>
  `      wheel force: full force at ${fit.referenceNm} Nm of rack torque, its RISE lap's 98th percentile (${fit.p98Nm.toFixed(0)} Nm) at ${FFB_P98_TARGET} of it as on the game's cars (it was at ${fit.before.toFixed(2)} on its base's), on ${fit.from}`;
