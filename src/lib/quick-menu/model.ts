/**
 * What free roam's quick menu holds and what each press does to it (hud/FreeRoamQuickMenu.tsx draws it and acts on the
 * effects). Two levels: the first list, and a list or the map behind some of its entries. No DOM, no React.
 */
import type { CarClassId, CarId } from "@/lib/cars/car-registry";
import { CAMERA_CYCLE } from "@/lib/render/camera-modes";
import { DAMAGE_LEVELS, type DamageLevel } from "@/lib/sim/car-damage";
import { TIME_OF_DAY_PRESETS, WEATHER_PRESETS, type TimeOfDayId, type WeatherPresetId } from "@/lib/sim/weather";
import type { StreetMarker } from "@/lib/street-markers";
import { TRAFFIC_LEVELS, type TrafficLevel } from "@/lib/traffic/level";
import type { CameraMode } from "@/types/f1";
import type { QuickMenuKey } from "./pad";

export type QuickMenuView = "root" | "map" | "conditions" | "music" | "car";

export type QuickMenuEntry =
  // the first list, the most used first
  | "map" | "sprint" | "road" | "traffic" | "damage" | "camera" | "conditions" | "music" | "car" | "settings"
  // behind "conditions", "music" and "car"
  | "timeOfDay" | "weather"
  | "musicNext" | "musicOn" | "musicVolume"
  | "carClass" | "carModel" | "carDrive";

export interface QuickMenuContext {
  sprint: {
    /** The running one's name */
    running: string | null;
    /** The one whose start is nearest; null on a map with none */
    nearest: { id: string; name: string; distanceM: number } | null;
  };
  /** Null: the host's to set (a guest in a private room) */
  traffic: TrafficLevel | null;
  /** What hits do to the player's car: each player's own, in a room too */
  damage: DamageLevel;
  camera: CameraMode | null;
  /** Null: the host's to set (a guest in a private room) */
  conditions: { timeOfDay: TimeOfDayId; weather: WeatherPresetId } | null;
  /** Music while driving: whether it plays, and how loud (0..1) */
  music: { on: boolean; volume: number };
  /** Null: the car can't be changed from the drive */
  car: { current: CarId; classes: readonly { id: CarClassId; cars: readonly CarId[] }[] } | null;
  settings: boolean;
  map: {
    bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
    marks: readonly StreetMarker[];
    /** The car */
    at: { x: number; z: number } | null;
  } | null;
}

export interface QuickMenuState {
  view: QuickMenuView;
  /** The entry the cursor is on in each list, kept while the menu is up */
  cursor: Partial<Record<QuickMenuView, QuickMenuEntry>>;
  /** The car being picked */
  car: { classId: CarClassId; carId: CarId } | null;
  /** The map's cursor (the middle of the map shown) and how far in it is */
  map: { x: number; z: number; zoom: number };
}

export type QuickMenuEffect =
  | { kind: "close" }
  | { kind: "backOnRoad" }
  | { kind: "sprintStart"; id: string }
  | { kind: "sprintGiveUp" }
  | { kind: "traffic"; level: TrafficLevel }
  | { kind: "damage"; level: DamageLevel }
  | { kind: "camera"; mode: CameraMode }
  | { kind: "timeOfDay"; timeOfDay: TimeOfDayId }
  | { kind: "weather"; weather: WeatherPresetId }
  | { kind: "musicNext" }
  | { kind: "music"; on: boolean; volume: number }
  | { kind: "car"; id: CarId }
  | { kind: "settings" };

export interface QuickMenuResult {
  state: QuickMenuState;
  effects: QuickMenuEffect[];
}

/** The zoomed-in views of the map (m across); the widest holds the whole city */
const MAP_NEAR_SPANS_M = [900, 400] as const;
export const MAP_ZOOMS = 1 + MAP_NEAR_SPANS_M.length;
/** The map opens here: a few blocks each way */
const MAP_FIRST_ZOOM = 1;
/** One press of the D-pad moves the cursor this share of the map shown */
const MAP_STEP = 1 / 12;
/** The cursor takes the mark this near its middle, as a share of the map shown */
const MAP_REACH = 0.07;
const VOLUME_STEP = 0.1;
/** Music turned on at no volume is turned up to this */
export const MUSIC_FIRST_VOLUME = 0.2;

type Bounds = NonNullable<QuickMenuContext["map"]>["bounds"];

export const mapSpanM = (zoom: number, bounds: Bounds): number =>
  zoom <= 0 ? Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) : MAP_NEAR_SPANS_M[Math.min(zoom, MAP_ZOOMS - 1) - 1];

/** The mark under the map's cursor: the nearest within reach, a sprint's start before what stands beside it */
export function markUnder(state: QuickMenuState, ctx: QuickMenuContext): StreetMarker | null {
  if (!ctx.map) return null;
  const reach = mapSpanM(state.map.zoom, ctx.map.bounds) * MAP_REACH;
  let best: StreetMarker | null = null;
  let bestM = reach;
  for (const mark of ctx.map.marks) {
    const d = Math.hypot(mark.x - state.map.x, mark.z - state.map.z) - (mark.kind === "sprint" ? reach / 4 : 0);
    if (d < bestM) {
      best = mark;
      bestM = d;
    }
  }
  return best;
}

/** The sprint a map mark starts, if it is one's start */
export const sprintOfMark = (mark: StreetMarker | null): string | null => (mark?.kind === "sprint" ? mark.id.slice("sprint:".length) : null);

export function quickMenuEntries(view: QuickMenuView, ctx: QuickMenuContext): QuickMenuEntry[] {
  const entries: (QuickMenuEntry | false)[] =
    view === "root"
      ? [
          ctx.map !== null && "map",
          (ctx.sprint.running !== null || ctx.sprint.nearest !== null) && "sprint",
          "road",
          ctx.traffic !== null && "traffic",
          "damage",
          ctx.camera !== null && "camera",
          ctx.conditions !== null && "conditions",
          "music",
          ctx.car !== null && "car",
          ctx.settings && "settings",
        ]
      : view === "conditions"
        ? ["timeOfDay", "weather"]
        : view === "music"
          ? ["musicNext", "musicOn", "musicVolume"]
          : view === "car"
            ? ["carClass", "carModel", "carDrive"]
            : [];
  return entries.filter((e): e is QuickMenuEntry => e !== false);
}

export const quickMenuStart = (): QuickMenuState => ({ view: "root", cursor: {}, car: null, map: { x: 0, z: 0, zoom: MAP_FIRST_ZOOM } });

/** The entry the cursor is on: where it was left, else the list's first */
export function focusedEntry(state: QuickMenuState, ctx: QuickMenuContext): QuickMenuEntry | null {
  const entries = quickMenuEntries(state.view, ctx);
  const at = state.cursor[state.view];
  return at && entries.includes(at) ? at : (entries[0] ?? null);
}

/** The next of a list, round from either end; from outside it, its first or last */
function turn<T>(list: readonly T[], now: T, by: 1 | -1): T {
  const i = list.indexOf(now);
  return i < 0 ? list[by > 0 ? 0 : list.length - 1] : list[(i + by + list.length) % list.length];
}

const still = (state: QuickMenuState, ...effects: QuickMenuEffect[]): QuickMenuResult => ({ state, effects });

/** Acts on an entry: confirmed (`by` 0), or stepped left / right */
function act(state: QuickMenuState, ctx: QuickMenuContext, entry: QuickMenuEntry, by: -1 | 0 | 1): QuickMenuResult {
  const step = by === 0 ? 1 : by;
  const confirmed = by === 0;
  switch (entry) {
    case "map": {
      if (!confirmed || !ctx.map) return still(state);
      const at = ctx.map.at ?? { x: (ctx.map.bounds.minX + ctx.map.bounds.maxX) / 2, z: (ctx.map.bounds.minZ + ctx.map.bounds.maxZ) / 2 };
      return still({ ...state, view: "map", map: { x: at.x, z: at.z, zoom: MAP_FIRST_ZOOM } });
    }
    case "sprint":
      if (!confirmed) return still(state);
      if (ctx.sprint.running !== null) return still(state, { kind: "sprintGiveUp" }, { kind: "close" });
      return ctx.sprint.nearest ? still(state, { kind: "sprintStart", id: ctx.sprint.nearest.id }, { kind: "close" }) : still(state);
    case "road":
      return confirmed ? still(state, { kind: "backOnRoad" }, { kind: "close" }) : still(state);
    case "traffic":
      return ctx.traffic === null ? still(state) : still(state, { kind: "traffic", level: turn(TRAFFIC_LEVELS, ctx.traffic, step) });
    case "damage":
      return still(state, { kind: "damage", level: turn(DAMAGE_LEVELS, ctx.damage, step) });
    case "camera":
      return ctx.camera === null ? still(state) : still(state, { kind: "camera", mode: turn(CAMERA_CYCLE, ctx.camera, step) });
    case "conditions":
      return confirmed ? still({ ...state, view: entry }) : still(state);
    case "music":
      // (off, there is no next piece to press: the cursor starts on turning the music on)
      return confirmed ? still({ ...state, view: entry, cursor: ctx.music.on ? state.cursor : { ...state.cursor, music: "musicOn" } }) : still(state);
    case "car": {
      if (!confirmed || !ctx.car) return still(state);
      const { current, classes } = ctx.car;
      const classId = (classes.find((c) => c.cars.includes(current)) ?? classes[0]).id;
      return still({ ...state, view: "car", car: { classId, carId: current } });
    }
    case "settings":
      return confirmed ? still(state, { kind: "close" }, { kind: "settings" }) : still(state);
    case "timeOfDay":
      return ctx.conditions ? still(state, { kind: "timeOfDay", timeOfDay: turn(TIME_OF_DAY_PRESETS, ctx.conditions.timeOfDay, step) }) : still(state);
    case "weather":
      return ctx.conditions ? still(state, { kind: "weather", weather: turn(WEATHER_PRESETS, ctx.conditions.weather, step) }) : still(state);
    case "musicNext":
      return confirmed && ctx.music.on ? still(state, { kind: "musicNext" }) : still(state);
    case "musicOn":
      return still(state, { kind: "music", on: !ctx.music.on, volume: ctx.music.volume || MUSIC_FIRST_VOLUME });
    case "musicVolume": {
      // (A goes round; left and right stop at the ends)
      const raw = Math.round((ctx.music.volume + step * VOLUME_STEP) * 100) / 100;
      const volume = confirmed && ctx.music.volume >= 1 ? VOLUME_STEP : Math.min(Math.max(raw, 0), 1);
      return still(state, { kind: "music", on: ctx.music.on, volume });
    }
    case "carClass":
    case "carModel": {
      if (!ctx.car || !state.car) return still(state);
      if (entry === "carClass") {
        const { classes, current } = ctx.car;
        const ids = classes.map((c) => c.id);
        const next = classes.find((c) => c.id === turn(ids, state.car!.classId, step))!;
        return still({ ...state, car: { classId: next.id, carId: next.cars.includes(current) ? current : next.cars[0] } });
      }
      const cars = ctx.car.classes.find((c) => c.id === state.car!.classId)?.cars ?? [];
      return still({ ...state, car: { ...state.car, carId: turn(cars, state.car.carId, step) } });
    }
    case "carDrive": {
      if (!confirmed || !ctx.car || !state.car) return still(state);
      const { carId } = state.car;
      return carId === ctx.car.current ? still(state, { kind: "close" }) : still(state, { kind: "car", id: carId }, { kind: "close" });
    }
  }
}

/** The map's own presses: the D-pad moves the cursor, LB / RB zoom, A sets off from a sprint's start or looks closer */
function mapStep(state: QuickMenuState, ctx: QuickMenuContext, key: QuickMenuKey): QuickMenuResult {
  if (!ctx.map) return still({ ...state, view: "root" });
  const { map } = state;
  const { bounds } = ctx.map;
  if (key === "zoomIn" || key === "zoomOut") {
    const zoom = Math.min(Math.max(map.zoom + (key === "zoomIn" ? 1 : -1), 0), MAP_ZOOMS - 1);
    return still({ ...state, map: { ...map, zoom } });
  }
  if (key === "confirm") {
    const sprint = sprintOfMark(markUnder(state, ctx));
    if (sprint !== null && ctx.sprint.running === null) return still(state, { kind: "sprintStart", id: sprint }, { kind: "close" });
    // (round again from the whole city)
    return still({ ...state, map: { ...map, zoom: (map.zoom + 1) % MAP_ZOOMS } });
  }
  const by = mapSpanM(map.zoom, bounds) * MAP_STEP;
  const x = map.x + (key === "left" ? -by : key === "right" ? by : 0);
  const z = map.z + (key === "up" ? -by : key === "down" ? by : 0);
  return still({ ...state, map: { ...map, x: Math.min(Math.max(x, bounds.minX), bounds.maxX), z: Math.min(Math.max(z, bounds.minZ), bounds.maxZ) } });
}

/** One key into the open menu */
export function quickMenuStep(state: QuickMenuState, key: QuickMenuKey, ctx: QuickMenuContext): QuickMenuResult {
  if (key === "toggle") return still(state, { kind: "close" });
  if (key === "back") return state.view === "root" ? still(state, { kind: "close" }) : still({ ...state, view: "root" });
  if (state.view === "map") return mapStep(state, ctx, key);
  const entry = focusedEntry(state, ctx);
  if (!entry) return still(state);
  if (key === "up" || key === "down") {
    const next = turn(quickMenuEntries(state.view, ctx), entry, key === "up" ? -1 : 1);
    return still({ ...state, cursor: { ...state.cursor, [state.view]: next } });
  }
  if (key === "zoomIn" || key === "zoomOut") return still(state);
  return act({ ...state, cursor: { ...state.cursor, [state.view]: entry } }, ctx, entry, key === "left" ? -1 : key === "right" ? 1 : 0);
}

/** A click or a tap on an entry (`by` 0), or on the arrows beside its value */
export function quickMenuPick(state: QuickMenuState, entry: QuickMenuEntry, ctx: QuickMenuContext, by: -1 | 0 | 1 = 0): QuickMenuResult {
  return act({ ...state, cursor: { ...state.cursor, [state.view]: entry } }, ctx, entry, by);
}
