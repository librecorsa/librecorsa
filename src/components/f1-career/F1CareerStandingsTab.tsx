"use client";

import React from "react";
import { computePatchPerformanceIndex, computeSaveCarPhysicsPatch, type CareerSaveGame } from "@/career";
import { Card } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";

export interface F1CareerStandingsTabProps {
  save: CareerSaveGame;
}

export const F1CareerStandingsTab: React.FC<F1CareerStandingsTabProps> = ({ save }) => {
  const teamById = new Map(save.teams.map((t) => [t.id, t]));
  const supplierById = new Map(save.engineSuppliers.map((s) => [s.id, s]));

  const raceDriverIds = new Set(save.teams.flatMap((t) => t.driverIds));
  const sortedDrivers = save.drivers
    .filter((d) => raceDriverIds.has(d.id))
    .sort(
      (a, b) =>
        (save.driverPoints[b.id] ?? 0) - (save.driverPoints[a.id] ?? 0) ||
        b.rawPace - a.rawPace,
    );

  const sortedTeams = [...save.teams].sort(
    (a, b) =>
      (save.constructorPoints[b.id] ?? 0) - (save.constructorPoints[a.id] ?? 0) ||
      computePatchPerformanceIndex(computeSaveCarPhysicsPatch(save, b.id, 0)) -
        computePatchPerformanceIndex(computeSaveCarPhysicsPatch(save, a.id, 0)),
  );

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card title="Campeonato de Pilotos" description="Classificacao oficial dos 20 pilotos titulares.">
        <div className="flex flex-col gap-1">
          {sortedDrivers.map((drv, idx) => {
            const team = save.teams.find((t) => t.driverIds.includes(drv.id));
            const isPlayer = drv.id === save.playerDriverId;
            return (
              <div
                key={drv.id}
                className={`flex items-center justify-between gap-2 rounded-lc-row border px-3 py-2 text-lc-ui-sm ${
                  isPlayer
                    ? "border-lc-volt bg-lc-raised text-lc-chalk"
                    : "border-lc-line bg-lc-card text-lc-fog"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="lc-data w-7 text-lc-slate">P{idx + 1}</span>
                  {team ? (
                    <span
                      aria-hidden
                      className="inline-block h-4 w-1 rounded-lc-nub"
                      style={{ backgroundColor: team.primaryColorHex }}
                    />
                  ) : null}
                  <span className="lc-mono font-semibold text-lc-chalk">{drv.code}</span>
                  <span className="text-lc-chalk">{drv.name}</span>
                  {isPlayer ? <Badge tone="player" size="sm">Voce</Badge> : null}
                </div>
                <div className="flex items-center gap-3">
                  <span className="hidden text-lc-caption text-lc-slate sm:inline">{team?.shortCode ?? "-"}</span>
                  <span className="lc-data w-14 text-end font-semibold text-lc-chalk">
                    {save.driverPoints[drv.id] ?? 0} pts
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <Card title="Campeonato de Construtores" description="Pontuacao, fornecedor de PU e indice de performance do chassi.">
        <div className="flex flex-col gap-1.5">
          {sortedTeams.map((team, idx) => {
            const patch = computeSaveCarPhysicsPatch(save, team.id, 0);
            const perf = computePatchPerformanceIndex(patch);
            const sup = supplierById.get(team.engineSupplierId);
            const isMine = team.id === save.playerTeamId;
            const td = team.technicalDirectorId
              ? save.technicalDirectors.find((d) => d.id === team.technicalDirectorId)
              : null;
            return (
              <div
                key={team.id}
                className={`flex flex-col gap-1 rounded-lc-row border px-3 py-2.5 text-lc-ui-sm ${
                  isMine
                    ? "border-lc-volt bg-lc-raised text-lc-chalk"
                    : "border-lc-line bg-lc-card text-lc-fog"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="lc-data w-7 text-lc-slate">P{idx + 1}</span>
                    <span
                      aria-hidden
                      className="inline-block h-4 w-1.5 rounded-lc-nub"
                      style={{ backgroundColor: team.primaryColorHex }}
                    />
                    <span className="font-semibold text-lc-chalk">{team.name}</span>
                    <Badge tone={team.isWorksTeam ? "player" : "neutral"} size="sm">
                      {sup?.shortCode ?? "-"}
                    </Badge>
                  </div>
                  <span className="lc-data font-semibold text-lc-chalk">
                    {save.constructorPoints[team.id] ?? 0} pts
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-9 text-lc-caption text-lc-slate">
                  <span>Indice: {perf.toFixed(1)}</span>
                  <span>Aero: {team.aeroConcept === "extreme_concept" ? "Extremo" : "Downwash"}</span>
                  <span>DT: {td?.name ?? "Vago"}</span>
                  {team.activeLoophole ? <span>Brecha: {team.activeLoophole}</span> : null}
                  {teamById.get(team.id)?.regressionStreakRounds ? (
                    <Badge tone="bad" size="sm">Regressao ativa</Badge>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
};
