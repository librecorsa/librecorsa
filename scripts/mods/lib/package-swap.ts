/**
 * Putting a circuit's or a car's folder into a package whole, or not at all. Its files are copied into a folder beside
 * the package first (`<mods>/.<package>.<item>.new`), the installed one is put aside by a rename (`….old`), and the
 * new one takes its place by another: a conversion that is cancelled, runs out of disk or fails the game's checks
 * leaves the version a player had, not half of a new one. Both folders start with a dot, which no package's does, so
 * neither the launcher nor the dev server lists them.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Checked } from "./package-check";

/** The waits before a rename is tried again (ms), 3 s in all */
const RETRY_MS = [50, 100, 200, 400, 750, 1500];

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** What Windows answers while another program (a virus scanner, the game reading the package) holds a file */
const held = (err: unknown): boolean => ["EPERM", "EACCES", "EBUSY", "ENOTEMPTY"].includes((err as NodeJS.ErrnoException).code ?? "");

/** A rename, tried again for a few seconds while another program holds what is moved */
export function renameHeld(from: string, to: string): void {
  for (let i = 0; ; i++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (!held(err)) throw err;
      if (i >= RETRY_MS.length) {
        throw new Error(`${from} is in use by another program, so it can't be replaced: close what has it open (the game with that car or circuit loaded, say), then import it again`, { cause: err });
      }
      sleep(RETRY_MS[i]);
    }
  }
}

/** Removes a folder or a file, as far as it can */
const discard = (path: string) => {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Held by another program: the next import of the item removes it
  }
};

const isFolder = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** A text file written whole: beside its place, then renamed into it, so it is never found half written */
export function writeWhole(path: string, text: string): void {
  const temp = join(dirname(path), `.${basename(path)}.new`);
  try {
    writeFileSync(temp, text);
    renameHeld(temp, path);
  } catch (err) {
    discard(temp);
    throw err;
  }
}

export interface FolderSwap {
  packageDir: string;
  /** The item's folder in the package (`<package>/cars/<id>`), replaced */
  target: string;
  /** The package's own files `finish` writes (mod.json …), by their names, put back when it doesn't work out */
  packageFiles: readonly string[];
  /** Writes the new folder's files into `into` */
  fill(into: string): void;
  /** The rest, once the new folder is in place: the package's listing, and its check */
  finish(): Checked;
}

/**
 * Replaces an item's folder in a package. When any of it throws, the package is as it was; when what was made fails the
 * check, a package that was there is as it was too, and a new one is left for its maker to look at (`checked` says why)
 */
export function swapFolder(o: FolderSwap): Checked {
  const root = resolve(o.packageDir);
  const target = resolve(o.target);
  const beside = join(dirname(root), `.${basename(root)}.${basename(target)}`);
  const fresh = `${beside}.new`;
  const old = `${beside}.old`;
  const wasPackage = existsSync(root);
  // Stopped between the two renames, an earlier run left the installed folder aside: back it goes
  if (isFolder(old)) {
    if (existsSync(target)) discard(old);
    else if (wasPackage) {
      mkdirSync(dirname(target), { recursive: true });
      renameHeld(old, target);
    }
  }
  discard(fresh);
  try {
    mkdirSync(fresh, { recursive: true });
    o.fill(fresh);
  } catch (err) {
    discard(fresh);
    throw err;
  }

  const before = o.packageFiles.map((f) => join(root, f)).map((path) => ({ path, bytes: existsSync(path) ? readFileSync(path) : null }));
  const had = existsSync(target);
  let aside = false;
  let placed = false;
  const undo = () => {
    if (placed) discard(target);
    if (aside) renameHeld(old, target);
    for (const f of before) {
      if (f.bytes) writeFileSync(f.path, f.bytes);
      else discard(f.path);
    }
    if (!wasPackage) discard(root);
  };
  try {
    if (had) {
      discard(old);
      renameHeld(target, old);
      aside = true;
    }
    mkdirSync(dirname(target), { recursive: true });
    renameHeld(fresh, target);
    placed = true;
    const checked = o.finish();
    if (!checked.ok && wasPackage) undo();
    else if (aside) discard(old);
    return checked;
  } catch (err) {
    undo();
    throw err;
  } finally {
    discard(fresh);
  }
}
