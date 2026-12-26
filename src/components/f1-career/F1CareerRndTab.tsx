"use client";

import React from "react";
import {
  CLASSIC_LOOPHOLE_CATALOG,
  getEraConfig,
  INFRA_UPGRADE_COSTS,
  isClassicRndMode,
  type AeroConceptId,
  type CareerSaveGame,
  type Fp1ResolutionEntry,
  type InfraLevel,
  type PuConceptId,
  type RegulationLoopholeId,
  type UpgradeDepartment,
} from "@/career";
import { Button, Card, Meter, StatusBanner, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import {
  describePhilosophyBias,
  formatDeltaSummary,
  formatUsdMillions,
  INFRA_LABELS,
  infraLevelLabel,
  LOOPHOLE_LABELS,
  outcomeBadgeTone,
  outcomeLabel,
} from "./career-ui-helpers";

export interface F1CareerRndTabProps {
  save: CareerSaveGame;
  lastReports: Fp1ResolutionEntry[];
  onSelectAeroConcept: (concept: AeroConceptId) => void;
  onSelectPuConcept: (concept: PuConceptId) => void;
  onBetLoophole: (loopholeId: RegulationLoopholeId) => void;
  onStartHybridUpgrade: (department: Exclude<UpgradeDepartment, "power_unit">, tier: "minor" | "major") => void;
  onStartClassicUpgrade: (department: UpgradeDepartment) => void;
  onSpendPuTokens: (area: "ice" | "ers" | "cooling_reliability", tokens: number) => void;
  onRollbackUpgrade: (upgradeId: string) => void;
  onAttemptFixUpgrade: (upgradeId: string) => void;
  onUpgradeInfra: (facility: "windTunnelLevel" | "simulatorLevel" | "coolingLabLevel") => void;
}

export const F1CareerRndTab: React.FC<F1CareerRndTabProps> = ({
  save,
  lastReports,
  onSelectAeroConcept,
  onSelectPuConcept,
  onBetLoophole,
  onStartHybridUpgrade,
  onStartClassicUpgrade,
  onSpendPuTokens,
  onRollbackUpgrade,
  onAttemptFixUpgrade,
  onUpgradeInfra,
}) => {
  const era = getEraConfig(save.eraId);
  const team = save.teams.find((t) => t.id === save.playerTeamId);
  if (!team) return null;

  const supplier = save.engineSuppliers.find((s) => s.id === team.engineSupplierId);
  const td = team.technicalDirectorId
    ? save.technicalDirectors.find((d) => d.id === team.technicalDirectorId)
    : null;
  const isHybrid = era.rules.rndMode === "hybrid_chaos";
  const isClassic = isClassicRndMode(era.rules.rndMode);
  const activeDirectives = save.technicalDirectives.filter((d) => d.active);
  const canPickConcept = save.weekendPhase === "PRE_SEASON";

  const teamReports = lastReports.filter(
    (r) => r.teamId === team.id || (supplier && r.teamId === supplier.id),
  );

  return (
    <div className="flex flex-col gap-5">
      {activeDirectives.length > 0 ? (
        <div className="flex flex-col gap-2">
          {activeDirectives.map((d) => {
            const affectsPlayer =
              (d.targetAeroConcept && d.targetAeroConcept === team.aeroConcept) ||
              (d.targetPuConcept && supplier && d.targetPuConcept === supplier.puConcept) ||
              (d.targetLoophole && d.targetLoophole === team.activeLoophole);
            return (
              <StatusBanner
                key={d.id}
                tone={affectsPlayer ? "bad" : "warn"}
              >
                {`Diretiva Tecnica ${d.code}: ${d.title}.`} {d.description} {affectsPlayer ? "(Afeta diretamente sua equipe!)" : "(Impacta rivais.)"} Impacto:{" "}
                {formatDeltaSummary(d.penaltyDelta)}
              </StatusBanner>
            );
          })}
        </div>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-2">
        <Card
          title="Filosofia da Equipe e Diretor Tecnico"
          description={describePhilosophyBias(team.philosophy)}
        >
          <div className="flex flex-col gap-3">
            <Meter
              label="Aero vs Potencia"
              value={(team.philosophy.aeroVsPowerBias + 1) / 2}
              tone="info"
              detail={team.philosophy.aeroVsPowerBias >= 0 ? "Aero" : "Potencia"}
              labelClassName="w-36"
            />
            <Meter
              label="Quali vs Corrida"
              value={(team.philosophy.qualiVsRaceBias + 1) / 2}
              tone="info"
              detail={team.philosophy.qualiVsRaceBias >= 0 ? "Quali" : "Corrida"}
              labelClassName="w-36"
            />
            <Meter
              label="Apetite a Risco"
              value={team.philosophy.riskAppetite}
              tone={team.philosophy.riskAppetite > 0.65 ? "warn" : "good"}
              labelClassName="w-36"
            />
            <Meter
              label="Teimosia (IA)"
              value={team.philosophy.stubbornness}
              tone="neutral"
              labelClassName="w-36"
            />
            <Meter
              label="Estabilidade Org."
              value={team.philosophy.orgStability}
              tone={team.philosophy.orgStability >= 0.7 ? "good" : "warn"}
              labelClassName="w-36"
            />
          </div>

          <Well className="mt-4 flex flex-col gap-1 p-3.5">
            <span className="lc-field-label">Diretor Tecnico Contratado</span>
            {td ? (
              <>
                <span className="lc-row-label text-lc-chalk">
                  {td.name} ({td.nationality})
                </span>
                <span className="lc-caption text-lc-fog">
                  Especialidade: {td.specialty} | Teto Aero +{(td.aeroCeilingBonus * 100).toFixed(1)}% | Precisao de
                  correlacao {(td.correlationPrecision * 100).toFixed(0)}%
                </span>
              </>
            ) : (
              <span className="lc-hint">Cargo vago. Contrate um Diretor Tecnico na virada de temporada.</span>
            )}
          </Well>
        </Card>

        <Card
          title="Infraestrutura da Fabrica"
          description={`Orcamento disponivel: ${formatUsdMillions(team.budgetUsd)}`}
        >
          <div className="flex flex-col gap-3">
            {(["windTunnelLevel", "simulatorLevel", "coolingLabLevel"] as const).map((facility) => {
              const lvl = team.factoryInfra[facility];
              const nextLvl = Math.min(5, lvl + 1) as InfraLevel;
              const cost = INFRA_UPGRADE_COSTS[nextLvl];
              const maxed = lvl >= 5;
              const meta = INFRA_LABELS[facility];
              return (
                <Well key={facility} className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span className="lc-row-label text-lc-chalk">{meta.title}</span>
                      <Badge tone={lvl >= 4 ? "good" : lvl >= 3 ? "info" : "warn"} size="sm">
                        {infraLevelLabel(lvl)}
                      </Badge>
                    </div>
                    <span className="lc-caption text-lc-fog">{meta.hint}</span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={maxed || team.budgetUsd < cost}
                    onClick={() => onUpgradeInfra(facility)}
                  >
                    {maxed ? "Nivel Max" : `Evoluir (${formatUsdMillions(cost)})`}
                  </Button>
                </Well>
              );
            })}
          </div>
        </Card>
      </div>

      {isHybrid ? (
        <Card
          title="Conceitos da Era Hibrida"
          description={
            canPickConcept
              ? "Pre-temporada aberta: trave seu conceito aerodinamico (e PU se for equipe de fabrica)."
              : "Conceitos travados para esta temporada. Poderao ser revisados na proxima pre-temporada."
          }
        >
          <div className="grid gap-4 lg:grid-cols-2">
            <Well className="flex flex-col gap-2.5 p-4">
              <span className="lc-field-label">Conceito Aerodinamico</span>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    {
                      id: "downwash_stable" as const,
                      title: "Downwash Estavel",
                      hint: "Janela larga, previsivel e sem risco base de porpoising.",
                    },
                    {
                      id: "extreme_concept" as const,
                      title: "Conceito Extremo",
                      hint: "Altissimo teto de downforce, janela minuscula e risco real de porpoising/TD.",
                    },
                  ]
                ).map((item) => {
                  const selected = team.aeroConcept === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!canPickConcept}
                      onClick={() => onSelectAeroConcept(item.id)}
                      className={`flex flex-col items-start gap-1 rounded-lc-tile border p-3 text-start transition-colors duration-lc-fast ${
                        selected
                          ? "border-lc-volt bg-lc-raised text-lc-chalk"
                          : "border-lc-line bg-lc-carbon text-lc-fog hover:border-lc-edge"
                      } disabled:cursor-not-allowed disabled:opacity-60`}
                    >
                      <span className="lc-row-label text-lc-chalk">{item.title}</span>
                      <span className="lc-caption text-lc-fog">{item.hint}</span>
                    </button>
                  );
                })}
              </div>
            </Well>

            <Well className="flex flex-col gap-2.5 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="lc-field-label">Conceito de PU ({supplier?.name ?? "-"})</span>
                <Badge tone={team.isWorksTeam ? "player" : "neutral"} size="sm">
                  {team.isWorksTeam ? "Equipe de Fabrica" : "Cliente"}
                </Badge>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    { id: "conservative" as const, title: "Conservador", hint: "Alta fiabilidade." },
                    { id: "split_turbo" as const, title: "Split Turbo", hint: "Forte, risco MGU-H ano 1." },
                    { id: "size_zero" as const, title: "Size Zero", hint: "Aero extrema, aquece muito." },
                  ]
                ).map((item) => {
                  const selected = (supplier?.puConcept ?? team.puConcept) === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!canPickConcept || !team.isWorksTeam}
                      onClick={() => onSelectPuConcept(item.id)}
                      className={`flex flex-col items-start gap-1 rounded-lc-tile border p-2.5 text-start transition-colors duration-lc-fast ${
                        selected
                          ? "border-lc-volt bg-lc-raised text-lc-chalk"
                          : "border-lc-line bg-lc-carbon text-lc-fog hover:border-lc-edge"
                      } disabled:cursor-not-allowed disabled:opacity-60`}
                    >
                      <span className="lc-row-label text-lc-chalk">{item.title}</span>
                      <span className="lc-caption text-lc-fog">{item.hint}</span>
                    </button>
                  );
                })}
              </div>
            </Well>
          </div>
        </Card>
      ) : null}

      {isClassic ? (
        <Card
          title="Aposta em Brecha de Regulamento (Era Classica)"
          description={
            team.activeLoophole
              ? `Brecha ativa: ${LOOPHOLE_LABELS[team.activeLoophole]}. Sujeita a esclarecimento por Diretiva Tecnica.`
              : "Invista em uma interpretacao ousada do regulamento V10/V8 para ganhar vantagem imediata."
          }
        >
          <div className="grid gap-2.5 md:grid-cols-2">
            {CLASSIC_LOOPHOLE_CATALOG.map((entry) => {
              const active = team.activeLoophole === entry.id;
              return (
                <Well key={entry.id} className="flex flex-col justify-between gap-2.5 p-3.5">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="lc-row-label text-lc-chalk">{entry.name}</span>
                      <Badge tone={active ? "good" : "neutral"} size="sm">
                        {active ? "Ativa" : formatUsdMillions(entry.costUsd)}
                      </Badge>
                    </div>
                    <span className="lc-caption text-lc-fog">{entry.description}</span>
                    <span className="lc-caption text-lc-slate">{formatDeltaSummary(entry.effect)}</span>
                  </div>
                  <Button
                    variant={active ? "ghost" : "secondary"}
                    size="sm"
                    disabled={active || team.budgetUsd < entry.costUsd}
                    onClick={() => onBetLoophole(entry.id)}
                  >
                    {active ? "Ja instalada" : "Arriscar Brecha"}
                  </Button>
                </Well>
              );
            })}
          </div>
        </Card>
      ) : null}

      <Card
        title="Encomendar Novos Projetos de P&D"
        description={
          isHybrid
            ? "O ganho projetado e apenas estimativa de fabrica; a verdade aparece no TL1 (sujeito a correlacao quebrada)."
            : "Desenvolvimento classico direcionado pela filosofia e tunel de vento da equipe."
        }
      >
        {isHybrid ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {(
              [
                { dept: "aero" as const, title: "Pacote Aero", minor: 7.5, major: 14.0 },
                { dept: "chassis" as const, title: "Chassi & Assoalho", minor: 6.5, major: 12.0 },
                { dept: "cooling" as const, title: "Refrigeracao", minor: 4.5, major: 8.5 },
                { dept: "reliability" as const, title: "Confiabilidade", minor: 4.0, major: 7.5 },
              ]
            ).map((item) => (
              <Well key={item.dept} className="flex flex-col gap-2.5 p-3.5">
                <span className="lc-row-label text-lc-chalk">{item.title}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Icon name="add" />}
                  disabled={team.budgetUsd < item.minor * 1_000_000}
                  onClick={() => onStartHybridUpgrade(item.dept, "minor")}
                >
                  Minor ($ {item.minor.toFixed(1)}M)
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Icon name="garage" />}
                  disabled={team.budgetUsd < item.major * 1_000_000}
                  onClick={() => onStartHybridUpgrade(item.dept, "major")}
                >
                  Major ($ {item.major.toFixed(1)}M)
                </Button>
              </Well>
            ))}
          </div>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {(
              [
                { dept: "aero" as const, label: "Aero ($8.5M)", cost: 8_500_000 },
                { dept: "chassis" as const, label: "Chassi ($7.5M)", cost: 7_500_000 },
                { dept: "power_unit" as const, label: "Motor ($9.0M)", cost: 9_000_000 },
                { dept: "cooling" as const, label: "Refrig. ($5.0M)", cost: 5_000_000 },
                { dept: "reliability" as const, label: "Fiabil. ($4.5M)", cost: 4_500_000 },
              ]
            ).map((item) => (
              <Button
                key={item.dept}
                variant="secondary"
                icon={<Icon name="add" />}
                disabled={team.budgetUsd < item.cost}
                onClick={() => onStartClassicUpgrade(item.dept)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        )}

        {isHybrid && team.isWorksTeam && supplier ? (
          <Well className="mt-4 flex flex-wrap items-center justify-between gap-3 p-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="lc-row-label text-lc-chalk">
                Tokens de Homologacao de PU ({supplier.name})
              </span>
              <span className="lc-caption text-lc-fog">
                Restantes: {supplier.tokensRemaining} tokens. Evolucoes aqui beneficiam sua equipe e todas as clientes.
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="ers" />}
                disabled={supplier.tokensRemaining < 2}
                onClick={() => onSpendPuTokens("ice", 2)}
              >
                ICE (2 tok)
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="ers" />}
                disabled={supplier.tokensRemaining < 2}
                onClick={() => onSpendPuTokens("ers", 2)}
              >
                ERS (2 tok)
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="ers" />}
                disabled={supplier.tokensRemaining < 1}
                onClick={() => onSpendPuTokens("cooling_reliability", 1)}
              >
                Fiab. (1 tok)
              </Button>
            </div>
          </Well>
        ) : null}
      </Card>

      <Card
        title="Relatorio de Correlacao TL1 e Historico de Pacotes"
        description="Compare ganho projetado na fabrica vs. resultado real revelado na pista. Pacotes com regressao podem sofrer Rollback imediato."
      >
        {teamReports.length > 0 ? (
          <Well className="mb-4 flex flex-col gap-2 p-3.5">
            <span className="lc-field-label">Ultimo TL1 Revelado</span>
            {teamReports.map((rep) => (
              <div key={rep.upgradeId} className="flex flex-wrap items-center justify-between gap-2 text-lc-ui-sm">
                <span className="font-semibold text-lc-chalk">{rep.upgradeName}</span>
                <Badge tone={outcomeBadgeTone(rep.outcome)} size="sm">
                  {outcomeLabel(rep.outcome)}
                </Badge>
              </div>
            ))}
          </Well>
        ) : null}

        {team.upgrades.length === 0 ? (
          <p className="lc-hint m-0">Nenhum pacote desenvolvido ainda nesta temporada.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {[...team.upgrades].reverse().map((u) => (
              <Well key={u.id} className="flex flex-col gap-2 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="lc-row-label text-lc-chalk">{u.name}</span>
                    <Badge tone={outcomeBadgeTone(u.correlationOutcome)} size="sm">
                      {u.status === "rolled_back"
                        ? "ROLLBACK FEITO"
                        : u.status === "in_development"
                          ? `Em fabrica (${u.roundsRemaining} ep)`
                          : u.status === "ready_for_fp1"
                            ? "Pronto para TL1"
                            : outcomeLabel(u.correlationOutcome)}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    {u.status === "active" && (u.correlationOutcome === "REGRESSION" || u.correlationOutcome === "SIDE_EFFECT") ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={team.budgetUsd < 3_500_000}
                        onClick={() => onAttemptFixUpgrade(u.id)}
                      >
                        Corrigir ($3.5M)
                      </Button>
                    ) : null}
                    {u.status === "active" ? (
                      <Button
                        variant="danger"
                        size="sm"
                        icon={<Icon name="reset" />}
                        onClick={() => onRollbackUpgrade(u.id)}
                      >
                        Rollback
                      </Button>
                    ) : null}
                  </div>
                </div>
                <div className="grid gap-1 text-lc-caption text-lc-fog md:grid-cols-2">
                  <span>Projetado (Fabrica): {formatDeltaSummary(u.projectedDelta)}</span>
                  <span>Real (Pista): {formatDeltaSummary(u.actualDelta)}</span>
                </div>
              </Well>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
};
