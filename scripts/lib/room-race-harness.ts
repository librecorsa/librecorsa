/**
 * A private room race headless, host and guest in one process: two MultiplayerSyncManagers joined back to back over a
 * fake WebRTC link with a fixed one-way delay, each side's car on its autopilot, each side's frame stepped as
 * drive-session.ts steps an online race (the room race's clock, the remote cars drawn, contact each side's own half).
 *
 * `RoomRaceHarness`: both players on the TS physics, no AI car on track. `RoomAiRace`: the host on V4 as the page runs it
 * (v4-session.ts), its room's AI drivers in the same V4 world (room-ai.ts), the guest on the TS physics.
 */
import { existsSync, readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { MultiplayerSyncManager, type InterpolatedPeerState, type NetworkVehiclePacket } from '../../src/lib/sim/multiplayer-sync';
import { MultiplayerRace, placePeersWhereDrawn, type MultiplayerRaceFrame } from '../../src/lib/sim/race-session';
import { RoomAiHost } from '../../src/lib/sim/room-ai';
import { RoomAiQualifying } from '../../src/lib/sim/room-ai-qualifying';
import { raceRosterOf, racePresenceOf } from '../../src/lib/sim/room-ai-roster';
import { aiDriversFor, resolvePlayerVsRemoteCar } from '../../src/lib/sim/ai-opponents';
import { evaluatePeerContact } from '../../src/lib/sim/mp-contact';
import { touchOtherPlayers } from '../../src/lib/sim/online-contacts';
import { V4AiField } from '../../src/lib/sim/v4-ai-field';
import { V4FieldCar, V4FieldPlayerCar } from '../../src/lib/sim/v4-field-car';
import { V4GridHold } from '../../src/lib/sim/v4-grid-hold';
import { V4RemoteFeed, V4RemoteIncidentReader } from '../../src/lib/sim/v4-remote-cars';
import { V4SimClock } from '../../src/lib/sim/v4-sim-clock';
import { V4FieldLink } from '../../src/lib/v4-field-link';
import { modellessTrackRoot } from '../../src/lib/modelless-circuit';
import { advanceSessionCar } from '../../src/lib/v4-session-car';
import { steerAngleOf, wheelRpmOf } from '../../src/lib/sim/car-pose';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { TrackEnvironment, peerWakeEmitters } from '../../src/lib/sim/track-environment';
import type { WakeEmitterCar } from '../../src/lib/sim/aero-wake';
import { DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import { getActiveTrackData, setActiveTrack, type BuiltTrackData, type RawTrackJson } from '../../src/lib/track-data';
import { isRoomAiId, type CollisionMode, type LobbySettings, type MpStartType, type RaceStartInfo, type StewardCall } from '../../src/lib/net/wire';
import type { ResultMessage } from '../../src/lib/net/official-result';
import type { VehicleModelId } from '../../src/types/f1';
// (the built-in cars' ids are their models' for the cars these tests drive: lc26, amg-gt3)
import type { CarId } from '../../src/lib/cars/car-registry';
import { loadGlbGeometry } from './glb-geometry';
import { quietLog, startV4Session, v4SessionCar, v4Turn, type V4SessionCar } from './v4-session';
import type * as THREE from 'three';

export const FRAME_S = 1 / 60;

/** The circuit, or null when its files aren't here (a hosted circuit not downloaded). `test_pad` is always here */
export function loadCircuit(trackId: string): { track: BuiltTrackData; root: THREE.Object3D } | null {
  const dataPath = ['public', 'test-content'].map((dir) => `${dir}/tracks/${trackId}/track_data.json`).find((p) => existsSync(p));
  if (!dataPath) return null;
  setActiveTrack(trackId, JSON.parse(readFileSync(dataPath, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  if (!track.meshUrl) return { track, root: modellessTrackRoot(track) };
  const glb = `public${track.meshUrl}`;
  if (!existsSync(glb)) return null;
  return { track, root: loadGlbGeometry(glb) };
}

/** A car as the game sets one up, on its autopilot (a player who drives the line, blind to traffic) */
export function autopilotCar(vehicle: VehicleModelId, track: BuiltTrackData, root: THREE.Object3D): SimulatorCar {
  const car = vehicleModelSpec(vehicle).createSim(track, root);
  car.assistPreset = 'semi_pro';
  car.autoGearbox = true;
  car.aeroPreset = 'balanced';
  car.tireCompound = 'medium';
  car.resetToStartGrid(false);
  car.aiAutopilot = true;
  return car;
}

// ---- A fake WebRTC link with a fixed one-way delay ---------------------------------------------------------------
interface Chan {
  label: string;
  readyState: 'open' | 'closed';
  send(d: string | ArrayBuffer): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
interface Entry {
  remoteId: string;
  pc: { close(): void; onconnectionstatechange: null };
  dc: Chan;
  ctl: Chan;
  gamePeerId?: string;
}
interface Internals {
  rtcPeers: Map<string, Entry>;
  bindControlChannel(entry: Entry, ctl: Chan): void;
  bindDataChannel(remoteId: string, dc: Chan): void;
  becomeGuest(): void;
}

class Link {
  private queue: { at: number; to: Chan; data: string | ArrayBuffer }[] = [];
  constructor(
    private readonly now: () => number,
    readonly oneWayMs: number,
  ) {}
  chan(label: string, to: () => Chan): Chan {
    const link = this;
    return {
      label,
      readyState: 'open',
      send(data) {
        if (this.readyState !== 'open') return;
        link.queue.push({ at: link.now() + link.oneWayMs, to: to(), data });
      },
      close() {
        this.readyState = 'closed';
      },
      onopen: null,
      onclose: null,
      onmessage: null,
    };
  }
  /** Delivers everything due by now, in order */
  pump(): void {
    const t = this.now();
    while (this.queue.length > 0 && this.queue[0].at <= t) {
      const m = this.queue.shift()!;
      if (m.to.readyState === 'open') m.to.onmessage?.({ data: m.data });
    }
  }
}

/** Joins `guest` to `host` over `link`: returns the host's and the guest's end */
function join(host: MultiplayerSyncManager, guest: MultiplayerSyncManager, link: Link): { atHost: Entry; atGuest: Entry } {
  (guest as unknown as Internals).becomeGuest();
  // eslint-disable-next-line prefer-const
  let atHost: Entry, atGuest: Entry;
  atHost = { remoteId: 'room_guest_a', pc: { close() {}, onconnectionstatechange: null }, dc: link.chan('f1-telemetry', () => atGuest.dc), ctl: link.chan('f1-control', () => atGuest.ctl) };
  atGuest = { remoteId: 'room_host', pc: { close() {}, onconnectionstatechange: null }, dc: link.chan('f1-telemetry', () => atHost.dc), ctl: link.chan('f1-control', () => atHost.ctl) };
  for (const [m, e] of [
    [host, atHost],
    [guest, atGuest],
  ] as const) {
    const i = m as unknown as Internals;
    i.rtcPeers.set(e.remoteId, e);
    i.bindDataChannel(e.remoteId, e.dc);
    i.bindControlChannel(e, e.ctl);
  }
  atGuest.ctl.onopen?.();
  return { atHost, atGuest };
}

/** A car's state packet, as drive-session.ts sends the player's */
export function packetOf(car: SimulatorCar, who: { code: string; color: string; name: string }, vehicle: VehicleModelId, trackId: string, race: MultiplayerRace | null, hz: boolean): Omit<NetworkVehiclePacket, 'peerId' | 'timestampMs'> {
  const v = car.worldVelocity;
  const p = car.worldPosition;
  const q = car.worldQuaternion;
  return {
    driverCode: who.code,
    teamColorHex: who.color,
    name: who.name,
    vehicle,
    trackId,
    race: race?.progress(),
    hz: hz || undefined,
    pos: [p.x, p.y, p.z],
    quat: [q.x, q.y, q.z, q.w],
    linVel: v ? [v.x, v.y, v.z] : [0, 0, 0],
    angVel: [0, car.yawRateRadS, 0],
    steerAngle: steerAngleOf(car.steerAngleNorm),
    wheelRPMs: [wheelRpmOf(car.wheels[0].spinVel), wheelRpmOf(car.wheels[1].spinVel), wheelRpmOf(car.wheels[2].spinVel), wheelRpmOf(car.wheels[3].spinVel)],
    throttle: car.telemetry.throttle,
    brake: car.telemetry.brake,
    trackS: car.sMeters,
    speedKmh: car.telemetry.speedKmh,
  };
}

export interface RoomRaceOptions {
  trackId: string;
  vehicle: VehicleModelId;
  aiDrivers: number;
  laps: number;
  startType?: MpStartType;
  collisions?: CollisionMode;
  stewards?: boolean;
  damage?: 'off' | 'reduced' | 'full';
  /** One-way link delay (ms) */
  oneWayMs?: number;
  /** A guest in the race (else the host alone with its AI cars) */
  guest?: boolean;
  aiSkill?: number;
  /** Qualifying before the race (min) */
  qualifyingMinutes?: 0 | 3 | 5 | 10;
  /** A timed race (min) */
  raceMinutes?: number;
  /** The room's mandatory pit stops */
  pitStops?: number;
  /** The AI race's seed (default 4242: every run the same race) */
  seed?: number;
}

/** One side of the race: its manager, car, road and room race */
export interface Side {
  mp: MultiplayerSyncManager;
  car: SimulatorCar;
  env: TrackEnvironment;
  race: MultiplayerRace | null;
  /** A race the host stepped out of, whose result it still keeps (drive-session.ts `keepRaceBook`) */
  kept: MultiplayerRace | null;
  frame: MultiplayerRaceFrame | null;
  /** The other cars as this side drew them last frame */
  peers: InterpolatedPeerState[];
  /** The other players' cars as this side's road takes their wake (drive-session's `remoteWake`, one per client) */
  remoteWake: WakeEmitterCar[];
  /** This side's car touched a remote car (frames), by the other car's id */
  hits: Map<string, number>;
  /** Results as last received or made */
  result: ResultMessage | null;
  calls: StewardCall[];
  name: string;
  code: string;
  color: string;
}

/** A room and its race, host and guest, ready to step */
class RoomRace {
  nowMs = 50_000;
  /** The host's AI drivers' times in the room's qualifying */
  private readonly roomAiQualifying = new RoomAiQualifying();
  readonly link: Link;
  readonly host: Side;
  readonly guest: Side | null;
  start: RaceStartInfo | null = null;
  /** The host's link is cut (it left): nothing more goes either way */
  hostGone = false;

  constructor(
    readonly track: BuiltTrackData,
    readonly root: THREE.Object3D,
    readonly opts: RoomRaceOptions,
    /** The host's car (default: as the guest's, on the TS physics) */
    hostCar?: SimulatorCar,
  ) {
    const clock = () => this.nowMs;
    this.link = new Link(clock, opts.oneWayMs ?? 30);
    const side = (name: string, code: string, color: string, car?: SimulatorCar): Side => ({
      mp: new MultiplayerSyncManager({ clock }),
      car: car ?? autopilotCar(opts.vehicle, track, root),
      env: new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' }),
      race: null,
      kept: null,
      frame: null,
      peers: [],
      remoteWake: [],
      hits: new Map(),
      result: null,
      calls: [],
      name,
      code,
      color,
    });
    this.host = side('Host', 'HST', '#ffffff', hostCar);
    this.guest = opts.guest === false ? null : side('Guest', 'GST', '#00ff00');
    const h = this.host.mp;
    h.hostLocal();
    h.setIdentity({ name: 'Host', code: 'HST', color: '#ffffff' }, opts.vehicle, opts.trackId);
    const settings: Partial<LobbySettings> = {
      trackId: opts.trackId,
      laps: opts.laps,
      collisions: opts.collisions ?? 'on',
      startType: opts.startType ?? 'standing',
      aiDrivers: opts.aiDrivers,
      ...(opts.aiSkill !== undefined ? { aiSkill: opts.aiSkill } : {}),
      ...(opts.raceMinutes !== undefined ? { raceMinutes: opts.raceMinutes } : {}),
      ...(opts.qualifyingMinutes !== undefined ? { qualifyingMinutes: opts.qualifyingMinutes } : {}),
      rules: { preset: 'classic', trackLimits: 'off', penalties: true, damage: opts.damage ?? 'reduced', stewards: opts.stewards ?? false, ...(opts.pitStops ? { pitStops: opts.pitStops } : {}) },
    };
    h.setLobbySettings(settings);
    if (this.guest) {
      this.guest.mp.setIdentity({ name: 'Guest', code: 'GST', color: '#00ff00' }, opts.vehicle, opts.trackId);
      join(h, this.guest.mp, this.link);
    }
    for (const s of this.sides()) this.wire(s);
  }

  sides(): Side[] {
    return this.guest ? [this.host, this.guest] : [this.host];
  }

  /** The manager's events, as LibreCorsaSimulator.tsx hooks them up */
  private wire(s: Side): void {
    const mp = s.mp;
    mp.onRaceStart = (start) => this.startSide(s, start);
    mp.onRaceAbort = (id) => {
      if (s.race?.start.id !== id) return;
      s.race = null;
      mp.leaveRace();
    };
    mp.onRaceFinish = (peer, finish) => (s.race ?? s.kept)?.takeFinish(peer, finish);
    mp.onRaceResult = (r) => {
      s.race?.applyResult(r);
      s.result = r;
    };
    mp.onSteward = (msg) => {
      s.calls.push(msg.call);
      if (s.race && msg.id === s.race.start.id) s.race.applyStewardCall(msg.call);
    };
    mp.onContactReport = (peer, msg) => {
      if (s.race?.stewardHost && msg.id === s.race.start.id) s.race.stewardContact(peer, msg.other, msg.t, msg.closing, mp.hostNowMs());
    };
    mp.onPeerState = (pkt, hostMs) => {
      if (s.race?.stewardHost && pkt.race?.id === s.race.start.id) s.race.stewardIngest(pkt.peerId, pkt, hostMs);
    };
    mp.onLobbyChange = (l) => {
      const race = s.race ?? s.kept;
      if (l && race) {
        const { present, retired } = racePresenceOf(l);
        race.setPresent(present, retired);
      }
    };
  }

  /** startMpRace, headless */
  protected startSide(s: Side, start: RaceStartInfo): void {
    const mp = s.mp;
    const race = new MultiplayerRace(start, this.track.totalLengthM, mp.localPeerId, { name: s.name, code: s.code, color: s.color }, raceRosterOf(mp.lobby), { pitLane: this.track.pitLane != null });
    race.onFinish = (finish) => mp.sendRaceFinish(finish);
    if (mp.isHost) {
      race.collectResults((result) => {
        mp.sendRaceResult(result);
        s.result = result;
      });
      if (start.rules?.stewards)
        race.runStewards((call) => {
          s.calls.push(call);
          mp.sendSteward({ type: 'steward', id: start.id, call });
        }, start.grid.filter(isRoomAiId));
      race.runDirector((call) => mp.sendSteward({ type: 'steward', id: start.id, call }));
    }
    s.race = race;
    const rolling = start.startType === 'rolling';
    s.car.resetToStartGrid(rolling, race.gridSlot, rolling ? start.grid.length : undefined, true);
    s.car.aiAutopilot = true;
    race.lapClock.reset(s.car.sMeters);
    if (rolling) race.startRollingFormation(s.car.vxMs);
    if (mp.isHost) this.start = start;
  }

  /** The race's clock for a side's frame, as drive-session.ts reads it */
  protected raceFrame(s: Side): MultiplayerRaceFrame | null {
    const mp = s.mp;
    s.frame = s.race ? (mp.clockSynced ? s.race.frame(mp.hostNowMs(this.nowMs)) : { phase: 'countdown', lightsOn: 0, countdownS: 0, raceTimeS: 0 }) : null;
    return s.frame;
  }

  /** A room's qualifying, on its host: the AI drivers' times */
  protected qualifyAi(s: Side): void {
    this.roomAiQualifying.frame({ mp: s.mp, carId: this.opts.vehicle as CarId, car: s.car, trackId: this.opts.trackId, weatherPaceScale: () => s.env.weatherPaceScale(s.car) });
  }

  /** The other cars as `s` draws them this frame, its own car sent (`hz`: passed through by everyone) */
  protected drawPeers(s: Side, hz: boolean): InterpolatedPeerState[] {
    const race = s.race;
    const interpolated = s.mp.update(this.nowMs, packetOf(s.car, s, this.opts.vehicle, this.opts.trackId, race, hz));
    const same = interpolated.filter((p) => !p.bot || (race !== null && p.race?.id === race.start.id));
    placePeersWhereDrawn(same, this.track.projectWorldToTrack, this.track.totalLengthM);
    peerWakeEmitters(this.track, same, s.remoteWake);
    return same;
  }

  /** `s`'s car touched `p`'s this frame: race control hears of it, as from drive-session.ts */
  protected touched(s: Side, p: InterpolatedPeerState, closing: number): void {
    const race = s.race;
    s.hits.set(p.peerId, (s.hits.get(p.peerId) ?? 0) + 1);
    if (!race?.start.rules?.stewards) return;
    const t = s.mp.hostNowMs(this.nowMs);
    if (race.stewardHost) race.stewardContact(s.mp.localPeerId, p.peerId, t, closing, t);
    else s.mp.sendContact({ type: 'contact', id: race.start.id, other: p.peerId, t, closing: Math.round(closing * 100) / 100 });
  }

  /** The host's own car for its race control, and race control's work for the frame */
  protected stewards(s: Side): void {
    const race = s.race;
    if (race?.directorHost && s.frame?.phase === 'racing') race.directorTick(s.mp.hostNowMs(this.nowMs));
    if (!race?.stewardHost || s.frame?.phase !== 'racing') return;
    const hostMs = s.mp.hostNowMs(this.nowMs);
    const p = s.car.worldPosition;
    const q = s.car.worldQuaternion;
    const v = s.car.worldVelocity;
    race.stewardIngest(
      s.mp.localPeerId,
      {
        timestampMs: hostMs,
        pos: [p.x, p.y, p.z],
        quat: [q.x, q.y, q.z, q.w],
        linVel: v ? [v.x, v.y, v.z] : [0, 0, 0],
        angVel: [0, s.car.yawRateRadS, 0],
        speedKmh: s.car.telemetry.speedKmh,
        brake: s.car.telemetry.brake,
        throttle: s.car.telemetry.throttle,
        trackS: s.car.sMeters,
        race: race.progress(),
      },
      hostMs,
    );
    race.stewardTick(hostMs);
  }

  /** drive-session.ts's frame of an online race for a player on the TS physics, the parts a race needs */
  protected frameOf(s: Side): void {
    const race = s.race;
    const frame = this.raceFrame(s);
    const racing = frame?.phase === 'racing';
    if (s === this.host) this.qualifyAi(s);
    s.env.update(FRAME_S, [s.car], s.remoteWake);
    s.car.speedLimiterMs = race?.rollingTargetPaceMs;
    if (!race || racing) s.car.step(FRAME_S, {});
    if (race && frame && racing) race.lapClock.update(s.car.sMeters, frame.raceTimeS, race.start.laps, race.flagOut);
    if (race && frame) race.status(frame, s.car.vxMs);
    const same = this.drawPeers(s, false);
    s.peers = same;
    if (race && frame) race.ingestPeers(same, racing ? frame.raceTimeS : 0);
    // Contact with the other players' cars (and, on a guest, the AI cars): this car's own half
    if (race && frame) {
      for (const p of same) {
        if (p.isAiPeer) continue;
        const sameRace = p.race?.id === race.start.id;
        const verdict = evaluatePeerContact({
          collisionMode: race.start.collisions,
          localSafetyGhost: false,
          peer: { isAiPeer: p.isAiPeer, contactReady: p.contactReady, stale: p.stale, desync: p.desync, hazard: p.hazard, ghost: p.ghost, inPitlane: this.inPit(p.position.x, p.position.z, p.position.y) },
          race: {
            sameRace,
            phase: frame.phase,
            collisionsActiveWithPeer: sameRace && race.collisionsActiveWith(frame, p.peerId),
            finished: racing && sameRace && (race.lapClock.finishTimeS !== null || p.race?.fin !== null),
            guardBlocked: false,
            guardRammed: false,
          },
        });
        if (!verdict.solid || !resolvePlayerVsRemoteCar(s.car, p, FRAME_S)) continue;
        const v = s.car.worldVelocity;
        this.touched(s, p, v ? Math.hypot(v.x - p.linearVelocity.x, v.z - p.linearVelocity.z) : 0);
      }
    }
    this.stewards(s);
  }

  /** The pit lane test drive-session uses (the car's own ground query) */
  readonly inPit = (x: number, z: number, y: number): boolean => {
    const hit = { surface: '' } as { surface: string };
    const q = this.host.car.groundQuery as unknown as { query(x: number, z: number, y: number, out: unknown): boolean } | null;
    return Boolean(q?.query(x, z, y + 0.5, hit as never) && hit.surface === 'pitlane');
  };

  /** The host leaves the race after its own flag, the others still racing (LibreCorsaSimulator.tsx `endMpRace`) */
  hostStepsOut(): void {
    this.host.kept = this.host.race;
    this.host.race = null;
  }

  /** The host leaves mid-race: its link closes, as a closed tab's channels do */
  hostLeaves(): void {
    this.hostGone = true;
    const gi = this.guest?.mp as unknown as Internals | undefined;
    const entry = gi?.rtcPeers.get('room_host');
    if (entry) {
      entry.dc.readyState = 'closed';
      entry.dc.onclose?.();
    }
  }
}

/** Two players in a room and its race, both on the TS physics: `step()` one 60 Hz frame on both sides */
export class RoomRaceHarness extends RoomRace {
  /** Steps both sides until the guest has the host's clock (pings), then the host starts the race */
  startRace(countdownMs = 1000): RaceStartInfo | null {
    for (let i = 0; i < 90; i++) this.step();
    const start = this.host.mp.startRace(countdownMs);
    for (let i = 0; i < 12; i++) this.step();
    return start;
  }

  /** One 60 Hz frame: the link delivers what is due, then each side's frame */
  step(): void {
    this.nowMs += FRAME_S * 1000;
    if (!this.hostGone) this.link.pump();
    for (const s of this.sides()) this.frameOf(s);
  }
}

/** What a `RoomAiRace` is made with, besides the room */
export interface RoomAiRaceOptions extends RoomRaceOptions {
  /** The host's V4: as the page has it, gone wrong (`failed`), or one that never comes (`starting`) */
  v4?: 'ready' | 'failed' | 'starting';
  /** World calls the host's sim lacks (an older build) */
  lacks?: readonly string[];
}

/**
 * A room race with AI drivers: the host's car and its AI cars in one V4 world, stepped by the sim worker's core between
 * the page's frames as in the browser, a guest on the TS physics. `step()` one 60 Hz frame
 */
export class RoomAiRace extends RoomRace {
  readonly roomAi = new RoomAiHost();
  /** The host's car isn't driven (its pause menu): it stands aside, a ghost to everyone */
  hostPaused = false;
  /** How the page finds the host's V4 from here on, where it isn't as it is (`RoomAiRaceOptions.v4`) */
  v4Now: RoomAiRaceOptions['v4'];
  /** Page time the host's whole frame took (ms), racing frames only (V4 steps in its worker: not in it) */
  readonly hostFrameMs: number[] = [];
  /** ... of which the AI cars' */
  readonly aiMs: number[] = [];
  private readonly clock = new V4SimClock(0.25);
  private readonly hold = new V4GridHold();
  private readonly feed = new V4RemoteFeed();
  private readonly incidents = new V4RemoteIncidentReader();
  private aiDrawn: InterpolatedPeerState[] = [];
  private driver: V4FieldLink | null = null;

  private constructor(
    track: BuiltTrackData,
    root: THREE.Object3D,
    override readonly opts: RoomAiRaceOptions,
    /** The host's car as V4 is told of it */
    private driven: V4SessionCar,
    private readonly v4: Awaited<ReturnType<typeof startV4Session>>,
  ) {
    super(track, root, opts, driven.car);
    this.v4Now = opts.v4;
  }

  static async create(track: BuiltTrackData, root: THREE.Object3D, opts: RoomAiRaceOptions): Promise<RoomAiRace> {
    const made = v4SessionCar(opts.vehicle as CarId, track, root);
    const env = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' });
    let race: RoomAiRace | null = null;
    const level = () => race?.host.race?.start.rules?.damage ?? 'off';
    const v4 = await startV4Session({ track, root, env, of: () => race?.driven ?? made, damageLevel: level, carContact: () => race?.incidents.carContact, lacks: opts.lacks });
    race = new RoomAiRace(track, root, opts, made, v4);
    for (let i = 0; i < 600 && !v4.play.ready; i++) await race.step();
    if (!v4.play.ready) throw new Error('V4 never had the host\'s car');
    return race;
  }

  /** The host's V4 session and the link its field goes by */
  get play() {
    return this.v4.play;
  }
  get field(): V4AiField | null {
    return this.roomAi.current?.field ?? null;
  }

  /** The host picks another car, in the room */
  swapHostCar(to: V4SessionCar): void {
    this.driven = to;
    this.host.car = to.car;
    to.car.aiAutopilot = true;
    this.play.respawn();
  }

  async close(): Promise<void> {
    await this.v4.close();
  }

  protected override startSide(s: Side, start: RaceStartInfo): void {
    super.startSide(s, start);
    // (a new car on the grid is one on V4 too)
    if (s === this.host) this.play.respawn();
  }

  async startRace(countdownMs = 1000): Promise<RaceStartInfo | null> {
    for (let i = 0; i < 90; i++) await this.step();
    const start = this.host.mp.startRace(countdownMs);
    for (let i = 0; i < 12; i++) await this.step();
    return start;
  }

  /** One frame after a gap of `gapMs` (the host's tab back from the background): the host's frame is given all of it */
  async stepAfterGap(gapMs: number): Promise<void> {
    this.nowMs += gapMs - FRAME_S * 1000;
    await this.step(gapMs / 1000);
  }

  /** One 60 Hz frame: the link delivers what is due, each side's frame, then V4 steps on what the host's page sent */
  async step(hostDtS = FRAME_S): Promise<void> {
    this.nowMs += FRAME_S * 1000;
    if (!this.hostGone) this.link.pump();
    const t0 = performance.now();
    this.hostFrame(hostDtS);
    if (this.host.frame?.phase === 'racing') this.hostFrameMs.push(performance.now() - t0);
    if (this.guest) this.frameOf(this.guest);
    await v4Turn();
  }

  /** The car at grid place `slot` (0: the host's) moved in V4 as it is, `s` m along the lap */
  async move(slot: number, s: number, lateralM: number, speedMs: number): Promise<void> {
    const at = this.track.getSampleAtDistance(((s % this.track.totalLengthM) + this.track.totalLengthM) % this.track.totalLengthM);
    const p = at.position.clone().addScaledVector(at.binormal, lateralM);
    const r = await this.play.controller.fieldCall('place_car', [slot, p.x, p.y, p.z, Math.atan2(at.tangent.x, at.tangent.z), speedMs]);
    if (!r.applied) throw new Error(`V4 did not move car ${slot}`);
  }

  /** drive-session.ts's `makeField` for a room */
  private readonly makeField = (count: number, skill: number): V4AiField => {
    const car = this.host.car;
    const base = ((car as { twin?: unknown }).twin ?? car) as Parameters<typeof V4FieldPlayerCar.ofPlayer>[0];
    const drivers = aiDriversFor(count);
    const link = new V4FieldLink(() => this.play, this.track, quietLog);
    this.driver = link;
    const player = V4FieldPlayerCar.ofPlayer(base, link, car, () => this.play.respawn());
    return new V4AiField(link, this.track, player, drivers, this.host.env, drivers.map((_, i) => V4FieldCar.of(base, i + 1, link)), skill, quietLog, this.opts.seed ?? 4242);
  };

  /** drive-session.ts's frame of a room's host */
  private hostFrame(dtS: number): void {
    const s = this.host;
    const { mp, car } = s;
    const { play } = this;
    const race = s.race;
    const frame = this.raceFrame(s);
    const racing = frame?.phase === 'racing';
    const driving = !this.hostPaused;
    const simDtS = this.clock.frameDt(play.simTimeS(), dtS);
    const v4 = this.v4Now ?? (play.failed !== null ? 'failed' : play.ready ? 'ready' : 'starting');
    const roomAi = this.roomAi.sync(race, frame, { mp, v4, makeField: this.makeField, car, trackId: this.opts.trackId, inPitlane: this.inPit, kept: s.kept });
    this.qualifyAi(s);
    if (driving) {
      const tel = play.controller.sabHud?.getSnapshot();
      s.env.update(simDtS, [car, ...(roomAi?.sims() ?? [])], s.remoteWake);
      play.frame(this.hold.inputsFor({}, !race || racing ? 'free' : 'frozen', tel ? tel.speedKmh / 3.6 : 0, tel ? tel.gear !== 0 : false), dtS, this.nowMs);
      const driver = this.driver === null || this.driver.over ? (this.driver = new V4FieldLink(() => play, this.track, quietLog)) : this.driver;
      driver.drivePlayer(car.aiAutopilot && (!race || racing) ? { vehicle: this.driven.vehicle, line: car.racingLineId ?? 'f1', coolDownCapMs: null, capMs: race?.rollingTargetPaceMs } : null, play.stats.spawns);
      if (!race || racing) advanceSessionCar(car, () => play.followPose, simDtS, {});
    } else if (this.roomAi.running) {
      s.env.update(simDtS, roomAi?.sims() ?? [], s.remoteWake);
      play.frame({}, dtS, this.nowMs);
    }
    if (race && frame && racing) race.lapClock.update(car.sMeters, frame.raceTimeS, race.start.laps, race.flagOut);
    if (race && frame) race.status(frame, car.vxMs);
    const same = this.drawPeers(s, !driving);
    const kept = s.kept;
    if (kept && !kept.keepBook(mp.hostNowMs(this.nowMs), same.filter((p) => p.race?.id === kept.start.id))) s.kept = null;
    this.incidents.drain(
      play.controller.transport?.view,
      this.feed,
      (id, impactMs) => {
        const p = [...same, ...this.aiDrawn].find((q) => q.peerId === id);
        if (p && racing) this.touched(s, p, impactMs);
      },
      (place) => roomAi?.idAt(place) ?? null,
    );
    this.feed.begin();
    this.stewards(s);
    this.aiDrawn = [];
    if (roomAi && race && frame) {
      const t1 = performance.now();
      this.aiDrawn = this.roomAi.frame({ dtS: simDtS, pageDtS: dtS, nowMs: this.nowMs, hostMs: mp.hostNowMs(this.nowMs), frame, race, players: [...same], hostPaused: !driving, hostSafetyGhost: !driving }, mp);
      same.push(...this.aiDrawn);
      if (racing) this.aiMs.push(performance.now() - t1);
    }
    s.peers = same;
    if (race && frame) race.ingestPeers(same, racing ? frame.raceTimeS : 0);
    const p = car.worldPosition;
    const v = car.worldVelocity ?? { x: 0, z: 0 };
    touchOtherPlayers(
      car,
      same,
      {
        dtS,
        driving,
        collisionMode: race ? race.start.collisions : 'on',
        localSafetyGhost: !driving,
        race,
        frame,
        guard: null,
        guardSelf: { x: p.x, z: p.z, vx: v.x, vz: v.z, brake: car.telemetry.brake },
        inPitlane: this.inPit,
        v4Feed: { feed: this.feed, ageS: 0 },
      },
      v,
    );
    roomAi?.judgeContacts(this.feed, 0);
    play.setRemoteCars(this.feed.end());
  }
}
