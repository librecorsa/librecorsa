/** What the session has of a replay (drive-session.ts `captureReplay`) packed into a file (replay-file.ts) */
import type { ReplayCarLook } from "@/lib/drive-session";
import { keptReplayCarId, type ReplayHeader, type ReplayLiveryColours, type SavedReplayCar, type SavedReplayDriver } from "@/lib/sim/replay-file";
import type { ReplaySnapshot } from "@/lib/sim/replay-buffer";
import type { ReplayPart } from "@/lib/sim/replay-fields";
import { encodeReplay } from "./replay-codec";

export interface ReplayCapture {
  snapshot: ReplaySnapshot;
  /** The cars in the recording's window (`ReplayBuffer.carIds`) */
  present: readonly string[];
  /** How each other car looked (the frames hold only poses) */
  looks: ReadonlyMap<string, ReplayCarLook>;
  driver: SavedReplayDriver;
  totalLaps: number | null;
  /** The recording holds an online race, or else what the run on track is */
  race: "online" | "ai" | "practice";
  hz: number;
  geometry: string;
}

export type ReplayDetails = Pick<ReplayHeader, "app" | "track" | "kind" | "conditions">;

/** Longest the page is busy at one go while the recording is copied for the worker */
const PARTS_PER_TURN = 4;

/** A colour-only livery as the file holds it (the player's custom one, or another player's) */
export const liveryColours = (c: ReplayLiveryColours | undefined): ReplayLiveryColours | undefined =>
  c ? { primary: c.primary, secondary: c.secondary, accent: c.accent } : undefined;

/**
 * The header's cars and the recording's columns they describe: AI drivers keep their ids, every other car is "c1"…
 * (an online player's id is random and says nothing a viewer needs)
 */
export function replayCars(capture: Pick<ReplayCapture, "snapshot" | "present" | "looks" | "driver">): { cars: SavedReplayCar[]; keep: number[] } {
  const here = new Set(capture.present);
  const cars: SavedReplayCar[] = [];
  const keep: number[] = [];
  let n = 0;
  capture.snapshot.ids.forEach((id, col) => {
    if (!here.has(id)) return;
    keep.push(col);
    if (id === "player") {
      const { code, color, vehicle, carId } = capture.driver;
      cars.push({ id, code, color, vehicle, carId });
      return;
    }
    const look = capture.looks.get(id);
    const customLivery = liveryColours(look?.customLivery);
    cars.push({
      id: keptReplayCarId(id) ? id : `c${++n}`,
      code: look?.code ?? "",
      color: look?.color ?? "#94A3B8",
      ...(look?.name ? { name: look.name } : {}),
      ...(look?.vehicle ? { vehicle: look.vehicle } : {}),
      ...(look?.carId ? { carId: look.carId } : {}),
      ...(look?.liveryId ? { liveryId: look.liveryId } : {}),
      ...(customLivery ? { customLivery } : {}),
      ...(look?.isAiPeer ? { ai: true } : {}),
    });
  });
  return { cars, keep };
}

/** Packs the recording: copied a few chunks at a time, so a long one never holds the page, and compressed in a worker */
export async function packReplay(capture: ReplayCapture, details: ReplayDetails): Promise<{ bytes: Uint8Array; header: ReplayHeader }> {
  const { snapshot } = capture;
  // (the cars' looks and the ids are read before the first wait: a new session may clear the recording)
  const { cars, keep } = replayCars(capture);
  const parts: ReplayPart[] = [];
  for (let i = 0; i < snapshot.parts.length; i++) {
    const p = snapshot.parts[i];
    parts.push({ times: p.times.slice(), data: p.data.slice(), cols: p.cols });
    if (i % PARTS_PER_TURN === PARTS_PER_TURN - 1) await new Promise((r) => setTimeout(r, 0));
  }
  return encodeReplay({
    header: { ...details, savedAtMs: Date.now(), durationS: 0, hz: capture.hz, windowed: snapshot.windowed, totalLaps: capture.totalLaps, driver: capture.driver, cars },
    ids: snapshot.ids,
    keep,
    parts,
    damage: snapshot.damage,
    events: snapshot.events,
  });
}
