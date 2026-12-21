"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Card, IconButton } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { lastSimBackend } from "@/lib/desktop/sim-backend";
import { drawnFramesLastSecond } from "@/lib/render/frame-meter";
import { getMultiplayerManager } from "@/lib/sim/multiplayer-sync";
import { discordRoomCode, type ActivityCheck } from "@/lib/discord/activity";
import { activityProbes, activityState, subscribeActivity, type ActivityProbes, type BlockedRequest } from "@/lib/discord/activity-runtime";
import { canShareMemory } from "@/lib/sim/runtime/sim-shared";
import { selectSimBackend } from "@/lib/sim/transport/select-transport";

export { startDiscordActivity } from "@/lib/discord/activity-runtime";

type FrameReading = {
  /** The browser's animation frames for this page, a second */
  page: number;
  medianMs: number;
  worstMs: number;
  /** The last five seconds' `page` */
  recent: number[];
  /** Frames the game drew in the last second (frame-meter.ts); null before it drew any */
  game: number | null;
  /** The main thread's long tasks in the last second (ms); null where the browser doesn't report them */
  blockedMs: number | null;
};

/**
 * The frame rows, read once a second while the panel is open. The old meter was the first value alone: this hook's own
 * requestAnimationFrame callbacks, which every loop on the page gets together, so it counted the frames the browser
 * gave the page, not the ones the game drew, and it dropped with any busy second (a circuit loading, shaders
 * compiling) whatever came after. Beside it now: those frames' median and worst interval, the last five seconds, the
 * frames the game itself drew, and the time long tasks held the main thread
 */
function useFrameMeter(on: boolean): FrameReading | null {
  const [reading, setReading] = useState<FrameReading | null>(null);
  useEffect(() => {
    if (!on) return;
    let frames = 0;
    let intervals: number[] = [];
    let last = -1;
    let since = performance.now();
    let blocked = 0;
    const recent: number[] = [];
    let observer: PerformanceObserver | null = null;
    if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) blocked += entry.duration;
      });
      observer.observe({ type: "longtask" });
    }
    let raf = requestAnimationFrame(function tick(now) {
      frames++;
      if (last >= 0) intervals.push(now - last);
      last = now;
      if (now - since >= 1000) {
        const sorted = intervals.sort((a, b) => a - b);
        const page = Math.round((frames * 1000) / (now - since));
        recent.push(page);
        if (recent.length > 5) recent.shift();
        setReading({
          page,
          medianMs: sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 0,
          worstMs: sorted.length > 0 ? sorted[sorted.length - 1] : 0,
          recent: [...recent],
          game: drawnFramesLastSecond(now),
          blockedMs: observer ? Math.round(blocked) : null,
        });
        frames = 0;
        intervals = [];
        blocked = 0;
        since = now;
      }
      raf = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [on]);
  return reading;
}

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex min-w-0 items-baseline justify-between gap-3 py-0.5 text-[13px] leading-snug">
    <span className="shrink-0 text-lc-fog">{label}</span>
    <span translate="no" className="min-w-0 text-right font-mono break-words text-lc-chalk">
      {children}
    </span>
  </div>
);

/**
 * A small button in the corner that opens what the owner reads out from a Discord test: whether the page is isolated,
 * which renderer and physics it can use, the frames the browser gives the page and the ones the game draws, Discord's
 * answer, the room and how it is linked, and every request the Activity blocked. Nothing is kept between visits.
 */
export function DiscordActivityPanel({ check }: { check: ActivityCheck }) {
  const t = useTranslations("menu.discordActivity");
  const [open, setOpen] = useState(false);
  const state = useSyncExternalStore(subscribeActivity, activityState, activityState);
  const frames = useFrameMeter(open);
  const [probes, setProbes] = useState<ActivityProbes | null>(null);
  const [v4, setV4] = useState<string | null>(null);

  useEffect(() => {
    if (!open || probes) return;
    let live = true;
    void activityProbes().then((p) => live && setProbes(p));
    void selectSimBackend().then((c) => live && setV4(c.backend));
    return () => {
      live = false;
    };
  }, [open, probes]);

  if (check.kind === "none") return null;
  const yesNo = (v: boolean) => (v ? t("yes") : t("no"));
  const sdk = state.sdk;
  const sdkText =
    sdk === "off" ? t("sdkOff") : sdk === "starting" ? t("sdkStarting") : sdk === "ready" ? t("sdkReady") : sdk === "timeout" ? t("sdkTimeout") : t("sdkFailed", { error: sdk.failed });
  const engine = lastSimBackend();
  const physics = engine === null ? t("physicsNotYet") : engine === "page" ? (canShareMemory() ? t("physicsShared") : t("physicsMessages")) : engine;
  const kindText = (b: BlockedRequest) => t(`blockedKind.${b.kind}`);
  const mp = open ? getMultiplayerManager() : null;
  const inRoom = mp !== null && (mp.status.mode === "room_host" || mp.status.mode === "room_guest");

  return (
    <div className="fixed bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-[max(0.5rem,env(safe-area-inset-left))] z-[80]">
      {open ? (
        <Card
          title={t("title")}
          titleAs="h2"
          action={<IconButton size="sm" aria-label={t("close")} icon={<Icon name="close" />} onClick={() => setOpen(false)} />}
          className="max-h-[70dvh] w-[min(24rem,calc(100vw-1rem))] overflow-y-auto"
        >
          <Row label={t("frame")}>{check.kind === "activity" ? t("yes") : t("frameRefused", { origins: check.seen.join(", ") })}</Row>
          <Row label={t("origin")}>{location.origin}</Row>
          <Row label={t("sdk")}>
            {sdkText} · {check.launch.platform}
          </Row>
          {check.kind === "activity" ? <Row label={t("room")}>{discordRoomCode(check.launch.instanceId)}</Row> : null}
          <Row label={t("roomLink")}>{inRoom && mp ? (mp.roomRelayedByServer ? t("roomLinkServer", { status: mp.status.statusText }) : mp.status.statusText) : t("roomLinkNone")}</Row>
          <Row label="crossOriginIsolated">{yesNo(globalThis.crossOriginIsolated === true)}</Row>
          <Row label="SharedArrayBuffer">{yesNo(typeof SharedArrayBuffer === "function")}</Row>
          <Row label="WebGPU">{probes ? (probes.webgpu === "yes" ? t("yes") : probes.webgpu === "none" ? t("no") : probes.webgpu === "no adapter" ? t("noAdapter") : probes.webgpu) : t("checking")}</Row>
          <Row label="WebGL2">{probes ? (probes.webgl2 === null ? t("no") : probes.webgl2 || t("yes")) : t("checking")}</Row>
          <Row label="WebRTC">{probes ? (probes.webrtc === "none" ? t("no") : probes.webrtc) : t("checking")}</Row>
          <Row label={t("pageFrames")}>
            {frames ? t("pageFramesValue", { fps: frames.page, median: frames.medianMs.toFixed(1), worst: Math.round(frames.worstMs) }) : "…"}
          </Row>
          <Row label={t("pageFramesRecent")}>{frames ? frames.recent.join(" ") : "…"}</Row>
          <Row label={t("gameFrames")}>{frames ? (frames.game ?? t("gameFramesNone")) : "…"}</Row>
          <Row label={t("busy")}>{frames ? (frames.blockedMs === null ? t("busyUnknown") : t("busyValue", { ms: frames.blockedMs })) : "…"}</Row>
          <Row label={t("physics")}>{physics}</Row>
          <Row label={t("v4")}>{v4 ?? t("checking")}</Row>
          <Row label="/api/config">{probes ? `${probes.apiPlain} · /.proxy: ${probes.apiProxy}` : t("checking")}</Row>
          <div className="mt-2 flex flex-col gap-1">
            <span className="text-[13px] text-lc-fog">{t("blocked", { count: state.blocked.length })}</span>
            {state.blocked.length === 0 ? (
              <span className="text-[13px] text-lc-chalk">{t("blockedNone")}</span>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {state.blocked.map((b) => (
                  <li key={`${b.kind}|${b.url}|${b.detail}`} className="text-[12px] leading-snug break-all">
                    <span className="text-lc-fog">{kindText(b)}</span>{" "}
                    <span translate="no" className="font-mono text-lc-chalk">
                      {b.detail} {b.url}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      ) : (
        <Button size="xs" variant="secondary" icon={<Icon name="info" />} onClick={() => setOpen(true)}>
          {t("toggle")}
        </Button>
      )}
    </div>
  );
}
