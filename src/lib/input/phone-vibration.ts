import type { CarTelemetry } from "@/types/f1";
import {
  createRumbleCues,
  createRumbleMixState,
  hapticMagnitudes,
  resetRumbleMixState,
  triggerCues,
  type TriggerCueOptions,
} from "@/lib/sim/gamepad-haptics";
import { PHONE_VIBRATION_KINDS, type VibrationKind, type VibrationKinds } from "./vibration-kinds";

/**
 * The phone's own motor while the touch controls drive (`navigator.vibrate`: Chrome and the other Chromium browsers on
 * Android; no browser on an iPhone or iPad has it). The cues are the controller's (gamepad-haptics.ts), said another way:
 * a phone has one motor, on or off with no strength, 10 to 20 ms slow at the least, and a new pattern ends the one before.
 * So one cue plays at a time, the first of {@link PHONE_CUES} that is there, and each has a rhythm of its own: ABS
 * short, quick pulses, a locked wheel one long buzz.
 *
 * A pattern runs for up to 0.4 s and is sent again only as it ends or when the cue changes, never each frame; one that
 * nothing renews ends by itself, so a page that hangs leaves no phone buzzing.
 */

/** The cues, the most urgent first (`hit` is a single buzz over whatever plays) */
const PHONE_CUES = ["lock", "abs", "spin", "kerb", "rough", "slide"] as const;
type PhoneCue = (typeof PHONE_CUES)[number];

/** On and off times (ms), on first; one that ends with an off time runs on evenly when it is sent again at its end */
export const PHONE_PATTERNS: Readonly<Record<PhoneCue, readonly number[]>> = {
  // One unbroken buzz (renewed just before it ends)
  lock: [400],
  // 12 a second
  abs: [30, 50, 30, 50, 30, 50, 30, 50, 30, 50],
  // Pairs: traction control cutting, or the driven wheels spinning
  spin: [25, 45, 25, 105, 25, 45, 25, 105],
  // Slow and heavy
  kerb: [60, 80, 60, 80, 60, 80],
  // Uneven
  rough: [70, 40, 30, 60, 90, 50, 40, 20],
  // Single ticks
  slide: [20, 180, 20, 180],
};
/** A hit: a single buzz, longer for a harder one (ms) */
const HIT_MIN_MS = 80;
const HIT_MAX_MS = 200;
/** A rise of the impact cue that is a new hit, and the least time between two (s) */
const HIT_ONSET = 0.2;
const HIT_GAP_S = 0.3;
/** The least time between two calls (s), a hit's aside */
const MIN_GAP_S = 0.1;
/** A cue is held this long (s) after it drops, so one that flickers for a frame neither stops nor restarts its pattern */
const HOLD_S = 0.12;
/** The lock-up's buzz is renewed this long (s) before it ends: longer than a slow frame */
const LOCK_RENEW_S = 0.08;
/** A pattern with no more than this left (s) is let run out rather than stopped */
const RUN_OUT_S = 0.06;
/** Rough ground (the roughest wheel's) and slides from here: a motor with no strength can't say "a little" */
const ROUGH_FROM = 0.15;
const SLIDE_FROM = 0.12;

const lengthS = (pattern: readonly number[]) => pattern.reduce((a, b) => a + b, 0) / 1000;

/** The browser can vibrate the device. A computer's Chrome says so too: ask only on a touch screen */
export const phoneCanVibrate = (): boolean => typeof navigator !== "undefined" && typeof navigator.vibrate === "function";

/** Best effort: refused before the page's first tap, and by a phone whose vibration is off */
function vibrate(pattern: number | readonly number[]): void {
  if (!phoneCanVibrate()) return;
  try {
    navigator.vibrate(pattern as number | number[]);
  } catch {
    // Refused; ignore
  }
}

/** One go of what a kind feels like, as its switch goes on in Settings (also tells a player whether the phone vibrates) */
export function samplePhoneVibration(kind: VibrationKind): void {
  const sample: Record<VibrationKind, number | readonly number[]> = {
    brakes: [...PHONE_PATTERNS.abs.slice(0, -1), 250, ...PHONE_PATTERNS.lock],
    traction: PHONE_PATTERNS.spin,
    slides: PHONE_PATTERNS.slide,
    ground: PHONE_PATTERNS.kerb,
    hits: (HIT_MIN_MS + HIT_MAX_MS) / 2,
  };
  vibrate(sample[kind]);
}

export class PhoneVibration {
  private timeS = 0;
  private active = false;
  private readonly mix = createRumbleMixState();
  private readonly cues = createRumbleCues();
  /** The pattern running, when its cue was last there, and when the pattern ends */
  private playing: PhoneCue | "hit" | null = null;
  private seenS = -Infinity;
  private endsS = -Infinity;
  private sentS = -Infinity;
  private hitS = -Infinity;
  /** The lowest the impact cue has been since the last hit: a hit is a rise from there, over however many frames */
  private impactLow = 0;

  /**
   * Once per frame after the physics step. `enabled` is false while paused, with the vibration off, and while something
   * other than the touch controls drives.
   */
  update(t: CarTelemetry, dtS: number, enabled: boolean, options?: Pick<TriggerCueOptions, "kinds" | "brakePeaks">): void {
    this.timeS += Math.max(0, dtS);
    if (!enabled) {
      if (this.active) this.stop();
      return;
    }
    this.active = true;
    const kinds = options?.kinds ?? PHONE_VIBRATION_KINDS;
    const cue = this.cueNow(t, kinds, options?.brakePeaks);

    const { impact } = this.cues;
    this.impactLow = Math.min(this.impactLow, impact);
    if (impact - this.impactLow >= HIT_ONSET && this.timeS - this.hitS >= HIT_GAP_S) {
      this.hitS = this.timeS;
      this.impactLow = impact;
      this.send("hit", Math.round(HIT_MIN_MS + (HIT_MAX_MS - HIT_MIN_MS) * impact));
      return;
    }
    if (this.playing === "hit") {
      if (this.timeS < this.endsS) return;
      this.playing = null;
    }

    if (cue !== null && cue === this.playing) {
      this.seenS = this.timeS;
      if (this.timeS >= this.endsS - (cue === "lock" ? LOCK_RENEW_S : 0)) this.send(cue, PHONE_PATTERNS[cue]);
      return;
    }
    // The one that plays goes on for a moment after its cue is gone, unless a more urgent one is there
    const urgent = cue !== null && (this.playing === null || PHONE_CUES.indexOf(cue) < PHONE_CUES.indexOf(this.playing));
    if (!urgent && this.playing !== null && this.timeS - this.seenS < HOLD_S) return;
    if (this.timeS - this.sentS < MIN_GAP_S) return;
    if (cue !== null) {
      this.seenS = this.timeS;
      this.send(cue, PHONE_PATTERNS[cue]);
    } else if (this.playing !== null) {
      if (this.endsS - this.timeS > RUN_OUT_S) {
        vibrate(0);
        this.sentS = this.timeS;
      }
      this.playing = null;
    }
  }

  /** Still, at once (pause, the menus, a hidden tab, leaving the page) */
  stop(): void {
    if (this.playing !== null) vibrate(0);
    this.active = false;
    this.playing = null;
    this.seenS = this.endsS = this.sentS = this.hitS = -Infinity;
    this.impactLow = 0;
    resetRumbleMixState(this.mix);
  }

  private send(cue: PhoneCue | "hit", pattern: number | readonly number[]): void {
    vibrate(pattern);
    this.playing = cue;
    this.sentS = this.timeS;
    this.endsS = this.timeS + (typeof pattern === "number" ? pattern / 1000 : lengthS(pattern));
  }

  /** The most urgent cue there now (the controller's, less the warnings before a limit: a buzz with no strength can't grow) */
  private cueNow(t: CarTelemetry, kinds: VibrationKinds, brakePeaks?: readonly [number, number]): PhoneCue | null {
    hapticMagnitudes(t, this.timeS, this.mix, this.cues, kinds);
    const pedals = triggerCues(t, { kinds, brakePeaks });
    if (pedals.locking) return pedals.absActive ? "abs" : "lock";
    if (pedals.spinning) return "spin";
    if (this.cues.kerb > 0) return "kerb";
    if (Math.max(...this.cues.roughWheels) > ROUGH_FROM) return "rough";
    if (Math.max(this.cues.scrub, this.cues.rearSlide) > SLIDE_FROM) return "slide";
    return null;
  }
}
