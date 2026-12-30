"use client";

/**
 * The guided first lap's side of the simulator (LibreCorsaSimulator.tsx): the offer after the first-run setup, the lesson
 * as it is driven, and what comes after it. What the lesson asks for is its state machine's (lib/tutorial/guided-lap.ts).
 *
 * - It is practice on the grid, on a dry track with the racing line on for as long as it runs (`GUIDED_OVERLAY`), so the
 *   timed lap at its end counts as any hot lap does.
 * - It is taught on the player's circuit. One with nothing to teach on (free roam, a hill climb, the Nordschleife) is left
 *   for the game's first circuit and given back after: on a skip, from the result, or on the title menu. The simulator
 *   remounts for a circuit, so what must outlive that is kept at module level (as useCareerDrive.ts does).
 * - The car stays the player's own: the corner and the target are worked out for it.
 * - Nothing is stored: the offer belongs to the first-run setup, and the main menu has the lesson from then on. A reload in
 *   the middle opens on the title menu, as any drive's does.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppPhase, DriveSession, RunResetReason, SessionRace } from "@/lib/drive-session";
import { HUD_TOGGLE_EVENT } from "@/lib/input/bindings";
import { touchInput } from "@/lib/input/touch-input";
import { noteLoadMilestone } from "@/lib/render/load-profiler";
import { WARNING_THRESHOLDS } from "@/lib/render/racing-line-style";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import { aiLapMs } from "@/lib/sim/ai-lap";
import { leadInShown } from "@/lib/sim/lead-in";
import { cornerRunUpPoint } from "@/lib/sim/simulator-car";
import type { BuiltTrackData } from "@/lib/track-data";
import { lessonNext, lessonOver, startLesson, type LessonCourse, type LessonEvent, type LessonState } from "@/lib/tutorial/guided-lap";
import { borrowedCircuit, racesOn, teachesOn } from "@/lib/tutorial/lesson-circuit";
import { lessonAids, lessonControls, lessonDevice, type LessonDevice } from "@/lib/tutorial/lesson-controls";
import { guideLapMs, lessonCourse, lessonTargetMs } from "@/lib/tutorial/lesson-course";
import type { VehicleModelId } from "@/types/f1";

/** A circuit is loading for the lesson (`lesson`), or the player's own for what they drive after it */
let pending: { trackId: string; then: "lesson" | "drive" | "race"; race: boolean } | null = null;
/** The guided lap waits for a circuit: the loading screen stays up for it (LibreCorsaSimulator) */
export const guidedLapPending = (): boolean => pending !== null;
/** The circuit the lesson was taken to and the player's own, to give back */
let borrowed: { trackId: string; own: string } | null = null;

/** Two ticks further apart than this were not driven through (the tab was away): counted as this long (s) */
const MAX_TICK_S = 0.25;
/** The button that skips is also the one that starts the lesson from a menu (Enter): not heard this long after (ms) */
const SKIP_AFTER_MS = 700;

/** How long the headset shows the timed lap's result (ms) */
const VR_RESULT_MS = 12_000;

/** What the card shows */
export interface LessonView extends Pick<LessonState, "step" | "hint" | "now" | "note"> {
  /** The corner's side: 1 right, -1 left */
  side: 1 | -1;
  device: LessonDevice;
  /** The timed lap's target (ms), null without one */
  targetMs: number | null;
}

export interface LessonResult {
  timeMs: number;
  valid: boolean;
  targetMs: number | null;
  /** They had asked for a race against the AI when the lesson was offered */
  race: boolean;
  /** The player's own circuit, when the lesson was taken to another */
  own: string | null;
}

export interface GuidedLapDeps {
  session: DriveSession | null;
  track: BuiltTrackData;
  trackId: string;
  vehicle: VehicleModelId;
  assetsReady: boolean;
  phase: AppPhase;
  /** Others wait for the player (a room, a race entered, an invite): the lesson is not offered */
  othersWaiting: boolean;
  /** The car is the player's to drive now: not paused, no replay, no panel over it, no free camera */
  driving: boolean;
  paused: boolean;
  /** In a headset nothing of the page is seen: the result is the headset's line */
  vr: boolean;
  touchVisible: boolean;
  settingsRef: React.RefObject<PlayerSettings>;
  /** Resolves to false when the circuit was not mounted: it could not be loaded, or another was picked meanwhile */
  onSelectTrack?: (id: string, opts?: { remember?: boolean }) => void | Promise<boolean | void>;
  whenCircuitReady: (run: () => void) => void;
  leaveLoading: () => void;
  startSession: (race: SessionRace) => void;
  startDriving: (race: boolean) => void;
  /** The lesson's dry track and racing line over the player's own settings, or the player's own back, on the road now */
  applyRules: (on: boolean) => void;
}

interface Run {
  /** Null until the car's braking guide is there (a car just changed) */
  course: LessonCourse | null;
  state: LessonState;
  aiMs: number | null;
  /** They had asked for a race */
  race: boolean;
  startedMs: number;
  lastMs: number | null;
}

const sameView = (a: LessonView | null, b: LessonView | null): boolean =>
  a === b ||
  (a !== null && b !== null && a.step === b.step && a.hint === b.hint && a.now === b.now && a.note === b.note && a.side === b.side && a.device === b.device && a.targetMs === b.targetMs);

export function useGuidedLap(deps: GuidedLapDeps) {
  const d = useRef(deps);
  d.current = deps;
  const { session, trackId, assetsReady, phase, paused, onSelectTrack, othersWaiting } = deps;
  const run = useRef<Run | null>(null);
  const [view, setView] = useState<LessonView | null>(null);
  const [result, setResult] = useState<LessonResult | null>(null);
  /** The offer stands in the setup's place: what they had asked for */
  const [offer, setOffer] = useState<{ race: boolean } | null>(null);

  const canBorrow = onSelectTrack !== undefined;
  /** Where the lesson would be taught from here (null: nowhere) */
  const place = teachesOn(trackId) ? trackId : canBorrow ? borrowedCircuit() : null;

  const courseHere = (): LessonCourse | null => {
    const { session, track } = d.current;
    if (!session) return null;
    return lessonCourse(track, session.car.brakingGuide, track.spawnGrid[0]?.s ?? 0, (turn) => cornerRunUpPoint(track, turn).s);
  };
  const deviceNow = (): LessonDevice =>
    lessonDevice(d.current.session?.getTelemetry().drivingInput, d.current.settingsRef.current.device, d.current.touchVisible);

  const show = useCallback(() => {
    const r = run.current;
    let next: LessonView | null = null;
    if (r?.course) {
      const { step, hint, now, note } = r.state;
      const device = deviceNow();
      next = { step, hint, now, note, side: r.course.corner.side, device, targetMs: lessonTargetMs(r.aiMs, d.current.settingsRef.current.assistPreset, device) };
    }
    setView((prev) => (sameView(prev, next) ? prev : next));
  }, []);

  /** The lesson is over, whatever ended it: the player's own rules are back */
  const end = useCallback(() => {
    if (!run.current) return;
    run.current = null;
    d.current.applyRules(false);
    show();
  }, [show]);

  const send = useCallback(
    (event: LessonEvent) => {
      const r = run.current;
      if (!r?.course) return;
      const before = r.state;
      r.state = lessonNext(before, event, r.course);
      if (r.state.step === "done" && r.state.result) {
        const { timeMs, valid } = r.state.result;
        const targetMs = lessonTargetMs(r.aiMs, d.current.settingsRef.current.assistPreset, deviceNow());
        const { race } = r;
        end();
        setResult({ timeMs, valid, targetMs, race, own: borrowed?.trackId === d.current.trackId ? borrowed.own : null });
        return;
      }
      show();
      // (it comes back here as the run it starts: `onRunReset`)
      if (r.state.putBacks !== before.putBacks && !lessonOver(r.state)) d.current.session?.practiseCorner(r.course.corner.turn);
    },
    [end, show]
  );

  /**
   * Loads another circuit, remembered by nobody, and goes on from there; `lent`: what is borrowed once it is in. One that
   * won't load leaves everything as it was (the gate says so): nothing starts later on its own, and the player's own
   * circuit is still theirs to have back
   */
  const goTo = useCallback((next: NonNullable<typeof pending>, lent: typeof borrowed) => {
    const { onSelectTrack } = d.current;
    if (!onSelectTrack) return false;
    const was = borrowed;
    pending = next;
    borrowed = lent;
    void Promise.resolve(onSelectTrack(next.trackId, { remember: false })).then((landed) => {
      if (landed !== false || pending !== next) return;
      pending = null;
      borrowed = was;
    });
    return true;
  }, []);

  const begin = useCallback(
    (race: boolean) => {
      const { session, track, trackId, vehicle } = d.current;
      if (!session) return;
      const course = teachesOn(trackId) ? courseHere() : null;
      if (!course) {
        // Nothing to brake for here either: out on track, as a skip would
        const other = borrowed ? null : borrowedCircuit();
        if (other !== null && other !== trackId && goTo({ trackId: other, then: "lesson", race }, { trackId: other, own: trackId })) return;
        return d.current.startDriving(race);
      }
      // The road and its tyre first, as a race's are, then the car on the grid
      d.current.applyRules(true);
      d.current.startSession({ kind: "practice" });
      session.car.resetToStartGrid(false);
      run.current = { course, state: startLesson(), aiMs: aiLapMs(trackId, vehicle) ?? guideLapMs(track, session.car.brakingGuide), race, startedMs: performance.now(), lastMs: null };
      setResult(null);
      show();
    },
    [goTo, show]
  );

  /** From the offer or the menu. True when it left for another circuit: the screen it was asked from stays until that is in */
  const start = useCallback(
    (race: boolean): boolean => {
      const { trackId, whenCircuitReady } = d.current;
      if (!teachesOn(trackId)) {
        const other = borrowedCircuit();
        if (other !== null && goTo({ trackId: other, then: "lesson", race }, { trackId: other, own: trackId })) return true;
      }
      whenCircuitReady(() => begin(race));
      return false;
    },
    [begin, goTo]
  );

  /** Back to the player's own circuit, to drive or race there */
  const giveBack = useCallback(
    (then: "drive" | "race"): boolean => {
      const own = borrowed?.trackId === d.current.trackId ? borrowed.own : null;
      return own !== null && goTo({ trackId: own, then, race: then === "race" }, null);
    },
    [goTo]
  );

  /** Out of the lesson in one press, to what they had asked for: their circuit, their race, or simply on along the road */
  const skip = useCallback(() => {
    const r = run.current;
    if (!r) return;
    end();
    if (giveBack(r.race && racesOn(borrowed?.own ?? d.current.trackId) ? "race" : "drive")) return;
    if (r.race) d.current.startDriving(true);
  }, [end, giveBack]);

  /** A run started over (DriveSession's `onRunReset`) */
  const onRunReset = useCallback(
    (reason: RunResetReason) => {
      const r = run.current;
      if (!r) return;
      if (reason === "restart") send({ type: "run", to: "lap" });
      else if (reason === "teleport") send({ type: "run", to: "corner" });
      else if (reason === "car") {
        // Another car has other braking points: from the start, once its guide is there
        r.state = startLesson();
        r.course = null;
      } else end();
    },
    [end, send]
  );

  // The car, as it is driven
  useEffect(() => {
    if (!session) return;
    return session.subscribeTelemetry(() => {
      const r = run.current;
      if (!r) return;
      const nowMs = performance.now();
      const t = session.getTelemetry();
      const { driving, settingsRef, trackId, track, vehicle } = d.current;
      if (!driving || t.aiAutopilot) {
        r.lastMs = null;
        return;
      }
      if (!r.course) {
        r.course = courseHere();
        // (a car that brakes for nothing here: there is no lesson in it)
        if (!r.course) return end();
        r.aiMs = aiLapMs(trackId, vehicle) ?? guideLapMs(track, session.car.brakingGuide);
      }
      const dtS = r.lastMs === null ? 0 : Math.min(MAX_TICK_S, (nowMs - r.lastMs) / 1000);
      r.lastMs = nowMs;
      const settings = settingsRef.current;
      const device = deviceNow();
      // On touch the telemetry's pedals have the auto throttle's and the auto brakes' in them: the pads' own are the driver's
      const touch = device === "touch" && touchInput.active;
      send({
        type: "tick",
        dtS,
        s: t.trackDistanceM,
        speedMs: t.speedMs,
        throttle: touch ? Math.max(touchInput.throttle, touchInput.throttleBtn ? 1 : 0) : t.throttle,
        brake: touch ? Math.max(touchInput.brake, touchInput.brakeBtn ? 1 : 0) : t.brake,
        steer: t.steerInput ?? 0,
        onRoad: !t.offTrack,
        headingErrorRad: t.headingErrorRad,
        red: t.brakingUrgency >= WARNING_THRESHOLDS[settings.racingLineStyle.warning].redAt,
        runUp: (leadInShown.get() ?? 0) > 0,
        aids: lessonAids(device, settings.touch),
      });
    });
  }, [session, send, end]);

  useEffect(
    () => session?.onLapCompleted((lap) => send({ type: "lap", timeMs: lap.lapTimeMs, valid: lap.valid && !lap.autopilot })),
    [session, send]
  );

  // The MFD's button is the lesson's while it runs: one press skips, on the keyboard, a pad or a rim, before the MFD hears it
  const active = view !== null;
  useEffect(() => {
    if (!active) return;
    const onPress = (e: Event) => {
      const r = run.current;
      if (!r || !d.current.driving) return;
      if (e.type === HUD_TOGGLE_EVENT.mfd && !lessonControls(deviceNow(), d.current.settingsRef.current, 1).skipOnToggle) return;
      e.stopImmediatePropagation();
      if (performance.now() - r.startedMs >= SKIP_AFTER_MS) skip();
    };
    const events = [HUD_TOGGLE_EVENT.mfdPage, HUD_TOGGLE_EVENT.mfd];
    for (const type of events) window.addEventListener(type, onPress, { capture: true });
    return () => {
      for (const type of events) window.removeEventListener(type, onPress, { capture: true });
    };
  }, [active, skip]);

  // The result holds the drive under it, as the pause menu does; in a headset the drive goes on
  const held = useRef(false);
  const showsResult = result !== null && !deps.vr;
  useEffect(() => {
    if (!showsResult) {
      held.current = false;
      return;
    }
    if (paused) held.current = true;
    // Driven on from somewhere else (a wheel's pause button): the result has gone
    else if (held.current) setResult(null);
    else session?.togglePause();
  }, [showsResult, paused, session]);

  // The headset's line of it goes by itself
  useEffect(() => {
    if (result === null || showsResult) return;
    const timer = window.setTimeout(() => setResult(null), VR_RESULT_MS);
    return () => window.clearTimeout(timer);
  }, [result, showsResult]);

  // The drive was left, or the offer's screen: nothing of the lesson outlives it
  useEffect(() => {
    if (phase !== "driving") {
      end();
      setResult(null);
    }
    if (phase !== "wizard") setOffer(null);
    // On the title menu: the player's own circuit back
    if (phase === "title" && !pending && borrowed?.trackId === trackId) {
      const lent = borrowed;
      borrowed = null;
      // (one that won't load is still theirs, the next time they are here)
      void Promise.resolve(d.current.onSelectTrack?.(lent.own, { remember: false })).then((landed) => {
        if (landed === false && !borrowed && !pending) borrowed = lent;
      });
    }
  }, [phase, trackId, end]);

  // The circuit asked for is in
  useEffect(() => {
    if (!assetsReady) return;
    // (another circuit picked meanwhile is the player's own choice: nothing to give back)
    if (borrowed && borrowed.trackId !== trackId) borrowed = null;
    if (!pending) return;
    const asked = pending;
    pending = null;
    if (asked.trackId !== trackId) return;
    d.current.leaveLoading();
    if (asked.then === "lesson") begin(asked.race);
    else d.current.startDriving(asked.then === "race");
  }, [assetsReady, trackId, begin]);

  return {
    offer: offer !== null ? { circuit: place !== trackId ? place : null } : null,
    /** After the first-run setup: true once the offer stands in for the drive asked for */
    offerAfterSetup: (race: boolean): boolean => {
      if (othersWaiting || place === null) return false;
      setOffer({ race });
      return true;
    },
    takeOffer: () => {
      // (its circuit is on its way: the offer stays up until it is in)
      if (!offer || pending) return;
      // (the setup ends here for the load report too: `?perf=1`)
      noteLoadMilestone("wizardFinished");
      if (!start(offer.race)) setOffer(null);
    },
    skipOffer: () => {
      if (!offer || pending) return;
      noteLoadMilestone("wizardFinished");
      setOffer(null);
      deps.whenCircuitReady(() => deps.startDriving(offer.race));
    },
    /** From the main menu; undefined where it can't be taught, or others wait */
    startFromMenu: othersWaiting || place === null ? undefined : () => void start(false),
    view,
    skip,
    onRunReset,
    result: showsResult ? result : null,
    /** The headset's result, on its line */
    vrResult: deps.vr ? result : null,
    closeResult: () => setResult(null),
    /** Against the AI, on the player's own circuit where it has races */
    race: () => {
      if (borrowed && racesOn(borrowed.own) && giveBack("race")) return;
      setResult(null);
      deps.startDriving(true);
    },
    giveBack,
  };
}

export type GuidedLap = ReturnType<typeof useGuidedLap>;
