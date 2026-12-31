/**
 * Race A, B and C from Monday 4 January 2027, 52 weeks, written by scripts/online/plan-race-year.ts: the real race
 * weekends (scripts/online/race-weekends-2027.ts) in the nearest car, every other day from all the pairs that race. A
 * circuit and a car each ("monaco lc26", series-pairs.ts); after a bar the pair that races while the circuit isn't in
 * the game or is on hold. Never edit a week that has begun.
 *
 * Plain data, no imports: only the Worker and the checks read it (series-rotation.ts).
 */
export interface RaceWeek {
  /** Monday to Sunday */
  a: readonly string[];
  b: readonly string[];
  /** The whole week */
  c: string;
}

export const RACE_YEAR_2027: readonly RaceWeek[] = [
  // 4 Jan
  {
    a: ["vir_north mx5-cup", "willow_springs nissan-gtr-gt1", "las_vegas lc25", "grobnik lc26", "riverside bmw-m4-gt3", "spielberg oreca-07", "chang f1-2007"],
    b: ["sebring audi-r8-hit", "jeddah f1-2007", "norisring amg-gt3", "barbagallo ligier-jsp4", "watkins_glen_short euronascar", "monaco zonda-c12r", "lusail lc-lmdh"],
    c: "istanbul_park ferrari-488-gte",
  },
  // 11 Jan
  {
    a: ["rwanda_official vanwall-680", "istanbul_park lc-lmdh", "hokkaido_west mx5-cup", "watkins_glen porsche-934-rsr", "okayama_piper nissan-r32-jtcc", "bridgehampton bmw-m6-gt3", "norisring lc-gt3"],
    b: ["grobnik ferrari-488-gte", "okayama nissan-r33-jgtc", "las_vegas f1-2007", "road_america audi-r8-hit", "rwanda_official_short lc-gt3", "barbagallo nissan-gtr-gt1", "yas_marina_gp amg-gt3"],
    c: "valencia mtr-496r",
  },
  // 18 Jan. The Roar Before the 24 and the MX-5 Cup at Daytona
  {
    a: ["grobnik nissan-r33-jgtc", "yas_marina_gp lc26", "road_america porsche-911-rsr", "riverside_nascar chaparral-2d", "sachsenring nissan-gtr-gt1", "daytona mx5-cup", "willow_springs aston-vantage-gte"],
    b: ["chang mx5-gt4", "korea_short ligier-jsp4", "mugello lc25", "qiddiya lc26", "watkins_glen porsche-911-rsr", "rwanda_official vanwall-680", "daytona oreca-07"],
    c: "vir_grand_west bmw-m6-gt3",
  },
  // 25 Jan. IMSA: the Rolex 24 at Daytona
  {
    a: ["istanbul_park f1-2007", "oschersleben lc25", "spielberg bmw-m6-gt3", "watkins_glen_short copa-montana", "korea_short ligier-jsp4", "road_america_moto lc-lmdh", "speedvegas zonda-c12r"],
    b: ["valencia mtr-496r", "vir_north mx5-cup", "okayama ferrari-488-gte", "willow_springs nissan-gtr-gt1", "jeddah lc25", "yas_marina_gp lc26", "oschersleben aston-vantage-gte"],
    c: "daytona amg-gt3",
  },
  // 1 Feb
  {
    a: ["grobnik ferrari-488-gte", "madring lc26", "jeddah mtr-496r", "riverside_short vw-scirocco-gtx", "yas_marina_gp amg-gt3", "barbagallo nissan-gtr-gt1", "watkins_glen porsche-911-rsr"],
    b: ["sachsenring amg-gt3", "las_vegas zonda-c12r", "hokkaido_west mx5-cup", "vir_grand_west bmw-m6-gt3", "sebring vanwall-680", "rwanda_official_short lc26", "istanbul_park lc-lmdh"],
    c: "oschersleben aston-vantage-gte",
  },
  // 8 Feb
  {
    a: ["bridgehampton aston-vantage-gte", "sebring audi-r8-hit", "spielberg_south chaparral-2d-67", "sachsenring_short cat04", "monaco f1-2007", "lusail lc-lmdh", "vir_grand_east amg-gt3"],
    b: ["watkins_glen_short mx5-gt4", "willow_springs aston-vantage-gte", "jeddah mtr-496r", "las_vegas lc25", "madring amg-gt3", "mugello ferrari-488-gte", "sachsenring bmw-m6-gt3"],
    c: "qiddiya lc26",
  },
  // 15 Feb. NASCAR: the Daytona 500
  {
    a: ["chang mx5-gt4", "norisring bmw-m1-procar", "spielberg_south mclaren-mp4-13", "barbagallo ligier-jsp4", "jeddah lc25", "daytona_oval copa-montana", "rwanda_official lc26"],
    b: ["hokkaido nissan-r33-jgtc", "willow_springs lc26", "rwanda_official_short bmw-m4-gt3", "sebring audi-r8-hit", "monaco zonda-c12r", "norisring lc-gt3", "daytona_oval copa-montana"],
    c: "watkins_glen porsche-911-rsr",
  },
  // 22 Feb. Porsche Sprint Challenge: Sebring
  {
    a: ["sachsenring_short legends-car", "las_vegas f1-2007", "watkins_glen_short mx5-gt4", "okayama ferrari-488-gte", "bridgehampton bmw-m4-gt3", "monaco zonda-c12r", "oschersleben aston-vantage-gte"],
    b: ["madring lc26", "lusail lc-lmdh", "spielberg amg-gt3", "barbagallo ligier-jsp4", "road_america audi-r8-hit", "grobnik ferrari-488-gte", "sebring porsche-911-rsr"],
    c: "valencia lc25",
  },
  // 1 Mar
  {
    a: ["daytona oreca-07", "hokkaido nissan-r33-jgtc", "riverside nissan-gtr-gt1", "vir_patriot_reverse mtr-496r", "road_america audi-r8-hit", "watkins_glen bmw-m4-gt3", "mugello ferrari-488-gte"],
    b: ["watkins_glen_short euronascar", "jeddah f1-2007", "mugello lc25", "oschersleben amg-gt3", "korea_short ligier-jsp4", "barbagallo nissan-gtr-gt1", "las_vegas zonda-c12r"],
    c: "rwanda_official lc26",
  },
  // 8 Mar
  {
    a: ["korea f1-2007", "sachsenring bmw-m6-gt3", "sebring vanwall-680", "willow_springs lc26", "okayama_piper mx5-gt4", "valencia lc25", "watkins_glen oreca-07"],
    b: ["okayama nissan-r33-jgtc", "qiddiya lc26", "chang mx5-gt4", "daytona oreca-07", "watkins_glen_short copa-montana", "rwanda_official_short lc-gt3", "willow_springs nissan-gtr-gt1"],
    c: "vir amg-gt3",
  },
  // 15 Mar. IMSA: the 12 Hours of Sebring; F1: the Saudi Arabian Grand Prix
  {
    a: ["mugello amg-gt3", "las_vegas zonda-c12r", "daytona lc-lmdh", "vir_south liana", "road_america ligier-jsp4", "jeddah lc26", "rwanda_official_short lc-gt3"],
    b: ["vir_north mx5-cup", "yas_marina_gp amg-gt3", "oschersleben aston-vantage-gte", "valencia mtr-496r", "okayama ferrari-488-gte", "istanbul_park lc-lmdh", "jeddah lc26"],
    c: "sebring porsche-911-rsr",
  },
  // 22 Mar. WEC: the Qatar 1812 km
  {
    a: ["mugello lc25", "istanbul_park ferrari-488-gte", "okayama nissan-r33-jgtc", "road_america bmw-m4-gt3", "sebring porsche-911-rsr", "jeddah f1-2007", "spielberg oreca-07"],
    b: ["las_vegas f1-2007", "watkins_glen porsche-911-rsr", "sebring vanwall-680", "hokkaido_west mx5-cup", "norisring amg-gt3", "mugello ferrari-488-gte", "rwanda_official_short lc26"],
    c: "lusail lc-lmdh",
  },
  // 29 Mar. SUPER GT: Okayama
  {
    a: ["vir_north nissan-r32-jtcc", "qiddiya lc26", "valencia mtr-496r", "madring amg-gt3", "spielberg_south fr35-2014", "rwanda_official vanwall-680", "willow_springs nissan-gtr-gt1"],
    b: ["jeddah mtr-496r", "watkins_glen_short mx5-gt4", "las_vegas lc25", "vir_grand_west bmw-m6-gt3", "willow_springs aston-vantage-gte", "sachsenring amg-gt3", "yas_marina_gp lc26"],
    c: "okayama nissan-r33-jgtc",
  },
  // 5 Apr
  {
    a: ["barbagallo copa-montana", "vir amg-gt3", "hokkaido_east nissan-r32-jtcc", "chang f1-2007", "watkins_glen_short euronascar", "riverside lc26", "las_vegas lc25"],
    b: ["hokkaido nissan-r33-jgtc", "jeddah lc25", "rwanda_official_short bmw-m4-gt3", "monaco lc26", "norisring lc-gt3", "sebring audi-r8-hit", "madring amg-gt3"],
    c: "road_america porsche-911-rsr",
  },
  // 12 Apr
  {
    a: ["bridgehampton bmw-m6-gt3", "daytona bmw-m4-gt3", "grobnik nissan-r33-jgtc", "rwanda_official_short lc26", "korea_short ligier-jsp4", "sachsenring nissan-gtr-gt1", "okayama bmw-m4-gt3"],
    b: ["rwanda_official vanwall-680", "willow_springs lc26", "sachsenring bmw-m6-gt3", "sebring porsche-911-rsr", "monaco zonda-c12r", "mugello lc25", "barbagallo nissan-gtr-gt1"],
    c: "istanbul_park lc-lmdh",
  },
  // 19 Apr. DTM: the Red Bull Ring
  {
    a: ["istanbul_park lc-lmdh", "watkins_glen_short copa-montana", "daytona mx5-cup", "riverside_nascar chaparral-2d", "willow_springs aston-vantage-gte", "spielberg amg-gt3", "road_america porsche-911-rsr"],
    b: ["lusail lc26", "grobnik ferrari-488-gte", "jeddah f1-2007", "daytona oreca-07", "madring lc26", "las_vegas zonda-c12r", "spielberg amg-gt3"],
    c: "valencia mtr-496r",
  },
  // 26 Apr. GT World Challenge Asia: Buriram; Ferrari Challenge: Mugello
  {
    a: ["las_vegas lc26", "monaco f1-2007", "jeddah mtr-496r", "speedvegas zonda-c12r", "riverside_short vw-scirocco-gtx", "mugello ferrari-488-gte | grobnik ferrari-488-gte", "spielberg bmw-m6-gt3"],
    b: ["watkins_glen_short euronascar", "barbagallo ligier-jsp4", "vir_north mx5-cup", "road_america audi-r8-hit", "lusail lc-lmdh", "qiddiya lc26", "mugello ferrari-488-gte | grobnik ferrari-488-gte"],
    c: "chang bmw-m4-gt3",
  },
  // 3 May. DTM: Oschersleben
  {
    a: ["norisring bmw-m1-procar", "hokkaido_west mx5-cup", "sebring audi-r8-hit", "yas_marina_gp lc26", "sachsenring_short cat04", "oschersleben amg-gt3", "barbagallo nissan-gtr-gt1"],
    b: ["chang mx5-gt4", "rwanda_official_short lc-gt3", "willow_springs nissan-gtr-gt1", "korea_short ligier-jsp4", "las_vegas f1-2007", "watkins_glen porsche-911-rsr", "oschersleben amg-gt3"],
    c: "daytona lc-lmdh",
  },
  // 10 May
  {
    a: ["jeddah lc25", "istanbul_park f1-2007", "norisring lc-gt3", "chang bmw-m4-gt3", "okayama ferrari-488-gte", "monaco zonda-c12r", "watkins_glen porsche-911-rsr"],
    b: ["valencia mtr-496r", "hokkaido_west mx5-cup", "mugello ferrari-488-gte", "rwanda_official_short lc26", "sebring vanwall-680", "willow_springs aston-vantage-gte", "yas_marina_gp amg-gt3"],
    c: "vir_grand_west bmw-m6-gt3",
  },
  // 17 May. GT World Challenge America: Watkins Glen; Superrace: Yeongam
  {
    a: ["lusail lc-lmdh", "sachsenring_short legends-car", "rwanda_official lc26", "oschersleben aston-vantage-gte", "barbagallo ligier-jsp4", "korea_national copa-montana", "riverside nissan-gtr-gt1"],
    b: ["las_vegas lc25", "istanbul_park lc-lmdh", "vir_grand_west bmw-m6-gt3", "hokkaido nissan-r33-jgtc", "jeddah mtr-496r", "sebring porsche-911-rsr", "korea_national copa-montana"],
    c: "watkins_glen bmw-m4-gt3",
  },
  // 24 May. Roadster Party Race: Okayama
  {
    a: ["road_america audi-r8-hit", "vir_patriot_reverse mtr-496r", "daytona amg-gt3", "hokkaido nissan-r33-jgtc", "valencia lc25", "sachsenring bmw-m6-gt3", "norisring amg-gt3"],
    b: ["sachsenring amg-gt3", "willow_springs lc26", "rwanda_official vanwall-680", "watkins_glen_short mx5-gt4", "oschersleben aston-vantage-gte", "jeddah lc25", "okayama mx5-cup"],
    c: "istanbul_park ferrari-488-gte",
  },
  // 31 May. F1: the Monaco Grand Prix
  {
    a: ["watkins_glen porsche-934-rsr", "korea amg-gt3", "chang mx5-gt4", "daytona lc-lmdh", "vir_south liana", "monaco lc26", "las_vegas f1-2007"],
    b: ["yas_marina_gp lc26", "okayama nissan-r33-jgtc", "watkins_glen_short copa-montana", "madring amg-gt3", "grobnik ferrari-488-gte", "sachsenring bmw-m6-gt3", "monaco lc26"],
    c: "oschersleben aston-vantage-gte",
  },
  // 7 Jun. WEC: the 24 Hours of Le Mans; SCCA: the June Sprints at Road America; Porsche Sprint Challenge: VIR
  {
    a: ["mugello lc25", "spielberg_south chaparral-2d-67", "rwanda_official_short lc-gt3", "watkins_glen oreca-07", "istanbul_park ferrari-488-gte", "spielberg amg-gt3", "lusail lc26"],
    b: ["rwanda_official_short bmw-m4-gt3", "okayama ferrari-488-gte", "las_vegas zonda-c12r", "sebring audi-r8-hit", "madring lc26", "vir porsche-911-rsr", "road_america mx5-cup"],
    c: "le_mans_82 lc-lmdh",
  },
  // 14 Jun
  {
    a: ["rwanda_official_short bmw-m4-gt3", "okayama_piper mx5-gt4", "las_vegas zonda-c12r", "road_america ligier-jsp4", "sebring vanwall-680", "mugello ferrari-488-gte", "bridgehampton aston-vantage-gte"],
    b: ["barbagallo ligier-jsp4", "mugello lc25", "daytona oreca-07", "lusail lc-lmdh", "monaco zonda-c12r", "oschersleben amg-gt3", "rwanda_official_short lc-gt3"],
    c: "qiddiya lc26",
  },
  // 21 Jun. IMSA: the Six Hours of the Glen; MX-5 Cup: Road America
  {
    a: ["hokkaido_east nissan-r32-jtcc", "spielberg_south mclaren-mp4-13", "madring lc26", "road_america bmw-m4-gt3", "jeddah f1-2007", "oschersleben lc25", "sebring porsche-911-rsr"],
    b: ["lusail lc26", "willow_springs nissan-gtr-gt1", "korea_national copa-montana", "valencia mtr-496r", "sebring vanwall-680", "mugello ferrari-488-gte", "road_america mx5-cup"],
    c: "watkins_glen oreca-07",
  },
  // 28 Jun. DTM: the Norisring
  {
    a: ["okayama nissan-r33-jgtc", "daytona oreca-07", "grobnik ferrari-488-gte", "road_america_moto lc-lmdh", "qiddiya lc26", "norisring amg-gt3", "rwanda_official vanwall-680"],
    b: ["watkins_glen_short euronascar", "rwanda_official_short lc26", "willow_springs aston-vantage-gte", "chang mx5-gt4", "korea_short ligier-jsp4", "las_vegas f1-2007", "norisring lc-gt3"],
    c: "valencia lc25",
  },
  // 5 Jul. F1: the Austrian Grand Prix; WEC: the 6 Hours of São Paulo
  {
    a: ["vir_north nissan-r32-jtcc", "korea f1-2007", "watkins_glen_short mx5-gt4", "daytona bmw-m4-gt3", "valencia mtr-496r", "spielberg lc26", "sachsenring amg-gt3"],
    b: ["hokkaido_west mx5-cup", "barbagallo nissan-gtr-gt1", "jeddah mtr-496r", "vir_grand_west bmw-m6-gt3", "yas_marina_gp amg-gt3", "oschersleben aston-vantage-gte", "spielberg lc26"],
    c: "interlagos lc-lmdh | istanbul_park lc-lmdh",
  },
  // 12 Jul
  {
    a: ["vir_north mx5-cup", "okayama_piper nissan-r32-jtcc", "spielberg_south fr35-2014", "watkins_glen bmw-m4-gt3", "willow_springs aston-vantage-gte", "speedvegas zonda-c12r", "sachsenring nissan-gtr-gt1"],
    b: ["watkins_glen porsche-911-rsr", "istanbul_park lc-lmdh", "hokkaido nissan-r33-jgtc", "road_america audi-r8-hit", "jeddah f1-2007", "norisring amg-gt3", "las_vegas lc25"],
    c: "rwanda_official lc26",
  },
  // 19 Jul. Italian GT Endurance: Mugello
  {
    a: ["korea_short ligier-jsp4", "jeddah mtr-496r", "istanbul_park lc26", "monaco f1-2007", "grobnik nissan-r33-jgtc", "sebring audi-r8-hit", "norisring lc-gt3"],
    b: ["monaco lc26", "rwanda_official vanwall-680", "sebring porsche-911-rsr", "vir_north mx5-cup", "watkins_glen_short copa-montana", "jeddah lc25", "yas_marina_gp lc26"],
    c: "mugello amg-gt3 | okayama bmw-m4-gt3",
  },
  // 26 Jul
  {
    a: ["road_america porsche-911-rsr", "riverside lc26", "vir amg-gt3", "spielberg oreca-07", "bridgehampton bmw-m6-gt3", "grobnik lc26", "istanbul_park f1-2007"],
    b: ["spielberg amg-gt3", "okayama nissan-r33-jgtc", "watkins_glen_short mx5-gt4", "qiddiya lc26", "korea_national copa-montana", "rwanda_official_short bmw-m4-gt3", "okayama ferrari-488-gte"],
    c: "lusail lc-lmdh",
  },
  // 2 Aug. IMSA: Road America; Supercars: Perth
  {
    a: ["willow_springs nissan-gtr-gt1", "riverside bmw-m4-gt3", "sachsenring_short legends-car", "rwanda_official_short lc26", "daytona mx5-cup", "barbagallo copa-montana", "okayama bmw-m4-gt3"],
    b: ["madring lc26", "daytona oreca-07", "norisring lc-gt3", "oschersleben amg-gt3", "lusail lc26", "monaco zonda-c12r", "barbagallo copa-montana"],
    c: "road_america porsche-911-rsr",
  },
  // 9 Aug
  {
    a: ["vir porsche-911-rsr", "jeddah lc26", "oschersleben aston-vantage-gte", "road_america audi-r8-hit", "chang bmw-m4-gt3", "sachsenring bmw-m6-gt3", "las_vegas f1-2007"],
    b: ["mugello lc25", "sachsenring amg-gt3", "willow_springs lc26", "watkins_glen_short euronascar", "rwanda_official_short lc-gt3", "grobnik ferrari-488-gte", "madring amg-gt3"],
    c: "okayama nissan-r33-jgtc",
  },
  // 16 Aug. IMSA: VIR
  {
    a: ["monaco lc26", "hokkaido nissan-r33-jgtc", "okayama mx5-cup", "mugello lc25", "watkins_glen porsche-911-rsr", "istanbul_park lc-lmdh", "barbagallo nissan-gtr-gt1"],
    b: ["korea_short ligier-jsp4", "valencia mtr-496r", "las_vegas zonda-c12r", "sebring audi-r8-hit", "willow_springs nissan-gtr-gt1", "rwanda_official_short lc26", "mugello ferrari-488-gte"],
    c: "vir amg-gt3",
  },
  // 23 Aug. NASCAR: the Daytona night race; GT World Challenge America: Road America
  {
    a: ["oschersleben amg-gt3", "willow_springs lc26", "riverside_short vw-scirocco-gtx", "norisring bmw-m1-procar", "daytona_oval copa-montana", "valencia lc25", "las_vegas zonda-c12r"],
    b: ["vir_grand_west bmw-m6-gt3", "hokkaido_west mx5-cup", "oschersleben aston-vantage-gte", "lusail lc-lmdh", "monaco lc26", "daytona_oval copa-montana", "road_america bmw-m4-gt3"],
    c: "watkins_glen porsche-911-rsr",
  },
  // 30 Aug. Superrace: Yeongam, the second time
  {
    a: ["sachsenring_short cat04", "spielberg amg-gt3", "watkins_glen porsche-934-rsr", "chang mx5-gt4", "riverside nissan-gtr-gt1", "korea_national copa-montana", "yas_marina_gp amg-gt3"],
    b: ["watkins_glen porsche-911-rsr", "barbagallo ligier-jsp4", "jeddah mtr-496r", "sebring vanwall-680", "hokkaido nissan-r33-jgtc", "willow_springs aston-vantage-gte", "korea_national copa-montana"],
    c: "istanbul_park lc-lmdh",
  },
  // 6 Sep. F1: the Spanish Grand Prix in Madrid
  {
    a: ["hokkaido_east nissan-r32-jtcc", "barbagallo ligier-jsp4", "jeddah lc25", "rwanda_official_short lc-gt3", "vir_patriot_reverse mtr-496r", "madring lc26 | rwanda_official lc26", "spielberg bmw-m6-gt3"],
    b: ["las_vegas lc25", "watkins_glen_short mx5-gt4", "barbagallo nissan-gtr-gt1", "jeddah f1-2007", "rwanda_official vanwall-680", "road_america audi-r8-hit", "madring lc26 | rwanda_official lc26"],
    c: "daytona amg-gt3",
  },
  // 13 Sep. NASCAR: Watkins Glen
  {
    a: ["istanbul_park ferrari-488-gte", "lusail lc-lmdh", "korea amg-gt3", "las_vegas lc25", "daytona oreca-07", "watkins_glen_short euronascar", "norisring amg-gt3"],
    b: ["spielberg amg-gt3", "okayama ferrari-488-gte", "istanbul_park lc-lmdh", "vir_north mx5-cup", "las_vegas f1-2007", "yas_marina_gp lc26", "watkins_glen_short copa-montana"],
    c: "sebring porsche-911-rsr",
  },
  // 20 Sep. DTM: the Sachsenring
  {
    a: ["spielberg lc26", "riverside_nascar chaparral-2d", "okayama_piper mx5-gt4", "bridgehampton aston-vantage-gte", "korea f1-2007", "sachsenring amg-gt3", "monaco zonda-c12r"],
    b: ["chang mx5-gt4", "oschersleben amg-gt3", "norisring lc-gt3", "jeddah lc25", "okayama nissan-r33-jgtc", "sebring porsche-911-rsr", "sachsenring bmw-m6-gt3"],
    c: "valencia mtr-496r",
  },
  // 27 Sep. F1: the Turkish Grand Prix
  {
    a: ["daytona lc-lmdh", "vir_north mx5-cup", "okayama_piper nissan-r32-jtcc", "sebring vanwall-680", "watkins_glen oreca-07", "istanbul_park lc26", "jeddah f1-2007"],
    b: ["lusail lc26", "daytona oreca-07", "rwanda_official_short lc-gt3", "qiddiya lc26", "las_vegas zonda-c12r", "willow_springs nissan-gtr-gt1", "istanbul_park lc26"],
    c: "chang bmw-m4-gt3",
  },
  // 4 Oct. Supercars: the Bathurst 1000
  {
    a: ["spielberg_south chaparral-2d-67", "valencia mtr-496r", "vir_grand_east amg-gt3", "okayama nissan-r33-jgtc", "sebring porsche-911-rsr", "road_america_moto lc-lmdh", "rwanda_official_short bmw-m4-gt3"],
    b: ["madring amg-gt3", "mugello ferrari-488-gte", "sebring audi-r8-hit", "hokkaido_west mx5-cup", "norisring amg-gt3", "monaco lc26", "vir_grand_west bmw-m6-gt3"],
    c: "bathurst copa-montana | oschersleben aston-vantage-gte",
  },
  // 11 Oct
  {
    a: ["yas_marina_gp lc26", "watkins_glen_short mx5-gt4", "spielberg_south fr35-2014", "vir_south liana", "madring amg-gt3", "okayama ferrari-488-gte", "chang f1-2007"],
    b: ["korea_national copa-montana", "willow_springs lc26", "yas_marina_gp amg-gt3", "watkins_glen porsche-911-rsr", "barbagallo ligier-jsp4", "sebring vanwall-680", "madring lc26"],
    c: "daytona lc-lmdh",
  },
  // 18 Oct
  {
    a: ["hokkaido_west mx5-cup", "road_america ligier-jsp4", "bridgehampton bmw-m4-gt3", "spielberg_south mclaren-mp4-13", "vir_north nissan-r32-jtcc", "rwanda_official_short lc26", "oschersleben lc25"],
    b: ["rwanda_official_short bmw-m4-gt3", "hokkaido nissan-r33-jgtc", "jeddah mtr-496r", "oschersleben aston-vantage-gte", "mugello lc25", "monaco zonda-c12r", "sachsenring amg-gt3"],
    c: "watkins_glen oreca-07",
  },
  // 25 Oct. Italian GT Sprint: the finale at Mugello; Super Taikyu: Okayama
  {
    a: ["grobnik ferrari-488-gte", "sachsenring nissan-gtr-gt1", "vir porsche-911-rsr", "daytona_oval copa-montana", "jeddah lc26", "mugello ferrari-488-gte | grobnik ferrari-488-gte", "norisring lc-gt3"],
    b: ["watkins_glen_short copa-montana", "korea_short ligier-jsp4", "barbagallo nissan-gtr-gt1", "road_america audi-r8-hit", "valencia mtr-496r", "rwanda_official_short lc26", "mugello ferrari-488-gte | grobnik ferrari-488-gte"],
    c: "okayama bmw-m4-gt3",
  },
  // 1 Nov. F1: the São Paulo Grand Prix
  {
    a: ["daytona amg-gt3", "barbagallo copa-montana", "las_vegas f1-2007", "hokkaido nissan-r33-jgtc", "mugello amg-gt3", "interlagos lc26 | grobnik lc26", "rwanda_official vanwall-680"],
    b: ["willow_springs aston-vantage-gte", "watkins_glen_short euronascar", "oschersleben amg-gt3", "jeddah f1-2007", "istanbul_park lc-lmdh", "sebring porsche-911-rsr", "interlagos lc26 | willow_springs lc26"],
    c: "vir_grand_west bmw-m6-gt3",
  },
  // 8 Nov
  {
    a: ["watkins_glen_short copa-montana", "okayama bmw-m4-gt3", "grobnik lc26", "riverside_short vw-scirocco-gtx", "willow_springs aston-vantage-gte", "mugello lc25", "monaco lc26"],
    b: ["sachsenring bmw-m6-gt3", "chang mx5-gt4", "norisring lc-gt3", "las_vegas lc25", "vir_north mx5-cup", "lusail lc-lmdh", "spielberg amg-gt3"],
    c: "istanbul_park ferrari-488-gte",
  },
  // 15 Nov. F1: the Las Vegas Grand Prix
  {
    a: ["korea_national copa-montana", "vir amg-gt3", "mugello ferrari-488-gte", "watkins_glen_short euronascar", "las_vegas lc26", "barbagallo nissan-gtr-gt1", "monaco f1-2007"],
    b: ["okayama nissan-r33-jgtc", "watkins_glen_short mx5-gt4", "rwanda_official vanwall-680", "grobnik ferrari-488-gte", "jeddah lc25", "las_vegas lc26", "madring amg-gt3"],
    c: "oschersleben aston-vantage-gte",
  },
  // 22 Nov. Roadster Party Race: the Japan Tour at Okayama
  {
    a: ["sachsenring bmw-m6-gt3", "spielberg amg-gt3", "jeddah mtr-496r", "rwanda_official_short lc-gt3", "hokkaido_east nissan-r32-jtcc", "istanbul_park ferrari-488-gte", "sebring audi-r8-hit"],
    b: ["korea_national copa-montana", "okayama ferrari-488-gte", "vir_grand_west bmw-m6-gt3", "las_vegas f1-2007", "norisring amg-gt3", "watkins_glen porsche-911-rsr", "okayama mx5-cup"],
    c: "qiddiya lc26",
  },
  // 29 Nov. F1: the Qatar Grand Prix
  {
    a: ["road_america bmw-m4-gt3", "barbagallo ligier-jsp4", "daytona oreca-07", "speedvegas zonda-c12r", "grobnik nissan-r33-jgtc", "lusail lc26", "norisring amg-gt3"],
    b: ["qiddiya lc26", "hokkaido_west mx5-cup", "willow_springs nissan-gtr-gt1", "yas_marina_gp amg-gt3", "watkins_glen_short copa-montana", "oschersleben aston-vantage-gte", "lusail lc26"],
    c: "valencia lc25",
  },
  // 6 Dec. F1: the Abu Dhabi Grand Prix
  {
    a: ["chang mx5-gt4", "road_america porsche-911-rsr", "istanbul_park f1-2007", "valencia lc25", "riverside bmw-m4-gt3", "yas_marina_gp lc26 | qiddiya lc26", "las_vegas zonda-c12r"],
    b: ["rwanda_official_short lc-gt3", "monaco zonda-c12r", "sachsenring amg-gt3", "jeddah mtr-496r", "daytona oreca-07", "barbagallo nissan-gtr-gt1", "yas_marina_gp lc26 | qiddiya lc26"],
    c: "lusail lc-lmdh",
  },
  // 13 Dec
  {
    a: ["vir_north mx5-cup", "okayama_piper nissan-r32-jtcc", "spielberg lc26", "daytona bmw-m4-gt3", "willow_springs nissan-gtr-gt1", "istanbul_park lc-lmdh", "oschersleben aston-vantage-gte"],
    b: ["sebring vanwall-680", "rwanda_official_short bmw-m4-gt3", "mugello lc25", "sachsenring bmw-m6-gt3", "monaco lc26", "jeddah f1-2007", "las_vegas zonda-c12r"],
    c: "road_america porsche-911-rsr",
  },
  // 20 Dec
  {
    a: ["madring lc26", "yas_marina_gp amg-gt3", "sachsenring_short legends-car", "watkins_glen oreca-07", "qiddiya lc26", "rwanda_official_short bmw-m4-gt3", "monaco zonda-c12r"],
    b: ["watkins_glen_short euronascar", "willow_springs lc26", "road_america audi-r8-hit", "barbagallo ligier-jsp4", "chang mx5-gt4", "yas_marina_gp lc26", "mugello ferrari-488-gte"],
    c: "okayama nissan-r33-jgtc",
  },
  // 27 Dec
  {
    a: ["riverside nissan-gtr-gt1", "bridgehampton bmw-m6-gt3", "korea f1-2007", "sachsenring amg-gt3", "jeddah lc25", "lusail lc-lmdh", "sebring vanwall-680"],
    b: ["istanbul_park lc-lmdh", "norisring lc-gt3", "mugello legends-car", "hokkaido nissan-r33-jgtc", "oschersleben amg-gt3", "las_vegas lc25", "willow_springs aston-vantage-gte"],
    c: "rwanda_official lc26",
  },
];
