/**
 * Cars whose boards started again on their own: a change to one car or a few that makes their earlier lap times
 * incomparable (new tyres, a rework) restarts those cars' boards on every circuit, without a new physics version and
 * without touching the other cars. Each restart adds CAR_REVISION_STEP (lap-types.ts) to the car's revision, so
 * ghosts, personal bests, the upload queue and the weekly challenge start again too. The boards from before a restart
 * stay readable, as an older board in that car's picker. A circuit's own restarts are in circuit-board-resets.ts.
 *
 * By vehicle model (the BMW M4 GT3 is on `amg-gt3`'s). An entry is never removed or edited once it has shipped, or
 * the boards it closed can't be found again. Pure data: the Worker imports this file.
 */
import type { MessageKey } from "@/i18n/types";
import type { VehicleModelId } from "@/types/f1";

export interface CarBoardReset {
  /** The PHYSICS_VERSION the restart was made under */
  physics: number;
  /** What the picker calls the board it closed: a few words */
  oldBoard: string;
  /** The same words in the player's language (a message), where there is one */
  oldBoardMessage?: MessageKey;
  /** What changed, for the record */
  why: string;
}

const NEW_GT_TYRES: CarBoardReset = {
  physics: 10,
  oldBoard: "Before the new tyres",
  oldBoardMessage: "game.board.beforeNewTyres",
  why: "The GT cars got new tyres: lap times from the 25 December 2026 release do not compare with new ones",
};

/** Restarts by vehicle model, oldest first */
export const CAR_BOARD_RESETS: Readonly<Partial<Record<VehicleModelId, readonly CarBoardReset[]>>> = {
  "amg-gt3": [NEW_GT_TYRES],
  "lc-gt3": [NEW_GT_TYRES],
  "bmw-m6-gt3": [NEW_GT_TYRES],
  "aston-vantage-gte": [NEW_GT_TYRES],
  "ferrari-488-gte": [NEW_GT_TYRES],
  "porsche-911-rsr": [NEW_GT_TYRES],
};
