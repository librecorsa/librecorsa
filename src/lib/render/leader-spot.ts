/**
 * The leader's spot of a shootout: the player's car parked just past the finish line with its driver beside it, on
 * camera between the other cars' runs for as long as their time is the one to beat, and as it falls. A visual only: the
 * car is drawn there, the sim's stays where it is.
 */
import * as THREE from "three";
import type { SimCarRig } from "@/lib/car-builder-2026";
import type { GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import type { BuiltTrackData } from "@/lib/track-data";
import type { CarTelemetry } from "@/types/f1";
import { groundHeight, liftOverGround, ParkedCar, roadAt, seatCar, type PodiumSlot } from "./podium-shot";
import { StandingDriver, type DriverMood } from "./standing-driver";

/** Past the finish line (m), but never nearer than this to the end of the road */
const PAST_FINISH_M = 34;
const ROAD_LEFT_M = 20;
/** The car's middle from the road's left edge, and the driver from the car's middle: on its right and ahead (m) */
const CAR_IN_M = 1.25;
const DRIVER_ACROSS_M = 1.95;
const DRIVER_AHEAD_M = 1.35;
/** The car stands turned a little to the camera (rad) */
const CAR_TURN = -0.3;
const FOV_DEG = 30;
/** The camera from the driver: ahead and across, its height, and what it closes in by over this long (m, s) */
const CAMERA_AHEAD_M = 7.6;
const CAMERA_ACROSS_M = -1.1;
const CAMERA_UP_M = 1.5;
const CLOSE_IN_M = 1.5;
const CLOSE_IN_S = 5;
/** On a narrow screen from further back, so that the driver and the car's nose stay in the picture */
const WIDE_ASPECT = 1.6;

/** Where the spot is: the car, its driver and the road they are on */
export interface LeaderPlace {
  car: PodiumSlot;
  driver: THREE.Vector3;
  /** The way the road goes on, and to its left (world, unit, level) */
  forward: THREE.Vector3;
  left: THREE.Vector3;
}

type SpotTrack = Pick<BuiltTrackData, "totalLengthM" | "getSampleAtDistance" | "spawnGrid" | "pointToPoint">;

/**
 * On the run-off past the finish: the car at the left edge, the driver on its right. The camera looks back down the road,
 * so they stand in the middle and on the right of its picture, clear of the order at the left. Null without a road there
 */
export function leaderPlace(track: SpotTrack, ground: GroundQuery | null): LeaderPlace | null {
  const road = track.pointToPoint;
  if (!road) return null;
  const s = Math.max(road.finishS + 6, Math.min(road.finishS + PAST_FINISH_M, road.endS - ROAD_LEFT_M));
  const at = roadAt(track, s);
  if (!at) return null;
  const out = Math.max(0, at.sample.width / 2 - CAR_IN_M);
  const p = at.sample.position.clone().addScaledVector(at.left, out);
  const yaw = at.yaw + CAR_TURN;
  const up = new THREE.Vector3(0, 1, 0);
  const car = seatCar(ground, p, yaw, new THREE.Vector3(0, 0, 1).applyAxisAngle(up, yaw), new THREE.Vector3(1, 0, 0).applyAxisAngle(up, yaw));
  if (!car) return null;
  const driver = car.position.clone().addScaledVector(at.left, -DRIVER_ACROSS_M).addScaledVector(at.forward, DRIVER_AHEAD_M);
  if (ground) driver.y = groundHeight(ground, driver.x, driver.z, driver.y, 3) ?? driver.y;
  return { car, driver, forward: at.forward, left: at.left };
}

/** The camera `sinceS` into the shot, facing back down the hill: closing in slowly on the driver and the car's nose */
export function leaderCameraAt(place: LeaderPlace, sinceS: number, aspect: number, outPos: THREE.Vector3, outLook: THREE.Vector3): void {
  const u = Math.min(1, Math.max(0, sinceS / CLOSE_IN_S));
  const near = CLOSE_IN_M * (1 - (1 - u) * (1 - u));
  const back = Math.max(1, WIDE_ASPECT / Math.max(0.4, aspect));
  outPos.copy(place.driver).addScaledVector(place.forward, (CAMERA_AHEAD_M - near) * back).addScaledVector(place.left, CAMERA_ACROSS_M);
  outPos.y += CAMERA_UP_M;
  // (between the two of them, and high enough that the graphics along the foot hide neither)
  outLook.copy(place.driver).lerp(place.car.position, 0.2);
  outLook.y = place.driver.y + 0.62;
}

export class LeaderSpot {
  private mood: DriverMood | null = null;
  private place: LeaderPlace | null = null;
  private ground: GroundQuery | null = null;
  private driver: StandingDriver | null = null;
  private readonly parking = new ParkedCar();
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private sinceS = 0;
  private shown = false;

  constructor(private readonly track: SpotTrack) {}

  /** The spot is wanted, its driver taking it like this; null: no longer */
  show(mood: DriverMood | null): void {
    if (mood !== null && this.mood === null) this.sinceS = 0;
    this.mood = mood;
  }

  get wanted(): boolean {
    return this.mood !== null;
  }

  /** It has the picture this frame */
  get on(): boolean {
    return this.shown;
  }

  /** Where the reflections look from */
  get focus(): THREE.Vector3 | null {
    return this.shown ? this.place!.car.position : null;
  }

  /** Once a frame: `up`, the hill can be seen behind the menus. Returns whether the spot is on */
  update(up: boolean, scene: THREE.Scene, dtS: number, ground: GroundQuery | null, colours: { primary: string; secondary: string; accent: string }): boolean {
    const was = this.shown;
    if (this.mood !== null && up && (this.place === null || this.ground !== ground)) {
      this.ground = ground;
      this.place = leaderPlace(this.track, ground);
    }
    this.shown = this.mood !== null && up && this.place !== null;
    if (!this.shown) {
      if (this.driver) this.driver.group.visible = false;
      return false;
    }
    this.driver ??= new StandingDriver();
    const d = this.driver;
    if (!was) {
      this.sinceS = 0;
      d.setColours(colours.primary, colours.secondary, colours.accent);
      d.group.position.copy(this.place!.driver);
      // To the camera, a little off it
      d.group.rotation.y = Math.atan2(this.place!.forward.x, this.place!.forward.z) + 0.12;
      if (!d.group.parent) scene.add(d.group);
      d.pose("waits", true);
      d.group.visible = true;
    }
    d.pose(this.mood!);
    d.update(dtS);
    this.sinceS += dtS;
    return true;
  }

  drawCar(rig: SimCarRig, telemetry: CarTelemetry, ground: GroundQuery | null, dtS: number): void {
    if (this.shown) this.parking.park(rig, this.place!.car, telemetry, ground, dtS);
  }

  placeCamera(camera: THREE.PerspectiveCamera, still: boolean): boolean {
    if (!this.shown) return false;
    leaderCameraAt(this.place!, still ? 0 : this.sinceS, camera.aspect, this.pos, this.look);
    liftOverGround(this.pos, this.ground);
    camera.position.copy(this.pos);
    camera.up.set(0, 1, 0);
    camera.lookAt(this.look);
    if (camera.fov !== FOV_DEG) {
      camera.fov = FOV_DEG;
      camera.updateProjectionMatrix();
    }
    return true;
  }

  dispose(): void {
    this.driver?.dispose();
    this.driver = null;
    this.shown = false;
  }
}
