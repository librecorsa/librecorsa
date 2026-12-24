"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { SettingRow, Toggle } from "@/components/ui";
import { SettingsCard } from "@/components/settings/fields";
import { changeFfb, desktopHas, readFfb, type FfbInfo, type FfbPrefs } from "@/lib/desktop/desktop-api";

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Settings > Display > Desktop app > Force feedback, under an lc-desktop with the "ffb-playout" feature (nothing shows
 * anywhere else): the 500 Hz playout and matching the car's steering rotation, the latter only where the app can set a
 * wheel's rotation (macOS and Linux). The choices are lc-desktop's (ffb.json in its config folder) and take effect at
 * once; a command-line option the app was started with holds the playout for that run.
 */
export function DesktopFfbSettings() {
  const tx = useTranslations("settings.desktop");
  const [info, setInfo] = useState<FfbInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      if (!(await desktopHas("ffb-playout"))) return;
      const next = await readFfb().catch(() => null);
      if (live && next) setInfo(next);
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!info) return null;

  const save = async (change: Partial<FfbPrefs>): Promise<void> => {
    setError(null);
    try {
      setInfo(await changeFfb(change));
    } catch (err) {
      setError(tx("saveFailed", { error: messageOf(err) }));
    }
  };

  const rotationNow = info.prefs.matchCarRotation && info.rangeDeg !== null;
  return (
    <SettingsCard title={tx("ffb")} description={tx("ffbNote")}>
      <SettingRow label={tx("playout")} hint={tx("playoutHint")} disabled={info.overrides.playout !== null} disabledReason={tx("fixedByOption")}>
        <Toggle checked={info.overrides.playout ?? info.prefs.playout} onChange={(on) => void save({ playout: on })} />
      </SettingRow>
      {info.rangeSupported ? (
        <SettingRow label={tx("matchRotation")} hint={rotationNow ? `${tx("matchRotationHint")} ${tx("matchRotationNow", { deg: info.rangeDeg ?? 0 })}` : tx("matchRotationHint")}>
          <Toggle checked={info.prefs.matchCarRotation} onChange={(on) => void save({ matchCarRotation: on })} />
        </SettingRow>
      ) : null}
      {error ? (
        <p role="alert" className="lc-hint m-0 text-lc-caution">
          {error}
        </p>
      ) : null}
    </SettingsCard>
  );
}
