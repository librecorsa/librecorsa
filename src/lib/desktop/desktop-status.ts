import type { SimBackend } from "@/lib/sim/transport/select-transport";
import type { DesktopStatus, DesktopWheel } from "./desktop-window";

/**
 * Where the physics runs, for the desktop app's status: natively with every car at 2 kHz, natively, or in the
 * browser (WebAssembly) when the last drive fell back there
 */
export type PhysicsState = "native2k" | "native" | "browser";

export function physicsState(status: DesktopStatus, lastBackend: SimBackend | null): PhysicsState {
  if (lastBackend === "wasm-mt" || lastBackend === "wasm-st") return "browser";
  if (lastBackend === "native-sidecar" || status.sidecar === true) return status.full2khz === true ? "native2k" : "native";
  return "browser";
}

/** The wheel as the desktop app sees it: none found, its force feedback run by the app, not, or held by another program */
export type WheelState = { kind: "none" } | { kind: "native" | "notNative" | "busy"; device: string };

export function wheelState(wheel: DesktopWheel | undefined): WheelState {
  const device = typeof wheel?.device === "string" ? wheel.device.trim() : "";
  if (!device) return { kind: "none" };
  if (wheel?.busy === true) return { kind: "busy", device };
  return { kind: wheel?.nativeFfb === true ? "native" : "notNative", device };
}
