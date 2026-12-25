/**
 * A WebGPU device that only records what it is given, for suites that run three's own WebGPURenderer in Node: its
 * buffers hold the bytes written to them, everything else it makes answers every call with another of its kind.
 */

export interface FakeBuffer {
  label: string;
  size: number;
  bytes: Uint8Array;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
const flags = () => new Proxy({}, { get: (_t, k) => (typeof k === "string" ? 1 : undefined) });
Object.assign(globalThis, { GPUBufferUsage: flags(), GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 }, GPUTextureUsage: flags(), GPUMapMode: flags(), GPUColorWrite: flags(), GPURenderBundleEncoder: class {} });
(globalThis as { self?: unknown }).self ??= globalThis;
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= () => 0;
(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame ??= () => {};

/** Anything the device makes that nothing here reads: every call on it returns another */
export function blank(label = ""): unknown {
  const target = () => {};
  return new Proxy(target, {
    get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : k === "label" ? label : k === "width" || k === "height" ? 64 : blank(label)),
    set: () => true,
    apply: () => blank(label),
  });
}
/** Called with each write to a buffer: the buffer and how many bytes */
export const onWrite: { fn: ((buffer: FakeBuffer, bytes: number) => void) | null } = { fn: null };
const queue = {
  writeBuffer(buffer: FakeBuffer, offset: number, data: ArrayBuffer | ArrayBufferView, start = 0, size?: number) {
    const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
    const unit = (view as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
    const from = view.byteOffset + start * unit;
    const length = size !== undefined ? size * unit : view.byteLength - start * unit;
    buffer.bytes.set(new Uint8Array(view.buffer, from, length), offset);
    onWrite.fn?.(buffer, length);
  },
  submit() {},
  writeTexture() {},
  copyExternalImageToTexture() {},
  onSubmittedWorkDone: async () => {},
};
export const device = new Proxy(
  {
    features: new Set(["core-features-and-limits"]),
    limits: new Proxy({ maxUniformBufferBindingSize: 65536 } as Record<string, number>, { get: (t, k) => t[k as string] ?? 65536 }),
    lost: new Promise(() => {}),
    queue,
    pushErrorScope() {},
    popErrorScope: async () => null,
    createBuffer({ label, size }: { label: string; size: number }): FakeBuffer {
      const bytes = new Uint8Array(size);
      return { label: label ?? "", size, bytes, getMappedRange: () => bytes.buffer as ArrayBuffer, unmap() {}, destroy() {} };
    },
  } as Record<string, unknown>,
  { get: (t, k) => (k in t ? t[k as string] : k === "then" || typeof k === "symbol" ? undefined : blank(String(k))), set: (t, k, v) => ((t[k as string] = v), true) }
);
export const canvas = { width: 64, height: 64, style: {}, addEventListener() {}, removeEventListener() {}, getContext: () => blank("context") };
