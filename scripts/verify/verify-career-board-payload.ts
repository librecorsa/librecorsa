/**
 * The career board's client side (src/lib/career/board-payload.ts, src/lib/career/board-client.ts):
 *   - the payload: nothing for any version 1 save in scripts/verify/fixtures/career-v1/, an old career raced on sends
 *     its version 1 seasons as summaries, the allowed mulligans read from the season's bonus, the mark;
 *   - what is sent at a season's end: the career just raced first, then others the board is behind on, never twice;
 *   - the answers: which settle a career and which wait for the next season end; rows, pages and drill-downs read
 *     only as they should be, and the Worker's own answers read back whole;
 *   - with the build flag off no request at all; with it on (run again in a child with the flag set) a send goes to
 *     the Worker (cloudflare/api via a stand-in fetch), a failed one is sent again at the next season end, and a
 *     switched-off Worker is never asked for a career.
 *
 *   npx tsx scripts/verify/verify-career-board-payload.ts
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${!ok && detail ? ` — ${detail}` : ""}`);
};
const section = (name: string) => console.log(`\n${name}`);

// localStorage as the browser has it (driver-key.ts and board-client.ts read the global)
const store = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
};
// Every request the client makes goes through here
type Handler = (req: Request) => Promise<Response>;
let handler: Handler = async () => new Response("{}", { status: 500 });
const requests: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req = new Request(input, init);
  requests.push(`${req.method} ${new URL(req.url).pathname}`);
  return handler(req);
}) as typeof fetch;

const CHILD = process.env.NEXT_PUBLIC_CAREER_BOARD === "1";

async function main(): Promise<void> {
  const { careerBoardPayload, boardMarkOf, boardScoreOf } = await import("../../src/lib/career/board-payload");
  const { MAX_MULLIGANS } = await import("../../src/lib/career/career-state");
  const client = await import("../../src/lib/career/board-client");
  const { playCareer, oldSaveRuns } = await import("../lib/career-board-fixtures");

  const played = [playCareer("road", 11, { seasons: 4, skill: 0.9 }).run, playCareer("formula", 12, { seasons: 4, skill: 0.4 }).run, playCareer("historic", 13, { seasons: 3, skill: 0.1 }).run];
  const [a, b, c] = played;
  const v1 = oldSaveRuns("several")[0];
  if (CHILD) return flagOn();

  // ---- The payload
  section("the payload");
  const dir = join(__dirname, "fixtures/career-v1");
  const saves = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "expect.json").map((f) => f.replace(/\.json$/, ""));
  check(`the version 1 fixtures (${saves.length})`, saves.length >= 7);
  for (const name of saves) {
    const runs = oldSaveRuns(name);
    check(`${name}: ${runs.length} career(s), not one builds a payload`, runs.length > 0 && runs.every((r) => careerBoardPayload(r) === null));
  }

  const [old] = oldSaveRuns("choosing");
  const { run: mixed } = playCareer(old.discipline, 4242, { from: old, seasons: 3, skill: 0.8 });
  const mp = careerBoardPayload(mixed)!;
  const summaries = mp.seasons.filter((s) => s.scoring === 1);
  check("a mixed career: its version 1 seasons as summaries only", summaries.length === old.history.length && summaries.every((s) => Object.keys(s).sort().join() === "attempt,promoted,scoring,seriesId"));
  check("…scored on its version 2 seasons", boardScoreOf(mp).seasons === mixed.history.length - old.history.length && boardScoreOf(mp).score === mixed.history.filter((h) => h.scoring === 2).reduce((a, h) => a + h.score, 0));

  let mullOk = true;
  for (const run of played) {
    const p = careerBoardPayload(run)!;
    p.seasons.forEach((s, i) => {
      if (s.scoring !== 2) return;
      const rec = run.history[i];
      if (s.mulligans !== MAX_MULLIGANS - rec.archive!.parts.mulligans / 300 || s.mulligansUsed !== rec.mulligansUsed || s.mulligansUsed > s.mulligans) mullOk = false;
    });
  }
  check("the allowed mulligans read from each season's bonus for unused ones", mullOk);
  const noKey = played.every((r) => !JSON.stringify(careerBoardPayload(r)).match(/driverKey|"name"|accountId/));
  check("a payload carries no name, key or account (those go beside it)", noKey);
  const rp = careerBoardPayload(played[0])!;
  check("the mark is seasons:score", boardMarkOf(rp) === `${boardScoreOf(rp).seasons}:${boardScoreOf(rp).score}`);
  const inProgress = { ...played[0], history: [] };
  check("a career with no finished season: nothing", careerBoardPayload(inProgress) === null);

  // ---- What goes at a season's end
  section("what is sent");
  const who = { name: "Reader", code: "RDR" };
  const q0 = client.careersToSend(a, [a, b, c, v1], {}, who);
  check("the career just raced first, then the others; a version 1 one never", q0.map((p) => p.id).join() === [a.id, b.id, c.id].join());
  const marks = Object.fromEntries(q0.map((p) => [p.id, client.sentMarkOf(p, who)]));
  check("nothing once the board has them all as they are", client.careersToSend(a, [b, c], marks, who).length === 0);
  check("…all again after a rename (the board moves them to the new name)", client.careersToSend(a, [b, c], marks, { name: "Reader Two", code: "RDR" }).length === 3);
  check("…and after a new code", client.careersToSend(a, [b, c], marks, { name: "reader", code: "RD2" }).length === 3);
  check("…but not for the same name in another case", client.careersToSend(a, [b, c], marks, { name: "READER ", code: "RDR" }).length === 0);
  const behind = { ...marks, [b.id]: "1:0|reader|RDR" };
  check("…only the one the board is behind on", client.careersToSend(a, [b, c], behind, who).map((p) => p.id).join() === b.id);
  const many = Array.from({ length: 8 }, (_, i) => ({ ...b, id: `other${i}` }));
  check("at most 4 at one season's end", client.careersToSend(a, many, {}, who).length === 4);

  section("answers");
  const r = client.readSubmitAnswer;
  check("taken: settled, with its place", JSON.stringify(r({ status: 200, body: { ok: true, rank: 3, total: 9 } })) === JSON.stringify({ settled: true, ok: true, rank: 3, total: 9 }));
  check("not grown: settled, up to date", r({ status: 409, body: { ok: false, code: "notGrown", notGrown: true } }).settled === true && r({ status: 409, body: { code: "notGrown" } }).upToDate === true);
  check("refused by the formula: settled (the same gets the same answer)", r({ status: 422, body: { code: "roundScore" } }).settled && r({ status: 422, body: { code: "roundScore" } }).problem === "refused");
  for (const [status, code, problem] of [[409, "taken", "taken"], [400, "name", "name"], [403, "banned", "banned"], [429, "limited", "limited"], [404, "off", "off"], [500, "busy", "offline"], [400, "json", "error"]] as const) {
    const ans = r({ status, body: { ok: false, code } });
    check(`${status} ${code}: sent again next season (${problem})`, !ans.settled && ans.problem === problem, JSON.stringify(ans));
  }
  check("no answer at all: offline, sent again", r(null).problem === "offline" && !r(null).settled);
  check("an answer that isn't JSON: offline", r({ status: 200, body: null }).problem === "offline");

  section("reading");
  const row = { rank: 2, careerId: "c1", name: "A", code: "AAA", score: 100, seasons: 2, oldSeasons: 1, topSeries: "x", status: "active", updatedAt: 5 };
  check("a row read as it is", JSON.stringify(client.parseCareerRow(row)) === JSON.stringify(row));
  check("a row with a bad status, a negative score or no name: dropped", [{ ...row, status: "won" }, { ...row, score: -1 }, { ...row, name: "" }, { ...row, rank: 0 }].every((x) => client.parseCareerRow(x) === null));
  check("a long name capped", client.parseCareerRow({ ...row, name: "x".repeat(500) })!.name.length === 64);
  check("unknown fields left behind", !("evil" in client.parseCareerRow({ ...row, evil: 1 })!));
  const page = client.parseCareerPage({ ok: true, rows: [row, { junk: 1 }], total: 7, offset: 0, me: null }, "road");
  check("a page keeps its good rows", page?.rows.length === 1 && page.total === 7 && page.me === null);
  check("a page that isn't one: null", client.parseCareerPage({ ok: false }, "road") === null && client.parseCareerPage([], "road") === null);

  // The Worker's own answers, read back whole
  const { handleApi } = await import("../../cloudflare/api/index");
  const { fakeD1, fakeR2 } = await import("../lib/fake-cloudflare");
  const migrations = join(__dirname, "../../cloudflare/migrations");
  const sql = readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(join(migrations, f), "utf8")).join("\n");
  const env = { ONLINE_BOARD: "on", ONLINE_CAREERS: "on", BOARD_DB: fakeD1(sql), GHOSTS: fakeR2() } as never;
  const call = async (path: string, init?: RequestInit) => {
    const url = new URL(`https://librecorsa.org${path}`);
    const res = await handleApi(new Request(url, init), env, url);
    return res.json() as Promise<unknown>;
  };
  const key = "K".repeat(43);
  await call("/api/careers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driverKey: key, name: "Reader", code: "RDR", career: careerBoardPayload(a) }) });
  const livePage = client.parseCareerPage(await call(`/api/careers?discipline=${a.discipline}&name=Reader`), a.discipline);
  check("the Worker's page reads back, with the driver's own row", livePage?.rows.length === 1 && livePage.me?.name === "Reader" && livePage.me.score === boardScoreOf(careerBoardPayload(a)!).score);
  const liveDetail = client.parseCareerDetail(await call(`/api/careers/${a.id}?name=Reader`));
  const v2 = a.history.filter((h) => h.scoring === 2);
  check("the Worker's drill-down reads back: every season and round", liveDetail?.row.careerId === a.id && liveDetail.detail.seasons.length === v2.length && liveDetail.detail.seasons.every((s, i) => s.score === v2[i].score && s.rounds.length === v2[i].archive!.rounds.length));

  // ---- The flag off: not one request
  section("the build flag off");
  requests.length = 0;
  check("isCareerBoardOn() is false without NEXT_PUBLIC_CAREER_BOARD", client.isCareerBoardOn() === false);
  check("careerBoardAvailable() false", (await client.careerBoardAvailable()) === false);
  const off = await client.submitCareerSeason(a, { name: "Reader", code: "RDR" }, { others: [] });
  const offRead = await client.fetchCareerBoard("road");
  check("a send does nothing (problem: off)", off.sent === 0 && off.problem === "off");
  check("a read does nothing (problem: off)", !offRead.ok && offRead.problem === "off");
  check("…and not one request went out", requests.length === 0, requests.join(", "));
  check("…nor a driver key made", !store.has("librecorsa.driverKey") && [...store.keys()].length === 0, [...store.keys()].join());

  // ---- The flag on, in a child built with it
  section("the build flag on (a child process with it set)");
  let out = "";
  try {
    out = execFileSync(process.execPath, [...process.execArgv, __filename], {
      env: { ...process.env, NEXT_PUBLIC_CAREER_BOARD: "1", NEXT_PUBLIC_ONLINE_API: "https://librecorsa.org/api" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    out = String((err as { stdout?: string }).stdout ?? err);
  }
  const lines = out.split("\n").filter((l) => l.startsWith("  ok  ") || l.startsWith("FAIL  "));
  for (const l of lines) check(`[on] ${l.slice(6)}`, l.startsWith("  ok  "));
  check("[on] the child ran its checks", lines.length >= 8, out.slice(-400));

  async function flagOn(): Promise<void> {
    const { handleApi } = await import("../../cloudflare/api/index");
    const { fakeD1, fakeR2 } = await import("../lib/fake-cloudflare");
    const migrations = join(__dirname, "../../cloudflare/migrations");
    const sql = readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(join(migrations, f), "utf8")).join("\n");
    const vars: Record<string, string> = { ONLINE_BOARD: "on", ONLINE_CAREERS: "on" };
    const env = { ...vars, BOARD_DB: fakeD1(sql), GHOSTS: fakeR2() } as Record<string, unknown>;
    let down = false;
    handler = async (req) => {
      if (down) throw new TypeError("network down");
      const url = new URL(req.url);
      return handleApi(req, env as never, url);
    };
    const driver = { name: "Flag On", code: "FON" };
    check("isCareerBoardOn() true with the flag and an online side", client.isCareerBoardOn() === true);

    // Switched off on the Worker: the switch is read, no career goes
    env.ONLINE_CAREERS = "off";
    requests.length = 0;
    const off = await client.submitCareerSeason(a, driver, { others: [] });
    check("the Worker's switch off: no send (problem: off)", off.problem === "off" && off.sent === 0);
    check("…only GET /api/config asked", requests.join() === "GET /api/config", requests.join());
    env.ONLINE_CAREERS = "on";
    client.forgetCareerBoardSwitch();

    // Out of reach at a season's end: nothing settled, so the next season end sends it
    down = true;
    const failed = await client.submitCareerSeason(a, driver, { others: [b] });
    check("out of reach: nothing sent, nothing marked", failed.sent === 0 && !store.get(client.CAREER_BOARD_STORAGE_KEY));
    down = false;
    client.forgetCareerBoardSwitch();
    const next = await client.submitCareerSeason(a, driver, { others: [b, c] });
    check("the next season end sends it, and the others behind with it", next.sent === 3 && next.rank !== undefined && next.total === 1, JSON.stringify(next));
    const marks = JSON.parse(store.get(client.CAREER_BOARD_STORAGE_KEY) ?? "{}");
    check("…each marked as sent", [a, b, c].every((r) => marks[r.id] === client.sentMarkOf(careerBoardPayload(r)!, driver)));
    requests.length = 0;
    const again = await client.submitCareerSeason(a, driver, { others: [b, c] });
    check("nothing changed since: up to date, no POST", again.upToDate === true && again.sent === 0 && !requests.some((x) => x.startsWith("POST")), requests.join());
    // A rename: the next season end sends the careers again and the board moves them to the new name
    const renamedDriver = { name: "Flag Renamed", code: "FRN" };
    const renamed = await client.submitCareerSeason(a, renamedDriver, { others: [b, c] });
    const moved = await client.fetchCareerBoard(a.discipline, { name: renamedDriver.name });
    check("a rename: sent again, the board has the career under the new name", renamed.upToDate === true && moved.ok && moved.value.me?.careerId === a.id && moved.value.me.code === "FRN", JSON.stringify(renamed));
    const afterRename = await client.fetchCareerBoard(a.discipline, { name: driver.name });
    check("…and none under the old one", afterRename.ok && afterRename.value.me === null);
    requests.length = 0;
    const settled = await client.submitCareerSeason(a, renamedDriver, { others: [b, c] });
    check("…then nothing more to send", settled.upToDate === true && !requests.some((x) => x.startsWith("POST")));
    const read = await client.fetchCareerBoard(a.discipline, { name: renamedDriver.name });
    check("the board read back with the driver's own row", read.ok && read.value.me?.careerId === a.id);
    const detail = await client.fetchCareerDetail(a.id, renamedDriver.name);
    check("the drill-down read back", detail.ok && detail.value.detail.seasons.length > 0);
    // Switched off later: a read says off and forgets the switch
    env.ONLINE_CAREERS = "off";
    const offRead = await client.fetchCareerBoard(a.discipline);
    check("switched off later: a read says off", !offRead.ok && (offRead.problem === "off"));
    // A version 1 career at a season's end: nothing asked of the board for it
    env.ONLINE_CAREERS = "on";
    client.forgetCareerBoardSwitch();
    requests.length = 0;
    const oldOne = await client.submitCareerSeason(v1, driver, { others: [] });
    check("a version 1 career: nothing sent", oldOne.sent === 0 && !requests.some((x) => x.startsWith("POST")));
  }
}

main()
  .then(() => {
    console.log(`\n${passed} passed, ${failures} failed`);
    if (failures) process.exit(1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
