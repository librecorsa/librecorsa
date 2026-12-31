"use client";

import { useSyncExternalStore, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, SettingRow } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { InputCheckCard } from "@/components/menu/steps/ControllerStep";
import { linkTo, StatusLine, useAppRunsBridge } from "@/components/menu/steps/WheelStep";
import {
  applySteerLinkControls,
  STEERLINK_PORT,
  STEERLINK_URL,
  type SteerLinkControls,
  steerLinkControlsOf,
  steerLinkControlsReady,
  withSteerLinkControls,
} from "@/lib/input/steerlink";
import { wheelFfb } from "@/lib/input/wheel-ffb";
import { autoGearbox, telemetryOut } from "./defs";
import { useSettingsEnv } from "./env";
import { SettingsCard } from "./fields";

/** The controls as they were before Apply, for Undo: kept while the page is open, so leaving the tab doesn't lose them */
let replaced: SteerLinkControls | null = null;

function ControlsCard() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.phoneLink");
  const [before, setBefore] = useState(replaced);
  const remember = (c: SteerLinkControls | null) => {
    replaced = c;
    setBefore(c);
  };
  const ready = steerLinkControlsReady(env.settings);
  return (
    <SettingsCard
      title={tx("controls")}
      rows={[{ ...autoGearbox, hint: () => tx("gearboxHint") }]}
      before={
        <SettingRow label={tx("layout")} hint={ready ? tx("layoutReady") : tx("layoutHint")} hintLive="polite">
          {ready ? (
            <>
              <Badge tone="good" dot size="sm">
                {tx("applied")}
              </Badge>
              {before ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    env.update((s) => withSteerLinkControls(s, before));
                    remember(null);
                  }}
                >
                  {tx("undo")}
                </Button>
              ) : null}
            </>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                remember(steerLinkControlsOf(env.settings));
                env.update(applySteerLinkControls);
              }}
            >
              {tx("apply")}
            </Button>
          )}
        </SettingRow>
      }
    />
  );
}

/** Whether the telemetry gets off this page: a browser can't send UDP, so a relay on this PC does (docs/TELEMETRY.md) */
function RelayStatus() {
  const tx = useTranslations("settings.phoneLink");
  const tb = useTranslations("setup.bridge");
  const { connection } = useSyncExternalStore(wheelFfb.subscribe, wheelFfb.getStatus, wheelFfb.getStatus);
  const inApp = useAppRunsBridge();
  if (connection === "connected") return <StatusLine tone="good" state={tb("connected")}>{tx("relayReady")}</StatusLine>;
  if (connection === "replaced") return <StatusLine tone="warn" state={tb("takenOver")}>{tx("relayTaken")}</StatusLine>;
  if (connection === "unreachable")
    return (
      <StatusLine tone="warn" state={tx("relayOff")}>
        {inApp ? tb("appOff") : tx.rich("relayOffLine", { link: linkTo("/download") })}
      </StatusLine>
    );
  return <StatusLine tone="neutral" state={tb("looking")}>{tb("lookingLine")}</StatusLine>;
}

function ShiftCuesCard() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.phoneLink");
  const td = useTranslations("settings.profile.data");
  const w = env.settings.wheel;
  return (
    <SettingsCard title={tx("shiftCues")} rows={[{ ...telemetryOut, advanced: false, hint: () => tx("telemetryHint") }]}>
      {w.telemetryOut && w.telemetryPort !== STEERLINK_PORT ? (
        <SettingRow label={td("udpPort")} hint={tx("portHint", { port: String(w.telemetryPort), steerLinkPort: String(STEERLINK_PORT) })}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => env.update((s) => ({ ...s, wheel: { ...s.wheel, telemetryPort: STEERLINK_PORT } }))}
          >
            {tx("usePort", { port: String(STEERLINK_PORT) })}
          </Button>
        </SettingRow>
      ) : null}
      {w.telemetryOut ? (
        <div className="pt-2">
          <RelayStatus />
        </div>
      ) : null}
    </SettingsCard>
  );
}

/**
 * Settings > Controls > Phone Link, on Windows only: SteerLink by Hyeonwoo Im, a phone as a wireless steering wheel.
 * It drives as a controller, so all there is to do here is to get it, put the controls where it sends them, and send
 * it telemetry for its shift lights and sound.
 */
export function PhoneLinkTab() {
  const tx = useTranslations("settings.phoneLink");
  return (
    <>
      <SettingsCard title="SteerLink" description={tx("description")}>
        <SettingRow label={tx("get")} hint={tx("getHint")} navDefault>
          <Button size="sm" variant="secondary" icon={<Icon name="download" />} href={STEERLINK_URL} target="_blank" rel="noopener" data-nav-default="">
            {tx("open")}
          </Button>
        </SettingRow>
      </SettingsCard>
      <ControlsCard />
      <ShiftCuesCard />
      <InputCheckCard />
    </>
  );
}
