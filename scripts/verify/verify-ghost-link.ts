/**
 * Checks ghost links (src/lib/net/ghost-link.ts): the address a shared lap makes opens its circuit and car and names
 * the lap, the lap is read back from it, anything that can't be a board id is ignored, and a page takes its lap once,
 * taking it out of the address. Needs no circuit.
 * Run: npx tsx scripts/verify/verify-ghost-link.ts
 */
import { GHOST_PARAM, ghostLinkPath, isLapId, linkedGhostId, takeLinkedGhostId } from "../../src/lib/net/ghost-link";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

const LAP = "3f2b9c1e-8d4a-4f6e-9b1a-2c7d5e8f0a13";

console.log("Ghost links · the address");
{
  const path = ghostLinkPath("rwanda_official", "lc26", LAP);
  const q = new URLSearchParams(path.split("?")[1]);
  check("opens /play", path.startsWith("/play?"), path);
  check("names the circuit, the car and the lap", q.get("track") === "rwanda_official" && q.get("car") === "lc26" && q.get(GHOST_PARAM) === LAP, path);
  check("read back from its own query", linkedGhostId(`?${path.split("?")[1]}`) === LAP);
  const odd = ghostLinkPath("a track&x=1", "car/1", LAP);
  const oq = new URLSearchParams(odd.split("?")[1]);
  check("ids with reserved characters stay whole", oq.get("track") === "a track&x=1" && oq.get("car") === "car/1" && !oq.has("x"), odd);
}

console.log("Ghost links · what counts as a lap id");
{
  check("a board UUID", isLapId(LAP));
  check("letters, digits, - and _", isLapId("abc_DEF-123"));
  check("not empty", !isLapId("") && linkedGhostId("?ghost=") === null);
  check("not longer than the board keeps", isLapId("a".repeat(64)) && !isLapId("a".repeat(65)));
  check("no path or query characters", !isLapId("../laps") && !isLapId("a/b") && !isLapId("a?b") && !isLapId("a b"));
  check("no script", linkedGhostId("?ghost=%3Cscript%3E") === null);
  check("none named", linkedGhostId("?track=x&car=y") === null && linkedGhostId("") === null);
}

console.log("Ghost links · taken once");
{
  check("outside a browser, nothing", takeLinkedGhostId() === null);
  // A stand-in for the page's address and history
  let href = `https://example.test/play?track=rwanda_official&car=lc26&${GHOST_PARAM}=${LAP}`;
  const win = {
    get location() {
      const u = new URL(href);
      return { href, search: u.search };
    },
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, url: URL | string) => {
        href = String(url);
      },
    },
  };
  (globalThis as { window?: unknown }).window = win;
  const first = takeLinkedGhostId();
  check("the page's lap is taken", first === LAP, String(first));
  const after = new URL(href);
  check("and leaves the address, the circuit and car kept", !after.searchParams.has(GHOST_PARAM) && after.searchParams.get("track") === "rwanda_official" && after.searchParams.get("car") === "lc26", href);
  href = `https://example.test/play?${GHOST_PARAM}=${LAP}`;
  check("only once: a second call takes nothing", takeLinkedGhostId() === null);
  delete (globalThis as { window?: unknown }).window;
}

console.log(`\n${passed} checks passed`);
