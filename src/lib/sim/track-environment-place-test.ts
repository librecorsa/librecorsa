/**
 * TrackEnvironment `placeAt` (the player's car read where V4 has it, not where the TS shadow is): a car placed
 * somewhere is handed the samples a car really there gets (its water, per wheel too, wetness, rubber and grip), the
 * rubber it lays and the line it sweeps dry are there, and once let go it is read at its own place again.
 *
 * Needs the local dev circuit (`npm run fetch-dev-content`); skipped without it.
 * Run: npx tsx src/lib/sim/track-environment-place-test.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SimulatorCar } from "@/lib/sim/simulator-car";
import { aiLineOffsetM } from "@/lib/sim/speed-profile";
import { TrackEnvironment, type CarPlace } from "@/lib/sim/track-environment";
import type { TrackEvolutionSample } from "@/lib/sim/track-evolution";
import type { SessionConditions, WeatherContactSample } from "@/lib/sim/weather";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "@/lib/track-data";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
const TRACK = "rwanda_official_short";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

type Wheel = CarPlace["wheels"][number];

/** What a car is handed, kept as copies */
interface Got {
  ws: WeatherContactSample | null;
  evo: TrackEvolutionSample | null;
}

/** Four values copied (NaN for one not there) */
const four = (a: readonly (number | undefined)[] | undefined): [number, number, number, number] => [a?.[0] ?? NaN, a?.[1] ?? NaN, a?.[2] ?? NaN, a?.[3] ?? NaN];

/** A car at `place` (s, lateral offset, speed and its wheels' world positions, loads and slip) */
function stubCar(place: CarPlace, got: Got): SimulatorCar {
  return {
    sMeters: place.sMeters,
    lateralOffsetM: place.lateralOffsetM,
    vxMs: place.vxMs,
    worldPosition: place.worldPosition,
    wheels: place.wheels,
    wheelbaseM: 2.8,
    tireCompound: "soft",
    setWeatherSample: (ws: WeatherContactSample) => void (got.ws = { ...ws, wheelWaterMm: four(ws.wheelWaterMm) }),
    setTrackEvolutionSample: (e: TrackEvolutionSample) =>
      void (got.evo = { ...e, wheelGripMultiplier: four(e.wheelGripMultiplier), wheelMarbleLevel: four(e.wheelMarbleLevel) }),
    setAeroWakeState: () => undefined,
  } as unknown as SimulatorCar;
}

function main(): void {
  const file = path.join(ROOT, `public/tracks/${TRACK}/track_data.json`);
  if (!existsSync(file)) {
    console.log(`SKIP  ${TRACK} is not in public/ (npm run fetch-dev-content)`);
    return;
  }
  setActiveTrack(TRACK, JSON.parse(readFileSync(file, "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const conditions: SessionConditions = { weather: "heavy_rain", timeOfDay: "midday", timeScale: 0, seed: 7 };

  /** A car on the circuit at `s`, `lat` m across, going `v` m/s, its wheels laying rubber */
  const placeAt = (s: number, lat: number, v: number): CarPlace => {
    const smp = track.getSampleAtDistance(s);
    const at = (ds: number, dl: number) => ({
      x: smp.position.x + smp.tangent.x * ds + smp.binormal.x * (lat + dl),
      y: smp.position.y,
      z: smp.position.z + smp.tangent.z * ds + smp.binormal.z * (lat + dl),
    });
    const c = at(0, 0);
    // (FR, FL, RR, RL)
    const wheels: Wheel[] = [
      { worldPos: at(1.4, 0.8), fzN: 3500, combinedSlipNorm: 0.6 },
      { worldPos: at(1.4, -0.8), fzN: 3500, combinedSlipNorm: 0.6 },
      { worldPos: at(-1.4, 0.8), fzN: 4200, combinedSlipNorm: 0.7 },
      { worldPos: at(-1.4, -0.8), fzN: 4200, combinedSlipNorm: 0.7 },
    ];
    return { sMeters: s, lateralOffsetM: lat, vxMs: v, worldPosition: c, wheels };
  };
  const v4 = placeAt(820, 3.2, 38);
  const shadow = placeAt(760, -2.5, 30);

  // A: the shadow, placed where V4 is. B: a car really there. C: the shadow, not placed
  const gotA: Got = { ws: null, evo: null };
  const gotB: Got = { ws: null, evo: null };
  const gotC: Got = { ws: null, evo: null };
  const envA = new TrackEnvironment(track, conditions);
  const envB = new TrackEnvironment(track, conditions);
  const envC = new TrackEnvironment(track, conditions);
  const carA = stubCar(shadow, gotA);
  const carB = stubCar(v4, gotB);
  const carC = stubCar(shadow, gotC);
  envA.placeAt(carA, v4);
  const N = 240;
  for (let k = 0; k < N; k++) {
    envA.update(1 / 60, [carA]);
    envB.update(1 / 60, [carB]);
    envC.update(1 / 60, [carC]);
  }
  const a = gotA.ws!;
  const b = gotB.ws!;
  const c = gotC.ws!;
  const same = (x: readonly number[], y: readonly number[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  console.log(
    `      water under the car: placed ${a.waterMm.toFixed(3)} mm (wheels ${a.wheelWaterMm!.map((w) => w.toFixed(3)).join(" ")}), ` +
      `there ${b.waterMm.toFixed(3)}, shadow's own ${c.waterMm.toFixed(3)} (wheels ${c.wheelWaterMm!.map((w) => w.toFixed(3)).join(" ")})`
  );
  check("a placed car is handed the water a car really there gets, its wheels' too", a.waterMm === b.waterMm && a.wetness === b.wetness && same(a.wheelWaterMm!, b.wheelWaterMm!), JSON.stringify({ a, b }));
  check("...and not the water at its own place (the test's two places differ)", a.waterMm > 0 && !(a.waterMm === c.waterMm && same(a.wheelWaterMm!, c.wheelWaterMm!)), JSON.stringify({ a, c }));
  const ea = gotA.evo!;
  const eb = gotB.evo!;
  check(
    "a placed car is handed the rubber and grip a car really there gets",
    ea.gripMultiplier === eb.gripMultiplier && ea.marbleLevel === eb.marbleLevel && same(ea.wheelGripMultiplier!, eb.wheelGripMultiplier!) && same(ea.wheelMarbleLevel!, eb.wheelMarbleLevel!),
    JSON.stringify({ ea, eb })
  );
  // The line it sweeps dry is where it was placed: the water there as a car really there left it, not as the shadow's
  const lineAt = (s: number) => aiLineOffsetM(track.getSampleAtDistance(s));
  const wA = envA.weather.waterAt(v4.sMeters, v4.lateralOffsetM, lineAt(v4.sMeters));
  const wB = envB.weather.waterAt(v4.sMeters, v4.lateralOffsetM, lineAt(v4.sMeters));
  const sA = envA.weather.waterAt(shadow.sMeters, shadow.lateralOffsetM, lineAt(shadow.sMeters));
  const sC = envC.weather.waterAt(shadow.sMeters, shadow.lateralOffsetM, lineAt(shadow.sMeters));
  check("the road is swept where the car was placed, as by a car really there", wA === wB, `${wA} ${wB}`);
  check("...and not where the shadow is", sA !== sC, `${sA} ${sC}`);
  // weatherPaceScale / weatherPaceMargin also read the placed position, not the unmoved shadow's sMeters
  const scaleA = envA.weatherPaceScale(carA);
  const scaleB = envB.weatherPaceScale(carB);
  const scaleC = envC.weatherPaceScale(carC);
  const marginA = envA.weatherPaceMargin(carA);
  const marginB = envB.weatherPaceMargin(carB);
  const marginC = envC.weatherPaceMargin(carC);
  check("weatherPaceScale honors placeAt", scaleA === scaleB && scaleA !== scaleC, `${scaleA} ${scaleB} ${scaleC}`);
  check("weatherPaceMargin honors placeAt", marginA === marginB && marginA !== marginC, `${marginA} ${marginB} ${marginC}`);
  // Let go: read at its own place again
  envA.placeAt(carA, null);
  envA.update(1 / 60, [carA]);
  const own = envA.weather.waterAt(shadow.sMeters, shadow.lateralOffsetM, lineAt(shadow.sMeters));
  check("let go, the car is read at its own place again", gotA.ws!.waterMm === own, `${gotA.ws!.waterMm} ${own}`);
  // A placed car's wheels with none drawn: placed about its centre
  const gotD: Got = { ws: null, evo: null };
  const envD = new TrackEnvironment(track, conditions);
  const carD = stubCar(shadow, gotD);
  envD.placeAt(carD, { ...v4, wheels: [] });
  envD.update(1 / 60, [carD]);
  check("placed without wheels, it is read about its centre (finite water at each wheel)", gotD.ws!.wheelWaterMm!.every((w) => Number.isFinite(w)) && gotD.ws!.waterMm > 0);
}

main();
console.log(failures === 0 ? `All ${checks} track environment placement checks passed.` : `${failures} of ${checks} checks failed.`);
process.exit(failures === 0 ? 0 : 1);
