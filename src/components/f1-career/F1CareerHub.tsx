"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  advanceFromPreSeason,
  advanceToNextRound,
  attemptFixRegressedUpgrade,
  betOnClassicLoophole,
  deserializeCareerSave,
  F1_CAREER_STORAGE_KEY,
  getEraConfig,
  hireOrPoachTechnicalDirector,
  installNewTeamPuComponent,
  loadCareerGame,
  rollbackTeamUpgrade,
  runFp1CorrelationSession,
  saveCareerGame,
  selectSupplierPuConcept,
  selectTeamAeroConcept,
  serializeCareerSave,
  simulateCareerRaceDeterministically,
  spendSupplierPuTokens,
  startClassicUpgradeProject,
  startHybridUpgradeProject,
  startNextCareerSeason,
  switchTeamEngineSupplier,
  switchTeamFittedPuComponent,
  upgradeFactoryInfra,
  type CareerSaveGame,
  type Fp1ResolutionEntry,
} from "@/career";
import { withBasePath } from "@/lib/base-path";
import { Button, StatusBanner, Tabs, type TabItem } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { F1CareerCalendarTab } from "./F1CareerCalendarTab";
import { F1CareerPuTab } from "./F1CareerPuTab";
import { F1CareerRndTab } from "./F1CareerRndTab";
import { F1CareerSetupView } from "./F1CareerSetupView";
import { F1CareerStandingsTab } from "./F1CareerStandingsTab";
import { formatUsdMillions, phaseLabel } from "./career-ui-helpers";

type HubTab = "calendar" | "standings" | "rnd" | "pu";

const HUB_TABS: readonly TabItem<HubTab>[] = [
  { id: "calendar", label: "Calendario & Corrida", icon: "race" },
  { id: "standings", label: "Classificacao", icon: "podium" },
  { id: "rnd", label: "Garagem P&D & Filosofia", icon: "garage" },
  { id: "pu", label: "Unidade de Potencia", icon: "ers" },
];

export const F1CareerHub: React.FC = () => {
  const [save, setSave] = useState<CareerSaveGame | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);
  const [activeTab, setActiveTab] = useState<HubTab>("calendar");
  const [notice, setNotice] = useState<{ tone: "good" | "warn" | "bad" | "info"; text: string } | null>(null);
  const [lastReports, setLastReports] = useState<Fp1ResolutionEntry[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      const loaded = loadCareerGame(window.localStorage);
      setSave(loaded);
    } catch {
      setNotice({ tone: "bad", text: "Nao foi possivel ler o save existente em lc.f1CareerSave." });
    } finally {
      setHydrated(true);
    }
  }, []);

  const persist = (next: CareerSaveGame, msg?: { tone: "good" | "warn" | "bad" | "info"; text: string }) => {
    const stamped: CareerSaveGame = { ...next, updatedAtIso: new Date().toISOString() };
    saveCareerGame(window.localStorage, stamped);
    setSave(stamped);
    if (msg) setNotice(msg);
  };

  const handleExport = () => {
    if (!save) return;
    const blob = new Blob([serializeCareerSave(save)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${save.saveId}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice({ tone: "good", text: "Save exportado em JSON." });
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = deserializeCareerSave(raw);
      persist(parsed, { tone: "good", text: `Save importado: ${parsed.saveId}.` });
      setCreatingNew(false);
    } catch (err) {
      setNotice({
        tone: "bad",
        text: err instanceof Error ? err.message : "Arquivo de save invalido.",
      });
    }
  };

  const handleReset = () => {
    window.localStorage.removeItem(F1_CAREER_STORAGE_KEY);
    setSave(null);
    setLastReports([]);
    setCreatingNew(false);
    setNotice({ tone: "info", text: "Save local removido." });
  };

  const playerTeam = save?.teams.find((t) => t.id === save.playerTeamId);
  const era = save ? getEraConfig(save.eraId) : null;

  return (
    <div className="min-h-screen bg-lc-asphalt text-lc-chalk">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={handleImportFile}
      />

      <header className="border-b border-lc-line bg-lc-carbon/95">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <a
              href={withBasePath("/")}
              className="inline-flex items-center gap-1.5 rounded-lc-action border border-lc-edge bg-lc-card px-3 py-1.5 text-lc-ui-sm text-lc-fog no-underline transition-colors duration-lc-fast hover:text-lc-chalk"
            >
              <Icon name="home" size="sm" />
              <span>Inicio</span>
            </a>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <h1 className="lc-h2 m-0 text-lc-chalk">F1 Career Overhaul</h1>
                <Badge tone="player" size="sm">
                  Fase 3
                </Badge>
              </div>
              <span className="lc-caption text-lc-slate">
                {save && era && playerTeam
                  ? `Temp ${save.seasonNumber} | ${era.name} | ${playerTeam.name} | ${formatUsdMillions(playerTeam.budgetUsd)}`
                  : "Motor de Carreira, P&D Caotico Hibrido, Fornecedores de PU e Temporadas"}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {save && !creatingNew ? (
              <>
                <Badge tone="info" size="sm">
                  {phaseLabel(save.weekendPhase)}
                </Badge>
                <Button variant="secondary" size="sm" icon={<Icon name="add" />} onClick={() => setCreatingNew(true)}>
                  Nova Carreira
                </Button>
                <Button variant="secondary" size="sm" icon={<Icon name="download" />} onClick={handleExport}>
                  Exportar
                </Button>
                <Button variant="secondary" size="sm" icon={<Icon name="refresh" />} onClick={handleImportClick}>
                  Importar
                </Button>
                <Button variant="ghost" size="sm" icon={<Icon name="reset" />} onClick={handleReset}>
                  Resetar
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-7xl flex-col gap-5 px-4 py-6 sm:px-6">
        {notice ? (
          <StatusBanner tone={notice.tone}>{notice.text}</StatusBanner>
        ) : null}

        {!hydrated ? (
          <p className="lc-body text-lc-fog">Carregando dados da carreira...</p>
        ) : !save || creatingNew ? (
          <F1CareerSetupView
            existingSave={save}
            onResumeExisting={() => setCreatingNew(false)}
            onImportClick={handleImportClick}
            onCreateSave={(next) => {
              persist(next, { tone: "good", text: "Nova carreira criada e salva em lc.f1CareerSave." });
              setCreatingNew(false);
              setLastReports([]);
              setActiveTab("calendar");
            }}
          />
        ) : (
          <>
            <Tabs
              tabs={HUB_TABS}
              value={activeTab}
              onChange={setActiveTab}
              aria-label="Secoes do Modo Carreira F1"
            />

            {activeTab === "calendar" ? (
              <F1CareerCalendarTab
                save={save}
                onAdvancePreSeason={() => {
                  persist(advanceFromPreSeason(save), {
                    tone: "info",
                    text: "Conceitos travados. Avancando para TL1.",
                  });
                }}
                onRunFp1={() => {
                  const res = runFp1CorrelationSession(save);
                  setLastReports(res.reports);
                  persist(res.save, {
                    tone: res.reports.some((r) => r.outcome === "REGRESSION") ? "warn" : "good",
                    text: `TL1 concluido (${res.reports.length} pacote(s) avaliado(s)). Confira o relatorio na aba Garagem P&D.`,
                  });
                }}
                onSimulateRace={() => {
                  const res = simulateCareerRaceDeterministically(save);
                  const playerRes = res.summary.results.find((r) => r.driverId === save.playerDriverId);
                  persist(res.save, {
                    tone: playerRes && !playerRes.dnf && playerRes.position <= 10 ? "good" : "info",
                    text: playerRes
                      ? `Etapa ${res.summary.roundIndex + 1} finalizada: P${playerRes.position} (+${playerRes.pointsAwarded} pts).`
                      : `Etapa ${res.summary.roundIndex + 1} finalizada.`,
                  });
                }}
                onAdvanceNextRound={() => {
                  persist(advanceToNextRound(save));
                }}
                onSwitchSupplier={(supplierId) => {
                  const res = switchTeamEngineSupplier(save, save.playerTeamId, supplierId);
                  if (res.error) setNotice({ tone: "bad", text: res.error });
                  else persist(res.save, { tone: "good", text: "Fornecedor de PU atualizado!" });
                }}
                onHireTd={(tdId) => {
                  const res = hireOrPoachTechnicalDirector(save, save.playerTeamId, tdId);
                  if (res.error) setNotice({ tone: "bad", text: res.error });
                  else persist(res.save, { tone: "good", text: "Diretor Tecnico contratado!" });
                }}
                onStartNextSeason={(nextEraId) => {
                  const next = startNextCareerSeason(save, { nextEraId });
                  setLastReports([]);
                  persist(next, {
                    tone: "good",
                    text: `Temporada ${next.seasonNumber} iniciada (${getEraConfig(next.eraId).name}).`,
                  });
                }}
              />
            ) : null}

            {activeTab === "standings" ? <F1CareerStandingsTab save={save} /> : null}

            {activeTab === "rnd" ? (
              <F1CareerRndTab
                save={save}
                lastReports={lastReports}
                onSelectAeroConcept={(concept) => {
                  persist(selectTeamAeroConcept(save, save.playerTeamId, concept), {
                    tone: "info",
                    text: `Conceito aero alterado para ${concept}.`,
                  });
                }}
                onSelectPuConcept={(concept) => {
                  if (!playerTeam) return;
                  persist(selectSupplierPuConcept(save, playerTeam.engineSupplierId, concept), {
                    tone: "info",
                    text: `Conceito de PU alterado para ${concept}.`,
                  });
                }}
                onBetLoophole={(loopholeId) => {
                  const res = betOnClassicLoophole(save, save.playerTeamId, loopholeId);
                  persist(res.save, { tone: res.success ? "good" : "warn", text: res.message });
                }}
                onStartHybridUpgrade={(dept, tier) => {
                  const res = startHybridUpgradeProject(save, save.playerTeamId, { department: dept, tier });
                  if (res.error) setNotice({ tone: "bad", text: res.error });
                  else persist(res.save, { tone: "good", text: `Projeto iniciado: ${res.upgrade?.name}.` });
                }}
                onStartClassicUpgrade={(dept) => {
                  const res = startClassicUpgradeProject(save, save.playerTeamId, dept);
                  if (res.error) setNotice({ tone: "bad", text: res.error });
                  else persist(res.save, { tone: "good", text: `Projeto classico iniciado: ${res.upgrade?.name}.` });
                }}
                onSpendPuTokens={(area, tokens) => {
                  if (!playerTeam) return;
                  const res = spendSupplierPuTokens(save, playerTeam.engineSupplierId, { area, tokens });
                  if (res.error) setNotice({ tone: "bad", text: res.error });
                  else persist(res.save, { tone: "good", text: `Tokens aplicados: ${res.upgrade?.name}.` });
                }}
                onRollbackUpgrade={(upgradeId) => {
                  persist(rollbackTeamUpgrade(save, save.playerTeamId, upgradeId), {
                    tone: "warn",
                    text: "Rollback concluido. Especificacao anterior restaurada no CarPhysicsPatch.",
                  });
                }}
                onAttemptFixUpgrade={(upgradeId) => {
                  const res = attemptFixRegressedUpgrade(save, save.playerTeamId, upgradeId);
                  if (res.error) setNotice({ tone: "bad", text: res.error });
                  else persist(res.save, { tone: "info", text: "Correcao de correlacao agendada para 1 etapa." });
                }}
                onUpgradeInfra={(facility) => {
                  const res = upgradeFactoryInfra(save, save.playerTeamId, facility);
                  if (res.error) setNotice({ tone: "bad", text: res.error });
                  else persist(res.save, { tone: "good", text: "Infraestrutura da fabrica atualizada!" });
                }}
              />
            ) : null}

            {activeTab === "pu" ? (
              <F1CareerPuTab
                save={save}
                onInstallNewComponent={(carIdx, kind) => {
                  const res = installNewTeamPuComponent(save, save.playerTeamId, carIdx, kind);
                  persist(res.save, {
                    tone: res.penaltyApplied > 0 ? "warn" : "good",
                    text:
                      res.penaltyApplied > 0
                        ? `Nova peca ${kind.toUpperCase()} instalada (+${res.penaltyApplied} posicoes no grid).`
                        : `Nova peca ${kind.toUpperCase()} instalada dentro da alocacao.`,
                  });
                }}
                onSwitchExistingComponent={(carIdx, kind, unitIdx) => {
                  persist(switchTeamFittedPuComponent(save, save.playerTeamId, carIdx, kind, unitIdx), {
                    tone: "info",
                    text: `Unidade #${unitIdx + 1} selecionada no pool (sem punicao).`,
                  });
                }}
              />
            ) : null}
          </>
        )}
      </main>
    </div>
  );
};
