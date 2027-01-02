/**
 * Why the player's car cannot move (immobile-car.ts), the rule behind the HUD's recovery prompt (playtest, Dec 2026:
 * cars that would not drive after a crash with no word of why):
 *   npx tsx scripts/verify/verify-immobile-car.ts
 *
 * The detector alone, on frames as drive-session.ts feeds it: no car is driven, and the page's frame loop and the
 * prompt itself (RecoveryPrompt.tsx) are not run here.
 */
import { readFileSync } from "node:fs";
import { FREE_KMH, ImmobileCarDetector, OFF_ROAD_S, STALL_OFFER_S, STUCK_S, type ImmobileFrame, type ImmobileState } from "../../src/lib/sim/immobile-car";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failures.push(name);
};

const DT = 1 / 60;
const base: ImmobileFrame = {
  dtS: DT,
  eligible: true,
  speedKmh: 0,
  throttle: 0,
  brake: 0,
  handbrake: 0,
  clutch: 0,
  gear: 1,
  engineStalled: false,
  terminal: false,
  fuelEmpty: false,
  offTrack: false,
};
/** `seconds` of the same frame; the last state */
const run = (d: ImmobileCarDetector, seconds: number, f: Partial<ImmobileFrame>): ImmobileState | null => {
  let s: ImmobileState | null = null;
  for (let i = 0; i < Math.round(seconds / DT); i++) s = d.update({ ...base, ...f });
  return s;
};
const says = (s: ImmobileState | null) => (s ? `${s.cause}${s.reason ? `/${s.reason}` : ""}${s.actions ? " +actions" : ""}` : "nothing");

console.log("== A car that drives");
{
  const d = new ImmobileCarDetector();
  check("standing still on the road, no throttle, for a minute: nothing", run(d, 60, {}) === null);
  check("driving at 200 km/h flat out: nothing", run(d, 10, { speedKmh: 200, throttle: 1 }) === null);
  check("pulling away (throttle down, 2 km/h rising to 30 in a second): nothing", (() => {
    let s: ImmobileState | null = null;
    for (let i = 0; i < 60; i++) s = d.update({ ...base, throttle: 1, speedKmh: 2 + i * 0.5 });
    return s === null;
  })());
}

console.log("\n== Stuck");
{
  let d = new ImmobileCarDetector();
  check(`throttle down, in gear, not moving for ${STUCK_S - 0.2} s: not yet`, run(d, STUCK_S - 0.2, { throttle: 1 }) === null);
  const s = run(d, 0.4, { throttle: 1 });
  check(`... for ${STUCK_S} s: stuck, the ways out offered`, s?.cause === "stuck" && s.actions, says(s));
  const let_go = run(d, 30, {});
  check("the throttle let go (to reach for the tow): still stuck", let_go?.cause === "stuck" && let_go.actions, says(let_go));
  check("creeping at 2 km/h: still stuck", run(d, 1, { speedKmh: 2 })?.cause === "stuck");
  check(`moving again at ${FREE_KMH} km/h: free`, run(d, 0.1, { speedKmh: FREE_KMH, throttle: 1 }) === null);
  check("... and stopping after that is not stuck", run(d, 3, {}) === null);

  for (const [name, f] of [
    ["the brake held with it", { brake: 1 }],
    ["the handbrake on", { handbrake: 1 }],
    ["the burnout control held", { burnout: true }],
    ["the clutch held in", { clutch: 1 }],
    ["in neutral", { gear: 0 }],
    ["a limiter holding the car", { limiterHolds: true }],
    ["a touch of throttle (20 %)", { throttle: 0.2 }],
  ] as [string, Partial<ImmobileFrame>][]) {
    d = new ImmobileCarDetector();
    const out = run(d, 10, { throttle: 1, ...f });
    check(`throttle down 10 s with ${name}: not stuck`, out === null, says(out));
  }
  d = new ImmobileCarDetector();
  check("in reverse, throttle down, not moving: stuck too", run(d, STUCK_S + 0.1, { throttle: 1, gear: -1 })?.cause === "stuck");

  // Tries with a breath between them add up; a driver who gave up starts again
  d = new ImmobileCarDetector();
  run(d, 2.5, { throttle: 1 });
  run(d, 1, {});
  const added = run(d, 1.6, { throttle: 1 });
  check("2.5 s of throttle, a 1 s breath, 1.6 s more: stuck", added?.cause === "stuck", says(added));
  d = new ImmobileCarDetector();
  run(d, 2.5, { throttle: 1 });
  run(d, 3, {});
  const again = run(d, 2.5, { throttle: 1 });
  check("2.5 s of throttle, 3 s given up, 2.5 s more: the count started again", again === null, says(again));
  d = new ImmobileCarDetector();
  run(d, 3, { throttle: 1 });
  run(d, 0.5, { throttle: 1, speedKmh: 4 });
  const rolled = run(d, 3, { throttle: 1 });
  check("3 s stuck, the car rocks at 4 km/h, 3 s more: the count started again", rolled === null, says(rolled));
}

console.log("\n== Terminal damage");
{
  const d = new ImmobileCarDetector();
  const first = d.update({ ...base, speedKmh: 120, terminal: true, terminalReason: "wall_impact" });
  check("at once, with what broke; no ways out while the car still rolls", first?.cause === "damage" && first.reason === "wall_impact" && !first.actions, says(first));
  const stopped = run(d, 0.6, { terminal: true, terminalReason: "wall_impact" });
  check("stopped for half a second: the ways out offered", stopped?.cause === "damage" && stopped.actions === true, says(stopped));
  const susp = run(d, 0.1, { terminal: true, terminalReason: "suspension" });
  check("a broken suspension says so", susp?.reason === "suspension");
  const noReason = run(d, 0.1, { terminal: true, terminalReason: null });
  check("no reason known: damage alone", noReason?.cause === "damage" && noReason.reason === undefined);
  check("repaired: nothing", run(d, 0.1, {}) === null);
}

console.log("\n== A stalled engine");
{
  const d = new ImmobileCarDetector();
  const first = d.update({ ...base, engineStalled: true });
  check("at once (the restart is shown), no ways out yet", first?.cause === "stalled" && !first.actions, says(first));
  const soon = run(d, STALL_OFFER_S - 0.5, { engineStalled: true });
  check(`still stalled after ${STALL_OFFER_S - 0.5} s: no ways out yet`, soon?.cause === "stalled" && !soon.actions, says(soon));
  const late = run(d, 0.6, { engineStalled: true });
  check(`after ${STALL_OFFER_S} s: the ways out offered with the restart`, late?.cause === "stalled" && late.actions === true, says(late));
  check("restarted: nothing", run(d, 0.1, {}) === null);
  const second = run(d, 1, { engineStalled: true });
  check("a second stall counts from its own start", second?.cause === "stalled" && !second.actions);
  const stallThrottle = run(new ImmobileCarDetector(), 10, { engineStalled: true, throttle: 1 });
  check("a stalled car with the throttle down is stalled, not stuck", stallThrottle?.cause === "stalled", says(stallThrottle));
}

console.log("\n== Out of fuel, off the road");
{
  let d = new ImmobileCarDetector();
  check("an empty tank on a car still rolling (spared): nothing", run(d, 5, { fuelEmpty: true, speedKmh: 90 }) === null);
  const dry = run(d, 1, { fuelEmpty: true });
  check("an empty tank, stopped: out of fuel, the ways out offered", dry?.cause === "fuel" && dry.actions, says(dry));
  d = new ImmobileCarDetector();
  check(`stopped off the road for ${OFF_ROAD_S - 1} s: nothing yet`, run(d, OFF_ROAD_S - 1, { offTrack: true }) === null);
  const off = run(d, 1.2, { offTrack: true });
  check(`... for ${OFF_ROAD_S} s: the tow is offered`, off?.cause === "off_road" && off.actions, says(off));
  check("back on the road: nothing", run(d, 0.1, { speedKmh: 40 }) === null);
  d = new ImmobileCarDetector();
  check("stopped on the road for a minute: no tow", run(d, 60, { offTrack: false }) === null);
  d = new ImmobileCarDetector();
  check("crawling over the grass at 20 km/h for a minute: no tow", run(d, 60, { offTrack: true, speedKmh: 20 }) === null);
}

console.log("\n== An empty tank is named before anything else (a dry car is offered no tow)");
{
  const wreck = run(new ImmobileCarDetector(), 1, { fuelEmpty: true, terminal: true, terminalReason: "wall_impact" });
  check("dry and wrecked, stopped: out of fuel, not damage", wreck?.cause === "fuel" && wreck.actions, says(wreck));
  const rolling = run(new ImmobileCarDetector(), 1, { fuelEmpty: true, terminal: true, speedKmh: 60 });
  check("dry and wrecked, still rolling: out of fuel, nothing offered yet", rolling?.cause === "fuel" && !rolling.actions, says(rolling));
  // (between the stopped speed and the free one, where a stuck or off-road car keeps what was counted)
  let d = new ImmobileCarDetector();
  run(d, OFF_ROAD_S + 0.2, { fuelEmpty: true, offTrack: true });
  const creepOff = run(d, 0.2, { fuelEmpty: true, offTrack: true, speedKmh: 4 });
  check("dry, off the road, creeping at 4 km/h: still out of fuel", creepOff?.cause === "fuel" && creepOff.actions, says(creepOff));
  d = new ImmobileCarDetector();
  run(d, STUCK_S + 0.2, { fuelEmpty: true, throttle: 1 });
  const creepStuck = run(d, 0.2, { fuelEmpty: true, throttle: 1, speedKmh: 4 });
  check("dry, stuck, creeping at 4 km/h: still out of fuel", creepStuck?.cause === "fuel" && creepStuck.actions, says(creepStuck));
  const session = readFileSync(new URL("../../src/lib/drive-session.ts", import.meta.url), "utf8");
  const rescue = session.slice(session.indexOf("pilotRescue.step(dtSeconds"), session.indexOf("speedMs: drivenSpeedMs(),", session.indexOf("pilotRescue.step(dtSeconds")));
  check("the autopilot's rescue leaves a dry car where it stands", rescue.includes("!outOfFuel"), rescue.trim().slice(0, 120));
}

console.log("\n== Which cause is named, and when nothing is");
{
  const d = new ImmobileCarDetector();
  run(d, 12, { throttle: 1, offTrack: true });
  check("stuck off the road: stuck (not only off the road)", run(d, 0.1, { offTrack: true })?.cause === "stuck");
  check("... its engine stalled too: stalled", run(d, 0.1, { offTrack: true, engineStalled: true })?.cause === "stalled");
  check("... and the car wrecked: damage", run(d, 0.1, { offTrack: true, engineStalled: true, terminal: true })?.cause === "damage");
  for (const name of ["in the pit lane", "under the lights", "after the flag", "on the autopilot", "in a replay", "watching"]) {
    // (each of these is `eligible: false` as drive-session.ts feeds the detector)
    const out = d.update({ ...base, eligible: false, terminal: true, engineStalled: true, offTrack: true });
    check(`${name} (not the driver's car to drive): nothing`, out === null);
  }
  check("... and what was counted is forgotten: stuck must be earned again", run(d, 1, { throttle: 1 }) === null);
  const nan = new ImmobileCarDetector();
  let s: ImmobileState | null = null;
  for (let i = 0; i < 1000; i++) s = nan.update({ ...base, throttle: 1, dtS: Number.NaN });
  check("a frame time that is not a number counts nothing", s === null);
}

console.log("\n== A car going backwards");
{
  check("reversing out of a barrier at 15 km/h on the throttle for 10 s: not stuck", run(new ImmobileCarDetector(), 10, { speedKmh: -15, throttle: 1, gear: -1 }) === null);
  check("spinning backwards at 120 km/h on the throttle for 10 s: not stuck", run(new ImmobileCarDetector(), 10, { speedKmh: -120, throttle: 1 }) === null);
  // The car's telemetry reads 0 km/h going backwards (F12026CarSim: `Math.max(0, vx * 3.6)`): the session must hand the
  // detector the speed either way, or a car reversing for 4 s is told it is stuck
  const session = readFileSync(new URL("../../src/lib/drive-session.ts", import.meta.url), "utf8");
  const feed = session.slice(session.indexOf("immobileNow = immobile.update({"));
  const speedLine = feed.slice(0, feed.indexOf("});")).split("\n").find((l) => l.trim().startsWith("speedKmh:")) ?? "";
  check("the session feeds the detector the speed either way, not the forward-only km/h", speedLine.includes("Math.abs(physics.telemetry.speedMs)") && !speedLine.includes("telemetry.speedKmh"), speedLine.trim());
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll immobile car checks passed");
