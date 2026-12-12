/**
 * A circuit modelled in Blender (docs/PORTING-TRACKS.md, "Your own circuit") as a mod package: the shared circuit
 * builder makes the game's circuit from the GLB and its settings, and the packager puts it in a package. The smallest
 * importer, and the pattern the others follow: convert into public/tracks/<working id> with --no-register, package,
 * remove the working copy.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { aiCheckWords, checkAiLines, circuitDefaultsNote, writeCircuitSettings } from "../lib/circuit-build";
import { packageCircuit, removeWorkingTrackBuild } from "../lib/circuit-package";
import { localIdFrom, packageCredit, type SourceCredit } from "../lib/manifest-file";
import { importTarget, LINE_OPTIONS, LINE_USAGE, lineArgs, PACKAGE_USAGE, parseImportArgs, workingTrackId, type Importer } from "../lib/importer";
import { report } from "../lib/package-check";
import { runPython } from "../lib/toolchain";

/** Resolves the circuit's settings JSON file, matching `<stem>.json` case-insensitively beside the GLB */
export function findBlenderSettings(glbPath: string, explicit?: string): string {
  if (explicit) return resolve(explicit);
  const exact = glbPath.replace(/\.glb$/i, ".json");
  if (existsSync(exact)) return exact;
  const dir = dirname(glbPath);
  const want = `${basename(glbPath).replace(/\.glb$/i, "")}.json`.toLowerCase();
  const match = existsSync(dir) ? readdirSync(dir).find((f) => f.toLowerCase() === want) : undefined;
  return match ? join(dir, match) : exact;
}

const importer: Importer = {
  summary: "a circuit you modelled in Blender (its glTF export and settings JSON)",
  usage: `<circuit.glb> [--settings <circuit.json>] [--id <circuit id>]
  --settings <file>        the circuit's settings (default: the GLB's name with .json), as build_blender_track.py reads them
  --id <id>                the circuit's id in the package (default: made from the GLB's name)
${LINE_USAGE}
${PACKAGE_USAGE}`,
  async run(argv) {
    const { values, positionals } = parseImportArgs(argv, { settings: { type: "string" }, id: { type: "string" }, ...LINE_OPTIONS });
    const glb = positionals[0] && resolve(positionals[0]);
    if (!glb || !existsSync(glb)) throw new Error("name the circuit's .glb (Blender: File > Export > glTF 2.0, .glb)");
    const settingsPath = findBlenderSettings(glb, values.settings);
    if (!existsSync(settingsPath)) throw new Error(`${settingsPath}: no settings file (name, layout, country, city, credit…)`);
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as { name?: string; credit?: SourceCredit; description?: string } & Record<string, unknown>;
    const credit = packageCredit(settings.credit ?? {});
    const localId = localIdFrom(values.id ?? basename(glb).replace(/\.glb$/i, ""));
    const { info, packageDir } = importTarget(values, {
      author: credit.author,
      name: settings.name ?? localId,
      credit,
      description: settings.description,
    });

    const builtId = workingTrackId(info.id, localId);
    // The modder's settings over the defaults every mod circuit is built with (lib/circuit-build.ts)
    const work = mkdtempSync(join(tmpdir(), "blender-track-"));
    let succeeded = false;
    try {
      const built = writeCircuitSettings(join(work, `${localId}.json`), settings);
      console.log(circuitDefaultsNote(JSON.parse(readFileSync(built, "utf8")) as Record<string, unknown>));
      runPython("scripts/tracks/build_blender_track.py", [builtId, "--glb", glb, "--settings", built, "--no-register", ...lineArgs(values)]);
      const checks = values["no-ai-check"] ? null : checkAiLines(builtId, work);
      if (checks) for (const line of aiCheckWords(checks)) console.log(line);
      const out = packageCircuit({ builtId, packageDir, info, localId, removeBuild: !values["keep-build"] });
      report(packageDir, out.checked);
      if (out.skipped.length) console.log(`      left out (the track data doesn't name them): ${out.skipped.join(", ")}`);
      console.log(`      ${out.contentId} in ${packageDir}`);
      if (!out.checked.ok) throw new Error(`${packageDir}: the package fails the game's checks (above)`);
      succeeded = true;
      return packageDir;
    } finally {
      rmSync(work, { recursive: true, force: true });
      if (!succeeded && !values["keep-build"]) removeWorkingTrackBuild(builtId);
    }
  },
};

export default importer;
