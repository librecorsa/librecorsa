/**
 * The brake bias a player's car has on V4: V4's own, as the AI's car has, until the player dials another.
 *
 * V4 brakes some cars with another front share than their config (`brake_front_share` in
 * crates/lc-ai/src/v4_calibration.rs, held to the table here by v4-brake-bias-test.ts). The page keeps the car's dials
 * on its own copy of the car, so that copy takes V4's share too (`F12026CarSim.useV4Brakes`): the garage, the cockpit's
 * dial, the HUDs and the trigger's curve all read it there. The game's own physics keeps the config's.
 *
 * No DOM, no three.js.
 */
import type { VehicleModelId } from "@/types/f1";
import type { CarPhysicsConfig } from "./f12026-car/F12026CarConfig";

/** V4's own front share of the brakes (0..1), as the Rust table has it; every other car brakes with its config's */
export const V4_BRAKE_FRONT_SHARE: Readonly<Partial<Record<VehicleModelId, number>>> = {
  "zonda-c12r": 0.673,
  "copa-montana": 0.635,
  "porsche-911-rsr": 0.69,
  "ferrari-488-gte": 0.65,
  "f12026-car": 0.565,
  "mclaren-mp4-13": 0.565,
  "fr35-2014": 0.57,
  "legends-car": 0.655,
  "mx5-cup": 0.73,
  euronascar: 0.705,
};

/** Under this front share a car brakes on its rear axle alone and has no bias to dial (`F12026CarSim.setLiveTuner`) */
const MIN_FRONT_SHARE = 0.05;
/** A bias is shown and dialled to 0.1 %: two closer than half of that are the same */
const SAME_PCT = 0.05;

/** A bias (0..1) as the dial shows it (%) */
export const biasPct = (share: number): number => Number((share * 100).toFixed(1));

/** A car's own bias (%, as the dial shows it) in the game's physics and on V4, mode by mode, its race mode's first */
export interface OwnBias {
  /** None on a car the game's physics brakes on its rear axle alone */
  game: readonly number[];
  v4: readonly number[];
}

/** `config`: the game's own; `v4FrontShare`: V4's (0..1) */
export function ownBias(config: Pick<CarPhysicsConfig, "brakes" | "performanceModes">, v4FrontShare: number): OwnBias {
  const { front_bias, ebbStep } = config.brakes;
  const modes = config.performanceModes;
  const offsets = [...new Set([modes.RAC, ...Object.values(modes)].map((m) => m.ebbOffset))];
  const of = (share: number) => (share < MIN_FRONT_SHARE ? [] : offsets.map((o) => biasPct(share + ebbStep * o)));
  return { game: of(front_bias), v4: of(v4FrontShare) };
}

/**
 * A saved bias for the physics driving now. `savedOnV4`: the setup carries V4's mark; `onV4`: V4 drives. One saved on the
 * same physics is the player's, kept. One saved on the other counts as never dialled where it is only the car's own
 * there, and this one's own stands in for it; so does any that car could not have dialled there. A bias the player did
 * change is kept as they set it
 */
export function savedBias(pct: number, own: OwnBias, savedOnV4: boolean, onV4: boolean): number {
  if (savedOnV4 === onV4) return pct;
  const [from, to] = onV4 ? [own.game, own.v4] : [own.v4, own.game];
  if (to.length === 0) return pct;
  if (from.length === 0) return to[0]!;
  const at = from.findIndex((x) => Math.abs(x - pct) < SAME_PCT);
  return at < 0 ? pct : to[at]!;
}

/** Whether a bias dialled (%) is `own` as the dial shows it */
export const isOwnBias = (pct: number, ownShare: number): boolean => Math.abs(pct - biasPct(ownShare)) < SAME_PCT;
