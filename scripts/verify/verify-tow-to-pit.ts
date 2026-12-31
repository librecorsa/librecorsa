/**
 * The tow to the pits for a car that cannot move (car-recovery.ts, pit-stop.ts, bindings.ts):
 *   npx tsx scripts/verify/verify-tow-to-pit.ts
 *
 * The state machines and their rules, run as drive-session.ts runs them frame by frame: the hold that asks for the
 * tow, what the tow costs, the pit crew's hold on the car, the repair at the end (an online race's damage too) and
 * the race distance, which a tow never adds to. One real car is put down with `restorePose`, as the tow moves it.
 * The page's frame loop, the keys and buttons themselves and the HUD prompt are not run here.
 */
import { readFileSync } from "node:fs";
import { createFlatTestTrack } from "../lib/flat-track";
import { vehicleModelSpec } from "../../src/lib/cars/vehicle-models";
import { HoldToConfirm, TOW_HOLD_S, TOW_PACE_MS, TOW_S, TowToPit, towPlan } from "../../src/lib/sim/car-recovery";
import { ImmobileCarDetector, type ImmobileFrame } from "../../src/lib/sim/immobile-car";
import { PitStopManager, repairS } from "../../src/lib/sim/pit/pit-stop";
import type { PitLaneModel } from "../../src/lib/sim/pit/pit-lane";
import { PlayerDamageFeed, repairPlayerDamage } from "../../src/lib/sim/player-damage";
import { LapClock, MultiplayerRace } from "../../src/lib/sim/race-session";
import type { RaceStartInfo } from "../../src/lib/sim/multiplayer-sync";
import {
  BUMPER_SHIFT_BUTTONS,
  DEFAULT_KEY_BINDINGS,
  DEFAULT_PAD_BUTTONS,
  KEY_ACTIONS,
  PAD_ACTIONS,
  PAD_LAYOUTS,
  PAD_LAYOUT_IDS,
  RESERVED_CODES,
  WHEEL_FALLBACK_BUTTONS,
  buildKeyLookup,
  type KeyAction,
} from "../../src/lib/input/bindings";
import { emptyWheelButtons } from "../../src/lib/input/device-input";
import { DEFAULT_PLAYER_SETTINGS, parsePlayerSettings } from "../../src/lib/settings/player-settings";
import type { ControlInputs } from "../../src/types/f1";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(88)} ${detail}`);
  if (!ok) failures.push(name);
};
const DT = 1 / 60;

console.log("== The control: held for a second, from a press made while the tow is on offer");
{
  const frames = (h: HoldToConfirm, seconds: number, offered: boolean, held: boolean) => {
    let fired = 0;
    for (let i = 0; i < Math.round(seconds / DT); i++) if (h.update(DT, offered, held)) fired++;
    return fired;
  };
  let h = new HoldToConfirm();
  frames(h, 0.1, true, false);
  check("a tap (0.2 s) does nothing", frames(h, 0.2, true, true) === 0 && frames(h, 0.5, true, false) === 0);
  check(`held ${TOW_HOLD_S - 0.1} s: not yet`, frames(h, TOW_HOLD_S - 0.1, true, true) === 0, `progress ${h.progress.toFixed(2)}`);
  check(`held on to ${TOW_HOLD_S} s: it acts, once`, frames(h, 0.2, true, true) === 1 && frames(h, 5, true, true) === 0);
  check("let go and held again: it acts again", frames(h, 0.1, true, false) === 0 && frames(h, TOW_HOLD_S + 0.1, true, true) === 1);
  h = new HoldToConfirm();
  check("the key already down when the offer comes up: nothing, however long", frames(h, 0.5, false, true) === 0 && frames(h, 5, true, true) === 0);
  check("... until it is pressed anew", frames(h, 0.1, true, false) === 0 && frames(h, TOW_HOLD_S + 0.1, true, true) === 1);
  h = new HoldToConfirm();
  frames(h, 0.1, true, false);
  frames(h, 0.8, true, true);
  frames(h, 0.1, false, true);
  check("the offer withdrawn mid-hold: the hold is forgotten", frames(h, 0.5, true, true) === 0 && h.progress === 0);
  check("held with nothing on offer: never", frames(new HoldToConfirm(), 30, false, true) === 0);
}

console.log("\n== What a tow costs");
{
  const L = 4318;
  const boxS = 4200;
  const mp = towPlan({ sM: 1500, boxS, lapLengthM: L, repairS: 0, countsForward: false });
  check(`an undamaged car, online: ${TOW_S} s`, mp.timeS === TOW_S && mp.aheadM === 0, `${mp.timeS} s`);
  const wreck = towPlan({ sM: 1500, boxS, lapLengthM: L, repairS: repairS(1, 1), countsForward: false });
  check("a wrecked car with a puncture: the tow plus the crew's full repair", wreck.timeS === TOW_S + repairS(1, 1), `${wreck.timeS} s`);
  check("the distance back to the box is the way round against the lap", Math.abs(mp.backM - (1500 - boxS + L)) < 1e-6 && towPlan({ sM: 4300, boxS, lapLengthM: L, repairS: 0, countsForward: false }).backM === 100);
  // An AI race counts the player's distance from the lap position alone (LapClock.update): the nearer way round
  for (const sM of [100, 1000, 2000, 2100, 3000, 4000, 4190, 4250]) {
    const plan = towPlan({ sM, boxS, lapLengthM: L, repairS: 0, countsForward: true });
    const clock = new LapClock(L);
    clock.reset(0);
    clock.update(sM, 100, 99);
    const before = clock.distM;
    clock.update(boxS, 100.016, 99);
    const gainedM = clock.distM - before;
    const paidS = plan.timeS - TOW_S;
    check(
      `an AI race, from ${sM} m: ${gainedM > 0 ? `${Math.round(gainedM)} m counted forward, paid for at ${TOW_PACE_MS} m/s` : `${Math.round(-gainedM)} m lost, nothing more to pay`}`,
      gainedM > 0 ? Math.abs(plan.aheadM - gainedM) < 1e-6 && Math.abs(paidS - gainedM / TOW_PACE_MS) < 0.06 : plan.aheadM === 0 && paidS === 0,
      `${plan.timeS} s`,
    );
  }
  // An online race's count is put back to the box: never forward, never a lap more
  for (const sM of [100, 1000, 2000, 2100, 3000, 4000, 4190, 4250]) {
    const plan = towPlan({ sM, boxS, lapLengthM: L, repairS: 0, countsForward: false });
    const clock = new LapClock(L);
    clock.reset(0);
    clock.update(2000, 40, 99);
    clock.update(4000, 80, 99);
    clock.update(1000, 100, 99);
    clock.update(sM <= 1000 ? 1000 : sM, 120, 99);
    if (sM < 1000) {
      clock.update(3000, 150, 99);
      clock.update(sM, 190, 99);
    }
    const before = clock.distM;
    const lapsBefore = clock.lapsDone;
    clock.rewindTo(boxS, 200, clock.distM - plan.backM);
    check(
      `an online race, from ${sM} m: ${Math.round(before - clock.distM)} m lost, no lap gained`,
      clock.distM <= before + 1e-6 && clock.lapsDone <= lapsBefore && Math.abs(((clock.distM % L) + L) % L - boxS) < 1e-6,
      `laps ${lapsBefore} -> ${clock.lapsDone}`,
    );
  }
}

console.log("\n== The tow itself");
{
  const run = (t: TowToPit, seconds: number, f: { offered: boolean; held: boolean; asked?: boolean; timeS?: number }) => {
    const seen = { started: 0, done: 0, towingS: 0 };
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      const step = t.update({ dtS: DT, timeS: 25, ...f });
      if (step.started) seen.started++;
      if (step.done) seen.done++;
      if (step.towing) seen.towingS += DT;
    }
    return seen;
  };
  let t = new TowToPit();
  check("held with no tow on offer (the car drives): no tow", run(t, 5, { offered: false, held: true }).started === 0 && !t.towing);
  check("asked with the button with no tow on offer: no tow", run(t, 1, { offered: false, held: false, asked: true }).started === 0);
  run(t, 0.1, { offered: true, held: false });
  const begun = run(t, TOW_HOLD_S + 0.1, { offered: true, held: true });
  check("on offer and held a second: the tow begins, once", begun.started === 1 && t.towing);
  // (the car is in its pit box now: nothing is on offer there, and the key may still be down)
  const rest = run(t, 24.5, { offered: false, held: true });
  check("... and lasts its time whatever is held", rest.done === 0 && t.towing);
  const end = run(t, 0.6, { offered: false, held: false });
  check("after 25 s the car is released, once", end.done === 1 && !t.towing, `towing ${(begun.towingS + rest.towingS + end.towingS).toFixed(1)} s`);
  check("nothing more after it", run(t, 5, { offered: false, held: false }).done === 0);
  t = new TowToPit();
  check("the prompt's own button: at once, no hold", run(t, DT, { offered: true, held: false, asked: true }).started === 1 && t.towing);
  t.cancel();
  check("a restart under the tow: over, nothing owed", !t.towing && run(t, 30, { offered: false, held: false }).done === 0);
}

console.log("\n== The crew's hold on a towed car");
const lane = {
  limitKmh: 80,
  boxes: [{ index: 0, laneM: 120, offsetM: 3, x: 0, y: 0, z: 0, yawRad: 0 }],
  besideLap: () => false,
  toEntryM: () => 0,
  entrySide: 1,
  trackSAt: () => 4200,
} as unknown as PitLaneModel;
{
  const pit = new PitStopManager(lane, "soft");
  const inBox = { laneM: 120, offsetM: 3, inLimitZone: true };
  const frame = (over: { lane?: typeof inBox | null; speedMs?: number }) =>
    pit.update({ dtS: DT, lane: over.lane === undefined ? inBox : over.lane, trackS: 0, speedMs: over.speedMs ?? 0, damage: 1, punctures: 0, canService: true });
  const driven = (): ControlInputs => ({ throttle: 1, brake: 0, steerLeft: 0, steerRight: 0, analogSteer: 0.4, shiftUp: true } as ControlInputs);
  let stops = 0;
  let serviced = 0;
  let phase = "";
  for (let i = 0; i < 60 * 25; i++) {
    pit.holdForTow(25 - i * DT, 25);
    const step = frame({});
    if (step.serviced) serviced++;
    stops = step.telemetry.stopsMade;
    phase = step.telemetry.phase;
  }
  const inputs = driven();
  pit.filterInputs(inputs, 0);
  check("25 s in the box under tow: shown as the crew at work, the car held", phase === "servicing" && pit.controlsLocked && inputs.throttle === 0 && inputs.brake === 1 && inputs.shiftUp === false);
  check("... and no pit stop of the race's begins or is counted meanwhile", serviced === 0 && stops === 0);
  pit.endTow();
  let after = frame({});
  const free = driven();
  pit.filterInputs(free, 0);
  check("the tow over: released, the controls the driver's (on the lane's limiter)", after.telemetry.phase === "released" && !pit.controlsLocked && free.throttle > 0 && free.brake === 0, `limiter ${after.telemetry.limiterOn ? "on" : "off"}`);
  check("the limiter is on in the lane's speed zone", after.telemetry.limiterOn && after.telemetry.limiterAuto);
  for (let i = 0; i < 60 * 10; i++) after = frame({});
  check("standing in the box 10 s more: the crew does not start a stop on the towed car", after.serviced === null && after.telemetry.phase !== "servicing" && after.telemetry.stopsMade === 0, after.telemetry.phase);
  // Out of the lane and in again later: an ordinary stop
  frame({ lane: null, speedMs: 40 });
  let made = 0;
  for (let i = 0; i < 60 * 20; i++) made = frame({}).telemetry.stopsMade;
  check("back in the box a lap later: an ordinary stop, counted", made === 1);

  // No pit lane: the car is held where it stands
  const bare = new PitStopManager(null, "soft");
  bare.holdForTow(20, 20);
  const held = driven();
  bare.filterInputs(held, 0);
  check("a circuit with no pit lane: the towed car is held where it stands", bare.controlsLocked && held.throttle === 0 && held.brake === 1);
  bare.endTow();
  const let_go = driven();
  bare.filterInputs(let_go, 0);
  check("... and let go when the tow is over", !bare.controlsLocked && let_go.throttle === 1);
  const reset = new PitStopManager(lane, "soft");
  reset.holdForTow(20, 20);
  reset.reset();
  check("a restart under the tow lets the car go", !reset.controlsLocked);
}

console.log("\n== A race's tow leaves the old set on: a stop can be asked for from the box");
{
  const inBox = { laneM: 120, offsetM: 3, inLimitZone: true };
  const make = () => {
    const pit = new PitStopManager(lane, "soft");
    pit.stopAfterTow = true;
    return pit;
  };
  const stand = (pit: PitStopManager, seconds: number) => {
    let last = pit.update({ dtS: DT, lane: inBox, trackS: 0, speedMs: 0, damage: 0, punctures: 0, canService: true });
    let serviced = last.serviced ? 1 : 0;
    let workedS = last.telemetry.phase === "servicing" ? DT : 0;
    for (let i = 1; i < Math.round(seconds / DT); i++) {
      last = pit.update({ dtS: DT, lane: inBox, trackS: 0, speedMs: 0, damage: 0, punctures: 0, canService: true });
      if (last.serviced) serviced++;
      if (last.telemetry.phase === "servicing") workedS += DT;
    }
    return { ...last.telemetry, served: serviced, workedS };
  };
  const towed = (pit: PitStopManager, during?: () => void) => {
    pit.holdForTow(20, 20);
    stand(pit, 0.5);
    during?.();
    pit.holdForTow(10, 20);
    stand(pit, 0.5);
    pit.endTow();
  };

  let pit = make();
  pit.setStrategy({ boxRequested: true });
  towed(pit);
  let after = stand(pit, 10);
  check("a stop asked for before the tow is dropped: the crew starts nothing", after.served === 0 && after.stopsMade === 0 && !after.strategy.boxRequested, after.phase);
  check("... and one is offered to the car standing in its box", after.askStop === true);

  pit.setStrategy({ boxRequested: true, nextCompound: "hard" });
  const started = stand(pit, 0.1);
  check("asked for in the box: the crew starts, and the offer is gone", started.phase === "servicing" && !started.askStop, started.phase);
  after = stand(pit, 20);
  check("... it takes a stop's time and counts, on the tyre picked", after.served === 1 && after.stopsMade === 1 && started.serviceTotalS >= 2 && after.workedS > 1.5 && after.compoundsUsed?.includes("hard") === true, `${after.workedS.toFixed(1)} s of ${started.serviceTotalS}`);
  pit.setStrategy({ boxRequested: true });
  after = stand(pit, 10);
  check("... one a visit, as ever", after.served === 0 && after.stopsMade === 1 && !after.askStop);

  pit = make();
  towed(pit, () => pit.setStrategy({ boxRequested: true }));
  after = stand(pit, 20);
  check("asked for while the car is under tow: made when the tow is over", after.served === 1 && after.stopsMade === 1);

  pit = make();
  towed(pit);
  pit.update({ dtS: DT, lane: null, trackS: 0, speedMs: 40, damage: 0, punctures: 0, canService: true });
  after = stand(pit, 20);
  check("out of the lane and back: nothing offered, an ordinary stop with no asking", !after.askStop && after.served === 1 && after.stopsMade === 1);

  const session = readFileSync(new URL("../../src/lib/drive-session.ts", import.meta.url), "utf8");
  check("the session does this in races only", session.includes('pitStop.stopAfterTow = raceNow().kind !== "practice";'));
  check("... and moves the towed car as it is in races only (practice gets a new one)", session.includes('const inRace = raceNow().kind !== "practice";') && session.includes("if (asItIs) v4Play?.putBack();"));
  const ask = /stopAsk\.update\(dtSeconds, stopOffered[^\n]*\{\n([^}]*?)pitStop\.setStrategy\(\{ boxRequested: true \}\)/.exec(session);
  check("the offer's control, held or pressed, asks for the stop", ask !== null);
  // (without it, letting go of the pad's Restart button after the hold restarted the race)
  check("... and a hold on the Restart button that asked is no tap on it", ask?.[1].includes("padRestartHeldSinceMs = null;") === true);
}

console.log("\n== A wrecked car in an online race, towed and repaired");
{
  const roster = [
    { peerId: "me", name: "Me", code: "MEE", color: "#00ff00" },
    { peerId: "p1", name: "Other", code: "OTH", color: "#ff0000" },
  ];
  const start = { id: "r1", lightsStartHostMs: 0, holdMs: 0, laps: 8, collisions: "on", carClass: "any", trackId: "flat", grid: ["me", "p1"], rules: { damage: "full" } } as unknown as RaceStartInfo;
  const race = new MultiplayerRace(start, 4318, "me", roster[0], roster, { pitLane: true });
  const damage = race.damage!;
  damage.registerImpact({ localX: 0, localZ: 2.5, speedMs: 60, source: "wall" });
  const car = { handed: undefined as unknown, telemetry: { f12026: undefined }, setDamageEffects(e: unknown) { car.handed = e; } };
  const feed = new PlayerDamageFeed();
  feed.update(damage, car as never);
  const detector = new ImmobileCarDetector();
  const tow = new TowToPit();
  const pit = new PitStopManager(lane, "soft");
  const still: ImmobileFrame = { dtS: DT, eligible: true, speedKmh: 0, throttle: 0, brake: 0, handbrake: 0, clutch: 0, gear: 1, engineStalled: false, terminal: false, fuelEmpty: false, offTrack: true };
  let inPit = false;
  let towStartedAtS = -1;
  let repairedAtS = -1;
  let plannedS = 0;
  let offeredBeforeHold = false;
  for (let i = 0; i < 60 * 60 && repairedAtS < 0; i++) {
    const tS = i * DT;
    const state = detector.update({ ...still, eligible: !inPit && !pit.controlsLocked, terminal: damage.terminal, terminalReason: damage.terminalReason });
    const plan = towPlan({ sM: 1500, boxS: 4200, lapLengthM: 4318, repairS: repairS(damage.overall, damage.punctured.filter(Boolean).length), countsForward: false });
    if (tS < 2 && state?.actions) offeredBeforeHold = true;
    // The driver holds the tow's key from 2 s on
    const step = tow.update({ dtS: DT, offered: state?.actions === true, held: tS >= 2, timeS: plan.timeS });
    if (step.started) {
      towStartedAtS = tS;
      plannedS = plan.timeS;
      inPit = true;
    }
    if (step.towing) pit.holdForTow(step.towing.leftS, step.towing.totalS);
    if (step.done) {
      repairPlayerDamage(car as never, feed, [race.damage]);
      pit.endTow();
      repairedAtS = tS;
    }
    pit.update({ dtS: DT, lane: inPit ? { laneM: 120, offsetM: 3, inLimitZone: true } : null, trackS: inPit ? 4200 : 1500, speedMs: 0, damage: damage.overall, punctures: 0, canService: true });
  }
  check("the wreck is named and the tow offered before the key is touched", offeredBeforeHold);
  check(`held from 2 s: the tow begins at ${(2 + TOW_HOLD_S).toFixed(0)} s`, Math.abs(towStartedAtS - (2 + TOW_HOLD_S)) < 0.05, `${towStartedAtS.toFixed(2)} s`);
  check(`it takes ${TOW_S} s plus the repair`, plannedS > TOW_S + 5 && Math.abs(repairedAtS - towStartedAtS - plannedS) < 0.1, `${plannedS} s`);
  check("at its end the online race's damage is gone and the car drives", damage.pristine && !damage.terminal && car.handed === null);
  const after = detector.update({ ...still, eligible: true, offTrack: false, terminal: damage.terminal });
  check("... and nothing is said to be wrong with it", after === null);
}

console.log("\n== The binding");
{
  check("Tow to pit is a keyboard action and a controller action", KEY_ACTIONS.some((a) => a.id === "towToPit") && PAD_ACTIONS.some((a) => a.id === "towToPit"));
  const key = DEFAULT_KEY_BINDINGS.towToPit[0];
  const clash = (Object.keys(DEFAULT_KEY_BINDINGS) as KeyAction[]).filter((a) => a !== "towToPit" && DEFAULT_KEY_BINDINGS[a].includes(key));
  check("its default key is no other action's, and not a reserved key", Boolean(key) && clash.length === 0 && !RESERVED_CODES.has(key), `${key}${clash.length ? ` also ${clash.join(", ")}` : ""}`);
  check("the key lookup finds it", buildKeyLookup(DEFAULT_KEY_BINDINGS).get(key) === "towToPit");
  const layouts = [DEFAULT_PAD_BUTTONS, BUMPER_SHIFT_BUTTONS, WHEEL_FALLBACK_BUTTONS, ...PAD_LAYOUT_IDS.map((id) => PAD_LAYOUTS[id].buttons)];
  check("no ready-made controller layout gives it a button (none is free), nor the wheel's fallback", layouts.every((b) => b.towToPit === null));
  check("... and every one of them has Restart on a button, which held tows the car", layouts.every((b) => b.restart !== null));
  check("a wheel's own buttons start with it unbound", emptyWheelButtons().towToPit === null);
  // Settings saved before the action existed
  const old = JSON.parse(JSON.stringify(DEFAULT_PLAYER_SETTINGS)) as { keys: Record<string, unknown>; padButtons: Record<string, unknown>; wheel: { buttons: Record<string, unknown> } };
  delete old.keys.towToPit;
  delete old.padButtons.towToPit;
  delete old.wheel.buttons.towToPit;
  const parsed = parsePlayerSettings(old);
  check("settings saved before it: the default key, no controller or wheel button", parsed.keys.towToPit?.[0] === key && parsed.padButtons.towToPit === null && (parsed.wheel.buttons.towToPit ?? null) === null);
  const taken = JSON.parse(JSON.stringify(DEFAULT_PLAYER_SETTINGS)) as { keys: Record<string, string[]> };
  delete (taken.keys as Record<string, unknown>).towToPit;
  taken.keys.camera = [key];
  const kept = parsePlayerSettings(taken);
  check("... and where the player had that key on another action, theirs stays", kept.keys.camera[0] === key && !kept.keys.towToPit.includes(key));
}

console.log("\n== A real car put in its place");
{
  const track = createFlatTestTrack(4000, 400);
  const sim = vehicleModelSpec("lc-lmdh").createSim(track, null);
  sim.resetToStartGrid(true, 0);
  for (let i = 0; i < 240; i++) sim.step(1 / 120, { throttle: 1 });
  const speedBefore = sim.telemetry.speedKmh;
  sim.restorePose?.({ x: 3, z: 3000, yawRad: 0, speedMs: 0, s: 3000 });
  sim.step(1 / 120, { brake: 1 });
  check("restorePose puts the LMDh down stopped where the tow says", Math.abs(sim.sMeters - 3000) < 2 && sim.telemetry.speedKmh < 1 && speedBefore > 50, `s ${sim.sMeters.toFixed(1)} m, ${sim.telemetry.speedKmh.toFixed(1)} km/h (was ${speedBefore.toFixed(0)})`);
  check("... with its engine running and the lap under way deleted", sim.telemetry.engineStalled !== true && sim.telemetry.lapInvalid === true);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll tow to pit checks passed");
