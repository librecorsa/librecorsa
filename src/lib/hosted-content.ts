/**
 * What a copy of the game can list. The repository carries no car and no circuit: every one, RISE Motordrome and the
 * LC26 and LC25 Prototypes among them, lives on librecorsa.org only, in the librecorsa-assets R2 bucket, which
 * `cloudflare/worker.js` serves from the same paths. So a build of a clone lists nothing (its pages say where the game
 * is played), `npm run dev` lists the few below, and the deploy (`.github/workflows/deploy-pages.yml`) sets
 * `NEXT_PUBLIC_HOSTED_CONTENT=1` to list everything. Set it in `.env.local` too if you have the hosted files in
 * `public/` (they are gitignored).
 */
const HOSTED_LISTED = process.env.NEXT_PUBLIC_HOSTED_CONTENT === "1";

/**
 * With `NEXT_PUBLIC_HOSTED_CONTENT=1`, `NEXT_PUBLIC_HOSTED_ALLOW` (car and circuit ids, comma-separated) lists only those
 * of the hosted ones: the App Store build (`apple/build-web.mjs`) names the hosted content cleared for the stores
 */
const HOSTED_ALLOW: ReadonlySet<string> | null = process.env.NEXT_PUBLIC_HOSTED_ALLOW
  ? new Set(process.env.NEXT_PUBLIC_HOSTED_ALLOW.split(",").map((id) => id.trim()).filter(Boolean))
  : null;

/**
 * Whether every hosted file is this build's: on librecorsa.org and in the desktop app. Not in a clone, nor in the App
 * Store build, which lists only the hosted cars and circuits it names: the hosted sounds and tyre art that go beyond a
 * listed car's own files (another modder's engine sound, the Pirelli sidewalls) follow this, not the lists.
 */
export const HOSTED_CONTENT = HOSTED_LISTED && HOSTED_ALLOW === null;

/** The site that serves the hosted cars and circuits */
export const HOSTED_ORIGIN = "https://librecorsa.org";

const hostedListed = (id: string): boolean => HOSTED_LISTED && (HOSTED_ALLOW === null || HOSTED_ALLOW.has(id));

/** The cars in the repository: none, every one is hosted */
export const REPO_CAR_IDS: ReadonlySet<string> = new Set([]);

/** The circuits in the repository: none, every one is hosted */
export const REPO_TRACK_IDS: ReadonlySet<string> = new Set([]);

/**
 * What `npm run dev` lists beyond the repository's own: RISE Motordrome, the LC26 and the LC25, so a contributor can
 * drive the game from a clone. The dev server fetches their files from librecorsa.org when they aren't in `public/`
 * (`next.config.ts`, which names their folders). Never in a build, nor in a script (no NODE_ENV of "development").
 */
const DEV_LISTED_IDS: ReadonlySet<string> = new Set(
  process.env.NODE_ENV === "development" ? ["rwanda_official_short", "rwanda_official", "lc26", "lc25"] : []
);

/**
 * Cars the game's physics has no measured calibration for yet: hidden everywhere, their link and a saved choice
 * included, rather than driven on guesses. Take a car's line out once it passes the car check
 * (scripts/car-check.sh). The races' pairs for some of them start on 11 January 2027
 * (RACE_PAIRS_FROM_2027_W02_MS in net/race-rotation.ts): one still here then has to come off that list
 */
export const CARS_ON_HOLD: ReadonlySet<string> = new Set([
  "ka100",
  "lamborghini-diablo-se30-jota",
  "mx5-cup",
  "mclaren-mp4-13",
  "fr35-2014",
  "euronascar",
  "legends-car",
]);

/** Whether this copy lists a car */
export const carListed = (id: string): boolean => !CARS_ON_HOLD.has(id) && (REPO_CAR_IDS.has(id) || DEV_LISTED_IDS.has(id) || hostedListed(id));

/** Whether this copy lists a circuit */
export const trackListed = (id: string): boolean => REPO_TRACK_IDS.has(id) || DEV_LISTED_IDS.has(id) || hostedListed(id);
