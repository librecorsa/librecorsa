"use client";

/**
 * The races entered ahead (race-bookings.ts) in the running game: one set for the page, kept while the scene reloads for
 * another circuit, and the question five minutes before each: "Go to Race B?" on the menus and over the pause, and a
 * line on track that says to pause for it.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { notifications, notify } from "@/components/ui";
import { getOrCreateDriverKey } from "@/lib/net/driver-key";
import { countdownLabel } from "@/lib/net/race-schedule";
import { getMultiplayerManager, newRaceToken, raceRefusal } from "@/lib/sim/multiplayer-sync";
import { RaceBookings, type BookableRace, type BookingSocket, type RaceBooking } from "@/lib/sim/race-bookings";
import { LOCAL_TIME_ZONE, minuteDate } from "./local-time";

let bookings: RaceBookings | null = null;

export function getRaceBookings(): RaceBookings {
  bookings ??= new RaceBookings({
    peerId: () => getMultiplayerManager().localPeerId,
    url: (index, token) => getMultiplayerManager().raceServerUrl(index, token),
    hello: (race) => {
      const mp = getMultiplayerManager();
      const from = mp.localPeerId;
      return [
        { ctl: mp.raceHello(race), from },
        { ctl: { type: "identify", driverKey: getOrCreateDriverKey() }, from },
      ];
    },
    newToken: newRaceToken,
    open: (url) => new WebSocket(url) as unknown as BookingSocket,
    now: Date.now,
  });
  return bookings;
}

const NONE: readonly RaceBooking[] = [];

/** Every race entered ahead, soonest first */
export const useBookedRaces = (): readonly RaceBooking[] => {
  const b = getRaceBookings();
  return useSyncExternalStore(b.subscribe, b.current, () => NONE);
};

const CALL_ID = "race-call";
const DRIVING_ID = "race-call-driving";
/** On track the call is said this many minutes before the lights */
const SAID_AT_MIN = [5, 2, 1];

/** Asks the player to come to a race whose start is near. `onGo`: to its lobby, out of whatever is on */
export function useRaceCall(booked: readonly RaceBooking[], d: { driving: boolean; onGo: (index: number) => void }): void {
  const tx = useTranslations("game.raceCall");
  const latest = useRef({ ...d, tx });
  latest.current = { ...d, tx };
  const called = booked.find((b) => b.called)?.race ?? null;
  const race = useRef<BookableRace | null>(null);
  race.current = called;
  const index = called?.index ?? null;

  useEffect(() => {
    if (index === null) return;
    const at = race.current;
    if (!at) return;
    const { series, startsMs } = at;
    const said = new Set<number>();
    const say = () => {
      const now = Date.now();
      const detail = latest.current.tx("startsIn", { time: countdownLabel(startsMs, now) });
      if (notifications.get(CALL_ID)) notifications.update(CALL_ID, { detail });
      const minutes = Math.max(1, Math.round((startsMs - now) / 60_000));
      const due = SAID_AT_MIN.find((m) => startsMs - now <= m * 60_000 && !said.has(m));
      if (due === undefined) return;
      // A later mark stands in for the ones before it (called with two minutes left)
      for (const m of SAID_AT_MIN) if (startsMs - now <= m * 60_000) said.add(m);
      if (latest.current.driving) notify({ id: DRIVING_ID, tone: "info", title: latest.current.tx("driving", { series, minutes }), duration: 8000, driving: true });
    };
    notify({
      id: CALL_ID,
      tone: "info",
      priority: "urgent",
      title: latest.current.tx("title", { series }),
      detail: latest.current.tx("startsIn", { time: countdownLabel(startsMs, Date.now()) }),
      duration: null,
      dismissible: false,
      actions: [
        { label: latest.current.tx("go"), onPress: () => latest.current.onGo(index) },
        { label: latest.current.tx("giveUp"), onPress: () => getRaceBookings().cancel(index) },
      ],
    });
    say();
    const id = window.setInterval(say, 1000);
    return () => {
      window.clearInterval(id);
      notifications.dismiss(CALL_ID, "program");
      notifications.dismiss(DRIVING_ID, "program");
    };
  }, [index]);

  // A place that went by itself is said, wherever the player is
  useEffect(() => {
    const b = getRaceBookings();
    b.onLost = (loss) => {
      const { tx: t } = latest.current;
      const { series } = loss.race;
      if (loss.why === "unanswered") notify({ tone: "neutral", title: t("freed", { series }), detail: t("freedDetail"), driving: true });
      else notify({ tone: "caution", title: t("refused", { series }), detail: raceRefusal(loss.code), driving: true });
    };
    return () => {
      b.onLost = null;
    };
  }, []);
}

/** "You're in the 17:45 Race A": said once a place is taken ahead */
export function useBookedNotice(): (race: BookableRace) => void {
  const tx = useTranslations("game.raceCall");
  const format = useFormatter();
  return (race) => {
    const time = format.dateTime(minuteDate(race.startsMs), { hour: "2-digit", minute: "2-digit", timeZone: LOCAL_TIME_ZONE });
    notify({ id: "race-booked", tone: "success", title: tx("booked", { series: race.series, time }), duration: 7000 });
  };
}
