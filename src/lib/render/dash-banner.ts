import type { CarTelemetry, PlayerDamageStatus } from "@/types/f1";
import { perLanguage } from "@/lib/per-language";
import { text as tx, upperText } from "@/lib/text";

/** In-car dash banner labels, once per language (the dash is drawn every frame) */
const dashWords = perLanguage(() => ({
  yellowFlag: tx("game.dash.yellowFlag"),
  terminalDamage: tx("game.dash.terminalDamage"),
  puncture: tx("game.dash.puncture"),
  steeringDamage: tx("game.dash.steeringDamage"),
  suspensionDamage: tx("game.dash.suspensionDamage"),
  aeroDamage: tx("game.dash.aeroDamage"),
  damage: tx("game.dash.damage"),
}));

/** Corner codes in `PlayerDamageStatus` wheel order (FR, FL, RR, RL) */
const DAMAGE_CORNER_CODES = ["FR", "FL", "RR", "RL"] as const;

export type DashBannerTone = "critical" | "warning" | "yellow";

export interface DashBanner {
  text: string;
  tone: DashBannerTone;
}

/** A stopped or crippled car, which goes before everything else */
function seriousDamage(damage: PlayerDamageStatus | undefined): DashBanner | null {
  if (damage?.terminal) {
    return { text: upperText(dashWords().terminalDamage), tone: "critical" };
  }
  if (damage?.punctured.some(Boolean)) {
    const puncturedCorners = DAMAGE_CORNER_CODES.filter((_, i) => damage.punctured[i]);
    const label =
      puncturedCorners.length === 1
        ? tx("game.dash.punctureCorner", { corner: puncturedCorners[0] })
        : dashWords().puncture;
    return { text: upperText(label), tone: "critical" };
  }
  return null;
}

/** Damage the car goes on driving with: steering, suspension, aero */
function lightDamage(damage: PlayerDamageStatus | undefined): DashBanner | null {
  if (!damage) return null;
  const words = dashWords();
  const frontSusp = Math.max(damage.suspension[0] ?? 0, damage.suspension[1] ?? 0);
  const rearSusp = Math.max(damage.suspension[2] ?? 0, damage.suspension[3] ?? 0);
  const aero = Math.max(damage.front, damage.rear, damage.left, damage.right);
  const severe = damage.overall >= 0.55 || frontSusp >= 0.55 || rearSusp >= 0.55 || aero >= 0.55;
  const tone: DashBannerTone = severe ? "critical" : "warning";
  if (frontSusp >= 0.15) return { text: upperText(words.steeringDamage), tone };
  if (rearSusp >= 0.15) return { text: upperText(words.suspensionDamage), tone };
  if (aero >= 0.18) return { text: upperText(words.aeroDamage), tone };
  if (damage.overall >= 0.06) return { text: upperText(words.damage), tone };
  return null;
}

/** What race control tells the driver: track limits, then a yellow flag */
export function raceControlBanner(t: CarTelemetry): DashBanner | null {
  const message = t.trackLimits?.message;
  if (message) {
    return { text: upperText(message.text), tone: message.kind === "penalty" ? "critical" : "yellow" };
  }
  return t.race?.yellow ? { text: upperText(dashWords().yellowFlag), tone: "yellow" } : null;
}

/** What is wrong with the car, for a screen that leaves race control's messages to another */
export function damageBanner(t: CarTelemetry): DashBanner | null {
  const damage = t.race?.damage ?? t.practiceDamage;
  return seriousDamage(damage) ?? lightDamage(damage);
}

/**
 * Resolves the highest-priority in-car dash banner for AMG GT3, BMW M4 GT3, and LC-LMDH displays:
 * 1. Terminal damage / tyre puncture (red critical)
 * 2. Race-control track-limits message (penalty = red, warning = yellow)
 * 3. Yellow flag (yellow)
 * 4. Active handling / suspension / aero damage (amber warning, escalating to red when severe)
 */
export function resolveDashBanner(t: CarTelemetry): DashBanner | null {
  const damage = t.race?.damage ?? t.practiceDamage;
  return seriousDamage(damage) ?? raceControlBanner(t) ?? lightDamage(damage);
}
