/**
 * Online, while V4 drives the player's car: the other players' cars as V4 takes them (`set_remote_cars`, crates/lc-ai
 * `world/remote.rs`). Each is the page's prediction of where its packets put it, as drawn for the frame (the pose TS
 * contact used, `resolvePlayerVsRemoteCar`), with its contact box and mass, and how old that pose is when the feed goes.
 * V4 moves each body on from it by its velocity and yaw rate every step, and car 0 takes its own half of each contact.
 *
 * Each car keeps its slot while it stays in the feed, so V4's incident with remote car `k` (`REMOTE_INCIDENT_BASE + k`)
 * names the same car frame after frame (`peerAt`). A car the room's rules pass through this frame is left out (slot
 * empty, tag 0), as is any car past the slots.
 *
 * Worker-safe: no DOM, no three.js objects made.
 */
import { remoteContactBox, remoteContactMass } from "./ai-opponents";
import type { InterpolatedPeerState } from "./multiplayer-sync";
import {
  FIELD_INCIDENTS,
  FieldFrame,
  FieldFrameView,
  IncidentEntry,
  IncidentEntryView,
  type AcquiredSlot,
  type SimSharedBufferView,
} from "./transport/abi";
import { REMOTE_FEED_LEN } from "./transport/session-inputs";

/** Remote cars V4 takes: a room of 20 less this car */
export const MAX_REMOTE_CARS = 19;
/** `f32`s per car: tag, x, y, z, forward x, forward z, vx, vy, vz, yaw rate (+ right), half length, half width, centre ahead, mass, yaw inertia, age (s) */
export const REMOTE_CAR_FLOATS = 16;
/** A whole feed */
export const REMOTE_FEED_FLOATS = MAX_REMOTE_CARS * REMOTE_CAR_FLOATS;
if (REMOTE_FEED_FLOATS !== REMOTE_FEED_LEN) throw new Error("v4-remote-cars: the feed's length is not the transport's");
/** V4 names remote car `k` in its incidents as this plus `k` (grid places are 0..19) */
export const REMOTE_INCIDENT_BASE = 32;
/** The most a tag may be: an `f32` holds every integer to 2^24 exactly */
const TAG_MAX = 1 << 24;

export class V4RemoteFeed {
  /** The feed as it goes to V4 (`setRemoteCars`) */
  readonly feed = new Float32Array(REMOTE_FEED_FLOATS);
  /** Each slot's car this frame, or null */
  private readonly slots: (string | null)[] = new Array(MAX_REMOTE_CARS).fill(null);
  /** Last frame's slots, which a car still in the feed keeps */
  private readonly lastSlot = new Map<string, number>();
  /** Each car's tag: a number of its own for as long as the feed lives, so a slot handed on is another body */
  private readonly tags = new Map<string, number>();
  private nextTag = 1;
  /** Cars put in this frame */
  count = 0;
  private open = false;

  /** A new frame's feed: every slot empty until `add` */
  begin(): void {
    this.lastSlot.clear();
    for (let k = 0; k < MAX_REMOTE_CARS; k++) {
      const id = this.slots[k];
      if (id !== null) this.lastSlot.set(id, k);
      this.slots[k] = null;
    }
    this.feed.fill(0);
    this.count = 0;
    this.open = true;
  }

  /**
   * One car, as drawn for the frame; `ageS` is how old that pose is when the feed goes (0: drawn for now). False: no
   * slot left, a car already in, or a pose that isn't finite
   */
  add(p: InterpolatedPeerState, ageS: number): boolean {
    if (!this.open || this.slots.includes(p.peerId)) return false;
    const q = p.quaternion;
    let fx = 2 * (q.x * q.z + q.w * q.y);
    let fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    const fl = Math.hypot(fx, fz);
    if (!(fl > 1e-6)) return false;
    fx /= fl;
    fz /= fl;
    const box = remoteContactBox(p.vehicle);
    const [mass, yawInertia] = remoteContactMass(p.vehicle);
    const { position: x, linearVelocity: u } = p;
    return this.put(p.peerId, x.x, x.y, x.z, fx, fz, u.x, u.y, u.z, p.yawRateRadS ?? 0, box.halfLengthM, box.halfWidthM, box.centreAheadM, mass, yawInertia, ageS);
  }

  /**
   * One body by its numbers, in the feed's order (a car of a free-roam city's traffic is one). False as `add` is, for
   * an `id` already in
   */
  put(
    id: string,
    x: number,
    y: number,
    z: number,
    fx: number,
    fz: number,
    vx: number,
    vy: number,
    vz: number,
    yawRateRight: number,
    halfLengthM: number,
    halfWidthM: number,
    centreAheadM: number,
    massKg: number,
    yawInertiaKgM2: number,
    ageS: number,
  ): boolean {
    if (!this.open || this.slots.includes(id)) return false;
    const fin = Number.isFinite;
    if (!(fin(x) && fin(y) && fin(z) && fin(vx) && fin(vy) && fin(vz) && fin(yawRateRight) && fin(ageS))) return false;
    // Its slot last frame if still free, else the first free one
    let k = this.lastSlot.get(id) ?? -1;
    if (k < 0 || this.slots[k] !== null) k = this.slots.indexOf(null);
    if (k < 0) return false;
    let tag = this.tags.get(id);
    if (tag === undefined) {
      tag = this.nextTag;
      this.nextTag = this.nextTag >= TAG_MAX ? 1 : this.nextTag + 1;
      this.tags.set(id, tag);
    }
    const f = this.feed;
    const o = k * REMOTE_CAR_FLOATS;
    f[o] = tag;
    f[o + 1] = x;
    f[o + 2] = y;
    f[o + 3] = z;
    f[o + 4] = fx;
    f[o + 5] = fz;
    f[o + 6] = vx;
    f[o + 7] = vy;
    f[o + 8] = vz;
    f[o + 9] = yawRateRight;
    f[o + 10] = halfLengthM;
    f[o + 11] = halfWidthM;
    f[o + 12] = centreAheadM;
    f[o + 13] = massKg;
    f[o + 14] = yawInertiaKgM2;
    f[o + 15] = Math.max(0, ageS);
    this.slots[k] = id;
    this.count++;
    return true;
  }

  /** The frame's feed is complete: it may go */
  end(): Float32Array {
    this.open = false;
    return this.feed;
  }

  /** The car in remote slot `k` as last fed (V4's incident car `REMOTE_INCIDENT_BASE + k`), or null */
  peerAt(k: number): string | null {
    return k >= 0 && k < MAX_REMOTE_CARS ? this.slots[k] : null;
  }

  /** An empty feed, and every car forgotten (a new session, a car V4 no longer drives) */
  reset(): void {
    this.slots.fill(null);
    this.lastSlot.clear();
    this.tags.clear();
    this.feed.fill(0);
    this.count = 0;
    this.open = false;
  }
}

/**
 * Reads car 0's remote-car contact incidents (`REMOTE_INCIDENT_BASE + k`, `kind === 0`) out of V4's triple-buffered
 * `FieldFrame` ring once a frame, resolving each slot through `feed.peerAt(k)` and handling cursor rewind after a
 * snapshot restore or reset. On a room's host with AI cars in the same world, car 0's contacts with those too.
 */
export class V4RemoteIncidentReader {
  private readonly fieldSlot: AcquiredSlot = { slot: 0, seq: 0 };
  private lastFieldSeq = 0;
  private incidentsRead = -1;
  private fieldView: FieldFrameView | null = null;
  private incidentView: IncidentEntryView | null = null;
  /** Latest remote contact for `CarTelemetry.carContact` (pad haptic pulse, replay, pushed-off-track judge) */
  carContact: { speedMs: number; seq: number } | undefined = undefined;

  /**
   * Acquires the newest `FieldFrame` (if newer than last read) and invokes `onHit(peerId, impactMs)` for each new
   * car-0 vs remote-car contact whose slot maps to a known peer in `feed`, and for each with the car `aiAt` names at a
   * grid place (a room's AI car). Returns the number of routed contacts.
   */
  drain(
    view: SimSharedBufferView | null | undefined,
    feed: Pick<V4RemoteFeed, "peerAt">,
    onHit: (peerId: string, impactMs: number) => void,
    aiAt?: (gridPlace: number) => string | null
  ): number {
    if (!view || !view.acquire("field", this.fieldSlot) || this.fieldSlot.seq === this.lastFieldSeq) return 0;
    const base = view.fieldOffset(this.fieldSlot.slot);
    const f = (this.fieldView ??= new FieldFrameView(view.view, base));
    f.base = base;
    this.lastFieldSeq = this.fieldSlot.seq;
    const total = f.get(FieldFrame.f.incident_total);
    // First read or fewer than last read (a reset or snapshot restore): start from the ring's oldest entry
    if (this.incidentsRead < 0 || total < this.incidentsRead) this.incidentsRead = Math.max(0, total - FIELD_INCIDENTS);
    const from = Math.max(this.incidentsRead, total - FIELD_INCIDENTS);
    const inc = (this.incidentView ??= new IncidentEntryView(view.view, base));
    let routed = 0;
    for (let k = from; k < total; k++) {
      inc.base = f.incidentOffset(k);
      if (inc.get(IncidentEntry.f.kind) !== 0) continue;
      const carA = inc.get(IncidentEntry.f.car_a);
      const carB = inc.get(IncidentEntry.f.car_b);
      if (carA !== 0 && carB !== 0) continue;
      const other = carA === 0 ? carB : carA;
      const peerId = other >= REMOTE_INCIDENT_BASE ? feed.peerAt(other - REMOTE_INCIDENT_BASE) : (aiAt?.(other) ?? null);
      if (peerId === null) continue;
      const impactMs = inc.get(IncidentEntry.f.impact_ms);
      this.carContact = { speedMs: impactMs, seq: (this.carContact?.seq ?? 0) + 1 };
      routed++;
      onHit(peerId, impactMs);
    }
    this.incidentsRead = total;
    return routed;
  }

  /** Resets sequence and incident cursors and clears the last remote contact (session change or feed stopped) */
  reset(): void {
    this.fieldSlot.slot = 0;
    this.fieldSlot.seq = 0;
    this.lastFieldSeq = 0;
    this.incidentsRead = -1;
    this.carContact = undefined;
  }
}
