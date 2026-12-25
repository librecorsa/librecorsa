import type * as THREE from "three";

/** What loads a texture, and the name it is shared under */
export interface TextureSource {
  key: string;
  load: () => Promise<THREE.Texture | null>;
}

/**
 * Livery textures, loaded once each and shared by every car that wears them. One that no car wears any more stays for as
 * long as it is among the last `spares` taken off (a player going back and forth between two liveries). Then it is let
 * go, its GPU copy and its picture both: otherwise each livery tried on stayed in the GPU's memory until the page closed.
 */
export class WornTextures {
  private readonly held = new Map<string, { tex: Promise<THREE.Texture | null>; wearers: number }>();
  /** Those no car wears, the longest off first */
  private readonly off = new Set<string>();

  constructor(private readonly spares: number) {}

  /** The textures held, worn or spare */
  get size(): number {
    return this.held.size;
  }

  /** One more car wears it: `takeOff` when that car stops wearing it, or never came to */
  putOn({ key, load }: TextureSource): Promise<THREE.Texture | null> {
    let h = this.held.get(key);
    if (!h) this.held.set(key, (h = { tex: load(), wearers: 0 }));
    h.wearers++;
    this.off.delete(key);
    return h.tex;
  }

  /** One car fewer wears it */
  takeOff(key: string): void {
    const h = this.held.get(key);
    if (!h || h.wearers === 0 || --h.wearers > 0) return;
    this.off.add(key);
    for (const oldest of this.off) {
      if (this.off.size <= this.spares) break;
      this.off.delete(oldest);
      const { tex } = this.held.get(oldest)!;
      this.held.delete(oldest);
      void tex.then((t) => t?.dispose());
    }
  }

  /** Lets go of every texture; settles once they are off the GPU */
  async clear(): Promise<void> {
    const all = [...this.held.values()];
    this.held.clear();
    this.off.clear();
    for (const { tex } of all) (await tex)?.dispose();
  }
}
