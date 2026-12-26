/**
 * The search copy that depends on the car and circuit lists: the /cars class sentences still name each class's cars,
 * the counted titles and descriptions follow the lists, a build without the hosted circuits names none it lacks, and
 * no description is over 170 characters or has an em dash. Needs the hosted lists (run-verify.mjs sets the flag):
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-seo-copy.ts
 */
import enHome from "../../src/i18n/messages/en/home.json";
import { CAR_CLASSES, CARS } from "../../src/lib/cars/car-registry";
import { browserRacingDescription, carsCopy, circuitsCopy } from "../../src/lib/seo/catalogue-copy";
import { CLASS_SENTENCES, classSentence } from "../../src/lib/seo/class-sentences";
import { SITE_DESCRIPTION } from "../../src/lib/site";
import { CIRCUIT_VENUES, circuitType } from "../../src/lib/track-registry";

let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `  (${detail})`}`);
}

check("the hosted cars and circuits are listed", CARS.length > 0 && CIRCUIT_VENUES.length > 1, "set NEXT_PUBLIC_HOSTED_CONTENT=1");

const NUMBER_WORDS = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen"];
for (const k of CAR_CLASSES) {
  const listed = CARS.filter((c) => c.classId === k.id);
  if (!listed.length) continue;
  const { cars, text } = CLASS_SENTENCES[k.id];
  const added = listed.filter((c) => !cars.includes(c.id)).map((c) => c.id);
  const gone = cars.filter((id) => !listed.some((c) => c.id === id));
  check(
    `/cars ${k.id}: the class's sentence is about the cars it has`,
    classSentence(k.id, listed) === text,
    `rewrite it in src/lib/seo/class-sentences.ts: added ${added.join(", ") || "none"}, gone ${gone.join(", ") || "none"}`,
  );
  const word = NUMBER_WORDS.indexOf(text.split(" ")[0]);
  if (word >= 0) check(`/cars ${k.id}: the sentence counts them right`, word + 1 === listed.length, `${text.split(" ")[0]} for ${listed.length}`);
}

const isHillClimb = (v: (typeof CIRCUIT_VENUES)[number]) => v.layouts.every((t) => circuitType(t) === "hillclimb");
const circuits = CIRCUIT_VENUES.filter((v) => !isHillClimb(v)).map((v) => v.id);
const hillClimbs = CIRCUIT_VENUES.length - circuits.length;

const tracks = circuitsCopy(circuits, hillClimbs);
check(
  "/circuits: counts come from the list",
  tracks.title.startsWith(`${circuits.length} Race Tracks`) &&
    tracks.description.includes(`and ${circuits.length - 5} more circuits, plus ${hillClimbs} hill climb`) &&
    tracks.heading === `${circuits.length} circuits and ${hillClimbs} hill climbs in LibreCorsa`,
  `${tracks.title} | ${tracks.description} | ${tracks.heading}`,
);
// What a clone lists: nothing in a production build, the test pad alone under `npm run dev`
for (const listed of [[], ["test_pad"]]) {
  const bare = circuitsCopy(listed, 0);
  const text = `${bare.title} | ${bare.description} | ${bare.heading}`;
  check(
    `/circuits: a build with ${listed.length ? "the test pad alone" : "no circuit"} names no circuit it lacks`,
    !/Nordschleife|Monaco|Daytona|Sebring|Road America|hill climb|\b0 /.test(text),
    text,
  );
}

const cars = carsCopy(CARS.length);
check("/cars: counts come from the list", cars.title.startsWith(`${CARS.length} `) && cars.description.startsWith(`All ${CARS.length} cars`));
const racing = browserRacingDescription(CARS.length, circuits.length);
check("/browser-racing-simulator: counts come from the lists", racing.includes(`${CARS.length} cars, ${circuits.length} circuits`), racing);
check("/browser-racing-simulator: nothing counted without cars", !/\d+ (car|circuit)/.test(browserRacingDescription(0, 1)));

for (const [name, text] of [
  ["home", SITE_DESCRIPTION],
  ["/circuits", tracks.description],
  ["/cars", cars.description],
  ["/browser-racing-simulator", racing],
]) {
  check(`${name}: description within 170 characters, no em dash`, text.length <= 170 && !text.includes("—"), `${text.length} characters`);
}

// The sentence the home page shows under its tiles is the meta description, in English
check("home: the visible sentence is the description", enHome.hub.siteSentence === SITE_DESCRIPTION, enHome.hub.siteSentence);

if (failed) process.exit(1);
console.log("\nAll SEO copy checks passed");
