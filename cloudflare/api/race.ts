/**
 * The race server: one Durable Object per scheduled race (src/lib/net/race-schedule.ts). A scheduled race has no
 * host, so this stands in for one: it keeps the lobby, tells everyone the grid shortly before the lights, answers
 * clock pings so every car's lights run on its clock, and passes each car's state on to the others.
 *
 * It speaks the game's own multiplayer messages (src/lib/net/wire.ts), as a room's host does over WebRTC, so the game
 * follows it with the code that follows a host:
 *   client -> server  { ctl: hello | identify | ping | pong | finish | leave, from }   and car state packets (binary, state-codec.ts)
 *   server -> client  { t: "welcome", now, startsMs, index }, then { ctl: lobby | start | pong | result, from: "race_server" },
 *                     the other cars' state packets, every SERVER_RELAY_INTERVAL_MS in one bundle per car (state-relay.ts),
 *                     and their pings and pongs (each car measures its delay to each other)
 *                     { t: "closed" | "full" | "started" | "taken" | "bad" | "update" } when it won't take the socket,
 *                     { t: "banned" } when the car's name, driver key or player account is barred (driver_bans)
 *                     { t: "noTime" } after its hello, when the race is only for drivers with a qualifying time (Race C)
 *                     and its name has none
 *                     ("update": the game is another version than this server's, PROTOCOL_VERSION, which it says in `v`,
 *                     or it races on another physics revision (its socket's `sim`, v4-realism.ts `roomSimRevision`),
 *                     or a timed race, Race C, has a game whose socket doesn't say `timed=1` and
 *                     `pits=1`: one that knows timed races, and has its crew in them)
 * Only the server ever sends a lobby, a start or a result. A socket speaks for one car: the id it connected with.
 *
 * The official result (src/lib/net/official-result.ts): each car reports its finish once; the server keeps the reports
 * in its storage (it can be evicted mid-race), sends the result as they come in, and makes it final when the whole grid
 * is in or 90 s after the first finish (a timed race: up to a lap and a half after), then stores it on D1 (results.ts). A name counts there only when the car proved
 * it with its driver key (`identify`, kept as its SHA-256 only); a finisher under a name nobody holds claims it then.
 *
 * Race control (src/lib/net/steward, #251): every car's state and contact report goes to the race's steward, whose
 * calls go to every car and into the result (its penalties added to the car's own, a disqualified car last, a car
 * taken out off everyone's road). STEWARD_MODE says what it may do: "log" (the default) judges and logs every
 * incident to D1 for the owner's review (/admin) and applies nothing; "enforce" applies its calls; "off" runs none.
 * Race control's storage writes never hold up the relay for long (a Durable Object holds every outgoing message, car
 * states too, until a write before it is confirmed): its counts and its advice (warnings, investigations, no further
 * action) are stored every STEWARD_SAVE_MS without holding anything back, and lost for at most that long to an eviction
 * (the numbering skips ahead on a restore, race-steward.ts). A binding call (a penalty, disqualification, the pits,
 * removal, the ghost) is stored with the result's tallies before any car hears it, at most once per
 * STEWARD_CALL_WRITE_MS for all the calls of that time. Its blue flags (blue-flag-rule.ts: a lapped car holding up the
 * car lapping it is warned, then given 5 s) are applied in "log" as in "enforce"; BLUE_FLAGS "off" turns them off. A
 * game from before them drops their calls, and still gets their penalty in the result. Incidents go to the log in batches (INCIDENT_WRITE_MS).
 * The safety rating (src/lib/net/safety-rating.ts) is counted at the final result, once per race and driver, for the
 * drivers who proved their key (`identify`). The ghosts (safety-rating.ts), each behind a switch: with SAFETY_GHOSTS
 * "on" and race control enforcing, a driver on the safety ghost (under the ghost line, until back over its exit line)
 * races as a ghost, and their own copy of the lobby says what takes them off it; with SAFETY_PROBATION "on", so does a
 * driver with fewer than three rated races or no proven key. A lone entrant races nobody, so is never ghosted.
 *
 * Sockets come through the Worker (GET /api/races/next, or /api/races/<n> to get back into a race under way), which
 * works out the slot from its own clock and passes it on in the query; nobody reaches this object directly.
 *
 * Splits (src/lib/net/race-splits.ts): a race whose room is full opens Split 2, 3… of itself, each in an object of its
 * own (`split` in the query). Asked with `spill` (the Worker does), a full split takes no socket: it answers
 * SPILL_STATUS, marks itself as spilled, and the Worker asks the next split. A car getting back into a race under way
 * that a spilled split doesn't know is sent on the same way. Without `spill` (the last split) a full race refuses as
 * it always did. The welcome and the lobby say which split a car is in and how many it seats (`split`, `seats`): a
 * game that reads neither still races in its split.
 *
 * Race A, B and C (src/lib/net/race-series.ts): the race's number says which of the three it is. The grid is drawn from
 * the race's own qualifying board (its `combo`; Race A, on a new pair every start, from the pair's open board), Race C's required pit stop is judged by race control in every
 * STEWARD_MODE, and when a car left the race and why (it quit, its connection was lost, race control took it out, or it
 * was still running when the result closed) is stored with the result, beside the championship points of the finishers.
 *
 * Which circuit and car the race is on is this server's word (series-rotation.ts): worked out once, when the race is
 * first asked for, and kept with it, so the welcome, the lobby, a look at the next race and the grid all say the same.
 * A race kept by a server from before that (no pair stored: the 20-minute slots) takes nobody and closes at its alarm.
 */
import { RACE_COUNTDOWN_MS, RACE_JOIN_CUTOFF_MS, RACE_SCHEDULE_VERSION, raceSlot } from "../../src/lib/net/race-schedule";
import { isRaceMinutes } from "../../src/lib/sim/race-length";
import { ghostsOpeningLap } from "../../src/lib/sim/mp-contact";
import { DRIVER_PACE, type ScheduledRace } from "../../src/lib/net/race-rotation";
import { raceOf } from "../../src/lib/net/series-rotation";
import { RACE_A_SPECIAL_TIMES } from "../../src/lib/net/race-a-deal";
import { isQualifyingId, isRaceSeriesId, RACE_SERIES } from "../../src/lib/net/race-series";
import { lapPhysicsVersion } from "../../src/lib/sim/lap-types";
import { roomSimRevision } from "../../src/lib/sim/v4-realism";
import { addFinish, finishProblem, newResultBook, resultCloseMs, resultDue, resultMessage, setStewardTally, type FinishMessage, type ResultBook } from "../../src/lib/net/official-result";
import { raceSeatsOn, MAX_CARS } from "../../src/lib/net/grid-slots";
import { SERVER_RELAY_INTERVAL_MS, StateRelay } from "../../src/lib/net/state-relay";
import { RaceSteward, type StewardConfig, type StewardIncident, type StewardSnapshot } from "../../src/lib/net/steward/race-steward";
import { MAX_PIT_STOPS, MISSED_STOP_S } from "../../src/lib/net/steward/mandatory-stops";
import type { StewardCall, StewardCallKind } from "../../src/lib/net/wire";
import { nextSafetyStanding, safetyExit, safetyGhostReason, SR_START, type GhostSwitches, type SafetyStanding } from "../../src/lib/net/safety-rating";
import { accountsOfKeys } from "./name-proof";
import { PAIR_HEADER, SPILL_HEADER, SPILL_STATUS, splitOf, splitRaceId, storedSplitRaceId } from "../../src/lib/net/race-splits";
import {
  MAX_STATE_BYTES,
  MAX_STATE_PACKETS_PER_S,
  PEER_ID_RE,
  PROTOCOL_VERSION,
  StateInfoMemory,
  decodeState,
  dedupeDriverCodes,
  isVehicleAllowed,
  normalizeDriverCode,
  sanitizeControl,
  sanitizePacket,
  startTypeForClass,
  vehicleClassOf,
  type LobbyPlayer, type LobbyState, type OfficialResultRow, type RaceStartInfo, type VehicleRule } from "../../src/lib/net/wire";
import { foldVehicleModelId, isVehicleModelId, type VehicleModelId } from "../../src/types/f1";
import { nameProblem } from "../../src/lib/net/name-filter";
import { driverNameKey, sha256Hex } from "./board";
import { storeRaceResult, type LeftReason, type RaceEntrant } from "./results";
import { workers, type D1Database, type D1PreparedStatement, type DurableObjectState, type Env, type ServerSocket } from "./types";

export const RACE_SERVER_ID = "race_server";
/** The physics revision a game's socket must say (`sim`): this server's V4 revision */
const RACE_SIM = String(roomSimRevision(0, true));
/** Most cars in a race; fewer on a circuit whose grid has fewer slots (`seats`) */
export const MAX_RACERS = MAX_CARS;
/** Names a look at the next race gives (the count covers everyone) */
const MAX_PEEK_NAMES = 6;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_MESSAGE_CHARS = 16 * 1024;
/** As a room's host: more than this per second from one car is a flood, and the excess is dropped (state: wire.ts) */
const MAX_CONTROL_PER_S = 40;
/** An entrant silent this long when the grid is made has gone (the game keeps its socket alive with auto-response pings) */
const GONE_AFTER_MS = 12_000;
/** Race control's counts and advisory calls go to storage this often while the race runs, unconfirmed (ms) */
export const STEWARD_SAVE_MS = 15_000;
/** Race control's binding calls are stored, then sent, at most this often (ms): one write for every call of that time */
const STEWARD_CALL_WRITE_MS = 250;
/** Race control's incidents go to the log at most this often (ms) */
const INCIDENT_WRITE_MS = 2_000;
/** The calls that change a car's race or the result: stored before any car hears them */
const BINDING_CALLS: ReadonlySet<StewardCallKind> = new Set<StewardCallKind>(["time_penalty", "dq", "pits", "removed", "ghost"]);
/**
 * The room closes this long after the lights: a lap is never more than a few minutes, plus time to read the results. A
 * timed race (Race C): its time, the leader's last lap and a lapped car's after it, and the results
 */
const roomLifeMs = (race: Pick<RaceStartInfo, "laps" | "raceMinutes">) =>
  (isRaceMinutes(race.raceMinutes) ? race.raceMinutes + 20 : race.laps * 4 + 10) * 60_000;
/** A lap under 60 % of the race's planned lap (the car's ideal lap there, at a good pace) is not believable */
const minLapS = (pair: Pick<ScheduledRace, "lapS">) => 0.6 * pair.lapS * DRIVER_PACE;
/**
 * Lights out on the race clock, as every car counts it (race-session.ts): five red lights a second apart, then the
 * hold (a rolling start goes at the first light). Race control's race times, ghost ends among them, start here.
 */
const lightsOutMs = (race: RaceStartInfo) => (race.startType === "rolling" ? race.lightsStartHostMs : race.lightsStartHostMs + 5 * 1000 + race.holdMs);

interface Entrant {
  peer: string;
  token: string;
  /** Set by its hello: without one it is connected but not yet in the lobby */
  name?: string;
  code?: string;
  color?: string;
  vehicle?: LobbyPlayer["vehicle"];
  trackId?: string;
  joinedMs: number;
  /** Its driver key was taken (one try per socket) */
  identified?: boolean;
  /** True when the entrant's last reported car violated this race's required vehicle/class */
  vehicleMismatch?: boolean;
  /** Its safety rating, once its driver key is known (identify) */
  sr?: number;
  /** Its standing for the ghosts (safety-rating.ts), with the rating */
  standing?: SafetyStanding;
}

function asRequestedVehicle(raw: string | null): VehicleModelId | undefined {
  if (!raw) return undefined;
  const v = foldVehicleModelId(raw);
  return isVehicleModelId(v) ? v : undefined;
}

function ruleForPair(pair: Pick<ScheduledRace, "vehicle">): VehicleRule {
  return { carClass: vehicleClassOf(pair.vehicle), vehicle: pair.vehicle };
}

/** The slot length (s) a slot's numbers stand for */
const slotSecondsOf = (slot: { index: number; startsMs: number }): number => Math.round(slot.startsMs / slot.index / 1000);

/**
 * What the game is told of the race's pair: the welcome's `race`, and a look at the next race's. `fixedSetup` only when
 * the race runs the car's own setup, so a race on the drivers' own setups reads as before; a game older than the rule
 * ignores it and still races (on its own setup: nothing here checks a car's setup). `series`, `combo` (its qualifying
 * board), `pitStops`, `timeScale` and `timeOfDay` for Race A, B and C
 */
export function publicPair(pair: ScheduledRace): Omit<ScheduledRace, "index" | "startsMs" | "lapS"> {
  return {
    trackId: pair.trackId,
    vehicle: pair.vehicle,
    ...(pair.car !== undefined ? { car: pair.car } : {}),
    // (a timed race: its time, the laps an estimate a build from before timed races shows)
    laps: pair.laps,
    ...(pair.raceMinutes !== undefined ? { raceMinutes: pair.raceMinutes } : {}),
    weekly: pair.weekly,
    week: pair.week,
    ...(pair.fixedSetup === true ? { fixedSetup: true as const } : {}),
    ...(pair.series !== undefined ? { series: pair.series } : {}),
    ...(pair.combo !== undefined ? { combo: pair.combo } : {}),
    ...(pair.pitStops !== undefined ? { pitStops: pair.pitStops } : {}),
    ...(pair.timeScale !== undefined ? { timeScale: pair.timeScale } : {}),
    ...(pair.timeOfDay !== undefined ? { timeOfDay: pair.timeOfDay } : {}),
  };
}

/** A car on the grid as it raced: kept at the start, for the results and for a car back on a new socket */
interface GridName {
  name: string;
  code: string;
  color?: string;
  /** Its time on the race's qualifying board when the grid was made (ms) */
  quali?: number;
}

/** A car that left the race before its flag: it said so, or its connection went. Race time (s) */
interface Leave {
  why: "quit" | "lost";
  atS: number;
}

interface Meta {
  index: number;
  startsMs: number;
  /** The race's circuit, car and laps, fixed when it was first asked for; absent in a race kept from before (legacy) */
  pair?: ScheduledRace;
  /** Which split of the race this object runs (absent: 1, the race's first room) */
  split?: number;
}

/** Where a socket is asked to go: its split, and whether a full split may send it on (`spill`) rather than refuse it */
export interface SplitPlace {
  split?: number;
  spill?: boolean;
}

/** What `connect` did: took the socket (or refused it), or sends it on to the next split without taking it */
export type ConnectOutcome = "taken" | "next";

/** A race's pair handed on from the split before (PAIR_HEADER), when it is one for this slot */
function pairFromHeader(raw: string | null, index: number): ScheduledRace | undefined {
  if (!raw || raw.length > 2048) return undefined;
  try {
    const p = JSON.parse(raw) as Partial<ScheduledRace>;
    if (
      p &&
      p.index === index &&
      typeof p.startsMs === "number" &&
      typeof p.trackId === "string" &&
      typeof p.vehicle === "string" &&
      isVehicleModelId(p.vehicle) &&
      typeof p.laps === "number" &&
      Number.isInteger(p.laps) &&
      p.laps >= 1 &&
      typeof p.lapS === "number" &&
      typeof p.weekly === "boolean" &&
      typeof p.week === "string" &&
      (p.car === undefined || typeof p.car === "string") &&
      (p.raceMinutes === undefined || isRaceMinutes(p.raceMinutes)) &&
      (p.fixedSetup === undefined || p.fixedSetup === true) &&
      (p.series === undefined || isRaceSeriesId(p.series)) &&
      (p.combo === undefined || (typeof p.combo === "string" && isQualifyingId(p.combo))) &&
      (p.pitStops === undefined || (Number.isInteger(p.pitStops) && p.pitStops >= 1 && p.pitStops <= MAX_PIT_STOPS)) &&
      (p.timeScale === undefined || (typeof p.timeScale === "number" && Number.isFinite(p.timeScale) && p.timeScale > 0)) &&
      (p.timeOfDay === undefined || RACE_A_SPECIAL_TIMES.includes(p.timeOfDay))
    ) {
      return p as ScheduledRace;
    }
  } catch {
    // Not JSON: this split works the pair out itself
  }
  return undefined;
}

function entrantOf(ws: ServerSocket): Entrant | null {
  const a = ws.deserializeAttachment() as Entrant | null;
  return a && typeof a === "object" && typeof a.peer === "string" ? a : null;
}

function send(ws: ServerSocket, text: string | ArrayBuffer): void {
  try {
    ws.send(text);
  } catch {
    // The socket closed meanwhile
  }
}

function close(ws: ServerSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already closed
  }
}

export class RaceServer {
  /** Per socket, in memory: when it was last heard from, and its messages in the current second */
  private heard = new WeakMap<ServerSocket, number>();
  private rates = new WeakMap<ServerSocket, { windowStartMs: number; state: number; control: number }>();
  /** Per socket, in memory: its car's name, car and race progress, which its binary state carries only every so often */
  private stateInfo = new WeakMap<ServerSocket, StateInfoMemory>();
  /** The race once the grid is made (also in storage: every lobby after the start must carry it) */
  private race: RaceStartInfo | null | undefined;
  private meta: Meta | null | undefined;
  /** The finish reports (also in storage), and the cars that have sent their state in the race (also in storage) */
  private book: ResultBook | null | undefined;
  private seen: Set<string> | undefined;
  /** Cached DO storage entries to avoid redundant SQLite reads on peek/connect/identify/logIncidents/finalize */
  private spilled: boolean | undefined;
  private keys: Record<string, string> | undefined;
  private names: Record<string, GridName> | undefined;
  private tokens: Record<string, string> | undefined;
  /** The cars that left the race before their flag (also in storage) */
  private leaves: Record<string, Leave> | undefined;
  /** Last steward snapshot JSON written to storage: skips unchanged advisory writes */
  private lastStewardJson: string | null = null;
  /** Each car's latest race distance (m), to order the cars still out; in memory only (lost: the grid orders them) */
  private dist = new Map<string, number>();
  /** Race control once the race is on (its calls and counts also in storage; the cars' states in memory only) */
  private steward: RaceSteward | null | undefined;
  /** When race control's state was last stored at all, and last stored confirmed before binding calls (race clock ms) */
  private stewardSavedMs = -Infinity;
  private stewardStoredMs = -Infinity;
  /** Race control's calls not sent yet: binding calls wait for their write, and the calls after them wait with them */
  private heldCalls: StewardCall[] = [];
  /** Race control's incidents not logged yet, when they were last logged (race clock ms), and the log write under way */
  private incidentLog: StewardIncident[] = [];
  private incidentLoggedMs = -Infinity;
  private incidentWrite: Promise<void> = Promise.resolve();
  /** The cars' states of this tick, sent to everyone in one bundle each every SERVER_RELAY_INTERVAL_MS */
  private relayed = new StateRelay<ServerSocket>();
  private flushDue = false;
  private lastFlushMs = -Infinity;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
    private readonly now: () => number = Date.now,
    /**
     * Runs the next relay tick after `ms`. "inline": every packet is passed on as it comes, in a bundle of its own (the
     * headless checks, which run on the test's clock)
     */
    private readonly schedule: ((run: () => void, ms: number) => void) | "inline" = (run, ms) => void setTimeout(run, ms),
  ) {
    // Plain-text "ping"/"pong" keepalives are answered at the edge without waking the Durable Object;
    // JSON clock-sync messages (`{ ctl: { type: "ping", t0 } }`) pass through untouched.
    if (typeof workers.WebSocketRequestResponsePair === "function") {
      state.setWebSocketAutoResponse(new workers.WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  async fetch(request: Request): Promise<Response> {
    // A look from someone deciding whether to join (GET /api/races/waiting): no socket, and nothing stored
    if (new URL(request.url).searchParams.get("peek") === "1") {
      return new Response(JSON.stringify(await this.peek()), { headers: { "Content-Type": "application/json" } });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const q = new URL(request.url).searchParams;
    // A game of another version (or on the old schedule, or another physics revision) is told so before anything else,
    // whichever race it asked for
    if (q.get("v") !== String(PROTOCOL_VERSION) || q.get("sched") !== String(RACE_SCHEDULE_VERSION) || q.get("sim") !== RACE_SIM) {
      const pair = new workers.WebSocketPair();
      this.state.acceptWebSocket(pair[1], ["refused"]);
      send(pair[1], JSON.stringify({ t: "update", v: PROTOCOL_VERSION }));
      close(pair[1], 4000, "update");
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
    }
    const index = Number(q.get("slot"));
    const slotS = Number(q.get("slotS"));
    if (!Number.isInteger(index) || index < 1 || !Number.isFinite(slotS) || slotS < 10) return new Response("Bad slot", { status: 400 });
    const split = splitOf(q.get("split"));
    const slot: Meta = { ...raceSlot(index, slotS), split, ...(split > 1 ? { pair: pairFromHeader(request.headers.get(PAIR_HEADER), index) } : {}) };
    const pair = new workers.WebSocketPair();
    const outcome = await this.connect(pair[1], q.get("peer") ?? "", q.get("token") ?? "", slot, q.get("v"), q.get("vehicle"), q.get("sched"), {
      split,
      spill: q.get("spill") === "1",
    }, q.get("timed") === "1", q.get("pits") === "1", q.get("sim"));
    if (outcome === "next") {
      // Not here: the Worker asks the next split, with this race's pair
      const meta = await this.getMeta();
      const headers: Record<string, string> = { [SPILL_HEADER]: "1" };
      if (meta?.pair) headers[PAIR_HEADER] = JSON.stringify(meta.pair);
      return new Response(null, { status: SPILL_STATUS, headers });
    }
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  private async getMeta(slot?: Meta): Promise<Meta | null> {
    if (this.meta === undefined) this.meta = (await this.state.storage.get<Meta>("meta")) ?? null;
    if (!this.meta && slot) {
      this.meta = {
        index: slot.index,
        startsMs: slot.startsMs,
        pair: slot.pair ?? raceOf(slot.index, slotSecondsOf(slot)),
        ...((slot.split ?? 1) > 1 ? { split: slot.split } : {}),
      };
      await this.state.storage.put("meta", this.meta);
      // The grid is made a little before the lights
      await this.state.storage.setAlarm(slot.startsMs - RACE_COUNTDOWN_MS);
    }
    return this.meta;
  }

  private async getRace(): Promise<RaceStartInfo | null> {
    if (this.race === undefined) this.race = (await this.state.storage.get<RaceStartInfo>("race")) ?? null;
    return this.race;
  }

  private async getBook(): Promise<ResultBook | null> {
    if (this.book === undefined) this.book = (await this.state.storage.get<ResultBook>("book")) ?? null;
    return this.book;
  }

  private async getSeen(): Promise<Set<string>> {
    this.seen ??= new Set((await this.state.storage.get<string[]>("seen")) ?? []);
    return this.seen;
  }

  private async getKeys(): Promise<Record<string, string>> {
    this.keys ??= (await this.state.storage.get<Record<string, string>>("keys")) ?? {};
    return this.keys;
  }

  private async getNames(): Promise<Record<string, GridName>> {
    this.names ??= (await this.state.storage.get<Record<string, GridName>>("names")) ?? {};
    return this.names;
  }

  private async getTokens(): Promise<Record<string, string>> {
    this.tokens ??= (await this.state.storage.get<Record<string, string>>("tokens")) ?? {};
    return this.tokens;
  }

  private async getLeaves(): Promise<Record<string, Leave>> {
    this.leaves ??= (await this.state.storage.get<Record<string, Leave>>("leaves")) ?? {};
    return this.leaves;
  }

  /** The car left the race before its flag. One that said it quits stays that way when its socket closes after it */
  private async noteLeave(peer: string, why: Leave["why"], nowMs: number): Promise<void> {
    const race = await this.getRace();
    const book = await this.getBook();
    if (!race || !book || book.final || book.reports[peer] || !race.grid.includes(peer)) return;
    const leaves = await this.getLeaves();
    if (leaves[peer] && (why === "lost" || leaves[peer].why === "quit")) return;
    leaves[peer] = { why, atS: Math.max(0, Math.round((nowMs - lightsOutMs(race)) / 100) / 10) };
    await this.state.storage.put("leaves", leaves);
  }

  /** The car is back in the race: it hasn't left after all */
  private async forgetLeave(peer: string): Promise<void> {
    const leaves = await this.getLeaves();
    if (!leaves[peer]) return;
    delete leaves[peer];
    await this.state.storage.put("leaves", leaves);
  }

  /** Last time this socket was heard from (ms): either an application message or an edge auto-response ping */
  private lastHeard(ws: ServerSocket): number | undefined {
    const msgMs = this.heard.get(ws);
    const autoMs = this.state.getWebSocketAutoResponseTimestamp?.(ws)?.getTime();
    if (msgMs === undefined && autoMs === undefined) return undefined;
    return Math.max(msgMs ?? -Infinity, autoMs ?? -Infinity);
  }

  /**
   * The sockets of entrants (not ones being refused), one per car. `gone` is a socket being closed: while its close
   * is handled the runtime still lists it. A car back on a new socket may briefly have its old one listed too: the
   * newest stands for it.
   */
  private sockets(gone?: ServerSocket): ServerSocket[] {
    const byCar = new Map<string, ServerSocket>();
    for (const ws of this.state.getWebSockets("car")) {
      const peer = ws === gone ? undefined : entrantOf(ws)?.peer;
      if (peer !== undefined) byCar.set(peer, ws);
    }
    return [...byCar.values()];
  }

  /**
   * Takes a new socket into the race, or tells it why not (the game closes it then). `proto`: the game's
   * PROTOCOL_VERSION. `place.spill`: a full split (or a spilled one that doesn't know a car back in a race under way)
   * takes no socket and answers "next", for the Worker to ask the next split. `timed`: the game knows timed races (its
   * socket says `timed=1`); `pits`: it has its pit crew in them (`pits=1`). A timed race (Race C) tells a
   * game without both to reload, as another version. `sim`: the game's physics revision (its socket's `sim`; an older
   * game says none): only the server's own V4 revision races
   */
  async connect(
    ws: ServerSocket,
    peer: string,
    token: string,
    slot: Meta,
    proto: string | null,
    requestedVehicleRaw: string | null = null,
    schedule: string | null = String(RACE_SCHEDULE_VERSION),
    place: SplitPlace = {},
    timed = true,
    pits = true,
    sim: string | null = RACE_SIM,
  ): Promise<ConnectOutcome> {
    const refuse = (t: string, extra?: Record<string, unknown>): ConnectOutcome => {
      this.state.acceptWebSocket(ws, ["refused"]);
      send(ws, JSON.stringify({ t, ...extra }));
      close(ws, 4000, t);
      return "taken";
    };
    // Another version of the game (an older one says none), one on the old schedule, or one on another physics
    // revision (an older one says none) can't race this one: it is told to reload
    if (proto !== String(PROTOCOL_VERSION) || schedule !== String(RACE_SCHEDULE_VERSION) || sim !== RACE_SIM) return refuse("update");
    if (!PEER_ID_RE.test(peer) || peer === RACE_SERVER_ID || !TOKEN_RE.test(token)) return refuse("bad");
    // A race kept from before the server chose the pairs: nobody is taken into it (it closes at its alarm)
    const stored = await this.getMeta();
    if (stored && !stored.pair) return refuse("update");
    const requestedVehicle = asRequestedVehicle(requestedVehicleRaw);
    const slotPair = stored?.pair ?? slot.pair ?? raceOf(slot.index, slotSecondsOf(slot));
    // A build from before timed races would race it to its lap estimate, and one from before its pit stops
    // without the crew the others have: told to reload, on the way in and back into one under way alike. The races
    // over laps still take it
    if (slotPair.raceMinutes !== undefined && (!timed || !pits)) return refuse("update");
    const slotRule = ruleForPair(slotPair);
    if (requestedVehicle !== undefined && !isVehicleAllowed(requestedVehicle, slotRule)) {
      return refuse("car_class_mismatch", {
        requiredVehicle: slotRule.vehicle,
        requiredClass: slotRule.carClass,
        vehicle: requestedVehicle,
      });
    }
    const meta = await this.getMeta({ ...slot, split: place.split ?? slot.split });
    if (!meta?.pair) return refuse("bad");
    const race = await this.getRace();
    const nowMs = this.now();
    const spill = place.spill === true;

    const same = this.state.getWebSockets("car").filter((s) => entrantOf(s)?.peer === peer);
    let joinedMs = nowMs;
    if (same.length > 0) {
      // The same car back on a new socket (its network changed): it takes over. Someone else using its id is refused
      if (same.some((s) => entrantOf(s)?.token !== token)) return refuse("taken");
      joinedMs = entrantOf(same[0])?.joinedMs ?? nowMs;
    }
    if (race) {
      // Under way: only a car on the grid gets back in. One this split never had may be in a later one
      const tokens = await this.getTokens();
      if (!race.grid.includes(peer)) return spill && (await this.hasSpilled()) ? "next" : refuse("started");
      if (tokens[peer] !== token) return refuse("started");
    } else if (same.length === 0) {
      if (nowMs > meta.startsMs - RACE_JOIN_CUTOFF_MS) return refuse("closed");
      if (this.sockets().length >= this.seats(meta)) {
        if (!spill) return refuse("full");
        // Full: the next split takes the car, in the order the cars came
        await this.markSpilled();
        return "next";
      }
    }
    let previous: Partial<Entrant> | null = same.length > 0 ? entrantOf(same[0]) : null;
    // Back in the race after its old socket closed: the car is in the lobby again under the name it raced with (the
    // game says hello only once, and every screen retires a car that is not in the lobby)
    const restored = race !== null && previous?.name === undefined;
    if (restored) {
      const known = (await this.getNames())[peer];
      if (known) previous = { ...(previous ?? {}), name: known.name, code: known.code, color: known.color, vehicle: race.vehicle, trackId: race.trackId };
    }
    for (const old of same) close(old, 4001, "replaced");
    if (race) {
      (await this.getSteward())?.back(peer);
      await this.forgetLeave(peer);
    }

    this.state.acceptWebSocket(ws, ["car"]);
    ws.serializeAttachment({ ...(previous ?? {}), peer, token, joinedMs } satisfies Entrant);
    this.heard.set(ws, nowMs);
    // With the race's circuit, car and laps: the game loads them from this, never from its own clock
    // (`split` and `seats`: which room of the race this is, and how many it seats; a game from before reads neither)
    send(
      ws,
      JSON.stringify({ t: "welcome", now: nowMs, startsMs: meta.startsMs, index: meta.index, race: publicPair(meta.pair), split: meta.split ?? 1, seats: this.seats(meta) }),
    );
    // The lobby first: it names this server as the host, which the game needs before it trusts the clock pongs
    if (restored) await this.broadcastLobby();
    else {
      const lobby = this.lobby({ ...meta, pair: meta.pair }, race);
      send(ws, this.ownLobbyText(lobby, ws) ?? this.lobbyText(lobby));
    }
    // Back in a race that has finishers: the result as it stands
    const book = race ? await this.getBook() : null;
    if (book && book.firstFinishMs !== null) send(ws, this.resultText(book));
    return "taken";
  }

  /** This split has sent a car on to the next: a car it doesn't know may be in a later one */
  private async hasSpilled(): Promise<boolean> {
    if (this.spilled === undefined) this.spilled = (await this.state.storage.get<boolean>("spilled")) === true;
    return this.spilled;
  }

  private async markSpilled(): Promise<void> {
    if (!(await this.hasSpilled())) {
      this.spilled = true;
      await this.state.storage.put("spilled", true);
    }
  }

  /** The cars this race seats: its circuit's grid up to its first corner (`raceSeatsOn`), MAX_RACERS at most (a legacy race, with no pair, takes nobody anyway) */
  private seats(meta: Meta): number {
    return meta.pair ? Math.min(MAX_RACERS, raceSeatsOn(meta.pair.trackId)) : MAX_RACERS;
  }

  /**
   * Who is waiting for this race: how many, the names of the first to join, and its pair once it has one (the Worker's
   * own reckoning stands until then). Read only, so a look never sets a race up
   */
  async peek(): Promise<{ waiting: number; names: string[]; race?: ScheduledRace; seats?: number; spilled?: boolean }> {
    const players = this.players();
    const meta = await this.getMeta();
    const pair = meta?.pair;
    return {
      waiting: players.length,
      names: players.slice(0, MAX_PEEK_NAMES).map((p) => p.name),
      ...(pair ? { race: pair } : {}),
      ...(meta?.pair ? { seats: this.seats(meta) } : {}),
      ...((await this.hasSpilled()) ? { spilled: true } : {}),
    };
  }

  private players(gone?: ServerSocket): LobbyPlayer[] {
    const entrants = this.sockets(gone)
      .map(entrantOf)
      .filter((e): e is Entrant => e !== null && e.name !== undefined && e.vehicleMismatch !== true)
      .sort((a, b) => a.joinedMs - b.joinedMs);
    const codes = dedupeDriverCodes(entrants.map((e) => ({ id: e.peer, code: e.code, name: e.name })));
    return entrants.map((e) => ({
      peerId: e.peer,
      name: e.name ?? "Driver",
      code: codes.get(e.peer) ?? normalizeDriverCode(e.code, e.name, e.peer),
      color: e.color ?? "#E10600",
      vehicle: e.vehicle,
      trackId: e.trackId,
      ready: true,
      isHost: false,
      ...(e.sr !== undefined ? { sr: e.sr } : {}),
    }));
  }

  private lobby(meta: Meta & { pair: ScheduledRace }, race: RaceStartInfo | null, gone?: ServerSocket): LobbyState {
    const pair = meta.pair;
    const carClass = vehicleClassOf(pair.vehicle);
    const lobby: LobbyState = {
      hostId: RACE_SERVER_ID,
      settings: {
        trackId: pair.trackId,
        laps: pair.laps,
        collisions: "protected",
        carClass,
        vehicle: pair.vehicle,
        // The start the car's class has; once the grid is made, the race's own (one made before starts had a class
        // stood)
        startType: race ? (race.startType ?? "standing") : startTypeForClass(carClass),
      },
      players: this.players(gone),
      race,
      // The game checks it runs the same version (the physics revision is the game's own, not this server's)
      proto: PROTOCOL_VERSION,
      split: meta.split ?? 1,
      seats: this.seats(meta),
    };
    return lobby;
  }

  private lobbyText(lobby: LobbyState): string {
    return JSON.stringify({ ctl: { type: "lobby", lobby }, from: RACE_SERVER_ID });
  }

  /** A driver on the safety ghost hears one thing more, on their own entry: what takes them off it. Null: no one else's */
  private ownLobbyText(lobby: LobbyState, ws: ServerSocket): string | null {
    const who = entrantOf(ws);
    const exit = who ? safetyExit(who.standing, this.ghostSwitches()) : null;
    if (!who || !exit) return null;
    return this.lobbyText({ ...lobby, players: lobby.players.map((p) => (p.peerId === who.peer ? { ...p, safetyExit: exit } : p)) });
  }

  private async broadcastLobby(gone?: ServerSocket): Promise<void> {
    const meta = await this.getMeta();
    if (!meta?.pair) return;
    const lobby = this.lobby({ ...meta, pair: meta.pair }, await this.getRace(), gone);
    const text = this.lobbyText(lobby);
    for (const ws of this.sockets(gone)) send(ws, this.ownLobbyText(lobby, ws) ?? text);
  }

  private withinRate(ws: ServerSocket, kind: "state" | "control", nowMs: number): boolean {
    let r = this.rates.get(ws);
    if (!r || nowMs - r.windowStartMs >= 1000) {
      r = { windowStartMs: nowMs, state: 0, control: 0 };
      this.rates.set(ws, r);
    }
    return ++r[kind] <= (kind === "state" ? MAX_STATE_PACKETS_PER_S : MAX_CONTROL_PER_S);
  }

  async webSocketMessage(ws: ServerSocket, message: string | ArrayBuffer): Promise<void> {
    const who = entrantOf(ws);
    if (!who) return;
    const nowMs = this.now();
    if (message instanceof ArrayBuffer) {
      await this.takeState(ws, who, message, nowMs);
      return;
    }
    if (typeof message !== "string" || message.length > MAX_MESSAGE_CHARS) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof data !== "object" || data === null) return;

    if (data.ctl !== undefined) {
      // A socket speaks for its own car only
      if (data.from !== who.peer || !this.withinRate(ws, "control", nowMs)) return;
      const msg = sanitizeControl(data.ctl);
      if (!msg) return;
      this.heard.set(ws, nowMs);
      const to = typeof data.to === "string" && PEER_ID_RE.test(data.to) ? data.to : undefined;
      switch (msg.type) {
        case "hello": {
          // Enforce this scheduled race's spec vehicle/class: a mismatched car is refused entry into the lobby/grid
          const meta = await this.getMeta();
          const rule = meta?.pair ? ruleForPair(meta.pair) : null;
          if (rule && msg.vehicle !== undefined && !isVehicleAllowed(msg.vehicle, rule)) {
            const wasAdmitted = who.name !== undefined && who.vehicleMismatch !== true;
            ws.serializeAttachment({ ...who, vehicle: msg.vehicle, trackId: msg.trackId, vehicleMismatch: true } satisfies Entrant);
            send(
              ws,
              JSON.stringify({
                t: "error",
                code: "car_class_mismatch",
                requiredVehicle: rule.vehicle,
                requiredClass: rule.carClass,
                vehicle: msg.vehicle,
                message: `This race requires ${rule.vehicle ?? rule.carClass}`,
              }),
            );
            send(
              ws,
              JSON.stringify({
                ctl: { type: "refuse", reason: "car_class", carClass: rule.carClass, vehicle: rule.vehicle },
                from: RACE_SERVER_ID,
                to: who.peer,
              }),
            );
            if (wasAdmitted) await this.broadcastLobby();
            break;
          }
          // The lobby, the Races card's look at who is waiting and the stored result all show this name: one the
          // boards would refuse races as "Driver"
          const name = nameProblem(msg.name) ? "Driver" : msg.name;
          // A barred name races no open race, its key proven or not (a car need not send its key)
          if (name !== "Driver" && who.name !== name && (await this.barredName(name))) {
            send(ws, JSON.stringify({ t: "banned" }));
            close(ws, 4000, "banned");
            break;
          }
          // Race C is for drivers with a time on its qualifying board (a car back in the race under way is on its grid)
          if (meta?.pair?.series && RACE_SERIES[meta.pair.series].needsTime && who.name !== name && !(await this.getRace()) && (await this.lacksTime(meta.pair, name))) {
            send(ws, JSON.stringify({ t: "noTime" }));
            close(ws, 4000, "noTime");
            break;
          }
          const code = normalizeDriverCode(msg.code, name, who.peer);
          const resolvedVehicle = msg.vehicle ?? rule?.vehicle;
          ws.serializeAttachment({ ...who, name, code, color: msg.color, vehicle: resolvedVehicle, trackId: msg.trackId, vehicleMismatch: false } satisfies Entrant);
          await this.broadcastLobby();
          break;
        }
        case "ping": {
          // The server's clock is the race's; the other cars answer too, so each knows its delay to each
          if (!to || to === RACE_SERVER_ID) {
            send(ws, JSON.stringify({ ctl: { type: "pong", t0: msg.t0, now: nowMs }, from: RACE_SERVER_ID, to: who.peer }));
          }
          if (to !== RACE_SERVER_ID) this.relay(ws, JSON.stringify(to ? { ctl: msg, from: who.peer, to } : { ctl: msg, from: who.peer }), to);
          break;
        }
        case "pong":
          if (to && to !== RACE_SERVER_ID) this.relay(ws, JSON.stringify({ ctl: msg, from: who.peer, to }), to);
          break;
        case "identify":
          await this.identify(ws, who, msg.driverKey);
          break;
        case "finish":
          await this.takeFinish(ws, who.peer, msg, nowMs);
          break;
        case "leave":
          await this.noteLeave(who.peer, "quit", nowMs);
          break;
        case "contact": {
          const race = await this.getRace();
          const steward = await this.getSteward();
          if (race && steward && msg.id === race.id && race.grid.includes(who.peer)) steward.report(who.peer, msg.other, msg.t, msg.closing, nowMs);
          break;
        }
        default:
          // ready means nothing here, and a lobby, start or abort only ever comes from the server
          break;
      }
      return;
    }

    // Text is control only: car states come in binary (takeState)
  }

  /**
   * A car's state: cleaned, then kept for the tick's bundles (flushRelay) with its slow fields when it carried them.
   * Race control takes every packet as it comes; it judges once a tick
   */
  private async takeState(ws: ServerSocket, who: Entrant, message: ArrayBuffer, nowMs: number): Promise<void> {
    if (message.byteLength > MAX_STATE_BYTES) return;
    let memory = this.stateInfo.get(ws);
    if (!memory) {
      memory = new StateInfoMemory();
      this.stateInfo.set(ws, memory);
    }
    const decoded = decodeState(message, memory);
    if (!decoded.ok) return;
    const pkt = sanitizePacket(decoded.packet);
    if (!pkt || pkt.peerId !== who.peer || !this.withinRate(ws, "state", nowMs)) return;
    if (decoded.info) memory.set(pkt.peerId, decoded.info);
    this.heard.set(ws, nowMs);
    // Cars only matter to each other once there is a race
    const race = await this.getRace();
    if (!race) return;
    // Enforce the race's vehicle/class lock on relayed state packets so a mismatched car can never broadcast into the race
    const rule: VehicleRule = { carClass: race.carClass, vehicle: race.vehicle };
    if (who.vehicleMismatch === true || (pkt.vehicle !== undefined && !isVehicleAllowed(pkt.vehicle, rule))) {
      return;
    }
    // A car race control disqualified or took out is off everyone's road
    const steward = await this.getSteward();
    if (steward?.isOut(who.peer)) return;
    const coercedInfo = pkt.vehicle === undefined && race.vehicle !== undefined;
    const outboundPkt = coercedInfo ? { ...pkt, vehicle: race.vehicle } : pkt;
    this.relayed.put(ws, outboundPkt, decoded.info !== undefined || coercedInfo);
    if (outboundPkt.race?.id === race.id) {
      this.dist.set(who.peer, outboundPkt.race.dist);
      steward?.ingest(who.peer, outboundPkt, nowMs);
    }
    if (this.schedule === "inline") await this.flushRelay();
    else this.scheduleFlush(nowMs);
    // Only a car that has raced may report a finish
    const seen = await this.getSeen();
    if (!seen.has(who.peer)) {
      seen.add(who.peer);
      await this.state.storage.put("seen", [...seen]);
    }
  }

  /** The next relay tick, unless one is due already: SERVER_RELAY_INTERVAL_MS after the last */
  private scheduleFlush(nowMs: number): void {
    if (this.flushDue || this.schedule === "inline") return;
    this.flushDue = true;
    this.schedule(() => void this.flushRelay(), Math.max(0, this.lastFlushMs + SERVER_RELAY_INTERVAL_MS - nowMs));
  }

  /**
   * A relay tick: every car gets the others' newest states in one bundle (split only past MAX_BUNDLE_BYTES), then
   * race control judges what came in. Public for the tests, which run the ticks themselves
   */
  async flushRelay(): Promise<void> {
    this.flushDue = false;
    const nowMs = this.now();
    this.lastFlushMs = nowMs;
    if (this.relayed.size > 0) this.relayed.flush(this.sockets(), send);
    const steward = this.race ? await this.getSteward() : null;
    if (steward) await this.runSteward(steward, nowMs);
  }

  /** Keeps the SHA-256 of a car's driver key, never the key: at the end it proves the name the car raced under */
  private async identify(ws: ServerSocket, who: Entrant, driverKey: string): Promise<void> {
    if (who.identified) return;
    ws.serializeAttachment({ ...who, identified: true } satisfies Entrant);
    const keys = await this.getKeys();
    const keyHash = await sha256Hex(driverKey);
    // A driver the owner barred (driver_bans, by key or player account) races no open race
    if (await this.barred(keyHash)) {
      send(ws, JSON.stringify({ t: "banned" }));
      close(ws, 4000, "banned");
      return;
    }
    keys[who.peer] = keyHash;
    await this.state.storage.put("keys", keys);
    // The lobby shows the driver's safety rating once it is known
    const standing = await this.safetyStandingOf(keyHash);
    if (standing !== undefined) {
      const now = entrantOf(ws);
      if (now) ws.serializeAttachment({ ...now, identified: true, sr: Math.round(standing.sr * 10) / 10, standing } satisfies Entrant);
      await this.broadcastLobby();
    }
  }

  /** The key, or the player account it is on, is barred (driver_bans); false without the table */
  private async barred(keyHash: string): Promise<boolean> {
    const db: D1Database | undefined = this.env.BOARD_DB;
    if (!db) return false;
    try {
      const account = (await accountsOfKeys(db, [keyHash]).catch(() => undefined))?.get(keyHash);
      const row = account
        ? await db.prepare("SELECT 1 AS x FROM driver_bans WHERE key_hash = ? OR account_id = ? LIMIT 1").bind(keyHash, account).first()
        : await db.prepare("SELECT 1 AS x FROM driver_bans WHERE key_hash = ? LIMIT 1").bind(keyHash).first();
      return row !== null;
    } catch {
      return false;
    }
  }

  /** The name is barred (driver_bans); false without the table */
  private async barredName(name: string): Promise<boolean> {
    const db: D1Database | undefined = this.env.BOARD_DB;
    if (!db) return false;
    try {
      return (await db.prepare("SELECT 1 AS x FROM driver_bans WHERE name_key = ? LIMIT 1").bind(driverNameKey(name)).first()) !== null;
    } catch {
      return false;
    }
  }

  /** The name has no time on the race's qualifying board; false when that can't be looked up */
  private async lacksTime(pair: ScheduledRace, name: string): Promise<boolean> {
    const db: D1Database | undefined = this.env.BOARD_DB;
    if (!db || pair.combo === undefined) return false;
    try {
      const row = await db
        .prepare("SELECT 1 AS x FROM laps WHERE track_id = ? AND vehicle = ? AND physics = ? AND event = ? AND name_key = ? LIMIT 1")
        .bind(pair.trackId, pair.vehicle, lapPhysicsVersion(pair.vehicle, pair.trackId), pair.combo, driverNameKey(name))
        .first();
      return row === null;
    } catch {
      return false;
    }
  }

  /** Race control's mode (STEWARD_MODE): null when it is off. Its blue flags apply in either mode (BLUE_FLAGS) */
  private stewardConfig(): StewardConfig | null {
    const mode = this.env.STEWARD_MODE ?? "log";
    if (mode === "off") return null;
    return { enforce: mode === "enforce", judgeContact: true, autoModeration: true, blueFlags: this.env.BLUE_FLAGS !== "off" };
  }

  /** The race's steward (null before the race or with race control off), with its calls and counts from storage */
  private async getSteward(): Promise<RaceSteward | null> {
    if (this.steward !== undefined) return this.steward;
    const race = await this.getRace();
    if (!race) return null;
    const pair = (await this.getMeta())?.pair;
    // Required pit stops are part of the race, not of race control's calls: judged with race control off too
    const pitStops = pair?.pitStops ? { required: pair.pitStops, missedS: (pair.series && RACE_SERIES[pair.series].missedStopS) || MISSED_STOP_S } : undefined;
    const config = this.stewardConfig() ?? (pitStops ? { enforce: false, judgeContact: false, autoModeration: false } : null);
    if (!config) return (this.steward = null);
    // (an open race's `protected` rule ghosts the opening lap: race control drops contact reports from it, and all of
    // them under Ghost mode, which no open race runs today)
    const steward = new RaceSteward(
      race.id,
      race.grid,
      { ...config, ghostOpeningLap: ghostsOpeningLap(race.collisions), ghostAll: race.collisions === "off", ...(pitStops ? { pitStops } : {}) },
      lightsOutMs(race),
    );
    const saved = await this.state.storage.get<StewardSnapshot>("steward");
    if (saved) steward.restore(saved);
    this.steward = steward;
    return steward;
  }

  /**
   * Race control's work up to now: its calls to every car, its tallies into the result, its incidents to the log.
   * `flush`: the contacts still being looked at are decided now, and everything goes out (the result is turning final)
   */
  private async runSteward(steward: RaceSteward, nowMs: number, flush = false): Promise<void> {
    this.heldCalls.push(...(flush ? steward.flush() : steward.tick(nowMs)));
    this.incidentLog.push(...steward.drainIncidents());
    if (flush || this.heldCalls.some((c) => BINDING_CALLS.has(c.kind))) {
      // A binding call: race control's state and the result's tallies are stored before any car hears it, so an object
      // evicted after the call went out still has it. All the calls of STEWARD_CALL_WRITE_MS share one write
      if (flush || nowMs - this.stewardStoredMs >= STEWARD_CALL_WRITE_MS) await this.storeCalls(steward, nowMs, flush);
      else this.scheduleFlush(nowMs);
    } else {
      // Advice and the counts (distance driven, close racing, points) change nothing a restart must have to the moment:
      // the calls go out now, and the state every STEWARD_SAVE_MS (only when changed) without holding the car states back.
      // An eviction loses at most that much of them, and the restored numbering skips past calls the cars heard meanwhile
      this.sendCalls(steward);
      // (a required pit stop is saved at once: forgotten, it would cost its car a minute at the flag)
      if (steward.takeStopMade() || nowMs - this.stewardSavedMs >= STEWARD_SAVE_MS) {
        this.stewardSavedMs = nowMs;
        const snap = steward.snapshot();
        const encoded = JSON.stringify(snap);
        if (encoded !== this.lastStewardJson) {
          this.lastStewardJson = encoded;
          await this.state.storage.put("steward", snap, { allowUnconfirmed: true });
        }
      }
    }
    await this.logIncidentsSoon(nowMs, flush);
  }

  /** Race control's state and the result's tallies in one write, then its held calls to every car */
  private async storeCalls(steward: RaceSteward, nowMs: number, flush: boolean): Promise<void> {
    const book = await this.getBook();
    let changed = false;
    if (book && !book.final) {
      for (const peer of book.grid) {
        changed = setStewardTally(book, peer, { penaltyS: steward.penaltyS(peer), dq: steward.disqualified(peer), out: steward.removed(peer) }) || changed;
      }
    }
    // Puts with no await between them are one write; the calls sent after it are held until it is confirmed
    const snap = steward.snapshot();
    this.lastStewardJson = JSON.stringify(snap);
    const writes = [this.state.storage.put("steward", snap)];
    if (book && changed) writes.push(this.state.storage.put("book", book));
    await Promise.all(writes);
    this.stewardStoredMs = this.stewardSavedMs = nowMs;
    this.sendCalls(steward);
    if (book && changed && book.firstFinishMs !== null) {
      this.broadcast(this.resultText(book));
      if (!flush && resultDue(book, nowMs)) await this.finalize(book, nowMs);
    }
  }

  private sendCalls(steward: RaceSteward): void {
    for (const call of this.heldCalls.splice(0)) this.broadcast(JSON.stringify({ ctl: { type: "steward", id: steward.raceId, call }, from: RACE_SERVER_ID }));
  }

  /**
   * The incidents race control decided, to the log in one batch every INCIDENT_WRITE_MS, off the relay's way (a D1
   * write holds nothing back, but one per tick would queue up). `now`: everything, and waited for
   */
  private async logIncidentsSoon(nowMs: number, now: boolean): Promise<void> {
    if (this.incidentLog.length > 0 && (now || nowMs - this.incidentLoggedMs >= INCIDENT_WRITE_MS)) {
      const batch = this.incidentLog.splice(0);
      this.incidentLoggedMs = nowMs;
      this.incidentWrite = this.incidentWrite.then(() => this.logIncidents(batch, nowMs)).catch((err) => console.error("steward incidents", err));
    }
    if (now) await this.incidentWrite;
  }

  /** The race's id on D1 (the races table's) */
  private async storedRaceId(): Promise<string | null> {
    const meta = await this.getMeta();
    return meta ? storedSplitRaceId(meta.startsMs, meta.index, meta.split ?? 1) : null;
  }

  /** Race control's incidents into the log the owner reviews (/admin), with the names the cars raced under */
  private async logIncidents(incidents: StewardIncident[], nowMs: number): Promise<void> {
    const db: D1Database | undefined = this.env.BOARD_DB;
    const raceId = await this.storedRaceId();
    if (!db || !raceId) return;
    const names = await this.getNames();
    const label = (peer: string) => (names[peer] ? `${names[peer].code} ${names[peer].name}` : peer);
    const writes = incidents.map((i) => {
      const fault = i.verdict?.atFault === "a" ? i.a : i.verdict?.atFault === "b" ? (i.b ?? null) : null;
      const cars: Record<string, { name: string; code: string }> = {};
      for (const peer of [i.a, ...(i.b ? [i.b] : [])]) cars[peer] = { name: names[peer]?.name ?? "Driver", code: names[peer]?.code ?? "DRV" };
      return db
        .prepare(
          "INSERT OR IGNORE INTO steward_incidents (race_id, n, kind, at_s, car_a, car_b, fault, calls, applied, data, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(raceId, i.n, i.kind, i.atS, label(i.a), i.b ? label(i.b) : null, fault ? label(fault) : null, JSON.stringify(i.calls), i.applied ? 1 : 0, JSON.stringify({ ...i, cars }), nowMs);
    });
    // Aged incidents (past 60 days) are pruned once per hour by the Worker's cron (index.ts handleScheduled)
    try {
      await db.batch(writes);
    } catch (err) {
      // No incidents table yet (the migration not applied), or D1 down: the race goes on
      console.error("steward incidents", err);
    }
  }

  /** Who a driver key is for the safety rating: its player account, else the key itself */
  private async safetyIdentities(db: D1Database, keyHashes: string[]): Promise<Map<string, string>> {
    const accounts = await accountsOfKeys(db, keyHashes).catch(() => undefined);
    return new Map(keyHashes.map((k) => [k, accounts?.get(k) ? `account:${accounts.get(k)}` : `key:${k}`]));
  }

  /** A driver key's standing; undefined for a driver race control has not rated yet, or without the table */
  private async safetyStandingOf(keyHash: string): Promise<SafetyStanding | undefined> {
    const db: D1Database | undefined = this.env.BOARD_DB;
    if (!db || !this.stewardConfig()) return undefined;
    try {
      const identity = (await this.safetyIdentities(db, [keyHash])).get(keyHash)!;
      return (await this.standingsOf(db, [identity])).get(identity);
    } catch {
      return undefined;
    }
  }

  /**
   * The grid's standings when it is made, from the keys its cars proved (`keys`), in one look-up: a socket's own copy
   * (`identify`) is missing on a socket opened again, or when its look-up had not come back. A car without a key or a
   * rating has none (a new driver). Null without race control or when the look-up fails: the sockets' copies then
   */
  private async gridStandings(peers: readonly string[]): Promise<Map<string, SafetyStanding> | null> {
    const db: D1Database | undefined = this.env.BOARD_DB;
    if (!db || !this.stewardConfig()) return null;
    try {
      const keys = await this.getKeys();
      const proven = peers.filter((p) => keys[p] !== undefined);
      const ids = await this.safetyIdentities(db, proven.map((p) => keys[p]));
      const standings = await this.standingsOf(db, [...new Set(ids.values())]);
      const out = new Map<string, SafetyStanding>();
      for (const p of proven) {
        const standing = standings.get(ids.get(keys[p])!);
        if (standing) out.set(p, standing);
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * The standings of these identities, and whether the table has the ghost's columns (0019): without them (the
   * migration not applied yet) the flags read as off and are not written
   */
  private async standingsOf(db: D1Database, identities: string[]): Promise<Map<string, SafetyStanding> & { ghostColumns?: boolean }> {
    const out: Map<string, SafetyStanding> & { ghostColumns?: boolean } = new Map();
    if (identities.length === 0) return out;
    const marks = identities.map(() => "?").join(",");
    type Row = { identity: string; sr: number; races: number; ghosted?: number; ghost_count?: number };
    let rows: Row[];
    try {
      rows = (await db.prepare(`SELECT identity, sr, races, ghosted, ghost_count FROM safety_ratings WHERE identity IN (${marks})`).bind(...identities).all<Row>()).results;
      out.ghostColumns = true;
    } catch {
      rows = (await db.prepare(`SELECT identity, sr, races FROM safety_ratings WHERE identity IN (${marks})`).bind(...identities).all<Row>()).results;
      out.ghostColumns = false;
    }
    for (const r of rows) out.set(r.identity, { sr: r.sr, races: r.races, ghosted: r.ghosted === 1, ghostCount: r.ghost_count ?? 0 });
    return out;
  }

  /** Which ghosts are on: the safety ghost needs race control enforcing, probation race control running */
  private ghostSwitches(): GhostSwitches {
    const config = this.stewardConfig();
    return { safety: this.env.SAFETY_GHOSTS === "on" && config?.enforce === true, probation: this.env.SAFETY_PROBATION === "on" && config !== null };
  }

  /** The race's safety ratings, once: each proven driver's new rating from what race control counted */
  private async storeSafety(book: ResultBook, nowMs: number): Promise<void> {
    const db: D1Database | undefined = this.env.BOARD_DB;
    const steward = await this.getSteward();
    const raceId = await this.storedRaceId();
    if (!db || !steward || !raceId || !this.stewardConfig()) return;
    const keys = await this.getKeys();
    const peers = book.grid.filter((p) => keys[p] !== undefined);
    if (peers.length === 0) return;
    try {
      const ids = await this.safetyIdentities(db, peers.map((p) => keys[p]));
      const done = await db.prepare("SELECT identity FROM safety_races WHERE race_id = ?").bind(raceId).all<{ identity: string }>();
      const seen = new Set(done.results.map((r) => r.identity));
      const identities = [...new Set(peers.map((p) => ids.get(keys[p])!))].filter((i) => !seen.has(i));
      if (identities.length === 0) return;
      const current = await this.standingsOf(db, identities);
      const on = this.ghostSwitches();
      const writes: D1PreparedStatement[] = [];
      const counted = new Set<string>();
      for (const peer of peers) {
        const identity = ids.get(keys[peer])!;
        if (seen.has(identity) || counted.has(identity)) continue;
        const before = current.get(identity);
        // The safety ghost's flags move only where the table has them
        const ghosts = { ...on, safety: on.safety && current.ghostColumns === true };
        // On the safety ghost the car's track-limits strikes cost nothing: only what race control itself counted
        const race = steward.safety(peer, safetyGhostReason(before, ghosts) === "safety" ? 0 : (book.reports[peer]?.tl ?? 0));
        // A car that hardly raced (left on the first lap's opening metres) says nothing either way
        if (!race || race.km < 0.2) continue;
        counted.add(identity);
        const next = nextSafetyStanding(before, race, ghosts);
        const srBefore = before?.sr ?? SR_START;
        writes.push(
          db
            .prepare("INSERT OR IGNORE INTO safety_races (race_id, identity, sr_before, sr_after, km, close_km, points, finished_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(raceId, identity, srBefore, next.sr, race.km, race.closeKm, race.points, nowMs),
          current.ghostColumns
            ? db
                .prepare(
                  "INSERT INTO safety_ratings (identity, sr, races, km, close_km, points, updated_ms, ghosted, ghost_count) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?) ON CONFLICT(identity) DO UPDATE SET sr = excluded.sr, races = races + 1, km = km + excluded.km, close_km = close_km + excluded.close_km, points = points + excluded.points, updated_ms = excluded.updated_ms, ghosted = excluded.ghosted, ghost_count = excluded.ghost_count",
                )
                .bind(identity, next.sr, race.km, race.closeKm, race.points, nowMs, next.ghosted ? 1 : 0, next.ghostCount)
            : db
                .prepare(
                  "INSERT INTO safety_ratings (identity, sr, races, km, close_km, points, updated_ms) VALUES (?, ?, 1, ?, ?, ?, ?) ON CONFLICT(identity) DO UPDATE SET sr = excluded.sr, races = races + 1, km = km + excluded.km, close_km = close_km + excluded.close_km, points = points + excluded.points, updated_ms = excluded.updated_ms",
                )
                .bind(identity, next.sr, race.km, race.closeKm, race.points, nowMs),
        );
      }
      if (writes.length > 0) await db.batch(writes);
    } catch (err) {
      // No safety tables yet (the migration not applied), or D1 down: the race still had its result
      console.error("safety ratings", err);
    }
  }

  /** A car's finish: into the book unless implausible (the first report stands; a repeat hears the result again) */
  private async takeFinish(ws: ServerSocket, peer: string, msg: FinishMessage, nowMs: number): Promise<void> {
    const race = await this.getRace();
    const book = await this.getBook();
    if (!race || !book) return;
    const who = entrantOf(ws);
    const rule: VehicleRule = { carClass: race.carClass, vehicle: race.vehicle };
    if (who && (who.vehicleMismatch === true || (who.vehicle !== undefined && !isVehicleAllowed(who.vehicle, rule)))) {
      return;
    }
    if (book.reports[peer] || book.final) {
      send(ws, this.resultText(book));
      return;
    }
    const pair = (await this.getMeta())?.pair;
    if (!pair) return;
    const problem = finishProblem(book, peer, msg, {
      minLapS: minLapS(pair),
      raceTimeS: (nowMs - lightsOutMs(race)) / 1000,
      sentState: (await this.getSeen()).has(peer),
    });
    if (problem !== null) return;
    addFinish(book, peer, msg, nowMs);
    (await this.getSteward())?.finished(peer);
    if (resultDue(book, nowMs)) {
      await this.finalize(book, nowMs);
      return;
    }
    await this.state.storage.put("book", book);
    this.broadcast(this.resultText(book));
    await this.armAlarm(book);
  }

  private resultRows(book: ResultBook): OfficialResultRow[] {
    return resultMessage(book, (peer) => {
      const distM = this.dist.get(peer);
      return distM === undefined ? undefined : { distM };
    }).rows;
  }

  private resultText(book: ResultBook): string {
    return JSON.stringify({ ctl: { type: "result", id: book.id, final: book.final, rows: this.resultRows(book) }, from: RACE_SERVER_ID });
  }

  /** Sends a message of the server's to every car */
  private broadcast(text: string): void {
    for (const ws of this.sockets()) send(ws, text);
  }

  /** The result no longer changes: everyone hears it, and it goes on the results board */
  private async finalize(book: ResultBook, nowMs: number): Promise<void> {
    if (book.final) return;
    // The contacts race control is still looking at are decided first: their calls belong in this result
    const steward = await this.getSteward();
    if (steward) await this.runSteward(steward, nowMs, true);
    if (book.final) return;
    book.final = true;
    await this.state.storage.put("book", book);
    const rows = this.resultRows(book);
    this.broadcast(this.resultText(book));
    await this.armAlarm(book);
    const db: D1Database | undefined = this.env.BOARD_DB;
    const meta = await this.getMeta();
    const race = await this.getRace();
    if (!db || !meta || !race) return;
    const names = await this.getNames();
    const keys = await this.getKeys();
    const leaves = await this.getLeaves();
    const entrants: Record<string, RaceEntrant> = {};
    for (const peer of race.grid) {
      const left: LeftReason = steward?.isOut(peer) ? "removed" : (leaves[peer]?.why ?? "running");
      entrants[peer] = {
        name: names[peer]?.name ?? "Driver",
        code: names[peer]?.code ?? "DRV",
        keyHash: keys[peer],
        left,
        ...(leaves[peer] ? { leftS: leaves[peer].atS } : {}),
        ...(names[peer]?.quali !== undefined ? { qualiMs: names[peer].quali } : {}),
      };
    }
    if (!meta.pair) return;
    const stored = {
      id: storedSplitRaceId(meta.startsMs, meta.index, meta.split ?? 1),
      week: meta.pair.week,
      kind: "open" as const,
      trackId: race.trackId,
      vehicle: race.vehicle ?? meta.pair.vehicle,
      laps: race.laps,
      finishedMs: nowMs,
      ...(meta.pair.series !== undefined ? { series: meta.pair.series } : {}),
      ...(meta.pair.combo !== undefined ? { combo: meta.pair.combo } : {}),
    };
    try {
      await storeRaceResult(db, stored, rows, entrants, this.env.GHOSTS);
    } catch (err) {
      // No results table yet (the migration not applied), or D1 down: the race still had its result
      console.error("race results", err);
    }
    await this.storeSafety(book, nowMs);
  }

  /** The alarm serves both the result's close and the room's: whichever comes first */
  private async armAlarm(book: ResultBook | null): Promise<void> {
    const meta = await this.getMeta();
    const race = await this.getRace();
    if (!meta || !race) return;
    const roomClose = meta.startsMs + roomLifeMs(race);
    const resultClose = book ? resultCloseMs(book) : null;
    await this.state.storage.setAlarm(resultClose !== null ? Math.min(resultClose, roomClose) : roomClose);
  }

  /** Passes a car's message on to the others (only to `to` when it is addressed) */
  private relay(from: ServerSocket, text: string | ArrayBuffer, to?: string): void {
    for (const ws of this.sockets()) {
      if (ws === from) continue;
      if (to !== undefined && entrantOf(ws)?.peer !== to) continue;
      send(ws, text);
    }
  }

  async webSocketClose(ws: ServerSocket, code: number): Promise<void> {
    close(ws, code === 1005 || code === 1006 ? 1000 : code, "closed");
    // Unless this was the old socket of a car that is already back on a new one
    const who = entrantOf(ws);
    if (who && !this.sockets(ws).some((s) => entrantOf(s)?.peer === who.peer)) {
      if (await this.getRace()) {
        (await this.getSteward())?.left(who.peer, this.now());
        await this.noteLeave(who.peer, "lost", this.now());
      }
      await this.broadcastLobby(ws);
    }
  }

  async webSocketError(ws: ServerSocket): Promise<void> {
    close(ws, 1011, "error");
  }

  /** Shortly before the lights (the grid), 90 s after the first finish (the result turns final), long after the lights (the room closes) */
  async alarm(): Promise<void> {
    const meta = await this.getMeta();
    if (!meta) return;
    const nowMs = this.now();
    const race = await this.getRace();
    // A race kept from before the server chose the pairs: whoever is still here is told to reload, and it closes
    if (!race && !meta.pair) {
      for (const ws of this.sockets()) send(ws, JSON.stringify({ t: "update", v: PROTOCOL_VERSION }));
      await this.shut();
      return;
    }
    if (!race) {
      if (nowMs < meta.startsMs - RACE_COUNTDOWN_MS - 1000) {
        await this.state.storage.setAlarm(meta.startsMs - RACE_COUNTDOWN_MS);
        return;
      }
      await this.startRace(meta, nowMs);
      return;
    }
    const book = await this.getBook();
    // An alarm may come a moment early
    if (book && resultDue(book, nowMs + 1000)) await this.finalize(book, nowMs);
    if (nowMs < meta.startsMs + roomLifeMs(race) - 1000) {
      await this.armAlarm(book);
      return;
    }
    await this.shut();
  }

  private async shut(): Promise<void> {
    await this.logIncidentsSoon(this.now(), true);
    for (const ws of this.state.getWebSockets()) close(ws, 1000, "race over");
    this.race = null;
    this.meta = null;
    this.book = null;
    this.seen = undefined;
    this.spilled = undefined;
    this.keys = undefined;
    this.names = undefined;
    this.tokens = undefined;
    this.leaves = undefined;
    this.steward = undefined;
    this.lastStewardJson = null;
    this.heldCalls = [];
    this.stewardSavedMs = this.stewardStoredMs = this.incidentLoggedMs = -Infinity;
    this.dist.clear();
    await this.state.storage.deleteAll();
  }

  /** Makes the grid from whoever is here and tells everyone; nobody here: the room just closes */
  private async startRace(meta: Meta, nowMs: number): Promise<void> {
    const pair = meta.pair;
    if (!pair) return this.shut();
    const rule = ruleForPair(pair);
    const present = this.sockets().filter((ws) => {
      const e = entrantOf(ws);
      const last = this.lastHeard(ws);
      return (
        e?.name !== undefined &&
        e.vehicleMismatch !== true &&
        isVehicleAllowed(e.vehicle, rule, { allowUnspecified: true }) &&
        (last === undefined || nowMs - last <= GONE_AFTER_MS)
      );
    });
    // Never more than the grid seats (the door shut at that many; a car back on a new socket is the same car)
    const entrants = present.map(entrantOf).filter((e): e is Entrant => e !== null).slice(0, this.seats(meta));
    if (entrants.length === 0) return this.shut();

    const times = await this.boardTimes(pair, entrants);
    entrants.sort(gridOrder(times));
    // The start the car's class has (rolling for the GT3s and the prototypes): a rolling one goes at the first light,
    // so it has no hold, as a room's
    const startType = startTypeForClass(vehicleClassOf(pair.vehicle));
    const race: RaceStartInfo = {
      id: splitRaceId(meta.index, meta.split ?? 1),
      lightsStartHostMs: meta.startsMs,
      holdMs: startType === "rolling" ? 0 : 200 + Math.random() * 2800,
      laps: pair.laps,
      ...(pair.raceMinutes !== undefined ? { raceMinutes: pair.raceMinutes } : {}),
      collisions: "protected",
      carClass: rule.carClass,
      trackId: pair.trackId,
      grid: entrants.map((e) => e.peer),
      vehicle: pair.vehicle,
      startType,
      // Race C: the required stop with a room's classic rules around it, which are the ones an open race runs anyway
      ...(pair.pitStops !== undefined ? { rules: { preset: "classic" as const, trackLimits: "auto" as const, pitStops: pair.pitStops } } : {}),
      ...(pair.timeScale !== undefined ? { timeScale: pair.timeScale } : {}),
    };
    // The ghosts (safety-rating.ts, each behind its switch): a driver on the safety ghost, a new driver on probation (a
    // driver whose key never came counts as new). A lone entrant races nobody
    const on = this.ghostSwitches();
    if ((on.safety || on.probation) && entrants.length > 1) {
      const standings = await this.gridStandings(entrants.map((e) => e.peer));
      // The lobby that follows the start speaks from the standings the grid was made with (the sockets' own are from
      // when each car came in, and its last race may have been counted since)
      if (standings) {
        for (const ws of this.sockets()) {
          const who = entrantOf(ws);
          const standing = who ? standings.get(who.peer) : undefined;
          if (who && standing) ws.serializeAttachment({ ...who, sr: Math.round(standing.sr * 10) / 10, standing } satisfies Entrant);
        }
      }
      const reasons = entrants
        .map((e) => [e.peer, safetyGhostReason(standings ? standings.get(e.peer) : e.standing, on)] as const)
        .filter(([, why]) => why !== null);
      if (reasons.length > 0) race.ghostedPeers = reasons.map(([peer]) => peer);
      const probation = reasons.filter(([, why]) => why === "probation").map(([peer]) => peer);
      if (probation.length > 0) race.probationPeers = probation;
    }
    this.race = race;
    this.steward = undefined;
    this.lastStewardJson = null;
    this.stewardSavedMs = -Infinity;
    this.tokens = Object.fromEntries(entrants.map((e) => [e.peer, e.token]));
    // The names the grid races under, for the results (a socket opened again later has no attachment of its own).
    // Deduplicate in join order (matching `players()`) so duplicate codes never swap suffixes between lobby and results.
    const byJoin = [...entrants].sort((a, b) => a.joinedMs - b.joinedMs);
    const gridCodes = dedupeDriverCodes(byJoin.map((e) => ({ id: e.peer, code: e.code, name: e.name })));
    this.names = Object.fromEntries(
      entrants.map((e): [string, GridName] => [
        e.peer,
        {
          name: e.name ?? "Driver",
          code: gridCodes.get(e.peer) ?? normalizeDriverCode(e.code, e.name, e.peer),
          color: e.color,
          ...(pair.combo !== undefined && times.has(e.peer) ? { quali: times.get(e.peer) } : {}),
        },
      ]),
    );
    this.book = newResultBook(race);
    // Batch the start-of-race storage writes in parallel (single atomic write burst)
    await Promise.all([
      this.state.storage.put("race", race),
      this.state.storage.put("tokens", this.tokens),
      this.state.storage.put("names", this.names),
      this.state.storage.put("book", this.book),
    ]);
    await this.state.storage.setAlarm(meta.startsMs + roomLifeMs(race));
    const start = JSON.stringify({ ctl: { type: "start", start: race }, from: RACE_SERVER_ID });
    for (const ws of this.sockets()) send(ws, start);
    await this.broadcastLobby();
  }

  /**
   * Each entrant's best lap on the race's circuit and car (by name) under the car's current physics, for the grid: from
   * the race's own qualifying board, or the open board for a race without one. One query for the race, at the grid; none
   * without the boards
   */
  private async boardTimes(pair: ScheduledRace, entrants: Entrant[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const db: D1Database | undefined = this.env.BOARD_DB;
    if (!db || entrants.length === 0) return out;
    const keys = [...new Set(entrants.map((e) => driverNameKey(e.name ?? "")).filter((k) => k.length > 0))];
    if (keys.length === 0) return out;
    try {
      const rows = await db
        .prepare(
          `SELECT name_key, MIN(lap_time_ms) AS best FROM laps WHERE track_id = ? AND vehicle = ? AND physics = ? AND event = ? AND name_key IN (${keys.map(() => "?").join(", ")}) GROUP BY name_key`,
        )
        .bind(pair.trackId, pair.vehicle, lapPhysicsVersion(pair.vehicle, pair.trackId), pair.combo ?? "", ...keys)
        .all<{ name_key: string; best: number }>();
      const best = new Map(rows.results.map((r) => [r.name_key, r.best]));
      for (const e of entrants) {
        const t = best.get(driverNameKey(e.name ?? ""));
        if (t !== undefined) out.set(e.peer, t);
      }
    } catch {
      // No times: the grid is the order they joined
    }
    return out;
  }
}

/** The grid: the fastest on the boards first, then those without a time in the order they joined */
export const gridOrder =
  (times: ReadonlyMap<string, number>) =>
  (a: { peer: string; joinedMs: number }, b: { peer: string; joinedMs: number }): number =>
    (times.get(a.peer) ?? Infinity) - (times.get(b.peer) ?? Infinity) || a.joinedMs - b.joinedMs;
