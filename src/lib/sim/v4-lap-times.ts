/**
 * V4's own flying lap (s) of a circuit and car, where the figure the game would otherwise use (the drive plan's lap, the
 * lap of the car the page drove before V4, or the weekly calendar's estimate) is more than 1 % off it: V4's AI driver at
 * full skill, measured and written by scripts/physics (v4-lap-check.ts `--pairs`, then v4-lap-table.ts). A lap with a
 * barrier touch or a slide is no entry. The career's targets, reference laps, the weekly race's length and the AI's
 * qualifying times read it: a car with neither a lap here nor a plan has its AI's times from the car the page drove
 * before V4. The AMG's laps on circuits outside the calendars were added for them by those rules
 *
 * The lap is a qualifying's: the first flying lap, the car up to speed and its energy at the line. A car that runs its
 * energy down over a lap (the LC26) is slower on the laps after it, which a race's are: the weekly race's lap count
 * still reads this lap
 *
 * The lap times are targets and race lengths, not a lap board's limit: an honest lap quicker than one is never refused.
 * VIR's were measured before the GT line through its climbing esses was moved (with it, V4's AI laps VIR 1.2-1.4 %
 * quicker): a limit ever set from a VIR time starts 1.5 % under it
 */
import table from "./v4-lap-times.json";

const LAPS: Partial<Record<string, Partial<Record<string, number>>>> = table;

/** The table's lap, or null where the plan's or the calendar's figure stands */
export const v4LapS = (trackId: string | undefined, vehicle: string): number | null => LAPS[trackId ?? ""]?.[vehicle] ?? null;

const ratios = new Map<string, number>();

/**
 * `vehicle`'s lap over `other`'s on a circuit (0.98: 2 % quicker), for the grid of a race with several cars in it: from
 * both laps here, else the middle one of the circuits that have both; 1 where none does
 */
export function v4LapRatio(trackId: string | undefined, vehicle: string, other: string): number {
  if (vehicle === other) return 1;
  const own = v4LapS(trackId, vehicle);
  const others = v4LapS(trackId, other);
  if (own && others) return own / others;
  const key = `${vehicle}|${other}`;
  let ratio = ratios.get(key);
  if (ratio === undefined) {
    const all = Object.values(LAPS)
      .flatMap((laps) => (laps?.[vehicle] && laps[other] ? [laps[vehicle] / laps[other]] : []))
      .sort((a, b) => a - b);
    const mid = all.length >> 1;
    ratio = !all.length ? 1 : all.length % 2 ? all[mid] : (all[mid - 1] + all[mid]) / 2;
    ratios.set(key, ratio);
  }
  return ratio;
}
