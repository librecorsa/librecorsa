/**
 * Checks which places gained off the track race control asks back (issue #564): only a place taken from a car that
 * was racing is owed. Passing a car that went into the pit lane or one crawling after a spin is no offence, a place
 * owed to a car that pits before it is handed back is no further action, and a real pass is still a penalty.
 * Needs no circuit: drives the track-limits monitor alone.
 * Run: npx tsx scripts/verify/verify-overtake-give-back.ts
 */
import { TrackLimitsMonitor, type TrackLimitsEvent, type TrackLimitsFrame } from "../../src/lib/sim/track-limits";
import type { RaceStandingEntry } from "../../src/types/f1";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

const DT = 1 / 60;
let clock = 0;

/** A rival's row: its code, race distance (m) and whether it is in the pit lane */
interface Rival {
  code: string;
  distM: number;
  inPit?: boolean;
  retired?: boolean;
}

/** The running order with the player at `meDistM`, positions by race distance */
function order(meDistM: number, rivals: Rival[]): { racePosition: number; standings: RaceStandingEntry[] } {
  const rows: RaceStandingEntry[] = [
    { driverCode: "YOU", teamColorHex: "#fff", isPlayer: true, lap: 1, gapToLeaderS: 0, raceDistM: meDistM },
    ...rivals.map((r) => ({
      driverCode: r.code,
      teamColorHex: "#000",
      isPlayer: false,
      lap: 1,
      gapToLeaderS: 0,
      raceDistM: r.distM,
      inPit: r.inPit || undefined,
      retired: r.retired || undefined,
    })),
  ].sort((a, b) => (b.raceDistM ?? 0) - (a.raceDistM ?? 0));
  return { racePosition: rows.findIndex((r) => r.isPlayer) + 1, standings: rows };
}

/**
 * Drives for `seconds`: the player at `mySpeed` (m/s) from `meDistM`, each rival at its own speed. Returns the
 * events and where everyone ended up
 */
function drive(
  m: TrackLimitsMonitor,
  seconds: number,
  state: { meDistM: number; rivals: (Rival & { speed: number })[] },
  mySpeed: number,
  f: Partial<TrackLimitsFrame> = {}
): TrackLimitsEvent[] {
  const events: TrackLimitsEvent[] = [];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    clock += DT;
    state.meDistM += mySpeed * DT;
    for (const r of state.rivals) r.distM += r.speed * DT;
    const ev = m.update({
      nowMs: clock * 1000,
      dtS: DT,
      lapCount: 1,
      distM: state.meDistM,
      offTrack: false,
      throttle: 1,
      brake: 0,
      lateralM: 0,
      curvature: 0,
      deltaS: 0,
      active: true,
      ...order(state.meDistM, state.rivals),
      ...f,
    });
    if (ev) events.push(ev);
  }
  return events;
}

/** Off the track for `offS` at `mySpeed`, then back on and settled for 2 s */
function excursion(m: TrackLimitsMonitor, state: Parameters<typeof drive>[2], offS: number, mySpeed: number): TrackLimitsEvent[] {
  return [
    ...drive(m, offS, state, mySpeed, { offTrack: true, throttle: 0.3, lateralM: 6 }),
    ...drive(m, 2, state, mySpeed),
  ];
}

/** The player's distance and the rivals as they drive */
type Field = { meDistM: number; rivals: (Rival & { speed: number })[] };

const pending = (m: TrackLimitsMonitor) => m.snapshot(clock * 1000).pending;

console.log("Off-track pass · a car ahead goes into the pit lane");
{
  const m = new TrackLimitsMonitor();
  m.reset("race");
  // AAA is 10 m ahead, both at 50 m/s; it turns into the pit lane (and slows to its limiter) as the player runs wide
  const s: Field = { meDistM: 1000, rivals: [{ code: "AAA", distM: 1010, speed: 50 }] };
  drive(m, 0.5, s, 50);
  s.rivals[0].inPit = true;
  s.rivals[0].speed = 30;
  const ev = excursion(m, s, 0.6, 50);
  const p = pending(m);
  check("no place owed to a car in the pit lane", !ev.some((e) => e.reason === "illegal_overtake") && !p?.giveBackPosition, JSON.stringify({ ev, p }));
  const later = drive(m, 15, s, 50);
  check("no penalty later either", !later.some((e) => e.kind === "penalty"), JSON.stringify(later));
}

console.log("Off-track pass · a car ahead spins");
{
  const m = new TrackLimitsMonitor();
  m.reset("race");
  const s: Field = { meDistM: 1000, rivals: [{ code: "SPN", distM: 1015, speed: 50 }] };
  drive(m, 0.5, s, 50);
  // It spins: almost stopped while the player avoids it across the run-off
  s.rivals[0].speed = 3;
  const ev = excursion(m, s, 0.8, 45);
  const p = pending(m);
  check("no place owed to a car crawling after a spin", !ev.some((e) => e.reason === "illegal_overtake") && !p?.giveBackPosition, JSON.stringify({ ev, p }));
}

console.log("Off-track pass · a real pass on a racing car");
{
  const m = new TrackLimitsMonitor();
  m.reset("race");
  const s: Field = { meDistM: 1000, rivals: [{ code: "RCR", distM: 1004, speed: 48 }] };
  drive(m, 0.5, s, 48);
  // The player carries more speed round the outside, off the track, and comes out ahead
  excursion(m, s, 1.0, 56);
  const p = pending(m);
  check("a racing car passed off the track: the place is owed", p?.giveBackPosition === 2, JSON.stringify(p));
  const kept = drive(m, 12, s, 56);
  check(
    "kept past the window: +5 s",
    kept.length === 1 && kept[0].kind === "penalty" && kept[0].reason === "illegal_overtake" && kept[0].penaltyS === 5,
    JSON.stringify(kept)
  );
}

console.log("Off-track pass · handed back");
{
  const m = new TrackLimitsMonitor();
  m.reset("race");
  const s: Field = { meDistM: 1000, rivals: [{ code: "RCR", distM: 1004, speed: 48 }] };
  drive(m, 0.5, s, 48);
  excursion(m, s, 1.0, 56);
  const back = drive(m, 5, s, 40);
  check("letting the car back by clears it", back.length === 1 && back[0].kind === "cleared", JSON.stringify(back));
}

console.log("Off-track pass · the car owed pits before it is handed back");
{
  const m = new TrackLimitsMonitor();
  m.reset("race");
  const s: Field = { meDistM: 1000, rivals: [{ code: "RCR", distM: 1004, speed: 48 }] };
  drive(m, 0.5, s, 48);
  excursion(m, s, 1.0, 56);
  check("the place is owed", pending(m)?.giveBackPosition === 2);
  s.rivals[0].inPit = true;
  s.rivals[0].speed = 22;
  const ev = drive(m, 1, s, 56);
  check("no further action once it is in the pit lane", ev.length === 1 && ev[0].kind === "cleared", JSON.stringify(ev));
}

console.log("Off-track pass · two cars, one of them pitting");
{
  const m = new TrackLimitsMonitor();
  m.reset("race");
  const s: Field = {
    meDistM: 1000,
    rivals: [
      { code: "RCR", distM: 1004, speed: 48 },
      { code: "PIT", distM: 1012, speed: 50 },
    ],
  };
  drive(m, 0.5, s, 48);
  s.rivals[1].inPit = true;
  s.rivals[1].speed = 30;
  excursion(m, s, 0.8, 55);
  const p = pending(m);
  // Third to first, but only the racing car's place is owed: back to second, not third
  check("only the racing car's place is owed", p?.giveBackPosition === 2, JSON.stringify(p));
}

console.log("Off-track pass · without the running order (older callers)");
{
  const m = new TrackLimitsMonitor();
  m.reset("race");
  const s: Field = { meDistM: 1000, rivals: [{ code: "AAA", distM: 1010, speed: 50 }] };
  drive(m, 0.5, s, 50, { standings: undefined });
  s.rivals[0].inPit = true;
  s.rivals[0].speed = 22;
  drive(m, 0.6, s, 50, { standings: undefined, offTrack: true, throttle: 0.3, lateralM: 6 });
  drive(m, 2, s, 50, { standings: undefined });
  check("by position alone, as before: the place is owed", pending(m)?.giveBackPosition === 2, JSON.stringify(pending(m)));
}

console.log(`\n${passed} checks passed`);
