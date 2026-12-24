import { parseTrafficLevel, type TrafficLevel } from "@/lib/traffic/level";
import { savedChoice } from "./saved-choice";

/** How much traffic the player wants on a free-roam map */
const choice = savedChoice<TrafficLevel>("librecorsa.freeRoamTraffic", parseTrafficLevel);

export const { get: trafficLevel, save: saveTrafficLevel, subscribe: subscribeTrafficLevel } = choice;
