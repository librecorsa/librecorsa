/**
 * `npm run mod -- test <package folder>`: the checks the game's own ports get, run on a mod package, the result in
 * plain words. `check` says whether the game loads a package; this says whether what it loads drives:
 *
 * - The package, as the game's importer checks it (`check`).
 * - Each car with physics of its own, driven as the import drives a converted car (scripts/cars/ac-physics-patch.ts
 *   `driveCheck`): from rest to its top speed on a flat pad, braked to a stop, and two laps of RISE Motordrome on the
 *   autopilot when the circuit's files are here. A car on a base's physics as they are drives as that base: nothing of
 *   its own to drive.
 * - Each car's own sound bank: its engine's level at full throttle against the game's cars' (lib/sound-level.ts), and
 *   the loops it names there.
 * - Each circuit: a flying AI lap per car on its plan (LC26, F1 Teams, AMG GT3) on the full physics, as check-lines.ts
 *   drives them; a car whose plan lap isn't clean is driven again on its own careful driver, the way the game's AI
 *   takes a circuit where it has no checked plan. A circuit no car can lap cleanly either way fails.
 *
 * Nothing in the package is changed. A sound level well off the game's, or a car whose plan lap isn't clean, is a
 * warning; a car that doesn't drive sanely, a circuit no AI car laps cleanly, or a package the game won't load fails.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { anyCarById, type BuiltInCarId } from "../../src/lib/cars/car-registry";
import { VEHICLE_CLASS_OF, VEHICLE_DISPLAY_NAME, type VehicleClassId } from "../../src/lib/cars/vehicle-class";
import { modCarProfile, modDefinitions } from "../../src/lib/mods/mod-content";
import { modContentId, validateModManifest, type ModCar, type ModManifest } from "../../src/lib/mods/mod-manifest";
import type { Lc26AudioManifest } from "../../src/lib/sim/lc26-audio";
import { DEFAULT_TRACK_FILE, DEFAULT_TRACK_ID, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import type { VehicleModelId } from "../../src/types/f1";
import { driveCheck, type DriveCheck } from "../cars/ac-physics-patch";
import { loadGlbGeometry } from "../lib/glb-geometry";
import { aiLapsOn, type AiLaps } from "./lib/ai-laps";
import { classLabel } from "./lib/car-classes";
import { aiCheckWords } from "./lib/circuit-build";
import { checkPackage, hashFolder, report } from "./lib/package-check";
import { soundLevelWords } from "./lib/sound-level";

const step = (what: string) => console.log(`==> ${what}`);
const say = (what: string) => console.log(`      ${what}`);
const warn = (what: string) => console.log(`warning: ${what}`);
/** A finding, in a sentence the launcher's Mods panel lists (its `result:` line) */
const result = (what: string) => console.log(`result: ${what}`);

const lapTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

/** The drive check in words */
function driveWords(d: DriveCheck): string {
  const parts = [
    Number.isFinite(d.t100) ? `0–100 km/h in ${d.t100.toFixed(1)} s` : "never reaches 100 km/h",
    `${d.topKmh.toFixed(0)} km/h flat out`,
    d.brakeStopped ? `stops from ${d.brakeFromKmh} km/h at ${d.brakeG.toFixed(2)} g` : `doesn't stop from ${d.brakeFromKmh} km/h`,
  ];
  if (d.lap?.done) parts.push(`laps RISE on the autopilot in ${lapTime(d.lap.lapS)}`);
  return parts.join(", ");
}

/** The car's base vehicle model */
const baseOf = (c: ModCar): VehicleModelId => (typeof c.physics === "string" ? c.physics : c.physics.base) as VehicleModelId;

async function testCar(folder: string, m: ModManifest, c: ModCar, hash: string): Promise<string[]> {
  const problems: string[] = [];
  const base = baseOf(c);
  const title = `${c.title} (${modContentId(m.id, c.id)})`;
  step(`Driving ${title}`);
  const baseClass: VehicleClassId | undefined = VEHICLE_CLASS_OF[base];
  say(`class: ${classLabel(c.classId)}; base: ${VEHICLE_DISPLAY_NAME[base] ?? base} (${base})`);
  if (baseClass && baseClass !== c.classId) {
    warn(`${c.title} is in the ${classLabel(c.classId)} class on a ${classLabel(baseClass)} car's base: in an online room it races as its base, so a ${classLabel(c.classId)} room turns it away. A base of its own class keeps the two together`);
  }
  if (typeof c.physics === "string") {
    result(`${c.title} drives exactly as the game's ${VEHICLE_DISPLAY_NAME[base] ?? base}, with no physics of its own: nothing of its own to drive.`);
  } else {
    let file: unknown;
    try {
      file = JSON.parse(readFileSync(join(folder, c.physics.file), "utf8"));
    } catch (err) {
      problems.push(`${c.title}: its physics file ${c.physics.file} can't be read (${(err as Error).message})`);
      return problems;
    }
    const profile = modCarProfile(m, c, file, hash);
    if (!profile.ok) {
      problems.push(`${c.title}: the game refuses its physics file: ${profile.errors[0]}`);
      return problems;
    }
    // The lap is RISE Motordrome's: the default circuit, active whatever circuit was driven before
    if (existsSync(DEFAULT_TRACK_FILE)) setActiveTrack(DEFAULT_TRACK_ID, JSON.parse(readFileSync(DEFAULT_TRACK_FILE, "utf8")) as RawTrackJson);
    const drive = await driveCheck(profile.profile, { lap: true });
    if (drive.ok) result(`${c.title} drives sanely: ${driveWords(drive)}.`);
    else problems.push(`${c.title} doesn't drive sanely: ${drive.problems.join("; ")}`);
    if (!drive.lap) say("(RISE Motordrome isn't in this copy, so it didn't lap there: npm run fetch-dev-content fetches it)");
  }

  // Its sound: its own bank's level against the game's cars', or the game car it borrows
  if ("car" in c.sound) {
    result(`${c.title} plays the ${anyCarById(c.sound.car as BuiltInCarId)?.title ?? c.sound.car}'s sound from the game, on its own limiter.`);
  } else {
    const dir = join(folder, c.sound.dir);
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) {
      problems.push(`${c.title}: its sound folder ${c.sound.dir} has no manifest.json`);
      return problems;
    }
    let bank: Lc26AudioManifest;
    try {
      bank = JSON.parse(readFileSync(manifestPath, "utf8")) as Lc26AudioManifest;
    } catch (err) {
      problems.push(`${c.title}: its sound bank's manifest.json can't be read (${(err as Error).message})`);
      return problems;
    }
    const missing = (["int", "ext"] as const).flatMap((v) => (bank.engine?.[v] ?? []).map((e) => e.file)).filter((f) => !existsSync(join(dir, f)));
    if (missing.length) problems.push(`${c.title}: its sound bank names ${missing.length} engine loop(s) it doesn't have, the first ${missing[0]}`);
    const level = soundLevelWords(bank, c.sound.limiterRpm);
    if (level.ok) result(`${c.title}: ${level.words}.`);
    else warn(`${c.title}: ${level.words}`);
  }
  return problems;
}

function testCircuit(folder: string, m: ModManifest, t: NonNullable<ModManifest["tracks"]>[number]): string[] {
  const id = modContentId(m.id, t.id);
  step(`Lapping ${t.name} — ${t.layout} (${id}) with the AI`);
  let raw: RawTrackJson & { metadata: { mesh?: { url?: string }; aiPlans?: Record<string, unknown>; pointToPoint?: boolean } };
  try {
    raw = JSON.parse(readFileSync(join(folder, t.data), "utf8"));
  } catch (err) {
    return [`${t.name}: its track data ${t.data} can't be read (${(err as Error).message})`];
  }
  if (t.type === "hillclimb" || raw.metadata.pointToPoint) {
    result(`${t.name} is a point-to-point run: the AI's flying-lap check is for closed circuits.`);
    return [];
  }
  const mesh = raw.metadata.mesh?.url;
  if (!mesh || !existsSync(join(folder, mesh))) return [`${t.name}: its model ${mesh ?? "(none named)"} isn't in the package`];
  const checked = Object.keys(raw.metadata.aiPlans ?? {});
  say(checked.length ? `it carries the AI's plan checks for ${checked.join(", ")}` : "it carries no checks of the AI's plans: in the game every car drives its own careful way round");
  let laps: AiLaps[];
  try {
    laps = aiLapsOn(id, raw, loadGlbGeometry(join(folder, mesh)));
  } catch (err) {
    return [`${t.name}: the AI couldn't be put on it (${(err as Error).message.split("\n")[0]})`];
  }
  for (const line of aiCheckWords(laps)) result(`${t.name}: ${line.trim()}`);
  for (const l of laps.filter((x) => x.own)) {
    const name = VEHICLE_DISPLAY_NAME[l.car] ?? l.car;
    result(`${t.name}: ` + (l.own!.ok ? `on its own driver the ${name} AI laps it cleanly in ${lapTime(l.own!.lapS)}.` : `on its own driver the ${name} AI doesn't lap it cleanly either (${l.own!.wallHits} barrier hits, ${l.own!.offTrackFrames} frames off the road).`));
  }
  const clean = laps.filter((l) => l.ok || l.own?.ok);
  if (!clean.length) return [`${t.name}: no AI car laps it cleanly, on its plan or its own driver: its racing lines or its road edges need a look`];
  return [];
}

/** The command: the package's checks, its cars driven, its circuits lapped */
export async function testPackage(args: string[]): Promise<{ ok: boolean; summary: string }> {
  const folder = resolve(args[0]);
  step("Checking the package as the game loads it");
  const c = checkPackage(folder);
  report(folder, c);
  if (!c.ok) return { ok: false, summary: `${basename(folder)} isn't a package the game loads: ${c.problems[0] ?? "see above"}` };
  const parsed = validateModManifest(JSON.parse(readFileSync(join(folder, "mod.json"), "utf8")), modDefinitions());
  if (!parsed.ok) return { ok: false, summary: `${basename(folder)}: ${parsed.errors[0]}` };
  const m = parsed.manifest;
  const hash = await hashFolder(folder, c.files);
  const problems: string[] = [];
  // Cars first: their lap is on RISE Motordrome, the default circuit, before a circuit of the package is made active
  for (const car of m.cars ?? []) problems.push(...(await testCar(folder, m, car, hash)));
  for (const t of m.tracks ?? []) problems.push(...testCircuit(folder, m, t));
  for (const p of problems) console.log(`problem: ${p}`);
  const cars = m.cars?.length ?? 0;
  const tracks = m.tracks?.length ?? 0;
  const what = [cars ? `${cars} car${cars === 1 ? "" : "s"}` : "", tracks ? `${tracks} circuit${tracks === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
  if (problems.length) return { ok: false, summary: `${m.id}: ${problems.length} problem${problems.length === 1 ? "" : "s"}, the first: ${problems[0]}` };
  return { ok: true, summary: `${m.id} passes: ${what || "its liveries"} tested, as the game's own ports are` };
}
