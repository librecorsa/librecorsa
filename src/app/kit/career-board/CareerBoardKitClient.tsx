"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CareerBoard } from "@/components/career/CareerBoard";
import { useFocusNav } from "@/components/menu/useFocusNav";
import { KIT_DRIVER, KIT_STATES } from "./fixtures";

/**
 * The career board in every state (fixtures.ts), one per `?state=` id; without one, the list of states. `?discipline=`
 * opens another board first; `?dir=rtl` lays it out right to left. Arrows / pad move the focus as in the game.
 */
export const CareerBoardKitClient: React.FC = () => {
  const params = useSearchParams();
  const id = params.get("state");
  const build = id ? KIT_STATES[id] : undefined;
  const state = useMemo(() => build?.(), [build]);
  const rtl = params.get("dir") === "rtl";
  const discipline = params.get("discipline");
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const root = useRef<HTMLElement>(null);
  useFocusNav(root, { enabled: mounted && Boolean(state) });

  if (!id || !state) {
    return (
      <main className="min-h-dvh bg-lc-void px-4 py-8 text-lc-chalk sm:px-10">
        <h1 className="lc-h1 m-0">Career board kit</h1>
        <p className="lc-hint mt-2 mb-6">{id ? `No state "${id}".` : "Every state of the career board."} Add &dir=rtl for right to left.</p>
        <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 sm:grid-cols-2">
          {Object.entries(KIT_STATES).map(([k, s]) => (
            <li key={k}>
              <a className="lc-mono text-[14px] text-lc-chalk underline-offset-4 hover:underline" href={`?state=${k}`}>
                {k}
              </a>
              <span className="lc-hint ms-2">{s().label}</span>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  return (
    <main ref={root} dir={rtl ? "rtl" : undefined} className="min-h-dvh bg-lc-void px-4 py-6 text-lc-chalk sm:px-10" data-kit-state={id}>
      <div className="mx-auto max-w-[760px] rounded-lc-card border border-white/9 bg-lc-carbon/82 p-4.5 phone:p-3.5">
        {mounted ? (
          <CareerBoard
            driver={state.driver === undefined ? KIT_DRIVER : state.driver}
            source={state.source}
            runs={state.runs}
            initialDiscipline={discipline === "historic" || discipline === "formula" || discipline === "sportsCar" ? discipline : "road"}
          />
        ) : null}
      </div>
    </main>
  );
};
