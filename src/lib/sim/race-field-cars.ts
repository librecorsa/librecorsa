/**
 * The cars of an AI race's field on this device (cars/race-groups.ts), dealt one way for the race itself
 * (drive-session.ts) and for the race setup that shows its grid. No React and no three.js.
 */
import type { CarId } from '@/lib/cars/car-registry';
import { dealRaceCars, limitRaceCars, PHONE_RACE_MODELS, raceClassOf } from '@/lib/cars/race-groups';
import { lightCarMemory } from '@/lib/render/car-memory';
import type { AiCars } from './race-setup';

const mostModels = (): number => (lightCarMemory() ? PHONE_RACE_MODELS : Infinity);

let turn: number | undefined;
/** Which classmate a field is dealt first: another each time the game is opened, the same for every race and restart in it */
const pageTurn = (): number => (turn ??= Math.floor(Math.random() * 1000));

/** The cars of a quick race's `n` AI drivers, the player in `car`; `seed`: a fixed turn (`?aiseed=`) */
export function quickRaceCars(car: CarId, aiCars: AiCars, n: number, seed?: number): CarId[] {
  return dealRaceCars(aiCars === 'class' ? raceClassOf(car) : [car], n, seed ?? pageTurn(), mostModels());
}

/** A career round's cars, the player in `car`: the season's (`SeasonState.cars`), as many models as this device takes */
export const seasonRaceCars = (cars: readonly CarId[], car: CarId): CarId[] => limitRaceCars(cars, car, mostModels());
