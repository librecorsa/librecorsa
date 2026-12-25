/**
 * The brake discs of a converted car. V4 heats and cools an iron disc by its size (`config.brakes.discGeometry`);
 * no Assetto Corsa file gives one (a Speed Dreams car's gives their diameter), and on the discs of its base, a Scirocco
 * GTX's 256 × 20 mm, an F40 had lost half its braking to heat by the second lap of an autopilot run.
 *
 * Each axle's discs are the base's, made heavier by the work the axle does against the base's: its share of the braking
 * of the car's kinetic energy at top speed. They grow in every dimension alike, then in thickness alone once they reach
 * the rim; a solid disc too thick to be one is a vented one of the same weight. Never lighter than the base's, unless
 * the rim is too small for them.
 *
 * Only on a base whose own discs' size is known (`discGeometry`: the road cars', the R32's and a few racing cars'); any
 * other has a GT3's, which V4 gives a car that states none. The air to them stays the base's: none on a road car.
 */
import type { BrakeDiscSize } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import type { CarSimProfile } from '../../src/lib/sim/f12026-car/F12026CarSim';

export interface DiscCar {
  massKg: number;
  /** Its top speed (m/s) */
  vMaxMs: number;
  /** The front axle's share of the brakes (0..1) */
  frontShare: number;
  /** Where its tyres' beads sit (m), front and rear, as its data has them */
  rimRadiusM: { front: number; rear: number };
  /** The discs' diameter (mm), where the data gives it */
  diameterMm?: { front: number; rear: number };
}

/**
 * The largest disc a rim has room for with its caliper, of the rim's diameter: a 13 in rim's 244 mm, a 20 in one's 376.
 * More where the base's own is (a GT3's, a kart's beside its wheel)
 */
const RIM_SHARE = 0.74;
/** The smallest (mm), however small the rim the data states */
const MIN_DIAMETER_MM = 150;
/** The thickest a disc gets, unless the base's is thicker, and the thickest solid one (mm) */
const MAX_THICKNESS_MM = 36;
const MAX_SOLID_MM = 13;
/** The iron a vented disc has of a solid one its size: V4's own (`IronDisc::new`, crates/lc-sim brake_disc_v4.rs) */
const VENTED_IRON = 0.4846;

/** A disc's iron, in mm³ of solid ring less the share every disc has in common */
const iron = (d: BrakeDiscSize): number => d.diameterMm ** 2 * d.thicknessMm * (d.vented ? VENTED_IRON : 1);

function sized(base: BrakeDiscSize, baseRimM: number, work: number, rimRadiusM: number, diameterMm: number | undefined): BrakeDiscSize {
  const heavier = Math.max(1, work);
  const room = 2000 * rimRadiusM * Math.max(RIM_SHARE, base.diameterMm / (2000 * baseRimM));
  const d = diameterMm !== undefined && diameterMm > 0 ? diameterMm : Math.min(base.diameterMm * Math.cbrt(heavier), Math.max(MIN_DIAMETER_MM, room));
  let vented = base.vented;
  let t = (iron(base) * heavier) / (d * d * (vented ? VENTED_IRON : 1));
  if (!vented && t > MAX_SOLID_MM) {
    vented = true;
    t /= VENTED_IRON;
  }
  const half = (mm: number) => Math.round(2 * mm) / 2;
  return { ...base, diameterMm: Math.round(d), thicknessMm: half(Math.min(Math.max(MAX_THICKNESS_MM, base.thicknessMm), Math.max(base.thicknessMm, t))), vented };
}

/** The car's discs on `base`; null where the base states none or the car's work is not known */
export function roadDiscs(base: CarSimProfile, car: DiscCar): { front: BrakeDiscSize; rear: BrakeDiscSize } | null {
  const discs = base.config.brakes.discGeometry;
  const plan = base.speedProfile;
  if (!discs || !plan?.vMaxMs) return null;
  const work = (massKg: number, vMaxMs: number, share: number) => massKg * vMaxMs ** 2 * share;
  const share = base.config.brakes.front_bias;
  const front = work(car.massKg, car.vMaxMs, car.frontShare) / work(plan.massKg, plan.vMaxMs, share);
  const rear = work(car.massKg, car.vMaxMs, 1 - car.frontShare) / work(plan.massKg, plan.vMaxMs, 1 - share);
  const { rimRadiusM: rim, diameterMm: own } = car;
  if (![front, rear, rim.front, rim.rear].every((x) => Number.isFinite(x) && x >= 0)) return null;
  const tyre = base.config.tyreCompounds[base.config.compoundSlots.soft]!;
  return { front: sized(discs.front, tyre.front.rimRadius, front, rim.front, own?.front), rear: sized(discs.rear, tyre.rear.rimRadius, rear, rim.rear, own?.rear) };
}
