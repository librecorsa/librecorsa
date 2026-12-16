/**
 * The V4 session's side of a race whose AI cars V4 drives (`?sim=v4&v4field=1`): the port the field's cars use
 * (`V4FieldPort`, v4-field-car.ts) on the live V4 session. It
 *
 * - puts each AI car into V4 where the field places it (its config registered once, then `spawn_car` at its pose);
 * - hands the field's cars V4's poses for their grid places from the pose bridge, once V4 has the car where it was
 *   last placed (a pose from before the spawn is not followed);
 * - gives V4 the circuit as its AI track and each car its driver (`load_ai_track_json`, `load_ai_line`,
 *   `enable_ai_driver`: the field ABI request's M1) where the sim has them: without them the cars stand where they
 *   were put, and the race still runs round the player;
 * - keeps the field's racecraft for each car (`capMs` / `biasM`), for the sim's per-frame targets once it reads them.
 *
 * World calls by name go through the worker's `fieldCall`: one this sim lacks answers `applied: false`, is noted once
 * and not sent again.
 */
import type { BuiltTrackData } from "@/lib/track-data";
import type { RacingLineId, VehicleModelId } from "@/types/f1";
import { aiLineOffsetM } from "./sim/speed-profile";
import type { V4FieldCar, V4FieldPort, V4FieldPose } from "./sim/v4-field-car";
import { MAX_GRID_CARS } from "./sim/transport/abi";
import { isBuiltinVehicleCode, vehicleCodeOf } from "./sim/transport/vehicle-codes";
import { serializeCarConfigEnvelopeJson } from "./v4-aids-serializer";
import type { V4DriveController } from "./v4-drive-controller";

/** What the link needs of the V4 session (`V4PlaySession`) */
export interface V4FieldSession {
  readonly controller: V4DriveController;
  /** V4 runs and has car 0 */
  readonly ready: boolean;
  /** How far car 0's drawn pose was carried forward (s) */
  readonly drawnLeadS: number;
  /** Car 0's pose is the car as last placed (`V4PlaySession.carPoseLive`) */
  readonly carPoseLive: boolean;
}

/** The spacing of the AI line sent to V4 (m), as the TS AI track's (`AI_TRACK_DS`) */
const LINE_DS_M = 5;
/** The line every AI car drives (`load_ai_line`'s id; 0 is V4's built-in centre line) */
const FIELD_LINE_ID = 1;

/** A place waiting to go to V4 */
interface PendingPlace {
  vehicle: VehicleModelId;
  x: number;
  y: number;
  z: number;
  yawRad: number;
  speedMs: number;
}

export class V4FieldLink implements V4FieldPort {
  readonly capMs = new Float64Array(MAX_GRID_CARS).fill(NaN);
  readonly biasM = new Float64Array(MAX_GRID_CARS).fill(NaN);
  /** What happened, for a headless check */
  readonly stats = { spawns: 0, drivers: 0, placeFailures: 0, lacking: [] as string[] };

  /** Each grid place's next place for V4 (the newest wins; null: none waiting) */
  private readonly pending: (PendingPlace | null)[] = new Array(MAX_GRID_CARS).fill(null);
  /** The pose sequence after which a grid place's pose is the spawned car's (-1: not followed) */
  private readonly followFrom = new Float64Array(MAX_GRID_CARS).fill(-1);
  /** Grid places that have a car in V4 (spawned by this link) */
  private readonly spawned = new Uint8Array(MAX_GRID_CARS);
  /** Grid places whose car V4's driver drives (since its last spawn) */
  private readonly driven = new Uint8Array(MAX_GRID_CARS);
  /** Grid places V4 holds (`set_car_hold` GRID or PARKED, until FREE) */
  private readonly held = new Uint8Array(MAX_GRID_CARS);
  /** The hold each grid place's car should be under (-1: none asked), and the steps a FREE waits, sent once it is in V4 */
  private readonly wantHold = new Int8Array(MAX_GRID_CARS).fill(-1);
  private readonly wantReleaseSteps = new Uint32Array(MAX_GRID_CARS);
  private readonly registered = new Set<number>();
  /** World calls this sim lacks (not sent again) */
  private readonly lacks = new Set<string>();
  private busy = false;
  private aiTrack: "none" | "sent" | "lacking" = "none";
  /** The line the field drives: its first car's class line (a field is one class) */
  private lineId: RacingLineId | null = null;
  private disposed = false;

  constructor(
    private readonly session: () => V4FieldSession | null,
    private readonly track: BuiltTrackData,
    private readonly log: Pick<Console, "info" | "warn"> = console
  ) {}

  get leadS(): number {
    return this.session()?.drawnLeadS ?? 0;
  }

  pose(slot: number): V4FieldPose | null {
    // The player's car (grid place 0) is the session's: followed once its last placement is in the pose frames
    if (slot === 0) {
      const play = this.session();
      const p = play?.carPoseLive ? play.controller.coordinator?.bridge.poses[0] : undefined;
      return p?.valid ? p : null;
    }
    const from = this.followFrom[slot];
    if (from < 0) return null;
    const play = this.session();
    const bridge = play?.controller.coordinator?.bridge;
    if (!bridge || bridge.poseSeq <= from) return null;
    const p = bridge.poses[slot];
    return p.valid ? p : null;
  }

  place(slot: number, car: V4FieldCar): void {
    if (this.disposed || slot <= 0 || slot >= MAX_GRID_CARS) return;
    const vehicle = car.vehicleId;
    if (!vehicle) return;
    this.lineId ??= car.racingLineId;
    const q = car.worldQuaternion;
    // Heading about world up from the quaternion: the model's nose is +Z
    const yawRad = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    const p = car.worldPosition;
    this.pending[slot] = { vehicle, x: p.x, y: p.y, z: p.z, yawRad, speedMs: Math.max(0, car.vxMs) };
    // Not followed until V4 has it there, and driven only once its driver is on again
    this.followFrom[slot] = -1;
    this.driven[slot] = 0;
    this.pump();
  }

  recoverable(slot: number): boolean {
    return this.driven[slot] === 1 && this.held[slot] === 0;
  }

  /**
   * Holds grid place `slot`'s car (`set_car_hold`: 1 GRID, 2 PARKED) or lets it go (0 FREE, after `releaseInSteps`
   * fixed steps). False where the sim has no holds yet
   */
  async hold(slot: number, mode: 0 | 1 | 2, releaseInSteps = 0): Promise<boolean> {
    const play = this.session();
    if (this.disposed || !play?.ready || !this.spawned[slot]) return false;
    const applied = await this.call(play.controller, "set_car_hold", [slot, mode, releaseInSteps]);
    if (applied) this.held[slot] = mode === 0 ? 0 : 1;
    return applied;
  }

  /**
   * The hold grid place `slot`'s car should be under (`set_car_hold` modes, a FREE after `releaseInSteps` fixed steps):
   * sent now when the car is in V4, else right after its spawn
   */
  setHold(slot: number, mode: 0 | 1 | 2, releaseInSteps = 0): void {
    if (this.disposed || slot <= 0 || slot >= MAX_GRID_CARS) return;
    this.wantHold[slot] = mode;
    this.wantReleaseSteps[slot] = releaseInSteps;
    if (this.spawned[slot] && this.pending[slot] === null) this.sendHold(slot);
  }

  private sendHold(slot: number): void {
    const mode = this.wantHold[slot];
    if (mode < 0) return;
    void this.hold(slot, mode as 0 | 1 | 2, this.wantReleaseSteps[slot]).catch((err: unknown) => this.log.warn(`[sim] V4 field: car ${slot}'s hold was refused:`, err));
  }

  /** Once a frame: sends what waits (a place, the AI track) when V4 is ready */
  frame(): void {
    this.pump();
  }

  /** The race is over: V4's AI cars leave the world (where the sim can take them out) */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pending.fill(null);
    this.followFrom.fill(-1);
    const play = this.session();
    if (!play) return;
    for (let slot = 1; slot < MAX_GRID_CARS; slot++) {
      if (!this.spawned[slot]) continue;
      void this.call(play.controller, "retire_car", [slot]).then(
        (applied) => {
          if (!applied) this.log.warn(`[sim] V4 field: this sim cannot take car ${slot} out; it stays where it was`);
        },
        (err: unknown) => this.log.warn(`[sim] V4 field: car ${slot} could not be taken out:`, err)
      );
    }
  }

  private pump(): void {
    if (this.busy || this.disposed) return;
    const play = this.session();
    if (!play?.ready) return;
    const slot = this.pending.findIndex((p) => p !== null);
    if (slot < 0) return;
    const p = this.pending[slot]!;
    this.pending[slot] = null;
    this.busy = true;
    void this.spawn(play.controller, slot, p)
      .catch((err: unknown) => {
        this.stats.placeFailures++;
        this.log.warn(`[sim] V4 field: car ${slot} could not be placed:`, err);
      })
      .finally(() => {
        this.busy = false;
        this.pump();
      });
  }

  private async spawn(drive: V4DriveController, slot: number, p: PendingPlace): Promise<void> {
    const code = vehicleCodeOf(p.vehicle);
    if (!isBuiltinVehicleCode(code) && !this.registered.has(code)) {
      await drive.registerCarConfigJson(code, serializeCarConfigEnvelopeJson(p.vehicle)).catch((err: unknown) => {
        throw new Error(`register_car_config_json(${code}): ${err instanceof Error ? err.message : String(err)}`);
      });
      this.registered.add(code);
    }
    await this.sendAiTrack(drive);
    const view = drive.transport?.view;
    const seq = view ? view.load("pose_seq") : 0;
    await drive.spawnCar(slot, code, { x: p.x, y: p.y, z: p.z, yawRad: p.yawRad, speedMs: p.speedMs }).catch((err: unknown) => {
      throw new Error(`spawn_car(${slot}, ${code}): ${err instanceof Error ? err.message : String(err)}`);
    });
    this.spawned[slot] = 1;
    // A spawn puts a new car there: no hold on it
    this.held[slot] = 0;
    this.stats.spawns++;
    // Placed again meanwhile: that place goes next, and this one is not followed
    if (this.pending[slot] === null) this.followFrom[slot] = seq;
    if (this.aiTrack === "sent") {
      const json = JSON.stringify({ skill: 0.97, aggression: 0.5 });
      if (await this.call(drive, "enable_ai_driver", [slot, FIELD_LINE_ID, json])) {
        this.stats.drivers++;
        // (placed again meanwhile: driven once that place's driver is on)
        if (this.pending[slot] === null) this.driven[slot] = 1;
      }
    }
    // The hold the race wants it under (the grid's, until the lights)
    if (this.pending[slot] === null) this.sendHold(slot);
  }

  /** The circuit as V4's AI track and the field's line on it, once (where the sim has them) */
  private async sendAiTrack(drive: V4DriveController): Promise<void> {
    if (this.aiTrack !== "none") return;
    this.aiTrack = "lacking";
    if (!(await this.call(drive, "load_ai_track_json", [aiTrackJson(this.track)]))) return;
    if (!(await this.call(drive, "load_ai_line", [FIELD_LINE_ID, fieldLine(this.track, this.lineId ?? "f1")]))) return;
    this.aiTrack = "sent";
  }

  /** A world call by name: false when the sim lacks it (told once, not sent again) */
  private async call(drive: V4DriveController, name: string, args: readonly (number | string | Float64Array)[]): Promise<boolean> {
    if (this.lacks.has(name)) return false;
    let r: { applied: boolean };
    try {
      r = await drive.fieldCall(name, args);
    } catch (err) {
      // A call the sim has but refused (or that trapped): named here, so a failure says which call it was
      this.log.warn(`[sim] V4 field: ${name}(${args.filter((a) => typeof a === "number").join(", ")}) failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    if (r.applied) return true;
    this.lacks.add(name);
    this.stats.lacking.push(name);
    this.log.info(`[sim] V4 field: this sim has no ${name} yet`);
    return false;
  }
}

/**
 * The circuit as V4's AI track (`load_ai_track_json`, lc-ai `AiTrack::from_track_data_json`): its length and evenly
 * spaced centre-line samples (position, width, banking, kerbs), as the TS AI track samples it (ai-track.ts)
 */
export function aiTrackJson(track: BuiltTrackData): string {
  const L = track.totalLengthM;
  const n = Math.max(16, Math.round(L / LINE_DS_M));
  const samples: { p: [number, number, number]; w: number; b: number; kL?: 1; kR?: 1 }[] = [];
  for (let i = 0; i < n; i++) {
    const s = track.getSampleAtDistance((i * L) / n);
    samples.push({
      p: [s.position.x, s.position.y, s.position.z],
      w: s.width,
      b: s.bankingRad,
      ...(s.kerbLeft ? { kL: 1 as const } : {}),
      ...(s.kerbRight ? { kR: 1 as const } : {}),
    });
  }
  return JSON.stringify({ metadata: { lengthMeters: L }, samples });
}

/** The field's racing line for V4's driver (`load_ai_line`): `[s0, n0, s1, n1, …]`, m along the lap and m right of the centre */
export function fieldLine(track: BuiltTrackData, line: RacingLineId): Float64Array {
  const L = track.totalLengthM;
  const n = Math.max(16, Math.round(L / LINE_DS_M));
  const out = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const s = (i * L) / n;
    out[i * 2] = s;
    out[i * 2 + 1] = aiLineOffsetM(track.getSampleAtDistance(s), line);
  }
  return out;
}
