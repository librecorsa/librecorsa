import type { PlankContactTelemetry } from "@/types/f1";
import type { CarPhysicsConfig } from "./f12026-car/F12026CarConfig";
import { createGroundHit, type GroundQuery } from "./f12026-car/TrackColliderQuery";
import { newPlankContact, newPlankOutline, PLANK_FAR_M, PLANK_OUTLINE_MAX } from "./plank-contact";
import { roadTextureHeightM } from "./road-texture";

/**
 * A car's plank against the road, read off its pose once a drawn frame, for a car whose physics hands the page no plank
 * contact (V4: its pose frame carries none). It fills the same window the physics' own probe does
 * (`PlankContactTelemetry.outline`: how near each skid is to the road and its texture, and its time on it), so the floor
 * sparks read either; the friction work stays empty, as no force is known here.
 *
 * Only the metal skids are looked up: nothing else of the plank sparks. A car whose data names no outline has a skid
 * across each end of its plank.
 *
 * Costs per frame: one ground lookup at each end of the plank; the skids between them only once an end is near the road.
 */

/** Where the ground is looked for: at most this far above the plank (m), as the physics' own probe does */
const PROBE_UP_M = 0.05;
/** The road's texture as a contact this long each way feels it (m), a skid's half-length: the physics' own probe's */
const TEXTURE_HALF_LENGTH_M = 0.05;
/** With both ends of the plank further from the road than this (m), nothing between them is on it */
const NEAR_M = 0.03;
/** A skid across a plank's end where the data names none: its middle and its sides, off the car's centre line (m) */
const END_SKID_X = [0, 0.1, -0.1] as const;

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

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

  constructor(config: Pick<CarPhysicsConfig, "chassis" | "aero">) {
    const { aero, chassis } = config;
    const o = this.outline;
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
    else {
      const frontZ = aero.plank?.frontZ ?? chassis.wheelbase * (1 - chassis.frontWeightFraction);
      const rearZ = aero.plank?.rearZ ?? -chassis.wheelbase * chassis.frontWeightFraction;
      for (const z of [frontZ, rearZ]) for (const x of END_SKID_X) add(x, aero.plank?.y ?? aero.floorOffsetY, z, true);
    }
    const skids = o.skid.flatMap((s, k) => (s && k < o.count ? [k] : []));
    const zOf = (k: number) => o.points[3 * k + 2];
    if (skids.length === 0) return;
    const ends = [Math.max(...skids.map(zOf)), Math.min(...skids.map(zOf))].map((z) => skids.find((k) => zOf(k) === z)!);
    this.order.push(...ends, ...skids.filter((k) => !ends.includes(k)));
    this.endCount = ends.length;
  }

  /** The car at `pos` (its rig's origin) turned by `quat`, drawn for `dtS` of time: added to the window, which it returns */
  probe(pos: Vec3, quat: Vec3 & { w: number }, ground: GroundQuery, dtS: number): PlankContactTelemetry {
    const o = this.outline;
    const { x: qx, y: qy, z: qz, w: qw } = quat;
    this.contact.spanS += dtS;
    let near = false;
    for (let i = 0; i < this.order.length; i++) {
      if (i === this.endCount && !near) break;
      const k = this.order[i];
      const px = o.points[3 * k], py = o.points[3 * k + 1], pz = o.points[3 * k + 2];
      // p turned by q
      const tx = 2 * (qy * pz - qz * py), ty = 2 * (qz * px - qx * pz), tz = 2 * (qx * py - qy * px);
      const x = pos.x + px + qw * tx + qy * tz - qz * ty;
      const y = pos.y + py + qw * ty + qz * tx - qx * tz;
      const z = pos.z + pz + qw * tz + qx * ty - qy * tx;
      this.at[0] = x;
      this.at[1] = z;
      this.at[2] = y + PROBE_UP_M;
      const found = ground.queryAt ? ground.queryAt(this.at, this.hit) : ground.query(x, z, y + PROBE_UP_M, this.hit);
      if (!found || this.hit.height > y + PROBE_UP_M) continue;
      let clearM = y - this.hit.height;
      if (clearM < NEAR_M) {
        near = true;
        // (a millimetre or two: nothing to a skid further off)
        clearM -= roadTextureHeightM(x, z, TEXTURE_HALF_LENGTH_M);
      }
      if (clearM < o.minClearanceM[k]) o.minClearanceM[k] = Math.min(PLANK_FAR_M, clearM);
      if (clearM <= 0) o.contactS[k] += dtS;
    }
    return this.contact;
  }
}
