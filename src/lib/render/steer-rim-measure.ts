import * as THREE from "three";

export interface SteerRimMeasurement {
  /** Centerline radius from the steering axis to the 9-and-3 grip center, in metres. */
  radiusM: number;
  /** Vertical offset of the 9-and-3 grip center in `steerNode`'s local frame (metres). */
  gripY: number;
  /** Depth offset along the steering column (+Z into the dash) in `steerNode`'s local frame (metres). */
  gripZ: number;
  /** Estimated grip tube cross-section radius (half thickness), in metres. */
  rimTubeRadiusM: number;
  /** True when rim geometry closes across both top and bottom in the same plane as the grips. */
  isRound: boolean;
  /** Left-hand (+X) 9-and-3 grip target in `steerNode`'s local frame. */
  leftGripLocal: THREE.Vector3;
  /** Right-hand (-X) 9-and-3 grip target in `steerNode`'s local frame. */
  rightGripLocal: THREE.Vector3;
  /** Total finite mesh vertices sampled under `steerNode`. */
  sampleCount: number;
}

const MIN_RADIUS_M = 0.105;
const MAX_RADIUS_M = 0.21;
const MIN_TUBE_RADIUS_M = 0.011;
const MAX_TUBE_RADIUS_M = 0.022;
const DEFAULT_TUBE_RADIUS_M = 0.016;
/** Maximum axial offset from the grip median Z still considered part of the grip cross-section (excludes rear paddles/stalks). */
const GRIP_Z_INLIER_TOL_M = 0.032;

function makeFallback(sampleCount = 0): SteerRimMeasurement {
  const radiusM = 0.145;
  const gripY = -0.01;
  const gripZ = -0.02;
  return {
    radiusM,
    gripY,
    gripZ,
    rimTubeRadiusM: DEFAULT_TUBE_RADIUS_M,
    isRound: true,
    leftGripLocal: new THREE.Vector3(radiusM, gripY, gripZ),
    rightGripLocal: new THREE.Vector3(-radiusM, gripY, gripZ),
    sampleCount,
  };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = THREE.MathUtils.clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return quantile(sorted, 0.5);
}

/**
 * Measure steering-wheel rim geometry in `steerNode`'s local coordinate frame
 * (+X left, +Y up, +Z along the steering column into the dash).
 *
 * Pure Three.js with no DOM or WebGL dependency so it runs identically in browser
 * render setup and headless Node verification scripts.
 */
export function measureSteerRim(steerNode: THREE.Object3D): SteerRimMeasurement {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const absXs: number[] = [];
  const tmp = new THREE.Vector3();

  const collect = (node: THREE.Object3D, acc: THREE.Matrix4, isRoot: boolean): void => {
    let next = acc;
    if (!isRoot) {
      if (node.matrixAutoUpdate) node.updateMatrix();
      next = new THREE.Matrix4().multiplyMatrices(acc, node.matrix);
    }

    const mesh = node as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      const pos = mesh.geometry.getAttribute("position");
      if (pos) {
        for (let i = 0; i < pos.count; i++) {
          tmp.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(next);
          if (!Number.isFinite(tmp.x) || !Number.isFinite(tmp.y) || !Number.isFinite(tmp.z)) continue;
          xs.push(tmp.x);
          ys.push(tmp.y);
          zs.push(tmp.z);
          absXs.push(Math.abs(tmp.x));
        }
      }
    }

    for (const child of node.children) {
      collect(child, next, false);
    }
  };

  collect(steerNode, new THREE.Matrix4(), true);

  const sampleCount = xs.length;
  if (sampleCount === 0) return makeFallback(0);

  const sortedAbsX = absXs.slice().sort((a, b) => a - b);
  const maxAbsX = sortedAbsX.length >= 50 ? quantile(sortedAbsX, 0.998) : sortedAbsX[sortedAbsX.length - 1];
  if (!(maxAbsX >= 0.04)) return makeFallback(sampleCount);

  // Outer lateral vertices exclude center hub/boss and steering column stalks.
  const outerThreshold = 0.72 * maxAbsX;
  const outerIdx: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    if (absXs[i] > outerThreshold) outerIdx.push(i);
  }
  if (outerIdx.length === 0) return makeFallback(sampleCount);

  // Outermost 9-and-3 handle band excludes dense faceplate buttons/rotaries that sit slightly inboard.
  const rimEdgeThreshold = 0.9 * maxAbsX;
  const wideThreshold = 0.85 * maxAbsX;
  const rimEdgeIdx: number[] = [];
  const wideIdx: number[] = [];
  for (let i = 0; i < outerIdx.length; i++) {
    const idx = outerIdx[i];
    if (absXs[idx] > wideThreshold) {
      wideIdx.push(idx);
      if (absXs[idx] > rimEdgeThreshold) rimEdgeIdx.push(idx);
    }
  }
  const gripBandIdx = rimEdgeIdx.length >= 8 ? rimEdgeIdx : wideIdx.length >= 8 ? wideIdx : outerIdx;

  // Reject rear paddles or column housings that extend out laterally but sit far behind the grip plane.
  const roughZ = median(gripBandIdx.map((i) => zs[i]));
  const zInliers = gripBandIdx.filter((i) => Math.abs(zs[i] - roughZ) <= GRIP_Z_INLIER_TOL_M);
  const cleanBandIdx = zInliers.length >= 8 ? zInliers : gripBandIdx;

  // Use the [q15, q85] vertical midpoint so dense bevels/dials near one end of a handle cannot pull gripY off center.
  const cleanYSorted = cleanBandIdx.map((i) => ys[i]).sort((a, b) => a - b);
  const gripY = 0.5 * (quantile(cleanYSorted, 0.15) + quantile(cleanYSorted, 0.85));

  const gripZSorted = cleanBandIdx.map((i) => zs[i]).sort((a, b) => a - b);
  const gripZ = quantile(gripZSorted, 0.5);

  // Half tube thickness from the cleaned grip cross-section depth span (clamped for safety).
  let rimTubeRadiusM = DEFAULT_TUBE_RADIUS_M;
  if (gripZSorted.length >= 8) {
    const zSpan = quantile(gripZSorted, 0.95) - quantile(gripZSorted, 0.05);
    if (zSpan > 0.004) {
      rimTubeRadiusM = THREE.MathUtils.clamp(0.5 * zSpan, MIN_TUBE_RADIUS_M, MAX_TUBE_RADIUS_M);
    }
  }

  // Grip centerline radius = outer lateral surface of the cleaned handle band minus tube half-thickness.
  const cleanAbsXSorted = cleanBandIdx.map((i) => absXs[i]).sort((a, b) => a - b);
  const outerEdgeX = quantile(cleanAbsXSorted, 0.98);
  const rawRadiusM = outerEdgeX - rimTubeRadiusM;
  const radiusM = THREE.MathUtils.clamp(rawRadiusM, MIN_RADIUS_M, MAX_RADIUS_M);

  // Round vs butterfly/yoke: require rim vertices near both top and bottom center
  // in roughly the same depth plane as the grips (ignores distant column stalks).
  const yLimit = 0.72 * radiusM;
  const xLimit = 0.35 * radiusM;
  const zTol = Math.max(0.055, rimTubeRadiusM * 3);
  let hasTop = false;
  let hasBottom = false;
  for (let i = 0; i < sampleCount; i++) {
    if (absXs[i] >= xLimit) continue;
    if (Math.abs(zs[i] - gripZ) > zTol) continue;
    const dy = ys[i] - gripY;
    if (dy > yLimit) hasTop = true;
    else if (dy < -yLimit) hasBottom = true;
    if (hasTop && hasBottom) break;
  }

  return {
    radiusM,
    gripY,
    gripZ,
    rimTubeRadiusM,
    isRound: hasTop && hasBottom,
    leftGripLocal: new THREE.Vector3(radiusM, gripY, gripZ),
    rightGripLocal: new THREE.Vector3(-radiusM, gripY, gripZ),
    sampleCount,
  };
}
