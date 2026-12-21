"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { notify } from "@/components/ui";
import { cx } from "@/components/ui/styles";
import { LauncherError } from "@/lib/mods/launcher-imports";
import { desktopHas, quitToDesktop, readDesktopWindow, type DesktopWindowInfo } from "@/lib/desktop/desktop-window";
import { physicsState, wheelState } from "@/lib/desktop/desktop-status";
import { lastSimBackend } from "@/lib/desktop/sim-backend";
import { useDesktopFeature } from "./useDesktopFeature";

const NOTICE = "quit-to-desktop";

/**
 * Quit to desktop, under an lc-desktop with the "quit" feature: whether it is offered here, and the quit itself. The
 * app then puts the wheel at zero force, closes the window and exits, the same way as closing the window. While it
 * converts, downloads or installs an update it says no, and the player is told why.
 */
export function useQuitToDesktop(): { available: boolean; quit: () => void } {
  const tx = useTranslations("menu.quitDesktop");
  const available = useDesktopFeature("quit");
  const quit = useCallback(() => {
    void quitToDesktop().then(
      () => notify({ id: NOTICE, tone: "info", title: tx("closing"), duration: null, dismissible: false }),
      (err: unknown) =>
        notify({
          id: NOTICE,
          tone: "caution",
          title: err instanceof LauncherError && err.code === "busy" ? tx("busy") : tx("failed", { error: err instanceof Error ? err.message : String(err) }),
        }),
    );
  }, [tx]);
  return { available, quit };
}

/**
 * One quiet line on the title screen, in the desktop app only: its version, where the last drive's physics ran, and
 * the wheel when the app drives its force feedback. Read when the title screen opens.
 */
export function DesktopStatusLine({ className }: { className?: string }) {
  const tx = useTranslations("menu.title");
  const [info, setInfo] = useState<DesktopWindowInfo | null>(null);
  useEffect(() => {
    let live = true;
    void desktopHas("window")
      .then((has) => (has ? readDesktopWindow() : null))
      .then((next) => {
        if (live && next) setInfo(next);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (!info) return null;
  const physics = physicsState(info.status, lastSimBackend());
  const wheel = wheelState(info.status.wheel);
  const parts = [
    info.status.version ? tx("desktopVersion", { version: info.status.version }) : tx("desktopApp"),
    // Said once a drive has shown where the physics runs
    ...(physics === "notYet" ? [] : [tx(`desktopPhysics.${physics}`)]),
    ...(wheel.kind === "native" ? [tx("desktopWheel", { device: wheel.device })] : []),
  ];
  return <p className={cx("m-0 min-w-0 truncate text-lc-ui-sm text-lc-slate", className)}>{parts.join(" · ")}</p>;
}
