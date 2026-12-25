/**
 * Regression test for illegal-overtake checks (#564):
 * Ensures pitting, retired/DNF, DQ, off-track, and spun/crawling hazard cars never trigger
 * "give position back" when passed during an off-track excursion, while passing an active
 * racing car off-track still triggers it.
 *
 *   npx tsx scripts/verify/verify-illegal-overtake.ts
 */
import assert from "node:assert/strict";
import { TrackLimitsMonitor, type TrackLimitsEvent, type TrackLimitsFrame } from "../../src/lib/sim/track-limits";

let clock = 0;

function drive(m: TrackLimitsMonitor, seconds: number, f: Partial<TrackLimitsFrame>): TrackLimitsEvent[] {
  const dt = 0.05;
  const steps = Math.max(1, Math.round(seconds / dt));
  const out: TrackLimitsEvent[] = [];
  for (let i = 0; i < steps; i++) {
    clock += dt;
    const ev = m.update({
      nowMs: clock * 1000,
      dtS: dt,
      lapCount: 2,
      lapTimeMs: 30_000 + clock * 1000,
      sector: 2,
      distM: 1200 + clock * 40,
      offTrack: false,
      throttle: 1,
      brake: 0,
      lateralM: 0,
      curvature: 0,
      deltaS: 0,
      active: true,
      ...f,
    });
    if (ev) out.push(ev);
  }
  return out;
}

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  console.log(`PASS  ${name}`);
  passed++;
}

check("(a) cutting a corner to pass a racing car triggers illegal overtake", () => {
  const m = new TrackLimitsMonitor();
  m.reset("race");
  drive(m, 0.2, { racePosition: 4, deltaS: 0, competitors: [{ id: "A", position: 3, speedMs: 55 }] });
  drive(m, 0.5, { offTrack: true, racePosition: 3, deltaS: 0.1, throttle: 0.3, lateralM: 6, competitors: [{ id: "A", position: 4, speedMs: 55 }] });
  drive(m, 2.0, { racePosition: 3, deltaS: 0.1, competitors: [{ id: "A", position: 4, speedMs: 55 }] });
  const pend = m.snapshot(clock * 1000).pending;
  assert.equal(pend?.giveBackPosition, 4);

  // Returning the place clears it
  const cleared = drive(m, 0.5, { racePosition: 4, deltaS: 0.1, competitors: [{ id: "A", position: 3, speedMs: 55 }] });
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0].kind, "cleared");
});

check("(a2) passed racing car pitting during give-back window clears the order", () => {
  const m = new TrackLimitsMonitor();
  m.reset("race");
  drive(m, 0.2, { racePosition: 4, deltaS: 0, competitors: [{ id: "A", position: 3, speedMs: 55 }] });
  drive(m, 0.5, { offTrack: true, racePosition: 3, deltaS: 0.1, throttle: 0.3, lateralM: 6, competitors: [{ id: "A", position: 4, speedMs: 55 }] });
  drive(m, 2.0, { racePosition: 3, deltaS: 0.1, competitors: [{ id: "A", position: 4, speedMs: 55 }] });
  assert.equal(m.snapshot(clock * 1000).pending?.giveBackPosition, 4);

  const cleared = drive(m, 0.2, { racePosition: 3, deltaS: 0.1, competitors: [{ id: "A", position: 4, inPit: true, speedMs: 22 }] });
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0].kind, "cleared");
});

check("(b) passing a pitting car while off-track does not trigger illegal overtake", () => {
  const m = new TrackLimitsMonitor();
  m.reset("race");
  drive(m, 0.2, { racePosition: 4, deltaS: 0, competitors: [{ id: "PIT", position: 3, speedMs: 45 }] });
  drive(m, 0.5, { offTrack: true, racePosition: 3, deltaS: 0.1, throttle: 0.3, lateralM: 6, competitors: [{ id: "PIT", position: 4, inPit: true, speedMs: 22 }] });
  const events = drive(m, 2.0, { racePosition: 3, deltaS: 0.1, competitors: [{ id: "PIT", position: 4, inPit: true, speedMs: 22 }] });
  const pend = m.snapshot(clock * 1000).pending;
  assert.ok(events.every((e) => e.reason !== "illegal_overtake"));
  assert.equal(pend?.giveBackPosition ?? null, null);
});

check("(c) passing a retired/DNF car while off-track does not trigger illegal overtake", () => {
  const m = new TrackLimitsMonitor();
  m.reset("race");
  drive(m, 0.2, { racePosition: 4, deltaS: 0, competitors: [{ id: "DNF", position: 3, speedMs: 40 }] });
  drive(m, 0.5, { offTrack: true, racePosition: 3, deltaS: 0.1, throttle: 0.3, lateralM: 6, competitors: [{ id: "DNF", position: 4, retired: true, speedMs: 2 }] });
  const events = drive(m, 2.0, { racePosition: 3, deltaS: 0.1, competitors: [{ id: "DNF", position: 4, retired: true, speedMs: 0 }] });
  const pend = m.snapshot(clock * 1000).pending;
  assert.ok(events.every((e) => e.reason !== "illegal_overtake"));
  assert.equal(pend?.giveBackPosition ?? null, null);
});

check("(d) passing spun (hazard) or slow/crawling or off-track cars does not trigger illegal overtake", () => {
  const m = new TrackLimitsMonitor();
  m.reset("race");
  drive(m, 0.2, {
    racePosition: 6,
    deltaS: 0,
    competitors: [
      { id: "SPIN", position: 3, speedMs: 35 },
      { id: "CRAWL", position: 4, speedMs: 30 },
      { id: "OFF", position: 5, speedMs: 35 },
    ],
  });
  drive(m, 0.5, {
    offTrack: true,
    racePosition: 3,
    deltaS: 0.1,
    throttle: 0.3,
    lateralM: 6,
    competitors: [
      { id: "SPIN", position: 4, hazard: true, speedMs: 18 },
      { id: "CRAWL", position: 5, speedMs: 4 },
      { id: "OFF", position: 6, offTrack: true, speedMs: 25 },
    ],
  });
  const events = drive(m, 2.0, {
    racePosition: 3,
    deltaS: 0.1,
    competitors: [
      { id: "SPIN", position: 4, hazard: true, speedMs: 15 },
      { id: "CRAWL", position: 5, speedMs: 4 },
      { id: "OFF", position: 6, offTrack: true, speedMs: 25 },
    ],
  });
  const pend = m.snapshot(clock * 1000).pending;
  assert.ok(events.every((e) => e.reason !== "illegal_overtake"));
  assert.equal(pend?.giveBackPosition ?? null, null);
});

check("(e) passing one pitting car and one racing car only owes 1 position back", () => {
  const m = new TrackLimitsMonitor();
  m.reset("race");
  drive(m, 0.2, {
    racePosition: 5,
    deltaS: 0,
    competitors: [
      { id: "PIT", position: 3, speedMs: 40 },
      { id: "RACE", position: 4, speedMs: 55 },
    ],
  });
  drive(m, 0.5, {
    offTrack: true,
    racePosition: 3,
    deltaS: 0.1,
    throttle: 0.3,
    lateralM: 6,
    competitors: [
      { id: "PIT", position: 4, inPit: true, speedMs: 22 },
      { id: "RACE", position: 5, speedMs: 55 },
    ],
  });
  drive(m, 2.0, {
    racePosition: 3,
    deltaS: 0.1,
    competitors: [
      { id: "PIT", position: 4, inPit: true, speedMs: 22 },
      { id: "RACE", position: 5, speedMs: 55 },
    ],
  });
  const pend = m.snapshot(clock * 1000).pending;
  assert.equal(pend?.giveBackPosition, 4);
});

check("(f) legacy mode without competitors preserves existing position-only detection", () => {
  const m = new TrackLimitsMonitor();
  m.reset("race");
  drive(m, 0.2, { racePosition: 4, deltaS: 0 });
  drive(m, 0.5, { offTrack: true, racePosition: 3, deltaS: 0.1, throttle: 0.3, lateralM: 6 });
  drive(m, 2.0, { racePosition: 3, deltaS: 0.1 });
  const pend = m.snapshot(clock * 1000).pending;
  assert.equal(pend?.giveBackPosition, 4);
});

console.log(`\n${passed}/${passed} passed`);
