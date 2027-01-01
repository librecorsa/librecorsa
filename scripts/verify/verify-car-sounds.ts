/**
 * Verification suite for all registered car sound banks (`src/lib/sim/CarAudio.ts`,
 * `src/lib/cars/car-registry.ts`, `public/cars/<id>/audio/manifest.json`, `public/gt3/audio/manifest.json`).
 *
 * Run with: npx tsx scripts/verify/verify-car-sounds.ts
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CARS, carById, type CarId } from "../../src/lib/cars/car-registry";
import {
  BMW_M4_GT3_SOUND,
  F1_2026_SOUND,
  type CarSoundSource,
} from "../../src/lib/sim/CarAudio";
import { AMG_GT3_SOUND } from "../../src/lib/sim/gt3/AmgGt3Sim";
import { BMW_M6_GT3_SOUND } from "../../src/lib/sim/gt3/BmwM6Gt3Sim";
import { MX5_GT4_SOUND } from "../../src/lib/sim/gt3/Mx5Gt4Sim";
import { MX5_CUP_SOUND } from "../../src/lib/sim/gt3/Mx5CupSim";
import { ASTON_VANTAGE_GTE_SOUND } from "../../src/lib/sim/gt3/AstonVantageGteSim";
import { PORSCHE_911_RSR_SOUND } from "../../src/lib/sim/gt3/Porsche911RsrSim";
import { FERRARI_488_GTE_SOUND } from "../../src/lib/sim/gt3/Ferrari488GteSim";
import { NISSAN_GTR_GT1_SOUND } from "../../src/lib/sim/gt3/NissanGtrGt1Sim";
import { LC_GT3_SOUND } from "../../src/lib/sim/gt3/LcGt3Sim";
import { LC25_SOUND } from "../../src/lib/sim/f12025-car/Lc25Sim";
import { SUZUKI_LIANA_SOUND } from "../../src/lib/sim/road/SuzukiLianaSim";
import { MTR_496R_SOUND } from "../../src/lib/sim/proto/Mtr496rSim";
import { ZONDA_C12R_SOUND } from "../../src/lib/sim/proto/ZondaC12rSim";
import { LIGIER_JSP4_SOUND } from "../../src/lib/sim/proto/LigierJsp4Sim";
import { AUDI_R8_HIT_SOUND } from "../../src/lib/sim/proto/AudiR8HitSim";
import { ORECA_07_SOUND } from "../../src/lib/sim/proto/Oreca07Sim";
import { VANWALL_680_SOUND } from "../../src/lib/sim/proto/Vanwall680Sim";
import { LC_LMDH_SOUND } from "../../src/lib/sim/proto/LcLmdhSim";
import { NISSAN_R33_SOUND } from "../../src/lib/sim/classic/NissanR33Sim";
import { NISSAN_R32_SOUND } from "../../src/lib/sim/classic/NissanR32Sim";
import { BMW_M1_PROCAR_SOUND } from "../../src/lib/sim/classic/BmwM1ProcarSim";
import { CHAPARRAL_2D_67_SOUND, CHAPARRAL_2D_SOUND } from "../../src/lib/sim/classic/Chaparral2dSim";
import { PORSCHE_934_RSR_SOUND } from "../../src/lib/sim/classic/Porsche934RsrSim";
import { COPA_MONTANA_SOUND } from "../../src/lib/sim/stock/CopaMontanaSim";
import { EURO_NASCAR_SOUND } from "../../src/lib/sim/stock/EuroNascarSim";
import { LEGENDS_CAR_SOUND } from "../../src/lib/sim/stock/LegendsCarSim";
import { F12007_SOUND } from "../../src/lib/sim/f1-2007/F12007Sim";
import { CAT04_SOUND } from "../../src/lib/sim/fs/Cat04Sim";
import { MCLAREN_MP4_13_SOUND } from "../../src/lib/sim/formula/McLarenMp413Sim";
import { FR35_SOUND } from "../../src/lib/sim/formula/Fr35Sim";
import { VW_SCIROCCO_SOUND } from "../../src/lib/sim/road/VwSciroccoSim";
import { DIABLO_SE30_JOTA_SOUND } from "../../src/lib/sim/road/DiabloSe30JotaSim";
import { KOENIGSEGG_AGERA_RS_SOUND } from "../../src/lib/sim/road/KoenigseggAgeraRsSim";
import { KA100_KART_SOUND } from "../../src/lib/sim/kart/Ka100Sim";
import { lerpTable, type Lc26AudioManifest } from "../../src/lib/sim/lc26-audio";
import { noteSkip, REPO_CAR_IDS } from "../lib/hosted-files";
import { HOSTED_CONTENT } from "../../src/lib/hosted-content";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? ` (${detail})` : ""}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ""}`);
}

/**
 * `authorLevels`: a bank its author levelled and mixed to their own design instead of the repository's level curve
 * (port_ac_bank.py's): the LC-LMDH's Engine Lab engine gets much quieter towards idle, in the cockpit most, and its
 * shift and lift-off one-shots sit far under the loops, as its README says; the LC26's hosted Red Bull Ford engine
 * keeps its recordings' own rise and fall with the revs, its overrun far under its on-load sweep at low revs
 * (port_ego_bdl.py). Its loops and one-shots are only checked to be within full scale; the files themselves are left
 * as their author made them
 */
interface ExpectedSound {
  sound: CarSoundSource;
  maxIdleRpm: number;
  authorLevels?: true;
  /**
   * A bank whose cockpit plays next to nothing on a shut throttle up to these revs, as its source does: the cockpit's
   * overrun layer is checked from there to the limiter
   */
  quietShutIntToRpm?: number;
  /**
   * A bank with no overrun recordings, whose outside overrun layer is one loop: the Euro NASCAR's (its source bank's
   * outside shut-throttle track plays a single recording across the revs). The layer still has to sound from idle to the
   * limiter with no rpm where nothing sounds; only the two-loop minimum is waived, for that layer of this car alone
   */
  oneLoopExtOff?: true;
}

const EXPECTED_SOUNDS: Record<CarId, ExpectedSound> = {
  lc26: { sound: F1_2026_SOUND, maxIdleRpm: 4200, ...(HOSTED_CONTENT ? { authorLevels: true as const } : {}) },
  lc25: { sound: LC25_SOUND, maxIdleRpm: 4200 },
  "amg-gt3": { sound: AMG_GT3_SOUND, maxIdleRpm: 1600 },
  "bmw-m4-gt3": { sound: BMW_M4_GT3_SOUND, maxIdleRpm: 1600 },
  // Its idle at 2100 rpm [spec engine.ini MINIMUM]
  "bmw-m6-gt3": { sound: BMW_M6_GT3_SOUND, maxIdleRpm: 2200 },
  // Its idle at 1210 rpm [spec engine.ini MINIMUM]
  "mx5-gt4": { sound: MX5_GT4_SOUND, maxIdleRpm: 1300 },
  // Its idle at 780 rpm [spec engine.ini MINIMUM]
  "mx5-cup": { sound: MX5_CUP_SOUND, maxIdleRpm: 900 },
  "aston-vantage-gte": { sound: ASTON_VANTAGE_GTE_SOUND, maxIdleRpm: 1300 },
  "porsche-911-rsr": { sound: PORSCHE_911_RSR_SOUND, maxIdleRpm: 1000 },
  // Its idle at 2300 rpm [spec engine.ini MINIMUM]. On a shut throttle its cockpit idle fades out as its first overrun
  // loop fades in at 2400 rpm: 30 dB under its full-throttle level at 2000-2400 rpm in the FMOD runtime (29-31 dB as
  // ported), 13-16 dB from 2800 rpm
  "ferrari-488-gte": { sound: FERRARI_488_GTE_SOUND, maxIdleRpm: 2400, quietShutIntToRpm: 2500 },
  // Its idle at 2200 rpm [spec engine.ini MINIMUM]
  "nissan-gtr-gt1": { sound: NISSAN_GTR_GT1_SOUND, maxIdleRpm: 2300 },
  "lc-gt3": { sound: LC_GT3_SOUND, maxIdleRpm: 1900 },
  liana: { sound: SUZUKI_LIANA_SOUND, maxIdleRpm: 1000 },
  "mtr-496r": { sound: MTR_496R_SOUND, maxIdleRpm: 2200 },
  // Its idle at 1000 rpm [spec engine.ini MINIMUM]
  "zonda-c12r": { sound: ZONDA_C12R_SOUND, maxIdleRpm: 1100 },
  // Its idle at 1430 rpm [spec engine.ini MINIMUM]
  "ligier-jsp4": { sound: LIGIER_JSP4_SOUND, maxIdleRpm: 1500 },
  "audi-r8-hit": { sound: AUDI_R8_HIT_SOUND, maxIdleRpm: 1500 },
  "oreca-07": { sound: ORECA_07_SOUND, maxIdleRpm: 2600 },
  // Its idle at 2500 rpm [spec engine.ini MINIMUM]
  "vanwall-680": { sound: VANWALL_680_SOUND, maxIdleRpm: 2600 },
  "lc-lmdh": { sound: LC_LMDH_SOUND, maxIdleRpm: 2200, authorLevels: true },
  // [spec engine.ini MINIMUM]
  "nissan-r33-jgtc": { sound: NISSAN_R33_SOUND, maxIdleRpm: 1400 },
  "nissan-r32-jtcc": { sound: NISSAN_R32_SOUND, maxIdleRpm: 2200 },
  "bmw-m1-procar": { sound: BMW_M1_PROCAR_SOUND, maxIdleRpm: 1400 },
  "vw-scirocco-gtx": { sound: VW_SCIROCCO_SOUND, maxIdleRpm: 1000 },
  "lamborghini-diablo-se30-jota": { sound: DIABLO_SE30_JOTA_SOUND, maxIdleRpm: 1200 },
  "koenigsegg-agera-rs": { sound: KOENIGSEGG_AGERA_RS_SOUND, maxIdleRpm: 1400 },
  "chaparral-2d": { sound: CHAPARRAL_2D_SOUND, maxIdleRpm: 1400 },
  "chaparral-2d-67": { sound: CHAPARRAL_2D_67_SOUND, maxIdleRpm: 1400 },
  "porsche-934-rsr": { sound: PORSCHE_934_RSR_SOUND, maxIdleRpm: 1400 },
  // Its idle at 1730 rpm [spec engine.ini MINIMUM]
  "copa-montana": { sound: COPA_MONTANA_SOUND, maxIdleRpm: 1900 },
  // Its idle at 1200 rpm [spec engine.ini MINIMUM]
  euronascar: { sound: EURO_NASCAR_SOUND, maxIdleRpm: 1400, oneLoopExtOff: true },
  // Its idle at 2000 rpm [spec engine.ini MINIMUM]
  "legends-car": { sound: LEGENDS_CAR_SOUND, maxIdleRpm: 2200 },
  // A 2007 V8 idles at 4000 rpm [spec engine.ini MINIMUM]
  "f1-2007": { sound: F12007_SOUND, maxIdleRpm: 4500 },
  // Its idle at 3200 rpm [spec engine.ini MINIMUM]
  "mclaren-mp4-13": { sound: MCLAREN_MP4_13_SOUND, maxIdleRpm: 3400 },
  "fr35-2014": { sound: FR35_SOUND, maxIdleRpm: 2600 },
  // Its idle at 3400 rpm [spec engine.ini MINIMUM]
  cat04: { sound: CAT04_SOUND, maxIdleRpm: 3600 },
  // Alpadev's Sodi RT10 bank, its stand-in; the engine idles at 1600 rpm [spec THROTTLE_LUA IDLE_RPM]
  ka100: { sound: KA100_KART_SOUND, maxIdleRpm: 1600 },
};

const MAX_BANK_BYTES = Math.round(3.4 * 1024 * 1024);

// A livery may bring its own sound (an F1 2007 team's engine): checked like the car's own
for (const car of CARS) {
  const teams = new Set((car.skins ?? []).map((s) => s.sound).filter((s): s is CarSoundSource => !!s));
  for (const sound of teams) {
    const skins = (car.skins ?? []).filter((s) => s.sound === sound);
    check(
      `${car.id}: livery sound '${sound.id}' (${sound.assetDir}) for ${skins.length} liver${skins.length === 1 ? "y" : "ies"}, limiter ${sound.limiterRpm} RPM`,
      sound.limiterRpm === carById(car.id).sound.limiterRpm && sound.assetDir.startsWith(`/cars/${car.id}/audio/`)
    );
  }
}
if (carById("f1-2007").skins?.length) {
  // Each F1 2007 livery plays its team's bank: the team its body names (the Ferrari's, on the car's own body)
  const wrong = (carById("f1-2007").skins ?? []).filter((s) => {
    const team = s.modelUrl?.match(/f1-2007-([a-z-]+)\.glb$/)?.[1] ?? "ferrari";
    return s.sound?.assetDir !== `/cars/f1-2007/audio/${team}/`;
  });
  check("f1-2007: every livery plays its own team's sound", wrong.length === 0, wrong.map((s) => s.id).join(", "));
}

console.log("\n2. Manifest schema, anchor coverage, RMS consistency & Ogg file checks");
const seenBanks = new Map<string, ExpectedSound>();
for (const [carId, exp] of Object.entries(EXPECTED_SOUNDS)) {
  if (!seenBanks.has(exp.sound.id)) {
    seenBanks.set(exp.sound.id, exp);
  }
  for (const skin of carById(carId as CarId).skins ?? []) {
    if (skin.sound && !seenBanks.has(skin.sound.id)) seenBanks.set(skin.sound.id, { ...exp, sound: skin.sound });
  }
}

// The repository carries only the banks of its own cars; the others are skipped where a clone lacks them. A repository
// car can still play a hosted bank (the LC25's RB21 bank in /cars/lc25-v6-r2/, its synthesised one in git being the
// fallback), so a bank in a git-ignored folder is hosted however its car is listed
const repoBanks = new Set(
  [...REPO_CAR_IDS].flatMap((id) => [carById(id as CarId).sound.id, ...(carById(id as CarId).skins ?? []).flatMap((s) => (s.sound ? [s.sound.id] : []))])
);
const gitIgnored = (path: string): boolean => spawnSync("git", ["check-ignore", "-q", path]).status === 0;
for (const [bankId, { sound, maxIdleRpm, authorLevels, quietShutIntToRpm, oneLoopExtOff }] of seenBanks) {
  const relDir = join("public", sound.assetDir.replace(/^\/+|\/+$/g, ""));
  const manifestPath = join(relDir, "manifest.json");
  if (!existsSync(manifestPath) && (!repoBanks.has(bankId) || gitIgnored(manifestPath))) {
    noteSkip(bankId, manifestPath);
    continue;
  }
  check(`${bankId}: manifest exists at ${manifestPath}`, existsSync(manifestPath));

  const m = JSON.parse(readFileSync(manifestPath, "utf8")) as Lc26AudioManifest;
  check(
    `${bankId}: sampleRate=48000 and valid loopSeconds`,
    m.sampleRate === 48000 && typeof m.loopSeconds === "number" && m.loopSeconds >= 1.5 && m.loopSeconds <= 3.5,
    `sr=${m.sampleRate}, loopSeconds=${m.loopSeconds}`
  );

  const referencedFiles = new Set<string>();

  for (const view of ["ext", "int"] as const) {
    const entries = m.engine?.[view] ?? [];
    for (const layer of ["on", "off"] as const) {
      const layerEntries = entries.filter((e) => e.layer === layer);
      const rpms = layerEntries.map((e) => e.rpm);
      const sorted = [...rpms].sort((a, b) => a - b);
      const strictlyIncreasing = rpms.every((r, i) => r === sorted[i] && (i === 0 || r >= sorted[i - 1]));
      const minRpm = sorted[0] ?? Infinity;
      const maxRpm = sorted[sorted.length - 1] ?? 0;

      // A bank with a full set of recordings has 4+ anchors to the limiter; a road car's (the Liana's: an idle, an
      // on-load and an overrun loop) may have only two, the top one pitched up to the limiter. Never the same
      // recording at two anchors: two copies of one loop at the same pitch comb-filter into a doubled engine
      const sources = layerEntries.map((e) => (e as { fsbName?: string }).fsbName).filter((n): n is string => !!n);
      const pitchToLimiter = sound.limiterRpm / Math.max(1, maxRpm);
      const gains = layerEntries.map((e) => e.gain);
      if (gains.length > 0 && gains.every((g) => g && g.length > 0)) {
        // Loops that all sound at once, each at its own gain over rpm (a bank in its source's own mix): keyed by the rpm
        // they play at their own pitch, the layer covers idle to limiter with no rpm where nothing sounds
        const tables = gains as [number, number][][];
        const valid = tables.every((t) => t.every(([x, g], i) => Number.isFinite(x) && Number.isFinite(g) && g >= 0 && (i === 0 || x >= t[i - 1][0])));
        // A view whose loops each carry their own throttle gain (an automatic port of the source's mix) sounds all of
        // them at once: at this layer's end of the pedal a loop of the other layer may be what plays (the Zonda's
        // outside idle is on its event's on-load and overrun tracks, one loop with its own throttle curve)
        type Own = (typeof entries)[number] & { throttle?: [number, number][] };
        const own = (entries as Own[]).every((e) => e.throttle && e.gain);
        const pedal = layer === "on" ? 1 : 0;
        const holes: number[] = [];
        const from = view === "int" && layer === "off" ? Math.max(maxIdleRpm, quietShutIntToRpm ?? 0) : maxIdleRpm;
        for (let r = from; r <= sound.limiterRpm; r += 50) {
          const layerSum = tables.reduce((sum, t) => sum + lerpTable(t, r), 0);
          const viewSum = own ? (entries as Own[]).reduce((sum, e) => sum + lerpTable(e.gain!, r) * lerpTable(e.throttle!, pedal), 0) : 0;
          if (Math.max(layerSum, viewSum) < 0.05) holes.push(r);
        }
        // One recording at two pitches is the source's own layering (a detune it beats with); within 1 % of one pitch
        // the copies comb-filter, unless one is 30 dB or more under the other there (a ripple under ±0.3 dB: the Nissan
        // GT-R NISMO GT1's outside bank holds a copy of its 5500 rpm recording ≈ 50 dB under the one it plays)
        type Entry = (typeof layerEntries)[number] & { fsbName?: string; rate?: [number, number][] };
        const rateAt = (e: Entry, x: number) => (e.rate ? lerpTable(e.rate, x) : x / e.rpm);
        const bothHeard = (a: Entry, b: Entry, x: number) => {
          const [ga, gb] = [lerpTable(a.gain as [number, number][], x), lerpTable(b.gain as [number, number][], x)];
          return Math.min(ga, gb) > 10 ** (-30 / 20) * Math.max(ga, gb);
        };
        const unison = (layerEntries as Entry[]).some((a, i) =>
          (layerEntries as Entry[]).some((b, j) => j > i && a.fsbName && a.fsbName === b.fsbName &&
            [maxIdleRpm, 0.5 * (maxIdleRpm + sound.limiterRpm), sound.limiterRpm].some((x) => Math.abs(rateAt(a, x) / rateAt(b, x) - 1) < 0.01 && bothHeard(a, b, x)))
        );
        check(
          `${bankId} engine.${view}.${layer}: loops with their own gains sound from idle (${maxIdleRpm}) to the limiter (${sound.limiterRpm}), no recording twice at one pitch`,
          (layerEntries.length >= 2 || (!!oneLoopExtOff && view === "ext" && layer === "off" && layerEntries.length === 1)) &&
            strictlyIncreasing && valid && holes.length === 0 && !unison,
          `roots=[${rpms.join(", ")}]${holes.length ? `, silent at ${holes.slice(0, 5).join(", ")}` : ""}`
        );
      } else {
        check(
          `${bankId} engine.${view}.${layer}: idle (<= ${maxIdleRpm}) to limiter (${sound.limiterRpm}), one recording per anchor`,
          layerEntries.length >= 2 &&
            strictlyIncreasing &&
            minRpm <= maxIdleRpm &&
            (layerEntries.length >= 4 ? maxRpm >= sound.limiterRpm : pitchToLimiter <= 2.2) &&
            new Set(sources).size === sources.length,
          `anchors=[${rpms.join(", ")}]${sources.length ? `, ${new Set(sources).size} recordings` : ""}`
        );
      }

      for (const e of layerEntries) {
        referencedFiles.add(e.file);
        check(
          `${bankId} ${e.file}: valid channels (1|2) and ${authorLevels ? "an RMS within full scale (its author's levels)" : "consistent RMS"}`,
          (e.channels === 1 || e.channels === 2) && (authorLevels ? e.rms > 0 && e.rms <= 1 : e.rms >= 0.05 && e.rms <= 0.35),
          `ch=${e.channels}, rms=${e.rms}`
        );
      }
    }

    const curve = m.throttleCurve?.[view] ?? [];
    check(
      `${bankId} throttleCurve.${view}: monotonic [0,0]..[1,1] table`,
      curve.length >= 2 &&
        curve[0][0] === 0 &&
        curve[0][1] === 0 &&
        curve[curve.length - 1][0] === 1 &&
        curve[curve.length - 1][1] === 1 &&
        curve.every((pt, i) => i === 0 || (pt[0] > curve[i - 1][0] && pt[1] >= curve[i - 1][1]))
    );
    const tg = m.throttleGain?.[view];
    // An automatic port's loops each carry their own gain over the throttle, the layers' gains flat: each loop is in
    // the layer of the pedal's end it is louder at
    const own = (m.engine?.[view] ?? []) as (Lc26AudioManifest["engine"]["ext"][number] & { throttle?: [number, number][] })[];
    if (tg && own.length > 0 && own.every((e) => e.throttle)) {
      const at = (t: [number, number][], x: number) => lerpTable(t, x);
      const wrong = own.filter((e) => (e.layer === "on" ? at(e.throttle!, 1) < at(e.throttle!, 0) : at(e.throttle!, 0) < at(e.throttle!, 1)));
      check(
        `${bankId} throttleGain.${view}: flat layers, every loop louder at its own layer's end of the pedal`,
        [tg.on, tg.off].every((t) => at(t, 0) === 1 && at(t, 1) === 1) && wrong.length === 0,
        wrong.length ? `${wrong.map((e) => e.file).join(", ")} the wrong way` : `${own.length} loops`
      );
    } else if (tg) {
      const at = (t: [number, number][], x: number) => lerpTable(t, x);
      check(
        `${bankId} throttleGain.${view}: the throttle opens the on-load layer and closes the overrun`,
        at(tg.on, 1) > 0.5 && at(tg.on, 0) < 0.05 && at(tg.off, 0) > 0.5 && at(tg.off, 1) < 0.05,
        `on ${at(tg.on, 0).toFixed(3)} -> ${at(tg.on, 1).toFixed(3)}, off ${at(tg.off, 0).toFixed(3)} -> ${at(tg.off, 1).toFixed(3)}`
      );
    }
  }
  // A sound that plays another bank's outside loops (`outsideAssetDir`) has the same ones in its own manifest
  if (sound.outsideAssetDir) {
    const outside = join("public", sound.outsideAssetDir.replace(/^\/+|\/+$/g, ""), "manifest.json");
    if (existsSync(outside)) {
      const o = JSON.parse(readFileSync(outside, "utf8")) as Lc26AudioManifest;
      const strip = (x: Lc26AudioManifest) =>
        JSON.stringify({ ext: x.engine.ext.map((e) => ({ ...e, channels: undefined })), tg: x.throttleGain?.ext, tc: x.throttleCurve.ext });
      check(`${bankId}: its outside loops are ${sound.outsideAssetDir}'s, which the other cars play`, strip(o) === strip(m));
    } else {
      noteSkip(`${bankId}'s shared outside bank`, outside);
    }
  }

  // Turbo & transmission
  for (const t of m.turbo ?? []) {
    referencedFiles.add(t.file);
    check(
      `${bankId} turbo (${t.file}): valid layer, boost, channels & rms`,
      (t.layer === "on" || t.layer === "off") && t.boost > 0 && (t.channels === 1 || t.channels === 2) && t.rms > 0.01
    );
  }

  const transOn = (m.transmission ?? []).filter((t) => t.layer === "on");
  const transOff = (m.transmission ?? []).filter((t) => t.layer === "off");
  // A bank ported from its FMOD events plays its one transmission recording with its event's throttle curve
  const ownTransmission = !!m.transmissionMix && transOn.length >= 1 && transOn.every((t) => (t.gain?.length ?? 0) > 1);
  // (A bank whose source plays no transmission, its event silent at every speed or not in the bank at all, lists it in
  // `silentEvents` and has none)
  const silentTransmission = !!m.silentEvents?.includes("transmission");
  check(
    `${bankId} transmission: ${silentTransmission ? "none, as its source plays none" : ownTransmission ? "its event's recording, with gain and throttle curves" : "has on and off layers"}`,
    silentTransmission ? (m.transmission ?? []).length === 0 && !m.transmissionMix : transOn.length >= 1 && (transOff.length >= 1 || ownTransmission),
    `on=${transOn.length}, off=${transOff.length}`
  );
  for (const t of m.transmission ?? []) {
    referencedFiles.add(t.file);
    // (A recording with its own playback rate over speed is keyed by the speed it is loudest at, which can be a standing
    // start: the player never divides by that key. One without plays at speed / its key, so its key is its root speed)
    check(
      `${bankId} transmission (${t.file}): valid drivetrainSpeed, channels & rms`,
      (t.rate?.length ? t.drivetrainSpeed >= 0 : t.drivetrainSpeed > 0) && (t.channels === 1 || t.channels === 2) && t.rms > 0.01
    );
    // (A recording whose track EQ the player runs after the pitch change: three band levels over two crossovers)
    if (t.eq) {
      check(
        `${bankId} transmission (${t.file}): its live EQ stages are three bands over two rising crossovers`,
        t.eq.length > 0 && t.eq.every((s) => s.db.length === 3 && s.hz.length === 2 && s.hz[0] > 0 && s.hz[0] < s.hz[1] && s.hz[1] < 24000 && [0, 1, 2].includes(s.slope))
      );
    }
  }

  // The one-shots on the engine's rpm sheet (the 496R's outside barks), started as the revs enter their ranges
  for (const v of ["int", "ext"] as const) {
    for (const s of m.rpmShots?.[v] ?? []) {
      referencedFiles.add(s.file);
      check(
        `${bankId} rpmShots.${v} (${s.file}): a range, a root, gain tables and a start delay under 0.5 s`,
        s.rpm > 0 && s.range[0] >= 0 && (s.range[1] === null || s.range[1] > s.range[0]) && s.gain.length > 1 && s.throttle.length > 1 &&
          (s.channels === 1 || s.channels === 2) && s.seconds > 0.02 && s.seconds <= 4 && (s.delayS ?? 0) >= 0 && (s.delayS ?? 0) < 0.5
      );
    }
  }

  // Skid & tractionControl (optional in schema)
  if (m.skid) {
    for (const v of ["int", "ext"] as const) {
      const sk = m.skid[v];
      if (sk) {
        referencedFiles.add(sk.file);
        check(`${bankId} skid.${v} (${sk.file}): valid channels & rms`, (sk.channels === 1 || sk.channels === 2) && sk.rms > 0.02);
      }
    }
  }
  if (m.tractionControl) {
    referencedFiles.add(m.tractionControl.file);
    check(
      `${bankId} tractionControl (${m.tractionControl.file}): valid channels & rms`,
      (m.tractionControl.channels === 1 || m.tractionControl.channels === 2) && m.tractionControl.rms > 0.02
    );
    // A cut baked through each view's tracks: a loop per view, each with its own gain; a view the bank has no traction
    // control in (the Oreca 07's cockpit) has no loop and gain 0, the other view's loop still there
    const tcViews = m.tractionControl.views;
    if (tcViews) {
      for (const v of ["int", "ext"] as const) {
        const e = tcViews[v];
        if (e) referencedFiles.add(e.file);
        const gain = m.tractionControl.gain?.[v] ?? 0;
        check(
          `${bankId} tractionControl.views.${v} (${e?.file ?? "none"}): valid channels & rms at its own gain, or silent there`,
          e
            ? (e.channels === 1 || e.channels === 2) && e.rms > 0.02 && gain > 0
            : gain === 0 && !!tcViews[v === "int" ? "ext" : "int"]
        );
      }
    }
  }

  // Oneshots
  const roles = new Set<string>();
  for (const o of m.oneshots ?? []) {
    referencedFiles.add(o.file);
    roles.add(o.role);
    check(
      `${bankId} oneshot ${o.file} (${o.role}): valid duration & peak${authorLevels ? " (its author's levels)" : ""}`,
      o.seconds > 0.02 && o.seconds <= 4.0 && o.peak > (authorLevels ? 0 : 0.05) && o.peak <= 1.0 && (o.channels === 1 || o.channels === 2)
    );
  }
  // AC's "missgear" is the missed-gear grind: a shift built from it sounds like a crunched gearbox on every change
  const grind = (m.oneshots ?? []).filter((o) => /missgear/i.test(o.fsbName ?? ""));
  check(`${bankId} no one-shot is cut from the missed-gear grind`, grind.length === 0, grind.map((o) => o.role).join(", "));
  // A bank ported from its FMOD events has a gear one-shot per view (`gear_up_int` ...), and nothing for an event
  // its source leaves silent (`silentEvents`: a muted limiter, an empty outside gear event)
  const requiredRoles = ["gear_up", "gear_down", "backfire_int", "backfire_ext"];
  if (!m.silentEvents?.includes("limiter")) requiredRoles.push("limiter");
  if ((m.turbo ?? []).length > 0) requiredRoles.push("blowoff");
  // (a view's gear change may be one its source leaves silent, listed in `silentEvents` by itself (`gear_down_ext`) or with
  // the view's whole gear event (`gear_ext`), as long as the other view has it; and a role may be one its source leaves
  // silent outright, listed there by itself: the Porsche 911 RSR's cockpit backfire, `backfire_int`, and both of
  // Yezhrod's Vanwall's)
  const silentEvents = m.silentEvents ?? [];
  const viewHas = (r: string, v: string) =>
    roles.has(`${r}_${v}`) || silentEvents.includes(`${r}_${v}`) || (r.startsWith("gear_") && silentEvents.includes(`gear_${v}`));
  const hasRole = (r: string) =>
    roles.has(r) || silentEvents.includes(r) || ((roles.has(`${r}_int`) || roles.has(`${r}_ext`)) && viewHas(r, "int") && viewHas(r, "ext"));
  check(
    `${bankId} oneshots cover required roles (${requiredRoles.join(", ")})`,
    requiredRoles.every(hasRole),
    `present=[${[...roles].join(", ")}]`
  );

  // A granular engine's recorded sweeps (the player's car plays its engine from these)
  for (const t of m.granular?.tracks ?? []) referencedFiles.add(t.file);

  // A transaxle's gear pairs (`gearMesh`), and the cockpit's own (`gearMeshInt`): two flanks per pair, a positive
  // recorded speed, and the cockpit's level and low-pass where it has its own
  for (const [key, spec] of [["gearMesh", m.gearMesh], ["gearMeshInt", m.gearMeshInt]] as const) {
    if (!spec) continue;
    for (const p of spec.gears) referencedFiles.add(p.drive).add(p.coast);
    check(
      `${bankId} ${key}: a pair per forward gear with both flanks and a recorded speed`,
      spec.gears.length > 0 && spec.gears.every((p) => !!p.drive && !!p.coast && p.shaftHz > 0),
      `${spec.gears.length} pairs`
    );
  }
  if (m.gearMeshInt) {
    const g = m.gearMeshInt;
    check(
      `${bankId} gearMeshInt: as many pairs as gearMesh, a cockpit level in (0, 1] and a low-pass in the audible range`,
      g.gears.length === (m.gearMesh?.gears.length ?? g.gears.length) &&
        (g.gain?.int ?? 1) > 0 && (g.gain?.int ?? 1) <= 1 &&
        (g.lowpassHz === undefined || (g.lowpassHz >= 200 && g.lowpassHz <= 20000)),
      `gain.int ${g.gain?.int}, lowpass ${g.lowpassHz ?? "none"}`
    );
  }

  // Verify every referenced file exists and has OggS header
  for (const fn of referencedFiles) {
    const fpath = join(relDir, fn);
    const exists = existsSync(fpath);
    const magic = exists ? readFileSync(fpath).subarray(0, 4).toString("ascii") : "";
    const sz = exists ? statSync(fpath).size : 0;
    check(`${bankId} file ${fn}: exists and valid OggS stream`, exists && magic === "OggS" && sz > 512, `${sz} B`);
  }

  // Verify total directory size <= 3.4 MB
  const totalBytes = readdirSync(relDir)
    .map((f) => join(relDir, f))
    .filter((p) => statSync(p).isFile())
    .reduce((sum, p) => sum + statSync(p).size, 0);
  const totalMB = totalBytes / (1024 * 1024);
  check(
    `${bankId}: total bank size <= 3.40 MB`,
    totalBytes <= MAX_BANK_BYTES,
    `${totalMB.toFixed(2)} MB (${referencedFiles.size} audio files)`
  );
}

// F1 2007's eleven banks, every layer from the team's own FMOD events (scripts/audio/car_configs.json "f1-2007"
// `eventsFromBank`): nothing derived and nothing of another car's. The levels against the engine are the FMOD runtime's,
// measured when ported (scripts/audio/README.md section 5); here, what they must stay
console.log("\n4. F1 2007's banks against their own FMOD events");
const F12007_TEAMS = ["ferrari", "mclaren", "renault", "bmw-sauber", "red-bull", "williams", "toyota", "toro-rosso", "honda", "super-aguri", "spyker"];
const db = (x: number) => 20 * Math.log10(Math.max(1e-12, x));
for (const team of F12007_TEAMS) {
  const dir = join("public", "cars", "f1-2007", "audio", team);
  const path = join(dir, "manifest.json");
  if (!existsSync(path)) {
    noteSkip(`F1 2007 ${team}'s bank`, path);
    continue;
  }
  const m = JSON.parse(readFileSync(path, "utf8")) as Lc26AudioManifest;
  const roles = new Set((m.oneshots ?? []).map((o) => o.role));
  const one = (role: string) => (m.oneshots ?? []).find((o) => o.role === role);
  // The engine at full throttle per view, its loops' power summed (rpm 12 000)
  const engineDb = (view: "int" | "ext") =>
    db(
      Math.sqrt(
        m.engine[view]
          .filter((e) => e.layer === "on")
          .reduce((p, e) => p + (lerpTable(e.gain ?? [], 12000) * lerpTable(m.throttleGain?.[view]?.on ?? [], 1) * e.rms) ** 2, 0)
      )
    );
  check(
    `${team}: engine loops folded to the centre as the events' spatialiser plays them (mono)`,
    [...m.engine.int, ...m.engine.ext].every((e) => e.channels === 1)
  );
  check(
    `${team}: no one-shot of the player's own (shift cut, limiter stutter, generic gear click)`,
    !roles.has("shift_cut") && !roles.has("limiter") && !roles.has("gear_up") && !roles.has("gear_down") && !m.lift,
    [...roles].join(", ")
  );
  check(`${team}: the limiter and turbo events are silent, and so is the bank`, (m.silentEvents ?? []).join() === "limiter,turbo");
  const up = one("gear_up_int");
  const down = one("gear_down_int");
  check(
    `${team}: cockpit gear click +4 semitones up, +2 down, 20 dB or more under the engine`,
    !!up && !!down && Math.abs((up.rate ?? 0) - 2 ** (4 / 12)) < 1e-3 && Math.abs((down.rate ?? 0) - 2 ** (2 / 12)) < 1e-3 &&
      db((up.gain ?? 1) * up.peak) < engineDb("int") - 8 && db((down.gain ?? 1) * down.peak) < engineDb("int") - 5,
    `peaks ${db((up?.gain ?? 0) * (up?.peak ?? 0)).toFixed(1)} / ${db((down?.gain ?? 0) * (down?.peak ?? 0)).toFixed(1)} dB, engine ${engineDb("int").toFixed(1)} dB rms`
  );
  check(`${team}: outside gear sounds at their own pitch`, one("gear_up_ext")?.rate === 1 && one("gear_down_ext")?.rate === 1);
  const tr = m.transmission[0];
  const mix = m.transmissionMix;
  const trDb = (kmh: number, thr: number) => db(lerpTable(tr?.gain ?? [], kmh) * lerpTable(mix?.throttleGain ?? [], thr) * (mix?.view.int ?? 0) * (tr?.rms ?? 0));
  // FMOD: 15.5 (Ferrari) to 19.4 dB (McLaren) under the cockpit engine at 100 km/h, its loudest; 11 dB lower at 280
  check(
    `${team}: transmission 14-21 dB under the cockpit engine at 100 km/h, 11 dB lower at 280, 8.5 dB lower off throttle`,
    m.transmission.length === 1 && !!mix &&
      trDb(100, 1) - engineDb("int") < -14 && trDb(100, 1) - engineDb("int") > -21 && Math.abs(trDb(280, 1) - trDb(100, 1) + 11) < 0.5 &&
      Math.abs(trDb(200, 1) - trDb(200, 0) - 8.5) < 0.3,
    `${(trDb(100, 1) - engineDb("int")).toFixed(1)} / ${(trDb(280, 1) - engineDb("int")).toFixed(1)} dB, off ${(trDb(200, 0) - trDb(200, 1)).toFixed(1)} dB`
  );
  check(
    `${team}: shift by the throttle alone, cut 25 ms, blip 0.75 over 2 / 10 / 40 ms (drivetrain.ini)`,
    m.shift?.throttleCut === true && m.shift.cutS === 0.025 &&
      JSON.stringify(m.shift.blip) === JSON.stringify({ level: 0.75, riseS: 0.002, holdS: 0.01, endS: 0.04 })
  );
  check(
    `${team}: backfire on a lift from 0.8 to 0.4 between 5000 and 19000 rpm (sounds.ini), 80.5 % inside`,
    m.backfire?.triggerGas === 0.8 && m.backfire.maxGas === 0.4 && m.backfire.minRpm === 5000 && m.backfire.maxRpm === 19000 &&
      m.backfire.chance?.int === 0.805 && (m.backfire.pitchJitterSt?.ext ?? 0) > 3
  );
  for (const key of ["wind", "tyreRolling", "bodywork"] as const) {
    const a = m[key];
    const file = a ? join(dir, a.file) : "";
    check(`${team}: ${key} from its event, with gain and pitch curves`, !!a && (a.gain?.length ?? 0) > 2 && existsSync(file) && readFileSync(file).subarray(0, 4).toString("ascii") === "OggS");
  }
  const cone = m.cone;
  check(
    `${team}: the outside from ahead (front microphones), the rear set gone and the front full by 120 degrees, darker by 180`,
    (m.engineFront?.length ?? 0) >= 4 && !!cone && lerpTable(cone.rear, 0) === 1 && lerpTable(cone.rear, 125) === 0 &&
      lerpTable(cone.front, 0) === 0 && lerpTable(cone.front, 125) === 1 && lerpTable(cone.lowpassHz ?? [], 0) >= 20000 &&
      lerpTable(cone.lowpassHz ?? [], 180) < 6000,
    `${m.engineFront?.length ?? 0} front loops, low-pass ${lerpTable(cone?.lowpassHz ?? [], 180).toFixed(0)} Hz at 180`
  );
  for (const e of m.engineFront ?? []) {
    const file = join(dir, e.file);
    check(`${team}: ${e.file} is there`, existsSync(file) && readFileSync(file).subarray(0, 4).toString("ascii") === "OggS");
  }
  check(`${team}: skid and traction control at their events' pitch`, m.skid?.int?.rate === 0.8409 && m.skid?.ext?.rate === 0.8909 && m.tractionControl?.rate?.int === 0.8909);
}

// hahmad's RB21 bank as its own FMOD events play it (scripts/audio/car_configs.json "lc25-v6"): its wind, skid and
// limiter events are silent stubs, so it brings no wind or tyre loop of its own (CarAudio's procedural wind and the
// full road roar play, as with the LC26); its outside sound is the cockpit loops through the engine_ext mixer's EQ,
// baked into the outside loops, with no tone stage on top; and its overrun fades out between 10 and 40 % throttle
console.log("\n5. The LC25's hosted RB21 bank against its own FMOD design");
const RB21_MANIFEST = join("public", "cars", "lc25-v6-r2", "audio", "manifest.json");
if (existsSync(RB21_MANIFEST)) {
  const m = JSON.parse(readFileSync(RB21_MANIFEST, "utf8")) as Lc26AudioManifest;
  check("no wind or tyre-rolling loop: the bank has none (a drivetrain rumble is no wind)", !m.wind && !m.tyreRolling && !m.bodywork);
  check("no tone stage on top: the outside EQ of the bank's own mixer is in its outside loops", !m.viewTone);
  for (const view of ["int", "ext"] as const) {
    const curve = m.throttleCurve[view];
    const at = (x: number) => lerpTable(curve, x);
    check(
      `throttleCurve.${view}: the overrun alone at a closed throttle, half gone by 20 %, gone by 40 %`,
      at(0.05) === 0 && at(0.2) > 0.35 && at(0.2) < 0.5 && at(0.4) >= 0.99,
      `${at(0.05).toFixed(2)} / ${at(0.2).toFixed(2)} / ${at(0.4).toFixed(2)}`
    );
  }
} else {
  noteSkip("the LC25's hosted RB21 bank", RB21_MANIFEST);
}

console.log("\n6. The LC26's hosted Red Bull Ford [F1 26] bank");
const FORD26_MANIFEST = join("public", "cars", "f12026-ford", "audio", "manifest.json");
if (existsSync(FORD26_MANIFEST)) {
  const m = JSON.parse(readFileSync(FORD26_MANIFEST, "utf8")) as Lc26AudioManifest;
  check(
    "covers 4000..13000 RPM across 10 anchors per layer/view",
    (["int", "ext"] as const).every((v) =>
      (["on", "off"] as const).every((l) => {
        const rpms = m.engine[v].filter((e) => e.layer === l).map((e) => e.rpm);
        return rpms.length === 10 && rpms[0] === 4000 && rpms[rpms.length - 1] === 13000;
      })
    )
  );
  check("2026 350 kW MGU-K layer configured", m.mgu?.fullKw === 350 && m.mgu.file === "mgu.ogg");
  check("seamless sequential shift cut (25 ms) and open load filter", m.shift?.cutS === 0.025 && (m.loadFilter?.loadHz ?? 0) >= 16000);
} else {
  noteSkip("the LC26's hosted Red Bull Ford bank", FORD26_MANIFEST);
}

console.log(`\nCar sounds verification: all ${passed} checks passed.`);
