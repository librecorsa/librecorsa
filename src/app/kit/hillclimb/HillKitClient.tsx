"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { HillCardView, HillClimbWeekend, HillRunView } from "@/components/hillclimb/useHillClimbWeekend";
import { HillClimbScreen } from "@/components/hillclimb/HillClimbScreen";
import { HillRunHud } from "@/components/hud/HillRunHud";
import { carPhysics } from "@/lib/cars/f1-mod-physics";
import { EMPTY_HILL_SAVE, withoutWeekend, withWeekend, type HillSave } from "@/lib/hillclimb/hill-save";
import type { HillRunStatus } from "@/lib/hillclimb/pace";
import { runCard, targetOf } from "@/lib/hillclimb/run-card";
import { closeBatch, newWeekend, nextSession, startSaturday, startSunday, takeMulligan, type HillWeekend } from "@/lib/hillclimb/weekend";
import { soloLightsShown, soloRunAt } from "@/lib/sim/solo-run";
import type { TireCompound } from "@/types/f1";
import { HILL_KIT_STATES, KIT_CONTEXT, KIT_FINISH_S, KIT_GATES, kitRun } from "./fixtures";

const nothing = () => {};
const PLAYER = { playerName: "Sam Kit", playerCode: "KIT" };
/** The HUD's own states, by `?hud=` */
const HUD_STATES = ["staged", "count", "go", "run", "gate", "void", "clean", "invalid", "jump", "dnf", "rolling"] as const;
type HudState = (typeof HUD_STATES)[number];

/**
 * The hill climb weekend's screens in every state (`?state=`, fixtures.ts) and its HUD parts (`?hud=`, on Saturday's
 * second run). The weekend is the real engine on made-up times: Go to the start drives a run at once, a little quicker
 * each time, so a whole weekend can be clicked through.
 */
export const HillKitClient: React.FC = () => {
  const params = useSearchParams();
  const id = params.get("state");
  const hud = params.get("hud") as HudState | null;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  if (hud && HUD_STATES.includes(hud)) return <HudKit state={hud} />;
  if (id && HILL_KIT_STATES[id]) return <ScreenKit key={id} id={id} />;
  return (
    <main className="h-dvh overflow-y-auto bg-lc-void px-4 py-8 text-lc-chalk sm:px-10">
      <h1 className="lc-h1 m-0">Hill climb weekend kit</h1>
      <ul className="m-0 mt-6 grid list-none grid-cols-1 gap-1.5 p-0 sm:grid-cols-3">
        {[...Object.keys(HILL_KIT_STATES).map((k) => `?state=${k}`), ...HUD_STATES.map((k) => `?hud=${k}`)].map((href) => (
          <li key={href}>
            <a className="lc-mono text-lc-ui-sm underline-offset-4 hover:underline" href={href}>
              {href}
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
};

/** What the simulator's hook gives the screens, on a weekend of the kit */
function useKitWeekend(first: HillWeekend | null, over: Partial<HillClimbWeekend>): HillClimbWeekend {
  const [save, setSave] = useState<HillSave>(() => (first ? withWeekend(EMPTY_HILL_SAVE, first) : EMPTY_HILL_SAVE));
  const [tyre, setTyre] = useState<TireCompound | null>(null);
  const [runs, setRuns] = useState(0);
  const weekend = save.weekend;
  const step = (f: (w: HillWeekend) => HillWeekend) => setSave((s) => (s.weekend ? withWeekend(s, f(s.weekend)) : s));
  return {
    save,
    weekend,
    open: true,
    openScreen: nothing,
    closeScreen: nothing,
    atVenue: true,
    ready: true,
    pace: null,
    gateNames: [null, "Molecomb"],
    setEntry: nothing,
    film: () => false,
    cue: () => undefined,
    watchRun: () => undefined,
    readyFilms: nothing,
    recordMs: () => null,
    goToVenue: nothing,
    startWeekend: (o) =>
      setSave((s) => withWeekend(s, newWeekend({ ...o, id: `kit-${s.past.length}`, seed: 7919 + s.past.length, playerCode: PLAYER.playerCode, picks: o.picks.map((p) => ({ ...p, physics: carPhysics(p.car) })), now: KIT_CONTEXT.now() }))),
    endWeekend: () => setSave(withoutWeekend),
    toSaturday: () => step((w) => startSaturday(w, KIT_CONTEXT)),
    toSunday: () => step((w) => startSunday(w, KIT_CONTEXT)),
    mulligan: (i) => step((w) => takeMulligan(w, i, KIT_CONTEXT)),
    closeBatch: (i) => step((w) => closeBatch(w, i, KIT_CONTEXT)),
    goToStart: (i) => {
      setRuns((n) => n + 1);
      step((w) => kitRun(w, i, 0.03 / (1 + runs)));
    },
    readyCar: nothing,
    tyre,
    setTyre,
    missingCar: () => false,
    settled: false,
    driving: false,
    view: null,
    card: null,
    backToPaddock: nothing,
    runAgain: nothing,
    canRunAgain: false,
    ...over,
  };
}

const ScreenKit: React.FC<{ id: string }> = ({ id }) => {
  const first = useMemo(() => HILL_KIT_STATES[id](), [id]);
  const hill = useKitWeekend(first, {});
  return (
    <div className="h-dvh w-dvw bg-linear-to-b from-lc-titanium to-lc-carbon text-lc-chalk" data-kit-state={id}>
      <HillClimbScreen hill={hill} trackId="goodwood" carId="amg-gt3" {...PLAYER} garage={<p className="lc-body">Garage</p>} onGoToStart={hill.goToStart} onGoToVenue={nothing} />
    </div>
  );
};

const HudKit: React.FC<{ state: HudState }> = ({ state }) => {
  const before = useMemo(() => HILL_KIT_STATES["saturday-run"]()!, []);
  const session = nextSession(before, 0)!;
  const target = targetOf(before, 0, session, null);
  const view = useMemo<HillRunView>(
    () => ({
      session,
      batch: before.entries[0].batch,
      run: 2,
      runs: 2,
      target,
      finishS: KIT_FINISH_S,
      gates: KIT_GATES,
      gateNames: [null, "Molecomb"],
    setEntry: nothing,
    film: () => false,
    cue: () => undefined,
    watchRun: () => undefined,
    readyFilms: nothing,
      heights: Array.from({ length: 49 }, (_, k) => k * 1.9 + 7 * Math.sin(k / 6)),
      targetAt: (s) => (target && s >= 0 && s <= KIT_FINISH_S ? (target.ms * s) / KIT_FINISH_S : null),
      placeAt: () => 3,
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const card = useMemo<HillCardView | null>(() => {
    if (state !== "clean" && state !== "rolling" && state !== "invalid" && state !== "jump" && state !== "dnf") return null;
    const after = kitRun(before, 0, 0.009, (state === "rolling" ? "clean" : state) as HillRunStatus);
    return { ...runCard(before, after, 0, session, after.entries[0].quali[1], target), stopped: state !== "rolling" };
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const hill = useKitWeekend(before, { view, card, driving: true, canRunAgain: true });

  useEffect(() => {
    soloLightsShown.set(state === "staged" ? "staged" : state === "count" ? 2 : state === "go" ? 0 : null);
    soloRunAt.valid = state !== "void";
    soloRunAt.lost = state === "void" ? "limits" : null;
    soloRunAt.running = false;
    soloRunAt.s = -6;
    if (state !== "run" && state !== "gate" && state !== "void") return;
    // Down the strip from just before the first gate, or past it
    const from = state === "gate" ? KIT_GATES[0] - 30 : 700;
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const s = Math.min(KIT_FINISH_S - 5, from + (performance.now() - t0) / 25);
      soloRunAt.s = s;
      soloRunAt.running = true;
      soloRunAt.ms = (s / KIT_FINISH_S) * 48_200;
      soloRunAt.sectorsMs = [s >= KIT_GATES[0] && state === "gate" ? 15_480 : 0, 0, 0];
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [state]);

  return (
    <div className="@container flex h-dvh w-dvw justify-center bg-linear-to-b from-lc-slate via-lc-titanium to-lc-carbon pt-4" data-kit-hud={state}>
      <HillRunHud hill={hill} {...PLAYER} paused={false} />
    </div>
  );
};
