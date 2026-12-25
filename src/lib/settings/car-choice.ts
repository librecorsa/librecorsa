import { CARS, isCarId, resolveCarId, type CarId } from "@/lib/cars/car-registry";

/**
 * The car the player drives, kept in the browser. Apart from player-settings.ts, which every page loads (the language
 * provider reads it): the car registry brings the cars' physics and sounds with it, which only the game needs.
 */
const CAR_STORAGE_KEY = "bugesera.vehicle";
/** The car driven in free roam last, apart from the circuits' one: neither changes the other */
const FREE_ROAM_CAR_STORAGE_KEY = "librecorsa.freeRoamCar";

/**
 * The car a first start drives: the LC26, else (a copy that doesn't list it) the first car listed. A copy that lists no
 * car at all (a clone without the hosted content) never starts the game (TrackGate), so the LC26's id stands in
 */
const defaultCarId = (): CarId => (isCarId("lc26") ? "lc26" : (CARS[0]?.id ?? "lc26"));

/**
 * The car the first drive in free roam is in: a road car, the Scirocco GTX 16V. City streets have lanes three metres
 * wide, and at 1.6 m it leaves the most room in one; its 139 hp are lively below 100 km/h, and front-wheel drive runs
 * wide rather than round when a trigger is squeezed too hard. A copy that doesn't list it takes the first road car it
 * has, and one without any the circuits' car
 */
const firstFreeRoamCar = (): CarId | null =>
  isCarId("vw-scirocco-gtx") ? "vw-scirocco-gtx" : (CARS.find((c) => c.classId === "road" && !c.mod)?.id ?? null);

/** Whether the page opened on a free-roam map (read once, with its first car) */
let openedInFreeRoam: boolean | null = null;

/**
 * The car to drive: `?car=` in the URL, else the last choice, else the default. Free roam has a last choice and a
 * default of its own; a link's car is taken there only when the link opened there, or the link to a circuit that the
 * page came by would put its car on the streets too
 */
export function loadCarChoice(freeRoam: boolean): CarId {
  openedInFreeRoam ??= freeRoam;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("car");
    const linked = !freeRoam || openedInFreeRoam ? resolveCarId(fromUrl) : null;
    if (linked) return linked;
    const own = freeRoam ? (resolveCarId(localStorage.getItem(FREE_ROAM_CAR_STORAGE_KEY)) ?? firstFreeRoamCar()) : null;
    return own ?? resolveCarId(localStorage.getItem(CAR_STORAGE_KEY)) ?? defaultCarId();
  } catch {
    return (freeRoam ? firstFreeRoamCar() : null) ?? defaultCarId();
  }
}

export function saveCarChoice(car: CarId, freeRoam: boolean) {
  try {
    localStorage.setItem(freeRoam ? FREE_ROAM_CAR_STORAGE_KEY : CAR_STORAGE_KEY, car);
  } catch {
    // Storage unavailable: the choice lasts for this session only
  }
}
