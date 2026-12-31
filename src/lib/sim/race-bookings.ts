/**
 * Races entered ahead of their start (Race A, B and C). The player drives whatever they like meanwhile: a place is a
 * quiet socket to the race's own server, which counts it like anybody in its lobby, and nothing else in the game hears
 * of it. Five minutes before the lights the game asks "Go to the race?" (`called`). Going hands the place to the
 * multiplayer manager, which enters the race with the same secret and so takes it over; with no answer the socket closes
 * as the entries do, and the place is free again at no cost. The place lasts as long as the page: a closed game holds none.
 *
 * Races that overlap (race-series.ts `racesOverlap`) can't both be held; the screens ask `clash` before offering one.
 *
 * No three.js, no DOM but WebSocket and timers, both given (scripts/verify/verify-race-bookings.ts drives them).
 */
import type { ScheduledRaceInfo } from "../net/race-results";
import { RACE_JOIN_CUTOFF_MS } from "../net/race-schedule";
import { CALL_BEFORE_MS, nextSeriesSlot, qualifyingId, racesOverlap, SERIES_TICK_S, type RaceSeriesId, type SeriesEntry } from "../net/race-series";

/** A race that can be entered ahead: one of the three, with its number and start */
export type BookableRace = ScheduledRaceInfo & { index: number; startsMs: number; series: RaceSeriesId };

/** Race A is on a new car and circuit at every start: no board of its own is named, and only the server knows the next */
export const onNewPairEachStart = (race: Pick<ScheduledRaceInfo, "series" | "combo"> | null): boolean => race?.series === "a" && race.combo === undefined;

/** When the race just driven starts next, whatever it is on then (epoch ms on this device's clock); null for no race of the three */
export function nextStartMsOf(race: ScheduledRaceInfo | null, nowMs: number): number | null {
  if (!race?.series || race.index === undefined || race.startsMs === null) return null;
  const offsetMs = race.startsMs - race.index * SERIES_TICK_S * 1000;
  return nextSeriesSlot(race.series, nowMs - offsetMs).startsMs + offsetMs;
}

/**
 * The next start of the race just driven, to be entered again; null once its car and circuit have changed (the server
 * says the new ones). Counted on the server's clock, which the race's own number and start give (a device's may be off)
 */
export function nextStartOf(race: ScheduledRaceInfo | null, nowMs: number): BookableRace | null {
  if (!race?.series || race.index === undefined || race.startsMs === null) return null;
  const offsetMs = race.startsMs - race.index * SERIES_TICK_S * 1000;
  const slot = nextSeriesSlot(race.series, nowMs - offsetMs);
  if (race.combo !== qualifyingId(race.series, slot.startsMs)) return null;
  return { ...race, series: race.series, index: slot.index, startsMs: slot.startsMs + offsetMs };
}

export interface RaceBooking {
  race: BookableRace;
  /** `asking`: the server hasn't answered yet (or its line dropped and is being opened again); `held`: the place is ours */
  state: "asking" | "held";
  /** Its start is near: the player is asked to come */
  called: boolean;
}

/** Why a place went without the player giving it up: refused by the server (its code), or the call not answered */
export type BookingLoss = { race: BookableRace; why: "refused"; code: string } | { race: BookableRace; why: "unanswered" };

/** What the bookings need of the game (the multiplayer manager's, or a check's) */
export interface BookingHost {
  /** Who the player is on the race server; another id than the place was taken with can't take it over */
  peerId(): string;
  /** The race server's address for a place in race `index`; null while the races are off */
  url(index: number, token: string): string | null;
  /** What goes to the server once it lets the socket in, as the lobby's own hello */
  hello(race: BookableRace): readonly unknown[];
  newToken(): string;
  open(url: string): BookingSocket;
  now(): number;
}

export type BookingSocket = Pick<WebSocket, "send" | "close" | "readyState"> & {
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
};

/** The sign of life of a place: a proxy on the way closes a socket that stays silent (ms) */
const PING_MS = 25_000;
/** A line that dropped is opened again this long after, the last wait repeated (ms) */
const RETRY_MS = [1_000, 3_000, 8_000, 20_000] as const;
/** A place handed over stays open this long, so the race's own socket is there before this one goes (ms) */
const HANDOVER_MS = 15_000;
const TICK_MS = 1_000;
const OPEN = 1;

interface Place extends RaceBooking {
  token: string;
  peer: string;
  ws: BookingSocket | null;
  tries: number;
  retryAt: number | null;
  pingAt: number;
}

export class RaceBookings {
  private readonly places = new Map<number, Place>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private list: readonly RaceBooking[] = [];
  /** A place went by itself */
  public onLost: ((loss: BookingLoss) => void) | null = null;

  constructor(private readonly host: BookingHost) {}

  /** Every race entered, soonest first: the same array until something changes (useSyncExternalStore) */
  public readonly current = (): readonly RaceBooking[] => this.list;

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public of(index: number): RaceBooking | null {
    return this.list.find((b) => b.race.index === index) ?? null;
  }

  /** The race entered that `entry` can't be driven with (never the same race); null when it fits */
  public clash(entry: SeriesEntry): RaceBooking | null {
    return this.list.find((b) => (b.race.series !== entry.series || b.race.startsMs !== entry.startsMs) && racesOverlap(b.race, entry)) ?? null;
  }

  /** Takes a place in a race ahead; false when its entries are closed or it overlaps one held */
  public book(race: BookableRace): boolean {
    if (this.places.has(race.index)) return true;
    if (race.startsMs - this.host.now() <= RACE_JOIN_CUTOFF_MS || this.clash(race)) return false;
    const place: Place = {
      race,
      state: "asking",
      called: false,
      token: this.host.newToken(),
      peer: this.host.peerId(),
      ws: null,
      tries: 0,
      retryAt: null,
      pingAt: 0,
    };
    this.places.set(race.index, place);
    this.connect(place);
    this.timer ??= setInterval(() => this.tick(), TICK_MS);
    this.changed();
    return true;
  }

  /** Gives a place up */
  public cancel(index: number): void {
    const place = this.places.get(index);
    if (place) this.drop(place);
  }

  /**
   * The player goes to the race: what the multiplayer manager enters it with. The place is kept under them until the
   * race's own socket has taken it over
   */
  public take(index: number): { index: number; token: string } | null {
    const place = this.places.get(index);
    if (!place) return null;
    const ws = place.ws;
    place.ws = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      if (place.peer === this.host.peerId()) setTimeout(() => close(ws), HANDOVER_MS);
      else close(ws);
    }
    this.drop(place);
    return { index, token: place.token };
  }

  /** Every place given up */
  public clear(): void {
    for (const place of [...this.places.values()]) this.drop(place);
  }

  private connect(place: Place): void {
    place.retryAt = null;
    const url = this.host.url(place.race.index, place.token);
    if (!url) return this.retry(place);
    let ws: BookingSocket;
    try {
      ws = this.host.open(url);
    } catch {
      return this.retry(place);
    }
    place.ws = ws;
    ws.onmessage = (ev) => {
      if (place.ws !== ws || typeof ev.data !== "string" || ev.data === "pong") return;
      let data: unknown;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      const t = typeof data === "object" && data !== null ? (data as { t?: unknown }).t : undefined;
      if (typeof t !== "string") return; // The lobby's own talk
      if (t === "welcome") {
        for (const message of this.host.hello(place.race)) ws.send(JSON.stringify(message));
        place.tries = 0;
        place.pingAt = this.host.now() + PING_MS;
        if (place.state !== "held") {
          place.state = "held";
          this.changed();
        }
        return;
      }
      this.drop(place);
      this.onLost?.({ race: place.race, why: "refused", code: t });
    };
    ws.onclose = () => {
      if (place.ws !== ws) return;
      place.ws = null;
      this.retry(place);
    };
  }

  private retry(place: Place): void {
    place.retryAt = this.host.now() + RETRY_MS[Math.min(place.tries++, RETRY_MS.length - 1)];
    if (place.state === "asking") return;
    place.state = "asking";
    this.changed();
  }

  private tick(): void {
    const now = this.host.now();
    for (const place of [...this.places.values()]) {
      const left = place.race.startsMs - now;
      if (left <= RACE_JOIN_CUTOFF_MS) {
        this.drop(place);
        this.onLost?.({ race: place.race, why: "unanswered" });
        continue;
      }
      if (place.retryAt !== null && now >= place.retryAt) this.connect(place);
      if (place.ws?.readyState === OPEN && now >= place.pingAt) {
        place.pingAt = now + PING_MS;
        place.ws.send("ping");
      }
      if (!place.called && left <= CALL_BEFORE_MS) {
        place.called = true;
        this.changed();
      }
    }
  }

  private drop(place: Place): void {
    if (this.places.get(place.race.index) !== place) return;
    this.places.delete(place.race.index);
    const ws = place.ws;
    place.ws = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      close(ws);
    }
    if (this.places.size === 0 && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.changed();
  }

  private changed(): void {
    this.list = [...this.places.values()]
      .sort((a, b) => a.race.startsMs - b.race.startsMs)
      .map(({ race, state, called }) => ({ race, state, called }));
    for (const listener of [...this.listeners]) listener();
  }
}

function close(ws: BookingSocket): void {
  try {
    ws.close();
  } catch {
    // Already closed
  }
}
