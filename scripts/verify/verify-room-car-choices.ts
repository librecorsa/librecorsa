/**
 * "Change car" in a room's lobby (playtest: the only way to another car was to leave the room): the cars offered are
 * the ones the room's rule allows, the rule the room enforces (`isVehicleAllowed`), and the button is there only while
 * a car can be changed (src/lib/cars/room-car-choices.ts).
 *
 *   npx tsx scripts/verify/verify-room-car-choices.ts
 */
import type { LobbySettings } from '../../src/lib/net/wire';

// Every car listed, as on librecorsa.org (a clone lists none outside `npm run dev`): set before the registry is read
process.env.NEXT_PUBLIC_HOSTED_CONTENT = '1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};

async function main() {
  const { CARS, carClassesInUse, carsForClassRule } = await import('../../src/lib/cars/car-registry');
  const { isVehicleAllowed } = await import('../../src/lib/net/wire');
  const mod = (await import('../../src/lib/cars/room-car-choices').catch(() => null)) as typeof import('../../src/lib/cars/room-car-choices') | null;
  check('the lobby\'s car choices are there (src/lib/cars/room-car-choices.ts)', mod !== null);
  if (mod) {
    const { roomCarChoices, canChangeRoomCar } = mod;
    const physics = new Map(CARS.map((c) => [c.id as string, c.physics]));
    const classCars = (rule: LobbySettings['carClass']) => carsForClassRule(rule).map((c) => ({ id: c.id as string, title: c.title }));
    const base = { trackId: 'spielberg', laps: 5, collisions: 'on', carClass: 'any' } as LobbySettings;

    const any = roomCarChoices(base, classCars);
    check('any car: every listed car', any.length === CARS.length && any.length > 1, `${any.length} of ${CARS.length}`);
    check('each with its name', any.every((c) => c.title.length > 0 && physics.has(c.id)));

    for (const cls of carClassesInUse()) {
      const rule = { ...base, carClass: cls.id } as LobbySettings;
      const cars = roomCarChoices(rule, classCars);
      const allowed = CARS.filter((c) => isVehicleAllowed(c.physics, rule)).map((c) => c.id as string);
      check(
        `class ${cls.id}: exactly the cars the room lets in`,
        cars.length > 0 && cars.every((c) => isVehicleAllowed(physics.get(c.id), rule)) && allowed.every((id) => cars.some((c) => c.id === id)),
        `${cars.length} car(s)`,
      );
    }

    const one = CARS[0].physics;
    const fixed = { ...base, vehicle: one } as LobbySettings;
    const fixedCars = roomCarChoices(fixed, classCars);
    check('a race on one car model: only cars of that model', fixedCars.length > 0 && fixedCars.every((c) => physics.get(c.id) === one && isVehicleAllowed(physics.get(c.id), fixed)), `${fixedCars.length} car(s)`);
    check('no list of cars given (an older caller): none offered', roomCarChoices(base, undefined).length === 0);

    const open = { choices: any.length, canSwitch: true, spectator: false, sessionRunning: false, starting: false };
    check('in the lobby, driving: the car can be changed', canChangeRoomCar(open) === true);
    check('a race or qualifying under way: not now', canChangeRoomCar({ ...open, sessionRunning: true }) === false);
    check('the start counted down: not now', canChangeRoomCar({ ...open, starting: true }) === false);
    check('watching: no car to change', canChangeRoomCar({ ...open, spectator: true }) === false);
    check('nothing to switch with, or nothing to switch to: no button', canChangeRoomCar({ ...open, canSwitch: false }) === false && canChangeRoomCar({ ...open, choices: 0 }) === false);
    check('one car only, and it is the one driven: no button', canChangeRoomCar({ ...open, choices: 1, drivingAllowed: true }) === false);
    check('one car only, and the player is on another: offered', canChangeRoomCar({ ...open, choices: 1, drivingAllowed: false }) === true);
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll room car choice checks passed');
}

void main();
