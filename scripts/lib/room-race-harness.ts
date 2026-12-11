/**
 * A private room race headless, host and guest in one process (scripts/verify/verify-room-ai.ts and the room AI bench):
 * two MultiplayerSyncManagers joined back to back over a fake WebRTC link with a fixed one-way delay, each side's car
 * on its autopilot, each side's frame stepped as drive-session.ts steps an online race (the room race's clock, the
 * remote cars drawn, contact each side's own half), and the host running the room's AI drivers (room-ai.ts) as the
 * page does.
 */
import { existsSync, readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { MultiplayerSyncManager, type InterpolatedPeerState, type NetworkVehiclePacket } from '../../src/lib/sim/multiplayer-sync';
import { MultiplayerRace, placePeersWhereDrawn, type MultiplayerRaceFrame } from '../../src/lib/sim/race-session';
import { RoomAiHost } from '../../src/lib/sim/room-ai';
import { RoomAiQualifying } from '../../src/lib/sim/room-ai-qualifying';
import { raceRosterOf, racePresenceOf } from '../../src/lib/sim/room-ai-roster';
import { resolvePlayerVsRemoteCar } from '../../src/lib/sim/ai-opponents';
import { evaluatePeerContact } from '../../src/lib/sim/mp-contact';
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
import { createProceduralCircuit } from './flat-track';
import type * as THREE from 'three';

export const FRAME_S = 1 / 60;

/** The circuit, falling back to the in-repo procedural circuit when hosted files aren't here */
export function loadCircuit(trackId: string): { track: BuiltTrackData; root: THREE.Object3D } | null {
  if (process.env.VERIFY_USE_HOSTED_TRACK === '1') {
    const dataPath = `public/tracks/${trackId}/track_data.json`;
    if (existsSync(dataPath)) {
      setActiveTrack(trackId, JSON.parse(readFileSync(dataPath, 'utf8')) as RawTrackJson);
      const track = getActiveTrackData(1200);
      const glb = `public${track.meshUrl}`;
      if (existsSync(glb)) return { track, root: loadGlbGeometry(glb) };
    }
  }
  const proc = createProceduralCircuit({ lengthM: trackId.includes('short') ? 2200 : 3200, numSamples: 1200 });
  return { track: proc.track, root: proc.root };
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
  /** The AI race's seed (default 4242: every run the same race) */
  seed?: number;
}

/** One side of the race: its manager, car, road and room race */
export interface Side {
  mp: MultiplayerSyncManager;
  car: SimulatorCar;
  env: TrackEnvironment;
  race: MultiplayerRace | null;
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

/** A room race set up and ready to step: `step()` one 60 Hz frame on both sides */
export class RoomRaceHarness {
  nowMs = 50_000;
  readonly link: Link;
  readonly host: Side;
  readonly guest: Side | null;
  readonly roomAi = new RoomAiHost();
  readonly roomAiQualifying = new RoomAiQualifying();
  start: RaceStartInfo | null = null;
  /** Page time the room AI took per frame (ms), racing frames only */
  readonly aiMs: number[] = [];
  /** Page time the host's own car took per frame (ms) */
  readonly hostCarMs: number[] = [];
  /** Page time the host's whole frame took (ms), racing frames only: the road, its car, the link, the AI cars, contact */
  readonly hostFrameMs: number[] = [];
  /** The host's link is cut (it left): nothing more goes either way */
  hostGone = false;
  /** The host's car isn't driven (its pause menu): not stepped, a ghost to everyone, off the AI's road */
  hostPaused = false;
  /** The host's next frame step (s), when not one 60 Hz frame (a tab back from the background) */
  protected hostDtS: number | null = null;

  constructor(
    readonly track: BuiltTrackData,
    readonly root: THREE.Object3D,
    readonly opts: RoomRaceOptions,
  ) {
    const clock = () => this.nowMs;
    this.link = new Link(clock, opts.oneWayMs ?? 30);
    this.roomAi.seed = opts.seed ?? 4242;
    const side = (name: string, code: string, color: string): Side => ({
      mp: new MultiplayerSyncManager({ clock }),
      car: autopilotCar(opts.vehicle, track, root),
      env: new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' }),
      race: null,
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
    this.host = side('Host', 'HST', '#ffffff');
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
      ...(opts.qualifyingMinutes !== undefined ? { qualifyingMinutes: opts.qualifyingMinutes } : {}),
      rules: { preset: 'classic', trackLimits: 'off', penalties: true, damage: opts.damage ?? 'reduced', stewards: opts.stewards ?? false },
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
    mp.onRaceFinish = (peer, finish) => s.race?.takeFinish(peer, finish);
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
      if (l && s.race) {
        const { present, retired } = racePresenceOf(l);
        s.race.setPresent(present, retired);
      }
    };
  }

  /** startMpRace, headless */
  protected startSide(s: Side, start: RaceStartInfo): void {
    const mp = s.mp;
    const race = new MultiplayerRace(start, this.track.totalLengthM, mp.localPeerId, { name: s.name, code: s.code, color: s.color }, raceRosterOf(mp.lobby));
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
    }
    s.race = race;
    const rolling = start.startType === 'rolling';
    s.car.resetToStartGrid(rolling, race.gridSlot, rolling ? start.grid.length : undefined, true);
    s.car.aiAutopilot = true;
    race.lapClock.reset(s.car.sMeters);
    if (rolling) race.startRollingFormation(s.car.vxMs);
    if (mp.isHost) this.start = start;
  }

  /** Steps both sides until the guest has the host's clock (pings), then the host starts the race */
  startRace(countdownMs = 1000): RaceStartInfo | null {
    for (let i = 0; i < 90; i++) this.step();
    const start = this.host.mp.startRace(countdownMs);
    for (let i = 0; i < 12; i++) this.step();
    return start;
  }

  /** One frame after a gap of `gapMs` (the host's tab back from the background): the host's frame is given all of it */
  stepAfterGap(gapMs: number): void {
    this.nowMs += gapMs - FRAME_S * 1000;
    this.hostDtS = gapMs / 1000;
    this.step();
    this.hostDtS = null;
  }

  /** One 60 Hz frame: the link delivers what is due, then each side's frame */
  step(): void {
    this.nowMs += FRAME_S * 1000;
    if (!this.hostGone) this.link.pump();
    const t0 = performance.now();
    this.frameOf(this.host);
    if (this.host.frame?.phase === 'racing') this.hostFrameMs.push(performance.now() - t0);
    if (this.guest) this.frameOf(this.guest);
  }

  /** drive-session.ts's frame of an online race, the parts a race needs */
  protected frameOf(s: Side): void {
    const mp = s.mp;
    const race = s.race;
    const frame = race ? (mp.clockSynced ? race.frame(mp.hostNowMs(this.nowMs)) : { phase: 'countdown' as const, lightsOn: 0, countdownS: 0, raceTimeS: 0 }) : null;
    s.frame = frame;
    const racing = frame?.phase === 'racing';
    const roomAi = s === this.host ? this.roomAi.sync(race, frame, { mp, track: this.track, car: s.car, environment: s.env, trackRoot: this.root, trackId: this.opts.trackId, inPitlane: this.inPit }) : null;
    if (s === this.host) this.roomAiQualifying.frame({ mp, carId: this.opts.vehicle as CarId, car: s.car, trackId: this.opts.trackId, weatherPaceScale: () => s.env.weatherPaceScale(s.car) });
    const t0 = performance.now();
    // (drive-session: the car waits in the pause menu, the road and the AI cars go on)
    const driving = !(s === this.host && this.hostPaused);
    const dtS = s === this.host && this.hostDtS !== null ? this.hostDtS : FRAME_S;
    if (driving) s.env.update(FRAME_S, roomAi ? [s.car, ...roomAi.sims()] : [s.car], s.remoteWake);
    else if (roomAi) s.env.update(FRAME_S, roomAi.sims(), s.remoteWake);
    if (driving && (!race || racing)) s.car.step(FRAME_S, {});
    if (s === this.host && racing) this.hostCarMs.push(performance.now() - t0);
    if (race && frame && racing) race.lapClock.update(s.car.sMeters, frame.raceTimeS, race.start.laps, race.flagOut);
    if (race && frame) race.status(frame, s.car.vxMs);
    const interpolated = mp.update(this.nowMs, packetOf(s.car, s, this.opts.vehicle, this.opts.trackId, race, !driving));
    const same = interpolated.filter((p) => !p.bot || (race !== null && p.race?.id === race.start.id));
    placePeersWhereDrawn(same, this.track.projectWorldToTrack, this.track.totalLengthM);
    peerWakeEmitters(this.track, same, s.remoteWake);
    if (roomAi && race && frame) {
      const t1 = performance.now();
      same.push(...this.roomAi.frame({ dtS, hostMs: mp.hostNowMs(this.nowMs), frame, race, players: [...same], hostPaused: !driving, hostSafetyGhost: !driving }, this.nowMs, mp));
      if (racing) this.aiMs.push(performance.now() - t1);
    }
    s.peers = same;
    if (race && frame) race.ingestPeers(same, racing ? frame.raceTimeS : 0);
    // Contact with the other players' cars (and, on a guest, the AI cars): this car's own half
    if (race && frame && driving) {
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
        s.hits.set(p.peerId, (s.hits.get(p.peerId) ?? 0) + 1);
        if (race.start.rules?.stewards) {
          const v = s.car.worldVelocity;
          const closing = v ? Math.hypot(v.x - p.linearVelocity.x, v.z - p.linearVelocity.z) : 0;
          const t = mp.hostNowMs(this.nowMs);
          if (race.stewardHost) race.stewardContact(mp.localPeerId, p.peerId, t, closing, t);
          else mp.sendContact({ type: 'contact', id: race.start.id, other: p.peerId, t, closing: Math.round(closing * 100) / 100 });
        }
      }
    }
    if (race?.stewardHost && racing) {
      const hostMs = mp.hostNowMs(this.nowMs);
      const p = s.car.worldPosition;
      const q = s.car.worldQuaternion;
      const v = s.car.worldVelocity;
      race.stewardIngest(
        mp.localPeerId,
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
  }

  /** The pit lane test drive-session uses (the car's own ground query) */
  readonly inPit = (x: number, z: number, y: number): boolean => {
    const hit = { surface: '' } as { surface: string };
    const q = this.host.car.groundQuery as unknown as { query(x: number, z: number, y: number, out: unknown): boolean } | null;
    return Boolean(q?.query(x, z, y + 0.5, hit as never) && hit.surface === 'pitlane');
  };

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
