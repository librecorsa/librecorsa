import type { SimEngine } from "./sim-backend";
import type { DesktopStatus, DesktopWheel } from "./desktop-window";

/**
 * Where the last drive's physics ran, for the desktop app's status: V4 natively (every car at 2 kHz, or not), V4 in
 * the browser (WebAssembly), the game's own physics in the page, or not known before the first drive. Only a drive
 * says: the app offering the native physics doesn't mean the page used it.
 */
export type PhysicsState = "native2k" | "native" | "wasm" | "page" | "notYet";

export function physicsState(status: DesktopStatus, last: SimEngine | null): PhysicsState {
  if (last === "native-sidecar") return status.full2khz === true ? "native2k" : "native";
  if (last === "wasm-mt" || last === "wasm-st") return "wasm";
  return last === "page" ? "page" : "notYet";
}

/** The wheel as the desktop app sees it: none found, its force feedback run by the app, not, or held by another program */
export type WheelState = { kind: "none" } | { kind: "native" | "notNative" | "busy"; device: string };

export function wheelState(wheel: DesktopWheel | undefined): WheelState {
  const device = typeof wheel?.device === "string" ? wheel.device.trim() : "";
  if (!device) return { kind: "none" };
  if (wheel?.busy === true) return { kind: "busy", device };
  return { kind: wheel?.nativeFfb === true ? "native" : "notNative", device };
}
