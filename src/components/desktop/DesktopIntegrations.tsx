"use client";

import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { notify } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import {
  desktopHas,
  openPlayerFolder,
  readWheel,
  sendPresence,
  sendTelemetryDrive,
  sendWheelRange,
  takeLink,
  type DesktopFeature,
  type PresenceUpdate,
  type TelemetryDrive,
  type WheelView,
} from "@/lib/desktop/desktop-api";
import { onPlayerFile } from "@/lib/desktop/player-files";
import {
  getTitlePanel,
  joinableRoom,
  joinButtonWanted,
  presenceFor,
  presenceSessionKey,
  presenceWanted,
  subscribePresenceWanted,
  subscribeTitlePanel,
  type JoinRoomView,
  type PresenceInput,
} from "@/lib/desktop/presence";
import { loadStreamerMode, subscribeStreamerMode } from "@/lib/net/invite-room";
import { wheelNotices } from "@/lib/desktop/wheel-notices";
import { noteWheelRange, wheelRangeRequest } from "@/lib/desktop/wheel-range";
import { REPLAY_FILE_EXT } from "@/lib/sim/replay-file";

/*
 * What the desktop app (lc-desktop) adds around the game, mounted once by the simulator: Discord presence fed with
 * what the player is doing, notices for a wheel plugged in or out (or held by another app), notices for files saved in
 * the player's folders, an archive dropped on the window going to the Mods panel, the car's steering rotation set on
 * the wheel while it is driven, the drive the telemetry export logs, and the room a `librecorsa://join/<code>` link
 * asks to join. Each runs only when the desktop
 * app lists its feature; on the web and in the older Go launcher this draws and sends nothing.
 */

/** The desktop app's features in this window, once known */
function useDesktopFeatures(): ReadonlySet<DesktopFeature> {
  const [features, setFeatures] = useState<ReadonlySet<DesktopFeature>>(() => new Set());
  useEffect(() => {
    let live = true;
    const all: DesktopFeature[] = ["save-file", "user-folders", "wheel", "drop-install", "presence", "presence-join", "wheel-range", "telemetry", "links"];
    void Promise.all(all.map(async (f) => ((await desktopHas(f)) ? f : null))).then((has) => {
      if (live) setFeatures(new Set(has.filter((f): f is DesktopFeature => f !== null)));
    });
    return () => {
      live = false;
    };
  }, []);
  return features;
}

const ARCHIVE = /\.(zip|7z|rar)$/i;

export interface DesktopIntegrationsProps {
  /** What the player is doing, for Discord (the title menu's panel is read here) */
  activity: Omit<PresenceInput, "titlePanel">;
  /** The online room the player is in, for the Join button (the settings and streamer mode are read here) */
  room: Omit<JoinRoomView, "presence" | "joinButton" | "streamer">;
  /** The loading screen covers the game: the wheel's wait pauses so the page's own downloads have every connection */
  covered: boolean;
  /** An archive dropped now goes to the Mods panel: the title menu is up, nothing over it, not loading */
  dropHere: boolean;
  onDropArchive: (file: File) => void;
  /** A drive with the wheel loads or runs: the car's steering lock and the player's own rotation (deg); null otherwise */
  wheelRange: { carLockDeg: number; playerDeg: number } | null;
  /** The drive the telemetry export logs (telemetry-drive.ts): `driving: false` when none runs */
  telemetryDrive: TelemetryDrive;
  /** A `librecorsa://join/<code>` link opened while the game runs: the room's code, to take as a `?room=` invite */
  onJoinLink: (room: string) => void;
}

export function DesktopIntegrations({ activity, room, covered, dropHere, onDropArchive, wheelRange, telemetryDrive, onJoinLink }: DesktopIntegrationsProps) {
  const features = useDesktopFeatures();
  const t = useTranslations("game.desktop");
  usePlayerFileNotices(features.has("save-file"));
  useWheelNotices(features.has("wheel") && !covered);
  useCarRotation(features.has("wheel-range"), wheelRange);
  useTelemetryDrive(features.has("telemetry"), telemetryDrive);
  usePresenceFeed(features.has("presence"), features.has("presence-join"), activity, room);
  useJoinLinks(features.has("links") && !covered, onJoinLink);
  const dropping = useArchiveDrop(features.has("drop-install"), dropHere, onDropArchive);
  if (!dropping) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-(--z-lc-notice) flex items-center justify-center bg-lc-void/80 p-6 backdrop-blur-sm"
    >
      <div className="flex max-w-md flex-col items-center gap-3 rounded-lc-card border-2 border-dashed border-lc-volt px-10 py-9 text-center">
        <Icon name="download" size="lg" className="text-lc-volt" />
        <p className="m-0 text-lg font-semibold text-lc-chalk">{t("drop.title")}</p>
        <p className="lc-hint m-0">{t("drop.hint")}</p>
      </div>
    </div>
  );
}

/** A file saved in the player's folders says where, with "Show in folder"; one that couldn't be says it was downloaded */
function usePlayerFileNotices(on: boolean) {
  const t = useTranslations("game.desktop.files");
  const tRef = useRef(t);
  tRef.current = t;
  useEffect(() => {
    if (!on) return;
    return onPlayerFile((e) => {
      const tx = tRef.current;
      if (e.kind === "saved") {
        const { folder, name, dir } = e.file;
        notify({
          tone: "success",
          title: tx("saved", { name }),
          detail: dir,
          icon: <Icon name="downloaded" size="md" />,
          duration: 8000,
          // Clips and results are saved over a replay or the results, where the centre is quiet: it shows there too, as
          // its compact line (no folder, no button), rather than waiting for a pause
          driving: true,
          actions: [{ label: tx("showInFolder"), onPress: () => void openPlayerFolder(folder, name).catch(() => {}) }],
        });
      } else {
        notify({ tone: "caution", title: tx("failed"), detail: e.error, duration: 8000, driving: true });
      }
    });
  }, [on]);
}

/**
 * The wheel's state, waited on with a long poll: a wheel plugged in, unplugged or held by another app says so. On
 * track the notice is the centre's quiet compact line (a top-slot message with no actions)
 */
function useWheelNotices(on: boolean) {
  const t = useTranslations("game.desktop.wheel");
  const tRef = useRef(t);
  tRef.current = t;
  // Kept across pauses of the wait, so a wheel plugged in meanwhile is still told once
  const last = useRef<WheelView | null>(null);
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const prev = last.current;
          const next = await readWheel(prev?.version, prev ? 20 : 0, stop.signal);
          if (prev && next.version !== prev.version) {
            for (const n of wheelNotices(prev, next)) {
              const tx = tRef.current;
              notify({
                slot: "top",
                key: `wheel-${n.kind}`,
                tone: n.kind === "connected" ? "success" : "caution",
                icon: <Icon name="forceFeedback" size="md" />,
                title: n.kind === "connected" ? tx("connected", { name: n.name }) : tx(n.kind),
                duration: 5000,
              });
            }
          }
          last.current = next;
          // The rotation the wheel turns now: the steering axis is read over it (desktop/wheel-range.ts)
          noteWheelRange(next.closing ? null : next.rangeDeg);
          // The app is quitting, or restarting for an update (the page stays): asked again once it is back
          if (next.closing) await new Promise((r) => setTimeout(r, 5000));
        } catch {
          if (stop.signal.aborted) return;
          noteWheelRange(null);
          // The app is restarting, or a call failed: asked again a little later
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    })();
    return () => stop.abort();
  }, [on]);
}

/**
 * Rooms `librecorsa://join/<code>` links ask to join while the game runs (the app hands them over, links.rs), waited on
 * with a long poll. Each is given once; the simulator takes it as it takes a `?room=` invite. Paused while the loading
 * screen covers the game: a link handed over meanwhile waits in the app.
 */
function useJoinLinks(on: boolean, onJoin: (room: string) => void) {
  const onJoinRef = useRef(onJoin);
  onJoinRef.current = onJoin;
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const taken = await takeLink(25, stop.signal);
          if (taken.join) onJoinRef.current(taken.join);
          // The app is quitting, or restarting for an update (the page stays): asked again once it is back
          if (taken.closing) await new Promise((r) => setTimeout(r, 5000));
        } catch {
          if (stop.signal.aborted) return;
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    })();
    return () => stop.abort();
  }, [on]);
}

/**
 * The car's steering rotation, asked for as a drive with the wheel loads (before its first force, so the wheel opens with
 * it) and whenever the car, its lock or the player's rotation changes; nothing asked for otherwise, and as the page goes.
 * The app answers with the rotation set now; the wheel's long poll above follows it from there.
 */
function useCarRotation(on: boolean, drive: { carLockDeg: number; playerDeg: number } | null) {
  const want = drive ? wheelRangeRequest(drive.carLockDeg, drive.playerDeg) : null;
  const key = want ? `${want.carDeg}/${want.playerDeg}` : "none";
  const latest = useRef(want);
  latest.current = want;
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!on || sent.current === key) return;
    // Sent at once on the first run too: a car left from a page before this one (reloaded, or its window reopened) goes
    sent.current = key;
    void sendWheelRange(latest.current)
      .then((info) => {
        // An answer to an older ask is left to the long poll
        if (sent.current === key) noteWheelRange(info.rangeDeg);
      })
      .catch(() => {
        // Asked again with the next change
        if (sent.current === key) sent.current = null;
      });
  }, [on, key]);
  useEffect(() => {
    if (!on) return;
    const onHide = () => {
      if (sent.current !== null && sent.current !== "none") void sendWheelRange(null, true).catch(() => {});
      sent.current = null;
      noteWheelRange(null);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [on]);
}

/**
 * The drive the telemetry export logs, told when it starts, changes or ends; ended as the page goes (the app also ends
 * the stint when the page's connection closes)
 */
function useTelemetryDrive(on: boolean, drive: TelemetryDrive) {
  const key = JSON.stringify(drive);
  const latest = useRef(drive);
  latest.current = drive;
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!on || sent.current === key) return;
    sent.current = key;
    void sendTelemetryDrive(latest.current).catch(() => {
      // Told again with the next change
      if (sent.current === key) sent.current = null;
    });
  }, [on, key]);
  useEffect(() => {
    if (!on) return;
    const onHide = () => {
      if (sent.current !== null && latest.current.driving) void sendTelemetryDrive({ driving: false }, true).catch(() => {});
      sent.current = null;
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [on]);
}

/**
 * What the player is doing, sent to Discord when it changes (and while they want it); cleared when they don't. With the
 * Join button on (and the app able to show it), the room's code goes with it while the room is open to anyone with the
 * code; the next update leaves it out once it isn't
 */
function usePresenceFeed(on: boolean, canJoin: boolean, activity: Omit<PresenceInput, "titlePanel">, room: DesktopIntegrationsProps["room"]) {
  const t = useTranslations("game.desktop.presence");
  const wanted = useSyncExternalStore(subscribePresenceWanted, presenceWanted, () => false);
  const joinWanted = useSyncExternalStore(subscribePresenceWanted, joinButtonWanted, () => false);
  // Unknown is on: no room is said until streamer mode is known to be off
  const streamer = useSyncExternalStore(subscribeStreamerMode, () => loadStreamerMode(), () => true);
  const titlePanel = useSyncExternalStore(subscribeTitlePanel, getTitlePanel, () => null);
  const input: PresenceInput = { ...activity, titlePanel };
  const live = on && wanted;
  const joinRoom = joinableRoom({ ...room, presence: live, joinButton: canJoin && joinWanted, streamer });
  const update = { ...presenceFor(input, (key, values) => t(key as Parameters<typeof t>[0], values)), ...(joinRoom ? { joinRoom } : {}) };
  const sessionKey = presenceSessionKey(update, input);
  // What to say, as one string: the effect runs only when it changes
  const words = live ? JSON.stringify(update) : "off";
  const started = useRef<{ key: string; at: number } | null>(null);
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!on) return;
    if (started.current?.key !== sessionKey) started.current = { key: sessionKey, at: Date.now() };
    const next: PresenceUpdate = words === "off" ? { activity: "off" } : { ...(JSON.parse(words) as PresenceUpdate), startedAt: started.current.at };
    const text = JSON.stringify(next);
    // Sent only when it changes (nothing to clear before anything was sent); the app keeps Discord's own limit
    if (sent.current === text || (sent.current === null && words === "off")) return;
    sent.current = text;
    void sendPresence(next).catch(() => {});
  }, [on, words, sessionKey]);
  // A page going away (closed, reloaded) takes its activity with it
  useEffect(() => {
    if (!on) return;
    const onHide = () => {
      if (sent.current && !sent.current.includes('"activity":"off"')) void sendPresence({ activity: "off" }, true).catch(() => {});
      sent.current = null;
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [on]);
}

/**
 * A file dragged over the window. Files only (the HUD editor's and the touch layout's drags are left alone), and
 * always kept from the browser, which would otherwise open the file in place of the game. Shown and taken only when
 * `here`; a folder or another kind of file is told what is taken. Returns whether the overlay shows.
 */
function useArchiveDrop(on: boolean, here: boolean, onArchive: (file: File) => void): boolean {
  const t = useTranslations("game.desktop.drop");
  const [shown, setShown] = useState(false);
  const latest = useRef({ here, onArchive, t });
  latest.current = { here, onArchive, t };
  useEffect(() => {
    if (!here) setShown(false);
  }, [here]);
  useEffect(() => {
    if (!on) return;
    let depth = 0;
    const files = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth++;
      if (latest.current.here) setShown(true);
    };
    const over = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = latest.current.here ? "copy" : "none";
    };
    const leave = (e: DragEvent) => {
      if (!files(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setShown(false);
    };
    const drop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      setShown(false);
      const { here: now, onArchive: take, t: tx } = latest.current;
      if (!now || !e.dataTransfer) return;
      const items = Array.from(e.dataTransfer.items ?? []);
      const folder = items.some((i) => i.kind === "file" && i.webkitGetAsEntry?.()?.isDirectory);
      const dropped = Array.from(e.dataTransfer.files);
      // A saved replay is the menu's to open (useSavedReplays)
      if (dropped.length === 1 && dropped[0].name.toLowerCase().endsWith(`.${REPLAY_FILE_EXT}`)) return;
      const archives = dropped.filter((f) => ARCHIVE.test(f.name));
      if (folder || archives.length === 0) {
        notify({ tone: "caution", title: tx("notAccepted"), duration: 6000 });
        return;
      }
      if (dropped.length > 1) {
        notify({ tone: "caution", title: tx("oneAtATime"), duration: 6000 });
        return;
      }
      take(archives[0]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [on]);
  return on && here && shown;
}
