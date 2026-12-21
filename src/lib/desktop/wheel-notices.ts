/**
 * Which notices a change of the wheel brings (DesktopIntegrations.tsx): a wheel plugged in, unplugged, or held by
 * another program. A wheel let go of after a drive is still plugged in and says nothing.
 */
import type { WheelView } from "./desktop-api";

export type WheelNotice = { kind: "connected"; name: string } | { kind: "disconnected" } | { kind: "busy" };

export function wheelNotices(prev: Pick<WheelView, "device" | "busy">, next: Pick<WheelView, "device" | "busy">): WheelNotice[] {
  const out: WheelNotice[] = [];
  if (next.device && next.device !== prev.device) out.push({ kind: "connected", name: next.device });
  else if (!next.device && prev.device) out.push({ kind: "disconnected" });
  if (next.busy && !prev.busy) out.push({ kind: "busy" });
  return out;
}
