/**
 * Plays a rival's filmed run (hill-film.ts) in the session: the car as another driver's, which the session draws and
 * follows with the circuit's TV cameras, and what the shootout's screen shows of it. A run is asked for, its car's
 * model comes in behind the aerial view, and the film starts once it is there; one that takes too long is not filmed.
 */
import * as THREE from "three";
import { wheelRpmAtSpeed } from "@/lib/sim/car-pose";
import { VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import type { InterpolatedPeerState } from "@/lib/sim/multiplayer-sync";
import { LinePlacer, type LineTrack } from "@/lib/render/lead-in-pose";
import type { VehicleModelId } from "@/types/f1";
import { engineAt, hillFilmAt, HillFilmRun, hillFilmShown, HillReel, type HillDriveline, type HillEngine, type HillFilmCar, type HillFilmSource, type HillFilmState } from "./hill-film";

export const HILL_FILM_PEER = "hill-film";

/** The model not in by then: the run goes by without its film (ms) */
const MODEL_MAX_MS = 9000;
/** A circuit still loading behind the menus is waited for this long (ms), looked at this often */
const HILL_MAX_MS = 45000;
const HILL_LOOK_MS = 150;
/** A frame longer than this moves the film on by no more (s) */
const FRAME_MAX_S = 0.1;
/** Half the length the car's turning is read over (m) */
const TURN_HALF_M = 4;
/** The spectators as a car goes (0 to 1) */
const AWAY_CHEER = 0.3;
/** The wheels are steered to a car this long's corner (m, between its axles) */
const WHEELBASE_M = 3;

/** A car's engine and gears as its own data has them; a plain six-speed for a model without any */
export function drivelineOf(physics: VehicleModelId): HillDriveline {
  const model = VEHICLE_MODELS[physics];
  const config = model?.simProfile?.config;
  const limiterRpm = model?.limiterRpm ?? 9000;
  if (!config) return { idleRpm: 1200, limiterRpm, topsMs: [22, 33, 45, 58, 71, 85] };
  const { ratios, finalDrive } = config.gearbox;
  const radius = config.tyreCompounds[config.compoundSlots.medium]?.[config.drivenAxle ?? "rear"].radius ?? 0.34;
  return { idleRpm: config.engine.idleRpm, limiterRpm, topsMs: ratios.map((x) => ((limiterRpm * Math.PI) / 30 / (x * finalDrive)) * radius) };
}

export interface HillFilmDeps {
  track: LineTrack;
  /** The hill can be drawn behind the menus: false while the circuit still loads */
  up(): boolean;
  /** It isn't, and nothing under way will change that before a drive: there is no use waiting for it */
  never(): boolean;
  /** Gets the car's model and rig ready to be drawn; resolves false where it can't be shown */
  ready(car: HillFilmCar, wanted: () => boolean): Promise<boolean>;
}

export class HillFilmPlayer {
  private reel: HillReel | null = null;
  private source: HillFilmSource | null = null;
  private placer: LinePlacer | null = null;
  private driveline: HillDriveline = drivelineOf("lc26");
  private on = false;
  private turn = 0;
  private cheer = 0;
  private cut = 0;
  /** The hill was waited for in vain: the runs after that one don't wait again */
  private gaveUp = false;
  private readonly state: HillFilmState = { s: 0, speedMs: 0, accelMs2: 0 };
  private readonly engine: HillEngine = { gear: 1, rpm: 0, throttle: 0, brake: 0 };
  private readonly hit = createGroundHit();
  private readonly ahead = new THREE.Vector3();
  private readonly peer: InterpolatedPeerState = {
    peerId: HILL_FILM_PEER,
    driverCode: "",
    teamColorHex: "#ffffff",
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    linearVelocity: new THREE.Vector3(),
    steerAngle: 0,
    wheelRPMs: [0, 0, 0, 0],
    throttle: 0,
    brake: 0,
    trackS: 0,
    speedKmh: 0,
    isAiPeer: true,
  };

  constructor(private readonly deps: HillFilmDeps) {}

  /** Films this run, or ends the film (null) */
  show(source: HillFilmSource | null): void {
    const turn = ++this.turn;
    this.source = source;
    this.reel = null;
    this.on = false;
    this.cut = 0;
    if (!source) {
      hillFilmShown.set(null);
      return;
    }
    const id = source.car.id;
    const wanted = () => turn === this.turn;
    const say = (state: "hill" | "loading" | "none") => wanted() && hillFilmShown.set({ id, state, passed: 0, cut: 0 });
    if (this.deps.up()) return this.load(source, wanted, say);
    if (this.gaveUp || this.deps.never()) return void say("none");
    say("hill");
    const since = performance.now();
    const look = setInterval(() => {
      const up = this.deps.up();
      if (wanted() && !up && performance.now() - since < HILL_MAX_MS) return;
      clearInterval(look);
      if (!wanted()) return;
      if (up) return this.load(source, wanted, say);
      this.gaveUp = true;
      say("none");
    }, HILL_LOOK_MS);
  }

  private load(source: HillFilmSource, wanted: () => boolean, say: (state: "loading" | "none") => unknown): void {
    say("loading");
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      say("none");
    }, MODEL_MAX_MS);
    void this.deps
      .ready(source.car, wanted)
      .catch(() => false)
      .then((ok) => {
        clearTimeout(timer);
        if (!wanted() || late) return;
        if (!ok) return void say("none");
        this.start(source);
      });
  }

  private start(source: HillFilmSource): void {
    this.reel = new HillReel(new HillFilmRun(source));
    this.placer = new LinePlacer(this.deps.track, (_, s) => source.offsetM(s));
    this.driveline = drivelineOf(source.car.physics);
    const p = this.peer;
    p.driverCode = source.car.code;
    p.teamColorHex = source.car.color;
    p.vehicle = source.car.physics;
    p.carId = source.car.car;
    this.on = true;
  }

  /** A film is running: the picture is the TV cameras' */
  get playing(): boolean {
    return this.on;
  }

  /** The car ahead of the player's on the line, seen from there: the picture isn't the TV cameras' yet */
  get fromCar(): boolean {
    return this.reel?.fromCar ?? false;
  }

  /** On the run's clock now, and when the car leaves (ms) */
  get clock(): { ms: number; goMs: number } | null {
    return this.reel ? { ms: this.reel.ms, goMs: this.reel.run.fromMs } : null;
  }

  /** The film's car doesn't get to the finish */
  get out(): boolean {
    return this.source !== null && this.source.ms === null;
  }

  /** The spectators' answer to this frame's moment (0 to 1): the car going, and coming home */
  get applause(): number {
    return this.cheer;
  }

  /** The film's cut count: the cameras start over at each new one */
  get cuts(): number {
    return this.cut;
  }

  /** The car this frame, `dtS` of film on; null with no film running */
  frame(dtS: number, ground: GroundQuery | null): InterpolatedPeerState | null {
    const { reel, placer, source } = this;
    this.cheer = 0;
    if (!this.on || !reel || !placer || !source) return null;
    const was = reel.ms;
    if (reel.advance(Math.min(FRAME_MAX_S, dtS))) this.cut++;
    const over = (ms: number | null) => ms !== null && was < ms && reel.ms >= ms;
    if (over(reel.run.fromMs)) this.cheer = AWAY_CHEER;
    else if (over(reel.run.marksMs[2])) this.cheer = source.applause;
    hillFilmShown.set({ id: source.car.id, state: reel.over ? "over" : "playing", passed: reel.passed, cut: this.cut });
    const st = reel.run.at(reel.ms, this.state);
    hillFilmAt.ms = reel.ms;
    hillFilmAt.speedKmh = st.speedMs * 3.6;
    const p = this.peer;
    placer.frameAt(st.s, p.position, p.quaternion);
    // On the road's colliders where they are, as a car stands on them (the samples lie a few centimetres off in places)
    if (ground?.query(p.position.x, p.position.z, p.position.y + 2, this.hit) && Math.abs(this.hit.height - p.position.y) < 1) p.position.y = this.hit.height;
    placer.pointAt(st.s + TURN_HALF_M, this.ahead);
    p.linearVelocity.copy(this.ahead).sub(p.position).normalize().multiplyScalar(st.speedMs);
    const kappa = this.kappaAt(st.s);
    p.yawRateRadS = kappa * st.speedMs;
    p.steerAngle = Math.atan(WHEELBASE_M * kappa);
    p.speedKmh = st.speedMs * 3.6;
    const L = this.deps.track.totalLengthM;
    p.trackS = ((st.s % L) + L) % L;
    const rpm = wheelRpmAtSpeed(p.speedKmh);
    p.wheelRPMs[0] = p.wheelRPMs[1] = p.wheelRPMs[2] = p.wheelRPMs[3] = rpm;
    const e = engineAt(st, this.driveline, this.engine);
    p.throttle = e.throttle;
    p.brake = e.brake;
    p.rpm = e.rpm;
    p.gear = e.gear;
    return p;
  }

  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();

  /** How the car's line turns there (1/m, + right) */
  private kappaAt(s: number): number {
    const h = TURN_HALF_M;
    this.placer!.pointAt(s - h, this.a);
    this.placer!.pointAt(s, this.b);
    this.placer!.pointAt(s + h, this.c);
    const ax = this.b.x - this.a.x;
    const az = this.b.z - this.a.z;
    const bx = this.c.x - this.b.x;
    const bz = this.c.z - this.b.z;
    // Right of a car heading +z is -x: turning right turns z towards -x
    return Math.atan2(az * -bx - ax * -bz, ax * bx + az * bz) / h;
  }
}
