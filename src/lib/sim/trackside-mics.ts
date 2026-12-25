/**
 * The sound of the trackside TV cameras. Each camera has a microphone beside it: the followed car is heard from where
 * the camera stands, later the further it is (sound travels 343 m a second, and that delay changing as the car comes and
 * goes is its Doppler), quieter, and with less of its top end.
 *
 * On a cut the sound doesn't jump with the picture. The microphone that was on air stays open: for a couple of seconds
 * the car is still heard going away from it, then it fades out under the new one, which comes in a moment after the cut.
 *
 * It sits between the followed car's mix and the master gain (CarAudio.ts), and passes the mix straight through in every
 * other view. No DOM and no three.js in here.
 */

const SPEED_OF_SOUND_MS = 343;

/** The microphone left behind on a cut: full for this long, then faded over this long (s) */
const HOLD_S = 2;
const FADE_OUT_S = 2;
/** The new camera's: silent for this long, then faded in over this long, its amplitude rising by this power (s) */
const FADE_IN_DELAY_S = 0.3;
const FADE_IN_S = 1;
const FADE_IN_CURVE = 2;

/** Microphones open at once: the one on air, the one just left, and a third for two cuts in a row */
const CHANNELS = 3;
/** A microphone taken for another camera is closed over this long first, so it doesn't click (s) */
const STEAL_S = 0.03;
/** The microphones are taken down once no trackside camera has been on air for this long: the replay is over, or
 *  watched from a car. Longer than most shots from a car, so the director's cuts don't keep remaking them (s) */
const KEEP_S = 20;

/** Full level within this distance (m), falling off with it at this power: a microphone by the road, and the desk
 *  bringing up a car that is far away */
const REF_DISTANCE_M = 9;
const ROLLOFF = 0.62;
/** The air takes the top end: the low-pass at no distance, and the distance (m) over which it falls by e */
const OPEN_HZ = 17000;
const FAR_HZ = 1500;
const AIR_M = 190;
/** How far to the side the car is heard while it passes (0: in the middle, 1: hard left to hard right) */
const PAN_WIDTH = 0.65;

/** The longest delay kept (s): a car this many times 343 m away */
const MAX_DELAY_S = 2;
/** The delay is drawn this far ahead of the audio clock (s), past the longest usual frame */
const AHEAD_S = 0.12;
/** How quickly the drawn delay is brought back to the car's true distance (per second), and at most how fast it may
 *  run (s of delay a second: 0.45 is a car at 155 m/s) */
const DELAY_PULL = 3;
const MAX_DELAY_RATE = 0.45;

/** The air between the stands: how much of the sound comes back off them, near and far */
const ECHO_NEAR = 0.05;
const ECHO_FAR = 0.3;
const ECHO_S = 1.6;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface Vec {
  x: number;
  y: number;
  z: number;
}

/** The level of a car heard from this far off (m), 1 up close */
export function distanceLevel(distanceM: number): number {
  return Math.pow(REF_DISTANCE_M / Math.max(REF_DISTANCE_M, distanceM), ROLLOFF);
}

/** The low-pass the air makes over a distance (Hz) */
export function airCutoffHz(distanceM: number): number {
  return FAR_HZ + (OPEN_HZ - FAR_HZ) * Math.exp(-Math.max(0, distanceM) / AIR_M);
}

/** The level of the camera on air, this long after the cut to it (s) */
export function fadeInLevel(sinceCutS: number): number {
  const x = clamp((sinceCutS - FADE_IN_DELAY_S) / FADE_IN_S, 0, 1);
  // Eased at both ends (its slope starts and ends at 0), then bent by the curve
  return Math.pow(x * x * (3 - 2 * x), FADE_IN_CURVE / 2);
}

/** The level of the camera cut away from, this long after the cut (s) */
export function fadeOutLevel(sinceCutS: number): number {
  const x = clamp((sinceCutS - HOLD_S) / FADE_OUT_S, 0, 1);
  // Equal power against the one coming in
  return Math.cos((x * Math.PI) / 2);
}

/** One camera's microphone */
class Microphone {
  private readonly delay: DelayNode;
  private readonly air: BiquadFilterNode;
  private readonly level: GainNode;
  private readonly panner: StereoPannerNode | null;
  private readonly echo: GainNode;

  /** The camera it stands by; null while closed */
  camera: number | null = null;
  readonly at: Vec = { x: 0, y: 0, z: 0 };
  /** To the right of the way it faces, on the ground */
  private rightX = 1;
  private rightZ = 0;
  /** Seconds since its camera came on air, and since it left (NaN: still on) */
  onS = 0;
  offS = Number.NaN;
  /** Level it is at now, before distance */
  fade = 0;
  /** How far the car is (m), and how fast that grows (m/s, smoothed) */
  private rate = 0;
  private lastDistanceM = Number.NaN;
  /** The delay already drawn, up to this moment of the audio clock */
  private drawnDelayS = 0;
  private drawnToS = Number.NaN;

  constructor(
    ctx: BaseAudioContext,
    private readonly input: AudioNode,
    out: AudioNode,
    echo: AudioNode | null
  ) {
    this.delay = ctx.createDelay(MAX_DELAY_S);
    this.air = ctx.createBiquadFilter();
    this.air.type = "lowpass";
    this.air.frequency.value = OPEN_HZ;
    this.air.Q.value = 0.4;
    this.level = ctx.createGain();
    this.level.gain.value = 0;
    this.echo = ctx.createGain();
    this.echo.gain.value = 0;
    this.panner = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
    input.connect(this.delay);
    this.delay.connect(this.air);
    this.air.connect(this.level);
    if (this.panner) this.level.connect(this.panner).connect(out);
    else this.level.connect(out);
    if (echo) this.level.connect(this.echo).connect(echo);
  }

  /** Off the mix for good */
  dispose(): void {
    letGo(() => this.input.disconnect(this.delay));
    for (const node of [this.delay, this.air, this.level, this.echo, this.panner]) letGo(() => node?.disconnect());
  }

  /** Opens it by a camera facing `facing` (towards the road it films) */
  open(camera: number, at: Vec, facing: Vec, already: boolean): void {
    this.camera = camera;
    this.at.x = at.x;
    this.at.y = at.y;
    this.at.z = at.z;
    const n = Math.hypot(facing.x, facing.z);
    // three.js axes (y up, right-handed): facing −z has +x to its right
    this.rightX = n > 1e-6 ? -facing.z / n : 1;
    this.rightZ = n > 1e-6 ? facing.x / n : 0;
    this.onS = already ? FADE_IN_DELAY_S + FADE_IN_S : 0;
    this.offS = Number.NaN;
    this.fade = already ? 1 : 0;
    this.lastDistanceM = Number.NaN;
    this.drawnToS = Number.NaN;
  }

  close(now: number, tau: number): void {
    this.camera = null;
    this.fade = 0;
    this.level.gain.setTargetAtTime(0, now, tau);
  }

  /** The car's distance and side from here, this frame */
  hear(car: Vec, velocity: Vec, playRate: number, now: number, dt: number, fresh: boolean): void {
    const dx = car.x - this.at.x;
    const dy = car.y - this.at.y;
    const dz = car.z - this.at.z;
    const distanceM = Math.max(0.5, Math.hypot(dx, dy, dz));
    const first = fresh || Number.isNaN(this.lastDistanceM);

    // The way the car goes over the way the sound comes: how fast the distance grows, at the speed the replay plays
    const along = ((velocity.x * dx + velocity.y * dy + velocity.z * dz) / distanceM) * playRate;
    this.rate = first ? along : this.rate + (along - this.rate) * (1 - Math.exp(-dt / 0.08));
    this.lastDistanceM = distanceM;

    const wantS = Math.min(MAX_DELAY_S - 0.05, distanceM / SPEED_OF_SOUND_MS);
    const { delayTime } = this.delay;
    if (first || !(this.drawnToS > now)) {
      delayTime.cancelScheduledValues(now);
      delayTime.setValueAtTime(wantS, now);
      this.drawnDelayS = wantS;
      this.drawnToS = now;
    }
    // The delay is drawn a little ahead as one unbroken line whose slope follows the car's speed, so an uneven frame
    // rate never bends the pitch
    const toS = now + AHEAD_S;
    const spanS = toS - this.drawnToS;
    if (spanS > 1e-4) {
      const trueThen = wantS + (this.rate / SPEED_OF_SOUND_MS) * AHEAD_S;
      const slope = this.rate / SPEED_OF_SOUND_MS + (trueThen - this.drawnDelayS - (this.rate / SPEED_OF_SOUND_MS) * spanS) * DELAY_PULL;
      this.drawnDelayS = clamp(this.drawnDelayS + clamp(slope, -MAX_DELAY_RATE, MAX_DELAY_RATE) * spanS, 0, MAX_DELAY_S - 0.02);
      delayTime.linearRampToValueAtTime(this.drawnDelayS, toS);
      this.drawnToS = toS;
    }

    const tau = first ? 0.001 : 0.05;
    this.level.gain.setTargetAtTime(this.fade * distanceLevel(distanceM), now, first && this.fade > 0 ? 0.02 : 0.025);
    this.air.frequency.setTargetAtTime(airCutoffHz(distanceM), now, tau);
    this.echo.gain.setTargetAtTime(ECHO_NEAR + (ECHO_FAR - ECHO_NEAR) * (1 - Math.exp(-distanceM / 160)), now, tau);
    this.panner?.pan.setTargetAtTime(clamp(((dx * this.rightX + dz * this.rightZ) / distanceM) * PAN_WIDTH, -1, 1), now, tau);
  }
}

/** One frame of the trackside sound */
export interface TracksideHearing {
  /** The trackside camera on air (its id) */
  camera: number;
  /** The camera's place, and the way it faces: towards the middle of the stretch it films */
  at: Vec;
  facing: Vec;
  /** The followed car as drawn, and its velocity (m/s) */
  car: Vec;
  velocity: Vec;
  /** How fast the replay plays (1: as it happened) */
  playRate: number;
  /** The picture jumped (a seek, another car, the view just opened): no microphone is left open behind it */
  jumped: boolean;
  dt: number;
}

export class TracksideMics {
  /** The followed car's mix goes in here */
  readonly input: GainNode;
  /** The other cars' sound goes in here: under the microphone on air, it comes and goes with the cuts */
  readonly others: GainNode;
  private readonly direct: GainNode;
  /** Made for the first trackside view, taken down `KEEP_S` after the last */
  private mics: Microphone[] = [];
  private echo: ConvolverNode | null = null;
  private trackside = false;
  private onAir: Microphone | null = null;
  /** When the last trackside view ended, on the audio clock (s) */
  private leftAtS = 0;

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly out: AudioNode
  ) {
    this.input = ctx.createGain();
    this.direct = ctx.createGain();
    this.others = ctx.createGain();
    this.input.connect(this.direct).connect(out);
    this.others.connect(out);
  }

  private putUp(): void {
    const { ctx, input, out } = this;
    this.echo = standsEcho(ctx);
    this.echo?.connect(out);
    this.mics = Array.from({ length: CHANNELS }, () => new Microphone(ctx, input, out, this.echo));
  }

  private takeDown(): void {
    for (const mic of this.mics) mic.dispose();
    this.mics = [];
    letGo(() => this.echo?.disconnect());
    this.echo = null;
  }

  /** What each microphone does now, for the checks (none while they are down) */
  get state(): { camera: number | null; fade: number; onAir: boolean }[] {
    return this.mics.map((m) => ({ camera: m.camera, fade: m.fade, onAir: m === this.onAir }));
  }

  /** Null in any other view: the mix passes straight through */
  update(h: TracksideHearing | null): void {
    const now = this.ctx.currentTime;
    if (!h) {
      if (this.trackside) {
        this.trackside = false;
        this.leftAtS = now;
        this.onAir = null;
        for (const mic of this.mics) mic.close(now, 0.03);
        this.direct.gain.setTargetAtTime(1, now, 0.03);
        this.others.gain.setTargetAtTime(1, now, 0.03);
      } else if (this.mics.length > 0 && now - this.leftAtS > KEEP_S) {
        this.takeDown();
      }
      return;
    }
    if (this.mics.length === 0) this.putUp();
    const opened = !this.trackside;
    if (opened) {
      this.trackside = true;
      this.direct.gain.setTargetAtTime(0, now, 0.03);
    }
    // A seek or another car: nothing of the shot before is still in the air
    const fresh = opened || h.jumped;
    if (fresh) {
      for (const mic of this.mics) if (mic.camera !== null) mic.close(now, STEAL_S / 3);
      this.onAir = null;
    }
    if (this.onAir?.camera !== h.camera) {
      if (this.onAir) this.onAir.offS = 0;
      this.onAir = this.free(h.camera, now);
      this.onAir.open(h.camera, h.at, h.facing, fresh);
    }
    for (const mic of this.mics) {
      if (mic.camera === null) continue;
      if (mic === this.onAir) {
        mic.onS += h.dt;
        mic.fade = fadeInLevel(mic.onS);
        // (a dolly runs along with the car)
        mic.at.x = h.at.x;
        mic.at.y = h.at.y;
        mic.at.z = h.at.z;
      } else {
        mic.offS += h.dt;
        // Cut away from before it was all the way in: it goes from where it was
        mic.fade = Math.min(mic.fade, fadeOutLevel(mic.offS));
        if (mic.fade < 0.002) {
          mic.close(now, 0.02);
          continue;
        }
      }
      mic.hear(h.car, h.velocity, h.playRate, now, h.dt, fresh);
    }
    this.others.gain.setTargetAtTime(this.onAir.fade, now, 0.025);
  }

  /** A closed microphone for the camera coming on: its own if it is still open, else the quietest */
  private free(camera: number, now: number): Microphone {
    const open = this.mics.find((m) => m.camera === camera);
    if (open) return open;
    let best = this.mics[0];
    for (const mic of this.mics) if (mic.fade < best.fade || (mic.camera === null && best.camera !== null)) best = mic;
    if (best.camera !== null) best.close(now, STEAL_S / 3);
    return best;
  }

  dispose(): void {
    this.takeDown();
    for (const node of [this.input, this.direct, this.others]) letGo(() => node.disconnect());
  }
}

/** Disconnects, or finds the node already gone with its context */
function letGo(disconnect: () => void): void {
  try {
    disconnect();
  } catch {
    // Gone already
  }
}

/** The stands and the trees answering: a second and a half of soft noise dying away, made once. Null without a convolver */
function standsEcho(ctx: BaseAudioContext): ConvolverNode | null {
  if (typeof ctx.createConvolver !== "function") return null;
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(rate * ECHO_S));
  const buffer = ctx.createBuffer(2, length, rate);
  // The same noise every time (a clip exported twice sounds the same)
  let seed = 20261225;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return seed / 0x80000000;
  };
  const onset = Math.floor(rate * 0.045);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let low = 0;
    for (let i = onset; i < length; i++) {
      const t = (i - onset) / rate;
      // Darker as it dies away: each bounce loses its top end
      const k = 0.55 * Math.exp(-t * 2.2) + 0.05;
      low += (noise() - low) * k;
      data[i] = low * Math.exp(-t * 4.2) * Math.min(1, (i - onset) / (rate * 0.02));
    }
  }
  const node = ctx.createConvolver();
  node.normalize = true;
  node.buffer = buffer;
  return node;
}
