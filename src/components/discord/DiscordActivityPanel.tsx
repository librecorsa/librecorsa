"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Card, IconButton } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { lastSimBackend } from "@/lib/desktop/sim-backend";
import { discordRoomCode, type ActivityCheck } from "@/lib/discord/activity";
import { activityProbes, activityState, subscribeActivity, type ActivityProbes, type BlockedRequest } from "@/lib/discord/activity-runtime";
import { canShareMemory } from "@/lib/sim/runtime/sim-shared";
import { selectSimBackend } from "@/lib/sim/transport/select-transport";

export { startDiscordActivity } from "@/lib/discord/activity-runtime";

/** Frames drawn over the last second, while the panel is open */
function useFps(on: boolean): number | null {
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => {
    if (!on) return;
    let frames = 0;
    let since = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      frames++;
      if (now - since >= 1000) {
        setFps(Math.round((frames * 1000) / (now - since)));
        frames = 0;
        since = now;
      }
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [on]);
  return fps;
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
 * which renderer and physics it can use, the frame rate, Discord's answer, the room, and every request the Activity
 * blocked. Nothing is kept between visits.
 */
export function DiscordActivityPanel({ check }: { check: ActivityCheck }) {
  const t = useTranslations("menu.discordActivity");
  const [open, setOpen] = useState(false);
  const state = useSyncExternalStore(subscribeActivity, activityState, activityState);
  const fps = useFps(open);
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
          <Row label="crossOriginIsolated">{yesNo(globalThis.crossOriginIsolated === true)}</Row>
          <Row label="SharedArrayBuffer">{yesNo(typeof SharedArrayBuffer === "function")}</Row>
          <Row label="WebGPU">{probes ? (probes.webgpu === "yes" ? t("yes") : probes.webgpu === "none" ? t("no") : probes.webgpu === "no adapter" ? t("noAdapter") : probes.webgpu) : t("checking")}</Row>
          <Row label="WebGL2">{probes ? (probes.webgl2 === null ? t("no") : probes.webgl2 || t("yes")) : t("checking")}</Row>
          <Row label="WebRTC">{probes ? (probes.webrtc === "none" ? t("no") : probes.webrtc) : t("checking")}</Row>
          <Row label={t("fps")}>{fps ?? "…"}</Row>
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
