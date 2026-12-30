/**
 * A V4 race as the page runs one, in node: the session, the field link and the field on the real st build behind the sim
 * worker's core (copy transport), on the circuit the check loaded (`needs-rise`), with the LC26 and its colliders.
 *
 * `frame` is one game frame of drive-session.ts's loop, as far as the race goes. The circuit's track data is read by
 * `getActiveTrackData`, so import `needs-rise` (or set the active track) before this.
 */
import "three/webgpu";
import * as THREE from "three";
import { aiDriversFor } from "../../src/lib/sim/ai-opponents";
import { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { V4AiField } from "../../src/lib/sim/v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar } from "../../src/lib/sim/v4-field-car";
import { V4GridHold } from "../../src/lib/sim/v4-grid-hold";
import { V4SimClock } from "../../src/lib/sim/v4-sim-clock";
import { DEFAULT_SESSION_CONDITIONS } from "../../src/lib/sim/weather";
import { modellessTrackRoot } from "../../src/lib/modelless-circuit";
import { getActiveTrackData } from "../../src/lib/track-data";
import type { ControlInputs } from "../../src/types/f1";
import { V4FieldLink } from "../../src/lib/v4-field-link";
import { loadTrackGeometry } from "./glb-geometry";
import { quietLog, startV4Session, v4SessionCar, v4Turn } from "./v4-session";

export { hasV4Wasm, V4_WASM_DIR } from "./v4-session";

type Physics = Parameters<typeof V4FieldPlayerCar.ofPlayer>[0];

export async function startV4PageRace({ aiCars, seed = 11, skill = 85 }: { aiCars: number; seed?: number; skill?: number }) {
  const quiet = quietLog;
  const turn = v4Turn;

  const track = getActiveTrackData(1200);
  const root = track.meshUrl ? loadTrackGeometry(track) : modellessTrackRoot(track);
  const env = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS });

  const own = v4SessionCar("lc26", track, root);
  const { car, vehicle } = own;

  let field: V4AiField | null = null;
  const { play, close } = await startV4Session({ track, root, env, of: () => own, carContact: () => field?.playerCarContact });

  const link = new V4FieldLink(() => play, track, quiet);
  const base = ((car as { twin?: unknown }).twin ?? car) as unknown as Physics;
  const drivers = aiDriversFor(aiCars);
  const cars = drivers.map((_, i) => V4FieldCar.of(base, i + 1, link));
  const player = V4FieldPlayerCar.ofPlayer(base, link, car, () => play.respawn());
  field = new V4AiField(link, track, player, drivers, env, cars, skill, quiet, seed);

  const clock = new V4SimClock(0.25);
  const hold = new V4GridHold();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  let clockMs = 1000;
  const send = (inputs: Partial<ControlInputs>, dtS: number, frameS: number) => {
    clockMs += 1000 * frameS;
    play.frame(inputs, dtS, clockMs);
  };
  const race = field;
  return {
    play,
    link,
    field: race,
    car,
    vehicle,
    track,
    env,
    cars,
    quiet,
    turn,
    /** One frame with no race on: the car's inputs to V4 */
    send,
    /** One frame of the race, `frameS` long, the player's `inputs` */
    async frame(frameS: number, inputs: Partial<ControlInputs> = {}): Promise<void> {
      const waits = race.startWaits(frameS);
      const simDtS = clock.frameDt(play.simTimeS(), frameS);
      const tel = play.controller.sabHud?.getSnapshot();
      const held = hold.inputsFor(inputs, !waits && !race.playerFrozen ? "free" : "frozen", tel ? tel.speedKmh / 3.6 : 0, tel ? tel.gear !== 0 : false);
      send(held, waits ? 0 : frameS, frameS);
      link.drivePlayer({ vehicle, line: car.racingLineId ?? "f1", coolDownCapMs: null }, play.stats.spawns);
      env.update(simDtS, race.sims());
      car.inRace = race.raceRulesActive;
      race.update(simDtS);
      play.drawnPose(pos, quat);
      await turn();
    },
    /** V4 has the car: frames until it does */
    async ready(): Promise<void> {
      for (let i = 0; i < 600 && !play.ready; i++) {
        send({}, 1 / 60, 1 / 60);
        await turn();
      }
      if (!play.ready) throw new Error("V4 never had the car");
    },
    close,
  };
}
