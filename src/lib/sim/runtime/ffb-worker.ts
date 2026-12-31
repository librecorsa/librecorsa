/** V4 supplies the complete wheel frame. Only WebHID playback needs a clock here. */
import type { HidApiLike } from "@/lib/input/webhid-ffb";
import type { SimCommand, SimEvent } from "./sim-protocol";
import { WorkerFfb, type FfbSocketLike } from "./worker-ffb";
import { createPacer, type Pacer } from "./worker-pacer";

type Command = Extract<SimCommand, { type: "ffb" | "shared" | "ping" }>;
const scope = self as unknown as {
  onmessage: (event: MessageEvent<Command>) => void;
  postMessage(event: SimEvent): void;
};
const wheel = new WorkerFfb(
  (event) => scope.postMessage(event),
  typeof WebSocket === "undefined" ? null : (url) => new WebSocket(url) as unknown as FfbSocketLike,
  { hid: (navigator as unknown as { hid?: HidApiLike }).hid }
);
let pacer: Pacer | null = null;

scope.onmessage = ({ data }) => {
  pacer?.received();
  try {
    if (data.type === "shared") {
      pacer = createPacer(data.words);
      wheel.setTimer(pacer.timer());
    } else if (data.type === "ping") {
      scope.postMessage({ type: "pong", id: data.id });
    } else {
      wheel.handleStandalone(data);
    }
  } catch (error) {
    wheel.handle({ type: "ffb", op: "emergencyStop" });
    wheel.dispose();
    pacer?.dispose();
    throw error;
  }
};
