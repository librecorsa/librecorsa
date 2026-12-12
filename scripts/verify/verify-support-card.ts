/**
 * The support card (`src/lib/support-card.ts`): not before the 3rd finished session, at most once in 7 days (its own
 * week and the note after a drive's, either way), "Not now" starting the week again, never to a supporter, never in a
 * store build, never without storage, and each modder's support page once when they made both the car and the
 * circuit. Storage is a Map, the clock a number, the supporter side a stub.
 *
 *   npx tsx scripts/verify/verify-support-card.ts
 */
import {
  CARD_GAP_MS,
  cardAsked,
  cardModders,
  cardVerdict,
  offerCard,
  readCardState,
  SUPPORT_CARD_KEY,
  writeCardState,
  type CardStore,
} from "../../src/lib/support-card";
import { MODDER_SUPPORT } from "../../src/lib/modder-support";
import { readPromptState, writePromptState } from "../../src/lib/support-prompt";
import type { SupporterCode } from "../../src/lib/support-goal";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failed++;
}

const mapStore = (): CardStore & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
};
const DAY = 24 * 3600 * 1000;
const T0 = Date.UTC(2026, 11, 1);
const noBadge = async (): Promise<SupporterCode | null> => ({ code: "LC-7K2M9Q", supporter: false, monthly: false, credit: false });
const badge = async (): Promise<SupporterCode | null> => ({ code: "LC-7K2M9Q", supporter: true, monthly: false, credit: false });
const noAnswer = async (): Promise<SupporterCode | null> => null;
const broken = async (): Promise<SupporterCode | null> => {
  throw new Error("offline");
};
let asked = 0;
const counting = (answer: () => Promise<SupporterCode | null>) => () => {
  asked++;
  return answer();
};

async function main() {
  // The 2-session minimum
  let store = mapStore();
  const offer = (id: string, now: number, o: Partial<Parameters<typeof offerCard>[0]> = {}) =>
    offerCard({ store, sessionId: id, happy: true, now, storeBuild: false, askSupporter: noBadge, ...o });
  check("1st finished session: no card", !(await offer("s1", T0)));
  check("The same session seen again doesn't count twice", !(await offer("s1", T0 + 1000)) && readCardState(store)?.sessions === 1);
  check("2nd finished session: the card", await offer("s2", T0 + 2000));
  check("Counted in storage", readCardState(store)?.sessions === 2, store.map.get(SUPPORT_CARD_KEY) ?? "");

  // The 7-day gap
  cardAsked(store, T0 + 2000);
  check("Shown: the card's week starts", readCardState(store)?.lastShownAt === T0 + 2000);
  check("Shown: the note after a drive's week starts with it", readPromptState(store).lastShownAt === T0 + 2000 && readPromptState(store).ownShownAt === T0 + 2000);
  check("Inside the week: no card", !(await offer("s3", T0 + 2000 + CARD_GAP_MS - 1)));
  check("After the week: the card again", await offer("s4", T0 + 2000 + CARD_GAP_MS));
  cardAsked(store, T0 + 2000 + CARD_GAP_MS + 60_000);
  check("\"Not now\" a minute later: the week counts from then", !(await offer("s5", T0 + 2000 + 2 * CARD_GAP_MS)));
  check("… and asks again a week after it", await offer("s6", T0 + 2000 + 2 * CARD_GAP_MS + 60_000));

  // A modder-only note does not block the card, while a note with the game's own line does
  store = mapStore();
  writeCardState(store, { sessions: 5, lastSession: "x", lastShownAt: null, supporter: false });
  writePromptState(store, { ...readPromptState(store), lastShownAt: T0, ownShownAt: null });
  check("A modder-only note shown 1 day ago does not block the card", await offer("m1", T0 + DAY));
  writePromptState(store, { ...readPromptState(store), lastShownAt: T0, ownShownAt: T0 });
  check("The game's own note line shown 3 days ago: no card", !(await offer("n1", T0 + 3 * DAY)));
  check("The game's own note line shown 7 days ago: the card", await offer("n2", T0 + 7 * DAY));
  check("A session that isn't a happy one is counted but shows nothing", !(await offer("n3", T0 + 8 * DAY, { happy: false })) && readCardState(store)?.sessions === 9);

  // Supporters
  store = mapStore();
  writeCardState(store, { sessions: 5, lastSession: "x", lastShownAt: null, supporter: false });
  asked = 0;
  check("A supporter: no card", !(await offer("p1", T0, { askSupporter: counting(badge) })));
  check("… remembered", readCardState(store)?.supporter === true);
  check("… and never asked again, nor the supporter side", !(await offer("p2", T0 + 30 * DAY, { askSupporter: counting(noBadge) })) && asked === 1);
  store = mapStore();
  writeCardState(store, { sessions: 5, lastSession: "x", lastShownAt: null, supporter: false });
  check("No answer from the supporter side: the card", await offer("q1", T0, { askSupporter: noAnswer }));
  check("The supporter side failing: the card", await offer("q2", T0, { askSupporter: broken }));
  asked = 0;
  writeCardState(store, { sessions: 0, lastSession: "x", lastShownAt: null, supporter: false });
  await offer("q3", T0, { askSupporter: counting(noBadge) });
  check("Too early: the supporter side isn't asked", asked === 0);

  // Store builds
  store = mapStore();
  writeCardState(store, { sessions: 5, lastSession: "x", lastShownAt: null, supporter: false });
  check("A store build: no card", !(await offer("b1", T0, { storeBuild: true })));
  check("A store build: the verdict says so", cardVerdict({ sessions: 9, lastSession: null, lastShownAt: null, supporter: false }, { now: T0, storeBuild: true, noteShownAt: null }) === "store");

  // Storage
  check("No storage: no card", !(await offerCard({ store: null, sessionId: "z", happy: true, now: T0, storeBuild: false, askSupporter: noBadge })));
  const blocked: CardStore = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
  };
  check("Storage that throws on read: no card", readCardState(blocked) === null && !(await offerCard({ store: blocked, sessionId: "z", happy: true, now: T0, storeBuild: false, askSupporter: noBadge })));
  const full = mapStore();
  full.map.set(SUPPORT_CARD_KEY, JSON.stringify({ sessions: 5, lastSession: "x", lastShownAt: null, supporter: false }));
  const readOnly: CardStore = {
    getItem: (k) => full.getItem(k),
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  check("Storage that can't be written: no card", !(await offerCard({ store: readOnly, sessionId: "y", happy: true, now: T0, storeBuild: false, askSupporter: noBadge })));
  let threw = false;
  try {
    cardAsked(readOnly, T0);
    cardAsked(blocked, T0);
    cardAsked(null, T0);
  } catch {
    threw = true;
  }
  check("Marking shown never throws on broken storage", !threw);
  const junk = mapStore();
  junk.map.set(SUPPORT_CARD_KEY, "{not json");
  check("An unreadable state starts counting again", readCardState(junk)?.sessions === 0);
  junk.map.set(SUPPORT_CARD_KEY, JSON.stringify({ sessions: -4, lastShownAt: "soon", supporter: "yes" }));
  const j = readCardState(junk);
  check("Bad values are dropped", j?.sessions === 0 && j.lastShownAt === null && j.supporter === false);

  // Modder links
  const mitja = { name: "Mitja Bonca", support: MODDER_SUPPORT["Mitja Bonca"] };
  const greg = { name: "gregsediting", support: MODDER_SUPPORT.gregsediting };
  const none = { name: "Someone Unlisted" };
  const both = cardModders([greg, mitja]);
  check("Car and circuit by two modders: both, car first", both.map((m) => m.maker).join(",") === "gregsediting,Mitja Bonca");
  check("Car and circuit by one modder: named once", cardModders([mitja, mitja]).length === 1);
  check("Two credits that lead to one page: named once", cardModders([mitja, { name: "Mitja B.", support: mitja.support }]).length === 1);
  check("A modder with no page on file: left out", cardModders([none, mitja]).map((m) => m.maker).join(",") === "Mitja Bonca");
  check("Neither has a page (or a circuit of the game's own): no modder links", cardModders([none, null]).length === 0);
  check("Each link is the one on file, never another", both.every((m) => MODDER_SUPPORT[m.maker]?.url === m.support.url));

  console.log(failed ? `\n${failed} check(s) failed` : "\nAll support card checks passed");
  process.exit(failed ? 1 : 0);
}

void main();
