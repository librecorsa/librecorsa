"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, Segmented, Select, SettingRow, Toggle } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { cx } from "@/components/ui/styles";
import { SettingsCard } from "@/components/settings/fields";
import { DesktopFfbSettings } from "@/components/settings/DesktopFfbSettings";
import { DesktopOfflineSettings } from "@/components/settings/DesktopOfflineSettings";
import { DesktopTelemetrySettings } from "@/components/settings/DesktopTelemetrySettings";
import {
  canListScreens,
  changeDesktopWindow,
  desktopHas,
  listScreens,
  readDesktopWindow,
  sameRect,
  screenPermission,
  WINDOW_MODES,
  type DesktopWindowInfo,
  type ScreenChoice,
  type ScreenList,
  type WindowChange,
  type WindowMode,
} from "@/lib/desktop/desktop-window";
import { physicsState, wheelState } from "@/lib/desktop/desktop-status";
import { lastSimBackend } from "@/lib/desktop/sim-backend";

/** The screen choice "where the browser puts it" in the list */
const AUTO = "auto";

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Settings > Display > Desktop app, under lc-desktop only (its "window" feature; SettingsScreen leaves the tab out
 * elsewhere): how the window opens (mode, screen, uncapped frame rate, and WebGPU on Linux), Restart window to put that
 * in place, the force-feedback choices (DesktopFfbSettings), the telemetry logs (DesktopTelemetrySettings), the files kept for
 * offline play (DesktopOfflineSettings), and a short
 * status of what the app does natively. The window's choices are lc-desktop's (window.json in its config folder), not
 * the page's: they change the next time the window opens. A command-line option the app was started with holds its
 * setting for that run.
 */
export function DesktopSettings() {
  const tx = useTranslations("settings.desktop");
  const [info, setInfo] = useState<DesktopWindowInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Something was saved since this window opened: Restart window puts it in place */
  const [pending, setPending] = useState(false);
  const [restart, setRestart] = useState<"idle" | "asking" | "restarting">("idle");
  const [screens, setScreens] = useState<ScreenList | null>(null);
  const [permission, setPermission] = useState<PermissionState | "unsupported">("unsupported");

  useEffect(() => {
    let live = true;
    void (async () => {
      if (!(await desktopHas("window"))) return;
      const next = await readDesktopWindow().catch(() => null);
      if (!live || !next) return;
      setInfo(next);
      const p = await screenPermission();
      if (!live) return;
      setPermission(p);
      // Listed without a question only when the browser already lets the page see the screens
      if (p === "granted") {
        const list = await listScreens().catch(() => null);
        if (live) setScreens(list);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!info) return null;
  const { prefs, overrides } = info;

  const save = async (change: WindowChange): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      setInfo(await changeDesktopWindow(change));
      setPending(true);
    } catch (err) {
      setError(tx("saveFailed", { error: messageOf(err) }));
    } finally {
      setSaving(false);
    }
  };

  // The browser asks the player the first time; refused, it says so from then on
  const findScreens = async (): Promise<void> => {
    try {
      setScreens(await listScreens());
      setPermission("granted");
    } catch {
      setPermission(await screenPermission());
    }
  };

  const restartWindow = async (): Promise<void> => {
    setRestart("restarting");
    setError(null);
    try {
      // The window closes and opens again: nothing more happens on this page
      await changeDesktopWindow({ restart: true });
    } catch (err) {
      setRestart("idle");
      setError(tx("restartFailed", { error: messageOf(err) }));
    }
  };

  const screenName = (s: ScreenChoice, i: number): string => s.label || tx("screenNumber", { number: i + 1 });
  const listed = screens?.screens ?? [];
  const chosen = prefs.screen;
  const chosenAt = chosen ? listed.findIndex((s) => sameRect(s, chosen)) : -1;
  const screenOptions = [
    { id: AUTO, label: tx("screenAuto") },
    ...listed.map((s, i) => ({
      id: String(i),
      label: screenName(s, i),
      detail: `${s.width} × ${s.height}${i === screens?.primary ? ` · ${tx("screenMain")}` : ""}`,
    })),
    // Chosen before, and not in the list (not listed yet, or unplugged): still shown as the choice
    ...(chosen && chosenAt < 0 ? [{ id: "saved", label: chosen.label || tx("screenSaved"), detail: `${chosen.width} × ${chosen.height}` }] : []),
  ];
  const screenValue = !chosen ? AUTO : chosenAt >= 0 ? String(chosenAt) : "saved";
  const pickScreen = (id: string): void => {
    if (id === screenValue || id === "saved") return;
    void save({ screen: id === AUTO ? null : listed[Number(id)] ?? null });
  };
  const showScreenList = permission === "granted" || chosen !== null;

  const fixedHere = tx("fixedByOption");
  const physics = physicsState(info.status, lastSimBackend());
  const wheel = wheelState(info.status.wheel);
  const value = "text-lc-ui-sm text-lc-chalk";

  return (
    <>
      <SettingsCard title={tx("window")} description={tx("windowNote")}>
        <SettingRow label={tx("mode")} hint={tx("modeHint")} disabled={overrides.fullscreen} disabledReason={fixedHere}>
          <Segmented<WindowMode>
            options={WINDOW_MODES.filter((m) => info.modes.includes(m)).map((m) => ({ id: m, label: tx(`modes.${m}`) }))}
            value={overrides.fullscreen ? "fullscreen" : prefs.mode}
            onChange={(mode) => void save({ mode })}
            size="sm"
          />
        </SettingRow>
        {canListScreens() ? (
          <SettingRow
            label={tx("screen")}
            hint={permission === "denied" ? tx("screenDenied") : showScreenList ? tx("screenHint") : tx("screenAsk")}
            disabled={permission === "denied" && chosen === null}
            disabledReason={tx("screenDenied")}
          >
            {showScreenList ? (
              <Select options={screenOptions} value={screenValue} onChange={pickScreen} compact />
            ) : (
              <Button size="sm" variant="secondary" icon={<Icon name="display" />} disabled={permission === "denied"} onClick={() => void findScreens()}>
                {tx("screenFind")}
              </Button>
            )}
          </SettingRow>
        ) : null}
        <SettingRow label={tx("uncapped")} hint={tx("uncappedHint")} disabled={overrides.uncappedFps !== null} disabledReason={fixedHere}>
          <Toggle checked={overrides.uncappedFps ?? prefs.uncappedFps} onChange={(on) => void save({ uncappedFps: on })} />
        </SettingRow>
        {info.webgpuSwitch ? (
          <SettingRow label={tx("webgpu")} hint={tx("webgpuHint")} disabled={overrides.webgpu !== null} disabledReason={fixedHere}>
            <Toggle checked={overrides.webgpu ?? prefs.webgpu} onChange={(on) => void save({ webgpu: on })} />
          </SettingRow>
        ) : null}
        <SettingRow
          label={tx("restartLabel")}
          hint={
            <span role={error ? "alert" : undefined} className={cx(error && "text-lc-caution")}>
              {error ?? (pending ? tx("restartPending") : tx("restartHint"))}
            </span>
          }
          disabled={!info.window}
          disabledReason={tx("restartNoWindow")}
        >
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="restart" />}
            loading={restart === "restarting"}
            disabled={!info.window || saving || restart === "restarting"}
            onClick={() => setRestart("asking")}
          >
            {tx("restart")}
          </Button>
        </SettingRow>
      </SettingsCard>

      <DesktopFfbSettings />

      <DesktopTelemetrySettings />

      <DesktopOfflineSettings />

      <SettingsCard title={tx("status")}>
        <SettingRow label={tx("physics")}>
          <span className={value}>{tx(`physicsState.${physics}`)}</span>
        </SettingRow>
        <SettingRow label={tx("wheel")}>
          <span className={value}>{wheel.kind === "none" ? tx("wheelState.none") : tx(`wheelState.${wheel.kind}`, { device: wheel.device })}</span>
        </SettingRow>
        {info.status.version ? (
          <SettingRow label={tx("version")}>
            <span className={cx(value, "tabular-nums")}>{info.status.version}</span>
          </SettingRow>
        ) : null}
      </SettingsCard>

      <ConfirmDialog
        open={restart === "asking"}
        tone="info"
        title={tx("restartTitle")}
        confirmLabel={tx("restart")}
        cancelLabel={tx("notNow")}
        icon={<Icon name="restart" size="lg" />}
        onConfirm={() => void restartWindow()}
        onCancel={() => setRestart("idle")}
      >
        {tx("restartBody")}
      </ConfirmDialog>
    </>
  );
}
