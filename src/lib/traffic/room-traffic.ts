import { type CityHit, decodeTraffic } from "@/lib/net/traffic-codec";
import { remoteContactBox, remoteContactMass } from "@/lib/sim/ai-opponents";
import type { VehicleModelId } from "@/types/f1";
import type { TrafficLevel } from "./level";
import { lightsClockS, setLightsAhead } from "./lights";
import type { TrafficPlay } from "./play";
import { GuestTraffic } from "./room-guest";
import { HostTraffic, type RoomPlayer, type TrafficGuest } from "./room-host";
import { STEP_S } from "./state";

/**
 * Whose traffic this game shows, frame by frame: its own when the player is alone, its own for everybody when it hosts
 * a private room, its host's when it is a guest. A guest whose host is gone, or who leaves, drives the cars on from
 * where they were.
 */

/** Another player's car, as the newest word of it has it now: the point its car is placed by, and how it moves */
export interface TrafficPeer {
  peerId: string;
  trackId?: string;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  vx: number;
  vz: number;
  /** rad/s, + to the right */
  yawRate: number;
  vehicle?: VehicleModelId;
  flash: boolean;
}

/** What of the room this needs (multiplayer-sync.ts is one) */
export interface TrafficLink {
  readonly lobby: { readonly settings: { readonly traffic?: TrafficLevel } } | null;
  readonly isHost: boolean;
  readonly inScheduledRace: boolean;
  /** A guest whose host is not there any more */
  readonly hostGone: boolean;
  /** How late a spectator is shown the room (ms) */
  readonly viewDelayMs: number;
  hostNowMs(): number;
  setLobbySettings(patch: { traffic: TrafficLevel }): void;
  /** The guests who can show the traffic */
  trafficGuests(): readonly TrafficGuest[];
  trafficPeers(): readonly TrafficPeer[];
  sendTraffic(peerId: string, bytes: Uint8Array<ArrayBuffer>): void;
  sendCityHit(hit: CityHit): void;
  onTraffic: ((bytes: Uint8Array) => void) | null;
  onCityHit: ((peerId: string, hit: CityHit) => void) | null;
}

export interface TrafficFrame {
  /** The frame's time (s), and as much of it as the player's own drive has moved on */
  dtS: number;
  driveDtS: number;
  /** What this player has chosen, and what it comes to now (the autopilot drives through parked cars: none) */
  chosen: TrafficLevel;
  level: TrafficLevel;
  hour: number;
  trackId: string;
  inMenu: boolean;
}

export type TrafficRole = "alone" | "host" | "guest" | "orphan" | "none";

/** A host's page that is out of sight gets no frames: this ticks its traffic on (ms) */
const TICK_MS = 100;
/** A tick that comes late still moves the streets by the time gone, this much at most, a piece at a time (s) */
const LATE_MOST_S = 1.5;
const PIECE_S = 0.24;

export class RoomTraffic {
  role: TrafficRole = "alone";
  readonly guest: GuestTraffic;
  private readonly host: HostTraffic;
  private roomLevel: TrafficLevel = "off";
  private mirroredMs = -Infinity;
  private ticker: Worker | null = null;
  private tickedMs = 0;
  /** The hidden page's ticks have moved the streets since the last frame */
  private ticked = false;
  private last: TrafficFrame | null = null;

  constructor(
    private readonly play: TrafficPlay,
    private readonly link: TrafficLink,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.guest = new GuestTraffic(play);
    this.host = new HostTraffic(play);
    link.onTraffic = (bytes) => {
      if (!link.lobby || link.isHost) return;
      const packet = decodeTraffic(bytes);
      if (!packet) return;
      // Kept for when the host is gone and these streets are this game's to run
      this.roomLevel = packet.level;
      this.guest.receive(packet, link.hostNowMs() - link.viewDelayMs);
    };
    link.onCityHit = (peerId, hit) => {
      if (this.role === "host") this.host.hit(peerId, hit, this.now());
    };
  }

  /** Whether the traffic goes on outside the drive too: it is a room's, and others are looking */
  get busy(): boolean {
    const { link } = this;
    return link.lobby !== null && !link.inScheduledRace && (!link.isHost || link.trafficGuests().length > 0);
  }

  /** How busy these streets are, null while that is the player's own to say: a guest's are as the host has them */
  get shownLevel(): TrafficLevel | null {
    if (this.role === "guest") return this.link.lobby?.settings.traffic ?? this.roomLevel;
    return this.role === "orphan" ? this.roomLevel : null;
  }

  /** Once a frame, with the player and the eye up to date */
  step(frame: TrafficFrame): void {
    const { play, link } = this;
    const { lobby } = link;
    const role: TrafficRole = !lobby ? "alone" : link.inScheduledRace ? "none" : link.isHost ? "host" : link.hostGone ? "orphan" : "guest";
    if (role !== this.role) this.change(role);
    this.last = frame;
    // (a page back in sight: its first frame covers time its ticks have moved the streets by already)
    const dtS = this.ticked ? Math.min(frame.dtS, (this.now() - this.tickedMs) / 1000) : frame.dtS;
    this.ticked = false;
    this.tickedMs = this.now();
    if (role === "guest") {
      this.guest.frame(link.hostNowMs() - link.viewDelayMs, frame.dtS);
      return;
    }
    const guests = role === "host" ? link.trafficGuests() : [];
    if (role === "host") {
      this.gather(frame.trackId, dtS);
      const { player, eye, others } = play.sim;
      if (frame.inMenu) {
        player.on = false;
        if (others.length > 0) [eye.x, eye.z] = [others[0].x, others[0].z];
      }
      if (lobby!.settings.traffic !== frame.chosen && this.tickedMs - this.mirroredMs > 1000) {
        this.mirroredMs = this.tickedMs;
        link.setLobbySettings({ traffic: frame.chosen });
      }
    }
    // (the host's autopilot drives through parked cars, but others are on these streets: theirs stay)
    const level = guests.length > 0 ? frame.chosen : frame.level;
    play.setLevel(role === "none" ? "off" : role === "orphan" ? this.roomLevel : level, frame.hour);
    // (with others on the streets the host's pause, menu or replay stops nothing)
    play.advance(guests.length > 0 ? dtS : frame.driveDtS, lightsClockS());
    if (guests.length > 0) this.send(guests);
    this.tick(guests.length > 0);
  }

  /** The player's physics says that its car hit the body `key` this fast (m/s) */
  hit(key: string, impactMs: number): void {
    if (this.role !== "guest") {
      this.play.hit(key, impactMs);
      return;
    }
    const hit = this.guest.hit(key, impactMs, this.link.hostNowMs() - this.link.viewDelayMs);
    if (hit) this.link.sendCityHit(hit);
  }

  dispose(): void {
    this.tick(false);
    this.link.onTraffic = this.link.onCityHit = null;
    setLightsAhead(0);
  }

  private change(role: TrafficRole): void {
    const { play, guest } = this;
    const was = this.role;
    this.role = role;
    if (was === "host") {
      this.host.reset();
      this.tick(false);
    }
    if (was === "guest") {
      if (role === "none") guest.reset();
      else guest.takeOver(play.sim.eye.x, play.sim.eye.z);
    }
    if (role === "guest") {
      // Its own cars go: from here on the streets are the host's
      guest.reset();
      play.sim.clear();
      play.follow("off");
    }
    if (role === "alone") setLightsAhead(0);
  }

  private gather(trackId: string, dtS: number): void {
    const players: RoomPlayer[] = [];
    for (const peer of this.link.trafficPeers()) {
      if (peer.trackId && peer.trackId !== trackId) continue;
      const box = remoteContactBox(peer.vehicle);
      const [massKg, yawInertiaKgM2] = remoteContactMass(peer.vehicle);
      players.push({
        peerId: peer.peerId,
        x: peer.x + peer.dirX * box.centreAheadM,
        z: peer.z + peer.dirZ * box.centreAheadM,
        dirX: peer.dirX,
        dirZ: peer.dirZ,
        vx: peer.vx,
        vz: peer.vz,
        turnRate: peer.yawRate,
        halfLengthM: box.halfLengthM,
        halfWidthM: box.halfWidthM,
        massKg,
        yawInertiaKgM2,
        flashes: peer.flash,
      });
    }
    this.host.setPlayers(players, dtS);
  }

  private send(guests: readonly TrafficGuest[]): void {
    const { play, link, last } = this;
    // The cars are as the newest step left them, which was this long ago
    const agoS = play.alpha * STEP_S;
    this.host.packets(this.now(), link.hostNowMs() - agoS * 1000, lightsClockS() - agoS, last!.chosen, guests, (peerId, bytes) => link.sendTraffic(peerId, bytes));
  }

  /** Starts or stops the ticker of a host's hidden page. A worker's timers run on where the page's are held back */
  private tick(on: boolean): void {
    if (!on) {
      this.ticker?.terminate();
      this.ticker = null;
      return;
    }
    if (this.ticker || typeof Worker === "undefined" || typeof document === "undefined") return;
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${TICK_MS})`], { type: "text/javascript" }));
    this.ticker = new Worker(url);
    URL.revokeObjectURL(url);
    this.ticker.onmessage = () => {
      if (document.hidden) this.background();
    };
  }

  /** A tick of a hidden page's traffic: the streets go on for the others */
  background(): void {
    const { play, link, last } = this;
    if (this.role !== "host" || !last) return;
    const guests = link.trafficGuests();
    if (guests.length === 0) return;
    const nowMs = this.now();
    this.ticked = true;
    // (all the time gone: streets run slow would have the guests' cars run on ahead and be pulled back)
    const dtS = Math.min((nowMs - this.tickedMs) / 1000, LATE_MOST_S);
    this.tickedMs = nowMs;
    // (the host's own car stands where it was left)
    const { player } = play.sim;
    player.vx = player.vz = player.turnRate = 0;
    player.flashes = false;
    this.gather(last.trackId, dtS);
    for (let left = dtS; left > 1e-3; left -= PIECE_S) play.advance(Math.min(left, PIECE_S), lightsClockS());
    this.send(guests);
  }
}
