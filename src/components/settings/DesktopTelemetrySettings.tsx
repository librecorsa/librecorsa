"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, SettingRow, Toggle } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { SettingsCard } from "@/components/settings/fields";
import { changeTelemetry, desktopHas, openPlayerFolder, readTelemetry, type TelemetryInfo, type TelemetryPrefs } from "@/lib/desktop/desktop-api";

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Settings > Display > Desktop app > Telemetry logs, under an lc-desktop with the "telemetry" feature (nothing shows
 * anywhere else): every stint driven saved as a MoTeC i2 log in Documents/LibreCorsa/Telemetry (on by default), and the
 * folder opened, the last log selected. The choice is lc-desktop's (telemetry.json in its config folder) and takes effect
 * at once.
 */
export function DesktopTelemetrySettings() {
  const tx = useTranslations("settings.desktop");
  const [info, setInfo] = useState<TelemetryInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      if (!(await desktopHas("telemetry"))) return;
      const next = await readTelemetry().catch(() => null);
      if (live && next) setInfo(next);
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!info) return null;

  const save = async (change: Partial<TelemetryPrefs>): Promise<void> => {
    setError(null);
    try {
      setInfo(await changeTelemetry(change));
    } catch (err) {
      setError(tx("saveFailed", { error: messageOf(err) }));
    }
  };

  const open = () => {
    setOpenError(null);
    openPlayerFolder("telemetry", info.last ?? undefined).catch((err: unknown) => setOpenError(messageOf(err)));
  };

  const folderHint = openError ? (
    <span className="text-lc-caution">{tx("telemetryOpenFailed", { error: openError })}</span>
  ) : info.last ? (
    tx("telemetryLast", { file: info.last })
  ) : (
    tx("telemetryFolderHint")
  );
  return (
    <SettingsCard title={tx("telemetry")} description={tx("telemetryNote")}>
      <SettingRow label={tx("telemetrySave")} hint={tx("telemetrySaveHint")}>
        <Toggle checked={info.prefs.enabled} onChange={(on) => void save({ enabled: on })} />
      </SettingRow>
      <SettingRow label={tx("telemetryFolder")} hint={folderHint} hintLive="polite">
        <Button size="sm" variant="secondary" icon={<Icon name="browse" />} onClick={open}>
          {tx("telemetryOpen")}
        </Button>
      </SettingRow>
      {error ? (
        <p role="alert" className="lc-hint m-0 text-lc-caution">
          {error}
        </p>
      ) : null}
    </SettingsCard>
  );
}
