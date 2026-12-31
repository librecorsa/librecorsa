/**
 * The calendars of the two time trials that run beside the weekly race cars' (weekly-challenge.ts), one entry a week from
 * Monday 4 January 2027 (2027-W01), 52 of each, then round again. The week they opened in, 2026-W53, has each one's last:
 *
 * - Classics: classic, touring and road cars, where they raced or could have;
 * - Special stage: the Nordschleife, the hill climbs, the oval and the short layouts, in any car.
 *
 * In the week of a historic race weekend, a hill climb or a Nordschleife race of 2027 the trial is there, in the nearest
 * car (dates as published by 29 December 2026).
 *
 * No week has a circuit (its venue) or a car on two of its three trials, and none is on the next week's again (checked:
 * scripts/verify/verify-week-trials.ts). A week that has begun is never edited: its board belongs to what it began with.
 * Plain data, no imports: the Worker reads this file through weekly-challenge.ts.
 */

/** The Monday both calendars begin (epoch ms): 4 January 2027, 2027-W01 */
export const SIDE_TRIALS_FROM_MS = Date.UTC(2027, 0, 4);

/** The Monday of the first week with three trials (epoch ms): 28 December 2026, 2026-W53 */
export const SIDE_TRIALS_FIRST_MS = Date.UTC(2026, 11, 28);

/** A circuit and a car (an id of car-registry.ts) */
export type SideTrialEntry = readonly [trackId: string, car: string];

export const CLASSIC_TRIALS: readonly SideTrialEntry[] = [
  ["sebring", "chaparral-2d-67"], // 4 Jan: raced the 12 hours here in 1967
  ["valencia", "f1-2007"], // 11 Jan
  ["okayama", "nissan-r32-jtcc"], // 18 Jan: won here in 1992, then the TI Circuit Aida
  ["norisring", "vw-scirocco-gtx"], // 25 Jan
  ["spielberg", "mclaren-mp4-13"], // 1 Feb: won here in 1998
  ["sebring", "porsche-934-rsr"], // 8 Feb: the classic 12 hours, 10-14 Feb
  ["le_mans_82", "bmw-m1-procar"], // 15 Feb
  ["hokkaido", "nissan-r33-jgtc"], // 22 Feb
  ["riverside", "chaparral-2d-67"], // 1 Mar
  ["barbagallo", "mx5-cup"], // 8 Mar
  ["daytona", "chaparral-2d"], // 15 Mar: raced the 24 hours here in 1966
  ["sachsenring", "nissan-gtr-gt1"], // 22 Mar: raced here in 2011
  ["bridgehampton", "chaparral-2d-67"], // 29 Mar
  ["willow_springs", "mx5-cup"], // 5 Apr
  ["norisring", "porsche-934-rsr"], // 12 Apr
  ["monaco", "mclaren-mp4-13"], // 19 Apr: won here in 1998
  ["barbagallo", "nissan-r32-jtcc"], // 26 Apr: won here in 1991
  ["sachsenring", "bmw-m1-procar"], // 3 May: the Sachsenring Classic, 7-9 May
  ["istanbul_park", "f1-2007"], // 10 May
  ["road_america", "porsche-934-rsr"], // 17 May: the vintage race weekend, 20-23 May
  ["monaco", "bmw-m1-procar"], // 24 May: raced here before the grands prix of 1979 and 1980
  ["hokkaido", "nissan-gtr-gt1"], // 31 May
  ["watkins_glen", "chaparral-2d-67"], // 7 Jun: the historic race weekend, 10-13 Jun
  ["oschersleben", "vw-scirocco-gtx"], // 14 Jun
  ["road_america", "mx5-cup"], // 21 Jun: the MX-5 Cup's round, 24-27 Jun
  ["le_mans_82", "porsche-934-rsr"], // 28 Jun: the Le Mans Classic, 1-4 Jul; won its class here in 1977
  ["okayama", "nissan-r33-jgtc"], // 5 Jul
  ["road_america", "chaparral-2d"], // 12 Jul: the vintage weekend, 15-18 Jul
  ["spielberg", "bmw-m1-procar"], // 19 Jul: won here in 1979 and 1980, on the old course
  ["okayama", "mx5-cup"], // 26 Jul
  ["watkins_glen_short", "liana"], // 2 Aug
  ["okayama", "nissan-r32-jtcc"], // 9 Aug: won here in August 1993
  ["norisring", "bmw-m1-procar"], // 16 Aug: won here in 1980
  ["istanbul_park", "f1-2007"], // 23 Aug: the grand prix of August 2007
  ["hokkaido", "nissan-gtr-gt1"], // 30 Aug
  ["spielberg", "mclaren-mp4-13"], // 6 Sep: the Red Bull Ring Classics, 11-12 Sep
  ["vir", "mx5-cup"], // 13 Sep
  ["road_america", "porsche-934-rsr"], // 20 Sep: the vintage weekend, 24-26 Sep
  ["barbagallo", "nissan-r32-jtcc"], // 27 Sep
  ["bridgehampton", "chaparral-2d"], // 4 Oct
  ["grobnik", "vw-scirocco-gtx"], // 11 Oct
  ["sachsenring", "nissan-gtr-gt1"], // 18 Oct
  ["monaco", "f1-2007"], // 25 Oct
  ["daytona", "porsche-934-rsr"], // 1 Nov: the classic 24 hours, 3-8 Nov
  ["hokkaido", "nissan-r33-jgtc"], // 8 Nov
  ["watkins_glen", "chaparral-2d-67"], // 15 Nov
  ["okayama", "mx5-cup"], // 22 Nov: the one-make series' race here, 28 Nov
  ["sebring", "porsche-934-rsr"], // 29 Nov
  ["oschersleben", "vw-scirocco-gtx"], // 6 Dec
  ["spielberg", "bmw-m1-procar"], // 13 Dec
  ["vir_north", "liana"], // 20 Dec
  ["riverside", "chaparral-2d"], // 27 Dec
];

export const STAGE_TRIALS: readonly SideTrialEntry[] = [
  ["nordschleife", "lc-gt3"], // 4 Jan
  ["sachsenring_short", "cat04"], // 11 Jan
  ["goodwood", "porsche-934-rsr"], // 18 Jan
  ["hokkaido_east", "porsche-911-rsr"], // 25 Jan
  ["vir_patriot_reverse", "legends-car"], // 1 Feb
  ["borgloh", "cat04"], // 8 Feb
  ["daytona_oval", "copa-montana"], // 15 Feb: the Daytona 500, 21 Feb
  ["nordschleife", "vw-scirocco-gtx"], // 22 Feb
  ["okayama_piper", "fr35-2014"], // 1 Mar
  ["goodwood", "f1-2007"], // 8 Mar
  ["nordschleife", "bmw-m4-gt3"], // 15 Mar: the Nordschleife's endurance series opens, 20 Mar
  ["speedvegas", "lc26"], // 22 Mar
  ["borgloh", "lc-gt3"], // 29 Mar
  ["korea_short", "ligier-jsp4"], // 5 Apr
  ["goodwood", "nissan-r32-jtcc"], // 12 Apr
  ["hokkaido_west", "fr35-2014"], // 19 Apr
  ["nordschleife", "porsche-911-rsr"], // 26 Apr
  ["borgloh", "vw-scirocco-gtx"], // 3 May
  ["okayama_piper", "ferrari-488-gte"], // 10 May
  ["speedvegas", "aston-vantage-gte"], // 17 May
  ["nordschleife", "bmw-m6-gt3"], // 24 May: the 24 hours, 27-30 May; won them in 2020
  ["goodwood", "zonda-c12r"], // 31 May
  ["okayama_drift", "mx5-gt4"], // 7 Jun
  ["nordschleife", "porsche-934-rsr"], // 14 Jun: the Nürburgring is 100 years old, 18 Jun
  ["spielberg_south", "bmw-m4-gt3"], // 21 Jun
  ["hokkaido_west", "mx5-cup"], // 28 Jun
  ["vir_patriot", "mx5-gt4"], // 5 Jul
  ["goodwood", "mclaren-mp4-13"], // 12 Jul: the Festival of Speed, 15-18 Jul; set the hill's record in 1999
  ["sachsenring_short", "legends-car"], // 19 Jul
  ["speedvegas", "lc25"], // 26 Jul
  ["borgloh", "fr35-2014"], // 2 Aug: the hill climb, 6-8 Aug
  ["nordschleife", "bmw-m1-procar"], // 9 Aug: the Oldtimer Grand Prix, 13-15 Aug
  ["riverside_short", "audi-r8-hit"], // 16 Aug
  ["daytona_oval", "copa-montana"], // 23 Aug: the night race, 28 Aug
  ["vir_patriot", "lc-gt3"], // 30 Aug
  ["goodwood", "lc25"], // 6 Sep
  ["nordschleife", "chaparral-2d"], // 13 Sep: the historic 1000 km, 17-19 Sep; won them in 1966
  ["hokkaido_east", "euronascar"], // 20 Sep
  ["borgloh", "bmw-m1-procar"], // 27 Sep
  ["nordschleife", "amg-gt3"], // 4 Oct: the endurance series ends, 9 Oct
  ["spielberg_inner", "legends-car"], // 11 Oct
  ["vir_south", "cat04"], // 18 Oct
  ["goodwood", "aston-vantage-gte"], // 25 Oct
  ["okayama_drift", "nissan-r32-jtcc"], // 1 Nov
  ["borgloh", "mx5-cup"], // 8 Nov
  ["speedvegas", "zonda-c12r"], // 15 Nov: the grand prix is in town, 18-20 Nov
  ["nordschleife", "lc-lmdh"], // 22 Nov
  ["vir_patriot_reverse", "mtr-496r"], // 29 Nov
  ["goodwood", "nissan-gtr-gt1"], // 6 Dec
  ["sachsenring_short", "mx5-cup"], // 13 Dec
  ["nordschleife", "fr35-2014"], // 20 Dec
  ["speedvegas", "cat04"], // 27 Dec
];
