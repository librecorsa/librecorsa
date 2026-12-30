"use client";

/**
 * The hill climb weekend's side of the simulator (LibreCorsaSimulator.tsx): its save, its screen, and its runs driven.
 *
 * - A run is a practice drive under the weekend's own rules (`DriveSession.startSoloRun`): the marshal's lights, the
 *   session's weather and rubber over the player's settings, the entry's car (`remember: false`: the player's own comes
 *   back afterwards), no restart. Being an ordinary practice lap, a clean one also counts as a personal best and goes to
 *   the lap boards by itself.
 * - The run is recorded as the car crosses the finish line, at a jumped start, or when the car is out. From the green
 *   light on it is used up: walking away from it, or closing the page, is a run without a time.
 * - The weekend is held on its own hill. Another circuit loaded, that hill loads first; the simulator remounts for it, so
 *   what must outlive that is kept at module level.
 * - The rivals' times come from the hill as it is loaded (hill-context.ts), so the weekend only moves on there.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { motionMode } from "@/components/ui/motion";
import { accountActions } from "@/lib/account/account-store";
import { carById, CARS, type CarId } from "@/lib/cars/car-registry";
import { carPhysics } from "@/lib/cars/f1-mod-physics";
import type { DriveSession, SessionRace } from "@/lib/drive-session";
import type { DriverMood } from "@/lib/render/standing-driver";
import { batchCars, type HillBatchId } from "@/lib/hillclimb/batches";
import { roadOf, type HillSessionId } from "@/lib/hillclimb/forecast";
import { hillPaceOf, type VenuePace } from "@/lib/hillclimb/hill-context";
import type { HillFilmSource } from "@/lib/hillclimb/hill-film";
import { hillQueueShown, queueFits } from "@/lib/hillclimb/hill-queue";
import { EMPTY_HILL_SAVE, freshHillSave, loadHillSave, storeHillSave, withoutWeekend, withWeekend, type HillSave } from "@/lib/hillclimb/hill-save";
import { runClockMs } from "@/lib/hillclimb/hill-solver";
import { runMs, type HillRun } from "@/lib/hillclimb/pace";
import { hillDrivers } from "@/lib/hillclimb/rivals";
import { airRunOf, runCard, shootoutSoFar, targetOf, type HillAirRun, type HillRunCard, type HillTarget } from "@/lib/hillclimb/run-card";
import { isFestival } from "@/lib/hillclimb/venue";
import {
  beginRun,
  cancelRun,
  closeBatch,
  driveOf,
  newWeekend,
  nextSession,
  PLAYER_ID,
  playerTurn,
  qualifying,
  recordRun,
  runningOrder,
  settleLive,
  skyOver,
  startSaturday,
  startSunday,
  takeMulligan,
  type HillContext,
  type HillDrive,
  type HillFormat,
  type HillRow,
  type HillSettings,
  type HillWeekend,
} from "@/lib/hillclimb/weekend";
import type { SurfaceGripPresetId } from "@/lib/sim/track-evolution";
import type { LapSummaryData } from "@/lib/sim/lap-types";
import { lapPhysicsVersion } from "@/lib/sim/lap-types";
import { loadPlayerLines, type PlayerLines } from "@/lib/sim/player-lines";
import { soloLightsShown } from "@/lib/sim/solo-run";
import { useBestLapSummaries } from "@/lib/sim/use-best-laps";
import type { TimeOfDayId, WeatherPresetId } from "@/lib/sim/weather";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import type { ShowContext } from "@/lib/show/show-context";
import { SHOW_CUE_MARKERS } from "@/lib/audio/music-catalog";
import { TURN_METADATA, type BuiltTrackData } from "@/lib/track-data";
import { carCardOf } from "@/components/career/useCareerDrive";
import { cornerLabel } from "@/components/hud/hud-format";
import type { TireCompound } from "@/types/f1";

/** What is being driven for the weekend */
interface HillDriveState {
  weekendId: string;
  entry: number;
  session: HillSessionId;
  /** The weekend as the run began, its rivals' times known */
  before: HillWeekend;
  target: HillTarget | null;
  /** The green light has been shown: the run is used */
  away: boolean;
  recorded: boolean;
}

let hillDrive: HillDriveState | null = null;
/** The weekend's screen opens again on the title menu after a remount */
let hillScreenResume = false;
/** The player's own car while an entry's stands in the paddock or on the hill: given back as the weekend's screen closes */
let ownCar: CarId | null = null;

/** A run's course for the HUD: the hill line with its gates, and the clock of the time to beat along it */
export interface HillRunView {
  session: HillSessionId;
  batch: HillBatchId;
  /** 1-based run of the day, and of how many */
  run: number;
  runs: number;
  target: HillTarget | null;
  finishS: number;
  gates: readonly [number, number];
  /** The corner or bridge at each gate, where the hill has a name for it */
  gateNames: readonly [string | null, string | null];
  /** The road's height (m) at even steps from the start line to the finish: the hill as the strip draws it */
  heights: readonly number[];
  /** The time to beat's clock (ms) as it passed `s`; null without a time, or off the course */
  targetAt(s: number): number | null;
  /** The place `ms` is good for at a gate, among those who have run; null: nobody has, or it is practice */
  placeAt(gate: 0 | 1, ms: number): number | null;
}

/** The finish card, and whether the car has stopped (its buttons come then) */
export interface HillCardView extends HillRunCard {
  stopped: boolean;
}

export interface HillClimbDeps {
  session: DriveSession | null;
  trackId: string;
  track: BuiltTrackData;
  /** The player is in the car (not on the title menu, not behind the loading screen) */
  onTrack: boolean;
  /** A replay is on the screen */
  replaying: boolean;
  settingsRef: React.RefObject<PlayerSettings>;
  carIdRef: React.RefObject<CarId>;
  changeCar: (car: CarId, opts?: { remember?: boolean }) => void;
  startSession: (race: SessionRace) => void;
  leaveSession: () => void;
  onSelectTrack?: (id: string, opts?: { remember?: boolean }) => void | Promise<void>;
  whenCircuitReady: (run: () => void) => void;
  /** The weekend's sky and road over the paddock while its screen is open (null: the player's own again) */
  dressVenue: (c: { weather: WeatherPresetId; timeOfDay: TimeOfDayId; rubber: SurfaceGripPresetId } | null) => void;
  /** The run's road, and the tyre for it: the player's pick, or null for the one the road asks for */
  applyConditions: (c: { weather: WeatherPresetId; timeOfDay: TimeOfDayId; rubber: SurfaceGripPresetId }, tyre: TireCompound | null) => void;
}

/** A rival's turn on Sunday, as it is filmed */
export interface HillFilmTurn extends HillAirRun {
  id: string;
  code: string;
  color: string;
  car: CarId;
}

/** The weekend and entry whose shootout intro has played */
let introFor = "";
/** The runs that have queued at the start, by weekend and entry: once each, not again for a run taken back */
const queued = new Set<string>();
const queueKey = (w: HillWeekend, i: number) => `${w.id}:${i}`;
/** The car's line is come to from the middle of the road, where it stands to start, over this far (m) */
const OFF_THE_LINE_M = 45;

const noQueue = () => null;

/** What Sunday's short intro tells: the batch, the car and the time to beat */
function shootoutShow(w: HillWeekend, plan: HillDrive, target: HillTarget | null): ShowContext {
  const entry = w.entries.find((e) => e.car === plan.car)!;
  return {
    seriesId: "",
    roundIndex: 0,
    rounds: 0,
    laps: 0,
    pitStops: 0,
    qualifyingMin: 0,
    drivers: {},
    standings: [],
    weather: plan.weather,
    timeOfDay: plan.timeOfDay,
    test: carCardOf(plan.car, target?.ms ?? null),
    event: { id: "hillShootout", batch: entry.batch, festival: isFestival(w.trackId) },
  };
}

export interface HillStart {
  trackId: string;
  format: HillFormat;
  settings: HillSettings;
  picks: readonly { car: CarId; batch: HillBatchId }[];
}

const newSeed = (): number => crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;

const NO_SPLITS: HillRun["splits"] = [null, null];

/** The steps the strip draws the hill in */
const HILL_STEPS = 48;
/** A corner's name stands for a gate this far past it at most, its way out, or short of it (m) */
const GATE_PAST_M = 120;
const GATE_BEFORE_M = 60;
function gateName(s: number): string | null {
  let near: { name: string; m: number } | null = null;
  for (const t of TURN_METADATA) {
    const m = Math.abs(t.sApprox - s);
    const name: string | null | undefined = t.sApprox - s <= GATE_BEFORE_M && s - t.sApprox <= GATE_PAST_M && (!near || m < near.m) ? cornerLabel(t.number, t.name)?.name : null;
    if (name) near = { name, m };
  }
  return near?.name ?? null;
}

const gateNamesOf = (gates: readonly [number, number]): [string | null, string | null] => [gateName(gates[0]), gateName(gates[1])];

/** A run that got to the finish line, as the game's clock and its judges saw it */
function runOf(lap: LapSummaryData): HillRun {
  const [a, b] = lap.sectorTimesMs;
  const splits: HillRun["splits"] = a > 0 && b > 0 ? [Math.round(a), Math.round(a + b)] : NO_SPLITS;
  const clean = lap.valid && !lap.autopilot && !lap.wallContact;
  const status = clean ? "clean" : lap.wallContact ? "wall" : lap.rewound ? "rewind" : "invalid";
  return { status, ms: Math.round(lap.lapTimeMs), splits };
}

export function useHillClimbWeekend(d: HillClimbDeps) {
  const [save, setSave] = useState<HillSave>(EMPTY_HILL_SAVE);
  const saveRef = useRef(save);
  saveRef.current = save;
  const [open, setOpen] = useState(hillScreenResume);
  const [driving, setDriving] = useState(false);
  const [view, setView] = useState<HillRunView | null>(null);
  const [card, setCard] = useState<HillCardView | null>(null);
  /** The car the run under way queues behind, and the entry it is for */
  const [ahead, setAhead] = useState<{ id: string; entry: number } | null>(null);
  const afterQueue = useRef<(() => void) | null>(null);
  /** The run left before its finish was settled as one without a time: the hub says so once */
  const [settled, setSettled] = useState(false);
  /** The tyre picked for the next run; null: the one its road asks for */
  const [tyre, setTyre] = useState<TireCompound | null>(null);
  const tyreRef = useRef(tyre);
  tyreRef.current = tyre;

  useEffect(() => {
    // (the simulator mounted again with a run under way: its session is gone, the run is settled below)
    hillDrive = null;
    // (and it opened on the player's own car again)
    ownCar = null;
    setSave(loadHillSave());
  }, []);

  const weekend = save.weekend;
  /** The weekend's hill is the circuit that is loaded */
  const atVenue = weekend !== null && weekend.trackId === d.trackId && Boolean(d.track.pointToPoint);

  // The players' lines of this hill, which its times are worked out on: known (or known not to be there) first
  const [lines, setLines] = useState<{ track: BuiltTrackData; lines: PlayerLines | null } | null>(null);
  const wanted = atVenue && (open || driving);
  useEffect(() => {
    if (!wanted || lines?.track === d.track) return;
    let on = true;
    void loadPlayerLines(d.track).then((found) => on && setLines({ track: d.track, lines: found }));
    return () => {
      on = false;
    };
  }, [wanted, d.track, lines]);
  const pace = useMemo<VenuePace | null>(
    () => (atVenue && lines?.track === d.track ? hillPaceOf(d.track, d.trackId, lines.lines) : null),
    [atVenue, lines, d.track, d.trackId]
  );

  const gateNames = useMemo(() => (pace?.course.sectors ? gateNamesOf(pace.course.sectors) : ([null, null] as [string | null, string | null])), [pace]);

  // The player's own bests up this hill in the dry, in the cars as they drive now
  const bests = useBestLapSummaries();
  const recordMs = useCallback(
    (car: CarId): number | null => {
      const vehicle = carPhysics(car);
      const mod = carById(car).mod ? car : undefined;
      const mine = bests.filter((b) => b.trackId === d.trackId && b.vehicle === vehicle && b.modCar === mod && !b.wet && b.physicsVersion === lapPhysicsVersion(vehicle, d.trackId));
      return mine.length ? Math.min(...mine.map((b) => b.lapTimeMs)) : null;
    },
    [bests, d.trackId]
  );

  const ctx = useMemo<HillContext | null>(() => (pace ? { pace, recordMs, cars: (b) => batchCars(b), now: () => Date.now() } : null), [pace, recordMs]);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const paceRef = useRef(pace);
  paceRef.current = pace;

  const commit = useCallback((next: HillSave) => {
    const kept = storeHillSave(next);
    saveRef.current = kept;
    setSave(kept);
    accountActions.pushSoon();
  }, []);
  const commitWeekend = useCallback((w: HillWeekend) => commit(withWeekend(saveRef.current, w)), [commit]);

  // A run cut short with the page (or a lost device context): used, without a time
  useEffect(() => {
    if (!ctx || !weekend?.live || hillDrive) return;
    commitWeekend(settleLive(weekend, ctx));
    setSettled(true);
  }, [ctx, weekend, commitWeekend]);

  /** One step of the weekend, on its own hill */
  const step = useCallback(
    (fn: (w: HillWeekend, ctx: HillContext) => HillWeekend) => {
      const w = saveRef.current.weekend;
      const c = ctxRef.current;
      if (!w || !c || hillDrive) return;
      setSettled(false);
      const next = fn(w, c);
      if (next !== w) commitWeekend(next);
    },
    [commitWeekend]
  );

  const openScreen = useCallback(() => {
    hillScreenResume = true;
    // (another tab may have gone on with it)
    if (!hillDrive) setSave(freshHillSave(saveRef.current));
    setOpen(true);
  }, []);
  /** An entry's car in place of the player's own (loading takes a moment: the hub asks for it ahead of the run) */
  const lendCar = useCallback(
    (car: CarId) => {
      if (!CARS.some((x) => x.id === car)) return;
      ownCar ??= d.carIdRef.current;
      if (car !== d.carIdRef.current) d.changeCar(car, { remember: false });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d.changeCar]
  );
  const returnCar = useCallback(() => {
    const own = ownCar;
    ownCar = null;
    if (own && own !== d.carIdRef.current) d.changeCar(own, { remember: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.changeCar]);
  const closeScreen = useCallback(() => {
    hillScreenResume = false;
    setSettled(false);
    setOpen(false);
    returnCar();
  }, [returnCar]);

  // The hill itself behind the paddock, from the air
  const session = d.session;
  const aerial = open && atVenue && !driving;
  useEffect(() => {
    if (!aerial) return;
    session?.setMenuAerial(true);
    return () => session?.setMenuAerial(false);
  }, [session, aerial]);

  // ... under the day's own sky: grey on a wet Friday, gold on Sunday evening
  const [entry, setEntry] = useState(0);
  const sky = aerial && weekend && weekend.entries[entry] ? skyOver(weekend, entry) : null;
  const skyKey = sky ? `${sky.weather}|${sky.timeOfDay}|${sky.rubber}` : null;
  useEffect(() => {
    if (!skyKey) return;
    d.dressVenue(sky);
    return () => {
      // (gone to the start: that road is the run's own by now)
      if (!hillDrive) d.dressVenue(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skyKey]);

  /** The loudspeakers and the crowd over the weekend's screens */
  const cue = useCallback((what: "chime" | "cheer" | "hush", level?: number) => d.session?.hillCue(what, level), [d.session]);

  /** Films a rival's run in place of the view from the air, or ends the film; false where there is none to come */
  const filmOf = useCallback(
    (turn: HillFilmTurn): HillFilmSource | null => {
      const p = paceRef.current;
      const w = saveRef.current.weekend;
      if (!p?.course.sectors || !w || motionMode() !== "full") return null;
      const physics = carPhysics(turn.car);
      const road = d.track.pointToPoint!;
      const L = d.track.totalLengthM;
      const line = p.offsetAt(physics);
      return {
        car: { id: turn.id, code: turn.code, color: turn.color, car: turn.car, physics },
        ms: runMs(turn.run),
        splits: turn.run.splits,
        plan: p.plan(physics, roadOf(w.forecast.final)),
        finishS: road.finishS,
        endS: road.endS,
        runUpM: p.course.runUpM,
        gates: p.course.sectors,
        offsetM: (s) => line(s) * Math.min(1, Math.max(0, ((s > L / 2 ? s - L : s) + p.course.runUpM) / OFF_THE_LINE_M)),
        applause: turn.applause,
        whole: turn.whole,
        lead: turn.lead,
      };
    },
    [d.track]
  );
  const film = useCallback(
    (turn: HillFilmTurn | null): boolean => {
      const source = turn && filmOf(turn);
      session?.setHillFilm(source);
      return Boolean(session && source);
    },
    [session, filmOf]
  );
  /**
   * The player's car and driver by the finish, taking the shootout as `mood` says, in place of a film; null: no longer.
   * False with reduced motion, where they aren't shown. The spot comes up once the car that ran is loaded
   */
  const spot = useCallback(
    (mood: DriverMood | null, car: CarId): boolean => {
      const on = mood !== null && session !== null && motionMode() === "full";
      if (on) session.setHillFilm(null);
      session?.setLeaderSpot(on ? mood : null, car);
      if (on && (mood === "holds" || mood === "wins")) session.hillCue("cheer", mood === "wins" ? 1 : 0.7);
      return on;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session]
  );
  /**
   * The car the entry's shootout run queues behind at the start: the one before it in the order, its run not seen yet.
   * Null where there is no queue: the first car up, a hill without the road for it, reduced motion, or one queued already
   */
  const aheadOf = useCallback(
    (w: HillWeekend, i: number): HillRow | null => {
      const e = w.entries[i];
      const road = d.track.pointToPoint;
      const p = paceRef.current;
      if (!session || !e || !road || !p?.course.sectors || nextSession(w, i) !== "final" || queued.has(queueKey(w, i)) || motionMode() !== "full") return null;
      if (!queueFits({ startS: road.startS, lengthM: d.track.totalLengthM, runUpM: p.course.runUpM })) return null;
      const turn = playerTurn(w, e.batch);
      const row = turn > 0 ? runningOrder(w, e.batch)[turn - 1] : null;
      return row?.car ? row : null;
    },
    [session, d.track]
  );
  const queueSeen = useCallback((w: HillWeekend, i: number) => queued.has(queueKey(w, i)), []);
  const readyFilms = useCallback(
    (turns: readonly Pick<HillFilmTurn, "id" | "code" | "color" | "car">[]) => {
      if (motionMode() === "full") session?.readyHillFilm(turns.map((t) => ({ ...t, physics: carPhysics(t.car) })));
    },
    [session]
  );

  /** Loads the hill, the screen open again once it is up */
  const goToVenue = useCallback(
    (trackId: string) => {
      if (trackId === d.trackId || !d.onSelectTrack) return;
      hillScreenResume = true;
      void d.onSelectTrack(trackId, { remember: false });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d.trackId, d.onSelectTrack]
  );

  const startWeekend = useCallback(
    (o: HillStart) => {
      const seed = newSeed();
      const w = newWeekend({
        id: `${Date.now().toString(36)}-${seed.toString(36)}`,
        seed,
        trackId: o.trackId,
        format: o.format,
        settings: o.settings,
        playerCode: d.settingsRef.current.profile.code,
        picks: o.picks.map((p) => ({ ...p, physics: carPhysics(p.car) })),
        now: Date.now(),
      });
      commit(withWeekend(withoutWeekend(saveRef.current), w));
      goToVenue(o.trackId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commit, goToVenue]
  );

  /** Put away: finished and seen, or given up */
  const endWeekend = useCallback(() => commit(withoutWeekend(saveRef.current)), [commit]);

  /** The run under way is over, however it ended */
  const finishRun = useCallback(
    (run: HillRun) => {
      const cur = hillDrive;
      const w = saveRef.current.weekend;
      const c = ctxRef.current;
      if (!cur || cur.recorded || !w || !c || w.id !== cur.weekendId) return;
      cur.recorded = true;
      const after = recordRun(w, cur.entry, run, c);
      commitWeekend(after);
      setCard({ ...runCard(cur.before, after, cur.entry, cur.session, run, cur.target), stopped: false });
    },
    [commitWeekend]
  );
  const stopCard = useCallback(() => setCard((prev) => (prev ? { ...prev, stopped: true } : prev)), []);

  // The finish line: the lap the session's clock has just completed
  useEffect(() => {
    const session = d.session;
    if (!session) return;
    return session.onLapCompleted((lap) => {
      if (hillDrive && lap.lapTimeMs > 0) finishRun(runOf(lap));
    });
  }, [d.session, finishRun]);

  // The green light: from here on the run is used
  useEffect(
    () =>
      soloLightsShown.subscribe(() => {
        const cur = hillDrive;
        const w = saveRef.current.weekend;
        if (!cur || cur.away || soloLightsShown.get() !== 0) return;
        cur.away = true;
        if (w?.id === cur.weekendId && cur.session !== "practice") commitWeekend({ ...w, live: { entry: cur.entry, session: cur.session } });
      }),
    [commitWeekend]
  );

  /** Entry `i` to the start line for its next run, on the hill now loaded */
  const drive = useCallback(
    (i: number) => {
      const session = d.session;
      const w = saveRef.current.weekend;
      const c = ctxRef.current;
      const course = paceRef.current?.course;
      const plan = w ? driveOf(w, i) : null;
      if (!session || !w || !c || !course || !plan || !CARS.some((x) => x.id === plan.car)) return;
      const begun = beginRun(w, i, c);
      const before = cancelRun(begun, c);
      commitWeekend(before);
      // The car ahead goes off in front of the player: until it is home nothing here knows its time
      const batch = w.entries[i].batch;
      const row = plan.session === "final" ? aheadOf(before, i) : null;
      const driver = row && hillDrivers(before.seed, before.playerCode).get(row.id);
      const air = row && airRunOf(before, batch, row.id);
      const queueFilm = row?.car && driver && air ? filmOf({ id: row.id, code: driver.code, color: driver.color, car: row.car, ...air }) : null;
      if (queueFilm) queued.add(queueKey(before, i));
      setAhead(queueFilm ? { id: row!.id, entry: i } : null);
      const target = targetOf(before, i, plan.session, c.recordMs(plan.car), queueFilm ? 1 : 0);
      hillDrive = { weekendId: w.id, entry: i, session: plan.session, before, target, away: false, recorded: false };
      hillScreenResume = false;
      setOpen(false);
      setCard(null);
      setSettled(false);
      d.startSession({ kind: "practice" });
      lendCar(plan.car);
      session.setRaceOverride(null);
      d.applyConditions(plan, tyreRef.current);
      // The shootout's intro: once a day per entry, not again for a run taken back
      session.preRaceShow.arm(plan.session === "final" && introFor !== `${w.id}:${i}` ? shootoutShow(w, plan, target) : null, SHOW_CUE_MARKERS);
      if (plan.session === "final") introFor = `${w.id}:${i}`;
      session.startSoloRun({
        damage: plan.damage,
        ghost: plan.ghosts,
        flashback: plan.flashbacks,
        ahead: queueFilm,
        onJump: () => finishRun({ status: "jump", ms: null, splits: NO_SPLITS }),
        onOut: () => {
          finishRun({ status: "dnf", ms: null, splits: NO_SPLITS });
          stopCard();
        },
        onRoadEnd: () => {
          // (stopped past the line without a time: the clock never took the run)
          finishRun({ status: "invalid", ms: null, splits: NO_SPLITS });
          stopCard();
        },
      });
      const p = d.track.pointToPoint!;
      const gates = course.sectors ?? ([p.finishS / 3, (2 * p.finishS) / 3] as const);
      const viewOf = (target: HillTarget | null, unseen: number): HillRunView => {
        const rivals = plan.session === "practice" ? [] : plan.session === "final" ? shootoutSoFar(before, i, unseen) : qualifying(before, batch).filter((r) => r.id !== PLAYER_ID);
        const run = target ? c.pace.plan(target.physics, roadOf(w.forecast[plan.session])) : null;
        return {
          session: plan.session,
          batch,
          run: plan.session === "quali2" ? 2 : 1,
          runs: plan.session === "quali1" || plan.session === "quali2" ? 2 : 1,
          target,
          finishS: p.finishS,
          gates,
          gateNames: gateNamesOf(gates),
          heights: Array.from({ length: HILL_STEPS + 1 }, (_, k) => d.track.getSampleAtDistance((p.finishS * k) / HILL_STEPS).position.y),
          placeAt: (gate, ms) => {
            const there = rivals.map((r) => (r.ms === null ? null : (r.run?.splits[gate] ?? null))).filter((x): x is number => x !== null);
            return there.length ? 1 + there.filter((x) => x < ms).length : null;
          },
          targetAt: (s) => (target && run ? runClockMs(course, run, target.ms, target.splits, s) : null),
        };
      };
      setView(viewOf(target, queueFilm ? 1 : 0));
      // The car ahead is home, or the player went past it: its time is on the board
      afterQueue.current = queueFilm
        ? () => {
            const now = targetOf(before, i, plan.session, c.recordMs(plan.car));
            if (hillDrive) hillDrive.target = now;
            setView(viewOf(now, 0));
          }
        : null;
      setDriving(true);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d.session, d.track, d.startSession, lendCar, commitWeekend, finishRun, stopCard, aheadOf, filmOf]
  );
  const queuePhase = useSyncExternalStore(hillQueueShown.subscribe, hillQueueShown.get, noQueue);
  const aheadHome = driving && (queuePhase === null || queuePhase === "up");
  useEffect(() => {
    if (!aheadHome) return;
    afterQueue.current?.();
    afterQueue.current = null;
  }, [aheadHome]);
  const skipQueue = useCallback(() => d.session?.skipSoloQueue(), [d.session]);
  const goToStart = useCallback((i: number) => d.whenCircuitReady(() => drive(i)), [d.whenCircuitReady, drive]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The drive is the player's own again. A run past its green light and not at the finish has no time */
  const endDrive = useCallback(() => {
    const cur = hillDrive;
    if (!cur) return;
    if (cur.away && !cur.recorded) finishRun({ status: "quit", ms: null, splits: NO_SPLITS });
    hillDrive = null;
    afterQueue.current = null;
    setDriving(false);
    setCard(null);
    setView(null);
    setAhead(null);
    // The next road may ask for another tyre
    setTyre(null);
    d.session?.preRaceShow.arm(null);
    d.session?.endSoloRun();
  }, [finishRun, d.session]);

  /** The run just driven, from its start, on the circuit's TV cameras; the player's own view is back as it closes */
  const watchedRun = useRef(false);
  const watchRun = useCallback(() => {
    if (!d.session?.openReplay({ fromStart: true, play: true })) return;
    watchedRun.current = true;
    d.session.setCameraOverride("tv_side");
  }, [d.session]);
  const wasReplaying = useRef(false);
  useEffect(() => {
    if (wasReplaying.current && !d.replaying && watchedRun.current) {
      watchedRun.current = false;
      d.session?.setCameraOverride(null);
    }
    wasReplaying.current = d.replaying;
  }, [d.replaying, d.session]);

  /** Out of the car to the paddock */
  const backToPaddock = useCallback(() => {
    endDrive();
    d.leaveSession();
    d.session?.fitRecommendedTyre(true);
    openScreen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endDrive, openScreen, d.leaveSession, d.session]);

  // Out of the car some other way (a race online joined, a lost session): the run ends with it
  const onTrack = d.onTrack;
  useEffect(() => {
    if (!driving || onTrack) return;
    endDrive();
    returnCar();
  }, [driving, onTrack, endDrive, returnCar]);

  /** The day's next run straight from the finish; with none left, the same one again for a mulligan */
  const runAgain = useCallback(() => {
    const cur = hillDrive;
    const w = saveRef.current.weekend;
    const c = ctxRef.current;
    if (!cur?.recorded || !w || !c) return;
    if (!nextSession(w, cur.entry)) {
      const back = takeMulligan(w, cur.entry, c);
      if (back === w) return;
      commitWeekend(back);
    }
    drive(cur.entry);
  }, [commitWeekend, drive]);

  /** Whether the hub's entry can go to the start: something left to run today, in a car this copy of the game has */
  const missingCar = useCallback((i: number): boolean => {
    const e = saveRef.current.weekend?.entries[i];
    return !!e && !CARS.some((c) => c.id === e.car);
  }, []);

  return {
    save,
    weekend,
    open,
    openScreen,
    closeScreen,
    /** The weekend's hill is loaded, and its times are known: it can go on */
    atVenue,
    ready: ctx !== null,
    pace,
    /** The corners at the loaded hill's two gates, where they have a name */
    gateNames,
    recordMs,
    goToVenue,
    startWeekend,
    endWeekend,
    toSaturday: useCallback(() => step(startSaturday), [step]),
    toSunday: useCallback(() => step(startSunday), [step]),
    mulligan: useCallback((i: number) => step((w, c) => takeMulligan(w, i, c)), [step]),
    closeBatch: useCallback((i: number) => step((w, c) => closeBatch(w, i, c)), [step]),
    goToStart,
    /** The entry's car to the paddock, for its garage and its tyres */
    readyCar: useCallback((i: number) => {
      const e = saveRef.current.weekend?.entries[i];
      if (e) lendCar(e.car);
    }, [lendCar]),
    /** The entry the paddock is looking at: its next run's sky stands over the hill */
    setEntry,
    film,
    spot,
    cue,
    readyFilms,
    tyre,
    setTyre,
    missingCar,
    /** A run left before its finish has just been settled as one without a time */
    settled,
    /** A run of the weekend is being driven */
    driving,
    view,
    card,
    aheadOf,
    queueSeen,
    /** The car ahead in the queue at the start, and where the queue is; null once the player is on the line */
    queue: driving && ahead && queuePhase ? { ...ahead, phase: queuePhase } : null,
    skipQueue,
    backToPaddock,
    watchRun,
    runAgain,
    /** What a run straight from the finish card would be: another practice run, Saturday's second, or a mulligan's */
    again: card && weekend ? (card.session === "practice" ? "practice" : card.left > 0 ? "next" : weekend.mulligansLeft > 0 ? "mulligan" : null) : null,
  };
}

export type HillClimbWeekend = ReturnType<typeof useHillClimbWeekend>;
