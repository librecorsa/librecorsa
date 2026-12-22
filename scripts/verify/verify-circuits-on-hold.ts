/**
 * A circuit on hold (src/lib/circuits-on-hold.ts) is in no menu, no race pair and no career round, and holding it
 * leaves every career series that listed it still raceable.
 *
 *   npx tsx scripts/verify/verify-circuits-on-hold.ts
 *
 * The list is empty as shipped, so the suite puts circuits on it before anything reads it, then loads the lists.
 */
import { CIRCUITS_ON_HOLD } from "../../src/lib/circuits-on-hold";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failed++;
}

/** New circuits with a race pair and a career round each */
const HELD = ["lusail", "korea", "hokkaido_east"];

async function main(): Promise<void> {
  process.env.NEXT_PUBLIC_HOSTED_CONTENT = "1";
  check("the list is empty as shipped", CIRCUITS_ON_HOLD.size === 0, [...CIRCUITS_ON_HOLD].join(", "));
  for (const id of HELD) (CIRCUITS_ON_HOLD as Set<string>).add(id);

  const { LISTED_TRACKS, TRACKS, CIRCUIT_VENUES } = await import("../../src/lib/track-registry");
  const { RACE_PAIRS, RACE_PAIRS_FROM_2027_W02_MS, raceListAt } = await import("../../src/lib/net/race-rotation");
  const { CAREER_SERIES, seriesContent, seriesAvailable } = await import("../../src/lib/career/ladder");
  const { CARS } = await import("../../src/lib/cars/car-registry");

  const content = { tracks: new Set(LISTED_TRACKS.map((t) => t.id)), cars: new Set(CARS.map((c) => c.id)) };
  const later = raceListAt(RACE_PAIRS_FROM_2027_W02_MS + 30 * 86_400_000).pairs;

  for (const id of HELD) {
    const inMenus =
      TRACKS.some((t) => t.id === id) ||
      LISTED_TRACKS.some((t) => t.id === id) ||
      CIRCUIT_VENUES.some((v) => v.layouts.some((t) => t.id === id));
    check(`${id}: in no menu`, !inMenus);
    check(`${id}: in no race pair`, !RACE_PAIRS.some((p) => p.trackId === id) && !later.some((p) => p.trackId === id));
    const listing = CAREER_SERIES.filter((s) => s.calendar.includes(id));
    check(`${id}: a career series lists it`, listing.length > 0, listing.map((s) => s.id).join(", "));
    check(
      `${id}: in no career round`,
      CAREER_SERIES.every((s) => !seriesContent(s, content).calendar.includes(id)),
    );
    check(
      `${id}: the series that list it can still be raced`,
      listing.every((s) => seriesAvailable(s, content)),
      listing.filter((s) => !seriesAvailable(s, content)).map((s) => s.id).join(", "),
    );
  }

  console.log(failed ? `\n${failed} check(s) FAILED` : "\nall circuits-on-hold checks passed");
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
