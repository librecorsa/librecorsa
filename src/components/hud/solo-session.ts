import { createContext, useContext } from "react";
import type { SoloSession } from "@/lib/session-name";

/** Which kind of drive the HUD is on outside a race, for `sessionWord`: set once around the whole HUD */
export const SoloSessionContext = createContext<SoloSession>("hotLap");

export const useSoloSession = (): SoloSession => useContext(SoloSessionContext);
