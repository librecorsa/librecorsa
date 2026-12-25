/**
 * Running the repository's converters from the mod tools: the Python circuit and car scripts through uv (each command
 * pulls its pinned packages, docs/PORTING-TRACKS.md), and the TypeScript ones through tsx. Output streams to the
 * terminal; a failure throws with why it failed in plain words on its first line (the program's own `failed:` line,
 * its error's message, else its last word) and the command that failed after it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** The repository's root folder (tsx runs the scripts as CommonJS, as the other scripts use `__dirname`) */
export const REPO_ROOT = resolve(__dirname, "..", "..", "..");

/** Where the game's own built circuits are, and where a converter builds one before it is packaged */
export const BUILT_TRACKS_DIR = join(REPO_ROOT, "public", "tracks");

/** Where packages go by default: the dev server and the launcher serve this folder (`npm run mod -- index`) */
export const DEFAULT_MODS_DIR = join(REPO_ROOT, "public", "mods");

/**
 * Runs a program with its error output passed through as it comes and its last 32 KB kept in a file (the first
 * argument). run() is synchronous, as the converters call one step after another, and spawnSync can't both stream a
 * program's output and read it, so this small Node script stands between them. It exits as the program did.
 */
const TEE = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const [tail, cmd, ...args] = process.argv.slice(1);
let kept = Buffer.alloc(0);
const child = spawn(cmd, args, { stdio: ["inherit", "inherit", "pipe"] });
child.stderr.on("data", (b) => {
  process.stderr.write(b);
  kept = Buffer.concat([kept, b]);
  if (kept.length > 32768) kept = kept.subarray(kept.length - 32768);
});
child.on("error", (e) => {
  writeFileSync(tail, kept);
  process.stderr.write("could not start " + cmd + ": " + e.message + "\\n");
  process.exitCode = 127;
});
child.on("close", (code) => {
  writeFileSync(tail, kept);
  process.exitCode = code ?? 1;
});
`;

/** Lines that are a tool's own chatter, not why a program failed: uv's, Node's, and a traceback's frames */
const NOISE = [
  /^(Resolved|Prepared|Installed|Uninstalled|Audited|Downloading|Downloaded|Using|Building|Built|Updated|Creating virtual environment)\b/,
  /^\(node:\d+\)/,
  /^\(Use `node --trace-/,
  /^Node\.js v\d/,
  /^Traceback \(most recent call last\)/,
  /^\s/,
  /^[\^~]+$/,
];

/** An error's message line: an exception's last line (`ValueError: …`, `Error: …`), its message the match */
const ERROR_LINE = /^(?:[A-Za-z_][\w.]*(?:Error|Exception|Exit)|Error):\s*(.+)$/;

/**
 * Why a program failed, from the end of its error output, in the words it used: its last `failed: <reason>` line, else
 * its last refusal or exception message, else its last line that isn't a tool's chatter or indented (a traceback's
 * frame, a list under a message). Undefined when it said nothing that reads as a reason.
 */
export function failureReason(errorOutput: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const lines = errorOutput.split(/\r?\n/).map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trimEnd());
  const fromEnd = (test: (l: string) => string | undefined): string | undefined => {
    for (let i = lines.length - 1; i >= 0; i--) {
      const hit = test(lines[i]);
      if (hit) return hit.trim();
    }
    return undefined;
  };
  return (
    fromEnd((l) => /^failed:\s*(.+)$/.exec(l)?.[1]) ??
    fromEnd((l) => (l.startsWith("refused:") ? l : ERROR_LINE.exec(l)?.[1])) ??
    fromEnd((l) => (l && !NOISE.some((n) => n.test(l)) ? l : undefined))
  );
}

/** A system error's meaning for a player (its code: Node's, on any system); undefined for any other error */
export function systemReason(err: unknown): string | undefined {
  const { code, path } = (err ?? {}) as NodeJS.ErrnoException;
  switch (code) {
    case "ENOSPC":
      return "the disk is full: free some space, then convert it again";
    case "ENOMEM":
      return "the computer ran out of memory: close other programs, then convert it again";
    case "EACCES":
    case "EPERM":
    case "EBUSY":
      return `${path ?? "a file"} couldn't be opened or written: another program has it open, or this user may not`;
    case "EMFILE":
    case "ENFILE":
      return "the computer has too many files open: close other programs, then convert it again";
    case "ENAMETOOLONG":
      return `${path ?? "a file"} has a longer path than this computer takes`;
  }
  return undefined;
}

/** Why a step failed, in one line for a message of the importer's: what the program said, without the command run */
export function stepReason(err: unknown): string {
  const system = systemReason(err);
  if (system) return system;
  const first = (err instanceof Error ? err.message : String(err)).split("\n").find((l) => l.trim())?.trim() ?? "it stopped without saying why";
  return first.replace(/^(\S+) failed \(exit [^)]*\): .*$/, "$1 stopped without saying why");
}

function run(cmd: string, args: string[], what: string): void {
  const dir = mkdtempSync(join(tmpdir(), "librecorsa-run-"));
  const tail = join(dir, "stderr.txt");
  try {
    const r = spawnSync(process.execPath, ["-e", TEE, "--", tail, cmd, ...args], { cwd: REPO_ROOT, stdio: "inherit", env: process.env });
    if (r.error) throw new Error(`${what}: ${cmd} could not start (${r.error.message})`);
    if (r.status === 0) return;
    const reason = failureReason(existsSync(tail) ? readFileSync(tail, "utf8") : "");
    const command = `${what} failed (exit ${r.status ?? r.signal}): ${cmd} ${args.join(" ")}`;
    // Ended by the system (a crash's code, a signal) with no word of its own: most often memory
    const crashed = !reason && (r.status === null || r.status > 255 || r.status === 137 || r.status === 139);
    if (crashed) throw new Error(`the converter was stopped by the system: the computer may have run out of memory, so close other programs and convert it again\n(${command})`);
    throw new Error(reason ? `${reason}\n(${command})` : command);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs a Python script of the repository with uv, on Python 3.14 and the circuit converters' pinned packages
 * (scripts/tracks/requirements.txt), plus `withPackages`
 */
export function runPython(script: string, args: string[], opts: { withPackages?: string[]; requirements?: string | null } = {}): void {
  const requirements = opts.requirements === undefined ? "scripts/tracks/requirements.txt" : opts.requirements;
  const uvArgs = ["run", "--python", "3.14", "--no-project"];
  if (requirements) uvArgs.push("--with-requirements", requirements);
  for (const p of opts.withPackages ?? []) uvArgs.push("--with", p);
  uvArgs.push("python", "-P", script, ...args);
  run("uv", uvArgs, script);
}

/**
 * Runs a TypeScript script of the repository with tsx; in the offline launcher's converter, where only its bundle is
 * (the .mjs beside where its source would be, launcher/converter/build.mjs), that with Node
 */
export function runTsx(script: string, args: string[]): void {
  const bundled = script.replace(/\.ts$/, ".mjs");
  if (!existsSync(join(REPO_ROOT, script)) && bundled !== script && existsSync(join(REPO_ROOT, bundled))) {
    run(process.execPath, [bundled, ...args], script);
    return;
  }
  run(process.execPath, ["--disable-warning=THREE_CJS_DEPRECATED", "--import", "tsx", script, ...args], script);
}
