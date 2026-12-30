/**
 * The real race weekends of 2027 at the game's circuits, and what the game races for them: Race B on the Sunday
 * (or the race's own day) for a sprint weekend, Race C the whole week for an endurance race or a GT meeting, in the car
 * that is nearest to the ones racing there. The Saturdays under `a` were Race A's until it went to a new pair at every
 * start (race-a-deal.ts, 31 December 2026), and are only in the calendar now. plan-race-year.ts builds the year round
 * them, and verify-race-series.ts holds the calendar to them.
 *
 * Dates as the championships and circuits had published them by 29 December 2026.
 */

/** A circuit and a car, "monaco lc26"; after a bar the pair that races while the circuit isn't in the game yet */
export type PairText = string;

export interface RaceWeekend {
  event: string;
  /** Its first and last day (UTC dates) */
  days: readonly [from: string, to: string];
  a?: Readonly<Record<string, PairText>>;
  b?: Readonly<Record<string, PairText>>;
  c?: PairText;
}

export const RACE_WEEKENDS_2027: readonly RaceWeekend[] = [
  { event: "The Roar Before the 24 and the MX-5 Cup at Daytona", days: ["2027-01-22", "2027-01-24"], a: { "2027-01-23": "daytona mx5-cup" }, b: { "2027-01-24": "daytona oreca-07" } },
  { event: "IMSA: the Rolex 24 at Daytona", days: ["2027-01-28", "2027-01-31"], c: "daytona amg-gt3" },
  { event: "NASCAR: the Daytona 500", days: ["2027-02-18", "2027-02-21"], a: { "2027-02-20": "daytona_oval copa-montana" }, b: { "2027-02-21": "daytona_oval copa-montana" } },
  { event: "Porsche Sprint Challenge: Sebring", days: ["2027-02-26", "2027-02-28"], b: { "2027-02-28": "sebring porsche-911-rsr" } },
  { event: "IMSA: the 12 Hours of Sebring", days: ["2027-03-17", "2027-03-20"], c: "sebring porsche-911-rsr" },
  { event: "F1: the Saudi Arabian Grand Prix", days: ["2027-03-19", "2027-03-21"], a: { "2027-03-20": "jeddah lc26" }, b: { "2027-03-21": "jeddah lc26" } },
  { event: "WEC: the Qatar 1812 km", days: ["2027-03-25", "2027-03-27"], c: "lusail lc-lmdh" },
  { event: "SUPER GT: Okayama", days: ["2027-04-03", "2027-04-04"], c: "okayama nissan-r33-jgtc" },
  { event: "DTM: the Red Bull Ring", days: ["2027-04-23", "2027-04-25"], a: { "2027-04-24": "spielberg amg-gt3" }, b: { "2027-04-25": "spielberg amg-gt3" } },
  { event: "GT World Challenge Asia: Buriram", days: ["2027-05-01", "2027-05-02"], c: "chang bmw-m4-gt3" },
  { event: "Ferrari Challenge: Mugello", days: ["2027-04-29", "2027-05-02"], a: { "2027-05-01": "mugello ferrari-488-gte | grobnik ferrari-488-gte" }, b: { "2027-05-02": "mugello ferrari-488-gte | grobnik ferrari-488-gte" } },
  { event: "DTM: Oschersleben", days: ["2027-05-07", "2027-05-09"], a: { "2027-05-08": "oschersleben amg-gt3" }, b: { "2027-05-09": "oschersleben amg-gt3" } },
  { event: "GT World Challenge America: Watkins Glen", days: ["2027-05-21", "2027-05-23"], c: "watkins_glen bmw-m4-gt3" },
  { event: "Superrace: Yeongam", days: ["2027-05-22", "2027-05-23"], a: { "2027-05-22": "korea_national copa-montana" }, b: { "2027-05-23": "korea_national copa-montana" } },
  { event: "Roadster Party Race: Okayama", days: ["2027-05-30", "2027-05-30"], b: { "2027-05-30": "okayama mx5-cup" } },
  { event: "F1: the Monaco Grand Prix", days: ["2027-06-04", "2027-06-06"], a: { "2027-06-05": "monaco lc26" }, b: { "2027-06-06": "monaco lc26" } },
  { event: "WEC: the 24 Hours of Le Mans", days: ["2027-06-09", "2027-06-13"], c: "le_mans_82 lc-lmdh" },
  { event: "SCCA: the June Sprints at Road America", days: ["2027-06-11", "2027-06-13"], b: { "2027-06-13": "road_america mx5-cup" } },
  { event: "Porsche Sprint Challenge: VIR", days: ["2027-06-11", "2027-06-13"], b: { "2027-06-12": "vir porsche-911-rsr" } },
  { event: "IMSA: the Six Hours of the Glen", days: ["2027-06-24", "2027-06-27"], c: "watkins_glen oreca-07" },
  { event: "MX-5 Cup: Road America", days: ["2027-06-24", "2027-06-27"], b: { "2027-06-27": "road_america mx5-cup" } },
  { event: "DTM: the Norisring", days: ["2027-07-02", "2027-07-04"], a: { "2027-07-03": "norisring amg-gt3" }, b: { "2027-07-04": "norisring lc-gt3" } },
  { event: "F1: the Austrian Grand Prix", days: ["2027-07-09", "2027-07-11"], a: { "2027-07-10": "spielberg lc26" }, b: { "2027-07-11": "spielberg lc26" } },
  { event: "WEC: the 6 Hours of São Paulo", days: ["2027-07-09", "2027-07-11"], c: "interlagos lc-lmdh | istanbul_park lc-lmdh" },
  { event: "Italian GT Endurance: Mugello", days: ["2027-07-23", "2027-07-25"], c: "mugello amg-gt3 | okayama bmw-m4-gt3" },
  { event: "IMSA: Road America", days: ["2027-08-05", "2027-08-08"], c: "road_america porsche-911-rsr" },
  { event: "Supercars: Perth", days: ["2027-08-06", "2027-08-08"], a: { "2027-08-07": "barbagallo copa-montana" }, b: { "2027-08-08": "barbagallo copa-montana" } },
  { event: "IMSA: VIR", days: ["2027-08-20", "2027-08-22"], c: "vir amg-gt3" },
  { event: "NASCAR: the Daytona night race", days: ["2027-08-27", "2027-08-28"], a: { "2027-08-27": "daytona_oval copa-montana" }, b: { "2027-08-28": "daytona_oval copa-montana" } },
  { event: "GT World Challenge America: Road America", days: ["2027-08-27", "2027-08-29"], b: { "2027-08-29": "road_america bmw-m4-gt3" } },
  { event: "Superrace: Yeongam, the second time", days: ["2027-09-04", "2027-09-05"], a: { "2027-09-04": "korea_national copa-montana" }, b: { "2027-09-05": "korea_national copa-montana" } },
  { event: "F1: the Spanish Grand Prix in Madrid", days: ["2027-09-10", "2027-09-12"], a: { "2027-09-11": "madring lc26 | rwanda_official lc26" }, b: { "2027-09-12": "madring lc26 | rwanda_official lc26" } },
  { event: "NASCAR: Watkins Glen", days: ["2027-09-17", "2027-09-19"], a: { "2027-09-18": "watkins_glen_short euronascar" }, b: { "2027-09-19": "watkins_glen_short copa-montana" } },
  { event: "DTM: the Sachsenring", days: ["2027-09-24", "2027-09-26"], a: { "2027-09-25": "sachsenring amg-gt3" }, b: { "2027-09-26": "sachsenring bmw-m6-gt3" } },
  { event: "F1: the Turkish Grand Prix", days: ["2027-10-01", "2027-10-03"], a: { "2027-10-02": "istanbul_park lc26" }, b: { "2027-10-03": "istanbul_park lc26" } },
  { event: "Supercars: the Bathurst 1000", days: ["2027-10-07", "2027-10-10"], c: "bathurst copa-montana | oschersleben aston-vantage-gte" },
  { event: "Italian GT Sprint: the finale at Mugello", days: ["2027-10-29", "2027-10-31"], a: { "2027-10-30": "mugello ferrari-488-gte | grobnik ferrari-488-gte" }, b: { "2027-10-31": "mugello ferrari-488-gte | grobnik ferrari-488-gte" } },
  { event: "Super Taikyu: Okayama", days: ["2027-10-30", "2027-10-31"], c: "okayama bmw-m4-gt3" },
  { event: "F1: the São Paulo Grand Prix", days: ["2027-11-05", "2027-11-07"], a: { "2027-11-06": "interlagos lc26 | grobnik lc26" }, b: { "2027-11-07": "interlagos lc26 | willow_springs lc26" } },
  { event: "F1: the Las Vegas Grand Prix", days: ["2027-11-18", "2027-11-20"], a: { "2027-11-19": "las_vegas lc26" }, b: { "2027-11-20": "las_vegas lc26" } },
  { event: "Roadster Party Race: the Japan Tour at Okayama", days: ["2027-11-28", "2027-11-28"], b: { "2027-11-28": "okayama mx5-cup" } },
  { event: "F1: the Qatar Grand Prix", days: ["2027-12-03", "2027-12-05"], a: { "2027-12-04": "lusail lc26" }, b: { "2027-12-05": "lusail lc26" } },
  { event: "F1: the Abu Dhabi Grand Prix", days: ["2027-12-10", "2027-12-12"], a: { "2027-12-11": "yas_marina_gp lc26 | qiddiya lc26" }, b: { "2027-12-12": "yas_marina_gp lc26 | qiddiya lc26" } },
];
