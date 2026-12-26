/**
 * The cars with physics of their own (a mod car's physics file, a converted car: `CarDefinition.simProfile`) in one V4
 * sim. Each is registered once, from its own envelope and under a code of its own (`modVehicleCodeOf`), and measured for
 * V4's driver to plan on (`car_limits_json`), whoever asks first: the player's car (v4-session-adapter.ts) or a car of the
 * field (v4-field-link.ts). A model's car is registered by those two under its model's code, and never here.
 *
 * No DOM.
 */
import type { VehicleModelId } from "@/types/f1";
import type { CarSimProfile } from "./sim/f12026-car/F12026CarSim";
import { modVehicleCodeOf } from "./sim/transport/vehicle-codes";
import { serializeCarConfigEnvelopeJson } from "./v4-aids-serializer";
import type { V4DriveController } from "./v4-drive-controller";

/**
 * What V4's driver plans a car on: its model's limits, the ones V4 measured of a car with physics of its own, or none
 * (such a car on a sim that can't measure one)
 */
export type V4CarPlan = "model" | "measured" | "none";

/** A car as V4 knows it by its own physics */
export interface V4OwnCar {
  /** What it is spawned by */
  readonly code: number;
  /** V4 has measured what its driver may plan it on (a sim without the call can't: no driver for it) */
  readonly planned: boolean;
}

/** What V4 measured of each car, handed back to the next sim (measuring takes it about a second) */
const measured = new WeakMap<CarSimProfile, string>();
const sims = new WeakMap<V4DriveController, V4OwnCars>();

export class V4OwnCars {
  private readonly cars = new WeakMap<CarSimProfile, Promise<V4OwnCar | null>>();
  private readonly refusals = new WeakMap<CarSimProfile, string>();
  /** Told once of each car V4 would not take, the player's or the field's, so the player can be */
  onRefused: ((own: CarSimProfile, why: string) => void) | null = null;
  /** Cars registered here, for a headless check */
  registrations = 0;

  private constructor(
    private readonly drive: V4DriveController,
    private readonly log: Pick<Console, "info" | "warn">
  ) {}

  /** The one register of `drive`'s sim */
  static of(drive: V4DriveController, log: Pick<Console, "info" | "warn"> = console): V4OwnCars {
    let own = sims.get(drive);
    if (!own) sims.set(drive, (own = new V4OwnCars(drive, log)));
    return own;
  }

  /** Why V4 would not take `own` (null: it has, or has not been asked) */
  refusal(own: CarSimProfile): string | null {
    return this.refusals.get(own) ?? null;
  }

  /**
   * `own`, made on `vehicle`, in V4: registered and measured the first time it is asked for. Null where V4 won't take it
   * (`refusal` says why): the car can then only drive on its model's physics. Fails with the sim
   */
  register(vehicle: VehicleModelId, own: CarSimProfile): Promise<V4OwnCar | null> {
    let car = this.cars.get(own);
    if (!car) {
      car = this.registerNow(vehicle, own);
      this.cars.set(own, car);
      // (the sim went down under it: nothing is known of the car)
      car.catch(() => this.cars.delete(own));
    }
    return car;
  }

  private async registerNow(vehicle: VehicleModelId, own: CarSimProfile): Promise<V4OwnCar | null> {
    const { drive, log } = this;
    const code = modVehicleCodeOf(own);
    try {
      await drive.registerCarConfigJson(code, serializeCarConfigEnvelopeJson(vehicle, own));
    } catch (err) {
      if (drive.failed !== null || drive.disposed) throw err;
      const why = err instanceof Error ? err.message : String(err);
      this.refusals.set(own, why);
      log.warn(`[sim] V4 would not take ${own.id}'s own physics; it drives on ${vehicle}'s:`, err);
      this.onRefused?.(own, why);
      return null;
    }
    this.registrations++;
    let planned = false;
    try {
      const r = await drive.fieldCall("car_limits_json", [code, measured.get(own) ?? "{}"]);
      if (r.applied && typeof r.result === "string") {
        measured.set(own, r.result);
        planned = true;
      } else log.info(`[sim] V4: this sim can't measure ${own.id}: its driver won't drive it`);
    } catch (err) {
      if (drive.failed !== null || drive.disposed) throw err;
      log.warn(`[sim] V4 could not measure ${own.id}'s limits: its driver won't drive it:`, err);
    }
    return { code, planned };
  }
}
