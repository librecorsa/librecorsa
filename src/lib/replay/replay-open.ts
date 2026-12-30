/**
 * Whether this copy of the game can play a saved replay, and in what: its circuit (refused when this copy hasn't it)
 * and the player's car (another of the same kind standing in when it hasn't that one)
 */
import { carForVehicle, CARS, resolveCarId, type CarId } from "@/lib/cars/car-registry";
import { TRACKS } from "@/lib/track-registry";
import type { SavedReplayView } from "@/lib/drive-session";
import { ReplayBuffer } from "@/lib/sim/replay-buffer";
import type { DecodedReplay, ReplayHeader } from "@/lib/sim/replay-file";

export type ReplayOpenPlan =
  | { ok: true; trackId: string; carId: CarId; /** A car in the replay isn't in this copy: another is shown */ standIn: boolean }
  | { ok: false; circuit: string; mod?: string };

export function planReplayOpen(header: ReplayHeader): ReplayOpenPlan {
  const { track, driver, cars } = header;
  if (!TRACKS.some((t) => t.id === track.id)) return { ok: false, circuit: [track.name, track.layout].filter(Boolean).join(" "), ...(track.mod ? { mod: track.mod.name || track.mod.id } : {}) };
  const own = resolveCarId(driver.carId);
  const carId = own ?? (driver.vehicle ? carForVehicle(driver.vehicle).id : CARS[0].id);
  return { ok: true, trackId: track.id, carId, standIn: own === null || cars.some((c) => c.carId !== undefined && resolveCarId(c.carId) === null) };
}

/** What the session plays (`openSavedReplay`): the recording back in a ring, and each car as it looked */
export function savedViewOf({ header, frames, parts, damage, events }: DecodedReplay): SavedReplayView {
  const ids = header.cars.map((c) => c.id);
  return {
    buffer: ReplayBuffer.restore({ ids, parts, frames, damage, events, windowed: header.windowed, hz: header.hz }),
    looks: new Map(
      header.cars
        .filter((c) => c.id !== "player")
        .map((c) => [
          c.id,
          {
            code: c.code,
            color: c.color,
            vehicle: c.vehicle,
            // A car this copy lacks is drawn as its vehicle's own (opponentCar)
            carId: resolveCarId(c.carId) ?? undefined,
            liveryId: c.liveryId,
            customLivery: c.customLivery,
            name: c.name,
            isAiPeer: c.ai === true,
          },
        ])
    ),
    totalLaps: header.totalLaps,
    driver: header.driver,
  };
}

/**
 * A saved replay on screen closed: its practice is left for the menu, unless a race started over it and closed it. That
 * goes on (leaving an online one the player hosts would end it for the whole room)
 */
export const afterSavedReplay = (raceKind: "practice" | "ai" | "mp" | undefined): "leave" | "stay" =>
  raceKind === undefined || raceKind === "practice" ? "leave" : "stay";
