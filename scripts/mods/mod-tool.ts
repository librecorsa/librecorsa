/**
 * The modder's tool for mod packages (docs/modding.md, docs/importing-mods.md):
 *
 *   npm run mod -- check <folder>              checks a package as the game will: its mod.json, paths, every file it names
 *   npm run mod -- test <folder>               drives what it holds as the game's own ports are checked: its cars on a
 *                                              pad and RISE, their sound's level, an AI lap of each circuit (test-package.ts)
 *   npm run mod -- pack <folder> [out.zip]     checks it, then zips it the way the game's importer reads it
 *   npm run mod -- inspect <folder> [--lap]    whether an Assetto Corsa car or circuit folder will convert, and what
 *                                              the import would read, guess or leave out; reads only (inspect.ts)
 *   npm run mod -- index [mods folder]         lists the packages in a folder (default public/mods) for the dev server
 *   npm run mod -- catalogue <folder of zips>  writes a catalogue of packed packages the game's Mods panel offers
 *   npm run mod -- import                      lists the importers: content from other games and tools to packages
 *   npm run mod -- import <name> …             runs one (scripts/mods/importers/<name>.ts)
 *   npm run mod -- needs <name> <folder>       the folders beside it an import of it reads from too
 *   npm run mod -- options                     what a player may choose for an import, as JSON (the launcher's converter)
 *   npm run mod -- from-circuit <built id> …   packages a circuit the converters built in public/tracks/
 *   npm run mod -- from-car <spec.json>        packages a converted car, as the spec describes it
 *
 * A package's content hash is the one online rooms compare (src/lib/mods/mod-manifest.ts `packageHash`). `--help` (or
 * `-h`) after any command prints its usage. A package written into public/mods/ is listed there at once
 * (`_index.json`), for the dev server.
 *
 * A command's last line says how it ended, for the launcher's Mods panel and for a reader of a long log:
 * `done: <what it did>`, or `failed: <why>` in plain words (docs/importing-mods.md, "What the converter prints").
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildCatalogue, catalogueJson } from "./lib/catalogue";
import { pathToFileURL } from "node:url";
import { packageCar, type CarPackageOptions } from "./lib/car-package";
import { packageCircuit, readCircuitEntry } from "./lib/circuit-package";
import { importTarget, PACKAGE_ONLY_USAGE, parsePackageArgs, type Importer } from "./lib/importer";
import { localIdFrom, packageCredit } from "./lib/manifest-file";
import { writeModsIndex } from "./lib/mods-index";
import { checkPackage, hashFolder, report } from "./lib/package-check";
import { BUILT_TRACKS_DIR, DEFAULT_MODS_DIR, systemReason } from "./lib/toolchain";
import type { ModManifest } from "../../src/lib/mods/mod-manifest";
import { zipPackage } from "./lib/zip-writer";

const IMPORTERS_DIR = join(__dirname, "importers");

/**
 * The importers there are: one file each in importers/, its TypeScript source in a clone, or its bundle (.mjs) in the
 * offline launcher's converter (launcher/converter/build.mjs)
 */
const importerFiles = (): Map<string, string> =>
  new Map(
    readdirSync(IMPORTERS_DIR)
      .filter((f) => /\.(ts|mjs)$/.test(f) && !f.endsWith(".d.ts"))
      .map((f) => [f.replace(/\.(ts|mjs)$/, ""), f] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
const importerNames = (): string[] => [...importerFiles().keys()];

async function loadImporter(name: string): Promise<Importer> {
  const file = importerFiles().get(name);
  if (!file) throw new Error(`no importer "${name}"; the importers are: ${importerNames().join(", ")}`);
  // By URL: Node takes a Windows path (C:\…) for a URL scheme
  const mod = (await import(pathToFileURL(join(IMPORTERS_DIR, file)).href)) as { default: Importer };
  return mod.default;
}

/** After an import into the mods folder the dev server serves: its list, so the package shows up there at once */
async function reindex(packageDir: string): Promise<void> {
  if (resolve(dirname(packageDir)) === resolve(DEFAULT_MODS_DIR)) await writeModsIndex(DEFAULT_MODS_DIR, true);
}

/** Each command's usage */
const USAGE: Record<string, string> = {
  check: "npm run mod -- check <folder>",
  test: `npm run mod -- test <folder>             (drives its cars on a flat pad and RISE, checks their sound's level against the
                                           game's cars, laps each circuit with the AI; changes nothing)`,
  pack: "npm run mod -- pack <folder> [out.zip]",
  inspect: `npm run mod -- inspect <folder> [--lap]   (an Assetto Corsa car or circuit folder: will it convert? Reads only;
                                           --lap: a car's two laps of RISE too, as the import drives them. A car
                                           takes the import's own choices: --class, --base, --skip-fixes,
                                           --keep-physics, --no-physics)`,
  index: "npm run mod -- index [mods folder, default public/mods]",
  catalogue: `npm run mod -- catalogue <folder of zips> [--base-url <url>] [--out <file>]
                                           (--base-url: where the zips are served, default beside the catalogue;
                                            --out: default catalogue.json in the folder)`,
  import: "npm run mod -- import [<name> …]          (no name: list the importers; <name> --help: one's options)",
  needs: "npm run mod -- needs <importer> <folder>   (the folders beside it an import reads from too, one a line: the launcher asks)",
  options: "npm run mod -- options                     (what a player may choose for an import, as JSON)",
  "from-circuit": `npm run mod -- from-circuit <built id> [--id <circuit id>]
${PACKAGE_ONLY_USAGE}`,
  "from-car": "npm run mod -- from-car <spec.json>      (scripts/mods/lib/car-package.ts CarPackageOptions, paths relative to it)",
};
const usage = (command?: string) => `Usage:\n${(command && USAGE[command] ? [USAGE[command]] : Object.values(USAGE)).map((u) => `  ${u}`).join("\n")}`;

/** Whether the arguments ask for help (`--help`, `-h`), before any `--` */
const asksHelp = (args: string[]): boolean => {
  const end = args.indexOf("--");
  return (end < 0 ? args : args.slice(0, end)).some((a) => a === "--help" || a === "-h");
};

/** How a command ended: its exit code, and its last word (`done: <summary>`, `failed: <reason>`), none for its usage */
interface Ended {
  code: number;
  done?: string;
  failed?: string;
}
const succeeded = (done?: string): Ended => ({ code: 0, done });
const failed = (reason: string): Ended => ({ code: 1, failed: reason });

/** "1 circuit", "3 circuits" */
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** "A", "A and B", "A, B and C": the first six, and how many more */
function list(names: string[]): string {
  const some = names.slice(0, 6);
  if (names.length > some.length) some.push(`${names.length - some.length} more`);
  return some.length > 1 ? `${some.slice(0, -1).join(", ")} and ${some[some.length - 1]}` : (some[0] ?? "");
}

/**
 * A package's circuits in words, after how many there are: the layouts of one circuit named once (", the layouts of
 * Circuit de la Sarthe: Day and Night"), else each circuit with its layout (": Ring — GP and Hill — Short"), or with
 * how many layouts it has
 */
function circuitWords(tracks: { name: string; layout?: string }[]): string {
  const layouts = new Map<string, string[]>();
  for (const t of tracks) {
    const of = layouts.get(t.name) ?? [];
    if (t.layout && t.layout !== t.name) of.push(t.layout);
    layouts.set(t.name, of);
  }
  const [[first, firstLayouts]] = [...layouts];
  if (layouts.size === 1 && tracks.length > 1 && firstLayouts.length === tracks.length) return `, the layouts of ${first}: ${list(firstLayouts)}`;
  return `: ${list([...layouts].map(([name, of]) => (of.length > 1 ? `${name} (${count(of.length, "layout")})` : of.length ? `${name} — ${of[0]}` : name)))}`;
}

/** What a package holds, for a command's last word: its name and id, its circuits (and their layouts) and its cars */
function packageSummary(packageDir: string): string {
  try {
    const m = JSON.parse(readFileSync(join(packageDir, "mod.json"), "utf8")) as Partial<ModManifest>;
    const tracks = Array.isArray(m.tracks) ? m.tracks : [];
    const cars = Array.isArray(m.cars) ? m.cars : [];
    const parts: string[] = [];
    if (tracks.length) parts.push(`${count(tracks.length, "circuit")}${circuitWords(tracks)}`);
    if (cars.length) parts.push(`${count(cars.length, "car")}: ${list(cars.map((c) => c.title))}`);
    return `wrote ${m.name ?? basename(packageDir)} (${m.id ?? basename(packageDir)})${parts.length ? ` with ${parts.join("; ")}` : ""}`;
  } catch {
    return `wrote the package in ${packageDir}`;
  }
}

/** A failed check's last word: how many problems, and the first */
const checkFailure = (what: string, problems: string[]): string =>
  `${what} has ${count(problems.length, "problem")}${problems[0] ? `, the first: ${problems[0]}` : ""}`;

async function main(): Promise<Ended> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(usage());
    return { code: 0 };
  }
  if (command !== "import" && asksHelp(args)) {
    console.log(usage(command));
    return { code: USAGE[command] ? 0 : 1 };
  }

  if (command === "check" && args[0]) {
    const folder = resolve(args[0]);
    const c = checkPackage(folder);
    report(folder, c);
    if (!c.ok) return failed(checkFailure(basename(folder), c.problems));
    console.log(`      content hash ${await hashFolder(folder, c.files)}`);
    return succeeded(`${c.id} is a package the game loads (${count(c.files.length, "file")})`);
  }

  if (command === "test" && args[0] && !args[0].startsWith("-")) {
    // Loaded here: it brings the car simulation and the AI, which the other commands don't need
    const { testPackage } = await import("./test-package");
    const r = await testPackage(args);
    return r.ok ? succeeded(r.summary) : failed(r.summary);
  }

  if (command === "inspect" && args[0] && !args[0].startsWith("-")) {
    // Loaded here: it brings the car simulation, which the other commands don't need
    const { inspect } = await import("./inspect");
    const r = await inspect(args);
    return r.ok ? succeeded(r.summary) : failed(r.summary);
  }

  if (command === "pack" && args[0]) {
    const folder = resolve(args[0]);
    const c = checkPackage(folder);
    report(folder, c);
    if (!c.ok) return failed(checkFailure(basename(folder), c.problems));
    const out = resolve(args[1] ?? `${c.id}.zip`);
    writeFileSync(out, zipPackage(folder, c.files));
    const mb = (statSync(out).size / 1024 / 1024).toFixed(1);
    console.log(`      wrote ${out} (${mb} MB), content hash ${await hashFolder(folder, c.files)}`);
    return succeeded(`packed ${c.id} into ${out} (${mb} MB)`);
  }

  if (command === "options") {
    // Loaded here: it brings the car simulation, which the other commands don't need. JSON alone, for a program to read
    const { importOptions } = await import("./lib/import-options");
    console.log(JSON.stringify(importOptions()));
    return { code: 0 };
  }

  if (command === "index") {
    const dir = args[0] ?? DEFAULT_MODS_DIR;
    const packages = await writeModsIndex(dir);
    return succeeded(`listed ${count(packages.length, "package")} in ${resolve(dir)}`);
  }

  if (command === "catalogue" && args[0] && !args[0].startsWith("-")) {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { "base-url": { type: "string" }, out: { type: "string" } } });
    const folder = resolve(positionals[0]);
    const out = resolve(values.out ?? join(folder, "catalogue.json"));
    const { catalogue, failures } = await buildCatalogue(folder, values["base-url"], (file, r) => {
      if (r.ok) console.log(`OK    ${r.entry.id} ${r.entry.version} (${file}, ${(r.entry.bytes / 1024 / 1024).toFixed(1)} MB) content hash ${r.entry.hash}`);
      else {
        console.log(`FAIL  ${file}`);
        for (const p of r.problems) console.log(`      ${p}`);
      }
    });
    for (const f of failures.filter((f) => f.file === folder)) for (const p of f.problems) console.log(`FAIL  ${p}`);
    if (failures.length) {
      console.log(`nothing written: ${failures.length} problem(s) above. A catalogue is written only when every zip passes`);
      return failed(`nothing written: ${count(failures.length, "problem")} above, and a catalogue is written only when every zip passes`);
    }
    writeFileSync(out, catalogueJson(catalogue));
    console.log(`wrote ${out}: ${catalogue.packages.length} package(s)`);
    return succeeded(`wrote ${out} with ${count(catalogue.packages.length, "package")}`);
  }

  if (command === "import") {
    const [name, ...rest] = args;
    if (!name || name === "--help" || name === "-h") {
      console.log("Importers (npm run mod -- import <name> --help for one's options):\n");
      for (const n of importerNames()) console.log(`  ${n.padEnd(16)} ${(await loadImporter(n)).summary}`);
      return { code: 0 };
    }
    const importer = await loadImporter(name);
    if (asksHelp(rest)) {
      console.log(`npm run mod -- import ${name} ${importer.usage}`);
      return { code: 0 };
    }
    const packageDir = await importer.run(rest);
    // The dev server's list of packages, when the package went where it serves (the launcher lists its own mods
    // folder as it serves it)
    await reindex(packageDir);
    return succeeded(packageSummary(packageDir));
  }

  if (command === "needs" && args.length === 2) {
    for (const folder of (await loadImporter(args[0])).needs?.(resolve(args[1])) ?? []) console.log(`needs: ${folder}`);
    return { code: 0 };
  }

  if (command === "from-circuit" && args[0] && !args[0].startsWith("-")) {
    const [builtId, ...rest] = args;
    const { values } = parsePackageArgs(rest, { id: { type: "string" } });
    const entry = readCircuitEntry(join(BUILT_TRACKS_DIR, builtId), builtId);
    const credit = packageCredit(entry.credit ?? {});
    const localId = localIdFrom(values.id ?? builtId);
    const { info, packageDir } = importTarget(values, { author: credit.author, name: entry.name, credit });
    const out = packageCircuit({ builtId, packageDir, info, localId, removeBuild: false });
    report(packageDir, out.checked);
    if (out.skipped.length) console.log(`      left out (the track data doesn't name them): ${out.skipped.join(", ")}`);
    await reindex(packageDir);
    return out.checked.ok ? succeeded(packageSummary(packageDir)) : failed(checkFailure(info.id, out.checked.problems));
  }

  if (command === "from-car" && args[0]) {
    const specPath = resolve(args[0]);
    // Paths in the spec are relative to it
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as CarPackageOptions;
    const at = (p: string) => resolve(dirname(specPath), p);
    const packageDir = resolve(spec.packageDir ? at(spec.packageDir) : join(DEFAULT_MODS_DIR, spec.info.id));
    const out = packageCar({
      ...spec,
      packageDir,
      model: at(spec.model),
      thumb: spec.thumb && at(spec.thumb),
      skins: spec.skins?.map((s) => ({ ...s, dir: at(s.dir) })),
      sound: "dir" in spec.sound ? { ...spec.sound, dir: at(spec.sound.dir) } : spec.sound,
      extraFiles: spec.extraFiles?.map((f) => ({ ...f, from: at(f.from) })),
    });
    report(basename(specPath), out.checked);
    if (out.skipped.length) console.log(`      left out: ${out.skipped.join(", ")}`);
    await reindex(packageDir);
    return out.checked.ok ? succeeded(packageSummary(packageDir)) : failed(checkFailure(spec.info.id, out.checked.problems));
  }

  console.log(usage(USAGE[command] ? command : undefined));
  return failed(USAGE[command] ? `${command} needs more than that: its usage is above` : `there is no command "${command}": the commands are above`);
}

/**
 * Writes the last word and exits, once the terminal or the launcher has every line (a write to a pipe may still be
 * under way), and whatever a converter left running
 */
function end({ code, done, failed: reason }: Ended): void {
  if (done) console.log(`done: ${done}`);
  if (reason) console.error(`failed: ${reason}`);
  process.exitCode = code;
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

/**
 * An error's reason, in one line: its first, since a converter's error leads with why it failed (lib/toolchain.ts run),
 * the command and the details after it. A first line that ends in a colon introduces the lines below it (each layout's
 * reason, say): one of them completes the sentence, and several are left to the details.
 */
function reasonOf(message: string): string {
  const [first, ...rest] = message
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!first) return "the converter stopped with an error";
  // The command run() adds, in brackets, is no reason
  const details = rest.filter((l) => !/^\(.*\)$/.test(l));
  if (!first.endsWith(":") || details.length === 0) return first;
  return details.length === 1 ? `${first} ${details[0]}` : `${first.slice(0, -1)}: the details say why`;
}

void main().then(end, (err: unknown) => {
  // The error as it was always shown (a refusal's text is the importer's own), then its reason
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  end(failed(systemReason(err) ?? reasonOf(message)));
});
