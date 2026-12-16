/**
 * An AI race on the V4 physics (`?sim=v4&v4field=1`): the game's field (`AiOpponentField`, its lights, timing,
 * standings, race control, results) run on the page with cars V4 drives (`V4FieldCar`), the player's car included
 * (`V4FieldPlayerCar`, V4's car 0). See v4-field-car.ts and v4-field-link.ts.
 *
 * Until V4 can run them, a V4 race has no AI pit stops and no race fuel (the TS field drives both on its own cars, which
 * here only follow V4's): `startRace` turns the race's off and says so once, and no AI car is sent in for damage or
 * the weather (`update`: the field's pit run would move its TS car while V4's drove on). Flashback rewinds nothing in V4 yet, so the
 * field has no `restoreField` (the session then offers none in the race).
 */
import type { BuiltTrackData } from "@/lib/track-data";
import { AiOpponentField, type AiDriverDef } from "./ai-opponents";
import type { SimulatorCar } from "./simulator-car";
import type { TrackEnvironment } from "./track-environment";
import type { V4FieldCar, V4FieldPlayerCar } from "./v4-field-car";

/** The V4 session's side of the race (v4-field-link.ts `V4FieldLink`) */
export interface V4FieldLinkLike {
  /** Once a frame, before the cars follow: what waits goes to V4 */
  frame(): void;
  /** The race is over: V4's AI cars go */
  dispose(): void;
  /** Grid place `slot`'s car has V4's driver and no hold on it: the field may stop it and have it put back when stuck */
  recoverable(slot: number): boolean;
}

const NO_INPUT = {};

export class V4AiField extends AiOpponentField {
  /** What the V4 race left out at its last start (a test, the log) */
  readonly guarded: string[] = [];

  constructor(
    private readonly link: V4FieldLinkLike,
    track: BuiltTrackData,
    private readonly v4Player: V4FieldPlayerCar,
    drivers: AiDriverDef[],
    environment: TrackEnvironment,
    cars: readonly V4FieldCar[],
    skill: number,
    private readonly log: Pick<Console, "info"> = console
  ) {
    super(track, v4Player, drivers, environment, { skill, peers: cars });
    // No rewind of V4's cars yet (the field ABI request's M3)
    (this as { restoreField?: unknown }).restoreField = undefined;
  }

  override startRace(standing: boolean): void {
    this.guarded.length = 0;
    if (this.pitStopsRequired > 0) this.guarded.push(`${this.pitStopsRequired} pit stop(s)`);
    if (this.fuelUse) this.guarded.push("race fuel");
    this.pitStopsRequired = 0;
    this.fuelUse = false;
    if (this.guarded.length > 0) this.log.info(`[sim] V4 race: run without ${this.guarded.join(" and ")} (not on V4 yet)`);
    super.startRace(standing);
  }

  /** After the player's step: V4's places and poses, the player's stand-in on V4's car 0, then the field's cars */
  override update(dt: number): void {
    this.link.frame();
    this.v4Player.step(dt, NO_INPUT);
    // (the field's own cars; it keeps them to itself)
    for (const c of (this as unknown as { cars: { pitWant: unknown }[] }).cars) c.pitWant = null;
    super.update(dt);
  }

  /** A V4 car stalls on the grid while held, and stands still with no driver: neither is stuck, so none is put back */
  protected override canRecover(sim: SimulatorCar): boolean {
    const slot = (sim as { slot?: number }).slot;
    return slot === undefined || this.link.recoverable(slot);
  }

  /** The session has left the race: V4's AI cars go with it */
  dispose(): void {
    this.link.dispose();
  }
}
