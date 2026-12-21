"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Button, SettingRow, Toggle } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { SettingsCard } from "@/components/settings/fields";
import { desktopHas, openPlayerFolder } from "@/lib/desktop/desktop-api";
import { presenceWanted, setPresenceWanted, subscribePresenceWanted } from "@/lib/desktop/presence";

/**
 * Settings > Profile and data > Data, in the desktop app only: Discord presence on or off (shown only in a build that
 * has it), and "Open folder" for Documents/LibreCorsa, where screenshots, clips, setups and results are saved. Nothing
 * shows on the web or in the older Go launcher.
 */
export function DesktopIntegrationsSettings() {
  const tx = useTranslations("settings.profile.data.desktop");
  const [has, setHas] = useState<{ presence: boolean; folders: boolean }>({ presence: false, folders: false });
  const wanted = useSyncExternalStore(subscribePresenceWanted, presenceWanted, () => true);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all([desktopHas("presence"), desktopHas("user-folders")]).then(([presence, folders]) => {
      if (live) setHas({ presence, folders });
    });
    return () => {
      live = false;
    };
  }, []);

  if (!has.presence && !has.folders) return null;

  const open = () => {
    setOpenError(null);
    openPlayerFolder("documents").catch((err: unknown) => setOpenError(err instanceof Error ? err.message : String(err)));
  };

  return (
    <>
      {has.presence ? (
        <SettingsCard title={tx("discord")}>
          <SettingRow label={tx("discordLabel")} hint={tx("discordHint")}>
            <Toggle checked={wanted} onChange={setPresenceWanted} />
          </SettingRow>
        </SettingsCard>
      ) : null}
      {has.folders ? (
        <SettingsCard title={tx("files")}>
          <SettingRow
            label={tx("filesLabel")}
            hint={openError ? <span className="text-lc-caution">{tx("openFailed", { error: openError })}</span> : tx("filesHint")}
            hintLive="polite"
          >
            <Button size="sm" variant="secondary" icon={<Icon name="browse" />} onClick={open}>
              {tx("openFolder")}
            </Button>
          </SettingRow>
        </SettingsCard>
      ) : null}
    </>
  );
}
