/**
 * Checks the region each circuit is listed under in the circuit browser (`src/lib/track-registry.ts`): every circuit of
 * `public/tracks/index.json` has a region of its own (none falls to "Other"), Chang in Buriram is in Asia, a venue's
 * layouts agree on their region (the venue takes its first layout's), and every language heads the regions with
 * different words (the browser groups by the heading's text).
 *
 * The index is read from the file, not from `TRACKS`: a clone lists only the circuits it carries.
 * Run: npx tsx scripts/verify/verify-circuit-regions.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CIRCUIT_REGIONS, circuitRegion, circuitRegionLabel, groupVenues, type TrackInfo } from "../../src/lib/track-registry";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    console.error(`FAIL ${name} ${detail}`);
  }
}

const index = JSON.parse(readFileSync("public/tracks/index.json", "utf8")) as TrackInfo[];

console.log("Every circuit of the index has a region");
{
  check("the index lists circuits", index.length > 10, String(index.length));
  const other = index.filter((t) => circuitRegion(t) === "Other");
  check("none falls to \"Other\"", other.length === 0, other.map((t) => `${t.id} (${JSON.stringify(t.country)})`).join(", "));
  const untidy = index.filter((t) => t.country !== t.country.trim() || t.country === "");
  check("no country is empty or padded with spaces", untidy.length === 0, untidy.map((t) => t.id).join(", "));
}

console.log("Chang International Circuit, Buriram");
{
  const chang = index.find((t) => t.id === "chang");
  check("it is in the index, in Thailand", chang?.country === "Thailand" && chang.city === "Buriram", JSON.stringify(chang?.country));
  check("Thailand is in Asia", circuitRegion({ country: "Thailand" }) === "Asia", circuitRegion({ country: "Thailand" }));
  check("so Chang is, not in Europe", !!chang && circuitRegion(chang) === "Asia", chang ? circuitRegion(chang) : "missing");
  const thai = index.filter((t) => /buriram|thailand/i.test(`${t.city} ${t.country}`));
  check("as is every circuit in Thailand", thai.length > 0 && thai.every((t) => circuitRegion(t) === "Asia"), thai.map((t) => `${t.id}: ${circuitRegion(t)}`).join(", "));
}

console.log("The venues the browser groups");
{
  const venues = groupVenues(index);
  const split = venues.filter((v) => v.layouts.some((l) => circuitRegion(l) !== v.region));
  check("every layout of a venue is in the venue's region", split.length === 0, split.map((v) => v.id).join(", "));
  const venue = venues.find((v) => v.layouts.some((l) => l.id === "chang"));
  check("Chang's venue is its own, in Asia", venue?.region === "Asia" && venue.layouts.length === 1, `${venue?.region}, ${venue?.layouts.length} layouts`);
  check("its heading is Asia's, not Europe's", !!venue && circuitRegionLabel(venue.region) === circuitRegionLabel("Asia") && circuitRegionLabel(venue.region) !== circuitRegionLabel("Europe"));
  const europe = venues.filter((v) => v.region === "Europe").flatMap((v) => v.layouts.map((l) => l.country));
  const asian = ["Thailand", "Japan", "China", "Malaysia", "Singapore", "South Korea", "India", "Indonesia", "Vietnam"];
  check("no Asian country is listed under Europe", !europe.some((c) => asian.includes(c)), [...new Set(europe)].join(", "));
}

console.log("The headings, in every language");
{
  const KEYS = ["africa", "americas", "asia", "europe", "middleEast", "oceania", "other"];
  check("one key per region", KEYS.length === CIRCUIT_REGIONS.length);
  const dir = "src/i18n/messages";
  const same: string[] = [];
  const missing: string[] = [];
  for (const locale of readdirSync(dir)) {
    let labels: Record<string, string> | undefined;
    try {
      labels = (JSON.parse(readFileSync(join(dir, locale, "game.json"), "utf8")) as { circuitRegion?: Record<string, string> }).circuitRegion;
    } catch {
      continue;
    }
    if (!labels) {
      missing.push(locale);
      continue;
    }
    const words = KEYS.map((k) => labels[k]);
    if (words.some((w) => !w)) missing.push(locale);
    // Two regions under one heading would be shown as one group
    if (new Set(words).size !== words.length) same.push(locale);
  }
  check("every language names every region", missing.length === 0, missing.join(", "));
  check("no two regions share a heading", same.length === 0, same.join(", "));
}

console.log(failed ? `\n${failed} check(s) failed, ${passed} passed` : `\n${passed} checks passed`);
process.exit(failed ? 1 : 0);
