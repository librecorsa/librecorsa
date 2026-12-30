/** Packs and reads saved replays off the page's thread (replay-codec.ts): one job, then the page ends it */
import { decodeReplayFile, encodeReplayFile, ReplayFileError, type ReplayEncodeInput } from "@/lib/sim/replay-file";

export type ReplayJob = { kind: "encode"; input: ReplayEncodeInput } | { kind: "decode"; bytes: Uint8Array; maxCarFrames: number };

const scope = self as unknown as Worker;
// Loaded: only now are the recording's own buffers handed over (replay-codec.ts)
scope.postMessage({ up: true });

scope.onmessage = async (event: MessageEvent<ReplayJob>) => {
  const job = event.data;
  try {
    if (job.kind === "encode") {
      const made = await encodeReplayFile(job.input);
      scope.postMessage({ ok: made }, [made.bytes.buffer]);
    } else {
      const read = await decodeReplayFile(job.bytes, { maxCarFrames: job.maxCarFrames });
      scope.postMessage({ ok: read }, read.parts.flatMap((p) => [p.times.buffer, p.data.buffer]));
    }
  } catch (err) {
    scope.postMessage({ error: err instanceof ReplayFileError ? err.code : "damaged" });
  }
};
