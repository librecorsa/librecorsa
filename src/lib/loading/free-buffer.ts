/**
 * Frees a buffer's memory now, rather than at some later garbage collection: a circuit loads in hundreds of megabytes,
 * and what waits to be collected counts towards the limit a phone closes the page at. The buffer must not be read
 * again. A browser without `transfer` (Safari before 17.4) leaves it to its collector, as before.
 */
export function freeBuffer(buffer: ArrayBufferLike | null | undefined): void {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) return;
  (buffer as ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }).transfer?.(0);
}
