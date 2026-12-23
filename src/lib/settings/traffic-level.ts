import { DEFAULT_TRAFFIC_LEVEL, parseTrafficLevel, type TrafficLevel } from "@/lib/traffic/level";

/**
 * How much traffic the player wants on a free-roam map, kept in the browser. Apart from player-settings.ts: only those
 * maps have traffic. The frame loop reads it on every frame, so what is saved is read once
 */
const STORAGE_KEY = "librecorsa.freeRoamTraffic";

let level: TrafficLevel | null = null;
const listeners = new Set<() => void>();

function load(): TrafficLevel {
  try {
    return parseTrafficLevel(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_TRAFFIC_LEVEL;
  }
}

export const trafficLevel = (): TrafficLevel => (level ??= load());

export function saveTrafficLevel(next: TrafficLevel): void {
  level = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage unavailable: the choice lasts for this session only
  }
  for (const heard of listeners) heard();
}

export function subscribeTrafficLevel(heard: () => void): () => void {
  listeners.add(heard);
  return () => {
    listeners.delete(heard);
  };
}
