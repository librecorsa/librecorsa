"use client";

/**
 * Watching and saving replays on this device: a saved one (from the library or a file) goes out on its own circuit and
 * car in a practice session, and closing it puts the player back on the title menu with their own car, circuit and
 * settings. Nothing of the player's own is written while it plays: the circuit and car switches are not remembered,
 * the replay's weather lies over the settings for the drive only, and its paint only over what is drawn.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useTranslations } from "use-intl/react";
import { notify } from "@/components/ui";
import type { ReplaysPanelProps } from "@/components/menu/ReplaysPanel";
import { showCarSkin } from "@/lib/cars/car-skins";
import type { CarId } from "@/lib/cars/car-registry";
import type { DriveSession, SessionRace } from "@/lib/drive-session";
import { pageBuild } from "@/lib/build-id";
import { packReplay } from "@/lib/replay/replay-capture";
import { decodeReplay } from "@/lib/replay/replay-codec";
import { addReplay, deliverReplayFile, replayFileBytes, type SavedReplayEntry } from "@/lib/replay/replay-library";
import { afterSavedReplay, planReplayOpen, savedViewOf, type ReplayOpenPlan } from "@/lib/replay/replay-open";
import { replayOverlay, type RulesOverlay } from "@/lib/sim/session-rules";
import { REPLAY_FILE_EXT, REPLAY_FILE_LIMITS, ReplayFileError, type DecodedReplay, type ReplayHeader, type ReplaySessionKind } from "@/lib/sim/replay-file";
import { resolveTimeOfDay, type TimeOfDayId } from "@/lib/sim/weather";
import type { TrackEnvironment } from "@/lib/sim/track-environment";
import { getTrackInfo } from "@/lib/track-registry";
import type { PlayerSettings } from "@/lib/settings/player-settings";

interface Opened {
  decoded: DecodedReplay;
  /** The file as it was: a replay opened from disk can be kept in the library */
  bytes: Uint8Array;
  from: "library" | "file";
}

/** The replay being opened or watched, kept across the simulator's remount for another circuit */
let viewing: {
  saved: Opened;
  plan: Extract<ReplayOpenPlan, { ok: true }>;
  back: { trackId: string; carId: CarId };
  /** "left": something else took its place on this circuit (a race); the player's own car and circuit are still to give back */
  stage: "waiting" | "watching" | "left";
  seenActive: boolean;
} | null = null;
/** Back on the title menu with the library open, once the player's own circuit is up */
let reopenOn: string | null = null;
/** The player's own circuit, on its way back after a replay on another */
let returningTo: string | null = null;
/** A circuit switched to for a replay: not one the player picked, until they are off it */
let borrowedTrack: string | null = null;

/** The car a simulator mounted for a saved replay opens with (LibreCorsaSimulator `openingCar`) */
export const savedReplayCar = (trackId: string): CarId | null => (savedReplayWaiting(trackId) ? viewing!.plan.carId : null);
/** A saved replay waits for this circuit: the loading screen holds for it */
export const savedReplayWaiting = (trackId: string): boolean => viewing?.stage === "waiting" && viewing.plan.trackId === trackId;
/** This circuit is about to go for the player's own: what the title menu is asked for now (a join link) waits for that one */
export const savedReplayReturning = (trackId: string): boolean => returningTo !== null && returningTo !== trackId;
/** Whether this circuit is only up for a saved replay: not one for the player's recent ones */
export function savedReplayBorrows(trackId: string): boolean {
  if (borrowedTrack !== null && borrowedTrack !== trackId && !viewing) borrowedTrack = null;
  return borrowedTrack === trackId;
}

export interface SavedReplaysInput {
  session: DriveSession | null;
  trackId: string;
  carId: CarId;
  phase: string;
  assetsReady: boolean;
  replayActive: boolean;
  /** In a room, or entered in an open race: the car is others' too, and nothing else is watched */
  inRoom: boolean;
  /** Resolves to false when the circuit was not mounted: it could not be loaded, or another was picked meanwhile */
  onSelectTrack?: (id: string, opts?: { remember?: boolean }) => void | Promise<boolean | void>;
  changeCar: (car: CarId, opts?: { remember?: boolean }) => void;
  startSession: (race: SessionRace) => void;
  leaveSession: () => void;
  whenCircuitReady: (run: () => void) => void;
  setRulesOverlay: (next: RulesOverlay | null | ((prev: RulesOverlay | null) => RulesOverlay | null)) => PlayerSettings;
  getTrackEnv: () => TrackEnvironment;
  trackTimeOfDay: TimeOfDayId | undefined;
  setLoadingVisible: (on: boolean) => void;
  /** Opens the title menu's Replays panel */
  openPanel: () => void;
  /** What the drive is, for a new save */
  soloKind: ReplaySessionKind;
  /** `leaveSession` calls this: a replay left any other way than its own exit button */
  leavingRef: MutableRefObject<() => void>;
  /** Changes with every new run */
  runKey: string;
}

export interface SavedReplays {
  /** A saved replay is on screen: not a drive (no driving time, usage or notes for it) */
  watching: boolean;
  panel: ReplaysPanelProps;
  /** Saves the replay on screen, or the run's recording; null where there's nothing new to save */
  save: (() => void) | null;
  /** "failed": packed but not kept, and `save` now downloads it */
  saveState: "idle" | "saving" | "saved" | "failed";
}

const SAVE_NOTICE = "replay-save";
const OPEN_NOTICE = "replay-open";

export function useSavedReplays(input: SavedReplaysInput): SavedReplays {
  const tx = useTranslations("menu.replays");
  const [watching, setWatching] = useState(() => viewing?.stage === "watching");
  const [watchingFile, setWatchingFile] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SavedReplays["saveState"]>("idle");
  /** A "Saved" is about the recording on screen then: gone once the replay closes, another opens or a new run starts */
  const shownFor = useRef(0);
  /** A replay that was packed but couldn't be kept: the button downloads it */
  const unkept = useRef<{ bytes: Uint8Array; header: ReplayHeader } | null>(null);
  useEffect(() => {
    shownFor.current++;
    unkept.current = null;
    setSaveState("idle");
  }, [input.replayActive, input.runKey]);
  /** A new replay parked to be read once the circuit is in, or a circuit that didn't come: renders again */
  const [waitingSeq, setWaitingSeq] = useState(0);
  const latest = useRef(input);
  latest.current = input;

  const say = useCallback((title: string, tone: "info" | "caution" | "danger" | "success" = "caution") => notify({ id: OPEN_NOTICE, tone, title, duration: 9000 }), []);
  const failure = useCallback(
    (err: unknown) => {
      const code = err instanceof ReplayFileError ? err.code : "read";
      say(tx(`errors.${code}`), "danger");
    },
    [say, tx]
  );

  /** The player's own circuit back, when the replay was on another */
  const giveBack = useCallback((own: string) => {
    const { trackId, onSelectTrack } = latest.current;
    if (own === trackId || !onSelectTrack) return;
    returningTo = own;
    void Promise.resolve(onSelectTrack(own, { remember: false })).then((landed) => {
      if (landed !== false || returningTo !== own) return;
      // It didn't come (TrackGate says why): nothing waits for it
      returningTo = null;
      reopenOn = null;
      setWaitingSeq((n) => n + 1);
    });
  }, []);

  /** The player's own car and circuit back */
  const restore = useCallback(() => {
    const v = viewing;
    if (!v) return;
    viewing = null;
    setWatching(false);
    showCarSkin(null);
    latest.current.changeCar(v.back.carId, { remember: false });
    giveBack(v.back.trackId);
  }, [giveBack]);

  /** The replay's own exit, back to the library */
  const close = useCallback(() => {
    const v = viewing;
    if (!v) return;
    reopenOn = v.back.trackId;
    viewing = null;
    const { leaveSession, changeCar } = latest.current;
    setWatching(false);
    showCarSkin(null);
    leaveSession();
    changeCar(v.back.carId, { remember: false });
    giveBack(v.back.trackId);
  }, [giveBack]);

  /**
   * Something else is on now where the replay was: it is not left for the menu. On its circuit, the player's own car and
   * circuit wait until they leave what is on (`restore`); on another, that is where they are now
   */
  const makeWay = useCallback(() => {
    const v = viewing;
    if (!v) return;
    const { trackId, session, setRulesOverlay, getTrackEnv, trackTimeOfDay } = latest.current;
    setWatching(false);
    showCarSkin(null);
    if (v.plan.trackId !== trackId) {
      viewing = null;
      return;
    }
    v.stage = "left";
    const next = setRulesOverlay((prev) => (prev?.source === "replay" ? null : prev));
    // (an online race brings its own weather)
    if (session?.race.kind !== "mp") getTrackEnv().setConditions(resolveTimeOfDay(next.conditions, next.timeOfDayChosen, trackTimeOfDay));
  }, []);

  /** Left some other way (a race called, the pause menu's way out): put back quietly */
  input.leavingRef.current = () => {
    if (viewing && viewing.stage !== "waiting") restore();
  };

  const start = useCallback(() => {
    const v = viewing;
    const { session, changeCar, startSession, setRulesOverlay, getTrackEnv, trackTimeOfDay, setLoadingVisible } = latest.current;
    if (!v || v.stage !== "waiting" || !session) return;
    v.stage = "watching";
    setWatching(true);
    setWatchingFile(v.saved.from === "file");
    setOpening(null);
    const header = v.saved.decoded.header;
    session.unlockAudio();
    setLoadingVisible(false);
    changeCar(v.plan.carId, { remember: false });
    if (header.driver.skinId) showCarSkin(v.plan.carId, header.driver.skinId);
    const next = setRulesOverlay(replayOverlay(header.conditions));
    getTrackEnv().setConditions(resolveTimeOfDay(next.conditions, next.timeOfDayChosen, trackTimeOfDay));
    startSession({ kind: "practice" });
    session.car.resetToStartGrid(false);
    if (!session.openSavedReplay(savedViewOf(v.saved.decoded))) {
      say(tx("notOpened"), "danger");
      close();
      return;
    }
    const geometry = header.track.geometry;
    if (geometry && geometry !== session.trackGeometry()) say(tx("circuitChanged"));
    else if (v.plan.standIn) say(tx("standIn"), "info");
  }, [close, say, tx]);

  // Read on another circuit, or before this one had loaded: now it is in
  useEffect(() => {
    if (input.assetsReady && viewing?.stage === "waiting" && viewing.plan.trackId === input.trackId && input.session) start();
  }, [input.assetsReady, input.trackId, input.session, waitingSeq, start]);

  // The replay closed (its exit button, or anything that closes one)
  useEffect(() => {
    const v = viewing;
    if (!v || v.stage === "waiting") return;
    if (v.plan.trackId !== input.trackId) return makeWay();
    if (v.stage === "left") return;
    if (input.replayActive) v.seenActive = true;
    // Only out of the practice it plays in: a race that started closed the replay itself, and must not be left
    else if (v.seenActive) (afterSavedReplay(input.session?.race.kind) === "leave" ? close : makeWay)();
  }, [input.replayActive, input.trackId, input.session, close, makeWay]);

  useEffect(() => {
    if (returningTo === input.trackId) returningTo = null;
  }, [input.trackId]);

  // Back on the title, on the player's own circuit: the library they came from
  useEffect(() => {
    if (input.phase !== "title" || reopenOn !== input.trackId) return;
    reopenOn = null;
    latest.current.openPanel();
  }, [input.phase, input.trackId]);

  const open = useCallback(
    (saved: Opened) => {
      const { trackId, carId, phase, inRoom, onSelectTrack, whenCircuitReady } = latest.current;
      if (phase !== "title" || viewing) return setOpening(null);
      if (inRoom) {
        say(tx("inRoom"));
        return setOpening(null);
      }
      const plan = planReplayOpen(saved.decoded.header);
      if (!plan.ok) {
        say(plan.mod ? tx("missingMod", { circuit: plan.circuit, mod: plan.mod }) : tx("missingCircuit", { circuit: plan.circuit }), "danger");
        return setOpening(null);
      }
      const v = { saved, plan, back: { trackId, carId }, stage: "waiting" as const, seenActive: false };
      viewing = v;
      setWaitingSeq((n) => n + 1);
      if (plan.trackId === trackId) {
        whenCircuitReady(start);
        return;
      }
      if (!onSelectTrack) {
        viewing = null;
        return setOpening(null);
      }
      borrowedTrack = plan.trackId;
      void Promise.resolve(onSelectTrack(plan.trackId, { remember: false })).then((landed) => {
        // Not mounted (TrackGate says why a circuit didn't load): nothing waits for it
        if (landed !== false || viewing !== v) return;
        viewing = null;
        setOpening(null);
      });
    },
    [say, start, tx]
  );

  const read = useCallback(
    async (id: string, bytes: () => Promise<Uint8Array | null>, from: Opened["from"]) => {
      if (viewing) return;
      setOpening(id);
      try {
        const data = await bytes();
        if (!data) {
          say(tx("errors.gone"), "danger");
          return setOpening(null);
        }
        open({ decoded: await decodeReplay(data), bytes: data, from });
      } catch (err) {
        failure(err);
        setOpening(null);
      }
    },
    [open, failure, say, tx]
  );

  const openFile = useCallback(
    (file: File) => {
      if (file.size > REPLAY_FILE_LIMITS.fileBytes) return say(tx("errors.tooBig"), "danger");
      void read("file", async () => new Uint8Array(await file.arrayBuffer()), "file");
    },
    [read, say, tx]
  );

  const watch = useCallback((entry: SavedReplayEntry) => void read(entry.id, () => replayFileBytes(entry.id), "library"), [read]);

  // A replay dropped anywhere on the title menu (other files are left to the browser, as before)
  useEffect(() => {
    if (input.phase !== "title") return;
    const files = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const over = (e: DragEvent) => {
      if (files(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      const dropped = e.dataTransfer?.files;
      if (!dropped || dropped.length !== 1 || !dropped[0].name.toLowerCase().endsWith(`.${REPLAY_FILE_EXT}`)) return;
      e.preventDefault();
      openFile(dropped[0]);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [input.phase, openFile]);

  /** Puts a packed replay in the library, and says how that went */
  const keep = useCallback(
    async (bytes: Uint8Array, header: ReplayHeader): Promise<boolean> => {
      const res = await addReplay(bytes, header);
      if ("entry" in res) {
        notify({ id: SAVE_NOTICE, tone: "success", title: tx("saved"), detail: tx("savedDetail"), duration: 6000, progress: null });
        return true;
      }
      // (no button in it: a notice's buttons are held back over a replay, as while driving; the Save button downloads)
      notify({
        id: SAVE_NOTICE,
        tone: "danger",
        title: tx(res.error === "full" ? "full" : res.error === "unavailable" ? "noStorage" : "saveFailed"),
        detail: tx("downloadDetail"),
        progress: null,
        duration: 9000,
      });
      return false;
    },
    [tx]
  );

  const busy = useRef(false);
  const save = useCallback(async () => {
    // Inside the press, as a download needs
    if (unkept.current) return deliverReplayFile(unkept.current.bytes, unkept.current.header);
    const { session, trackId, getTrackEnv, soloKind } = latest.current;
    const v = viewing;
    if (busy.current) return;
    const about = shownFor.current;
    let file: { bytes: Uint8Array; header: ReplayHeader } | null = null;
    if (v) file = v.saved.from === "file" ? { bytes: v.saved.bytes, header: v.saved.decoded.header } : null;
    const capture = v ? null : (session?.captureReplay() ?? null);
    if (!file && !capture) {
      say(tx("nothing"), "info");
      return;
    }
    busy.current = true;
    setSaveState("saving");
    notify({ id: SAVE_NOTICE, tone: "info", title: tx("saving"), progress: "indeterminate", duration: null, dismissible: false });
    try {
      if (!file && capture) {
        const info = getTrackInfo(trackId);
        file = await packReplay(capture, {
          app: pageBuild(),
          track: {
            id: trackId,
            name: info.name,
            layout: info.layout ?? "",
            geometry: capture.geometry,
            ...(info.mod ? { mod: { id: info.mod.packageId, name: info.mod.packageName, version: info.mod.version } } : {}),
          },
          kind: capture.race === "online" ? "online" : capture.race === "ai" ? "ai" : soloKind,
          conditions: { ...getTrackEnv().weather.conditions },
        });
      }
      const ok = file ? await keep(file.bytes, file.header) : false;
      if (about !== shownFor.current) return;
      if (!ok) unkept.current = file;
      setSaveState(ok ? "saved" : file ? "failed" : "idle");
    } catch (err) {
      console.warn("Saving the replay failed:", err);
      notify({ id: SAVE_NOTICE, tone: "danger", title: tx("saveFailed"), progress: null, duration: 8000 });
      setSaveState("idle");
    } finally {
      busy.current = false;
    }
  }, [keep, say, tx]);

  // One identity: the results card compares it to skip the telemetry's renders
  const onSave = useCallback(() => void save(), [save]);
  return {
    watching,
    panel: { blocked: input.inRoom ? tx("inRoom") : null, opening, onWatch: watch, onOpenFile: openFile },
    // A replay from the library is there already
    save: watching && !watchingFile ? null : onSave,
    saveState,
  };
}
