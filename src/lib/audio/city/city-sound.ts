import type * as THREE from "three";
import { nearestStreet, type StreetNetwork } from "@/lib/streets";
import type { TrafficCar } from "@/lib/traffic/car";
import type { TrafficCrash } from "@/lib/traffic/crash";
import type { TrafficSim } from "@/lib/traffic/sim";
import { CityBeds, type CityPlace } from "./beds";
import { CrashSounds, WallKnocks } from "./crashes";
import { HORN_REACH_M, TrafficHorns } from "./horns";
import { PassingCars } from "./passing-cars";
import { CitySamples } from "./samples";

/** Faster than this (m/s) the camera was put somewhere else, it did not go there */
const CUT_MS = 140;
/** How often the nearest street is looked up (s) */
const STREET_EVERY_S = 0.25;

/** What closed windows leave of the city: how much, and up to where (Hz) */
const OUTSIDE = { gain: 1, hz: 16000 };
const INSIDE = { gain: 0.65, hz: 1400 };

export interface CitySoundFrame {
  /** The player's engine sound, whose level the player sets and whose mute and pause count here too; null before it runs */
  context: AudioContext | null;
  output: AudioNode | null;
  /** The city is on the screen and time runs in it */
  active: boolean;
  camera: THREE.PerspectiveCamera;
  /** Heard from inside a closed car */
  inside: boolean;
  /** How far the street lamps are on, how hard it rains and how wet the road is (0..1) */
  night: number;
  rain: number;
  wet: number;
  /** The traffic, while its cars are drawn */
  traffic: TrafficSim | null;
  /** How much of a crowd is round the camera (render/city-people.ts); left out without people */
  crowd?: number;
  dt: number;
}

/**
 * The sound of a free-roam city: its day and night, the people on its pavements, its traffic going by, its horns and its
 * crashes.
 * No circuit downloads any of it.
 */
export class CitySound {
  private readonly samples = new CitySamples();
  private readonly near: TrafficCar[] = [];
  private readonly place: CityPlace = { night: 0, rain: 0, speedMs: 0, streetM: 0, heightM: 0 };
  private readonly last = { x: NaN, y: 0, z: 0 };
  private readonly knocks = new WallKnocks();
  private streetIn = 0;
  private built: { ctx: AudioContext; output: AudioNode; muffle: BiquadFilterNode; bus: GainNode; beds: CityBeds; cars: PassingCars; horns: TrafficHorns; crashes: CrashSounds } | null = null;

  constructor(private readonly streets: StreetNetwork | null) {}

  /** One of the traffic's cars was hit */
  crash(crash: TrafficCrash): void {
    this.built?.crashes.crash(crash);
  }

  /** The player's car, once a frame of driving: its velocity (m/s), whether it touches a wall and for how long it has (WallKnocks) */
  own(vx: number, vz: number, touches: boolean, againstS: number, dtS: number): void {
    const ms = this.knocks.step(vx, vz, touches, againstS, dtS);
    if (ms > 0) this.built?.crashes.knock(ms);
  }

  /** Once a frame */
  update(frame: CitySoundFrame): void {
    const { context: ctx, output, camera, traffic } = frame;
    if (!ctx || !output || ctx.state !== "running") return;
    if (this.built?.ctx !== ctx || this.built.output !== output) {
      if (!frame.active) return;
      this.build(ctx, output);
    }
    const { muffle, bus, beds, cars, horns, crashes } = this.built!;
    const e = camera.matrixWorld.elements;
    const [x, y, z] = [e[12], e[13], e[14]];
    if (!frame.active) {
      beds.update(null);
      cars.update(this.near, 0, x, y, z, 1, 0, 0, frame.dt);
      horns.update(this.near, 0, 0, x, y, z, 1, 0);
      crashes.skip();
      return;
    }
    const now = ctx.currentTime;
    const heard = frame.inside ? INSIDE : OUTSIDE;
    muffle.frequency.setTargetAtTime(heard.hz, now, 0.05);
    bus.gain.setTargetAtTime(heard.gain, now, 0.05);
    this.locate(frame, x, y, z);
    beds.update(this.place);
    const long = Math.hypot(e[0], e[2]) || 1;
    const count = traffic ? traffic.near(x, z, HORN_REACH_M, this.near) : 0;
    cars.update(this.near, count, x, y, z, e[0] / long, e[2] / long, frame.wet, frame.dt);
    horns.update(this.near, count, traffic?.timeS ?? 0, x, y, z, e[0] / long, e[2] / long);
    if (traffic) crashes.update(x, y, z, e[0] / long, e[2] / long);
  }

  private locate(frame: CitySoundFrame, x: number, y: number, z: number): void {
    const { place, last } = this;
    place.night = frame.night;
    place.rain = frame.rain;
    place.crowd = frame.crowd;
    const speed = Math.hypot(x - last.x, y - last.y, z - last.z) / Math.max(frame.dt, 1e-3);
    if (speed < CUT_MS) place.speedMs += (speed - place.speedMs) * Math.min(1, frame.dt / 0.3);
    else this.streetIn = 0;
    last.x = x;
    last.y = y;
    last.z = z;
    this.streetIn -= frame.dt;
    if (this.streetIn > 0 || !this.streets) return;
    this.streetIn = STREET_EVERY_S;
    const street = nearestStreet(this.streets, x, z);
    place.streetM = street ? street.distanceM : 1e3;
    place.heightM = street ? y - street.y : 0;
  }

  private build(ctx: AudioContext, output: AudioNode): void {
    this.silence();
    const muffle = new BiquadFilterNode(ctx, { type: "lowpass", frequency: OUTSIDE.hz, Q: 0.4 });
    const bus = new GainNode(ctx);
    bus.connect(muffle).connect(output);
    this.built = { ctx, output, muffle, bus, beds: new CityBeds(ctx, bus, this.samples), cars: new PassingCars(ctx, bus, this.samples), horns: new TrafficHorns(ctx, bus, this.samples), crashes: new CrashSounds(ctx, bus, output, this.samples) };
  }

  private silence(): void {
    if (!this.built) return;
    const { muffle, beds, cars, horns, crashes } = this.built;
    beds.dispose();
    cars.dispose();
    horns.dispose();
    crashes.dispose();
    muffle.disconnect();
    this.built = null;
  }

  dispose(): void {
    this.silence();
  }
}
