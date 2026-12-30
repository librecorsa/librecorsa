/** Saved replays packed and read in a worker (replay-file.worker.ts), on the page's thread where there is none */
import { decodeReplayFile, encodeReplayFile, ReplayFileError, REPLAY_FILE_LIMITS, type DecodedReplay, type ReplayEncodeInput, type ReplayFileErrorCode, type ReplayHeader } from "@/lib/sim/replay-file";
import { mobileClassGpu } from "@/lib/vr/headset";
import type { ReplayJob } from "./replay-file.worker";

function run<T>(job: ReplayJob, transfer: Transferable[], inline: () => Promise<T>): Promise<T> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./replay-file.worker.ts", import.meta.url), { type: "module", name: "librecorsa-replay-file" });
  } catch {
    return inline();
  }
  return new Promise<T>((resolve, reject) => {
    const done = () => worker.terminate();
    worker.onmessage = (e: MessageEvent<{ ok?: T; error?: ReplayFileErrorCode }>) => {
      done();
      if (e.data.ok !== undefined) resolve(e.data.ok);
      else reject(new ReplayFileError(e.data.error ?? "damaged"));
    };
    worker.onerror = (e) => {
      done();
      reject(new Error(`replay worker: ${e.message}`));
    };
    worker.postMessage(job, transfer);
  });
}

/** `input`'s parts must be the caller's own copies: they go to the worker and are gone */
export const encodeReplay = (input: ReplayEncodeInput): Promise<{ bytes: Uint8Array; header: ReplayHeader }> =>
  run({ kind: "encode", input }, input.parts.flatMap((p) => [p.times.buffer, p.data.buffer]), () => encodeReplayFile(input));

/** A file's recording, with the smaller cap on a phone. `bytes` stays the caller's */
export function decodeReplay(bytes: Uint8Array): Promise<DecodedReplay> {
  const maxCarFrames = mobileClassGpu() ? REPLAY_FILE_LIMITS.carFramesPhone : REPLAY_FILE_LIMITS.carFrames;
  return run({ kind: "decode", bytes, maxCarFrames }, [], () => decodeReplayFile(bytes, { maxCarFrames }));
}
