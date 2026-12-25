import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { TRACK_FLUX_HEIGHT as FLUX_H, TRACK_FLUX_ROW_META, TRACK_FLUX_WIDTH as FLUX_W } from "../v4-sab-bridge";

/*
 * The track's evolving surface on the GPU: rubber, wetness, marbles and standing water, from the sim's 64 track
 * sectors (v4-sab-bridge.ts packs them into a 64 × 4 RGBA float image, `TRACK_FLUX_*`).
 *
 * - WebGPU backend: the image goes up as a DataTexture and a compute pass (`textureStore`) expands it into a
 *   `StorageTexture` across the track (along the lap × across the road), dispatched with the synchronous
 *   `renderer.compute()`; `computeAsync()` is no completion fence in r187, and nothing here waits on the GPU.
 * - WebGL backend: no compute. The 64 × 4 DataTexture is sampled directly by the same TSL math.
 *
 * Along the lap the sectors are blended linearly in the shader, over the track's own `sector_count` (row 3), with the
 * last sector running into the first.
 *
 * Either way `sampleTrackFlux(sNorm, lateralNorm)` is the node a material reads: vec4(rubber, wetness, marbles,
 * standing water 0..1). `sNorm` is the distance along the lap 0..1; `lateralNorm` runs 0..1 across the road with the
 * racing line at 0.5. This module has no side effects: it is safe in a dynamically imported chunk.
 */

type N = any;

const { Fn, abs, float, instanceIndex, mix, smoothstep, texture, textureStore, uint, uniform, uvec2, vec2, vec4 } = TSL as N;

/** The track's sectors in an image: those row 3 marks (`sector_count`, at most 64) */
function sectorsIn(texels: Float32Array): number {
  let n = 0;
  const meta = TRACK_FLUX_ROW_META * FLUX_W * 4;
  for (let i = 0; i < FLUX_W; i++) if (texels[meta + i * 4] > 0.5) n++;
  return n;
}

/** Standing water (mm) that reads as 1 in the sampled `w` */
const WATER_FULL_MM = 3;
/** The racing line's half width and the edge of its fade, as a share of the road's half width */
const LINE_CORE = 0.08;
const LINE_EDGE = 0.32;

export interface TrackFluxOptions {
  /** The storage texture's size (texels a side) on WebGPU; 1024 unless given */
  resolution?: number;
}

export interface TrackFluxGpu {
  /** The compute path (WebGPU backend) is in use */
  readonly webgpu: boolean;
  /** What materials read: the storage texture on WebGPU, the 64 × 4 DataTexture on WebGL */
  readonly texture: THREE.Texture;
  /** The 64 × 4 image as uploaded, in half floats (v4-sab-bridge.ts `fluxTexels` is the usual source) */
  readonly dataTexture: THREE.DataTexture;
  /** 0..1 between the previous flux publish (0) and the newest (1): row 2's deltas ease the change in */
  readonly blend: { value: number };
  /** The track's sectors as the last image marked them (row 3): what `sNorm` spans */
  readonly sectorCount: { value: number };
  /** A node: the surface at (`sNorm`, `lateralNorm`) as vec4(rubber, wetness, marbles, standing water 0..1) */
  sampleTrackFlux(sNorm: N, lateralNorm: N): N;
  /**
   * After the bridge's `pollFlux()` returned true: copies `texels` (64 × 4 × 4 floats) and, on WebGPU, re-expands
   * the storage texture with one synchronous `renderer.compute()`
   */
  update(texels: Float32Array): void;
  /** Re-expands with the current image and blend (WebGPU; nothing on WebGL), e.g. once a frame while blending */
  refresh(): void;
  /** Builds the compute pipeline ahead of the first frame (WebGPU; resolves at once on WebGL) */
  warm(): Promise<void>;
  dispose(): void;
}

/** `renderer`: the WebGPURenderer (its backend decides the path); `texels`: the first image (copied) */
export function createTrackFlux(renderer: unknown, texels: Float32Array, opts: TrackFluxOptions = {}): TrackFluxGpu {
  if (texels.length !== FLUX_W * FLUX_H * 4) throw new RangeError(`the flux image needs ${FLUX_W * FLUX_H * 4} floats, got ${texels.length}`);
  const r = renderer as THREE.WebGPURenderer;
  const webgpu = (r?.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true;

  // Half floats: 32-bit float textures are not filterable everywhere (WebGPU without `float32-filterable`, some
  // WebGL2 phones), and the sampling here is linear
  const data = new Uint16Array(FLUX_W * FLUX_H * 4);
  const pack = (src: Float32Array): void => {
    for (let i = 0; i < data.length; i++) data[i] = THREE.DataUtils.toHalfFloat(src[i]);
  };
  pack(texels);
  const dataTexture = new THREE.DataTexture(data, FLUX_W, FLUX_H, THREE.RGBAFormat, THREE.HalfFloatType);
  // Texels are fetched one by one and blended here: the track may have fewer than 64 sectors, and its last runs into
  // its first, which no hardware wrap knows
  dataTexture.wrapS = THREE.ClampToEdgeWrapping;
  dataTexture.wrapT = THREE.ClampToEdgeWrapping;
  dataTexture.magFilter = THREE.NearestFilter;
  dataTexture.minFilter = THREE.NearestFilter;
  dataTexture.generateMipmaps = false;
  dataTexture.needsUpdate = true;

  const uBlend = uniform(1) as N;
  /** Sectors on this track (1 when the image has none: it is blank anyway) */
  const uCount = uniform(Math.max(1, sectorsIn(texels))) as N;
  const texel = (u: N, k: number): N => texture(dataTexture, vec2(u, float((k + 0.5) / FLUX_H)));
  /** Row k at sNorm, linear between the two nearest sector centres, the last sector wrapping into the first */
  const row = (sNorm: N, k: number): N => {
    const x = sNorm.fract().mul(uCount).sub(0.5);
    const xf = x.floor();
    const f = x.sub(xf);
    const i0 = xf.add(uCount).mod(uCount);
    const i1 = i0.add(1).mod(uCount);
    return mix(texel(i0.add(0.5).div(FLUX_W), k), texel(i1.add(0.5).div(FLUX_W), k), f);
  };

  /** The surface from the 64 × 4 image: the one formula both paths use */
  const fluxAt = (sNormIn: N, lateralNormIn: N): N => {
    // Numbers or nodes
    const sNorm = float(sNormIn);
    const lateralNorm = float(lateralNormIn);
    const surface = row(sNorm, 0);
    const water = row(sNorm, 1);
    const delta = row(sNorm, 2);
    // Ease from the previous publish's surface (now − delta) to the newest
    const eased = surface.sub(delta.mul(float(1).sub(uBlend)));
    const off = smoothstep(float(LINE_CORE), float(LINE_EDGE), abs(lateralNorm.sub(0.5)).mul(2));
    const rubber = eased.x.mul(float(1).sub(off));
    const wetness = mix(eased.y, eased.z, off);
    const marbles = eased.w.mul(off);
    const standing = water.y.div(WATER_FULL_MM).clamp(0, 1);
    return vec4(rubber.clamp(0, 1), wetness.clamp(0, 1), marbles.clamp(0, 1), standing);
  };

  if (!webgpu) {
    return {
      webgpu,
      texture: dataTexture,
      dataTexture,
      blend: uBlend,
      sectorCount: uCount,
      sampleTrackFlux: fluxAt,
      update(next) {
        pack(next);
        uCount.value = Math.max(1, sectorsIn(next));
        dataTexture.needsUpdate = true;
      },
      refresh() {},
      warm: () => Promise.resolve(),
      dispose() {
        dataTexture.dispose();
      },
    };
  }

  const res = Math.max(16, Math.min(4096, Math.round(opts.resolution ?? 1024)));
  const storageTexture = new THREE.StorageTexture(res, res);
  storageTexture.type = THREE.HalfFloatType;
  storageTexture.wrapS = THREE.RepeatWrapping;
  storageTexture.wrapT = THREE.ClampToEdgeWrapping;
  storageTexture.generateMipmaps = false;

  const expand = Fn(() => {
    const x = instanceIndex.mod(uint(res)).toVar();
    const y = instanceIndex.div(uint(res)).toVar();
    const sNorm = float(x).add(0.5).div(res);
    const lateralNorm = float(y).add(0.5).div(res);
    textureStore(storageTexture, uvec2(x, y), fluxAt(sNorm, lateralNorm)).toWriteOnly();
  })().compute(res * res) as THREE.ComputeNode;

  return {
    webgpu,
    texture: storageTexture,
    dataTexture,
    blend: uBlend,
    sectorCount: uCount,
    sampleTrackFlux: (sNorm: N, lateralNorm: N): N => texture(storageTexture, vec2(float(sNorm), float(lateralNorm))),
    update(next) {
      pack(next);
      uCount.value = Math.max(1, sectorsIn(next));
      dataTexture.needsUpdate = true;
      // Synchronous: recorded into this frame's work; no fence is wanted (the next draw reads it in order)
      r.compute(expand);
    },
    refresh() {
      r.compute(expand);
    },
    async warm() {
      const compile = (r as { compileComputeAsync?: (n: THREE.ComputeNode) => Promise<void> }).compileComputeAsync;
      if (typeof compile === "function") await compile.call(r, expand);
    },
    dispose() {
      dataTexture.dispose();
      storageTexture.dispose();
      (expand as { dispose?: () => void }).dispose?.();
    },
  };
}
