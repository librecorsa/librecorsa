import * as THREE from "three";
import { perCarCopiesMade } from "./car-pool-source";

/**
 * Cached flat view of a tracked car subtree (player rig, opponent rig, or FX container).
 * Rebuilt only when the subtree is mutated (`childadded` / `childremoved`), a per-car material
 * copy is created (`perCarCopiesMade()`), or an in-place material assignment calls `markCarDirty()`.
 */
export interface CarTreeSnapshot {
  readonly root: THREE.Object3D;
  readonly revision: number;
  readonly meshes: readonly THREE.Mesh[];
  readonly standardMaterials: readonly THREE.MeshStandardMaterial[];
}

interface ChildEvent {
  child: THREE.Object3D;
}

interface CarTreeEntry {
  root: THREE.Object3D;
  revision: number;
  dirty: boolean;
  meshes: THREE.Mesh[];
  standardMaterials: THREE.MeshStandardMaterial[];
  watched: Set<THREE.Object3D>;
  onChildAdded: (e: ChildEvent) => void;
  onChildRemoved: (e: ChildEvent) => void;
}

/**
 * Shared event-driven registry for car scene-graph subtrees.
 * Eliminates periodic timer/frame-interval `root.traverse()` scans across render subsystems
 * (`car-surface`, `car-reflection-probe`, `car-lamp-light`, `opponent-instanced-pool`, and
 * `drive-session` probe-grid patching).
 */
export class CarTreeRegistry {
  private readonly entries = new Map<THREE.Object3D, CarTreeEntry>();
  private seenCopies = perCarCopiesMade();
  private refreshes = 0;

  /** Total number of subtree rebuilds performed by this registry (diagnostics and tests). */
  get refreshCount(): number {
    return this.refreshes;
  }

  /** Starts observing `root` (and all its descendants) for structural changes. Idempotent. */
  track(root: THREE.Object3D): void {
    if (this.entries.has(root)) return;
    const entry: CarTreeEntry = {
      root,
      revision: 0,
      dirty: true,
      meshes: [],
      standardMaterials: [],
      watched: new Set(),
      onChildAdded: (e: ChildEvent) => {
        entry.dirty = true;
        if (e.child) this.watchSubtree(entry, e.child);
      },
      onChildRemoved: (e: ChildEvent) => {
        entry.dirty = true;
        if (e.child) this.unwatchSubtree(entry, e.child);
      },
    };
    this.entries.set(root, entry);
    this.watchSubtree(entry, root);
  }

  /** Stops observing `root`, detaching all `childadded`/`childremoved` listeners and releasing cached refs. */
  untrack(root: THREE.Object3D): void {
    const entry = this.entries.get(root);
    if (!entry) return;
    for (const obj of entry.watched) {
      obj.removeEventListener("childadded", entry.onChildAdded as unknown as THREE.EventListener<object, "childadded", THREE.Object3D>);
      obj.removeEventListener("childremoved", entry.onChildRemoved as unknown as THREE.EventListener<object, "childremoved", THREE.Object3D>);
    }
    entry.watched.clear();
    entry.meshes.length = 0;
    entry.standardMaterials.length = 0;
    this.entries.delete(root);
  }

  /** True if `root` is currently tracked by this registry. */
  isTracked(root: THREE.Object3D): boolean {
    return this.entries.has(root);
  }

  /** All currently tracked roots. */
  trackedRoots(): THREE.Object3D[] {
    return [...this.entries.keys()];
  }

  /**
   * Marks the tracked car root(s) containing `rootOrNode` dirty (e.g. after an in-place
   * `mesh.material = ...` assignment that neither adds a child nor calls `markPerCarCopy()`).
   * Walks up `parent` so both an opponent rig root and a parent container (such as `visualFx.group`)
   * are marked dirty when both are tracked.
   */
  markCarDirty(rootOrNode: THREE.Object3D): void {
    if (this.entries.size === 0) return;
    for (let o: THREE.Object3D | null = rootOrNode; o; o = o.parent) {
      const entry = this.entries.get(o);
      if (entry) entry.dirty = true;
    }
  }

  /** True if any tracked root has pending structural or material changes. */
  hasDirty(): boolean {
    this.syncCopies();
    for (const entry of this.entries.values()) {
      if (entry.dirty) return true;
    }
    return false;
  }

  /** Refreshes any currently dirty tracked roots so `hasDirty()` becomes false. */
  refreshDirty(): void {
    this.syncCopies();
    for (const entry of this.entries.values()) {
      if (entry.dirty) this.rebuild(entry);
    }
  }

  /**
   * Returns the up-to-date cached snapshot for `root`.
   * Auto-tracks `root` if not yet tracked; rebuilds only when `root` is dirty (or `perCarCopiesMade()` changed).
   */
  snapshot(root: THREE.Object3D): CarTreeSnapshot {
    let entry = this.entries.get(root);
    if (!entry) {
      this.track(root);
      entry = this.entries.get(root)!;
    }
    this.syncCopies();
    if (entry.dirty) this.rebuild(entry);
    return entry;
  }

  /** Releases all listeners and cached references across all tracked roots. */
  dispose(): void {
    for (const root of [...this.entries.keys()]) this.untrack(root);
    this.seenCopies = perCarCopiesMade();
  }

  private syncCopies(): void {
    const copies = perCarCopiesMade();
    if (copies === this.seenCopies) return;
    this.seenCopies = copies;
    for (const entry of this.entries.values()) entry.dirty = true;
  }

  private watchSubtree(entry: CarTreeEntry, node: THREE.Object3D): void {
    if (!entry.watched.has(node)) {
      entry.watched.add(node);
      node.addEventListener("childadded", entry.onChildAdded as unknown as THREE.EventListener<object, "childadded", THREE.Object3D>);
      node.addEventListener("childremoved", entry.onChildRemoved as unknown as THREE.EventListener<object, "childremoved", THREE.Object3D>);
    }
    const children = node.children;
    for (let i = 0; i < children.length; i++) this.watchSubtree(entry, children[i]);
  }

  private unwatchSubtree(entry: CarTreeEntry, node: THREE.Object3D): void {
    if (entry.watched.delete(node)) {
      node.removeEventListener("childadded", entry.onChildAdded as unknown as THREE.EventListener<object, "childadded", THREE.Object3D>);
      node.removeEventListener("childremoved", entry.onChildRemoved as unknown as THREE.EventListener<object, "childremoved", THREE.Object3D>);
    }
    const children = node.children;
    for (let i = 0; i < children.length; i++) this.unwatchSubtree(entry, children[i]);
  }

  private collectNode(entry: CarTreeEntry, node: THREE.Object3D, seen: Set<THREE.MeshStandardMaterial>): void {
    if (node !== entry.root) {
      const nested = this.entries.get(node);
      if (nested) {
        if (nested.dirty) this.rebuild(nested);
        const nm = nested.meshes;
        for (let i = 0; i < nm.length; i++) entry.meshes.push(nm[i]);
        const ns = nested.standardMaterials;
        for (let i = 0; i < ns.length; i++) {
          const m = ns[i];
          if (!seen.has(m)) {
            seen.add(m);
            entry.standardMaterials.push(m);
          }
        }
        return;
      }
    }
    if (!entry.watched.has(node)) {
      entry.watched.add(node);
      node.addEventListener("childadded", entry.onChildAdded as unknown as THREE.EventListener<object, "childadded", THREE.Object3D>);
      node.addEventListener("childremoved", entry.onChildRemoved as unknown as THREE.EventListener<object, "childremoved", THREE.Object3D>);
    }
    const mesh = node as THREE.Mesh;
    if (mesh.isMesh) {
      entry.meshes.push(mesh);
      const mat = mesh.material;
      if (Array.isArray(mat)) {
        for (let i = 0; i < mat.length; i++) {
          const m = mat[i] as THREE.MeshStandardMaterial | null | undefined;
          if (m && m.isMeshStandardMaterial && !seen.has(m)) {
            seen.add(m);
            entry.standardMaterials.push(m);
          }
        }
      } else if (mat) {
        const m = mat as THREE.MeshStandardMaterial;
        if (m.isMeshStandardMaterial && !seen.has(m)) {
          seen.add(m);
          entry.standardMaterials.push(m);
        }
      }
    }
    const children = node.children;
    for (let i = 0; i < children.length; i++) {
      this.collectNode(entry, children[i], seen);
    }
  }

  private rebuild(entry: CarTreeEntry): void {
    entry.meshes.length = 0;
    entry.standardMaterials.length = 0;
    const seen = new Set<THREE.MeshStandardMaterial>();
    this.collectNode(entry, entry.root, seen);
    entry.dirty = false;
    entry.revision++;
    this.refreshes++;
  }
}

/** Shared default registry used across car render subsystems and drive sessions. */
export const carTreeRegistry = new CarTreeRegistry();

/** Marks the tracked car root(s) containing `rootOrNode` dirty after an in-place material assignment. */
export function markCarDirty(rootOrNode: THREE.Object3D): void {
  carTreeRegistry.markCarDirty(rootOrNode);
}
