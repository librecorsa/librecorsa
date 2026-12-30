"use client";

/**
 * The start of a shootout run while a car is ahead of the player (lib/hillclimb/hill-queue.ts): a word on whose turn
 * it is as the player sits behind it, television's graphics over its run up the hill, and the call to move up.
 */
import React, { useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "use-intl/react";
import { useFocusNav } from "@/components/menu/useFocusNav";
import { HillBroadcast } from "@/components/hud/HillBroadcast";
import { HUD_GLASS } from "@/components/hud/hud-format";
import { shootoutAir } from "@/components/hillclimb/shootout-air";
import type { HillWho } from "@/components/hillclimb/hill-ui";
import type { HillClimbWeekend } from "@/components/hillclimb/useHillClimbWeekend";
import { Button, cx } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { useUiPortalRoot } from "@/lib/display/ui-frame";
import { hillFilmShown } from "@/lib/hillclimb/hill-film";
import { runMs } from "@/lib/hillclimb/pace";
import { runningOrder, type HillWeekend } from "@/lib/hillclimb/weekend";

const noFilm = () => null;

export const HillQueueHud: React.FC<{ hill: HillClimbWeekend; weekend: HillWeekend; queue: NonNullable<HillClimbWeekend["queue"]>; who: (id: string) => HillWho; paused: boolean }> = ({
  hill,
  weekend,
  queue,
  who,
  paused,
}) => {
  const tx = useTranslations("menu.hillClimb");
  const th = useTranslations("hud.hillRun.queue");
  const root = useRef<HTMLDivElement | null>(null);
  const page = useUiPortalRoot();
  const film = useSyncExternalStore(hillFilmShown.subscribe, hillFilmShown.get, noFilm);
  const waiting = queue.phase !== "up";
  // (the car stands until its turn: the pad and the keys are free for the one thing to press)
  useFocusNav(root, { enabled: waiting && !paused, keyboardBack: false, autoFocus: true });

  if (queue.phase === "away" && page) {
    const batch = weekend.entries[queue.entry].batch;
    const order = runningOrder(weekend, batch);
    const run = weekend.rivals[batch].find((r) => r.id === queue.id)?.final ?? null;
    const out = runMs(run) === null && film?.state === "over";
    const air = shootoutAir({ weekend, batch, order, n: order.findIndex((r) => r.id === queue.id), run, step: film?.passed ?? 0, out, filmed: true, gateNames: hill.gateNames, who, tx });
    return createPortal(
      <div
        ref={root}
        dir="ltr"
        translate="no"
        className={cx(
          "lc-ui-zoom pointer-events-auto fixed inset-0 z-(--z-lc-toast) flex flex-col bg-linear-to-b from-lc-void/20 via-transparent to-lc-void/30",
          "pt-[max(1.5rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))]",
          paused && "invisible",
        )}
        inert={paused}
      >
        <HillBroadcast {...air} covered={false} note={out ? th("clearing") : null} skipLabel={tx("goToStart")} onSkip={hill.skipQueue} />
      </div>,
      page,
    );
  }

  return (
    <div ref={root} role="status" className={cx("lc-arrive pointer-events-auto flex items-center gap-4 rounded-lc-row px-4 py-2.5 text-lc-chalk short:gap-3 short:px-3 short:py-1.5", HUD_GLASS)}>
      {waiting ? (
        <>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="lc-title truncate text-[17px] leading-tight short:text-[14px]">{th("after", { name: who(queue.id).name })}</span>
          </span>
          <Button size="md" variant="secondary" icon={<Icon name="skip" />} onClick={hill.skipQueue} data-nav-default="">
            {tx("goToStart")}
          </Button>
        </>
      ) : (
        <span className="lc-title text-[17px] leading-tight short:text-[14px]">{th("moveUp")}</span>
      )}
    </div>
  );
};
