/**
 * Checks that the circuits are listed from A to Z everywhere a player picks one: the circuit browser (single player and
 * a room's), the free-roam maps, the home page and the site's circuit list, with mod circuits in their place among them.
 * A venue's layouts keep the index's order, whose first is the main one, and so does the registry itself, whose first
 * circuit stands in for a missing default.
 * Run: node scripts/verify/run-verify.mjs circuits-a-to-z
 */
import { readFileSync } from "node:fs";
import trackIndex from "../../public/tracks/index.json";
import { buildHomeData } from "../../src/lib/home/build-home-data";
import { CIRCUIT_VENUES, FREE_ROAM_VENUES, groupVenues, isFreeRoam, LISTED_TRACKS, registerModTracks, ROOM_VENUES, TRACKS, type TrackInfo } from "../../src/lib/track-registry";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

/** The first two names out of order, or "" */
function outOfOrder(names: readonly string[]): string {
  const i = names.findIndex((n, k) => k > 0 && names[k - 1].localeCompare(n, "en", { sensitivity: "base", numeric: true }) > 0);
  return i < 0 ? "" : `${names[i - 1]} before ${names[i]}`;
}
const namesOf = (venues: readonly { name: string }[]) => venues.map((v) => v.name);

check("the hosted circuits are listed", CIRCUIT_VENUES.length > 20, "set NEXT_PUBLIC_HOSTED_CONTENT=1");
check("the index itself is not in that order (else this checks nothing)", outOfOrder((trackIndex as TrackInfo[]).map((t) => t.name)) !== "");

const lists = () => ({ "the circuit browser": CIRCUIT_VENUES, "the free-roam maps": FREE_ROAM_VENUES, "a room's circuits": ROOM_VENUES });
for (const [name, venues] of Object.entries(lists())) check(`${name}: A to Z`, outOfOrder(namesOf(venues)) === "", outOfOrder(namesOf(venues)));
check("the home page: A to Z", outOfOrder(namesOf(buildHomeData().venues)) === "");

const inIndexOrder = groupVenues(LISTED_TRACKS.filter((t) => !isFreeRoam(t)));
check(
  "every venue is still there, its layouts in the index's order",
  inIndexOrder.length === CIRCUIT_VENUES.length && inIndexOrder.every((v) => CIRCUIT_VENUES.some((o) => o.id === v.id && o.layouts.map((l) => l.id).join() === v.layouts.map((l) => l.id).join())),
);
check("the registry keeps the index's order", TRACKS[0].id === (trackIndex as TrackInfo[])[0].id);

const mod = (id: string, name: string): TrackInfo => ({ ...TRACKS[0], id, name, layout: "Full", mod: { packageId: id } as NonNullable<TrackInfo["mod"]> });
registerModTracks([mod("mod_z", "Zzyzx Road"), mod("mod_a", "aaa Test Track")]);
for (const [name, venues] of Object.entries(lists())) check(`${name} with mod circuits: A to Z`, outOfOrder(namesOf(venues)) === "", outOfOrder(namesOf(venues)));
check("a mod circuit stands in its place, not at the end", CIRCUIT_VENUES[0].id === "mod_a" && CIRCUIT_VENUES[CIRCUIT_VENUES.length - 1].id === "mod_z");
registerModTracks([]);

const browser = readFileSync("src/components/menu/CircuitBrowser.tsx", "utf8");
const first = /const sorts: BrowserSort<CircuitVenue>\[\] = \[\s*\{ id: "(\w+)"/.exec(browser)?.[1];
check("the circuit browser opens on A to Z", first === "name", String(first));
check("a browser opens on its first sort", readFileSync("src/components/menu/ContentBrowser.tsx", "utf8").includes('sorts[0]?.id ?? ""'));

console.log(`verify-circuits-a-to-z: ${passed} checks passed`);
