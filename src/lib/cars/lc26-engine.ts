/**
 * Which TypeScript engine the LC26 model is built on: the rigid-body `VehiclePhysics` every other car is on
 * (`createLc26Sim`, the car of `Lc26Tune.ts`). `F1Physics2026`, the engine the car was first built on, is left for the
 * scripts that compare the two. No address and no choice saved in a browser asks for it: V4 drives every page, and a
 * race's cars can only be V4's when the page's own car is on the rigid-body engine.
 */
let rigidBody = true;
export function setLc26OnRigidBody(rigid: boolean): void {
  rigidBody = rigid;
}

export function lc26OnRigidBody(): boolean {
  return rigidBody;
}
