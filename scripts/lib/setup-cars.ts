/**
 * Every vehicle model's car, as the setup suites build them (verify-setup-sheet.ts, verify-fuel-lap-time.ts): the LC26
 * on its older engine, the others on their own simulation, set up on a flat test track unless given a circuit.
 */
import { DEFAULT_CHASSIS_SETUP, type ChassisSetup } from "../../src/lib/sim/car-setup";
import type { SimulatorCar } from "../../src/lib/sim/simulator-car";
import type { VehicleModelId } from "../../src/types/f1";
import { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { createLc25Sim } from "../../src/lib/sim/f12025-car/Lc25Sim";
import { createAmgGt3Sim } from "../../src/lib/sim/gt3/AmgGt3Sim";
import { createLcGt3Sim } from "../../src/lib/sim/gt3/LcGt3Sim";
import { createBmwM6Gt3Sim } from "../../src/lib/sim/gt3/BmwM6Gt3Sim";
import { createMx5Gt4Sim } from "../../src/lib/sim/gt3/Mx5Gt4Sim";
import { createMx5CupSim } from "../../src/lib/sim/gt3/Mx5CupSim";
import { createAstonVantageGteSim } from "../../src/lib/sim/gt3/AstonVantageGteSim";
import { createPorsche911RsrSim } from "../../src/lib/sim/gt3/Porsche911RsrSim";
import { createFerrari488GteSim } from "../../src/lib/sim/gt3/Ferrari488GteSim";
import { createNissanGtrGt1Sim } from "../../src/lib/sim/gt3/NissanGtrGt1Sim";
import { createSuzukiLianaSim } from "../../src/lib/sim/road/SuzukiLianaSim";
import { createMtr496rSim } from "../../src/lib/sim/proto/Mtr496rSim";
import { createZondaC12rSim } from "../../src/lib/sim/proto/ZondaC12rSim";
import { createLigierJsp4Sim } from "../../src/lib/sim/proto/LigierJsp4Sim";
import { createAudiR8HitSim } from "../../src/lib/sim/proto/AudiR8HitSim";
import { createOreca07Sim } from "../../src/lib/sim/proto/Oreca07Sim";
import { createVanwall680Sim } from "../../src/lib/sim/proto/Vanwall680Sim";
import { createLcLmdhSim } from "../../src/lib/sim/proto/LcLmdhSim";
import { createNissanR33Sim } from "../../src/lib/sim/classic/NissanR33Sim";
import { createNissanR32Sim } from "../../src/lib/sim/classic/NissanR32Sim";
import { createBmwM1ProcarSim } from "../../src/lib/sim/classic/BmwM1ProcarSim";
import { createChaparral2d67Sim, createChaparral2dSim } from "../../src/lib/sim/classic/Chaparral2dSim";
import { createPorsche934RsrSim } from "../../src/lib/sim/classic/Porsche934RsrSim";
import { createCopaMontanaSim } from "../../src/lib/sim/stock/CopaMontanaSim";
import { createEuroNascarSim } from "../../src/lib/sim/stock/EuroNascarSim";
import { createLegendsCarSim } from "../../src/lib/sim/stock/LegendsCarSim";
import { createF12007Sim } from "../../src/lib/sim/f1-2007/F12007Sim";
import { createCat04Sim } from "../../src/lib/sim/fs/Cat04Sim";
import { createMcLarenMp413Sim } from "../../src/lib/sim/formula/McLarenMp413Sim";
import { createFr35Sim } from "../../src/lib/sim/formula/Fr35Sim";
import { createVwSciroccoSim } from "../../src/lib/sim/road/VwSciroccoSim";
import { createDiabloSe30JotaSim } from "../../src/lib/sim/road/DiabloSe30JotaSim";
import { createKoenigseggAgeraRsSim } from "../../src/lib/sim/road/KoenigseggAgeraRsSim";
import { createKa100KartSim } from "../../src/lib/sim/kart/Ka100Sim";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import { getActiveTrackData } from "../../src/lib/track-data";
import { createFlatTestTrack } from "./flat-track";

export const flat = createFlatTestTrack();
/** The bundled circuit (RISE Motordrome's short lap) */
export const track = getActiveTrackData();
export type TestTrack = typeof track;

export const makers: Record<VehicleModelId, (t: TestTrack) => SimulatorCar> = {
  lc26: (t) => new F1Physics2026(t),
  lc25: (t) => createLc25Sim(t),
  "f12026-car": (t) => new F12026CarSim(t),
  "amg-gt3": (t) => createAmgGt3Sim(t),
  "lc-gt3": (t) => createLcGt3Sim(t),
  "bmw-m6-gt3": (t) => createBmwM6Gt3Sim(t),
  "mx5-gt4": (t) => createMx5Gt4Sim(t),
  "mx5-cup": (t) => createMx5CupSim(t),
  "aston-vantage-gte": (t) => createAstonVantageGteSim(t),
  "porsche-911-rsr": (t) => createPorsche911RsrSim(t),
  "ferrari-488-gte": (t) => createFerrari488GteSim(t),
  "nissan-gtr-gt1": (t) => createNissanGtrGt1Sim(t),
  liana: (t) => createSuzukiLianaSim(t),
  "mtr-496r": (t) => createMtr496rSim(t),
  "zonda-c12r": (t) => createZondaC12rSim(t),
  "ligier-jsp4": (t) => createLigierJsp4Sim(t),
  "audi-r8-hit": (t) => createAudiR8HitSim(t),
  "oreca-07": (t) => createOreca07Sim(t),
  "vanwall-680": (t) => createVanwall680Sim(t),
  "lc-lmdh": (t) => createLcLmdhSim(t),
  "nissan-r33-jgtc": (t) => createNissanR33Sim(t),
  "nissan-r32-jtcc": (t) => createNissanR32Sim(t),
  "bmw-m1-procar": (t) => createBmwM1ProcarSim(t),
  "vw-scirocco-gtx": (t) => createVwSciroccoSim(t),
  "lamborghini-diablo-se30-jota": (t) => createDiabloSe30JotaSim(t),
  "koenigsegg-agera-rs": (t) => createKoenigseggAgeraRsSim(t),
  "chaparral-2d": (t) => createChaparral2dSim(t),
  "chaparral-2d-67": (t) => createChaparral2d67Sim(t),
  "porsche-934-rsr": (t) => createPorsche934RsrSim(t),
  "copa-montana": (t) => createCopaMontanaSim(t),
  euronascar: (t) => createEuroNascarSim(t),
  "legends-car": (t) => createLegendsCarSim(t),
  "f1-2007": (t) => createF12007Sim(t),
  "mclaren-mp4-13": (t) => createMcLarenMp413Sim(t),
  "fr35-2014": (t) => createFr35Sim(t),
  cat04: (t) => createCat04Sim(t),
  ka100: (t) => createKa100KartSim(t),
};
export const vehicles = Object.keys(makers) as VehicleModelId[];
export const DT = 1 / 60;

/** A car of a model with a setup patch over the default, on the flat track unless given another */
export const withSetup = (v: VehicleModelId, patch: Partial<ChassisSetup>, t: TestTrack = flat): SimulatorCar => {
  const car = makers[v](t);
  car.applyChassisSetup?.({ ...DEFAULT_CHASSIS_SETUP, ...patch });
  return car;
};
