"use client";

import React, { useState } from "react";
import {
  getEraConfig,
  previewNextComponentPenalty,
  PU_COMPONENT_KINDS,
  type CareerSaveGame,
  type PuComponentKind,
} from "@/career";
import { Button, Card, Meter, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { COMPONENT_LABELS, formatDeltaSummary, outcomeBadgeTone, outcomeLabel } from "./career-ui-helpers";

export interface F1CareerPuTabProps {
  save: CareerSaveGame;
  onInstallNewComponent: (carIndex: 0 | 1, kind: PuComponentKind) => void;
  onSwitchExistingComponent: (carIndex: 0 | 1, kind: PuComponentKind, unitArrayIndex: number) => void;
}

export const F1CareerPuTab: React.FC<F1CareerPuTabProps> = ({
  save,
  onInstallNewComponent,
  onSwitchExistingComponent,
}) => {
  const [selectedCarIdx, setSelectedCarIdx] = useState<0 | 1>(1);
  const era = getEraConfig(save.eraId);
  const team = save.teams.find((t) => t.id === save.playerTeamId);
  if (!team) return null;

  const supplier = save.engineSuppliers.find((s) => s.id === team.engineSupplierId);
  const pool = team.componentPools[selectedCarIdx];
  const driverId = team.driverIds[selectedCarIdx];
  const driver = save.drivers.find((d) => d.id === driverId);
  const customerTeams = save.teams.filter((t) => t.engineSupplierId === team.engineSupplierId);

  return (
    <div className="flex flex-col gap-5">
      {supplier ? (
        <Card
          title={`Fornecedor de PU: ${supplier.name}`}
          description={`${team.isWorksTeam ? "Equipe de Fabrica (controla tokens e conceito)" : "Equipe Cliente (compartilha performance e falhas da matriz)"}`}
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Well className="flex flex-col gap-0.5 p-3">
              <span className="lc-field-label">Potencia Base</span>
              <span className="lc-stat text-lc-chalk">{(supplier.basePowerMult * 100).toFixed(1)}%</span>
            </Well>
            <Well className="flex flex-col gap-0.5 p-3">
              <span className="lc-field-label">Eficiencia ERS</span>
              <span className="lc-stat text-lc-chalk">{(supplier.ersEfficiencyMult * 100).toFixed(1)}%</span>
            </Well>
            <Well className="flex flex-col gap-0.5 p-3">
              <span className="lc-field-label">Confiabilidade Base</span>
              <span className="lc-stat text-lc-chalk">{(supplier.reliabilityBase * 100).toFixed(1)}%</span>
            </Well>
            <Well className="flex flex-col gap-0.5 p-3">
              <span className="lc-field-label">Tokens Restantes</span>
              <span className="lc-stat text-lc-chalk">{supplier.tokensRemaining}</span>
            </Well>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2 text-lc-caption text-lc-fog">
            <span>Equipes abastecidas:</span>
            {customerTeams.map((ct) => (
              <Badge key={ct.id} tone={ct.id === team.id ? "player" : ct.isWorksTeam ? "info" : "neutral"} size="sm">
                {ct.name} {ct.isWorksTeam ? "(Fabrica)" : ""}
              </Badge>
            ))}
          </div>

          {supplier.upgrades.length > 0 ? (
            <div className="mt-4 flex flex-col gap-1.5">
              <span className="lc-field-label">Evolucoes Compartilhadas do Fornecedor</span>
              {supplier.upgrades.map((u) => (
                <Well key={u.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-lc-caption">
                  <span className="font-semibold text-lc-chalk">{u.name}</span>
                  <span className="text-lc-fog">{formatDeltaSummary(u.actualDelta ?? u.projectedDelta)}</span>
                  <Badge tone={outcomeBadgeTone(u.correlationOutcome)} size="sm">
                    {u.status === "ready_for_fp1" ? "Pronto TL1" : outcomeLabel(u.correlationOutcome)}
                  </Badge>
                </Well>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card
        title="Gestao de Componentes e Punicoes de Grid"
        description={`Punicao pendente neste carro: ${pool.pendingGridPenaltyPlaces > 0 ? `+${pool.pendingGridPenaltyPlaces} posicoes` : "Nenhuma"}. 1a peca extra = +${era.rules.firstExtraComponentGridPenalty} pos, seguintes = +${era.rules.subsequentExtraComponentGridPenalty} pos.`}
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {([1, 0] as const).map((idx) => {
            const drv = save.drivers.find((d) => d.id === team.driverIds[idx]);
            const isSel = selectedCarIdx === idx;
            const pen = team.componentPools[idx].pendingGridPenaltyPlaces;
            return (
              <Button
                key={idx}
                variant={isSel ? "primary" : "secondary"}
                size="sm"
                onClick={() => setSelectedCarIdx(idx)}
              >
                {drv ? `${drv.name} (${drv.code})` : `Carro ${idx + 1}`}
                {pen > 0 ? ` [+${pen}]` : ""}
              </Button>
            );
          })}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {PU_COMPONENT_KINDS.map((kind) => {
            const alloc = era.rules.componentAllocation[kind];
            if (alloc <= 0) return null;
            const units = pool.units[kind];
            const fittedIdx = pool.fittedIndex[kind];
            const activeUnit = fittedIdx >= 0 ? units[fittedIdx] : undefined;
            const nextPenalty = previewNextComponentPenalty(pool, kind, era);

            return (
              <Well key={kind} className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon name={kind === "gearbox" ? "gearbox" : "ers"} size="sm" />
                    <span className="lc-row-label text-lc-chalk">{COMPONENT_LABELS[kind] ?? kind}</span>
                  </div>
                  <Badge tone={units.length > alloc ? "bad" : units.length === alloc ? "warn" : "good"} size="sm">
                    {units.length}/{alloc} usados
                  </Badge>
                </div>

                {activeUnit ? (
                  <div className="flex flex-col gap-2">
                    <Meter
                      label={`Desgaste #${activeUnit.unitIndex}`}
                      value={activeUnit.wear}
                      tone={activeUnit.failed || activeUnit.wear > 0.8 ? "bad" : activeUnit.wear > 0.55 ? "warn" : "good"}
                      labelClassName="w-28"
                    />
                    <Meter
                      label="Dano Termico"
                      value={activeUnit.thermalDamage}
                      tone={activeUnit.thermalDamage > 0.6 ? "bad" : activeUnit.thermalDamage > 0.35 ? "warn" : "info"}
                      labelClassName="w-28"
                    />
                    {activeUnit.failed ? (
                      <Badge tone="bad" size="sm">
                        UNIDADE FALHADA - TROCA RECOMENDADA
                      </Badge>
                    ) : null}
                  </div>
                ) : null}

                {units.length > 1 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="lc-caption text-lc-slate">Pool:</span>
                    {units.map((u, uIdx) => (
                      <button
                        key={u.unitIndex}
                        type="button"
                        onClick={() => onSwitchExistingComponent(selectedCarIdx, kind, uIdx)}
                        className={`rounded-lc-nub border px-2 py-0.5 text-lc-caption transition-colors duration-lc-fast ${
                          uIdx === fittedIdx
                            ? "border-lc-volt bg-lc-raised text-lc-chalk"
                            : "border-lc-line bg-lc-carbon text-lc-fog hover:border-lc-edge"
                        }`}
                      >
                        #{u.unitIndex} ({Math.round(u.wear * 100)}%{u.failed ? " X" : ""})
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-lc-line pt-2.5">
                  <span className="lc-caption text-lc-fog">
                    {nextPenalty > 0
                      ? `Aviso: +${nextPenalty} posicoes no grid (${driver?.code ?? "Carro"})`
                      : "Sem punicao (dentro da alocacao)"}
                  </span>
                  <Button
                    variant={nextPenalty > 0 ? "danger" : "secondary"}
                    size="sm"
                    icon={<Icon name="refresh" />}
                    onClick={() => onInstallNewComponent(selectedCarIdx, kind)}
                  >
                    {nextPenalty > 0 ? `Trocar (+${nextPenalty} pos)` : "Instalar Nova"}
                  </Button>
                </div>
              </Well>
            );
          })}
        </div>
      </Card>
    </div>
  );
};
