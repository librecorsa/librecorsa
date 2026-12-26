"use client";

import React, { useState } from "react";
import {
  buildSeasonCalendar,
  createNewCareerSave,
  ENGINE_SUPPLIER_TEMPLATES,
  ERA_CONFIGS,
  FICTIONAL_TEAM_PREVIEWS,
  type CareerSaveGame,
  type EraId,
} from "@/career";
import { TRACKS } from "@/lib/track-registry";
import { Button, Card, TextField, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { describePhilosophyBias, eraShortRules, formatUsdMillions, infraLevelLabel } from "./career-ui-helpers";

const SELECTABLE_ERAS: readonly EraId[] = [
  "v10_2004",
  "v8_2007",
  "v8_kers_2011",
  "hybrid_2018",
  "ground_effect_2025",
] as const;

export interface F1CareerSetupViewProps {
  onCreateSave: (save: CareerSaveGame) => void;
  onImportClick: () => void;
  existingSave: CareerSaveGame | null;
  onResumeExisting?: () => void;
}

export const F1CareerSetupView: React.FC<F1CareerSetupViewProps> = ({
  onCreateSave,
  onImportClick,
  existingSave,
  onResumeExisting,
}) => {
  const [driverName, setDriverName] = useState("Piloto Apex");
  const [driverCode, setDriverCode] = useState("APX");
  const [seedInput, setSeedInput] = useState("42");
  const [eraId, setEraId] = useState<EraId>("ground_effect_2025");
  const [teamId, setTeamId] = useState<string>(FICTIONAL_TEAM_PREVIEWS[3].id);

  const selectedEra = ERA_CONFIGS[eraId];
  const supplierById = new Map(ENGINE_SUPPLIER_TEMPLATES.map((s) => [s.id, s]));

  const handleStart = () => {
    const parsedSeed = Number.parseInt(seedInput, 10);
    const seed = Number.isFinite(parsedSeed) && parsedSeed >= 0 ? parsedSeed : 42;
    const cleanCode = driverCode.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "APX";
    const availableTracks = TRACKS.map((t) => t.id);
    const calendarTrackIds = buildSeasonCalendar(eraId, availableTracks, 8);
    const nextSave = createNewCareerSave({
      seed,
      eraId,
      playerName: driverName.trim() || "Piloto Apex",
      playerCode: cleanCode,
      playerTeamId: teamId,
      calendarTrackIds,
      nowIso: new Date().toISOString(),
    });
    onCreateSave(nextSave);
  };

  return (
    <div className="flex flex-col gap-5">
      <Card
        title="Nova Carreira F1"
        description="Escolha seu piloto, a era historica (regulamento, motor e modo de P&D) e a equipe com sua filosofia propria de engenharia."
      >
        <div className="grid gap-4 md:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <TextField
              id="f1c-name"
              label="Nome do piloto"
              value={driverName}
              onChange={(v) => setDriverName(v)}
              placeholder="Ex.: Rafael Costa"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <TextField
              id="f1c-code"
              label="Codigo (3 letras)"
              value={driverCode}
              maxLength={3}
              onChange={(v) => setDriverCode(v.toUpperCase())}
              placeholder="APX"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <TextField
              id="f1c-seed"
              label="Seed deterministica (PRNG)"
              type="number"
              value={seedInput}
              onChange={(v) => setSeedInput(v)}
              placeholder="42"
            />
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2.5">
          <p className="lc-field-label m-0">Era inicial</p>
          <div className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {SELECTABLE_ERAS.map((id) => {
              const cfg = ERA_CONFIGS[id];
              const active = eraId === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setEraId(id)}
                  className={`flex flex-col items-start gap-1.5 rounded-lc-tile border p-3.5 text-start transition-colors duration-lc-fast ${
                    active
                      ? "border-lc-volt bg-lc-raised text-lc-chalk"
                      : "border-lc-line bg-lc-card text-lc-fog hover:border-lc-edge hover:text-lc-chalk"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="lc-row-label">{cfg.name}</span>
                    <Badge tone={cfg.rules.rndMode === "hybrid_chaos" ? "warn" : "info"} size="sm">
                      {cfg.rules.rndMode === "hybrid_chaos" ? "Caotico" : "Classico"}
                    </Badge>
                  </div>
                  <span className="lc-hint">{eraShortRules(cfg)}</span>
                  <span className="lc-mono text-lc-caption text-lc-slate">
                    Chassi base: {cfg.baseChassisId} | Peso min: {cfg.rules.minCarMassKg} kg
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2.5">
          <p className="lc-field-label m-0">Equipe (Filosofia, Fornecedor de PU e Infraestrutura)</p>
          <div className="grid gap-2.5 md:grid-cols-2">
            {FICTIONAL_TEAM_PREVIEWS.map((team) => {
              const active = teamId === team.id;
              const sup = supplierById.get(team.engineSupplierId);
              return (
                <button
                  key={team.id}
                  type="button"
                  onClick={() => setTeamId(team.id)}
                  className={`flex flex-col items-start gap-2 rounded-lc-tile border p-3.5 text-start transition-colors duration-lc-fast ${
                    active
                      ? "border-lc-volt bg-lc-raised text-lc-chalk"
                      : "border-lc-line bg-lc-card text-lc-fog hover:border-lc-edge hover:text-lc-chalk"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span
                        aria-hidden
                        className="inline-block h-4 w-1.5 rounded-lc-nub"
                        style={{ backgroundColor: team.primaryColorHex }}
                      />
                      <span className="lc-row-label text-lc-chalk">{team.name}</span>
                      <span className="lc-mono text-lc-caption text-lc-slate">{team.shortCode}</span>
                    </div>
                    <Badge tone={team.isWorksTeam ? "player" : "neutral"} size="sm">
                      {team.isWorksTeam ? "Fabrica" : "Cliente"}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-lc-caption text-lc-fog">
                    <span>PU: {sup?.name ?? team.engineSupplierId}</span>
                    <span>Orcamento: {formatUsdMillions(team.budgetUsd)}</span>
                    <span>Tier: {team.tierRating}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="info" size="sm">
                      {describePhilosophyBias(team.philosophy)}
                    </Badge>
                    <Badge tone="neutral" size="sm">
                      Tunel {infraLevelLabel(team.factoryInfra.windTunnelLevel)}
                    </Badge>
                    <Badge tone="neutral" size="sm">
                      Sim {infraLevelLabel(team.factoryInfra.simulatorLevel)}
                    </Badge>
                    <Badge tone="neutral" size="sm">
                      Lab {infraLevelLabel(team.factoryInfra.coolingLabLevel)}
                    </Badge>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <Well className="mt-5 flex flex-wrap items-center justify-between gap-3 p-3.5">
          <div className="flex flex-col gap-0.5">
            <span className="lc-row-label text-lc-chalk">{selectedEra.name}</span>
            <span className="lc-hint">{eraShortRules(selectedEra)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {existingSave && onResumeExisting ? (
              <Button variant="secondary" icon={<Icon name="back" />} onClick={onResumeExisting}>
                Voltar ao Save Atual
              </Button>
            ) : null}
            <Button variant="secondary" icon={<Icon name="download" />} onClick={onImportClick}>
              Importar Save (.json)
            </Button>
            <Button variant="primary" icon={<Icon name="race" />} onClick={handleStart}>
              Criar Carreira
            </Button>
          </div>
        </Well>
      </Card>
    </div>
  );
};
