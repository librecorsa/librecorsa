/**
 * A package folder's mod.json as the tools write it: read (or started), a circuit or car added or replaced by its id,
 * and written back. What they write is what src/lib/mods/mod-manifest.ts `validateModManifest` takes; the packagers
 * check the whole folder afterwards (package-check.ts), so a value out of range is caught there, by its path.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "./package-swap";
import { isModPackageId, type ModCar, type ModCarSkin, type ModCredit, type ModManifest, type ModTrack } from "../../../src/lib/mods/mod-manifest";

/** What every package starts with */
export interface PackageInfo {
  /** `author.name` */
  id: string;
  name: string;
  version: string;
  description?: string;
  credit: ModCredit;
  /** The name of the folder it was imported from, which the package keeps (IMPORTED_FROM) */
  importedFrom?: string;
}

/**
 * The file in an imported package that names the folder it came from (the name alone), so that another mod with the
 * same author and name is given a package of its own rather than replacing this one (importer.ts importTarget)
 */
export const IMPORTED_FROM = "imported-from.txt";

/** The package's own files the tools write, beside its circuits' and cars' folders */
export const PACKAGE_FILES = ["mod.json", IMPORTED_FROM] as const;

/**
 * A text from a mod's own pages as a package takes it: on one line (or with its line breaks, `lines`), without control
 * characters or halves of a character, and at most `max` UTF-16 units, cut between characters with a "…"
 */
export function fitText(text: string, max: number, lines?: boolean): string;
export function fitText(text: string | undefined, max: number, lines?: boolean): string | undefined;
export function fitText(text: string | undefined, max: number, lines = false): string | undefined {
  if (typeof text !== "string") return text;
  const clean = text
    .toWellFormed()
    .replace(/\r\n?/g, "\n")
    .replace(lines ? /[^\P{Cc}\n]+/gu : /\p{Cc}+/gu, " ")
    .trim();
  if (clean.length <= max) return clean;
  let cut = "";
  for (const c of clean) {
    if (cut.length + c.length > max - 1) break;
    cut += c;
  }
  return `${cut.trimEnd()}…`;
}

/** A credit as the converters write it (scripts/tracks: `title`, `author`, `url`, `short`, `license`, `licenseUrl`) */
export interface SourceCredit {
  author?: string | null;
  url?: string | null;
  authorUrl?: string | null;
  short?: string | null;
  license?: string | null;
  licenseUrl?: string | null;
  note?: string | null;
  title?: string | null;
}

/** An https link, or nothing: a package's links must be https (mod-manifest.ts `httpsUrl`) */
const https = (v: string | null | undefined): string | undefined => {
  if (!v) return undefined;
  try {
    return new URL(v).protocol === "https:" ? v : undefined;
  } catch {
    return undefined;
  }
};

/** A converter's credit as a package's: the author and licence it must have, its https links */
export function packageCredit(c: SourceCredit, fallback?: Partial<ModCredit>): ModCredit {
  const credit: ModCredit = {
    author: fitText(c.author ?? fallback?.author ?? "", 80) || "Unknown",
    license: fitText(c.license ?? fallback?.license ?? "", 120) || "All rights reserved",
  };
  const url = https(c.url) ?? https(fallback?.url);
  const authorUrl = https(c.authorUrl) ?? https(fallback?.authorUrl);
  const licenseUrl = https(c.licenseUrl) ?? https(fallback?.licenseUrl);
  const note = c.note ?? fallback?.note;
  if (url) credit.url = url;
  if (authorUrl) credit.authorUrl = authorUrl;
  if (licenseUrl) credit.licenseUrl = licenseUrl;
  if (note) credit.note = fitText(note, 500, true);
  return credit;
}

/**
 * A package-local id (a circuit's, a car's, a livery's) made from any name: lowercase letters, digits, `-` and `_`,
 * starting with a letter or digit, at most 16 characters
 */
export function localIdFrom(name: string): string {
  const id = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 16)
    .replace(/[-_]+$/, "");
  return id || "item";
}

/** A package id (`author.name`) made from an author and a name, each cut to the lengths ids allow */
export function packageIdFrom(author: string, name: string): string {
  const part = (s: string, max: number) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, max)
      .replace(/[-_]+$/, "") || "x";
  const id = `${part(author, 16)}.${part(name, 24)}`;
  if (!isModPackageId(id)) throw new Error(`can't make a package id from "${author}" and "${name}"`);
  return id;
}

/** A package's mod.json; null for a damaged one (cut short, say), which is written afresh */
function readManifest(path: string): ModManifest | null {
  try {
    const m = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (m && typeof m === "object" && !Array.isArray(m)) return m as ModManifest;
  } catch {
    // Said below
  }
  console.log(`warning: ${path} was damaged, so it is written afresh`);
  return null;
}

/** The package's mod.json, or a new one from `info` (its id, name, version, credit and description win when given) */
export function readOrStartManifest(packageDir: string, info: PackageInfo): ModManifest {
  if (!isModPackageId(info.id)) throw new Error(`"${info.id}" is not a package id ("author.name", lowercase)`);
  const path = join(packageDir, "mod.json");
  const existing = existsSync(path) ? readManifest(path) : null;
  if (existing && existing.id !== info.id) {
    throw new Error(`${path} is package "${existing.id}", not "${info.id}": pick another folder or the same id`);
  }
  const creditChanged = existing !== null && JSON.stringify(existing.credit) !== JSON.stringify(info.credit);
  const tracks =
    creditChanged && existing.tracks
      ? existing.tracks.map((t) => (t.credit ? t : { ...t, credit: existing.credit }))
      : existing?.tracks;
  const cars =
    creditChanged && existing.cars
      ? existing.cars.map((c) => (c.credit ? c : { ...c, credit: existing.credit }))
      : existing?.cars;
  return {
    ...(existing ?? {}),
    ...(tracks ? { tracks } : {}),
    ...(cars ? { cars } : {}),
    format: 1,
    id: info.id,
    name: info.name,
    version: info.version,
    ...(info.description ? { description: info.description } : existing?.description ? { description: existing.description } : {}),
    credit: info.credit,
  } as ModManifest;
}

const upsert = <T extends { id: string }>(list: T[] | undefined, item: T): T[] => [...(list ?? []).filter((x) => x.id !== item.id), item];

export const withTrack = (m: ModManifest, t: ModTrack): ModManifest => ({ ...m, tracks: upsert(m.tracks, t) });
export const withCar = (m: ModManifest, c: ModCar): ModManifest => ({ ...m, cars: upsert(m.cars, c) });
export const withSkin = (m: ModManifest, s: ModCarSkin): ModManifest => ({
  ...m,
  skins: [...(m.skins ?? []).filter((x) => !(x.id === s.id && x.car === s.car)), s],
});

/** Writes mod.json, its keys in the order the docs show them */
export function writeManifest(packageDir: string, m: ModManifest, importedFrom?: string): void {
  mkdirSync(packageDir, { recursive: true });
  if (importedFrom) writeWhole(join(packageDir, IMPORTED_FROM), `${importedFrom}\n`);
  const ordered = {
    format: m.format,
    id: m.id,
    name: m.name,
    version: m.version,
    ...(m.description ? { description: m.description } : {}),
    credit: m.credit,
    ...(m.tracks?.length ? { tracks: m.tracks } : {}),
    ...(m.skins?.length ? { skins: m.skins } : {}),
    ...(m.cars?.length ? { cars: m.cars } : {}),
  };
  writeWhole(join(packageDir, "mod.json"), `${JSON.stringify(ordered, null, 2)}\n`);
}
