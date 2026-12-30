"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { HoldClock } from "@/lib/broadcast/programme";
import type { TimingRow } from "@/lib/broadcast/replay-timing";
import { motionMode } from "@/components/ui/motion";
import { upper } from "@/i18n/runtime";
import { forgetWidths } from "./kit";
import { FocusClock, type ReplayGraphics } from "./replay-graphics";
import type { BroadcastWords } from "./scene";
import { sessionWord } from "../hud-format";
import { useSoloSession } from "../solo-session";

/** The layer is drawn no wider than this (px): past it the edges gain nothing and the fill costs */
const MAX_WIDTH = 2560;
/** The graphics make way for the replay's controls, and come back, about this fast (1/s) */
const YIELD_RATE = 9;
/** The followed car's introduction runs on the viewer's clock for this long (s), a paused replay's too */
const INTRO_S = 7.2;

/** The words on the graphics, in the player's language */
export function useBroadcastWords(): BroadcastWords {
  const tx = useTranslations("hud");
  const solo = useSoloSession();
  return useMemo(
    () => ({
      lap: tx("replayGraphics.lap"),
      finalLap: tx("timingPanels.tower.finalLap"),
      interval: tx("timingPanels.tower.interval"),
      gap: tx("timingPanels.tower.gap"),
      leader: tx("timingPanels.tower.leader"),
      pit: tx("timingPanels.tower.pit"),
      out: tx("timingPanels.tower.out"),
      finished: tx("timingPanels.tower.finished"),
      winner: tx("raceBroadcast.event.winner"),
      fastestLap: tx("raceBroadcast.event.fastestLap"),
      pitLane: tx("replayGraphics.pitLane"),
      best: tx("timingPanels.lap.best"),
      last: tx("timingPanels.lap.last"),
      race: tx("multiplayerPanel.settings.race"),
      // (a drive that was not a race: the hot lap, a room's practice and so on)
      practice: sessionWord({}, solo),
      battleFor: (position) => tx("raceBroadcast.battleFor", { position }),
      laps: (count) => tx("leaderboardPanel.circuitLaps", { count }),
      lapsDown: (count) => tx("raceResults.lapsDown", { count }),
      upper,
    }),
    [tx, solo]
  );
}

export interface ReplayBroadcastProps {
  graphics: ReplayGraphics;
  /** The pixels at the bottom of the window the replay's controls take now */
  controlsPx: React.RefObject<number>;
}

/**
 * The television graphics over a replay: one canvas above the picture, drawn again only when something on it moved.
 * React renders it once; the replay's clock and the car followed are read as each frame is drawn
 */
export const ReplayBroadcast: React.FC<ReplayBroadcastProps> = ({ graphics, controlsPx }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g) return;
    const clock = new FocusClock();
    const hold = new HoldClock();
    let raf = 0;
    let drawn = "";
    let bottomPx = controlsPx.current;
    let lastMs = performance.now();
    const again = () => {
      drawn = "";
    };
    // A font that arrives late (the first Greek or Turkish name) changes how wide its words are
    const onFonts = () => {
      forgetWidths();
      again();
    };
    document.fonts?.addEventListener?.("loadingdone", onFonts);
    const size = new ResizeObserver(again);
    size.observe(canvas);

    const frame = (ms: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, Math.max(0, (ms - lastMs) / 1000));
      lastMs = ms;
      const now = graphics.now();
      if (!now) {
        if (drawn !== "none") g.clearRect(0, 0, canvas.width, canvas.height);
        drawn = "none";
        return;
      }
      const still = motionMode() !== "full";
      const goal = controlsPx.current;
      bottomPx = still || Math.abs(goal - bottomPx) < 0.4 ? goal : goal + (bottomPx - goal) * Math.exp(-dt * YIELD_RATE);
      const focusForS = clock.heldFor(now, ms / 1000);
      const card = hold.settle(now.event, graphics.cardOf(now, focusForS), now.source.timeS, ms / 1000);
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (!(cssW > 0 && cssH > 0)) return;
      const px = Math.min(window.devicePixelRatio || 1, MAX_WIDTH / cssW);
      const w = Math.round(cssW * px);
      const h = Math.round(cssH * px);
      const intro = focusForS < INTRO_S ? focusForS : INTRO_S;
      const key = `${now.source.timeS}|${now.source.focusId}|${now.look}|${bottomPx}|${intro}|${hold.step}|${w}x${h}`;
      if (key === drawn) return;
      drawn = key;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      } else g.clearRect(0, 0, w, h);
      graphics.paint(g, w, h, now, { px, bottomPx: bottomPx * px, focusForS, still, card, introS: hold.introS });
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      size.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", onFonts);
    };
  }, [graphics, controlsPx]);

  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 size-full" />;
};

/** The order the graphics show, for a screen reader: the layer itself is a picture */
export const ReplayOrder: React.FC<{ graphics: ReplayGraphics; label: string }> = ({ graphics, label }) => {
  const now = graphics.now();
  const board = now?.event.timing.boardAt(now.source.timeS);
  if (!now || !board) return null;
  const name = (row: TimingRow) => {
    const car = now.event.cars.get(row.id);
    return car ? [car.first, car.last].filter(Boolean).join(" ") : row.id;
  };
  return (
    <ol className="sr-only" aria-label={label}>
      {board.rows.map((row) => (
        <li key={row.id}>{name(row)}</li>
      ))}
    </ol>
  );
};
