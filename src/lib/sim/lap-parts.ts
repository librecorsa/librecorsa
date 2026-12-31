import type * as THREE from 'three';

/**
 * RISE Motordrome's two laps share one model, and a few things in it belong to one lap only: the lines and barriers at
 * the two junctions, the boards beside them, the wall across the road the lap leaves out. Such a node says so in its
 * extras: `lap`, the id of its circuit. A barrier of one lap is not marked `collider: 'wall'` in the file, or every
 * reader of the file would put both laps' walls up; it says `lapCollider: 'wall'` instead.
 *
 * Takes the other laps' parts out of the loaded model and puts this lap's barriers up. A second call finds nothing
 * left to do, and a model without such parts stays as it is.
 */
export function keepOwnLapParts(root: THREE.Object3D, trackId: string): void {
  const others: THREE.Object3D[] = [];
  root.traverse((node) => {
    const { lap, lapCollider } = node.userData as { lap?: unknown; lapCollider?: unknown };
    if (typeof lap !== 'string') return;
    if (lap !== trackId) others.push(node);
    else if (lapCollider !== undefined && node.userData.collider === undefined) node.userData.collider = lapCollider;
  });
  for (const node of others) node.removeFromParent();
}
