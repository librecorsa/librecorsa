/**
 * A private room's AI drivers (Discussion #275), run on the room's host: a few AI cars in the race, from the grid to
 * the flag, never in the room's practice or qualifying (laps there go to the lap boards, and an AI car would give a
 * tow).
 *
 * The cars are a V4 field (`V4AiField`) in room mode in the host's own V4 world, with the host's car (grid place 0) and
 * the other players' cars as bodies (v4-remote-cars.ts): the field runs on the room race's clock (its lights, its
 * rolling start's green, its flag) and races the host's car and the other players' (stand-ins posed where each is
 * drawn) as it races a player's. Guests see each AI car as any player's car: the host sends its state under a reserved
 * id its lobby lists (`publishBots`), and each guest predicts, draws and touches it as it does a player's.
 *
 * V4 resolves every contact in the host's world, once; which cars touch is the room's rules (mp-contact.ts), judged
 * here for each pair each frame and handed to V4 (`judgeContacts`, v4-room-rules.ts). An AI car and the host's car touch
 * as in a solo race. An AI car and another player's car are each side's half, as between two players: V4 moves the AI
 * car alone, against where the player is drawn, and the player's game its own car. Two AI cars touch each other as two
 * players' cars do under the room's rule: never in Ghost mode, not on the opening lap under its ghost, else always.
 *
 * The room race and its AI cars never wait for the host: paused, in a menu, watching or in a replay, its car stands
 * aside in V4 and the world runs on. Where V4 can't run the cars at all the race goes on without them (`RoomAiHost`).
 *
 * Race control weighs contact with an AI car, so the blame lands on the right player, but never calls an AI car
 * (`RaceSteward.setExempt`). The AI cars finish, retire and are classified in the host's result book as any car is; they
 * never prove a driver key and have no safety rating.
 */
import type { CollisionMode, NetworkVehiclePacket, PeerRaceProgress, RaceStartInfo, RoomAiDriver } from '@/lib/net/wire';
import type { InterpolatedPeerState } from './multiplayer-sync';
import type { MultiplayerRace, MultiplayerRaceFrame } from './race-session';
import type { FieldSim, SimulatorCar } from './simulator-car';
import type { RoomCarState, RoomRemoteInput } from './ai-opponents';
import type { V4AiField } from './v4-ai-field';
import type { V4RemoteFeed } from './v4-remote-cars';
import { evaluatePeerContact, type PeerContactVerdict } from './mp-contact';
import { steerAngleOf, wheelRpmOf } from './car-pose';
import { isRoomAiId } from '@/lib/net/wire';
import { roomAiSkillOf } from './room-ai-roster';
import { raceTimeLimitS } from './race-length';
import { stopsRequiredFor } from '@/lib/net/steward/mandatory-stops';
import { flagNow } from '@/lib/net/steward/race-flags';
import { roomLocksAidsInYellow } from '@/lib/sim/race-rules';
import { ROOM_REMOTES, V4RoomRules } from './v4-room-rules';

/** One contact report per pair this often at most (ms), as a player's game sends them */
const CONTACT_REPORT_GAP_MS = 1500;
/**
 * A car standing still (under this speed, m/s) this long into the race (s), which cars pass through now (Ghost mode, the
 * opening lap's ghost): one whose player never left the grid. The AI cars drive on through it, as the players do
 */
const STANDING_MS = 2;
const STANDING_FROM_S = 4;
/** The host's car's grid place in its V4 world */
const HOST_PLACE = 0;

export interface RoomAiSetup {
  /** The V4 field of this race's AI cars, new (`RoomAiHostContext.makeField`) */
  field: V4AiField;
  /** The host's car: it follows V4's car 0 */
  hostCar: Pick<SimulatorCar, 'worldPosition' | 'vxMs'>;
  start: RaceStartInfo;
  /** The lobby's AI drivers for this race (their ids on the grid) */
  roster: readonly RoomAiDriver[];
  localPeerId: string;
  trackId: string;
  /** Is a world point in the pit lane (the page's test for every car) */
  inPitlane: (x: number, z: number, y: number) => boolean;
  /** An AI car went out of the race (wrecked): its id */
  onRetired?: (id: string) => void;
}

/** What the page hands the AI cars each frame of the race */
export interface RoomAiFrame {
  /** How far V4's world has moved on since the last frame (s; v4-sim-clock.ts): 0 while it stands still */
  dtS: number;
  /** The page's own time since the last frame (s), and the frame's time (ms) */
  pageDtS: number;
  nowMs: number;
  /** The host's clock (ms) */
  hostMs: number;
  frame: MultiplayerRaceFrame;
  race: MultiplayerRace;
  /** The other players' cars as drawn now on this circuit (no AI car among them) */
  players: readonly InterpolatedPeerState[];
  /** The host's car is not driven this frame (pause menu, seat panel, a replay): a ghost to everyone, off the AI's road */
  hostPaused: boolean;
  /** The host's car passes through other cars now (mp-contact.ts `LocalContactSafety`: paused, spawn, pit lane, idle) */
  hostSafetyGhost: boolean;
}

interface BotCar {
  id: string;
  driver: RoomAiDriver;
  state: RoomCarState<FieldSim>;
  /** Its grid place in V4 */
  slot: number;
  /** Its finish is in the host's result book */
  filed: boolean;
  retiredSent: boolean;
  /** Passes through every player's car (pit lane, spun or stopped, retired): sent as its hazard bit */
  ghost: boolean;
  /** Last contact report per player (host ms) */
  reportedAt: Map<string, number>;
}

/** The host's AI cars in one room race */
export class RoomAiDrivers {
  readonly field: V4AiField;
  /** The AI drivers' ids, in roster order */
  readonly ids: readonly string[];
  private readonly cars: BotCar[];
  private readonly start: RaceStartInfo;
  private readonly collisions: CollisionMode;
  private readonly aiSimList: FieldSim[];
  private readonly rules = new V4RoomRules();
  /** The grid places the room's rules are judged for: the host's car's and the AI cars' */
  private readonly places: readonly number[];
  /** The pairs of a grid place and another player's car that touch this frame ("1>peer_x") */
  private readonly touching = new Set<string>();
  private frameNow: RoomAiFrame | null = null;
  private going = false;
  private formation = false;
  /** Page time the last update took (ms) */
  lastUpdateMs = 0;
  /** Contacts of each AI car with each other player's car, as V4 recorded them ("bot_1>peer_x") */
  readonly playerContacts = new Map<string, number>();

  constructor(private readonly setup: RoomAiSetup) {
    const { start, roster, field } = setup;
    this.start = start;
    this.collisions = start.collisions;
    this.field = field;
    field.damageLevel = start.rules?.damage ?? 'off';
    // The overtaking aids under a yellow as the room's rules have them (only the open-wheel classes have any)
    field.lockAidsInYellow = roomLocksAidsInYellow('f1', start.rules?.preset);
    // (a timed race's laps are the room's estimate: the stints read it, the room race says when its time is up)
    field.raceLaps = start.laps;
    field.raceMinutes = start.raceMinutes;
    // The room's mandatory stops: the AI cars plan them (none without a pit lane); the host judges every car's
    field.pitStopsRequired = stopsRequiredFor(start.rules?.pitStops, start.laps, true);
    field.startRoomRace({
      standing: start.startType !== 'rolling',
      fieldSize: start.grid.length,
      aiSlots: roster.map((a) => Math.max(0, start.grid.indexOf(a.id))),
      hostSlot: Math.max(0, start.grid.indexOf(setup.localPeerId)),
    });
    field.onRemoteContact = (slot, remote, impactMs) => this.playerContact(slot, remote, impactMs);
    const states = field.roomCars();
    this.cars = roster.map((driver, i) => {
      const state = states[i];
      const peer = state.peer;
      // The field's own car, shown under the room's id and the lobby's name, code, colour and livery
      peer.peerId = driver.id;
      peer.driverCode = driver.code;
      peer.teamColorHex = driver.color;
      peer.name = driver.name;
      peer.liveryId = driver.liveryId;
      peer.trackId = setup.trackId;
      peer.bot = true;
      return { id: driver.id, driver, state, slot: i + 1, filed: false, retiredSent: false, ghost: false, reportedAt: new Map() };
    });
    this.ids = this.cars.map((c) => c.id);
    this.aiSimList = this.cars.map((c) => c.state.sim);
    this.places = [HOST_PLACE, ...this.cars.map((c) => c.slot)];
    // (V4's answer to the first ones says whether it knows them at all: `lost`)
    this.sendRules();
  }

  /** V4 can't run this race's cars: it lacks what a room's race needs, or none of them got into it */
  get lost(): boolean {
    return this.field.roomLost;
  }

  /** The AI car at V4's grid place `slot` (null: none there) */
  idAt(slot: number): string | null {
    return this.cars.find((c) => c.slot === slot)?.id ?? null;
  }

  /** The AI cars' physics (the page's road and wake take them among its cars) */
  sims(): readonly FieldSim[] {
    return this.aiSimList;
  }

  /**
   * One frame of the race, after the other players' cars were drawn for it: the AI cars follow V4 on the room race's
   * clock and file their finishes. Returns the AI cars as the host draws them (with their race progress, for the room
   * race's standings). `judgeContacts` comes after it, once the host's own contacts are judged
   */
  update(f: RoomAiFrame): InterpolatedPeerState[] {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    this.frameNow = f;
    const field = this.field;
    if (f.frame.phase === 'racing' && !this.going) {
      this.going = true;
      const pace = this.start.startType === 'rolling' ? (f.race.rollingTargetPaceMs ?? null) : null;
      this.formation = pace !== null;
      field.roomGo(pace);
    }
    // The room race's rolling start went green (its pole car crossed the line, or it waited long enough)
    if (this.formation && f.race.rollingTargetPaceMs === undefined) {
      this.formation = false;
      field.roomGreen();
    }
    // (a timed race's lap count from the room race once its time is up, race-session.ts `lapsToRun`)
    if (f.frame.phase === 'racing') f.race.lapsToRun(f.frame.raceTimeS);
    field.setRoomClock(f.frame.raceTimeS, f.race.flagOut, f.race.endLaps);
    // The race director's flag as it stands for the players (green again once the green called has come)
    const flag = flagNow(f.race.raceFlag, f.frame.raceTimeS);
    field.setRoomVsc(flag.kind === 'vsc');
    field.setRoomLimit(flag.limitKmh ?? null, f.race.raceFlag?.atS);
    field.setRoomHostOff(f.hostPaused || this.standsInNoWay(f, f.race.lapClock.distM, this.setup.hostCar.vxMs));
    field.setRoomRemotes(this.remotesOf(f));
    // (a car V4 would not take is out of the race; the room's grid waits for nobody)
    field.startWaits(f.pageDtS);
    field.drawnFrameMs = f.nowMs;
    field.update(f.dtS);
    for (const car of this.cars) car.ghost = this.ghostOf(car);
    for (const car of this.cars) this.file(car, f);
    const out: InterpolatedPeerState[] = [];
    for (const car of this.cars) {
      if (car.state.removed) continue;
      const peer = car.state.peer;
      peer.race = this.progressOf(car);
      peer.hazard = car.ghost;
      // (the host's race control and race director read these as each player's packets say them)
      peer.inPit = this.pitLaneNow(car);
      peer.offTrack = car.state.sim.telemetry.offTrack === true;
      // Drawn see-through to the host while it and the host's car pass through each other (the opening lap's ghost, a
      // hazard), as each guest draws it by the same rules
      peer.passThrough = this.hostPairVerdict(car)?.passThrough ?? false;
      peer.yawRateRadS = car.state.sim.yawRateRadS;
      out.push(peer);
    }
    this.lastUpdateMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return out;
  }

  /**
   * The AI cars' state packets, for `MultiplayerSyncManager.publishBots` (none once a car is taken away): each where the
   * host draws it, at the frame's time, as a player's game sends its own car
   */
  packets(): Omit<NetworkVehiclePacket, 'timestampMs' | 'seq' | 'sendDelayMs'>[] {
    return this.cars.flatMap((car) => {
      if (car.state.removed) return [];
      const sim = car.state.sim;
      const { position: p, quaternion: q, linearVelocity: v } = car.state.peer;
      return [
        {
          peerId: car.id,
          driverCode: car.driver.code,
          teamColorHex: car.driver.color,
          ...(car.driver.liveryId ? { liveryId: car.driver.liveryId } : {}),
          name: car.driver.name,
          vehicle: sim.vehicleId,
          trackId: this.setup.trackId,
          pos: [p.x, p.y, p.z],
          quat: [q.x, q.y, q.z, q.w],
          linVel: [v.x, v.y, v.z],
          angVel: [0, sim.yawRateRadS, 0],
          steerAngle: steerAngleOf(sim.steerAngleNorm),
          wheelRPMs: [wheelRpmOf(sim.wheels[0].spinVel), wheelRpmOf(sim.wheels[1].spinVel), wheelRpmOf(sim.wheels[2].spinVel), wheelRpmOf(sim.wheels[3].spinVel)],
          throttle: sim.telemetry.throttle,
          brake: sim.telemetry.brake,
          trackS: sim.sMeters,
          speedKmh: sim.telemetry.speedKmh,
          race: this.progressOf(car),
          hz: car.ghost || undefined,
          pit: this.pitLaneNow(car) || undefined,
          off: sim.telemetry.offTrack || undefined,
        },
      ];
    });
  }

  /** Each AI car's state for the host's race control (its own car's goes in as the page sends it) */
  stewardStates(hostMs: number): { id: string; pkt: Parameters<MultiplayerRace['stewardIngest']>[1] }[] {
    return this.cars.flatMap((car) => {
      if (car.state.removed) return [];
      const sim = car.state.sim;
      const { position: p, quaternion: q, linearVelocity: v } = car.state.peer;
      return [
        {
          id: car.id,
          pkt: {
            timestampMs: hostMs,
            pos: [p.x, p.y, p.z],
            quat: [q.x, q.y, q.z, q.w],
            linVel: [v.x, v.y, v.z],
            angVel: [0, sim.yawRateRadS, 0],
            speedKmh: sim.telemetry.speedKmh,
            brake: sim.telemetry.brake,
            throttle: sim.telemetry.throttle,
            trackS: sim.sMeters,
            race: this.progressOf(car),
            pit: this.pitLaneNow(car),
            off: sim.telemetry.offTrack,
          },
        },
      ];
    });
  }

  private progressOf(car: BotCar): PeerRaceProgress {
    const clock = car.state.clock;
    return {
      id: this.start.id,
      dist: Math.round(clock.distM * 10) / 10,
      fin: clock.finishTimeS,
      laps: clock.finishLaps ?? undefined,
      best: clock.bestLapMs,
      last: clock.lastLapMs,
      cmp: car.state.sim.tireCompound,
      // A timed race once its time is up: the laps this car had done then (every screen's lap count reads it)
      ...(this.timeLimitS !== null && (this.frameNow?.frame.raceTimeS ?? 0) >= this.timeLimitS ? { tu: clock.lapsDoneAt(this.timeLimitS) } : {}),
    };
  }

  /** A timed room race's time (s from the lights); null in a race over laps */
  private get timeLimitS(): number | null {
    return raceTimeLimitS(this.start);
  }

  /** In the pit lane: on a stop, or by the page's test for every car */
  private pitLaneNow(car: BotCar): boolean {
    const p = car.state.sim.worldPosition;
    return car.state.inPit || this.setup.inPitlane(p.x, p.z, p.y);
  }

  /** An AI car no player's car touches now: in the pit lane, spun or stopped, retired */
  private ghostOf(car: BotCar): boolean {
    return car.state.retired || car.state.incident || this.pitLaneNow(car);
  }

  /** A player's car (its race distance and speed) standing where every AI car passes through it: nothing to go round */
  private standsInNoWay(f: RoomAiFrame, distM: number, speedMs: number): boolean {
    if (f.frame.phase !== 'racing' || f.frame.raceTimeS < STANDING_FROM_S || Math.abs(speedMs) >= STANDING_MS) return false;
    return this.collisions === 'off' || (f.race.ghostsOpeningLap && !f.race.openingLapDone(distM));
  }

  /** The other players in this race, as the field's stand-ins take them */
  private remotesOf(f: RoomAiFrame): RoomRemoteInput[] {
    const out: RoomRemoteInput[] = [];
    for (const p of f.players) {
      if (p.bot || p.isAiPeer || isRoomAiId(p.peerId) || p.ghost || p.stale) continue;
      if (p.race?.id !== this.start.id || this.standsInNoWay(f, p.race.dist, p.speedKmh / 3.6)) continue;
      const slot = this.start.grid.indexOf(p.peerId);
      out.push({
        id: p.peerId,
        code: p.driverCode,
        color: p.teamColorHex,
        vehicle: p.vehicle,
        position: p.position,
        quaternion: p.quaternion,
        linearVelocity: p.linearVelocity,
        yawRateRadS: p.yawRateRadS ?? 0,
        speedKmh: p.speedKmh,
        throttle: p.throttle,
        brake: p.brake,
        distM: p.race.dist + (p.race.fin === null ? (p.aheadM ?? 0) : 0),
        pitLane: this.setup.inPitlane(p.position.x, p.position.z, p.position.y),
        slot: slot >= 0 ? slot : this.start.grid.length,
      });
    }
    return out;
  }

  /**
   * After the host's own contacts were judged (`touchOtherPlayers`, its solid cars in `feed`): the other players' cars
   * an AI car touches go to V4 as well, and V4 is told which cars pass through which. Before `feed` goes to V4 itself.
   * `ageS`: how old the players' drawn poses are (s)
   */
  judgeContacts(feed: V4RemoteFeed, ageS: number): void {
    const f = this.frameNow;
    if (!f) return;
    const touching = this.touching;
    touching.clear();
    // (what is in the feed by now, the host's car touches)
    for (let k = 0; k < ROOM_REMOTES; k++) {
      const id = feed.peerAt(k);
      if (id !== null) touching.add(`${HOST_PLACE}>${id}`);
    }
    for (const p of f.players) {
      if (p.bot || p.isAiPeer || isRoomAiId(p.peerId)) continue;
      let any = false;
      for (const car of this.cars) {
        if (car.state.removed || !this.playerPairSolid(car, p, f)) continue;
        touching.add(`${car.slot}>${p.peerId}`);
        any = true;
      }
      if (any) feed.add(p, ageS);
    }
    this.sendRules(feed);
  }

  private sendRules(feed?: V4RemoteFeed): void {
    const rules = this.rules;
    rules.begin();
    // Not driven (or not on the grid at all): the host's car is out of play, and goes on as it was once driven again
    if (this.frameNow?.hostPaused) rules.aside(HOST_PLACE);
    this.cars.forEach((car, i) => {
      if (!(this.hostPairVerdict(car)?.solid ?? false)) rules.apart(HOST_PLACE, car.slot);
      for (let j = i + 1; j < this.cars.length; j++) if (!this.aiPairSolid(car, this.cars[j])) rules.apart(car.slot, this.cars[j].slot);
    });
    if (feed) rules.remotes(feed, this.places, (place, id) => this.touching.has(`${place}>${id}`));
    this.field.setRoomRules(rules.numbers);
  }

  /**
   * Two AI cars touch each other as two players' cars do under the room's rule: never in Ghost mode (`off`); under the
   * opening-lap ghost (`ghost_lap1`, `protected`) not while either is in it (`MultiplayerRace.openingLapDone`, on each
   * car's own lap clock), then only once the pair is first seen clear (`ClearHold`); under full contact (`on`) always,
   * as in an AI race
   */
  private aiPairSolid(ca: BotCar, cb: BotCar): boolean {
    if (this.collisions === 'off') return false;
    const f = this.frameNow;
    if (!f || !f.race.ghostsOpeningLap) return true;
    if (!f.race.openingLapDone(ca.state.clock.distM) || !f.race.openingLapDone(cb.state.clock.distM)) return false;
    const a = ca.state.sim.worldPosition;
    const b = cb.state.sim.worldPosition;
    return !(f.race.clearHold?.blocks(`${ca.id}>${cb.id}`, a.x, a.z, b.x, b.z) ?? false);
  }

  /** The room's rules for the AI car and the host's car this frame, as a player's game judges a pair (null: no frame) */
  private hostPairVerdict(car: BotCar): PeerContactVerdict | null {
    const f = this.frameNow;
    if (!f) return null;
    const ai = car.state.sim;
    const active = f.race.collisionsActiveWith(f.frame, car.id);
    const host = this.setup.hostCar.worldPosition;
    return evaluatePeerContact({
      collisionMode: this.collisions,
      localSafetyGhost: f.hostSafetyGhost,
      peer: { isAiPeer: false, contactReady: true, hazard: car.ghost, inPitlane: this.pitLaneNow(car) },
      race: {
        sameRace: true,
        phase: f.frame.phase,
        collisionsActiveWithPeer: active,
        finished: f.race.lapClock.finishTimeS !== null || car.state.clock.finishTimeS !== null,
        guardBlocked: active && (f.race.clearHold?.blocks(`host>${car.id}`, host.x, host.z, ai.worldPosition.x, ai.worldPosition.z) ?? false),
        guardRammed: false,
      },
    });
  }

  /** The room's rules for the AI car and another player's car this frame, judged as the player's game judges its own */
  private playerPairSolid(car: BotCar, p: InterpolatedPeerState, f: RoomAiFrame): boolean {
    const sameRace = p.race?.id === this.start.id;
    const active = sameRace && f.race.collisionsActiveBetween(f.frame, car.id, p.peerId);
    const at = car.state.sim.worldPosition;
    return evaluatePeerContact({
      collisionMode: this.collisions,
      localSafetyGhost: car.ghost,
      peer: {
        isAiPeer: false,
        contactReady: p.contactReady,
        stale: p.stale,
        desync: p.desync,
        hazard: p.hazard,
        ghost: p.ghost,
        inPitlane: this.setup.inPitlane(p.position.x, p.position.z, p.position.y),
      },
      race: {
        sameRace,
        phase: f.frame.phase,
        collisionsActiveWithPeer: active,
        finished: car.state.clock.finishTimeS !== null || (sameRace && p.race?.fin !== null),
        guardBlocked: active && (f.race.clearHold?.blocks(`${car.id}>${p.peerId}`, at.x, at.z, p.position.x, p.position.z) ?? false),
        guardRammed: false,
      },
    }).solid;
  }

  /**
   * V4 recorded a contact between an AI car and the other player's car in remote slot `remote`: race control hears of
   * it as from the player (the player's own game reports it too), as a call can only be theirs
   */
  private playerContact(slot: number, remote: number, impactMs: number): void {
    const f = this.frameNow;
    const car = this.cars.find((c) => c.slot === slot);
    const peerId = this.rules.peerAt(remote);
    if (!f || !car || peerId === null) return;
    const key = `${car.id}>${peerId}`;
    this.playerContacts.set(key, (this.playerContacts.get(key) ?? 0) + 1);
    if (!f.race.stewardHost || f.frame.phase !== 'racing') return;
    if (f.hostMs - (car.reportedAt.get(peerId) ?? -Infinity) <= CONTACT_REPORT_GAP_MS) return;
    car.reportedAt.set(peerId, f.hostMs);
    f.race.stewardContact(peerId, car.id, f.hostMs, impactMs, f.hostMs);
  }

  /** An AI car's finish into the host's result book, or its retirement */
  private file(car: BotCar, f: RoomAiFrame): void {
    const clock = car.state.clock;
    if (!car.filed && clock.finishTimeS !== null) {
      car.filed = true;
      f.race.takeFinish(car.id, {
        type: 'finish',
        id: this.start.id,
        timeS: clock.finishTimeS,
        penaltyS: 0,
        laps: clock.finishLaps ?? f.race.finalLaps ?? this.start.laps,
        bestLapMs: clock.bestLapMs,
      });
    }
    if (!car.retiredSent && car.state.retired && clock.finishTimeS === null) {
      car.retiredSent = true;
      f.race.retireCar(car.id);
      this.setup.onRetired?.(car.id);
    }
  }
}

/** What the host's page lends its room AI: the manager's lobby and send, its V4 session and the host's car */
export interface RoomAiHostContext {
  mp: {
    readonly isHost: boolean;
    readonly inScheduledRace: boolean;
    readonly lobby: { settings: { aiSkill?: number }; ai?: RoomAiDriver[] } | null;
    readonly localPeerId: string;
    setRoomAiOut(id: string): void;
    publishBots(nowMs: number, packets: ReturnType<RoomAiDrivers['packets']>): void;
  };
  /** The session's V4: it has the host's car, is on its way (the host's page still loads), or won't come */
  v4: 'ready' | 'starting' | 'failed';
  /** A new V4 field of `count` AI cars like the host's (grid places 1 up) at `skill` (0-100), in the host's V4 world */
  makeField: (count: number, skill: number) => V4AiField;
  car: SimulatorCar;
  trackId: string;
  inPitlane: (x: number, z: number, y: number) => boolean;
  /** A race this host stepped out of after its own flag, whose result it still keeps (`MultiplayerRace.keepBook`) */
  kept?: MultiplayerRace | null;
}

/**
 * The host page's room AI from race to race: made when a room race with AI drivers starts on the host (its car on the
 * grid), dropped when that race is over. Nothing else ever makes AI cars in a room: not its practice, not its
 * qualifying.
 *
 * The race waits for nobody: with the host's page still loading at the lights, they go once V4 is there, as the host's own
 * car does. V4 may not run them at all: it failed on this device, is a build without what a room's race needs, or took
 * none of the cars in. Then they are out of the race on every screen, which says so; nothing else drives them.
 *
 * A host who steps out after its own flag leaves the others to finish, but not its AI cars: its V4 world goes on as its
 * practice, or whatever it drives next, and an AI car in there would give its laps a tow. Those still racing retire at
 * once, so the result waits for the players alone
 */
export class RoomAiHost {
  private drivers: RoomAiDrivers | null = null;
  private raceId: string | null = null;
  private car: SimulatorCar | null = null;
  private gaveUp = false;
  /** Page time the last making of the AI cars took (ms): a hitch on the host's first frame of the race */
  lastBuildMs = 0;

  /**
   * The AI cars of the room race on track, made for it on its first frame with V4 there (null: none, none yet, or not
   * the host)
   */
  sync(race: MultiplayerRace | null, frame: MultiplayerRaceFrame | null, ctx: RoomAiHostContext): RoomAiDrivers | null {
    const mp = ctx.mp;
    const want = race && mp.isHost && !mp.inScheduledRace && race.start.grid.some(isRoomAiId) ? race : null;
    if (!want) {
      if (ctx.kept && ctx.kept.start.id === this.raceId) this.retireAll(ctx.kept, mp);
      this.drop();
      this.raceId = null;
      return null;
    }
    if (this.raceId !== want.start.id) {
      this.drop();
      this.raceId = want.start.id;
      this.gaveUp = false;
    }
    if (this.gaveUp) return null;
    const racing = frame?.phase === 'racing';
    if (ctx.v4 === 'failed' || this.drivers?.lost) {
      this.giveUp(want, mp);
      return null;
    }
    if (this.drivers && (this.car === ctx.car || racing)) return this.drivers;
    // A new race, or the host's car changed before the start (the room's class swapped it): the AI cars made in it
    if (ctx.v4 !== 'ready') return this.drivers;
    const roster = (mp.lobby?.ai ?? []).filter((a) => want.start.grid.includes(a.id));
    // (the ones before go first: their grid places in V4 are the new ones')
    this.drop();
    if (roster.length === 0) return null;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    this.car = ctx.car;
    this.drivers = new RoomAiDrivers({
      field: ctx.makeField(roster.length, roomAiSkillOf(mp.lobby?.settings ?? {})),
      hostCar: ctx.car,
      start: want.start,
      roster,
      localPeerId: mp.localPeerId,
      trackId: ctx.trackId,
      inPitlane: ctx.inPitlane,
      onRetired: (id) => mp.setRoomAiOut(id),
    });
    this.lastBuildMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return this.drivers;
  }

  /** The AI cars leave V4's world */
  private drop(): void {
    this.drivers?.field.dispose();
    this.drivers = null;
    this.car = null;
  }

  private giveUp(race: MultiplayerRace, mp: RoomAiHostContext['mp']): void {
    this.gaveUp = true;
    this.drop();
    this.retireAll(race, mp);
    race.sayNoAiDrivers();
  }

  /** The race's AI cars are out of it, for its result and on every screen (one already home keeps its result) */
  private retireAll(race: MultiplayerRace, mp: RoomAiHostContext['mp']): void {
    for (const id of race.start.grid.filter(isRoomAiId)) {
      race.retireCar(id);
      mp.setRoomAiOut(id);
    }
  }

  /** The race on track has AI cars, here or on their way: V4 runs on whatever the host's own car does */
  get running(): boolean {
    return this.raceId !== null && !this.gaveUp;
  }

  /**
   * A frame of the race on the host, after the other players' cars were drawn for it: the AI cars follow V4, their
   * states go to every guest and to race control. Returns them as the host draws them
   */
  frame(f: RoomAiFrame, mp: RoomAiHostContext['mp']): InterpolatedPeerState[] {
    const drivers = this.drivers;
    if (!drivers) return [];
    const peers = drivers.update(f);
    mp.publishBots(f.nowMs, drivers.packets());
    if (f.race.stewardHost && f.frame.phase === 'racing') {
      for (const s of drivers.stewardStates(f.hostMs)) f.race.stewardIngest(s.id, s.pkt, f.hostMs);
    }
    return peers;
  }

  /** Page time the AI cars took this frame (ms) */
  get lastUpdateMs(): number {
    return this.drivers?.lastUpdateMs ?? 0;
  }

  /** The AI cars of the race on track (null: none) */
  get current(): RoomAiDrivers | null {
    return this.drivers;
  }
}
