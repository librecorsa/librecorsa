import { DAMAGE_LEVELS, type DamageLevel } from "@/lib/sim/car-damage";
import { savedChoice } from "./saved-choice";

/**
 * What hits do to the player's car on a free-roam map, driven alone. Its own setting beside Practice damage: a lap on a
 * circuit is driven without damage unless the player asks for it, streets full of cars with it
 */
export const DEFAULT_FREE_ROAM_DAMAGE: DamageLevel = "reduced";

const choice = savedChoice<DamageLevel>("librecorsa.freeRoamDamage", (raw) => (DAMAGE_LEVELS.includes(raw as DamageLevel) ? (raw as DamageLevel) : DEFAULT_FREE_ROAM_DAMAGE));

export const { get: freeRoamDamage, save: saveFreeRoamDamage, subscribe: subscribeFreeRoamDamage } = choice;
