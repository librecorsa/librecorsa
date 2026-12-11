"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { driveBlockOf, withRun, type CareerSave, type DriveBlock } from "@/lib/career/career-state";
import { retryCareerRound, retryOfferOf, type RetryBase } from "@/components/career/career-record";
import { CareerScreen } from "@/components/career/CareerScreen";
import type { CareerKeepRacing, CareerSummary } from "@/components/career/career-screen-types";
import { FULL, KIT_STATES, PLAYER_CODE, PLAYER_NAME } from "./fixtures";

/**
 * The career screen in every state it has (fixtures.ts), one per `?state=` id; without one, the list of states.
 * `?cars=full` opens a state with every upcoming car present. The screen gets the props the game gives it: Retry is the
 * game's own (career-record.ts), a drive asked for on a season whose car this build lacks is refused as the game
 * refuses it (`driveBlockOf`); racing and test days stay on the screen, and keep racing names its target instead of
 * leaving it.
 */
export const CareerKitClient: React.FC = () => {
  const params = useSearchParams();
  const id = params.get("state");
  const build = id ? KIT_STATES[id] : undefined;
  const initial = useMemo(() => build?.(), [build]);
  const content = params.get("cars") === "full" ? FULL : initial?.content;

  const [save, setSave] = useState<CareerSave | null>(initial?.save ?? null);
  const [summaries, setSummaries] = useState<CareerSummary[]>(initial?.summaries ?? []);
  const [unfinished, setUnfinished] = useState(initial?.unfinished ?? null);
  const [kept, setKept] = useState<CareerKeepRacing | null>(null);
  const [retryBase, setRetryBase] = useState<RetryBase | null>(initial?.retryBase ?? null);
  const [refused, setRefused] = useState<(DriveBlock & { runId: string }) | null>(() => {
    const run = initial?.refused ? initial.save.runs.find((r) => r.id === initial.save.activeId) : undefined;
    const block = run && initial ? driveBlockOf(run, initial.content) : null;
    return run && block ? { ...block, runId: run.id } : null;
  });
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const top = summaries[0];
  const retryOffer = top?.kind === "race" && save ? retryOfferOf(top, save.runs.find((r) => r.id === top.runId), retryBase) : null;
  /** A round or test day asked for: refused as the game refuses it, else nothing (the kit drives no race) */
  const drive = (runId: string) => {
    const run = save?.runs.find((r) => r.id === runId);
    const block = run && content ? driveBlockOf(run, content) : null;
    setRefused(block ? { ...block, runId } : null);
  };

  if (!id || !initial || !save || !content) {
    return (
      <main className="min-h-dvh bg-lc-void px-4 py-8 text-lc-chalk sm:px-10">
        <h1 className="lc-h1 m-0">Career kit</h1>
        <p className="lc-hint mt-2 mb-6">{id ? `No state "${id}".` : "Every state of the career screen."} Add ?cars=full for every upcoming car.</p>
        <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 sm:grid-cols-2 xl:grid-cols-3">
          {Object.keys(KIT_STATES).map((k) => (
            <li key={k}>
              <a className="lc-mono text-[14px] text-lc-chalk underline-offset-4 hover:underline" href={`?state=${k}`}>
                {k}
              </a>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  return (
    <div className="h-dvh w-dvw bg-lc-void text-lc-chalk" data-kit-state={id}>
      {mounted ? (
        <CareerScreen
          save={save}
          content={content}
          playerCode={PLAYER_CODE}
          playerName={PLAYER_NAME}
          onSave={setSave}
          onClose={() => {}}
          onRaceNext={drive}
          onTestDay={drive}
          summaries={summaries}
          onCloseSummary={() => {
            if (summaries[0]?.kind === "race") setRetryBase(null);
            setSummaries((s) => s.slice(1));
          }}
          unfinished={unfinished}
          onResolveUnfinished={() => setUnfinished(null)}
          retryOffer={retryOffer}
          onRetryRound={(runId) => {
            const top = summaries[0];
            const next = retryCareerRound(top, save.runs.find((r) => r.id === runId), retryBase);
            if (!next) return;
            setRetryBase(null);
            setSummaries((s) => s.filter((x) => x.runId !== runId));
            setSave((cur) => (cur ? withRun(cur, next) : cur));
          }}
          driveRefused={refused}
          onClearDriveRefused={() => setRefused(null)}
          onKeepRacing={setKept}
          initialView={initial.view}
        />
      ) : null}
      {kept ? (
        <div role="status" className="fixed inset-x-4 bottom-4 z-[2147483000] rounded-lc-row border border-lc-line bg-lc-carbon px-4 py-2 text-[13px]">
          Keep racing: {kept.kind} · {kept.trackId} · {kept.car}
        </div>
      ) : null}
    </div>
  );
};
