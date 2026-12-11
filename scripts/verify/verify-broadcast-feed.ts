/**
 * Checks a league's broadcast feed link (src/lib/net/broadcast-feed.ts): the room's invite with `&broadcast` makes the
 * page a feed, only with a room, and it stays one once the room's code leaves the address bar.
 * Run: npx tsx scripts/verify/verify-broadcast-feed.ts
 */
import { broadcastIn, broadcastLink, isBroadcastFeed } from "../../src/lib/net/broadcast-feed";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

console.log("The broadcast link");
check("a room's invite with the mark", broadcastIn("?room=LC-GT3CUP&broadcast") && broadcastIn("?room=GT3CUP&broadcast=1"));
check("not without the mark, or with it turned off", !broadcastIn("?room=LC-GT3CUP") && !broadcastIn("?room=LC-GT3CUP&broadcast=0") && !broadcastIn("?room=LC-GT3CUP&broadcast=false"));
check("not without a room", !broadcastIn("?broadcast") && !broadcastIn("?room=X&broadcast"));
const link = broadcastLink("https://librecorsa.org/play?room=LC-GT3CUP");
check("made from the invite", link === "https://librecorsa.org/play?room=LC-GT3CUP&broadcast=1", link);
check("and read back as one", broadcastIn(new URL(link).search));

console.log("The page");
check("no address, no feed", isBroadcastFeed() === false);
const g = globalThis as { location?: { search: string } };
g.location = { search: "?room=LC-GT3CUP&broadcast" };
check("opened by the link: a feed", isBroadcastFeed() === true);
g.location = { search: "?broadcast" };
check("still one once the room's code leaves the address bar", isBroadcastFeed() === true);

console.log(`\n${passed} checks passed`);
