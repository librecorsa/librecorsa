import type { ControlInputs } from "@/types/f1";
import { steeringRateMult, type SteeringAssistSettings, type SteeringSource } from "../sim/steering-assist";
import { DEFAULT_KEYBOARD_STEER, keyboardSteerSpeedRate, type KeyboardSteerProfile } from "./keyboard-steer";

/** Mirror DriverDevices::steering_inputs and SteeringAssist::pick_source on the command sent to V4. */
export class V4SteeringSource {
  source: SteeringSource = "direct";
  private ramp = 0;

  reset(): void {
    this.source = "direct";
    this.ramp = 0;
  }

  update(
    inputs: Partial<ControlInputs>,
    dt: number,
    speedMs: number,
    lockDeg: number,
    keyboard: SteeringAssistSettings["keyboard"],
    curve: KeyboardSteerProfile = DEFAULT_KEYBOARD_STEER
  ): SteeringSource {
    const key = Math.sign(inputs.kbSteer ?? 0);
    const pad = Math.abs(inputs.padSteer ?? 0);
    // A real rim bypasses the keys. With no key or pad, a nonzero analog
    // command has no keyboard field in Rust, so there is no return ramp.
    if (inputs.steerRim || (!key && !pad && inputs.analogSteer)) {
      this.reset();
    } else if (key) {
      this.source = "keyboard";
    } else if (pad && (this.source !== "keyboard" || (Math.abs(this.ramp) <= 1e-4 && pad > 0.05))) {
      this.source = "controller";
    }
    // At centre Rust keeps the last device. Only a moved stick needs to
    // wait for the key ramp. SmoothTowards(7, 1, -1, 1) is linear at 12.25/s.
    if (this.source === "keyboard") {
      const base = steeringRateMult(speedMs, lockDeg, 0.5, keyboard.rateIncreaseWithSpeed);
      const returning = Math.abs(this.ramp) - Math.sign(this.ramp) * key > 0;
      const rate = returning
        ? curve.returnRate * 1.5 * keyboard.returnScale
        : keyboardSteerSpeedRate(curve, speedMs) * keyboard.sensitivity * keyboard.riseScale;
      const step = 12.25 * base * rate * dt;
      this.ramp += Math.max(-step, Math.min(step, key - this.ramp));
    }
    return this.source;
  }
}

/** Discard the old pointer demand while a key steers, including its return to centre. */
export function rebaseMouse(mouse: { value: number; share: number | null }, source: SteeringSource | null, steering: number): void {
  if (source === "keyboard") {
    mouse.value = steering;
    mouse.share = null;
  }
}
