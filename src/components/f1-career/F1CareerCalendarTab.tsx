"use client";

import React, { useState } from "react";
import {
  ALL_ERA_IDS,
  buildCareerSessionGridEntries,
  computePatchPerformanceIndex,
  ERA_CONFIGS,
  getEraConfig,
  getNextEraId,
  type CareerSaveGame,
  type EngineSupplierId,
  type EraId,
} from "@/career";
import { withBasePath } from "@/lib/base-path";
import { TRACKS } from "@/lib/track-registry";
import { Button, Card, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import {
  eraShortRules,
  formatUsdMillions,
  phaseLabel,
  resolveCareerTrackCountry,
  resolveCareerTrackName,
} from "./career-ui-helpers";

export interface F1CareerCalendarTabProps {
  save: CareerSaveGame;
  onAdvancePreSeason: () => void;
  onRunFp1: () => void;
  onSimulateRace: () => void;
  onAdvanceNextRound: () => void;
  onSwitchSupplier: (supplierId: EngineSupplierId) => void;
  onHireTd: (directorId: string) => void;
  onStartNextSeason: (nextEraId: EraId) => void;
}

export const F1CareerCalendarTab: React.FC<F1CareerCalendarTabProps> = ({
  save,
  onAdvancePreSeason,
  onRunFp1,
  onSimulateRace,
  onAdvanceNextRound,
  onSwitchSupplier,
  onHireTd,
  onStartNextSeason,
}) => {
  const era = getEraConfig(save.eraId);
  const playerTeam = save.teams.find((t) => t.id === save.playerTeamId);
  const suggestedNextEra = getNextEraId(save.eraId) ?? save.eraId;
  const [nextEraId, setNextEraId] = useState<EraId>(suggestedNextEra);

  const gridEntries = buildCareerSessionGridEntries(save, undefined, { applyQualifyingOrder: true });
  const currentTrackId = save.calendarTrackIds[save.currentRoundIndex] ?? save.calendarTrackIds[0];
  const lastRound = save.roundHistory[save.roundHistory.length - 1];
  const currentSeasonHistory = save.roundHistory.filter((r) => r.seasonNumber === save.seasonNumber);
  const hasPlayableTrack = TRACKS.length > 0;

  const championDriver = [...save.drivers]
    .sort((a, b) => (save.driverPoints[b.id] ?? 0) - (save.driverPoints[a.id] ?? 0))[0];
  const championTeam = [...save.teams]
    .sort((a, b) => (save.constructorPoints[b.id] ?? 0) - (save.constructorPoints[a.id] ?? 0))[0];

  const handleLaunchPlayable = () => {
    window.location.assign(withBasePath("/play?f1career=1"));
  };

  return (
    <div className="flex flex-col gap-5">
      <Card
        title={`Temporada ${save.seasonNumber} - ${era.name}`}
        description={`Etapa ${Math.min(save.currentRoundIndex + 1, save.calendarTrackIds.length)} de ${save.calendarTrackIds.length} | Fase: ${phaseLabel(save.weekendPhase)}`}
      >
        <div className="grid gap-4 lg:grid-cols-3">
          <Well className="flex flex-col gap-2 p-4 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Icon name="circuit" size="md" />
                <span className="lc-h3 text-lc-chalk">
                  {save.weekendPhase === "SEASON_END"
                    ? "Temporada encerrada"
                    : `${resolveCareerTrackName(currentTrackId)} (${resolveCareerTrackCountry(currentTrackId)})`}
                </span>
              </div>
              <Badge tone="player">{phaseLabel(save.weekendPhase)}</Badge>
            </div>
            <p className="lc-hint m-0">{eraShortRules(era)}</p>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              {save.weekendPhase === "PRE_SEASON" ? (
                <Button variant="primary" icon={<Icon name="next" />} onClick={onAdvancePreSeason}>
                  Travar Conceitos e Ir para TL1
                </Button>
              ) : null}

              {save.weekendPhase === "FP1_CORRELATION" ? (
                <Button variant="primary" icon={<Icon name="refresh" />} onClick={onRunFp1}>
                  Rodar TL1 e Revelar Correlacao CFD
                </Button>
              ) : null}

              {save.weekendPhase === "RACE" ? (
                <>
                  {hasPlayableTrack ? (
                    <Button variant="primary" icon={<Icon name="drive" />} onClick={handleLaunchPlayable}>
                      Iniciar Corrida Jogavel
                    </Button>
                  ) : null}
                  <Button
                    variant={hasPlayableTrack ? "secondary" : "primary"}
                    icon={<Icon name="race" />}
                    onClick={onSimulateRace}
                  >
                    Simular Corrida (Deterministico)
                  </Button>
                </>
              ) : null}

              {save.weekendPhase === "POST_RACE" ? (
                <Button variant="primary" icon={<Icon name="next" />} onClick={onAdvanceNextRound}>
                  {save.currentRoundIndex + 1 >= save.calendarTrackIds.length
                    ? "Encerrar Temporada e Abrir Mercado"
                    : "Avancar para Proxima Etapa"}
                </Button>
              ) : null}
            </div>
          </Well>

          <Well className="flex flex-col gap-2 p-4">
            <span className="lc-field-label">Status Rapido</span>
            {playerTeam ? (
              <div className="flex flex-col gap-1.5 text-lc-ui-sm text-lc-fog">
                <div className="flex items-center justify-between">
                  <span>Equipe</span>
                  <span className="font-semibold text-lc-chalk">{playerTeam.name}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Orcamento</span>
                  <span className="lc-data text-lc-chalk">{formatUsdMillions(playerTeam.budgetUsd)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Punicao grid (P1)</span>
                  <Badge tone={playerTeam.componentPools[1].pendingGridPenaltyPlaces > 0 ? "bad" : "good"} size="sm">
                    {playerTeam.componentPools[1].pendingGridPenaltyPlaces > 0
                      ? `+${playerTeam.componentPools[1].pendingGridPenaltyPlaces} pos`
                      : "Limpo"}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span>Diretivas ativas</span>
                  <span className="lc-data text-lc-chalk">
                    {save.technicalDirectives.filter((d) => d.active).length}
                  </span>
                </div>
              </div>
            ) : null}
          </Well>
        </div>

        {save.weekendPhase === "POST_RACE" && lastRound ? (
          <Well className="mt-4 flex flex-col gap-2 p-4">
            <span className="lc-row-label text-lc-chalk">
              Resultado Etapa {lastRound.roundIndex + 1} - {resolveCareerTrackName(lastRound.trackId)} ({lastRound.weather === "wet" ? "Chuva" : "Seco"})
            </span>
            <div className="grid gap-1.5 md:grid-cols-2 xl:grid-cols-4">
              {lastRound.results.slice(0, 8).map((r) => (
                <div
                  key={r.driverId}
                  className="flex items-center justify-between rounded-lc-row border border-lc-line bg-lc-carbon px-3 py-1.5 text-lc-ui-sm"
                >
                  <span className="lc-data text-lc-fog">P{r.position}</span>
                  <span className="font-semibold text-lc-chalk">{r.driverCode}</span>
                  <span className="lc-data text-lc-chalk">+{r.pointsAwarded} pts</span>
                </div>
              ))}
            </div>
          </Well>
        ) : null}
      </Card>

      {save.weekendPhase === "SEASON_END" ? (
        <Card
          title="Virada de Temporada e Mercado"
          description="Premiacao distribuida, troca de fornecedor de PU, contratacao de Diretor Tecnico e transicao de era."
        >
          <div className="grid gap-3 md:grid-cols-2">
            <Well className="flex flex-col gap-1 p-3.5">
              <span className="lc-field-label">Campeao de Pilotos</span>
              <span className="lc-h3 text-lc-chalk">
                {championDriver ? `${championDriver.name} (${save.driverPoints[championDriver.id] ?? 0} pts)` : "-"}
              </span>
            </Well>
            <Well className="flex flex-col gap-1 p-3.5">
              <span className="lc-field-label">Campeao de Construtores</span>
              <span className="lc-h3 text-lc-chalk">
                {championTeam ? `${championTeam.name} (${save.constructorPoints[championTeam.id] ?? 0} pts)` : "-"}
              </span>
            </Well>
          </div>

          {playerTeam && !playerTeam.isWorksTeam ? (
            <div className="mt-4 flex flex-col gap-2">
              <span className="lc-field-label">Trocar Fornecedor de PU (Contrato Cliente)</span>
              <div className="grid gap-2 md:grid-cols-2">
                {save.engineSuppliers.map((sup) => {
                  const isCurrent = sup.id === playerTeam.engineSupplierId;
                  return (
                    <Well key={sup.id} className="flex items-center justify-between gap-2 p-3">
                      <div className="flex flex-col">
                        <span className="lc-row-label text-lc-chalk">{sup.name}</span>
                        <span className="lc-caption text-lc-fog">
                          Pot. {(sup.basePowerMult * 100).toFixed(1)}% | Fiab. {(sup.reliabilityBase * 100).toFixed(1)}% | Taxa {formatUsdMillions(sup.customerFeeUsd)}
                        </span>
                      </div>
                      <Button
                        variant={isCurrent ? "ghost" : "secondary"}
                        size="sm"
                        disabled={isCurrent || playerTeam.budgetUsd < sup.customerFeeUsd}
                        onClick={() => onSwitchSupplier(sup.id)}
                      >
                        {isCurrent ? "Atual" : "Assinar"}
                      </Button>
                    </Well>
                  );
                })}
              </div>
            </div>
          ) : null}

          {playerTeam ? (
            <div className="mt-4 flex flex-col gap-2">
              <span className="lc-field-label">Mercado de Diretores Tecnicos</span>
              <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {save.technicalDirectors.slice(0, 6).map((td) => {
                  const isMine = td.contractTeamId === playerTeam.id;
                  return (
                    <Well key={td.id} className="flex flex-col gap-2 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lc-row-label text-lc-chalk">{td.name}</span>
                        <Badge tone={isMine ? "player" : td.contractTeamId ? "neutral" : "good"} size="sm">
                          {isMine ? "Atual" : td.contractTeamId ? "Rival" : "Livre"}
                        </Badge>
                      </div>
                      <span className="lc-caption text-lc-fog">
                        Teto Aero +{(td.aeroCeilingBonus * 100).toFixed(1)}% | Precisao {(td.correlationPrecision * 100).toFixed(0)}% | Custo {formatUsdMillions(td.poachCostUsd)}
                      </span>
                      <Button
                        variant={isMine ? "ghost" : "secondary"}
                        size="sm"
                        disabled={isMine || playerTeam.budgetUsd < td.poachCostUsd}
                        onClick={() => onHireTd(td.id)}
                      >
                        {isMine ? "Contratado" : td.contractTeamId ? "Aliciar" : "Contratar"}
                      </Button>
                    </Well>
                  );
                })}
              </div>
            </div>
          ) : null}

          <Well className="mt-4 flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-col gap-1">
              <span className="lc-field-label">Transicao de Era / Regulamento</span>
              <select
                aria-label="Selecionar era da proxima temporada"
                value={nextEraId}
                onChange={(e) => setNextEraId(e.target.value as EraId)}
                className="rounded-lc-row border border-lc-edge bg-lc-carbon px-3 py-1.5 text-lc-ui-sm text-lc-chalk"
              >
                {ALL_ERA_IDS.map((id) => (
                  <option key={id} value={id}>
                    {ERA_CONFIGS[id].name}
                  </option>
                ))}
              </select>
            </div>
            <Button variant="primary" icon={<Icon name="race" />} onClick={() => onStartNextSeason(nextEraId)}>
              Iniciar Temporada {save.seasonNumber + 1}
            </Button>
          </Well>
        </Card>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Calendario da Temporada" description="Etapas concluídas e proximos circuitos.">
          <div className="flex flex-col gap-1.5">
            {save.calendarTrackIds.map((trackId, idx) => {
              const done = currentSeasonHistory.find((r) => r.roundIndex === idx);
              const isCurrent = idx === save.currentRoundIndex && save.weekendPhase !== "SEASON_END";
              return (
                <div
                  key={`${idx}-${trackId}`}
                  className={`flex items-center justify-between gap-2 rounded-lc-row border px-3 py-2 text-lc-ui-sm ${
                    isCurrent
                      ? "border-lc-volt bg-lc-raised text-lc-chalk"
                      : "border-lc-line bg-lc-card text-lc-fog"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="lc-data w-7 text-lc-slate">R{idx + 1}</span>
                    <span className={isCurrent ? "font-semibold text-lc-chalk" : "text-lc-chalk"}>
                      {resolveCareerTrackName(trackId)}
                    </span>
                  </div>
                  {done ? (
                    <Badge tone="good" size="sm">
                      Vencedor: {done.results[0]?.driverCode ?? "-"}
                    </Badge>
                  ) : isCurrent ? (
                    <Badge tone="player" size="sm">
                      Etapa Atual
                    </Badge>
                  ) : (
                    <Badge tone="neutral" size="sm">
                      Pendente
                    </Badge>
                  )}
                </div>
              );
            })}
          </div>
        </Card>

        <Card title="Grid de Largada Projetado" description="Inclui classificacao deterministica e punicoes automaticas de PU (+10 / +5).">
          <div className="flex max-h-96 flex-col gap-1 overflow-y-auto pr-1">
            {gridEntries.map((entry) => (
              <div
                key={entry.driver.id}
                className={`flex items-center justify-between gap-2 rounded-lc-row border px-3 py-1.5 text-lc-ui-sm ${
                  entry.isPlayer
                    ? "border-lc-volt bg-lc-raised text-lc-chalk"
                    : "border-lc-line bg-lc-card text-lc-fog"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="lc-data w-7 text-lc-chalk">P{entry.startingGridPosition}</span>
                  <span
                    aria-hidden
                    className="inline-block h-3.5 w-1 rounded-lc-nub"
                    style={{ backgroundColor: entry.teamColorHex }}
                  />
                  <span className="lc-mono font-semibold text-lc-chalk">{entry.effectiveCode}</span>
                  <span className="truncate text-lc-caption text-lc-fog">{entry.teamName}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="lc-data text-lc-caption text-lc-slate">Q{entry.qualifyingRank}</span>
                  {entry.gridPenaltyPlaces > 0 ? (
                    <Badge tone="bad" size="sm">
                      +{entry.gridPenaltyPlaces} pos
                    </Badge>
                  ) : null}
                  <span className="lc-data text-lc-caption text-lc-chalk">
                    Idx {computePatchPerformanceIndex(entry.patch).toFixed(1)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {save.seasonLog.length > 0 ? (
        <Card title="Diario de Bordo" description="Eventos recentes de P&D, punicoes e Diretivas Tecnicas.">
          <div className="flex flex-col gap-1 text-lc-caption text-lc-fog">
            {[...save.seasonLog].reverse().slice(0, 8).map((line, idx) => (
              <div key={`${idx}-${line.slice(0, 12)}`} className="border-b border-lc-line/60 py-1 last:border-b-0">
                {line}
              </div>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
};
