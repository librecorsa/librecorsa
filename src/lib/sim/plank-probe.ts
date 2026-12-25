import type { PlankContactTelemetry } from "@/types/f1";
import type { CarPhysicsConfig, ExponentialPlankData } from "./f12026-car/F12026CarConfig";
import { createGroundHit, type GroundQuery } from "./f12026-car/TrackColliderQuery";
import { newPlankContact, newPlankOutline, PLANK_FAR_M, PLANK_OUTLINE_MAX } from "./plank-contact";
import { roadTextureHeightM } from "./road-texture";

/**
 * A car's plank against the road, read off its pose once a drawn frame, for a car whose physics hands the page no plank
 * contact (V4: its pose frame carries none). It fills the same window the physics' own probe does
 * (`PlankContactTelemetry.outline`: how near each skid is to the road and its texture, and its time on it), so the floor
 * sparks read either.
 *
 * The friction work is worked out here, from how deep V4's own contact points are in the road and the car's speed, by
 * V4's law for them (crates/lc-sim/src/vehicle/aero.rs, `apply_plank_contact`), so a hard touch bursts and a light one
 * throws a few. Its damping is left out: it needs the speed the plank goes into the road at, which no pose carries. It
 * adds on the way in what it takes on the way out.
 *
 * Of the outline only the metal skids are looked up: nothing else of the plank sparks. A car whose data names no outline
 * has a skid across each end of its plank.
 *
 * Costs per frame: one ground lookup at each end of the plank; the other skids and V4's contact points only once an end
 * is near the road.
 */

/**
 * V4's plank: its stiffness (N/m) and its sliding friction, `PLANK_RATE` and `PLANK_FRICTION` in
 * crates/lc-sim/src/vehicle/helpers.rs (verify-plank-sparks reads them there and fails when they differ). A car with a
 * wearing skid block (`AeroData.plankPhysics`) has its own, and V4 gives each corner a quarter of the block's
 */
export const PLANK_RATE = 2_000_000;
export const PLANK_FRICTION = 0.35;
/** Half the skid block's width, and the depth its exponential part stops growing at (m): `PLANK_HALF_WIDTH_M` and `PLANK_EXP_CAP_M`, there too */
export const PLANK_HALF_WIDTH_M = 0.15;
export const PLANK_EXP_CAP_M = 0.025;

/** Where the ground is looked for: at most this far above the plank (m), as the physics' own probe does */
const PROBE_UP_M = 0.05;
/** The road's texture as a contact this long each way feels it (m), a skid's half-length: the physics' own probe's */
const TEXTURE_HALF_LENGTH_M = 0.05;
/** With both ends of the plank further from the road than this (m), nothing between them is on it */
const NEAR_M = 0.03;
/** A skid across a plank's end where the data names none: its middle and its sides, off the car's centre line (m) */
const END_SKID_X = [0, 0.1, -0.1] as const;

export class PlankProbe {
  /** The window: added to by `probe`, drained by whoever reads it (`drainPlankContact`) */
  readonly contact: PlankContactTelemetry = newPlankContact();
  private readonly outline = (this.contact.outline = newPlankOutline());
  private readonly hit = createGroundHit();
  /** Where the ground is asked for: x, z and the height looked from (`GroundQuery.queryAt`: nothing allocated) */
  private readonly at = new Float64Array(3);
  /** The skids, those at the plank's two ends first */
  private readonly order: number[] = [];
  private endCount = 0;
  /** The car's wearing skid block, if it has one */
  private readonly block: ExponentialPlankData | undefined;

  constructor(config: Pick<CarPhysicsConfig, "chassis" | "aero">) {
    const { aero, chassis } = config;
    const o = this.outline;
    const frontZ = aero.plank?.frontZ ?? chassis.wheelbase * (1 - chassis.frontWeightFraction);
    const rearZ = aero.plank?.rearZ ?? -chassis.wheelbase * chassis.frontWeightFraction;
    const plankY = aero.plank?.y ?? aero.floorOffsetY;
    // V4's contact points: the plank's two ends on the centre line, or the skid block's corners (left, right)
    this.block = aero.plankPhysics;
    const c = this.contact;
    c.halfWidthM = PLANK_HALF_WIDTH_M;
    for (const z of [frontZ, rearZ]) {
      for (const x of this.block ? [PLANK_HALF_WIDTH_M, -PLANK_HALF_WIDTH_M] : [0]) c.points.splice(3 * c.count++, 3, x, plankY + chassis.cgHeight, z);
    }
    const add = (x: number, y: number, z: number, skid: boolean) => {
      if (o.count === PLANK_OUTLINE_MAX) return;
      const k = o.count++;
      // In the rig's frame: the body frame's origin is the CG, `cgHeight` over the rig's
      o.points[3 * k] = x;
      o.points[3 * k + 1] = y + chassis.cgHeight;
      o.points[3 * k + 2] = z;
      o.skid[k] = skid ? 1 : 0;
    };
    if (aero.plankOutline) for (const p of aero.plankOutline.points) add(p.x, aero.plankOutline.y, p.z, p.skid);
    else for (const z of [frontZ, rearZ]) for (const x of END_SKID_X) add(x, plankY, z, true);
    const skids = o.skid.flatMap((s, k) => (s && k < o.count ? [k] : []));
    const zOf = (k: number) => o.points[3 * k + 2];
    if (skids.length === 0) return;
    const ends = [Math.max(...skids.map(zOf)), Math.min(...skids.map(zOf))].map((z) => skids.find((k) => zOf(k) === z)!);
    this.order.push(...ends, ...skids.filter((k) => !ends.includes(k)));
    this.endCount = ends.length;
  }

  /**
   * How far the plank's point at `points[3k…]` is over the road (m; `PLANK_FAR_M` with none under it) for the car at `pos`
   * turned by `quat`. Leaves the place in `at` and the road in `hit`
   */
  private clearance(points: readonly number[], k: number, pos: ArrayLike<number>, quat: ArrayLike<number>, ground: GroundQuery): number {
    const qx = quat[0], qy = quat[1], qz = quat[2], qw = quat[3];
    const px = points[3 * k], py = points[3 * k + 1], pz = points[3 * k + 2];
    // p turned by q
    const tx = 2 * (qy * pz - qz * py), ty = 2 * (qz * px - qx * pz), tz = 2 * (qx * py - qy * px);
    const x = pos[0] + px + qw * tx + qy * tz - qz * ty;
    const probeY = pos[1] + py + qw * ty + qz * tx - qx * tz + PROBE_UP_M;
    const z = pos[2] + pz + qw * tz + qx * ty - qy * tx;
    this.at[0] = x;
    this.at[1] = z;
    this.at[2] = probeY;
    const found = ground.queryAt ? ground.queryAt(this.at, this.hit) : ground.query(x, z, probeY, this.hit);
    return found && this.hit.height <= probeY ? probeY - PROBE_UP_M - this.hit.height : PLANK_FAR_M;
  }

  /**
   * The car at `pos` (its rig's origin) turned by `quat` (x, y, z, w), there for `dtS` of time at `speedMs`: added to the
   * window, which it returns. The pose is the physics' own: one carried ahead for drawing keeps the car's pitch while
   * the road under it bends, and puts the plank millimetres off (scripts/physics/v4-plank-probe.ts `--lead`)
   */
  probe(pos: ArrayLike<number>, quat: ArrayLike<number>, ground: GroundQuery, dtS: number, speedMs: number): PlankContactTelemetry {
    const c = this.contact;
    const o = this.outline;
    c.spanS += dtS;
    let near = false;
    for (let i = 0; i < this.order.length; i++) {
      if (i === this.endCount && !near) break;
      const k = this.order[i];
      let clearM = this.clearance(o.points, k, pos, quat, ground);
      if (clearM === PLANK_FAR_M) continue;
      if (clearM < NEAR_M) {
        near = true;
        // (a millimetre or two: nothing to a skid further off)
        clearM -= roadTextureHeightM(this.at[0], this.at[1], TEXTURE_HALF_LENGTH_M);
      }
      if (clearM < o.minClearanceM[k]) o.minClearanceM[k] = Math.min(PLANK_FAR_M, clearM);
      if (clearM <= 0) o.contactS[k] += dtS;
    }
    if (!near) return c;
    for (let k = 0; k < c.count; k++) {
      // (V4's points meet the road without its texture)
      const clearM = this.clearance(c.points, k, pos, quat, ground);
      if (clearM < c.minClearanceM[k]) c.minClearanceM[k] = clearM;
      if (clearM >= 0) continue;
      const forceN = this.forceN(-clearM) * this.hit.ny;
      c.peakN[k] = Math.max(c.peakN[k], forceN);
      c.workJ[k] += (this.block?.frictionMu ?? PLANK_FRICTION) * forceN * speedMs * dtS;
      c.contactS[k] += dtS;
    }
    return c;
  }

  /** What V4's plank pushes back with at one of its contact points `depthM` into the road (N), without its damping */
  private forceN(depthM: number): number {
    const b = this.block;
    if (!b) return PLANK_RATE * depthM;
    return 0.25 * (b.kLinearNm * depthM + (b.kExpNm / b.betaPerM) * (Math.exp(b.betaPerM * Math.min(depthM, PLANK_EXP_CAP_M)) - 1));
  }
}
