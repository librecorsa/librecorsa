/**
 * Runs a free-roam map's speed traps and sprints for one drive: the player's car into the rules (rules.ts), what comes
 * of it to the HUD (live.ts), the kept bests (bests.ts), the game's notice sounds and the street map's marks. One object
 * the drive session makes, tells each frame where the car is, and disposes of. Other players' cars are not told to it.
 *
 * No three.js: what stands in the street is render/street-event-props.ts.
 */
import { playHudCue } from "@/lib/audio/hud-cues";
import { onBackOnRoad } from "@/lib/back-on-road";
import { setStreetMarkers, type StreetMarker } from "@/lib/street-markers";
import { sprintS, trapKmh, type StreetBests } from "./bests";
import type { StreetEvents } from "./data";
import { sprintLive, streetHud, type StreetNotice } from "./live";
import { StreetEventRules, type SprintRun, type StreetEvent, type StreetReading } from "./rules";

const MARKS = "street-events";
/** How long each notice stays (ms) */
const NOTICE_MS: Record<StreetNotice["kind"], number> = { trap: 4500, started: 3500, finished: 8000, ended: 3500 };

/** What the runtime reads of the car: V4's session (v4-session-adapter.ts) is one */
export interface StreetCar {
  readonly pose: { readonly pos: ArrayLike<number>; readonly vel?: ArrayLike<number> } | null;
  /** The simulation's clock at that pose (s) */
  readonly poseTimeS: number;
  readonly stats: { readonly spawns: number };
}

export class StreetEventsRuntime {
  /** The car at the last reading: how fast, and where (the speed displays by the road read it) */
  readonly car: StreetReading = { timeS: NaN, x: 0, z: 0, speedMs: 0, carId: "", placement: 0, autopilot: false };

  private readonly rules: StreetEventRules;
  private readonly marks: StreetMarker[];
  private key = 0;
  private noticeUntilMs = 0;
  private nowMs = 0;
  /** Times the car was put back on the road: from a metre or two off it, too near to tell from where it is alone */
  private putBack = 0;
  private readonly unhear = onBackOnRoad(() => void this.putBack++);

  constructor(readonly events: StreetEvents, private readonly bests: StreetBests) {
    this.rules = new StreetEventRules(events, (event) => this.on(event));
    this.marks = [
      ...events.traps.map((t): StreetMarker => ({ id: `trap:${t.id}`, kind: "trap", x: t.x, z: t.z })),
      ...events.sprints.map((s): StreetMarker => ({ id: `sprint:${s.id}`, kind: "sprint", x: s.start.x, z: s.start.z })),
    ];
    setStreetMarkers(MARKS, this.marks);
  }

  /** Each drawn frame; `v4` is null while the player is not driving (a replay, watching another car) */
  update(v4: StreetCar | null, carId: string, autopilot: boolean, nowMs: number): void {
    this.nowMs = nowMs;
    if (nowMs >= this.noticeUntilMs && streetHud.getState().notice) streetHud.set({ notice: null });
    const pose = v4?.pose;
    if (!v4 || !pose) return;
    const { car, rules } = this;
    car.timeS = v4.poseTimeS;
    car.x = pose.pos[0];
    car.z = pose.pos[2];
    car.speedMs = pose.vel ? Math.hypot(pose.vel[0], pose.vel[1], pose.vel[2]) : 0;
    car.carId = carId;
    car.placement = v4.stats.spawns + this.putBack;
    car.autopilot = autopilot;
    rules.update(car);
    const { run } = rules;
    if (!run) return;
    const turn = run.sprint.turns[run.turn];
    sprintLive.timeS = Math.max(0, rules.timeS - run.startedS);
    sprintLive.leftM = Math.max(0, run.sprint.lengthM - run.m);
    sprintLive.turnM = turn ? Math.max(0, turn.atM - run.m) : 0;
    sprintLive.turnDeg = turn ? turn.deg : null;
  }

  /** The player gives the sprint under way up (the quick menu) */
  giveUp(): void {
    this.rules.giveUp();
  }

  dispose(): void {
    this.unhear();
    setStreetMarkers(MARKS, []);
    streetHud.set({ sprint: null, notice: null });
  }

  private on(event: StreetEvent): void {
    switch (event.kind) {
      case "trap":
        return this.trap(event.trap.id, event.trap.name, event.speedKmh, event.carId, event.autopilot);
      case "started":
        return this.started(event.run);
      case "split":
        return this.split(event.run, event.index, event.timeS);
      case "finished":
        return this.finished(event.run, event.timeS);
      case "ended":
        this.over();
        return this.show({ kind: "ended", key: ++this.key, name: event.run.sprint.name, why: event.why });
    }
  }

  private trap(id: string, name: string, speedKmh: number, carId: string, autopilot: boolean): void {
    const bestKmh = this.bests.trap(id, carId);
    // What the autopilot drives is shown and never kept: a best is the player's own
    const newBest = !autopilot && this.bests.offerTrap(id, carId, speedKmh);
    this.show({ kind: "trap", key: ++this.key, name, kmh: trapKmh(speedKmh), bestKmh, newBest, autopilot });
    playHudCue(newBest ? "sector_pb" : "count_pip");
  }

  private started(run: SprintRun): void {
    const { sprint } = run;
    const best = this.bests.sprint(sprint.id, run.carId, sprint.lengthM);
    const key = ++this.key;
    streetHud.set({ sprint: { key, sprint, best, split: null } });
    this.show({ kind: "started", key, sprint, best });
    setStreetMarkers(MARKS, [...this.marks, { id: `finish:${sprint.id}`, kind: "finish", x: sprint.finish.x, z: sprint.finish.z }]);
    playHudCue("count_go");
  }

  private split(run: SprintRun, index: number, timeS: number): void {
    const { sprint } = streetHud.getState();
    if (!sprint) return;
    const best = sprint.best?.splits[index];
    const deltaS = best === undefined ? null : sprintS(timeS) - best;
    streetHud.set({ sprint: { ...sprint, split: { index, deltaS } } });
    if (deltaS !== null) playHudCue(deltaS < 0 ? "sector_pb" : "count_pip");
  }

  private finished(run: SprintRun, timeS: number): void {
    const { id, name, lengthM } = run.sprint;
    const bestS = this.bests.sprint(id, run.carId, lengthM)?.timeS ?? null;
    const newBest = !run.autopilot && this.bests.offerSprint(id, run.carId, lengthM, { timeS, splits: run.splits });
    this.over();
    this.show({ kind: "finished", key: ++this.key, name, timeS: sprintS(timeS), bestS, newBest, autopilot: run.autopilot });
    playHudCue(newBest ? "lap_pb" : "count_go");
  }

  /** No sprint runs any more: its panel and its finish's mark go */
  private over(): void {
    streetHud.set({ sprint: null });
    setStreetMarkers(MARKS, this.marks);
  }

  private show(notice: StreetNotice): void {
    this.noticeUntilMs = this.nowMs + NOTICE_MS[notice.kind];
    streetHud.set({ notice });
  }
}
