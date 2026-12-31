/** Whether a car's AI is better on the line out of the players' laps or on the circuit's own (scripts/ai/player-line-grips.ts) */

/** What a car made of a line alone: its flying laps, and how long it was off the road or on a wall (s) */
export interface LineRun {
  laps: number[];
  offS: number;
  wallS: number;
}

/** The shares of a car's grip its laps are planned on, the most first */
export const PLAYERS_LINE_GRIPS: readonly number[] = [1.03, 1, 0.97, 0.94, 0.91];

/** A car is as good as on the road all the way with less than this off it (s). A wall is never touched */
const CLEAN_OFF_S = 0.1;
/** A line that keeps a car on the road for this much longer (s) is better than a quicker one */
const SAME_OFF_S = 0.3;
/** The players' line is taken where it is no slower than this share of a lap: the AI drives the line the player is shown */
const SAME_LAP = 0.003;

/** A run of all its laps on the road, clear of the walls */
export const cleanRun = (run: LineRun, laps: number): boolean => run.laps.length >= laps && run.wallS === 0 && run.offS < CLEAN_OFF_S;

/**
 * The share of grip to drive the players' line on, out of the runs `tried` on it (the most grip first, a step apart); null
 * where the car is better on its own line. A race asks more of a car than a lap alone does (worn tyres, a car beside it,
 * a line off to one side), so it drives a share below one that was clean too: on the most each held alone, cars hit the
 * walls of Monaco in the race. A car that is clean on none drives the least, if that keeps it on the road for longer than
 * its own line does
 */
export function betterOnPlayersLine(own: LineRun, tried: readonly { grip: number; run: LineRun }[], laps: number): number | null {
  const lost = (r: LineRun) => (r.laps.length < laps ? Infinity : r.offS + r.wallS);
  const safe = tried.find(({ run }, i) => i > 0 && cleanRun(run, laps) && cleanRun(tried[i - 1].run, laps));
  const one = safe ?? tried.at(-1);
  if (!one || lost(one.run) === Infinity) return null;
  if (lost(own) - lost(one.run) >= SAME_OFF_S) return one.grip;
  return safe && Math.min(...safe.run.laps) < Math.min(...own.laps) * (1 + SAME_LAP) ? safe.grip : null;
}

/**
 * What a car needs in a race where its laps alone asked for more: with cars around it, the air behind the car ahead and the
 * edge of the road are not what they were alone. Eleven of each car raced the first lap from the grid on every circuit.
 * Where they ran wide, spun or hit each other the most, they raced it again on 0.03 and 0.06 less (a car on its own line:
 * on the players' at 0.91 and 0.88) from two starts, and on the best of these from a third. These are the cars that raced
 * clearly better so, for at most 3 % of the lap (December 2026). The AMG at Le Mans and the FR3.5 at Lusail raced two laps, on
 * V4's revision 10. By circuit and car, in place of `betterOnPlayersLine`'s answer
 */
export const RACE_GRIPS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  barbagallo: { lc25: 0.97 },
  bridgehampton: { 'amg-gt3': 0.97, 'aston-vantage-gte': 0.97, 'bmw-m6-gt3': 0.94, 'ferrari-488-gte': 0.97, 'mtr-496r': 0.97, 'porsche-911-rsr': 0.94, 'porsche-934-rsr': 0.88 },
  daytona: { 'bmw-m1-procar': 0.88, lc26: 0.97 },
  hokkaido: { 'f1-2007': 0.97, liana: 0.91, 'vw-scirocco-gtx': 0.91 },
  hokkaido_east: { 'f1-2007': 0.97, 'mclaren-mp4-13': 0.88 },
  istanbul_park: { 'mclaren-mp4-13': 0.94 },
  jeddah: { cat04: 0.94, 'f1-2007': 0.94, 'mclaren-mp4-13': 0.97 },
  korea: { 'copa-montana': 0.97, lc25: 0.97 },
  korea_national: { 'zonda-c12r': 0.97 },
  korea_short: { 'ferrari-488-gte': 0.97, 'ligier-jsp4': 0.97 },
  las_vegas: { 'f1-2007': 0.97, lc26: 0.91 },
  le_mans_82: { 'amg-gt3': 0.94, 'aston-vantage-gte': 0.88, 'audi-r8-hit': 0.88 },
  lusail: { 'bmw-m1-procar': 0.91, 'f1-2007': 0.94, 'fr35-2014': 0.94, liana: 0.91 },
  okayama: { 'chaparral-2d-67': 0.88 },
  qiddiya: { 'fr35-2014': 0.91, 'mx5-gt4': 0.97 },
  riverside: { 'chaparral-2d': 0.88, liana: 0.91 },
  riverside_nascar: { 'chaparral-2d-67': 0.88, 'f1-2007': 0.97, lc25: 0.97, liana: 0.91, 'vanwall-680': 0.88, 'zonda-c12r': 0.88 },
  riverside_short: { 'chaparral-2d': 0.88, 'chaparral-2d-67': 0.91 },
  road_america: { 'porsche-934-rsr': 0.94 },
  road_america_moto: { 'f1-2007': 0.91 },
  rwanda_official_short: { 'bmw-m1-procar': 0.97 },
  sebring: { 'f1-2007': 0.97, 'porsche-934-rsr': 0.97 },
  speedvegas: { lc25: 0.91, 'mclaren-mp4-13': 0.88 },
  spielberg: { lc26: 0.91 },
  valencia: { 'f1-2007': 0.97, lc26: 0.97, 'mclaren-mp4-13': 0.91 },
  vir: { 'chaparral-2d': 0.88, 'f1-2007': 0.94, 'ferrari-488-gte': 0.88, 'ligier-jsp4': 0.88, 'porsche-911-rsr': 0.94, 'zonda-c12r': 0.91 },
  vir_grand_east: { 'mclaren-mp4-13': 0.97 },
  vir_grand_west: { 'chaparral-2d': 0.91, 'chaparral-2d-67': 0.88, liana: 0.91, 'mtr-496r': 0.97, 'nissan-gtr-gt1': 0.91, 'porsche-934-rsr': 0.91 },
  vir_patriot_reverse: { 'amg-gt3': 0.91, 'bmw-m1-procar': 0.88 },
  watkins_glen: { liana: 0.88, 'nissan-r33-jgtc': 0.91, 'porsche-934-rsr': 0.88 },
  watkins_glen_short: { 'amg-gt3': 0.97, 'audi-r8-hit': 0.94, 'porsche-911-rsr': 0.97 },
  willow_springs: { 'bmw-m1-procar': 0.94, 'chaparral-2d-67': 0.91, 'vw-scirocco-gtx': 0.97, 'zonda-c12r': 0.97 },
};
