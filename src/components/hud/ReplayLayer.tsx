"use client";

import React, { useCallback, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import type { BroadcastChoice } from "@/lib/broadcast/programme";
import type { ReplayBroadcastSource } from "@/lib/broadcast/replay-source";
import type { DeskHost } from "@/lib/replay/camera-desk";
import type { ReplayCarView } from "@/lib/sim/replay-view";
import type { ShowContext } from "@/lib/show/show-context";
import { Icon } from "@/components/ui/icons/Icon";
import { ReplayBroadcast, ReplayOrder, useBroadcastWords } from "./broadcast/ReplayBroadcast";
import { ReplayGraphics } from "./broadcast/replay-graphics";
import { CameraDeskPanel } from "./CameraDeskPanel";
import { HUD_GLASS } from "./hud-format";
import { ReplayBar, type ReplayBarProps } from "./ReplayBar";
import { ReplayHud } from "./ReplayHud";

export interface ReplayLayerProps extends Omit<ReplayBarProps, "graphics" | "onControls" | "desk"> {
  /** The television graphics over the picture: what they are drawn from, and the look chosen */
  graphics?: {
    read: () => ReplayBroadcastSource | null;
    choice: BroadcastChoice;
    onChoose: (choice: BroadcastChoice) => void;
  };
  /** What the drive on it was called, in the player's language, where it was an event's run and not plain practice */
  session?: string;
  /** The camera desk (CameraDeskPanel.tsx): the player's own trackside cameras for this circuit */
  cameraDesk?: { host: () => DeskHost | null; trackName: string };
}

/** Everything over a replay's picture: the television graphics or the badge, the followed car's HUD, and the controls */
export const ReplayLayer: React.FC<{
  replay: ReplayLayerProps;
  view: ReplayCarView | null;
  /** The career round's names and numbers; null outside a career */
  context: ShowContext | null;
  venue: string;
}> = ({ replay: { graphics: tv, session, cameraDesk, ...bar }, view, context, venue }) => {
  const tx = useTranslations("hud");
  const tg = useTranslations("game");
  const plain = useBroadcastWords();
  const words = useMemo(() => (session ? { ...plain, practice: session } : plain), [plain, session]);
  const read = tv?.read;
  const graphics = useMemo(() => (read ? new ReplayGraphics(read) : null), [read]);
  const [deskOpen, setDeskOpen] = useState(false);
  const deskHost = deskOpen && cameraDesk ? cameraDesk.host() : null;
  // Free camera is for looking round and taking pictures, and the camera desk for placing cameras: nothing is over them
  const clear = bar.cameraMode === "free" || deskHost !== null;
  const choice = !tv || clear ? "off" : tv.choice;
  if (graphics) {
    graphics.choice = choice;
    graphics.context = context;
    graphics.venue = venue;
    graphics.words = words;
  }
  const layer = useRef<HTMLDivElement>(null);
  const controlsPx = useRef(0);
  const onControls = useCallback((px: number) => {
    controlsPx.current = px;
    layer.current?.style.setProperty("--lc-replay-controls", `${px}px`);
  }, []);
  const on = graphics !== null && choice !== "off";
  const car = bar.hudShown && view ? bar.cars.find((c) => c.id === view.id) : undefined;

  return (
    <div ref={layer} dir="ltr" className="lc-safe-frame pointer-events-none fixed z-20 select-none">
      {on ? <ReplayBroadcast graphics={graphics} controlsPx={controlsPx} /> : null}
      {on ? <ReplayOrder graphics={graphics} label={tx("timingPanels.tower.region")} /> : null}
      <div
        role="status"
        className={
          on
            ? "sr-only"
            : `lc-ui-zoom absolute top-13 left-1/2 inline-flex h-9.5 -translate-x-1/2 items-center gap-2.5 rounded-full pe-4.5 ps-3.5 text-lc-chalk sm:top-17 short:top-2 short:h-7 short:gap-1.5 short:px-3 ${HUD_GLASS}`
        }
      >
        <Icon name="replay" size="sm" className="short:size-3.5" />
        <span className="lc-disp text-[18px] short:text-[13px]">{tg("telemetryHud.replay")}</span>
      </div>
      {deskHost && cameraDesk ? <CameraDeskPanel host={deskHost} trackName={cameraDesk.trackName} onClose={() => setDeskOpen(false)} /> : null}
      {car && view && !deskHost && !on ? <ReplayHud view={view} label={car.label} color={car.color} /> : null}
      <div className="pointer-events-auto">
        <ReplayBar
          {...bar}
          // The graphics have the followed car's speed, gear and pedals on their own dial
          onToggleHud={on || deskHost ? undefined : bar.onToggleHud}
          clip={bar.clip && graphics ? { ...bar.clip, overlay: graphics.clipOverlay } : bar.clip}
          desk={cameraDesk ? { open: deskHost !== null, onToggle: () => setDeskOpen((open) => !open) } : undefined}
          graphics={tv && !clear ? { choice: tv.choice, onChoose: tv.onChoose, shown: on } : undefined}
          onControls={onControls}
        />
      </div>
    </div>
  );
};
