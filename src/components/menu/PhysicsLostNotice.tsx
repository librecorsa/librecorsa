"use client";

import React, { useId, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Overlay } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import type { PhysicsLostKind } from "@/lib/sim/v4-start-wait";

export interface PhysicsLostNoticeProps {
  /** What happened; null while the physics runs (it stays mounted, so it leaves with its exit motion) */
  kind: PhysicsLostKind | null;
  onReloadPage: () => void;
  /** Loads the game's default circuit in place of one the cars can't drive on */
  onOtherCircuit: () => void;
}

/**
 * Over everything when the physics can't drive the car: it could not start here or stopped, the circuit has no road for
 * it, or the circuit did not download. Nothing else drives in its place, so the only way on is its button (as
 * GpuLostNotice: Esc, B and a press on the scrim are held).
 */
export function PhysicsLostNotice({ kind: kindNow, onReloadPage, onOtherCircuit }: PhysicsLostNoticeProps) {
  const titleId = useId();
  const bodyId = useId();
  const tx = useTranslations("menu.physicsLost");
  const tg = useTranslations("menu.gpuLost");
  // Drawn as it last was while it leaves
  const last = useRef<PhysicsLostKind>("failed");
  if (kindNow) last.current = kindNow;
  const kind = last.current;
  const copy = {
    failed: { title: tx("failedTitle"), body: tx("failedBody") },
    circuit: { title: tx("circuitTitle"), body: tx("circuitBody") },
    download: { title: tx("downloadTitle"), body: tx("downloadBody") },
  }[kind];

  return (
    <Overlay
      open={kindNow !== null}
      onDismiss={() => {}}
      dismissOnBackdrop={false}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      className="lc-glass flex w-full max-w-[36rem] [backdrop-filter:none] flex-col gap-5 rounded-lc-sheet p-6 text-lc-chalk shadow-lc-sheet phone:p-5"
    >
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-px inline-flex shrink-0 text-lc-crimson [&_svg]:size-6">
          <Icon name="warning" size="lg" />
        </span>
        <div className="flex min-w-0 flex-col gap-2">
          <h2 id={titleId} className="lc-h3 text-[20px]">
            {copy.title}
          </h2>
          <p id={bodyId} className="lc-body m-0">
            {copy.body}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2.5">
        {kind === "circuit" ? (
          <Button variant="primary" size="md" icon={<Icon name="refresh" />} onClick={onOtherCircuit} data-nav-default="">
            {tx("circuitAction")}
          </Button>
        ) : (
          <Button variant="primary" size="md" icon={<Icon name="refresh" />} onClick={onReloadPage} data-nav-default="">
            {tg("reloadPage")}
          </Button>
        )}
      </div>
    </Overlay>
  );
}
