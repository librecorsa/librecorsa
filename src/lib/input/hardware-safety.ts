/**
 * Central hardware safety coordinator: guarantees immediate zero-torque and zero-haptic cutoffs across
 * force-feedback wheels (WebHID, bridge, simulation worker), Gamepad API rumble, and DualSense WebHID / USB audio /
 * Bluetooth HD haptics.
 *
 * - {@link stopAllOutputs} performs a soft stop (window blur, hidden tab, component unmount).
 * - {@link emergencyStopAllOutputs} performs a synchronous fire-and-forget stop (pagehide, crash boundary) where
 *   browsers may drop microtasks and pending promises.
 *
 * Every cutoff is isolated so a disconnected, closed, or unsupported device never throws or blocks other cutoffs.
 */
import { dualSenseAudioHaptics } from "./dualsense-audio-haptics";
import { dualSenseBtHaptics } from "./dualsense-bt-haptics";
import { dualSenseHid } from "./webhid-dualsense";
import { webHidFfb, wheelFfb } from "./wheel-ffb";

export interface HardwareSafetyHandles {
  haptics?: { stop(): void } | null;
  dualSense?: { stop(): void } | null;
  simWorker?: { post(command: { type: "ffb"; op: "emergencyStop" }): void } | null;
}

export interface HardwareSafetySingletons {
  wheelFfb: { stop(): void };
  webHidFfb: { emergencyStop(): void };
  dualSenseHid: { quiet(): void; release(): void };
  dualSenseAudioHaptics: { silence(): void };
  dualSenseBtHaptics: { silence(): void };
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Hardware already disconnected, closed, or unsupported in this browser
  }
}

export class HardwareSafetyCoordinator {
  private readonly handles = new Set<HardwareSafetyHandles>();
  private readonly singletons: HardwareSafetySingletons;

  constructor(
    singletons: HardwareSafetySingletons = {
      wheelFfb,
      webHidFfb,
      dualSenseHid,
      dualSenseAudioHaptics,
      dualSenseBtHaptics,
    }
  ) {
    this.singletons = singletons;
  }

  /** Registers active session-scoped driver handles and returns an unregister function */
  register(handles: HardwareSafetyHandles): () => void {
    this.handles.add(handles);
    return () => {
      this.handles.delete(handles);
    };
  }

  /** Unregisters previously registered session-scoped driver handles */
  unregister(handles: HardwareSafetyHandles): void {
    this.handles.delete(handles);
  }

  /** Soft stop for focus loss, tab hide, or component unmount: zeros torque and silences all controller outputs */
  stopAllOutputs(): void {
    for (const h of this.handles) {
      safeCall(() => h.haptics?.stop());
      safeCall(() => h.dualSense?.stop());
    }
    safeCall(() => this.singletons.wheelFfb.stop());
    safeCall(() => this.singletons.dualSenseHid.quiet());
    safeCall(() => this.singletons.dualSenseAudioHaptics.silence());
    safeCall(() => this.singletons.dualSenseBtHaptics.silence());
  }

  /**
   * Synchronous fire-and-forget cutoff for pagehide or runtime error boundaries: stops worker FFB, sends immediate
   * WebHID wheel and DualSense emergency release reports, and silences all haptic synthesizers.
   */
  emergencyStopAllOutputs(): void {
    for (const h of this.handles) {
      safeCall(() => h.haptics?.stop());
      safeCall(() => h.dualSense?.stop());
      safeCall(() => h.simWorker?.post({ type: "ffb", op: "emergencyStop" }));
    }
    safeCall(() => this.singletons.wheelFfb.stop());
    safeCall(() => this.singletons.webHidFfb.emergencyStop());
    safeCall(() => this.singletons.dualSenseHid.release());
    safeCall(() => this.singletons.dualSenseAudioHaptics.silence());
    safeCall(() => this.singletons.dualSenseBtHaptics.silence());
  }
}

/** The page's single hardware safety coordinator */
export const hardwareSafety = new HardwareSafetyCoordinator();

export const registerHardwareSafetyHandles = (handles: HardwareSafetyHandles): (() => void) => hardwareSafety.register(handles);
export const unregisterHardwareSafetyHandles = (handles: HardwareSafetyHandles): void => hardwareSafety.unregister(handles);
export const stopAllOutputs = (): void => hardwareSafety.stopAllOutputs();
export const emergencyStopAllOutputs = (): void => hardwareSafety.emergencyStopAllOutputs();
