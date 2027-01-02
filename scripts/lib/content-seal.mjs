/**
 * The sealed container the hosted models go up to R2 in (docs/HOSTED-CONTENT.md), on the Node side: sealing for
 * scripts/site/upload-hosted.mjs and the content-seal CLI, opening for checks. The game opens them with WebCrypto
 * (src/lib/sealed-content.ts), and scripts/verify/verify-sealed-content.ts checks that both sides agree.
 *
 *   0   "LCE1"     magic
 *   4   1          format version
 *   5   key id     first byte of the SHA-256 of the 32-byte key (picks the key when a build knows several)
 *   6   IV         12 random bytes
 *   18  AES-256-GCM of the gzip-compressed file (bytes 0-17 as additional data), its 16-byte tag at the end
 *
 * The file is compressed before it is sealed: sealed bytes don't compress, so the brotli Cloudflare applies on the way
 * would gain nothing. A file without the magic is not sealed and is used as it is.
 *
 * The key is never in the repository. It comes from LIBRECORSA_CONTENT_KEY (base64; several, comma-separated, the first
 * seals and every one opens, for a key change), else from the file LIBRECORSA_CONTENT_KEY_FILE names, else from
 * `.content-key` at the repository's root (gitignored).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { constants, gunzipSync, gzipSync } from "node:zlib";

export const SEAL_MAGIC = Buffer.from("LCE1", "latin1");
export const SEAL_VERSION = 1;
/** Magic, version, key id and IV */
export const SEAL_HEADER_BYTES = 18;
export const SEAL_TAG_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** The key file a maintainer may keep at the repository's root instead of the environment variable (gitignored) */
export const DEFAULT_KEY_FILE = path.join(ROOT, ".content-key");

/**
 * Hosted models that stay plain: the ones made from Creative Commons models. A CC 4.0 licence forbids putting
 * technological measures on the licensed material when they keep people from what the licence lets them do (its
 * section 2(a)(5)(C)), so these go up unsealed. Paths under public/: a folder (ending in "/") or one file.
 * scripts/verify/verify-sealed-content.ts checks the list against the cars' licences (src/lib/cars/car-registry.ts).
 */
export const PLAIN_MODELS = [
  "cars/f12026/", // LC26 Prototype: Qvist Designs' body and DeX's steering wheel, CC BY 4.0
  "cars/lc25-r2/", // LC25 Prototype: shunqi's F1 2025 McLaren MCL39 body and DeX's steering wheel, CC BY 4.0
  "cars/lc-lmdh/", // LC-LMDH: kilianhoffmann13's body, CC BY 4.0
  "cars/amg-gt3-evo/", // Mercedes-AMG GT3 Evo: Vecarz, CC BY-NC-SA 4.0
  "cars/bmw-m4-gt3/", // BMW M4 GT3 Evo: Ddiaz Design, CC BY-NC-SA 4.0
  "cars/ka100/", // KA100 Kart: GRIP420's body, CC BY-NC-ND 4.0
  "tracks/rwanda_official/scenery/", // RISE Motordrome's trees: evolveduk and Natural_Disbuster, CC BY 4.0
  "tracks/speedvegas_kart/", // SpeedVegas Kart: Gogol's circuit holds nine Sketchfab props under CC BY 4.0 (CREDITS.md)
  "tracks/carla_town13_slice/", // Town13 Downtown: the CARLA team's city, cars and people, CC BY 4.0
  "tracks/yas_marina_gp/", // Yas Marina Circuit: AdityaJainDXB, CC BY-SA 4.0
  "tracks/madring/", // Madring: AdityaJainDXB, CC BY-NC-SA 4.0
  "tracks/mugello/", // Mugello: AHZA (Pasquale Grieco), CC BY 4.0
  // Shanghai International Circuit and its layouts, the venue's shared model with them: CC BY-NC-SA 4.0
  "tracks/shanghai/", "tracks/shanghai_westlong/", "tracks/shanghai_moto_westlong/", "tracks/shanghai_west_short/", "tracks/shanghai_intermediate/",
  "tracks/shanghai_moto_gp/", "tracks/shanghai_east1/", "tracks/shanghai_east2/", "tracks/shanghai_east3/",
];

/** Whether a hosted model (its path under public/, with forward slashes) goes up plain: see PLAIN_MODELS */
export function staysPlain(key) {
  return PLAIN_MODELS.some((p) => (p.endsWith("/") ? key.startsWith(p) : key === p));
}

/** Whether these bytes are a sealed container (by its magic) */
export function isSealed(bytes) {
  return bytes.length >= SEAL_HEADER_BYTES + SEAL_TAG_BYTES && SEAL_MAGIC.equals(bytes.subarray(0, 4));
}

/** The id byte a container names its key by */
export function keyId(key) {
  return createHash("sha256").update(key).digest()[0];
}

/** Keys from text: base64 (or base64url), comma- or whitespace-separated, each 32 bytes */
export function parseKeys(text) {
  const keys = String(text ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((part, i) => {
      const key = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64");
      if (key.length !== KEY_BYTES) throw new Error(`content key ${i + 1}: ${key.length} bytes, expected ${KEY_BYTES} (base64 of 32 random bytes)`);
      return key;
    });
  return keys;
}

/**
 * The content keys this machine has: LIBRECORSA_CONTENT_KEY, else the file LIBRECORSA_CONTENT_KEY_FILE names, else
 * `.content-key` at the repository's root. `{ keys: [], from: null }` when there are none.
 */
export function loadContentKeys(env = process.env) {
  if (env.LIBRECORSA_CONTENT_KEY?.trim()) return { keys: parseKeys(env.LIBRECORSA_CONTENT_KEY), from: "LIBRECORSA_CONTENT_KEY" };
  const file = env.LIBRECORSA_CONTENT_KEY_FILE?.trim() || (existsSync(DEFAULT_KEY_FILE) ? DEFAULT_KEY_FILE : "");
  if (!file) return { keys: [], from: null };
  return { keys: parseKeys(readFileSync(file, "utf8")), from: file };
}

/** A new random key, base64 */
export function newKey() {
  return randomBytes(KEY_BYTES).toString("base64");
}

/** The file gzip-compressed as the container holds it (its size is the sealed size less header and tag) */
export function compress(plain) {
  return gzipSync(plain, { level: constants.Z_BEST_COMPRESSION, memLevel: 9 });
}

/** The size a file seals to, without a key: what --dry-run reports */
export function sealedSize(plain) {
  return SEAL_HEADER_BYTES + compress(plain).length + SEAL_TAG_BYTES;
}

/** Seals a file with `key` (compressed, then encrypted under a new random IV) */
export function seal(plain, key, { iv = randomBytes(IV_BYTES), compressed = compress(plain) } = {}) {
  if (key.length !== KEY_BYTES) throw new Error("content key must be 32 bytes");
  const header = Buffer.alloc(SEAL_HEADER_BYTES);
  SEAL_MAGIC.copy(header, 0);
  header[4] = SEAL_VERSION;
  header[5] = keyId(key);
  iv.copy(header, 6);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([header, body, cipher.getAuthTag()]);
}

/** Opens a sealed file with one of `keys`; a file that isn't sealed comes back as it is */
export function open(bytes, keys) {
  if (!isSealed(bytes)) return bytes;
  if (bytes[4] !== SEAL_VERSION) throw new Error(`sealed file of format ${bytes[4]}: this tool reads format ${SEAL_VERSION}`);
  const header = bytes.subarray(0, SEAL_HEADER_BYTES);
  const tag = bytes.subarray(bytes.length - SEAL_TAG_BYTES);
  const body = bytes.subarray(SEAL_HEADER_BYTES, bytes.length - SEAL_TAG_BYTES);
  const candidates = keys.filter((k) => keyId(k) === bytes[5]);
  if (!candidates.length) throw new Error("sealed with a key this machine doesn't have");
  for (const key of candidates) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(6, SEAL_HEADER_BYTES));
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      const compressed = Buffer.concat([decipher.update(body), decipher.final()]);
      return gunzipSync(compressed);
    } catch {
      // A key with the same id byte, or a damaged file: the next candidate
    }
  }
  throw new Error("the sealed file is damaged, or sealed with another key");
}
