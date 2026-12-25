/**
 * The next V4 race's grid settled ahead, while the player is in the menus.
 *
 * Every placement lets a car down onto its springs first (`VehiclePhysics.reset`: 1.8 s of its own time), and a V4 race's
 * start did that for each car of the field at the press of Drive, one after another on the page's own thread. A new
 * field's cars are all alike, so the settles can be known by then: a field made for nothing else is lined up here with
 * its settles put off (`settle-memo.ts`), they run a few sub-steps at a time, and the race's cars are given them. Only a
 * car in exactly the same state on the same spot is: a race set up another way after all settles its own cars, as ever.
 */
import type { BuiltTrackData } from "@/lib/track-data";
import type { AiDriverDef } from "./ai-drivers";
import type { F12026CarSim } from "./f12026-car/F12026CarSim";
import { putOffSettles } from "./f12026-car/settle-memo";
import type { RaceSetup } from "./race-setup";
import type { SimulatorCar } from "./simulator-car";
import { TrackEnvironment } from "./track-environment";
import { V4AiField, type V4FieldLinkLike } from "./v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "./v4-field-car";

/** Sub-steps between two chances to stop: well under a millisecond on a laptop, a few on a slow phone */
const PART_SUBSTEPS = 40;

/** A link to no V4, for a field of `cars`: the field asks it for nothing it needs, and what it says goes nowhere */
const noV4 = (cars: number): V4FieldPort & V4FieldLinkLike => ({
  pose: () => null,
  leadS: 0,
  place: () => {},
  capMs: new Float64Array(cars),
  biasM: new Float64Array(cars),
  frame: () => {},
  dispose: () => {},
  setHold: () => {},
  carFlags: new Uint32Array(cars),
  carFuelKg: new Float32Array(cars),
  retire: () => {},
  onIncident: null,
  setDriver: () => {},
  recoverable: () => false,
  pits: "none",
  carPitState: new Uint8Array(cars),
  pitRequest: () => false,
  pitCancel: () => {},
  snapshotSlots: 0,
  snapshotSave: () => {},
  snapshotHeld: () => false,
  snapshotRestore: () => false,
});

/** The player's own car stays where it is: only its stand-in in the field is lined up */
const NOBODY = { aiAutopilot: false, resetToStartGrid: () => {} } as unknown as SimulatorCar;

/** Runs the settles of the cars `make` places, a part per step */
function* settled(make: () => void): Generator<void, void> {
  for (const settle of putOffSettles(make)) while (!settle.run(PART_SUBSTEPS)) yield;
}

/**
 * Settles the grid of a race of `drivers` round `base`'s car, `setup`'s way, a small part of the work per step (the
 * longest are making one car and making the field). It can be left at any step; what is done by then is kept.
 */
export function* settleV4GridAhead(
  base: F12026CarSim,
  track: BuiltTrackData,
  drivers: AiDriverDef[],
  setup: Pick<RaceSetup, "aiGrid" | "grid" | "startMode">
): Generator<void, void> {
  const link = noV4(drivers.length + 1);
  const make = (slot: number) => V4FieldCar.of(base, slot, link);
  // A car is let down once as it is made, before any field places it
  yield* settled(() => make(1));
  const cars: V4FieldCar[] = [];
  for (let i = 0; i < drivers.length; i++) {
    cars.push(make(i + 1));
    yield;
  }
  const player = V4FieldPlayerCar.ofPlayer(base, link, NOBODY, () => {});
  yield;
  // (weather and dice of its own: the session's are not touched)
  const field = new V4AiField(link, track, player, drivers, new TrackEnvironment(track), cars, 0, { info: () => {} }, 0);
  field.gridOrder = setup.aiGrid;
  field.playerGrid = setup.grid;
  yield;
  for (const place of field.gridPlacements(setup.startMode !== "rolling")) {
    yield* settled(place);
    yield;
  }
}
