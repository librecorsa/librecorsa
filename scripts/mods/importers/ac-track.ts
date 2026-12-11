/**
 * An Assetto Corsa circuit mod as a mod package, with no setup: the converter reads the circuit's settings from the
 * mod itself (scripts/tracks/ac_mod_entry.py: its layouts, models, ui_track.json, surfaces.ini and readme) where a
 * circuit the game hosts has a hand-written entry, builds each layout into public/tracks/<working id> with
 * --no-register, and the packager puts them in one package: a circuit for each layout, which the game shows on one
 * card. A layout that is another again (a wet or a "rare" copy, the same road the same way round) is converted once.
 * A layout that fails is reported, and the others are packaged; the import fails only when none could be.
 *
 * Most Assetto Corsa mods don't allow sharing. The package is always made, and its licence is decided here with the one
 * reader every importer uses (lib/licences.ts), from every text file in the mod's folder and its layouts': unless they
 * name a licence that lets a converted copy be shared, with nothing that takes it back, or the modder's settings name
 * one (their record of the author's permission), its credit's licence is "unknown" with the personal-use note, and the
 * import says so. The mod's statements go in the package; the licence's text too when it may be shared.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { packageCircuit, readCircuitEntry, type CircuitEntry } from "../lib/circuit-package";
import { carriedName, creditLicence, licenceTextFiles, mergeReadings, PERSONAL_USE_NOTE, readLicenceText, statementFiles, type LicenceReading, type Statement } from "../lib/licences";
import { localIdFrom, packageCredit, type SourceCredit } from "../lib/manifest-file";
import { importTarget, LINE_OPTIONS, LINE_USAGE, lineArgs, PACKAGE_USAGE, parseImportArgs, type Importer } from "../lib/importer";
import { report } from "../lib/package-check";
import { BUILT_TRACKS_DIR, runPython } from "../lib/toolchain";
import { aiCheckWords, checkAiLines, circuitDefaultsNote, withCircuitDefaults, writeCircuitSettings } from "../lib/circuit-build";

const PORTER = "scripts/tracks/port_ac_track.py";

/** The entry port_ac_track.py reads from a mod (`--entry-only`): what the importer needs of it */
export interface AutoEntry {
  folder: string;
  layout_dir: string;
  name: string;
  layout: string;
  description?: string;
  /** "street", "hillclimb" or "oval" from the mod's tags; absent for a permanent circuit */
  type?: string;
  credit: SourceCredit;
  _auto: {
    layouts: string[];
    uiLengthM: number | null;
    version: string | null;
    facts?: { key: string; from: string }[];
    /** The game's own circuit built from this layout of the mod, if it has one */
    gameCircuit?: { id: string; author: string };
    /** Why the circuit is Kunos's own (ac_mod_entry.kunos_circuit): converted for the player's own use only */
    kunos?: string | null;
  };
}

/** Every layout of a mod as the porter reads them (`--entries-only`, ac_mod_entry.all_entries) */
export interface AutoEntries {
  /** The track folder: the folder named, or the one inside it that holds the circuit */
  src: string;
  layouts: { layout: string; key: string; name: string }[];
  /** Each layout's entry, or why it can't be read, or the layout it is again */
  entries: { layout: string; key: string; entry?: AutoEntry; error?: string; sameAs?: string }[];
}

/** What the porter says of each layout it was given (`--results`) */
interface LayoutResult {
  id: string;
  layout: string | null;
  ok: boolean;
  error?: string;
  warnings?: string[];
  seconds?: number;
}

/** The porter's options for the mod: its folder, the layout, the modder's overrides */
const sourceArgs = (folder: string, values: { layout?: string; settings?: string }): string[] => [
  "--src",
  folder,
  // As --layout=<name>, so that a folder named like an option ("-reverse") stays a name
  ...(values.layout !== undefined ? [`--layout=${values.layout}`] : []),
  ...(values.settings ? ["--settings", resolve(values.settings)] : []),
];

/** Runs the porter for a JSON file it writes (`--entry-only` / `--entries-only`) */
function porterJson<T>(folder: string, values: { layout?: string; settings?: string }, flag: string): T {
  const tmp = mkdtempSync(join(tmpdir(), "ac-track-"));
  try {
    const out = join(tmp, "entry.json");
    runPython(PORTER, ["modimport_entry", ...sourceArgs(folder, values), flag, out]);
    return JSON.parse(readFileSync(out, "utf8")) as T;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The entry the porter reads from the mod, with the modder's overrides merged over it: one layout's */
export const readAutoEntry = (folder: string, values: { layout?: string; settings?: string }): AutoEntry => porterJson<AutoEntry>(folder, values, "--entry-only");

/** Every layout's entry (or the one `layout` names), with the modder's overrides merged over each */
export const readAutoEntries = (folder: string, values: { layout?: string; settings?: string }): AutoEntries => porterJson<AutoEntries>(folder, values, "--entries-only");

/** A mod's version as a package's ("v1.8.5" → "1.8.5"), or nothing */
export const packageVersion = (v: string | null | undefined): string | undefined => {
  const m = /\d+(?:\.\d+){0,3}(?:[-+][\w.]+)?/.exec(v ?? "");
  return m ? m[0].slice(0, 32) : undefined;
};

/**
 * The circuit's id in the package: its layout's folder, or the track folder's for a mod with one layout. A layout
 * folder that starts with words of the track folder's name (acf_grand_valley_short in acf_grand_valley,
 * silverstone_f1_2021 in ks_silverstone) or with "layout" is named by the rest, which ids cut to 16 characters would
 * otherwise lose
 */
export function circuitIdFrom(entry: Pick<AutoEntry, "folder" | "layout_dir">): string {
  const lay = entry.layout_dir;
  const folderWords = new Set(entry.folder.toLowerCase().split(/[-_ .]+/).filter(Boolean));
  const words = [...lay.matchAll(/[^-_ .]+/g)];
  const k = words.findIndex((w) => !folderWords.has(w[0].toLowerCase()) && w[0].toLowerCase() !== "layout");
  const rest = k >= 0 ? lay.slice(words[k].index) : "";
  return localIdFrom(/[a-z0-9]/i.test(rest) ? rest : lay || entry.folder);
}

/** Ids in the package for the circuits `entries`, in order: `circuitIdFrom` each, with a number on any it repeats */
export function circuitIds(entries: Pick<AutoEntry, "folder" | "layout_dir">[]): string[] {
  const taken = new Set<string>();
  return entries.map((e) => {
    const base = circuitIdFrom(e);
    let id = base;
    for (let k = 2; taken.has(id); k++) id = `${base.slice(0, 16 - `-${k}`.length).replace(/[-_]+$/, "")}-${k}`;
    taken.add(id);
    return id;
  });
}

/**
 * The id a circuit is built under in public/tracks/ (`modimport_…`), off the game's lists: short, so that the build's
 * paths stay well inside Windows' 260 characters, and the package's part cut with a hash of the whole so that two
 * packages never share one. Given the folder it is imported from, the hash takes that in too, and is always there:
 * two mods with the same package id (imported into different mods folders, as the corpus survey does, several at once)
 * then never build in the same place
 */
export function buildId(packageId: string, localId: string, from?: string): string {
  const slug = packageId.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const hash = createHash("sha1").update(from === undefined ? packageId : `${packageId}
${from.toLowerCase()}`).digest("hex").slice(0, 6);
  const part = from === undefined && slug.length <= 20 ? slug : `${slug.slice(0, 13).replace(/_+$/, "")}_${hash}`;
  return `modimport_${part}_${localId.replace(/[^a-z0-9]+/g, "_")}`;
}

/** The circuit's licence, as its package's credit gives it */
export interface TrackLicence {
  /** The mod's statements: every text file in its folder and its layouts' (`<layout>/<file>`) */
  statements: Statement[];
  /** What decides it: the mod's statements, or the licence in the modder's settings */
  reading: LicenceReading;
  fromSettings: boolean;
  license: string;
  licenseUrl?: string;
  note?: string;
  personal: boolean;
  /** Why the circuit is Kunos's own, when it is: personal use whatever the mod or the settings say */
  kunos?: string;
}

/**
 * Kunos's own circuits (and mods made of them) convert from the player's own copy of Assetto Corsa, for that player
 * alone: their package's credit is personal use, whatever licence the mod or the modder's settings name, and no licence
 * text goes in it
 */
export function kunosLicence(lic: TrackLicence, kunos: string | null | undefined): TrackLicence {
  return kunos ? { ...lic, license: "unknown", licenseUrl: undefined, note: PERSONAL_USE_NOTE, personal: true, kunos } : lic;
}

/**
 * The circuit's licence: what every text file in the mod's folder and its layouts' says, read whole. A licence in the
 * modder's settings (`{"credit": {"license": …}}`, their record of the author's permission) is read instead: one this
 * tool carries is shared under, with its text; words that name none ("Used with permission") are kept as written,
 * with no text; one that restricts ("All rights reserved", ND) is personal use. Personal use is always the credit's
 * "unknown" with the one note, whatever note the settings give
 */
export function trackLicence(folder: string, layoutDirs: string | string[], settings: SourceCredit | undefined): TrackLicence {
  const dirs = [...new Set((typeof layoutDirs === "string" ? [layoutDirs] : layoutDirs).filter(Boolean))];
  const statements = [folder, ...dirs.map((d) => join(folder, d))].flatMap((d, i) =>
    statementFiles(d, { anyText: true }).map((s) => (i === 0 ? s : { ...s, file: `${dirs[i - 1]}/${s.file}` })),
  );
  const mod = mergeReadings(statements.map((s) => s.reading));
  if (!mod.licences.length && !mod.problems.length) mod.problems.push("the mod states no licence");
  const own = settings?.license?.trim();
  if (own && own.toLowerCase() !== "unknown") {
    const r = readLicenceText(own);
    if (!r.licences.length && !r.problems.length) {
      return { statements, reading: r, fromSettings: true, license: own, licenseUrl: settings?.licenseUrl ?? undefined, note: settings?.note ?? undefined, personal: false };
    }
    const terms = creditLicence(r);
    return { statements, reading: r, fromSettings: true, ...terms, note: terms.note ?? settings?.note ?? undefined };
  }
  const terms = creditLicence(mod);
  return { statements, reading: mod, fromSettings: false, ...terms, note: terms.note ?? settings?.note ?? undefined };
}

/** What the import tells the modder about sharing what it made */
export function licenceNotice(entry: AutoEntry, lic: TrackLicence, gameCircuits: { id: string; author: string }[] = entry._auto.gameCircuit ? [entry._auto.gameCircuit] : []): string[] {
  const lines: string[] = [];
  for (const g of gameCircuits) {
    lines.push(`LibreCorsa hosts this circuit as "${g.id}", with ${g.author}'s permission for the game. That permission is the game's: it doesn't cover your copy.`);
  }
  if (lic.kunos) {
    lines.push(
      `FOR PERSONAL USE ONLY. ${entry.name} is Kunos Simulazioni's own circuit (${lic.kunos}), converted from your copy of`,
      "Assetto Corsa. Keep it on your own machine: don't upload, host or share it.",
    );
  } else if (lic.personal) {
    lines.push(
      `FOR PERSONAL USE ONLY. ${entry.name} by ${entry.credit.author ?? "an unknown author"} ${lic.fromSettings ? "has a licence in your settings that" : "names no licence that"} ` +
        `lets a converted copy be shared, and the package's credit says "${PERSONAL_USE_NOTE}".`,
      ...lic.reading.problems.map((p) => `  ${p}`),
      "Keep it on your own machine: don't upload, host or share it without the author's permission. With it, add the",
      'licence to your settings and import again: --settings <file> with {"credit": {"license": "Used with permission"}}.',
    );
  } else if (lic.fromSettings) {
    lines.push(`Licence from your settings: ${lic.license}. Keep a record of the author's permission with the package.`);
  } else {
    lines.push(`Licence named by the mod: ${lic.license}. Its statements and the licence's text are in the package: credit it as they ask.`);
  }
  return lines;
}

/** The package's description: the mod's own when it gives one, else what it holds */
function packageDescription(first: AutoEntry, layouts: number): string | undefined {
  const guessed = first._auto.facts?.some((f) => f.key === "description" && f.from.startsWith("guessed")) ?? false;
  if (!guessed || layouts < 2) return first.description;
  const by = first.credit.author && first.credit.author !== "Unknown" ? `${first.credit.author}'s` : "an";
  return `${first.name}, ${layouts} layouts, converted from ${by} Assetto Corsa mod.`;
}

const km = (m: number) => `${(m / 1000).toFixed(3)} km`;

const importer: Importer = {
  summary: "an Assetto Corsa circuit mod (its track folder), every layout, set up from the mod itself",
  usage: `<track folder> [--layout <name>] [--settings <overrides.json>] [--id <circuit id>]
  <track folder>           the mod's folder in content/tracks: the one holding the .kn5 models, ui/ and data/ or the layout folders
  --layout <name>          only this layout (its folder, or its name in the game); by default every layout of the mod is
                           converted, each a circuit of the package
  --settings <file>        values to use over the ones read from the mod, for every layout (the keys AC_TRACKS entries
                           take in scripts/tracks/port_ac_track.py: name, layout, country, city, baseAltitudeM, credit…)
  --id <id>                the circuit's id in the package, for a mod with one layout or with --layout (default: made
                           from the layout's folder)
${LINE_USAGE}
${PACKAGE_USAGE}`,
  async run(argv) {
    const { values, positionals } = parseImportArgs(argv, {
      layout: { type: "string" },
      settings: { type: "string" },
      id: { type: "string" },
      ...LINE_OPTIONS,
    });
    const folder = positionals[0] && resolve(positionals[0]);
    if (!folder || !existsSync(folder)) throw new Error("name the mod's track folder (Assetto Corsa's content/tracks/<circuit>)");
    if (values.settings && !existsSync(resolve(values.settings))) throw new Error(`${values.settings}: no such settings file`);

    // 1. Every layout's settings, read from the mod: what the package is called; its licence, from the mod's
    // statements and the modder's settings (Kunos's own circuits: personal use). A refusal (an encrypted model) stops here
    console.log("==> Reading the mod's layouts and settings");
    const read = readAutoEntries(folder, values);
    const todo = read.entries.filter((r): r is typeof r & { entry: AutoEntry } => !!r.entry);
    const unread = read.entries.filter((r) => r.error);
    const twins = read.entries.filter((r) => r.sameAs !== undefined);
    const keyOf = (layout: string) => read.layouts.find((l) => l.layout === layout)?.key ?? layout;
    for (const r of unread) console.log(`warning: The layout ${keyOf(r.layout)} can't be converted: ${r.error}`);
    for (const r of twins) console.log(`      ${keyOf(r.layout)}: the same circuit as ${keyOf(r.sameAs ?? "")} (the same road and models), converted once`);
    if (!todo.length) {
      throw new Error(
        unread.length === 1 ? (unread[0].error ?? "the layout can't be converted") : `None of the mod's ${unread.length} layouts can be converted (above).`,
      );
    }
    if (values.id !== undefined && todo.length > 1) {
      throw new Error(`--id names one circuit, and this mod has ${todo.length} layouts to convert: pick one with --layout, or leave --id out`);
    }
    const first = todo[0].entry;
    const own = values.settings ? (JSON.parse(readFileSync(resolve(values.settings), "utf8")) as { credit?: unknown }).credit : undefined;
    const kunos = todo.map((r) => r.entry._auto.kunos).find(Boolean);
    if (kunos) console.log(`  Kunos Simulazioni's own circuit (${kunos}): converted from your copy of Assetto Corsa, for your own use only`);
    const lic = kunosLicence(trackLicence(read.src, todo.map((r) => r.entry.layout_dir), own && typeof own === "object" ? (own as SourceCredit) : undefined), kunos);
    const credit = packageCredit({ ...first.credit, license: lic.license, licenseUrl: lic.licenseUrl ?? null, note: lic.note ?? null });
    const { info, packageDir } = importTarget(
      { ...values, version: values.version ?? packageVersion(first._auto.version) },
      { author: credit.author, name: first.name, credit, description: packageDescription(first, todo.length), folder: read.src },
    );
    const localIds = values.id !== undefined ? [localIdFrom(values.id)] : circuitIds(todo.map((r) => r.entry));
    // Build ids lose what tells some local ids apart ("-" and "_" are one there): numbered when they meet
    const builtIds = new Set<string>();
    const circuits = todo.map((r, i) => {
      let builtId = buildId(info.id, localIds[i], info.importedFrom);
      for (let k = 2; builtIds.has(builtId); k++) builtId = `${buildId(info.id, localIds[i], info.importedFrom)}_${k}`;
      builtIds.add(builtId);
      return { ...r, localId: localIds[i], builtId };
    });

    // 2. Every layout built in one run of the porter, each under a working id off the game's lists. It goes on past a
    // layout that fails, and says how each went. Each layout is a step of the porter's own (`==> [2/4 gp] Converting …`)
    console.log(circuits.length === 1 ? "      the circuit to convert, a few minutes" : `      ${circuits.length} layouts to convert, a few minutes each`);
    const tmp = mkdtempSync(join(tmpdir(), "ac-track-"));
    const resultsFile = join(tmp, "results.json");
    let results: LayoutResult[] = [];
    try {
      // The modder's settings over the defaults every mod circuit is built with (lib/circuit-build.ts): an oval's when
      // the mod's tags make any layout one
      const ownSettings = values.settings ? (JSON.parse(readFileSync(resolve(values.settings), "utf8")) as Record<string, unknown>) : undefined;
      const oval = circuits.some((c) => c.entry.type === "oval");
      const buildSettings = writeCircuitSettings(join(tmp, "settings.json"), ownSettings, { oval });
      console.log(circuitDefaultsNote(withCircuitDefaults(ownSettings, { oval })));
      try {
        runPython(PORTER, [
          circuits.map((c) => c.builtId).join(","),
          "--src",
          read.src,
          ...circuits.map((c) => `--layout=${c.layout}`),
          "--settings",
          buildSettings,
          "--no-register",
          "--results",
          resultsFile,
          ...lineArgs(values),
        ]);
      } catch (e) {
        if (!existsSync(resultsFile)) throw new Error(`The circuit converter stopped before converting any layout (its message is above).\n      ${(e as Error).message}`);
      }
      if (existsSync(resultsFile)) results = JSON.parse(readFileSync(resultsFile, "utf8")) as LayoutResult[];
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // 3. The AI's plans checked on each circuit built, as the game's own circuits' are (a point-to-point run has no
    // flying lap), its own step before the packaging
    if (!values["no-ai-check"]) {
      for (const c of circuits) {
        if (!results.find((r) => r.id === c.builtId)?.ok) continue;
        try {
          if (readCircuitEntry(join(BUILT_TRACKS_DIR, c.builtId), c.builtId).type === "hillclimb") continue;
        } catch {
          continue;
        }
        const checks = checkAiLines(c.builtId, undefined, circuits.length > 1 ? c.key : undefined);
        if (checks) for (const line of aiCheckWords(checks)) console.log(line);
      }
    }

    // 4. Packaged: each circuit built, with the mod's statements always and the licence's text when it may be shared
    console.log("==> Packaging");
    const packaged: { c: (typeof circuits)[number]; built: CircuitEntry; contentId: string }[] = [];
    const failed: { key: string; why: string }[] = unread.map((r) => ({ key: keyOf(r.layout), why: r.error ?? "" }));
    let checked: ReturnType<typeof packageCircuit>["checked"] | undefined;
    for (const c of circuits) {
      const res = results.find((r) => r.id === c.builtId);
      if (!res?.ok) {
        failed.push({ key: c.key, why: res?.error ?? "the converter stopped before it" });
        continue;
      }
      try {
        const built = readCircuitEntry(join(BUILT_TRACKS_DIR, c.builtId), c.builtId);
        const extraFiles = [
          ...lic.statements.filter((s) => s.readable).map((s) => ({ from: s.path, to: `${c.localId}/${carriedName("assetto-corsa", s.file)}` })),
          ...(lic.kunos ? [] : licenceTextFiles(lic.reading)).map((f) => ({ from: f.from, to: `${c.localId}/${f.name}` })),
        ];
        const out = packageCircuit({ builtId: c.builtId, packageDir, info, localId: c.localId, credit, extraFiles, removeBuild: !values["keep-build"] });
        if (out.skipped.length) console.log(`      ${c.localId}: left out (the track data doesn't name them): ${out.skipped.join(", ")}`);
        checked = out.checked;
        packaged.push({ c, built, contentId: out.contentId });
      } catch (e) {
        failed.push({ key: c.key, why: `it could not be packaged: ${(e as Error).message}` });
        console.log(`warning: The layout ${c.key} could not be packaged: ${(e as Error).message}`);
      }
    }
    if (!packaged.length || !checked) {
      throw new Error(
        failed.length === 1 ? `The circuit could not be converted: ${failed[0].why}` : `None of the ${failed.length} layouts could be converted:\n${failed.map((f) => `      ${f.key}: ${f.why}`).join("\n")}`,
      );
    }
    report(packageDir, checked);

    // What it came to, layout by layout
    const found = read.layouts.length;
    const same = twins.length ? ` (and ${twins.length} the same circuit as one of them)` : "";
    console.log(`  ${packaged.length} of ${found} layout${found === 1 ? "" : "s"} converted${same}:`);
    for (const { c, built, contentId } of packaged) {
      const said = c.entry._auto.uiLengthM;
      const res = results.find((r) => r.id === c.builtId);
      console.log(
        `      ${contentId}  ${built.name}, ${built.layout}: ${km(built.lengthM)}${said ? ` (the mod says ${km(said)})` : ""}, ${built.turns} turns, ${built.direction}` +
          `${built.type === "hillclimb" ? ", point to point" : ""}${res?.seconds ? `, ${Math.round(res.seconds)} s` : ""}`,
      );
      for (const w of res?.warnings ?? []) console.log(`        ${w}`);
    }
    for (const r of twins) console.log(`      ${keyOf(r.layout)}: the same circuit as ${keyOf(r.sameAs ?? "")}`);
    for (const f of failed) console.log(`      ${f.key}: not converted: ${f.why}`);
    const games = packaged.flatMap((p) => (p.c.entry._auto.gameCircuit ? [p.c.entry._auto.gameCircuit] : []));
    console.log(`\n${licenceNotice(first, lic, games).join("\n")}`);
    if (!checked.ok) throw new Error("The package fails the game's checks (above).");
    return packageDir;
  },
};

export default importer;
