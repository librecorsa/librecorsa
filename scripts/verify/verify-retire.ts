/**
 * Retire and watch, the recovery prompt's second way out (car-recovery.ts `RetireConfirm`, race-session.ts
 * `MultiplayerRace.retire`, wire.ts `PeerRaceProgress.ret`):
 *   npx tsx scripts/verify/verify-retire.ts
 *
 * The confirm, the retired car in its own race and in the race of another client that hears its packets, and a room's
 * host booking it. No network, no second browser and no page: the packets are handed from one `MultiplayerRace` to
 * the other through the wire's own sanitiser.
 */
import { RETIRE_CONFIRM_S, RetireConfirm, TOW_HOLD_S } from "../../src/lib/sim/car-recovery";
import { MultiplayerRace } from "../../src/lib/sim/race-session";
import type { InterpolatedPeerState, RaceStartInfo } from "../../src/lib/sim/multiplayer-sync";
import { sanitizeRace } from "../../src/lib/net/wire";
import type { ResultMessage } from "../../src/lib/net/official-result";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failures.push(name);
};
const DT = 1 / 60;

console.log("== The confirm");
{
  const run = (r: RetireConfirm, seconds: number, f: { offered?: boolean; held?: boolean; asked?: boolean }) => {
    let retired = 0;
    let last = { retire: false, hold: 0, confirm: false };
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      last = r.update({ dtS: DT, offered: f.offered ?? true, held: f.held ?? false, asked: f.asked });
      if (last.retire) retired++;
    }
    return { retired, confirm: last.confirm };
  };
  let r = new RetireConfirm();
  run(r, 0.1, {});
  const first = run(r, TOW_HOLD_S + 0.1, { held: true });
  check("held a second: asked back, not retired", first.retired === 0 && first.confirm);
  check("held on for 20 s more: still not retired (one hold asks once)", run(r, 20, { held: true }).retired === 0);
  r = new RetireConfirm();
  run(r, 0.1, {});
  run(r, TOW_HOLD_S + 0.1, { held: true });
  run(r, 0.5, {});
  check("let go and held a second again: retired, once", run(r, TOW_HOLD_S + 0.1, { held: true }).retired === 1);
  r = new RetireConfirm();
  run(r, 0.1, {});
  run(r, TOW_HOLD_S + 0.1, { held: true });
  const lapsed = run(r, RETIRE_CONFIRM_S + 0.5, {});
  const again = run(r, TOW_HOLD_S + 0.1, { held: true });
  check(`the second ask ${RETIRE_CONFIRM_S} s late: the question again, not retired`, !lapsed.confirm && again.retired === 0 && again.confirm);
  r = new RetireConfirm();
  check("the prompt's button: once asks, twice retires", run(r, DT, { asked: true }).retired === 0 && run(r, 1, {}).confirm && run(r, DT, { asked: true }).retired === 1);
  r = new RetireConfirm();
  run(r, DT, { asked: true });
  run(r, 0.5, { offered: false });
  check("the offer gone in between (the car drove off): the first ask is forgotten", run(r, DT, { asked: true }).retired === 0);
  check("nothing on offer: never", run(new RetireConfirm(), 30, { offered: false, held: true, asked: true }).retired === 0);
}

console.log("\n== The wire");
{
  const p = sanitizeRace({ id: "r1", dist: 1200, fin: null, best: null, ret: 1 });
  check("a retired car's progress keeps its flag", p?.ret === 1);
  check("anything else there is dropped", sanitizeRace({ id: "r1", dist: 1200, fin: null, best: null, ret: true })?.ret === undefined && sanitizeRace({ id: "r1", dist: 1, fin: null, best: null })?.ret === undefined);
}

console.log("\n== A car retired in a room's race");
{
  const L = 4000;
  const roster = [
    { peerId: "host", name: "Host", code: "HST", color: "#0000ff" },
    { peerId: "me", name: "Me", code: "MEE", color: "#00ff00" },
    { peerId: "p2", name: "Other", code: "OTH", color: "#ff0000" },
  ];
  const start = { id: "r1", lightsStartHostMs: 0, holdMs: 0, laps: 2, collisions: "on", carClass: "any", trackId: "flat", grid: ["host", "me", "p2"], rules: { damage: "full" } } as unknown as RaceStartInfo;
  const mk = (id: string) => new MultiplayerRace(start, L, id, roster.find((r) => r.peerId === id)!, roster, { pitLane: true });
  const host = mk("host");
  const me = mk("me");
  const other = mk("p2");
  const sent: ResultMessage[] = [];
  host.collectResults((r) => sent.push(r));
  for (const r of [host, me, other]) r.setPresent(["host", "me", "p2"]);
  /** A client's state packet as another hears it */
  const packet = (r: MultiplayerRace, id: string): InterpolatedPeerState =>
    ({
      peerId: id,
      name: roster.find((x) => x.peerId === id)!.name,
      driverCode: roster.find((x) => x.peerId === id)!.code,
      teamColorHex: "#888888",
      speedKmh: 0,
      throttle: 0,
      brake: 0,
      position: { x: 0, y: 0, z: 0 },
      trackS: 0,
      race: sanitizeRace(JSON.parse(JSON.stringify(r.progress()))),
    }) as unknown as InterpolatedPeerState;
  const races: [string, MultiplayerRace][] = [["host", host], ["me", me], ["p2", other]];
  let tS = 0;
  // (find the lights-out offset: the first frame that races)
  let offsetMs = 0;
  while (host.frame(offsetMs).phase !== "racing" && offsetMs < 120_000) offsetMs += 100;
  const frame = (r: MultiplayerRace, t: number) => r.frame(offsetMs + t * 1000);
  const step = (silent: string[] = []) => {
    tS += 0.1;
    for (const [id, r] of races) {
      const f = frame(r, tS);
      r.ingestPeers(races.filter(([o]) => o !== id && !silent.includes(o)).map(([o, or]) => packet(or, o)), f.raceTimeS);
    }
    return Object.fromEntries(races.map(([id, r]) => [id, r.status(frame(r, tS), 0)]));
  };
  // Everyone a little way into the race
  host.lapClock.update(900, 20, 2);
  me.lapClock.update(700, 20, 2);
  other.lapClock.update(500, 20, 2);
  let st = step();
  check("before: three cars racing, nobody retired", st.me.standings.every((s) => !s.retired) && st.me.phase === "racing" && !st.me.spectating);
  check("the car retires, with what broke", me.retire("suspension") && me.selfRetired && me.progress().ret === 1);
  check("... once: a second ask changes nothing", me.retire("collision") === false);
  st = step();
  const mine = st.me.standings.find((s) => s.isPlayer);
  check("its own screen: the car is in the standings as retired, with the reason", mine?.retired === true && mine.dnfReason === "suspension");
  check("... and the driver watches (the race goes on, no finish)", st.me.spectating === true && st.me.phase === "racing");
  const seen = st.p2.standings.find((s) => s.peerId === "me");
  check("another client that hears its packets: retired there too", seen?.retired === true && seen.dnfReason === "damage", `${seen?.dnfReason}`);
  // The packets stop (a watching car is not sent); the others keep it retired, not disconnected
  for (let i = 0; i < 100; i++) st = step(["me"]);
  const later = st.p2.standings.find((s) => s.peerId === "me");
  check("its packets stop: still retired on the others' screens 10 s on", later?.retired === true && later.dnfReason === "damage");
  // The others finish: the host's official result has the retired car as not finished, and is final without waiting
  // for it
  host.lapClock.update(2000, 60, 2); host.lapClock.update(3900, 100, 2); host.lapClock.update(100, 110, 2);
  host.lapClock.update(2000, 150, 2); host.lapClock.update(3900, 190, 2); host.lapClock.update(100, 200, 2);
  other.lapClock.update(2000, 70, 2); other.lapClock.update(3900, 110, 2); other.lapClock.update(100, 120, 2);
  other.lapClock.update(2000, 160, 2); other.lapClock.update(3900, 200, 2); other.lapClock.update(100, 210, 2);
  other.onFinish = (f) => host.takeFinish("p2", f);
  tS = 215;
  for (let i = 0; i < 20; i++) st = step(["me"]);
  const final = sent.at(-1);
  const row = final?.rows.find((r) => r.peer === "me");
  check("the host's official result: final with the two finishers in, without waiting for the retired car", final?.final === true && final.rows.filter((r) => r.timeS !== null).length === 2, `rows ${final?.rows.map((r) => `${r.peer}:${r.timeS === null ? "out" : "in"}`).join(" ")}`);
  check("... and the retired car in it as not finished", row !== undefined && row.timeS === null);
  const result = st.host.results?.find((r) => r.id === "me");
  check("the results on the host's screen: DNF", result?.dnf === true, `${result?.dnfReason}`);

  const spectator = new MultiplayerRace(start, L, "watcher", { name: "W", code: "WAT", color: "#fff" }, roster, { spectating: true });
  check("a spectator has nothing to retire", spectator.retire() === false && !spectator.selfRetired);
  const finished = new MultiplayerRace({ ...start, laps: 1 } as RaceStartInfo, L, "p2", roster[2], roster, {});
  finished.lapClock.update(1500, 60, 1); finished.lapClock.update(3000, 100, 1); finished.lapClock.update(100, 130, 1);
  check("a car that has taken the flag cannot retire", finished.lapClock.finishTimeS !== null && finished.retire() === false);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll retire checks passed");
