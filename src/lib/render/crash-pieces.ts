import { Color } from "three";
import { STRUCK, type TrafficCar } from "@/lib/traffic/car";
import type { TrafficCrash } from "@/lib/traffic/crash";
import { DENT_FLOATS, DENTS } from "@/lib/traffic/dents";
import type { DebrisChunk, DebrisPuff, DebrisSink } from "./offtrack-debris";
import { paintOf } from "./traffic-cars";

/**
 * What flies off the traffic's cars when they are hit (broken lamps and windows, bumper plastic, painted bits), and the
 * steam of a radiator that was pushed in. It goes where the debris off the track goes (offtrack-debris.ts), so every
 * renderer draws it.
 */

/** Nothing breaks off below this (m/s) */
const FROM_MS = 3.2;
const MOST = 34;
/** A window is gone from about here on (m/s) */
const GLASS_MS = 6.5;
/** A nose pushed in this far loses its water (m), for so long (s), so many cars at a time */
const STEAM_M = 0.26;
const STEAM_S = 28;
const STEAMING = 4;
const STEAM_PER_S = 6;

type Rgb = readonly [number, number, number];
/** Linear colours */
const PLASTIC: Rgb = [0.018, 0.018, 0.02];
const METAL: Rgb = [0.32, 0.33, 0.34];
const GLASS: Rgb = [0.5, 0.58, 0.57];
const CLEAR: Rgb = [0.72, 0.74, 0.74];
const RED: Rgb = [0.5, 0.012, 0.01];
const AMBER: Rgb = [0.75, 0.2, 0.01];

const _chunk: DebrisChunk = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: 0, size: 0, r: 0, g: 0, b: 0, bounce: 0, drag: 0, life: 1, shape: 2 };
const _puff: DebrisPuff = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: 0, size0: 0, size1: 0, life: 1, r: 0, g: 0, b: 0, alpha: 0, gravity: 0 };
const _paint = new Color();

const between = (a: number, b: number) => a + (b - a) * Math.random();

/** How many pieces a crash this hard throws (m/s) */
export const piecesOf = (ms: number): number => (ms < FROM_MS ? 0 : Math.min(MOST, Math.round(3 + 2 * (ms - FROM_MS))));

export class CrashPieces {
  private readonly steam: { car: TrafficCar | null; id: number; until: number; owed: number }[] = Array.from({ length: STEAMING }, () => ({ car: null, id: 0, until: 0, owed: 0 }));

  /** The road's height at a place near `y`, or null */
  ground: ((x: number, z: number, y: number) => number | null) | null = null;

  /** A crash as it happens. `share`: how many of the pieces this preset throws (0..1) */
  crash(c: TrafficCrash, sink: DebrisSink, share: number, timeS: number): void {
    const { car } = c;
    if (noseIn(car) > STEAM_M) this.startSteam(car, timeS);
    const n = Math.round(piecesOf(c.ms) * share);
    if (n === 0) return;
    // Which end was hit: headlamps are clear, rear lamps red, and a side has none
    const pushed = c.nx * car.dirX + c.nz * car.dirZ;
    const lens = pushed < -0.6 ? CLEAR : pushed > 0.6 ? RED : GLASS;
    const [bx, bz] = car.mode === STRUCK ? [car.vx, car.vz] : [car.dirX * car.v, car.dirZ * car.v];
    for (let i = 0; i < n; i++) {
      const roll = Math.random();
      const glass = c.ms > GLASS_MS && roll < 0.3;
      if (glass) this.piece(GLASS, between(0.012, 0.026), 0);
      else if (roll < 0.5) this.piece(Math.random() < 0.2 ? AMBER : lens, between(0.02, 0.045), 2);
      else if (roll < 0.76) this.piece(PLASTIC, between(0.03, 0.075), 2);
      else if (roll < 0.94) {
        const from = c.other && Math.random() < 0.5 ? c.other : car;
        this.piece(paintOf(from.kind, from.paint, _paint).toArray() as unknown as Rgb, between(0.025, 0.07), 2);
      } else this.piece(METAL, between(0.02, 0.04), 1);
      // Along with the car they come off, spread by the hit: most to its sides and up
      const side = between(-0.42, 0.42) * c.ms;
      const on = between(-0.12, 0.35) * c.ms;
      const p = _chunk;
      const along = between(0.45, 1.05);
      p.vx = bx * along + c.nx * on - c.nz * side;
      p.vz = bz * along + c.nz * on + c.nx * side;
      p.vy = between(0.3, 1.2 + 0.16 * Math.min(c.ms, 18));
      const across = between(-0.7, 0.7);
      p.x = c.x - c.nz * across;
      p.z = c.z + c.nx * across;
      p.y = c.y + between(0.3, glass ? 1.1 : 0.75);
      // (it falls for about half a second: the ground there, be it a pavement's)
      p.ground = this.ground?.(p.x + p.vx * 0.5, p.z + p.vz * 0.5, c.y) ?? c.y;
      sink.chunk(p);
    }
    this.cloud(c, sink, bx, bz);
  }

  private piece(color: Rgb, size: number, shape: DebrisChunk["shape"]): void {
    const c = _chunk;
    const shade = between(0.85, 1.1);
    c.r = color[0] * shade;
    c.g = color[1] * shade;
    c.b = color[2] * shade;
    c.size = size;
    c.shape = shape;
    c.bounce = 0.28;
    c.drag = shape === 2 ? 0.7 : 0.25;
    c.life = between(9, 20);
  }

  /** Dirt and dust shaken loose */
  private cloud(c: TrafficCrash, sink: DebrisSink, bx: number, bz: number): void {
    const n = Math.min(5, Math.round((c.ms - 4) / 2.5));
    const p = _puff;
    for (let i = 0; i < n; i++) {
      p.x = c.x + between(-0.5, 0.5);
      p.z = c.z + between(-0.5, 0.5);
      p.y = c.y + between(0.25, 0.7);
      p.ground = c.y;
      p.vx = bx * 0.4 + between(-0.8, 0.8);
      p.vz = bz * 0.4 + between(-0.8, 0.8);
      p.vy = between(0.2, 0.7);
      p.size0 = 0.35;
      p.size1 = between(1.1, 1.8);
      p.life = between(0.8, 1.5);
      p.r = p.g = 0.4;
      p.b = 0.38;
      p.alpha = 0.16;
      p.gravity = 0;
      sink.puff(p);
    }
  }

  private startSteam(car: TrafficCar, timeS: number): void {
    // (a lorry's radiator is as easily hit; a car that steams already goes on)
    let at = this.steam[0];
    for (const s of this.steam) {
      if (s.car === car && s.id === car.id) return;
      if (s.until < at.until) at = s;
    }
    Object.assign(at, { car, id: car.id, until: timeS + STEAM_S, owed: 0 });
  }

  /** Once a frame of driving. `timeS`: the traffic's clock */
  update(sink: DebrisSink, timeS: number, dtS: number): void {
    for (const s of this.steam) {
      const { car } = s;
      if (!car) continue;
      if (!car.on || car.id !== s.id || timeS >= s.until) {
        s.car = null;
        s.until = 0;
        continue;
      }
      const left = Math.min(1, (s.until - timeS) / (STEAM_S * 0.6));
      s.owed += STEAM_PER_S * left * dtS;
      for (; s.owed >= 1; s.owed--) {
        const p = _puff;
        const [ahead, aside] = [car.lengthM / 2 - between(0.35, 0.8), between(-0.45, 0.45) * car.halfWidthM];
        p.x = car.x + car.dirX * ahead + car.dirZ * aside;
        p.z = car.z + car.dirZ * ahead - car.dirX * aside;
        p.y = car.y + between(0.75, 0.95);
        p.ground = car.y;
        p.vx = car.vx * 0.5 + between(-0.15, 0.15);
        p.vz = car.vz * 0.5 + between(-0.15, 0.15);
        p.vy = between(0.9, 1.6);
        p.size0 = 0.14;
        p.size1 = between(0.7, 1.2);
        p.life = between(1.1, 1.9);
        p.r = p.g = p.b = 0.82;
        p.alpha = 0.2 * (0.4 + 0.6 * left);
        p.gravity = 0;
        sink.puff(p);
      }
    }
  }
}

/** How far the car's nose is pushed in (m) */
function noseIn(car: TrafficCar): number {
  let deep = 0;
  for (let k = 0; k < DENTS * DENT_FLOATS; k += DENT_FLOATS) if (car.dents[k + 1] > car.lengthM * 0.3) deep = Math.max(deep, -car.dents[k + 3]);
  return deep;
}
