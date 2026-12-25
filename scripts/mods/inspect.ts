/**
 * `npm run mod -- inspect <folder> [--lap] [--class …] [--base …] [--skip-fixes …] [--keep-physics] [--no-physics]`: whether an Assetto Corsa car or circuit folder will convert, in seconds and
 * without converting anything, and what the import would read from it, guess, or leave out. It only reads: nothing is
 * written into the folder, public/tracks/ or a package, and the porter's own temporary file is gone when it returns.
 *
 * - A car (data/ or data.acd, ui/ui_car.json) is read with the car importer's own pieces (importers/ac-car.ts): its data
 *   (scripts/lib/mod-data.ts), the base model chosen for it and its physics patch, driven on the flat pad
 *   (scripts/cars/ac-physics-patch.ts `drivablePhysics`), its model as lods.ini leads to it, its liveries and its sound
 *   bank. The import also drives two laps of RISE on the autopilot, which can move a car to another base: `--lap` drives
 *   them here too (15 s or more).
 * - A circuit (ui/ui_track.json, models*.ini, or .kn5 models with ai/ or data/) is read as the circuit importer reads it
 *   (importers/ac-track.ts `readAutoEntries`: the porter's --entries-only, every layout): each layout's settings, read
 *   or guessed, the models left out and why, its AI lane, its size, and the licence. What only a build finds out (a
 *   road the models don't mark, a lane off the road) it can't say.
 * - Anything else is said for what it looks like: a livery, a skin pack, a sound folder, a folder of several mods.
 *
 * Its last line is the mod tool's (`done: …` when it will convert, `failed: …` when it won't, exit 1).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { VEHICLE_CLASS_OF } from "../../src/lib/cars/vehicle-class";
import type { VehicleModelId } from "../../src/types/f1";
import { kn5Refusal, kunosContent, kunosSound, readLicence, readUiCar, type UiCar } from "../cars/ac-car-info";
import { acCarFacts, BASE_MODELS, chooseBaseModel, chooseCarClass, drivablePhysics, groupNotCarried, onlyHandling, uiCarFacts, type AcCarFacts, type AcPhysicsPatch, type Unmapped } from "../cars/ac-physics-patch";
import { classBase, classLabel, classOption } from "./lib/car-classes";
import { ModData, readCarDataWithReason } from "../lib/mod-data";
import { carModel, carTitle, fixesToSkip, fixLine, MAX_LIVERIES, previewOf, soundBanks, soundCarFor, uiFile } from "./importers/ac-car";
import { kunosLicence, licenceNotice, readAutoEntries, trackLicence, type AutoEntry } from "./importers/ac-track";
import { creditLicence, mergeReadings, PERSONAL_USE_NOTE, statementFiles } from "./lib/licences";

/** How the inspection ended: whether the folder will convert, and the last line's words */
export interface Inspection {
  ok: boolean;
  /** `done: <summary>` when it converts, `failed: <summary>` when it doesn't */
  summary: string;
}

const step = (what: string) => console.log(`==> ${what}`);
/** The warnings printed, for the last line */
let warnings = 0;
const warn = (what: string) => {
  warnings++;
  console.log(`warning: ${what}`);
};
const say = (what: string) => console.log(`  ${what}`);
const converts = (summary: string): Inspection => ({ ok: true, summary });
const wont = (summary: string): Inspection => ({ ok: false, summary });

/** "1 layout", "3 layouts" */
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
/** "a", "a and b", "a, b and c": the first six, and how many more */
function listed(names: string[]): string {
  const some = names.slice(0, 6);
  if (names.length > some.length) some.push(`${names.length - some.length} more`);
  return some.length > 1 ? `${some.slice(0, -1).join(", ")} and ${some[some.length - 1]}` : (some[0] ?? "");
}

// ---------------------------------------------------------------------------------------------------------------------
// What the folder is
// ---------------------------------------------------------------------------------------------------------------------

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
/** A folder's entries (none when it isn't one) */
const entries = (dir: string): string[] => (isDir(dir) ? readdirSync(dir) : []);
/** A folder's entry named `name` in any case, or undefined */
const named = (dir: string, name: string): string | undefined => entries(dir).find((f) => f.toLowerCase() === name.toLowerCase());
const has = (dir: string, name: string, kind: "file" | "dir") => {
  const f = named(dir, name);
  return !!f && (kind === "file" ? isFile(join(dir, f)) : isDir(join(dir, f)));
};

/**
 * A car, as the car importer takes one: its packed data (data.acd), its data/ holding car.ini, or its ui/ui_car.json.
 * A folder with ui_car.json and no data is a car without its physics, which the importer says
 */
export function looksLikeCar(dir: string): boolean {
  const data = named(dir, "data");
  return has(dir, "data.acd", "file") || (!!data && has(join(dir, data), "car.ini", "file")) || has(join(dir, named(dir, "ui") ?? "ui"), "ui_car.json", "file");
}

/**
 * A circuit, or a part of one the circuit porter has words for (an add-on, an update): ui/ui_track.json or
 * ui/<layout>/ui_track.json, a models*.ini, .kn5 models beside ai/ or data/, an AI lane folder (ai/), an
 * extension's folder (extension/), a "Track Link.txt", or a layout folder (one holding ai/ or data/ that isn't a car)
 */
export function looksLikeTrack(dir: string): boolean {
  if (looksLikeCar(dir)) return false;
  const names = entries(dir);
  const ui = named(dir, "ui");
  if (ui && (has(join(dir, ui), "ui_track.json", "file") || entries(join(dir, ui)).some((d) => has(join(dir, ui, d), "ui_track.json", "file")))) return true;
  if (names.some((f) => /^models.*\.ini$/i.test(f) && isFile(join(dir, f)))) return true;
  if (names.some((f) => /^track[ _-]?link.*\.txt$/i.test(f))) return true;
  if (has(dir, "ai", "dir") || has(dir, "extension", "dir")) return true;
  if (names.some((f) => /\.kn5$/i.test(f)) && has(dir, "data", "dir")) return true;
  return names.some((d) => !/^(ui|skins|sfx|extension|texture|animations)$/i.test(d) && isDir(join(dir, d)) && !looksLikeCar(join(dir, d)) && (has(join(dir, d), "ai", "dir") || has(join(dir, d), "data", "dir")));
}

/** The car and circuit folders inside a folder that is neither: its own folders, and an archive's content/cars and content/tracks */
function modsInside(dir: string): { cars: string[]; tracks: string[] } {
  const content = named(dir, "content");
  const roots = [dir, ...(content ? ["cars", "tracks"].map((k) => join(dir, content, named(join(dir, content), k) ?? k)) : [])];
  const subs = [...new Set(roots.flatMap((r) => entries(r).map((d) => join(r, d)).filter(isDir)))];
  return { cars: subs.filter(looksLikeCar), tracks: subs.filter(looksLikeTrack) };
}

/** What a folder that is neither a car nor a circuit looks like, in a sentence */
function whatItIs(dir: string): string {
  // The car reader's words for a single livery, a skin pack, a lone sound folder
  const missing = readCarDataWithReason(dir).missing ?? "";
  if (/^this folder (is|holds)/.test(missing)) return missing;
  const names = entries(dir);
  if (!names.length) return "the folder is empty";
  const folders = names.filter((n) => isDir(join(dir, n)));
  const files = names.filter((n) => !folders.includes(n));
  const held = [...folders.map((f) => `${f}/`), ...files];
  return (
    "it is neither an Assetto Corsa car (data/ or data.acd, with ui/ui_car.json) nor a circuit (.kn5 models with ai/ or data/, " +
    `or ui/ui_track.json): it holds ${listed(held)}`
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// A car
// ---------------------------------------------------------------------------------------------------------------------

/** A ui_car.json spec as the mod gives it, or nothing when it gives none ("--s 0-100", "--km/h": a template's) */
const claim = (spec: string | undefined): string | undefined => (spec && /\d/.test(spec.replace(/0\s*-\s*(100|60|62)\b/g, "")) ? spec.trim() : undefined);

/** The car's skin folders, the liveries the import converts (the game takes MAX_LIVERIES a car) */
function skinFolders(carDir: string): string[] {
  const skins = named(carDir, "skins");
  return skins ? entries(join(carDir, skins)).filter((d) => isDir(join(carDir, skins, d))).sort((a, b) => a.localeCompare(b)) : [];
}

/** One line of a car's facts: its drivetrain, mass, power, turbo and downforce, as the base model is chosen by them */
function factsLine(f: AcCarFacts, locked: boolean): string {
  const drive: Record<string, string> = { RWD: "rear-wheel drive", FWD: "front-wheel drive", AWD: "four-wheel drive", AWD2: "four-wheel drive" };
  return [
    f.className ? `class "${f.className}"` : "",
    f.year ? String(f.year) : "",
    drive[f.traction] ?? f.traction,
    Number.isFinite(f.massKg) ? `${Math.round(f.massKg)} kg` : "",
    f.peakKw > 0 ? `${Math.round(f.peakKw)} kW` : "",
    f.turbo ? "turbo" : "",
    !locked && f.clA > 0.05 ? `${f.clA.toFixed(2)} m² of downforce` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** The physics patch's values not carried, by kind (`groupNotCarried`), each with where it came from and why */
function printNotCarried(p: AcPhysicsPatch): void {
  // A value's kind: the group it makes on its own
  const kindOf = (u: Unmapped) => groupNotCarried([u])[0]?.kind;
  for (const g of p.notCarried) {
    say(`  ${g.count} ${g.kind} (${g.files.map((f) => `${f.file} ${f.count}`).join(", ")}):`);
    for (const u of p.unmapped.filter((x) => kindOf(x) === g.kind)) say(`    ${u.from}: ${u.why}`);
  }
}

/** What a player may choose for a car's import (importers/ac-car.ts), as the check takes it too */
interface CarChoices {
  class?: string;
  base?: string;
  "skip-fixes"?: string;
  "keep-physics"?: boolean;
  "no-physics"?: boolean;
}

/**
 * What the check found out of a car, on a line the launcher reads for the Mods panel (docs/importing-mods.md, "What the
 * converter prints"): what an import with the same choices would make of it, and its liveries, to choose from
 */
export interface CarFinding {
  name: string;
  base: { id: string; title: string };
  class: { id: string; title: string };
  /** Whether it drives on its own physics, or on its base model's (locked, unreadable, or its own don't drive) */
  physics: "own" | "base";
  /** Its own physics only spin or slide on the test drive, so they can be kept all the same (`--keep-physics`) */
  keepable?: boolean;
  /** Whether it brings a sound bank of its own */
  ownSound: boolean;
  /** The game car whose sound it has otherwise */
  sound: string;
  /** Its livery folders, as the import takes them (`--skins`) */
  liveries: string[];
}

/** A base model's name for the player: its own car's (the Liana, the Scirocco GTX), and its id */
const baseName = (base: VehicleModelId): string => (carTitle(base) !== base ? `${carTitle(base)} (${base})` : base);

async function inspectCar(carDir: string, opts: { lap: boolean; choices: CarChoices }): Promise<Inspection> {
  const folder = basename(carDir);

  step("Reading the car");
  const ui: UiCar = readUiCar(carDir);
  const mod = new ModData(carDir);
  const name = ui.name ?? folder;
  const brand = ui.brand && !name.includes(ui.brand) && ui.brand !== ui.author ? ` (${ui.brand})` : "";
  say(`${name}${brand}${ui.author ? `, by ${ui.author}` : ""}${ui.version ? `, version ${ui.version}` : ""}`);
  if (!has(join(carDir, named(carDir, "ui") ?? "ui"), "ui_car.json", "file")) warn("it has no ui/ui_car.json, so its name, class and specs are unknown: its folder's name stands in");
  const lodFiles = mod.sections("lods.ini").map((s) => mod.text("lods.ini", s, "FILE") ?? "").filter(Boolean);
  const kunos = kunosContent(carDir, ui, lodFiles);
  if (kunos) say(`Kunos Simulazioni's own car (${kunos}): it converts from your copy of Assetto Corsa, for your own use only`);
  if (!mod.present && !mod.locked) {
    say(`its data: none (${mod.missing})`);
    return wont(`${folder} won't convert: ${mod.missing ?? "no car data (data/ or data.acd with car.ini)"}`);
  }
  const locked = !mod.present;
  const dataDir = named(carDir, "data");
  if (locked) warn(`${mod.missing}. It converts all the same, driving as the base model it is matched to, with none of its own physics`);
  else say(`its data: ${dataDir && has(join(carDir, dataDir), "car.ini", "file") ? "data/ (unpacked)" : has(carDir, "data.acd", "file") ? "data.acd (packed), read with Assetto Corsa's own key" : "car.ini in the folder itself"}`);

  step("Finding its model");
  let model: ReturnType<typeof carModel>;
  try {
    model = carModel(carDir, mod.text("lods.ini", "LOD_0", "FILE"), ui.parent);
  } catch (err) {
    const why = (err as Error).message.replace(`${basename(carDir)}: `, "");
    say(`model: none (${why})`);
    return wont(`${folder} won't convert: ${why}`);
  }
  const kn5Path = join(carDir, model.kn5);
  say(`model: ${model.kn5} (${(statSync(kn5Path).size / 1024 / 1024).toFixed(1)} MB)`);
  if (model.note) say(model.note);
  if (model.warning) warn(model.warning);
  const unreadable = kn5Refusal(kn5Path);
  if (unreadable) return wont(`${folder} won't convert: ${unreadable}`);

  // The base model and the physics, as the importer chooses and checks them
  const facts = locked ? uiCarFacts(ui) : acCarFacts(mod, ui);
  const { choices } = opts;
  const askedClass = classOption(choices.class);
  if (choices.base && !BASE_MODELS.includes(choices.base as VehicleModelId)) throw new Error(`--base ${choices.base}: the bases are ${BASE_MODELS.join(", ")}`);
  const picked = chooseBaseModel(facts);
  // The class asked for starts the car on that class's base, as the import does (importers/ac-car.ts)
  const classStart = askedClass && !choices.base && facts.traction === "RWD" && VEHICLE_CLASS_OF[picked.base] !== askedClass ? (classBase(askedClass) ?? undefined) : undefined;
  const chosen = choices.base ? { base: choices.base as VehicleModelId, why: "the base asked for" } : classStart ? { base: classStart, why: "the base of the class asked for" } : picked;
  let base = chosen.base;
  let physics: AcPhysicsPatch | null = null;
  let keepable = false;
  let driveWords = "";
  if (choices["no-physics"] && !locked) {
    step("Choosing its base model");
    say(`the car, from its data: ${factsLine(facts, false)}`);
    say(`base: ${base} (${chosen.why})`);
    say(`physics: none of its own, as asked for: it drives as ${base}`);
    driveWords = "the base's own physics";
  } else if (locked) {
    step("Choosing its base model");
    say(`the car, from its ui_car.json: ${factsLine(facts, true)}`);
    say(`base: ${base} (${chosen.why})`);
    say(`physics: none of its own (locked by its author): it drives as ${base}`);
  } else {
    step(`Testing the physics${opts.lap ? " (with two laps of RISE on each base it tries, 15 s or more)" : " (a few seconds)"}`);
    say(`the car, from its data: ${factsLine(facts, false)}`);
    let fitted: Awaited<ReturnType<typeof drivablePhysics>>;
    try {
      fitted = await drivablePhysics(carDir, {
        base: choices.base as VehicleModelId | undefined,
        prefer: classStart,
        ui,
        lap: opts.lap,
        skipFixes: fixesToSkip(choices["skip-fixes"]),
      });
    } catch (err) {
      return wont(`${folder} won't convert: its physics can't be made: ${(err as Error).message}`);
    }
    physics = fitted.patch;
    const drive = fitted.drive;
    base = physics.base;
    say(`base: ${physics.base} (${physics.why})`);
    say(`physics: ${physics.mapped.length} of the car's values carried onto ${physics.base}, ${physics.unmapped.length} not`);
    printNotCarried(physics);
    // What the import would say of its own physics, when it keeps them
    const kept = !drive.ok && !!choices["keep-physics"] && onlyHandling(drive.problems);
    if (drive.ok || kept) {
      for (const w of new Set(physics.warnings)) warn(w);
      for (const x of physics.fixes) fixLine(x);
    }
    const acc = claim(ui.specs.acceleration);
    const top = claim(ui.specs.topspeed);
    say(
      `driven on a flat pad: 0–100 km/h in ${Number.isFinite(drive.t100) ? `${drive.t100.toFixed(2)} s` : "never"}${acc ? ` (ui_car.json says "${acc}")` : ""}, ` +
        `${drive.topKmh.toFixed(0)} km/h flat out${top ? ` (ui_car.json says "${top}")` : ""}, ` +
        (drive.brakeStopped ? `${drive.brakeFromKmh}→0 km/h in ${drive.brakeM.toFixed(0)} m (${drive.brakeG.toFixed(2)} g)` : `no stop from ${drive.brakeFromKmh} km/h`) +
        (drive.lap ? `; two laps of RISE on the autopilot: ${drive.lap.done ? `${drive.lap.lapS.toFixed(2)} s a lap` : "not finished"}` : ""),
    );
    if (kept) warn(`on the test drive ${drive.problems.join("; ")}: it keeps its own physics all the same, as you chose`);
    else if (!drive.ok) {
      const also = fitted.tried.map((t) => t.base).filter((b) => b !== physics?.base);
      const why = `its physics don't drive sanely on ${physics.base}: ${drive.problems.join("; ")}${also.length ? `. It was tried on ${listed(also)} as well, and drove on none of them` : ""}`;
      // A base named is the player's: the import refuses the car on it. Otherwise it drives as its base does
      if (choices.base) return wont(`${folder} won't convert on that base: ${why}. Try another --base, or --no-physics to drive as the base does`);
      warn(`${why}, so the import has it drive as ${physics.base} with none of its own physics`);
      keepable = onlyHandling(drive.problems);
      if (keepable) say("its own physics can be kept all the same with --keep-physics (a drift car's setup slides by design)");
      physics = null;
    }
    if (!opts.lap) say("the import also drives two laps of RISE on the autopilot, which can move it to another base (--lap drives them here, 15 s or more)");
    driveWords = physics ? `its own physics (${physics.mapped.length} values)` : "the base's own physics (its own don't drive)";
  }

  const kind = chooseCarClass(facts, base);
  const classId = askedClass ?? kind.classId;
  say(`class: ${classLabel(classId)} (${askedClass ? "asked for" : kind.why})`);

  step("Its liveries, sound and pictures");
  const skins = skinFolders(carDir);
  if (skins.length) say(`liveries: ${skins.length} (skins/), the first ${skins.length > 1 ? `the paint it is made in, and ${skins.length - 1} more` : "the paint it is made in"}`);
  else say("liveries: none in skins/: it is made in its model's own paint");
  if (skins.length > MAX_LIVERIES) warn(`it has ${skins.length} liveries and the game takes ${MAX_LIVERIES} a car: ${skins.length - MAX_LIVERIES} are left out`);
  const limiter = mod.num("engine.ini", "ENGINE_DATA", "LIMITER");
  const borrowed = soundCarFor(base, limiter, facts.turbo);
  const banks = soundBanks(carDir, folder);
  const soundWords = banks.length ? "its own sound" : `the ${carTitle(borrowed)}'s sound`;
  if (banks.length) {
    say(`sound: its own bank, sfx/${basename(banks[0])}${banks.length > 1 ? ` (of ${banks.length})` : ""}, converted by the import (were it not to convert, the ${carTitle(borrowed)}'s from the game)`);
  } else say(`sound: no bank in sfx/: it uses the ${carTitle(borrowed)}'s sound from the game`);
  const finding: CarFinding = {
    name,
    base: { id: base, title: carTitle(base) },
    class: { id: classId, title: classLabel(classId) },
    physics: physics ? "own" : "base",
    ...(keepable ? { keepable } : {}),
    ownSound: banks.length > 0,
    sound: borrowed,
    // As many as the import takes, each a folder a comma-separated --skins can name
    liveries: skins.filter((d) => !d.includes(",")).slice(0, MAX_LIVERIES),
  };
  console.log(`car: ${JSON.stringify(finding)}`);
  const kunosBank = kunosSound(carDir);
  if (kunosBank) say(`${kunosBank}: its own bank is converted all the same`);
  const preview = skins.map((s) => previewOf(carDir, s)).find(Boolean);
  const badge = uiFile(carDir, /^badge\.png$/i) ?? uiFile(carDir, /^logo\.png$/i) ?? (has(carDir, "logo.png", "file") ? "logo.png" : null);
  if (preview || badge) say(`picture: ${preview ? `${basename(join(preview, "..", ".."))}/${basename(join(preview, ".."))}/${basename(preview)}` : `its ${basename(badge!)}`}`);
  else warn("it has no preview picture or badge, so the car browser shows it without a picture");

  // What its author allows: ui_car.json's licence, the text files beside the car and its skins' readmes
  const licence = readLicence(carDir, ui);
  const held = mergeReadings([licence.reading, ...skins.flatMap((s) => statementFiles(join(carDir, named(carDir, "skins") ?? "skins", s), { anyText: true }).map((st) => st.reading))]);
  const terms = kunos ? { license: "unknown", note: PERSONAL_USE_NOTE, personal: true } : creditLicence(held);
  if (kunos) say("licence: Kunos Simulazioni's own: the package is for your own use only. Keep it to yourself");
  else if (terms.personal) say(`licence: none that lets a converted copy be shared (${held.problems.slice(0, 2).join("; ")}): the package is for your own use only`);
  else say(`licence: ${terms.license}: the package may be shared under it, crediting the author`);

  const n = Math.max(1, Math.min(skins.length, MAX_LIVERIES));
  const liveries = `${n} ${n === 1 ? "livery" : "liveries"}`;
  if (locked) return converts(`${folder} converts on a stand-in base: ${name} drives as the ${baseName(base)}, its own physics locked by its author; ${liveries}, ${soundWords}`);
  return converts(`${folder} converts: ${name} on the ${baseName(base)} base with ${driveWords}, ${liveries}, ${soundWords}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// A circuit
// ---------------------------------------------------------------------------------------------------------------------

/** A layout's entry as the porter writes it, with the keys the importer's type leaves out (ac_mod_entry.auto_entry) */
type Entry = AutoEntry & {
  kn5_files: string[];
  _auto: AutoEntry["_auto"] & {
    facts: { key: string; value: unknown; from: string }[];
    /** Notes on the models left out: "<file>: <why>" */
    models: string[];
    /** Notes on the models a models INI moves or turns, drawn where it puts them: "<file>: placed by <ini>" */
    placed?: string[];
    /** The files that may hold the layout's AI lane, the best first; then the other layouts' */
    lanes: string[];
    otherLanes: string[];
  };
};

/** The most a layout's build holds: its 0.5 m raster over the road and 120 m round it (scripts/tracks/ac_mod_lane.py) */
const BUILD_MAX_CELLS = 3.0e8;
/** A lane longer than this is a free-roam map's every road, not a course; the porter passes over it (ac_mod_lane.py) */
const MAX_LANE_M = 80000;

/** An AI lane's spread (m, east-west and north-south) and length, or null when it doesn't read as one (ac_mod_entry.lane_shape) */
export function laneSpread(path: string): { w: number; h: number; lengthM: number } | null {
  let data: Buffer;
  try {
    data = readFileSync(path);
  } catch {
    return null;
  }
  if (data.length < 16) return null;
  const n = data.readInt32LE(4);
  if (n < 50 || data.length < 16 + n * 20) return null;
  const stride = Math.max(1, Math.floor(n / 4096));
  let [x0, x1, z0, z1, length] = [Infinity, -Infinity, Infinity, -Infinity, 0];
  let last: [number, number] | null = null;
  for (let i = 0; i < n; i += stride) {
    const x = data.readFloatLE(16 + i * 20);
    const z = data.readFloatLE(16 + i * 20 + 8);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    [x0, x1, z0, z1] = [Math.min(x0, x), Math.max(x1, x), Math.min(z0, z), Math.max(z1, z)];
    if (last) length += Math.hypot(x - last[0], z - last[1]);
    last = [x, z];
  }
  return { w: x1 - x0, h: z1 - z0, lengthM: length };
}

/** The spread data/map.ini gives the layout's map (m), or null when it gives none (a placeholder of a few metres) */
export function mapSpread(layoutPath: string): { w: number; h: number } | null {
  const data = named(layoutPath, "data");
  const ini = data && named(join(layoutPath, data), "map.ini");
  if (!data || !ini) return null;
  const text = readFileSync(join(layoutPath, data, ini), "latin1");
  const num = (key: string) => Number(new RegExp(`^\\s*${key}\\s*=\\s*([-\\d.eE+]+)`, "mi").exec(text)?.[1]);
  const [w, h, scale] = [num("WIDTH"), num("HEIGHT"), num("SCALE_FACTOR")];
  if (![w, h, scale].every((v) => Number.isFinite(v) && v > 0) || w * scale < 100 || h * scale < 100) return null;
  return { w: w * scale, h: h * scale };
}

/**
 * Whether a layout's course spreads too far to build (a map of a whole region), against the most a build holds, as the
 * porter refuses one (ac_mod_lane.too_large). Its own AI lane is the course the porter builds along, and the road along
 * it spreads at least as far: a lane too large is a refusal. Without a lane that reads as a course (none, or a free-roam
 * map's every road, which the porter passes over), its map (data/map.ini) is only a hint: the course the build traces
 * on its road may be smaller, so a map too large is a warning
 */
export function courseTooLarge(layoutPath: string, lanes: string[]): { refusal?: string; warning?: string } {
  const cells = (w: number, h: number) => ((w + 240) / 0.5) * ((h + 240) / 0.5);
  const km = (m: number) => (m / 1000).toFixed(0);
  const own = lanes.filter((l) => /\.ai$/i.test(l)).map((l) => laneSpread(join(layoutPath, l))).find((s) => s && s.lengthM <= MAX_LANE_M);
  if (own) {
    if (cells(own.w, own.h) <= BUILD_MAX_CELLS) return {};
    return { refusal: `its course (its AI lane) spreads over ${km(own.w)} by ${km(own.h)} km, a whole region's map: too large to convert as one circuit (its build would need more than the 12 GB of memory or so the converter allows itself, which a 16 GB computer can spare)` };
  }
  const map = mapSpread(layoutPath);
  if (map && cells(map.w, map.h) > BUILD_MAX_CELLS) {
    return { warning: `its map (data/map.ini) spreads over ${km(map.w)} by ${km(map.h)} km, a whole region's: if the course its build finds runs that far, it is too large to convert as one circuit` };
  }
  return {};
}

/** A fact's value as a line shows it: a list joined, cut to 60 characters */
function shown(v: unknown): string {
  const s = Array.isArray(v) ? v.map(String).join("; ") : v === null || v === undefined ? "" : String(v);
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

/** Each value of the layout's settings, read from the mod or guessed, with where it came from */
function printFacts(e: Entry): void {
  for (const f of e._auto.facts ?? []) {
    if (f.key === "kn5_files") continue;
    const guessed = f.from.startsWith("guessed: ");
    const where = f.from.replace(/^guessed: /, "");
    if (f.key === "physicsNodeOverrides") {
      const notes = Array.isArray(f.value) ? (f.value as unknown[]).map(String) : [];
      const shared = notes.length === 1 && /shared surface names/.test(notes[0]);
      say(`  ${"read".padEnd(8)} ${"surfaces".padEnd(16)} ${(shared ? "the shared surface names" : `${count(notes.length, "key")} of its own: ${shown(notes)}`).padEnd(60)} ${where}`);
      continue;
    }
    say(`  ${(guessed ? "GUESSED" : "read").padEnd(8)} ${f.key.padEnd(16)} ${shown(f.value).padEnd(60)} ${where}`);
  }
}

async function inspectTrack(folder: string): Promise<Inspection> {
  const shortName = basename(folder);
  step("Reading the circuit's layouts (the circuit porter, a few seconds)");
  let read: ReturnType<typeof readAutoEntries>;
  try {
    read = readAutoEntries(folder, {});
  } catch (err) {
    // The porter's reason leads its message (lib/toolchain.ts run); the command it ran follows in brackets
    const why = ((err as Error).message.split("\n").find((l) => l.trim()) ?? "the circuit porter stopped").trim();
    return wont(`${shortName} won't convert: ${why}`);
  }
  if (resolve(read.src) !== resolve(folder)) say(`the circuit is in ${read.src}`);
  const keyOf = (layout: string) => read.layouts.find((l) => l.layout === layout)?.key ?? layout;
  say(`${count(read.layouts.length, "layout")}: ${listed(read.layouts.map((l) => (l.name ? `${l.key} (${l.name})` : l.key)))}`);

  const ready: Entry[] = [];
  const refused: { key: string; why: string }[] = [];
  const twins: string[] = [];
  const n = read.entries.length;
  read.entries.forEach((row, k) => {
    const key = keyOf(row.layout);
    step(`Layout ${k + 1}/${n}: ${key}`);
    if (row.error) {
      warn(`The layout ${key} can't be converted: ${row.error}`);
      refused.push({ key, why: row.error });
      return;
    }
    if (row.sameAs !== undefined) {
      say(`the same circuit as ${keyOf(row.sameAs)} (the same road and models): converted once, as that one`);
      twins.push(key);
      return;
    }
    const e = row.entry as Entry;
    say(`${e.name} — ${e.layout}${e._auto.uiLengthM ? `, ${(e._auto.uiLengthM / 1000).toFixed(3)} km by its ui_track.json` : ""}`);
    printFacts(e);
    const modelsFrom = e._auto.facts?.find((f) => f.key === "kn5_files")?.from;
    say(`models: ${count(e.kn5_files.length, "model")}${modelsFrom ? ` (${modelsFrom})` : ""}: ${listed(e.kn5_files)}`);
    for (const note of e._auto.models ?? []) {
      const m = /^(.*?): (.*)$/.exec(note);
      say(`  left out: ${m ? `${m[1]} — ${m[2].replace(/, left out$/, "")}` : note}`);
    }
    for (const note of e._auto.placed ?? []) {
      const m = /^(.*?): placed by (.*)$/.exec(note);
      say(`  placed: ${m ? `${m[1]} — by ${m[2]}` : note}`);
    }
    const lanes = e._auto.lanes ?? [];
    const others = e._auto.otherLanes ?? [];
    if (lanes.length) say(`AI lane: has its own lane file, ${lanes[0]}${lanes.length > 1 ? ` (and ${count(lanes.length - 1, "more candidate")})` : ""}`);
    else if (others.length) say(`AI lane: no lane file of its own: it may borrow another layout's (${listed(others)}) if one runs on its road, else its course is traced along its road`);
    else warn(`The layout ${key} has no AI lane: its build traces a course along its road, and fails if the road doesn't close into a loop or run from one end to another`);
    const layoutPath = e.layout_dir ? join(read.src, e.layout_dir) : read.src;
    const size = courseTooLarge(layoutPath, lanes);
    if (size.warning) warn(`The layout ${key}: ${size.warning}`);
    if (size.refusal) {
      warn(`The layout ${key} can't be converted: ${size.refusal}`);
      refused.push({ key, why: size.refusal });
      return;
    }
    ready.push(e);
  });

  step("The licence");
  const first = ready[0] ?? (read.entries.find((r) => r.entry)?.entry as Entry | undefined);
  if (first) {
    const kunos = ready.map((e) => e._auto.kunos).find(Boolean);
    const lic = kunosLicence(trackLicence(read.src, (ready.length ? ready : [first]).map((e) => e.layout_dir), undefined), kunos);
    const games = ready.flatMap((e) => (e._auto.gameCircuit ? [e._auto.gameCircuit] : []));
    for (const l of licenceNotice(first, lic, games)) say(l);
  } else say("none read: no layout's settings could be read");

  const found = read.layouts.length;
  const same = twins.length ? ` (and ${twins.length} the same circuit as one of them)` : "";
  if (!ready.length) {
    if (refused.length === 1) return wont(`${shortName} won't convert: ${refused[0].why}`);
    return wont(`${shortName} won't convert: none of its ${found} layouts can be converted (above)`);
  }
  const names = ready.map((e) => (e.layout && e.layout !== e.name ? e.layout : e.name));
  const left = refused.length ? `; ${count(refused.length, "layout")} won't (${listed(refused.map((r) => r.key))})` : "";
  return converts(
    `${shortName} will convert: ${ready.length} of ${count(found, "layout")}${same} (${ready[0].name}: ${listed(names)})${left}. ` +
      "Its road and AI lane are checked as it is built, a few minutes a layout",
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------------------------------------------------

/** `inspect <folder> [--lap]`: reads the folder and says whether it will convert (`Inspection`) */
export async function inspect(argv: string[]): Promise<Inspection> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      lap: { type: "boolean" },
      class: { type: "string" },
      base: { type: "string" },
      "skip-fixes": { type: "string" },
      "keep-physics": { type: "boolean" },
      "no-physics": { type: "boolean" },
      // An import's other choices, which change nothing the check looks at
      skins: { type: "string" },
      sound: { type: "string" },
    },
  });
  const target = positionals[0];
  if (!target) return wont("name the folder to inspect: an Assetto Corsa car (content/cars/<car>) or circuit (content/tracks/<circuit>)");
  const dir = resolve(target);
  if (!isDir(dir)) return wont(existsSync(dir) ? `${dir} is a file: inspect reads a car's or circuit's folder` : `${dir}: no such folder`);
  const opts = { lap: !!values.lap, choices: values };
  const t0 = performance.now();
  warnings = 0;
  const timed = (r: Inspection): Inspection => {
    console.log(`      read in ${((performance.now() - t0) / 1000).toFixed(1)} s, nothing written`);
    return r.ok && warnings ? { ...r, summary: `${r.summary} (${count(warnings, "warning")} above)` } : r;
  };

  if (looksLikeCar(dir)) {
    console.log(`${basename(dir)}: an Assetto Corsa car`);
    return timed(await inspectCar(dir, opts));
  }
  if (looksLikeTrack(dir)) {
    console.log(`${basename(dir)}: an Assetto Corsa circuit`);
    return timed(await inspectTrack(dir));
  }
  // A folder holding one mod (an archive unpacked into a folder of its own, its content/cars or content/tracks): that one
  const inside = modsInside(dir);
  const all = [...inside.cars, ...inside.tracks];
  if (all.length === 1) {
    const one = all[0];
    const car = inside.cars.length === 1;
    console.log(`${basename(dir)}: a folder holding one Assetto Corsa ${car ? "car" : "circuit"}, ${one}`);
    return timed(car ? await inspectCar(one, opts) : await inspectTrack(one));
  }
  if (all.length > 1) {
    const what = [inside.cars.length ? count(inside.cars.length, "car") : "", inside.tracks.length ? count(inside.tracks.length, "circuit") : ""].filter(Boolean).join(" and ");
    console.log(`${basename(dir)}: a folder of ${what}`);
    return timed(wont(`${basename(dir)} is a folder of ${what} (${listed(all.map((d) => basename(d)))}): inspect each one's own folder`));
  }
  console.log(`${basename(dir)}: not a car or a circuit`);
  return timed(wont(`${basename(dir)} won't convert: ${whatItIs(dir)}`));
}
