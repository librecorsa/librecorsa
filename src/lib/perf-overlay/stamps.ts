/**
 * How long the graphics card was busy with the passes of a WebGPU timestamp read-back: the union of their begin to end
 * stamps, not their sum, which is what three reads. An Apple GPU runs passes over each other (a later pass's vertex
 * work starts while an earlier one still shades), so each pass's stamps span the others': the 45 passes of an Ultra
 * frame summed to 325 ms in 17 ms frames, their union was 17 ms, and 6 ms at a quarter of the pixels.
 */

/**
 * The union (ms) of the passes in `words`: pairs of 64-bit nanosecond stamps, each read as two 32-bit halves (no
 * BigInt is made). `starts` and `ends` are the caller's room to sort in. Null without a pass
 */
export function unionMs(words: Uint32Array, starts: Float64Array, ends: Float64Array): number | null {
  const baseLo = words[0];
  const baseHi = words[1];
  let n = 0;
  for (let i = 0; i + 3 < words.length && n < starts.length; i += 4) {
    // (a stamp never written reads 0)
    if ((words[i] === 0 && words[i + 1] === 0) || (words[i + 2] === 0 && words[i + 3] === 0)) continue;
    const start = ((words[i + 1] - baseHi) * 4294967296 + (words[i] - baseLo)) / 1e6;
    const end = ((words[i + 3] - baseHi) * 4294967296 + (words[i + 2] - baseLo)) / 1e6;
    if (end < start) continue;
    starts[n] = start;
    ends[n] = end;
    n++;
  }
  if (n === 0) return null;
  starts.subarray(0, n).sort();
  ends.subarray(0, n).sort();
  let total = 0;
  let open = 0;
  let from = 0;
  for (let s = 0, e = 0; e < n; ) {
    if (s < n && starts[s] <= ends[e]) {
      if (open++ === 0) from = starts[s];
      s++;
    } else {
      if (--open === 0) total += ends[e] - from;
      e++;
    }
  }
  return total;
}
