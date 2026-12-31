import type { CarClassId, CarId } from "@/lib/cars/car-registry";

/**
 * What /cars says under each class heading, in place of the menus' short line. Each sentence names or counts the
 * class's cars, so it comes with their ids: scripts/verify/verify-seo-copy.ts fails when a class's cars change and its
 * sentence doesn't, and a build that lists other cars shows the menus' line instead (`classSentence`).
 */
export const CLASS_SENTENCES: Record<CarClassId, { cars: readonly CarId[]; text: string }> = {
  f1: {
    cars: ["lc26", "lc25", "fr35-2014", "f1-2007", "mclaren-mp4-13"],
    text: "Five single-seaters, from the 1998 McLaren MP4-13 to the LC26 with active aero.",
  },
  gt3: {
    cars: ["bmw-m4-gt3", "bmw-m6-gt3", "amg-gt3", "lc-gt3", "porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "nissan-gtr-gt1", "mx5-gt4", "mx5-cup"],
    text: "Ten cars: GT3s from BMW and Mercedes-AMG and the LC-GT3, GTEs from Porsche, Ferrari and Aston Martin, the GT1 Nissan GT-R and two Mazda MX-5s.",
  },
  hypercar: {
    cars: ["lc-lmdh", "vanwall-680", "audi-r8-hit"],
    text: "The LC-LMDH, the Vanwall Vandervell 680 and an Audi R8 hypercar.",
  },
  proto: {
    cars: ["oreca-07", "ligier-jsp4", "mtr-496r", "zonda-c12r"],
    text: "The Oreca 07, Ligier JS P4, MTRacing 496R and Pagani Zonda C12R.",
  },
  stock: {
    cars: ["euronascar", "copa-montana", "legends-car"],
    text: "A Euro NASCAR, a Chevrolet Copa Montana and a Legends car, all rear-wheel drive.",
  },
  classic: {
    cars: ["chaparral-2d", "chaparral-2d-67", "porsche-934-rsr", "bmw-m1-procar", "nissan-r32-jtcc", "nissan-r33-jgtc"],
    text: "Six race cars from 1966 to 1998: two Chaparrals, a Porsche 934, a BMW M1 Procar and two Skyline GT-Rs.",
  },
  road: {
    cars: ["liana", "vw-scirocco-gtx"],
    text: "A Suzuki Liana 1.6 and a VW Scirocco GTX 16V on street tyres.",
  },
  fs: {
    cars: ["cat04"],
    text: "The CAT04, a student-built car with a motorcycle engine.",
  },
};

/** The class's sentence, or null when `listed` (the class's cars in this build) isn't the cars it is about */
export function classSentence(id: CarClassId, listed: readonly { id: CarId }[]): string | null {
  const { cars, text } = CLASS_SENTENCES[id];
  const same = listed.length === cars.length && listed.every((c) => cars.includes(c.id));
  return same ? text : null;
}
