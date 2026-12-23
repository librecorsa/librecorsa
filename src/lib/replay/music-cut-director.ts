/**
 * Music replay: the replay camera cuts in time with the music, like the music replays of console racing games. Pure:
 * the session hands it where the music is each frame (bgm-controller.ts positionS) and it says when to cut, and to
 * which view. The cut times of each track are worked out beforehand (scripts/audio/music_cuts.py, music-cuts.json).
 *
 * - Taking over (the first frame it has music), it cuts at once, so the player sees it is on.
 * - From then on it cuts as the music passes each cut time, once, never twice within MIN_SHOT_S and never to the view
 *   already up.
 * - A view picked by hand (pick) shows until the next cut.
 * - A break in the music's clock (another track, a seek, a resume after a pause) makes it pick up at the next cut
 *   ahead: no catching up on the ones passed.
 */
import type { CameraMode } from "@/types/f1";

/** Where the music is: the track, and the time in its file (s) */
export interface MusicPositionS {
  id: string;
  timeS: number;
}

/** The views it cuts between, and how often each comes up against the others: mostly the trackside TV cameras */
export const MUSIC_CUT_CAMERAS: readonly { mode: CameraMode; weight: number }[] = [
  { mode: "tv_side", weight: 3 },
  { mode: "helicopter", weight: 1.5 },
  { mode: "chase_low", weight: 1.5 },
  { mode: "chase_far", weight: 1 },
  { mode: "tv_pod", weight: 1 },
  { mode: "nose", weight: 1 },
  { mode: "cockpit_shoulder", weight: 1 },
  { mode: "dash", weight: 1 },
];

/** No shot is shorter than this (s of music): under the data's own shortest gap, 2 s */
export const MIN_SHOT_S = 1.8;
/** The music's time moving further than this between two frames, or back this far, is a seek: no cut for what it passed */
export const SEEK_AHEAD_S = 1;
export const SEEK_BACK_S = 0.25;

/** A view the director had up, from the replay time it took over (s): what a clip with the music plays back */
export interface MusicShot {
  atS: number;
  mode: CameraMode;
  shot: number | null;
}

/** The shot on air at `atS` in a list taken in order; the first one before them all, null for an empty list */
export function shotAt(shots: readonly MusicShot[], atS: number): MusicShot | null {
  let on = shots[0] ?? null;
  for (const s of shots) {
    if (s.atS > atS) break;
    on = s;
  }
  return on;
}

/** The first cut after `timeS` */
function nextCut(cuts: readonly number[], timeS: number): number {
  let lo = 0;
  let hi = cuts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cuts[mid] <= timeS) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class MusicCutDirector {
  /** The view it holds: null until it first cuts (and again once released) */
  camera: CameraMode | null = null;
  /**
   * A number in [0, 1) drawn with each cut: where the helicopter and the trackside cameras stand for that shot
   * (camera-rig.ts). Null: where they always stand (nothing held, or a view picked by hand)
   */
  shot: number | null = null;
  /** The music at the last frame; null after a frame without it */
  private last: MusicPositionS | null = null;
  private next = 0;
  /** The music heard since the last cut (s) */
  private shotS = 0;

  constructor(
    private readonly cutsOf: (trackId: string) => readonly number[] | undefined,
    private readonly random: () => number
  ) {}

  /**
   * One frame: `position` is where the music is (null: not cutting now: no music, or the replay paused, slowed,
   * scrubbed or being recorded; the view holds), `onScreen` the view up before it first takes over. Returns the view it
   * cuts to on this frame, or null when it does not cut.
   */
  update(position: MusicPositionS | null, onScreen: CameraMode): CameraMode | null {
    const last = this.last;
    this.last = position ? { id: position.id, timeS: position.timeS } : null;
    if (!position) return null;
    const cuts = this.cutsOf(position.id);
    if (!cuts) return null;
    const { id, timeS } = position;
    const carriesOn = last !== null && last.id === id && timeS - last.timeS <= SEEK_AHEAD_S && last.timeS - timeS <= SEEK_BACK_S;
    if (!carriesOn) {
      this.next = nextCut(cuts, timeS);
      return this.camera === null ? this.cut(onScreen) : null;
    }
    this.shotS += Math.max(0, timeS - last.timeS);
    if (this.next >= cuts.length || timeS < cuts[this.next]) return null;
    this.next = nextCut(cuts, timeS);
    if (this.camera !== null && this.shotS < MIN_SHOT_S) return null;
    return this.cut(onScreen);
  }

  /** A view picked by hand while it holds the camera: that one shows until the next cut, its shot starting over */
  pick(mode: CameraMode): void {
    if (this.camera === null) return;
    this.camera = mode;
    this.shot = null;
    this.shotS = 0;
  }

  /**
   * Switched off, or the replay closed: the player's own view is back, and it takes over afresh next time. True when it
   * held a view, which the session's cameras then leave
   */
  release(): boolean {
    const held = this.camera !== null;
    this.camera = null;
    this.shot = null;
    this.last = null;
    this.shotS = 0;
    return held;
  }

  private cut(onScreen: CameraMode): CameraMode {
    const up = this.camera ?? onScreen;
    const choices = MUSIC_CUT_CAMERAS.filter((c) => c.mode !== up);
    let at = this.random() * choices.reduce((sum, c) => sum + c.weight, 0);
    const pick = choices.find((c) => (at -= c.weight) < 0) ?? choices[choices.length - 1];
    this.camera = pick.mode;
    this.shot = this.random();
    this.shotS = 0;
    return pick.mode;
  }
}
