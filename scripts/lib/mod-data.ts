/**
 * Reads a car mod's data (Assetto Corsa compatible: `car.ini`, `suspensions.ini`, `tyres.ini`, `*.lut`, …), unpacked or
 * packed, for the scripts that compare a car's config with the data it was taken from or start a config from one. The
 * folders are local reference material, not part of the repository: `modDir` says where one would be, and a suite skips
 * a car whose folder is absent.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { REALISM_REF } from '../ai/lib/references';

/** A table of (x, y) points, x ascending */
export type Lut = ReadonlyArray<readonly [number, number]>;
export type IniSection = Record<string, string>;

/** Where a mod's unpacked data folder is kept on a machine that has it */
export const modDir = (id: string): string => join(REALISM_REF, 'mods', id);

/** A line without its comment, up to its very end: a file saved twice over ends its lines in several carriage returns */
const stripComment = (line: string): string => line.replace(/(;|\/\/)[\s\S]*$/, '').trim();

/**
 * A value's number as Assetto Corsa reads one: the number it starts with, whatever trails it. Text that is a number as
 * it stands reads as JavaScript reads it; a number with junk after it (a non-breaking space an editor left, which a
 * data.acd's bytes give as "Â ") reads as that leading number, as the game takes it
 */
export function readNumber(text: string): number {
  const n = Number(text);
  if (!Number.isNaN(n)) return n;
  const lead = /^[\s Â]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i.exec(text);
  return lead ? Number(lead[1]) : NaN;
}

/** `x|y` lines of a table file */
export function parseLut(text: string): Lut {
  const out: [number, number][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = stripComment(raw);
    if (!line) continue;
    const [x, y] = line.split('|').map((v) => readNumber(v.trim()));
    if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y]);
  }
  return out;
}

/** A two-way table (`.2dlut`): the column keys, the row keys, and the values by [row][column] */
export interface Table2d {
  cols: number[];
  rows: number[];
  values: number[][];
}

/**
 * A `.2dlut` file: a first line of column keys, then a line per row of its key and its values, separated by tabs, spaces,
 * commas or bars. Null when it holds no grid (a row whose length differs from the header's, keys that don't rise)
 */
export function parseTable2d(text: string): Table2d | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => stripComment(l))
    .filter(Boolean)
    .map((l) => l.split(/[\s,|;]+/).filter(Boolean).map((v) => readNumber(v)));
  if (lines.length < 2) return null;
  const cols = lines[0];
  const rows: number[] = [];
  const values: number[][] = [];
  for (const line of lines.slice(1)) {
    if (line.length !== cols.length + 1 || !line.every(Number.isFinite)) return null;
    rows.push(line[0]);
    values.push(line.slice(1));
  }
  const rises = (v: number[]) => v.length >= 2 && v.every((x, i) => Number.isFinite(x) && (i === 0 || x > v[i - 1]));
  return rises(cols) && rises(rows) ? { cols, rows, values } : null;
}

/** A table written inline, `(0=2.1|1000=2.0|…)`, possibly over several lines */
export function parseInlineLut(text: string): Lut {
  const out: [number, number][] = [];
  for (const pair of text.replace(/[()]/g, '').split('|')) {
    const [x, y] = pair.split('=').map((v) => readNumber(v.trim()));
    if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y]);
  }
  return out;
}

const i32 = (x: number): number => x | 0;
/** Integer division that rounds toward zero */
const cdiv = (a: number, b: number): number => Math.trunc(a / b);

/** The key a packed `data.acd` is written with: eight bytes worked out from its car folder's name */
function packedDataKey(folderName: string): number[] {
  const s = [...folderName.toLowerCase()].map((c) => c.charCodeAt(0));
  const n = s.length;
  const k = [i32(s.reduce((a, b) => a + b, 0)), 0, 0, -125, 66, 101, 171, 171];
  for (let i = 0; i < n - 1; i += 2) k[1] = i32(Math.imul(s[i], k[1]) - s[i + 1]);
  for (let i = 1; i < n - 3; i += 3) k[2] = i32(-27 - s[i - 1] + cdiv(Math.imul(s[i], k[2]), s[i + 1] + 27));
  for (let i = 1; i < n; i++) k[3] = i32(k[3] - s[i]);
  for (let i = 1; i < n - 4; i += 4) k[4] = i32(Math.imul(s[i - 1] + 15, Math.imul(s[i] + 15, k[4])) + 22);
  for (let i = 0; i < n - 2; i += 2) k[5] = i32(k[5] - s[i]);
  for (let i = 0; i < n - 2; i += 2) k[6] = k[6] - cdiv(k[6], s[i]) * s[i];
  for (let i = 0; i < n - 1; i++) k[7] = i32(cdiv(k[7], s[i]) + s[i + 1]);
  return [...k.map((v) => String(v & 0xff)).join('-')].map((c) => c.charCodeAt(0));
}

const stripBom = (text: string): string => text.replace(/^(?:\xef\xbb\xbf|\ufeff)/, '');

/** The files of a packed `data.acd` ({name → text}); `folderName` is the car folder it shipped in */
function readPackedData(path: string, folderName: string): Map<string, string> {
  const key = packedDataKey(folderName);
  const d = readFileSync(path);
  const out = new Map<string, string>();
  let o = 0;
  while (o < d.length) {
    if (o + 4 > d.length) return new Map();
    const nameLen = d.readInt32LE(o);
    o += 4;
    // Versioned archives start with a header word
    if (nameLen < 0) {
      if (o + 4 > d.length) return new Map();
      o += 4;
      continue;
    }
    if (o + nameLen > d.length) return new Map();
    const name = d.toString('latin1', o, o + nameLen);
    o += nameLen;
    if (o + 4 > d.length) return new Map();
    const len = d.readInt32LE(o);
    o += 4;
    if (len < 0 || o + 4 * len > d.length) return new Map();
    let text = '';
    for (let i = 0; i < len; i++) text += String.fromCharCode((d[o + 4 * i] - key[i % key.length]) & 0xff);
    o += 4 * len;
    out.set(name.toLowerCase(), stripBom(text));
  }
  return out;
}

/**
 * Whether a decoded car.ini reads as one: the head of a section every car.ini has some of, on a line of its own
 * (`[BASIC]`). Any head would not do: two folders' keys can differ by a few digits, and what the wrong one decodes
 * then still looks like text ("[PODLU]" for "[MODEL]"). Its comments may be in any script
 */
const readsAsCarIni = (text: string): boolean =>
  /^[ \t]*\[(?:HEADER|BASIC|GRAPHICS|CONTROLS|FUEL|FUELTANK|RIDE|RULES|PIT_STOP)\][ \t]*(?:(?:;|\/\/).*)?\r?$/im.test(stripBom(text));

/** A folder's files, none when it isn't there */
const filesOf = (dir: string): string[] => (existsSync(dir) && statSync(dir).isDirectory() ? readdirSync(dir) : []);

/** A folder's data files ({lower-case name → text}) */
function readUnpacked(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of filesOf(dir)) if (/\.(ini|lut|2dlut)$/i.test(f)) out.set(f.toLowerCase(), stripBom(readFileSync(join(dir, f), 'latin1')));
  return out;
}

/**
 * What a copy or a second download adds to a folder's name: " (1)", " - Copy", "_copy 2". One ending, matched once from
 * the end: a pattern repeated over the whole name took time doubling with each "copy (9)" in it
 */
const COPY_ENDING = /(?:\(\d+\)|[\s_-](?:copy|kopie|copie|copia|kopya)(?:[\s_-]*\d+)?)$/i;

/** A folder's name without its copy endings, however many it has */
function withoutCopyEndings(name: string): string {
  let out = name.trimEnd();
  while (COPY_ENDING.test(out)) out = out.replace(COPY_ENDING, '').replace(/[\s_-]+$/, '');
  return out;
}

/**
 * The names a car's folder may have had: a data.acd is written for its folder's name, and downloads get renamed
 * ("ks_car (1)", "ks_car - Copy", an archive with the car at its top, unpacked into a folder of the archive's name). The
 * folder's name without a copy's ending, then the names its own files carry: its sound bank's, the car its sfx/GUIDs.txt
 * lists, its models'. Lower case, each once, without the name it has
 */
export function formerNames(dir: string): string[] {
  const now = basename(resolve(dir)).toLowerCase();
  const out = new Set<string>();
  const add = (name: string) => {
    const n = name.trim().toLowerCase();
    if (n && n !== now && n.length <= 120 && out.size < 24) out.add(n);
  };
  add(withoutCopyEndings(now));
  const sfx = filesOf(join(dir, 'sfx'));
  for (const f of sfx) if (/\.bank$/i.test(f) && !/^(?:guids|common|showroom)\b|\.strings\.bank$/i.test(f)) add(f.replace(/\.bank$/i, ''));
  const guids = sfx.find((f) => /^guids\.txt$/i.test(f));
  if (guids) {
    const text = readFileSync(join(dir, 'sfx', guids)).subarray(0, 1 << 20).toString('latin1');
    for (const m of text.matchAll(/event:\/cars\/([^/\s]+)\//gi)) add(m[1]);
  }
  for (const f of filesOf(dir)) if (/\.kn5$/i.test(f) && !/^collider/i.test(f)) add(f.replace(/(?:_lod_?[a-z0-9])?\.kn5$/i, ''));
  return [...out];
}

const holdsCarIni = (dir: string): boolean => filesOf(dir).some((f) => f.toLowerCase() === 'car.ini');

/**
 * The physics files a protected mod keeps encrypted inside its data.acd: one that holds nothing but a comment of one
 * long encoded token (an extension's protection), or a car.ini cut to its pit-stop times beside a
 * cm_decrypt_key table (Content Manager's). Only the game with that tool installed reads them
 */
function lockedFiles(files: Map<string, string>): string[] {
  const sealed = (text: string) => {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.length > 0 && lines.every((l) => /^;\s*[\w$+/=-]{64,}$/.test(l));
  };
  const out = ['car.ini', 'engine.ini', 'drivetrain.ini', 'suspensions.ini', 'tyres.ini'].filter((f) => files.has(f) && sealed(files.get(f)!));
  const cmKey = [...files.keys()].some((f) => f.startsWith('cm_decrypt_key'));
  if (cmKey && !/^\s*\[BASIC\]/im.test(files.get('car.ini') ?? '')) out.unshift('car.ini');
  return [...new Set(out)];
}

/**
 * The data files of a car ({lower-case name → text}) and, when there are none, why, in a sentence a player follows.
 * They are read as Assetto Corsa reads them: its packed `data.acd` when it reads, which the game loads even with a
 * `data/` folder beside it (25 cars of one library ship both, and 11 of those differ: the game drives the data.acd's);
 * else the car folder's `data/` holding car.ini (a data.acd locked, or keyed for another folder's name, beside an
 * unpacked copy); else the folder itself holding car.ini (an unpacked data folder named directly). An ini file that
 * holds no car.ini beside it (a Windows desktop.ini, one loose suspensions.ini, a data/ folder of extension files) is
 * not the car's data
 */
export function readCarDataWithReason(dir: string): { files: Map<string, string>; missing: string | null; locked?: boolean; renamedFrom?: string } {
  const none = (missing: string, locked = false) => ({ files: new Map<string, string>(), missing, locked });
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return none('the folder is not there');
  const unpacked = holdsCarIni(join(dir, 'data'));
  const packed = join(dir, 'data.acd');
  if (existsSync(packed)) {
    const files = readPackedData(packed, basename(resolve(dir)));
    const carIni = files.get('car.ini');
    const locked = lockedFiles(files);
    if (!locked.length && carIni !== undefined && readsAsCarIni(carIni)) return { files, missing: null };
    if (unpacked) return { files: readUnpacked(join(dir, 'data')), missing: null };
    if (locked.length) {
      return none(`its physics are locked by its author: ${locked.join(', ')} ${locked.length > 1 ? 'hold' : 'holds'} only an encrypted line (Content Manager's or an extension's data protection), so there are none to read`, true);
    }
    if (holdsCarIni(dir)) return { files: readUnpacked(dir), missing: null };
    // Written for the name the folder had before it was renamed
    for (const name of formerNames(dir)) {
      const theirs = readPackedData(packed, name);
      if (!readsAsCarIni(theirs.get('car.ini') ?? '')) continue;
      const sealed = lockedFiles(theirs);
      if (!sealed.length) return { files: theirs, missing: null, renamedFrom: name };
      return none(`its physics are locked by its author: ${sealed.join(', ')} ${sealed.length > 1 ? 'hold' : 'holds'} only an encrypted line (Content Manager's or an extension's data protection), so there are none to read`, true);
    }
    if (!files.size) return none("its data.acd is empty or damaged: the mod's download may have been cut short, so get it again");
    return none(
      carIni === undefined
        ? 'its data.acd holds no car.ini, so the car has no physics to read'
        : `its data.acd can't be read: it is locked with a key other than Assetto Corsa's own for a folder named "${basename(resolve(dir))}" (a protected mod, or a car folder that was renamed)`,
      carIni !== undefined,
    );
  }
  if (unpacked) return { files: readUnpacked(join(dir, 'data')), missing: null };
  if (holdsCarIni(dir)) return { files: readUnpacked(dir), missing: null };
  // What the folder holds instead, so the player knows what they're looking at
  const names = filesOf(dir).map((f) => f.toLowerCase());
  const folders = names.filter((f) => statSync(join(dir, f)).isDirectory());
  if (names.some((f) => f === 'skin.ini' || f === 'ui_skin.json' || f === 'livery.png')) {
    return none('this folder is a single livery (it holds skin.ini or ui_skin.json), not a car: it belongs in a car\'s skins/ folder');
  }
  if (folders.length && folders.every((f) => f === 'sfx')) return none('this folder holds only a sound folder (sfx/), not a car: it is probably left over from a car that was removed');
  if (folders.length && folders.every((f) => f === 'skins')) return none('this folder holds only liveries (skins/), not a car: it is a skin pack whose folder name doesn\'t match the car it belongs to');
  return none('it has no car data: no data.acd, and no data/ folder holding car.ini');
}

/**
 * The data files of a car ({lower-case name → text}) from any of: an unpacked data folder, a car folder holding
 * `data/`, or a car folder holding a packed `data.acd` (`readCarDataWithReason`). Empty when there is none.
 */
export function readCarData(dir: string): Map<string, string> {
  return readCarDataWithReason(dir).files;
}

/** One car's data: its ini files by section and key (both upper case), its tables by file name */
export class ModData {
  private readonly files: Map<string, string>;
  private readonly inis = new Map<string, Record<string, IniSection>>();
  /** `file|SECTION|KEY` of every key asked for */
  private readonly asked = new Set<string>();
  /** Why the folder has no car data, in a sentence a player follows; null when it has */
  readonly missing: string | null;
  /**
   * The car has data, locked so that only its author's tools read it (`missing` says how): a car all the same, which
   * can drive as a base model with none of its own physics
   */
  readonly locked: boolean;
  /** The name its folder had, when its data.acd reads by that and not by the one it has (`formerNames`) */
  readonly renamedFrom: string | null;

  constructor(readonly dir: string) {
    const read = readCarDataWithReason(dir);
    this.files = read.files;
    this.missing = this.files.has('car.ini') || this.files.has('tyres.ini') ? null : (read.missing ?? 'its data holds no car.ini');
    this.locked = this.missing !== null && !!read.locked;
    this.renamedFrom = read.renamedFrom ?? null;
  }

  get present(): boolean {
    return this.files.has('car.ini') || this.files.has('tyres.ini');
  }

  has(file: string): boolean {
    return this.files.has(file.toLowerCase());
  }

  /** The names of the ini file's sections, in upper case */
  sections(file: string): string[] {
    return Object.keys(this.ini(file));
  }

  ini(file: string): Record<string, IniSection> {
    let parsed = this.inis.get(file);
    if (parsed) return parsed;
    parsed = {};
    let section: IniSection = {};
    let open = '';
    for (const raw of (this.files.get(file.toLowerCase()) ?? '').split(/\r?\n/)) {
      const line = stripComment(raw);
      if (!line) continue;
      const head = /^\[(.+)\]$/.exec(line);
      if (head) {
        section = parsed[head[1].trim().toUpperCase()] ??= {};
        open = '';
        continue;
      }
      // A head with something typed before it (`/[TURBO_1]`, a section its author meant to turn off) opens no section of
      // that name, and what is under it isn't the section's above: a car's only turbo read as the one turned off
      if (/^[^[\]=]+\[[A-Z0-9_]+\]$/i.test(line)) {
        section = {};
        open = '';
        continue;
      }
      const eq = line.indexOf('=');
      // A table written inline runs on over the following lines until its bracket closes
      if (open) {
        section[open] += line;
        if (line.includes(')')) open = '';
        continue;
      }
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim().toUpperCase();
      const value = line.slice(eq + 1).trim();
      section[key] = value;
      if (value.startsWith('(') && !value.includes(')')) open = key;
    }
    this.inis.set(file, parsed);
    return parsed;
  }

  /** A key's text, `undefined` when the section or key is absent */
  text(file: string, section: string, key: string): string | undefined {
    this.asked.add(`${file}|${section.toUpperCase()}|${key.toUpperCase()}`);
    return this.ini(file)[section.toUpperCase()]?.[key.toUpperCase()];
  }

  /**
   * What a reader of this data left unread in an ini file: the keys never asked for in the sections it did read
   * (section → keys), and the sections it never opened
   */
  unread(file: string): { keys: Record<string, string[]>; sections: string[] } {
    const keys: Record<string, string[]> = {};
    const sections: string[] = [];
    for (const [name, body] of Object.entries(this.ini(file))) {
      const all = Object.keys(body);
      const left = all.filter((k) => !this.asked.has(`${file}|${name}|${k}`));
      if (left.length === all.length) sections.push(name);
      else if (left.length) keys[name] = left;
    }
    return { keys, sections };
  }

  /** A key's number; NaN when absent, so a comparison against it fails */
  num(file: string, section: string, key: string): number {
    const v = this.text(file, section, key);
    return v === undefined || v === '' ? NaN : readNumber(v);
  }

  /** A comma-separated key (`INERTIA=1.9,0.9,4.5`, a hardpoint) */
  vec(file: string, section: string, key: string): number[] {
    return (this.text(file, section, key) ?? '').split(',').map((v) => readNumber(v.trim()));
  }

  /** A table: the file a key names, or the table written inline in its place */
  lut(nameOrInline: string | undefined): Lut {
    if (!nameOrInline) return [];
    if (nameOrInline.startsWith('(')) return parseInlineLut(nameOrInline);
    return parseLut(this.files.get(nameOrInline.toLowerCase()) ?? '');
  }

  /** The table a key points at */
  lutOf(file: string, section: string, key: string): Lut {
    return this.lut(this.text(file, section, key));
  }

  /** A data file's text as it stands (a table of names, which `lut` would drop): undefined when absent */
  fileText(name: string): string | undefined {
    return this.files.get(name.toLowerCase());
  }

  /** The two-way table (`.2dlut`) a key names: null when the file is absent or holds no grid */
  table2dOf(file: string, section: string, key: string): Table2d | null {
    const name = this.text(file, section, key);
    const text = name ? this.files.get(name.toLowerCase()) : undefined;
    return text ? parseTable2d(text) : null;
  }
}

/** Linear lookup, held at the ends */
export function lutAt(lut: Lut, x: number): number {
  if (!lut.length) return NaN;
  if (x <= lut[0][0]) return lut[0][1];
  for (let i = 1; i < lut.length; i++) {
    if (x <= lut[i][0]) {
      const [x0, y0] = lut[i - 1];
      const [x1, y1] = lut[i];
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return lut[lut.length - 1][1];
}

/**
 * Largest difference between two tables over the range both cover, read at every point of either (so a table that
 * leaves out a point lying on its neighbours' line still matches)
 */
export function lutGap(a: Lut, b: Lut): number {
  if (!a.length || !b.length) return Infinity;
  const lo = Math.max(a[0][0], b[0][0]);
  const hi = Math.min(a[a.length - 1][0], b[b.length - 1][0]);
  let gap = 0;
  for (const [x] of [...a, ...b]) {
    if (x < lo || x > hi) continue;
    gap = Math.max(gap, Math.abs(lutAt(a, x) - lutAt(b, x)));
  }
  return gap;
}
