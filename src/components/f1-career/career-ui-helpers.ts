"use client";

import type { EraConfig, InfraLevel, RegulationLoopholeId, TeamPhilosophy } from "@/career";
import { TRACKS } from "@/lib/track-registry";

const FALLBACK_TRACK_LABELS: Readonly<Record<string, { name: string; country: string }>> = {
  rwanda_official_short: { name: "RISE Motordrome (Curto)", country: "RWA" },
  rwanda_official: { name: "RISE Motordrome (GP)", country: "RWA" },
  test_pad: { name: "Pista de Testes", country: "LAB" },
};

export function resolveCareerTrackName(trackId: string): string {
  const registered = TRACKS.find((t) => t.id === trackId);
  if (registered) return registered.name;
  return FALLBACK_TRACK_LABELS[trackId]?.name ?? trackId.replace(/_/g, " ");
}

export function resolveCareerTrackCountry(trackId: string): string {
  const registered = TRACKS.find((t) => t.id === trackId);
  if (registered?.country) return registered.country;
  return FALLBACK_TRACK_LABELS[trackId]?.country ?? "INT";
}

export function formatUsdMillions(valueUsd: number): string {
  return `$${(valueUsd / 1_000_000).toFixed(1)}M`;
}

export function formatDeltaPercent(delta: number | undefined, suffix = "%"): string {
  if (delta === undefined || Math.abs(delta) < 1e-6) return "0.0%";
  const pct = delta * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}${suffix}`;
}

export function formatDeltaSummary(delta: {
  dIcePowerMult?: number;
  dErsDeployMult?: number;
  dErsHarvestMult?: number;
  dFuelEfficiencyMult?: number;
  dDownforceMult?: number;
  dDragMult?: number;
  dMassDeltaKg?: number;
  dMechanicalGripMult?: number;
  dTyreWearMult?: number;
  dTyreWindowStrictness?: number;
  dPorpoisingSeverity?: number;
  dCoolingEfficiency?: number;
  dReliabilityScore?: number;
} | null): string {
  if (!delta) return "Pendente de validacao em pista";
  const parts: string[] = [];
  if (delta.dIcePowerMult) parts.push(`ICE ${formatDeltaPercent(delta.dIcePowerMult)}`);
  if (delta.dErsDeployMult) parts.push(`ERS ${formatDeltaPercent(delta.dErsDeployMult)}`);
  if (delta.dFuelEfficiencyMult) parts.push(`Comb. ${formatDeltaPercent(delta.dFuelEfficiencyMult)}`);
  if (delta.dDownforceMult) parts.push(`Downforce ${formatDeltaPercent(delta.dDownforceMult)}`);
  if (delta.dDragMult) parts.push(`Drag ${formatDeltaPercent(delta.dDragMult)}`);
  if (delta.dMechanicalGripMult) parts.push(`Grip ${formatDeltaPercent(delta.dMechanicalGripMult)}`);
  if (delta.dMassDeltaKg) parts.push(`Massa ${delta.dMassDeltaKg > 0 ? "+" : ""}${delta.dMassDeltaKg.toFixed(1)} kg`);
  if (delta.dTyreWearMult) parts.push(`Desg. pneu ${formatDeltaPercent(delta.dTyreWearMult)}`);
  if (delta.dTyreWindowStrictness) parts.push(`Janela pneu ${formatDeltaPercent(delta.dTyreWindowStrictness)}`);
  if (delta.dPorpoisingSeverity) parts.push(`Porpoising ${formatDeltaPercent(delta.dPorpoisingSeverity)}`);
  if (delta.dCoolingEfficiency) parts.push(`Cooling ${formatDeltaPercent(delta.dCoolingEfficiency)}`);
  if (delta.dReliabilityScore) parts.push(`Fiab. ${formatDeltaPercent(delta.dReliabilityScore)}`);
  return parts.length > 0 ? parts.join(" | ") : "Neutro";
}

export function describePhilosophyBias(p: TeamPhilosophy): string {
  const aero =
    p.aeroVsPowerBias > 0.25 ? "Foco Aero" : p.aeroVsPowerBias < -0.25 ? "Foco Potencia" : "Equilibrado";
  const stint =
    p.qualiVsRaceBias > 0.25 ? "Classificacao" : p.qualiVsRaceBias < -0.25 ? "Ritmo de Corrida" : "Versatil";
  return `${aero} / ${stint}`;
}

export function eraShortRules(era: EraConfig): string {
  const flags: string[] = [];
  flags.push(era.rules.rndMode === "hybrid_chaos" ? "P&D Caotico Hibrido" : "P&D Classico");
  flags.push(era.rules.refuelingAllowed ? "Reabastecimento" : "Tanque Cheio");
  if (era.rules.hasKers) flags.push("KERS");
  if (era.rules.hasErs) flags.push("ERS");
  if (era.rules.hasDrs) flags.push("DRS");
  if (era.rules.puTokensPerSeason > 0) flags.push(`${era.rules.puTokensPerSeason} tokens PU`);
  if (era.rules.costCapUsd) flags.push(`Teto ${formatUsdMillions(era.rules.costCapUsd)}`);
  return flags.join(" / ");
}

export const LOOPHOLE_LABELS: Readonly<Record<RegulationLoopholeId, string>> = {
  double_diffuser: "Difusor Duplo",
  f_duct: "Duto F",
  coanda_exhaust: "Escape Coanda",
  flexi_floor: "Assoalho Flexivel",
};

export const COMPONENT_LABELS: Readonly<Record<string, string>> = {
  ice: "Motor Combustao (ICE)",
  turbo: "Turbocharger",
  mguK: "MGU-K",
  mguH: "MGU-H",
  energyStore: "Bateria (ES)",
  controlElectronics: "Eletronica (CE)",
  gearbox: "Cambio",
};

export const INFRA_LABELS: Readonly<Record<"windTunnelLevel" | "simulatorLevel" | "coolingLabLevel", { title: string; hint: string }>> = {
  windTunnelLevel: {
    title: "Tunel de Vento",
    hint: "Reduz risco de regressao e melhora correlacao CFD vs. pista.",
  },
  simulatorLevel: {
    title: "Simulador",
    hint: "Amplia aderencia mecanica e alarga a janela termica dos pneus.",
  },
  coolingLabLevel: {
    title: "Lab de Refrigeracao",
    hint: "Diminui dano termico da PU e eleva confiabilidade.",
  },
};

export function infraLevelLabel(level: InfraLevel): string {
  return `Nv ${level}/5`;
}

export function outcomeBadgeTone(outcome: string | null): "good" | "info" | "warn" | "bad" | "neutral" {
  switch (outcome) {
    case "JACKPOT":
      return "good";
    case "AS_EXPECTED":
      return "info";
    case "SIDE_EFFECT":
      return "warn";
    case "REGRESSION":
      return "bad";
    default:
      return "neutral";
  }
}

export function outcomeLabel(outcome: string | null): string {
  switch (outcome) {
    case "JACKPOT":
      return "JACKPOT";
    case "AS_EXPECTED":
      return "COMO ESPERADO";
    case "SIDE_EFFECT":
      return "EFEITO COLATERAL";
    case "REGRESSION":
      return "REGRESSAO";
    default:
      return "PENDENTE";
  }
}

export function phaseLabel(phase: string): string {
  switch (phase) {
    case "PRE_SEASON":
      return "Pre-Temporada";
    case "FP1_CORRELATION":
      return "TL1 Correcao/Correlacao";
    case "RACE":
      return "Corrida";
    case "POST_RACE":
      return "Pos-Corrida";
    case "SEASON_END":
      return "Virada de Temporada";
    default:
      return phase;
  }
}
