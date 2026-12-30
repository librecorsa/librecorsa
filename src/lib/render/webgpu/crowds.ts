import type * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep, previousFromPlaced } from "./material-hooks";
// Types only: the uniforms come in as the patch's argument
import type { CrowdUniforms } from "../crowds";

/*
 * The crowd figure's rig on WebGPU (crowds.ts RIG_GLSL, the same maths line for line): the instance's place, facing,
 * pose and colours from its instanced attributes, the time, the nearest cars and the night share from the GLSL side's
 * own `{ value }` objects.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; three checks the graphs
type N = any;

const {
  abs,
  atan,
  attribute,
  cameraPosition,
  clamp,
  cos,
  cross,
  distance,
  floor,
  float,
  fract,
  length,
  max,
  mix,
  normalLocal,
  normalize,
  pow,
  reference,
  select,
  sin,
  smoothstep,
  step,
  varying,
  vec2,
  vec3,
  vec4,
} = TSL as N;

const hash = (n: N): N => fract(sin(n).mul(43758.5453));
const rotX = (v: N, a: N): N => {
  const c = cos(a), s = sin(a);
  return vec3(v.x, v.y.mul(c).sub(v.z.mul(s)), v.y.mul(s).add(v.z.mul(c)));
};
const rotY = (v: N, a: N): N => {
  const c = cos(a), s = sin(a);
  return vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.x.negate().mul(s).add(v.z.mul(c)));
};
const rotZ = (v: N, a: N): N => {
  const c = cos(a), s = sin(a);
  return vec3(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)), v.z);
};
const is = (x: N, k: number): N => float(1.0).sub(step(0.1, abs(x.sub(k))));
const within = (x: N, a: number, b: number): N => step(a, x).mul(float(1.0).sub(step(b, x)));
const not = (x: N): N => float(1.0).sub(x);
const sum = (...parts: N[]): N => parts.reduce((a, b) => a.add(b));

registerNodePatch("crowd-figure", (material, ...args) => {
  const u = args[0] as CrowdUniforms;
  const uTime = reference("value", "float", u.uCrowdTime);
  const uNight = reference("value", "float", u.uCrowdNight);
  const uCheer = reference("value", "float", u.uCrowdCheer);
  const uCheerLate = reference("value", "float", u.uCrowdCheerLate);
  const uNear = reference("value", "vec4", u.uCrowdNear);
  const cars = u.uCrowdCars.value.map((v) => reference("value", "vec4", { value: v }));

  const aPlace = attribute("aPlace", "vec4");
  const aLook = attribute("aLook", "vec4");
  const aCol = attribute("aCol", "vec4");
  const aRig = attribute("aRig", "vec4");
  const position = attribute("position", "vec3");
  const normal = attribute("normal", "vec3");

  const part = aRig.x;
  const tone = floor(aRig.y).toVar();
  const seed = aLook.x;
  const mode = aLook.y;
  const base = aPlace.xyz;
  const yaw = aPlace.w;
  const t = uTime.add(seed.mul(37.0)).toVar();
  // The nearest car
  let d: N = float(1e4);
  let toCar: N = vec3(0.0, 0.0, 1.0);
  for (const c of cars) {
    const dv = c.xyz.sub(base);
    const dd = length(dv).add(float(1.0).sub(c.w).mul(1e4));
    const nearer = dd.lessThan(d);
    toCar = select(nearer, dv, toCar);
    d = select(nearer, dd, d);
  }
  d = d.toVar();
  toCar = toCar.toVar();
  const passing = not(smoothstep(12.0, 80.0, d)).toVar();
  const excite = clamp(passing.add(uCheer), 0.0, 1.0).toVar();
  const thr = hash(seed.mul(91.7)).toVar();
  const marshal = is(mode, 2.0);
  const flashOnly = is(mode, 3.0);
  const seated = is(mode, 0.0);
  const standing = is(mode, 1.0).toVar();
  const react = clamp(excite.sub(thr.mul(0.7)).mul(2.5), 0.0, 1.0).mul(not(marshal)).toVar();
  const stand = react.mul(step(0.35, fract(seed.mul(5.3))));
  const sitAmt = seated.mul(not(stand)).toVar();
  const anim = floor(fract(seed.mul(13.1)).mul(4.0));
  const clap = is(anim, 0.0).mul(react);
  const wave = is(anim, 1.0).mul(react);
  const cheer = is(anim, 2.0).mul(react).toVar();
  // Each arm: the upper arm forward (negative) and out to its side, the forearm forward, out and in across the chest.
  // Idle standing hangs and sways, seated rests the forearms on the lap
  const idleAx = mix(sin(t.mul(0.7)).mul(0.05), -0.35, sitAmt);
  const idleFx = mix(-0.15, -1.1, sitAmt);
  const clapOsc = sin(t.mul(15.0)).mul(0.5).add(0.5);
  const shake = sin(t.mul(7.0)).mul(0.2).mul(cheer).toVar();
  const upperL0 = vec2(mix(idleAx, -0.8, clap), cheer.mul(2.7).add(0.08)).toVar();
  const upperR0 = vec2(upperL0.x, upperL0.y.add(wave.mul(2.5)));
  const foreL0 = vec3(mix(idleFx, -0.6, clap), shake.negate(), clapOsc.mul(0.35).add(0.5).mul(clap)).toVar();
  const foreR0 = vec3(foreL0.x, shake.add(sin(t.mul(9.0)).mul(0.4).mul(wave)), foreL0.z);
  const jump0 = max(0.0, sin(t.mul(8.5))).mul(0.1).mul(cheer).mul(not(sitAmt));
  // The head follows the nearest car
  const ld = rotY(toCar, yaw.negate()).toVar();
  const watch = not(smoothstep(60.0, 250.0, d)).toVar();
  const hy0 = clamp(atan(ld.x, ld.z), -1.3, 1.3).mul(watch).toVar();

  // By the road. Their temperament, the pose they wait in, how late they are to a cheer, their pace
  const who = fract(vec4(13.1, 7.9, 3.7, 19.1).mul(seed)).toVar();
  const pace = mix(0.8, 1.2, who.w).toVar();
  const lone = step(0.5, who.w);
  // A car going by stirs half of them, a small cheer a quarter, a whole one nearly all. Most who stir clap at first,
  // and the more there is to cheer the more of them have their arms up. Some film it
  const level = clamp(passing.mul(0.5).add(mix(uCheer, uCheerLate, who.z)), 0.0, 1.0).toVar();
  const bold = level.mul(level).toVar();
  const films = step(0.78, who.x);
  const stir = smoothstep(0.0, 0.08, level.mul(1.1).sub(0.04).sub(thr.mul(mix(1.0, 0.6, films)))).toVar();
  const film = stir.mul(films).toVar();
  const armsUp = stir.mul(not(smoothstep(-0.03, 0.03, who.x.sub(0.06).sub(bold.mul(0.44))))).toVar();
  const waves = stir.mul(not(smoothstep(-0.03, 0.03, who.x.sub(0.24).sub(bold.mul(0.36))))).sub(armsUp).toVar();
  const claps = stir.sub(film).sub(armsUp).sub(waves).toVar();
  // The others watch, and while nothing comes they wait: a pose is kept for a quarter of a minute
  const turn = t.mul(0.06).add(who.y).toVar();
  const held = smoothstep(0.0, 0.07, fract(turn)).mul(not(smoothstep(0.93, 1.0, fract(turn)))).mul(not(stir)).toVar();
  const pose = hash(floor(turn).add(seed.mul(1.7))).toVar();
  const folds = held.mul(within(pose, 0.0, 0.26)).toVar();
  const hips = held.mul(within(pose, 0.26, 0.38)).toVar();
  const pockets = held.mul(within(pose, 0.38, 0.52)).toVar();
  const reads = held.mul(within(pose, 0.52, 0.66)).mul(not(watch)).toVar();
  const talks = held.mul(within(pose, 0.66, 0.86)).mul(not(watch)).toVar();
  const phone = max(film, reads).mul(standing).toVar();
  // (an arm that goes up alone is the left one with half of them; a phone is in the right hand)
  const mirror = step(0.5, fract(seed.mul(53.3))).mul(not(step(0.001, phone))).mul(standing);
  const fist = armsUp.mul(standing);
  // Arms go up, come half down and go up again, each in their own time
  const lift = mix(1.1, 2.05, smoothstep(0.1, 0.6, sin(t.mul(1.9).mul(pace)).mul(0.5).add(0.5))).toVar();
  const high = mix(0.85, 1.5, who.y).toVar();
  const osc = sin(t.mul(14.0).mul(pace)).mul(0.5).add(0.5);
  const two = not(lone).toVar();
  const hangL = sum(folds, hips.mul(two), pockets, claps, armsUp.mul(two), film.mul(two)).oneMinus();
  const hangR = sum(folds, hips, pockets, reads, talks, claps, armsUp, waves, film).oneMinus();
  const hangU = vec2(sin(t.mul(0.7)).mul(0.04), 0.09).toVar();
  const hangF = vec3(-0.22, -0.03, 0.15);
  const pumping = vec3(-0.2, float(3.15).sub(lift).add(sin(t.mul(6.0).mul(pace)).mul(0.14)), 0.0).toVar();
  const clapping = vec3(-1.3, 0.0, osc.mul(0.3).add(0.42)).toVar();
  const upperL1 = sum(
    hangU.mul(hangL), vec2(-0.46, 0.06).mul(folds), vec2(0.3, 0.72).mul(hips.mul(two)), vec2(0.14, 0.2).mul(pockets), vec2(-0.5, 0.1).mul(claps),
    vec2(-0.2, lift).mul(armsUp.mul(two)), vec2(-1.0, 0.1).mul(film.mul(two))
  );
  const upperR1 = sum(
    hangU.mul(hangR), vec2(-0.56, 0.08).mul(folds), vec2(0.3, 0.72).mul(hips), vec2(0.14, 0.2).mul(pockets), vec2(-0.4, 0.06).mul(reads),
    vec2(-0.3, 0.12).mul(talks), vec2(-0.5, 0.1).mul(claps), vec2(-0.2, lift).mul(armsUp), vec2(-0.45, high).mul(waves), vec2(-1.0, 0.1).mul(film)
  );
  const foreL1 = sum(
    hangF.mul(hangL), vec3(-1.25, 0.0, 1.2).mul(folds), vec3(-0.25, -1.5, 0.0).mul(hips.mul(two)), vec3(-0.5, -0.3, 0.0).mul(pockets),
    clapping.mul(claps), pumping.mul(armsUp.mul(two)), vec3(-1.35, 0.0, 0.55).mul(film.mul(two))
  );
  const foreR1 = sum(
    hangF.mul(hangR), vec3(-1.4, 0.0, 1.2).mul(folds), vec3(-0.25, -1.5, 0.0).mul(hips), vec3(-0.5, -0.3, 0.0).mul(pockets), vec3(-1.35, 0.0, 0.5).mul(reads),
    vec3(sin(t.mul(1.7)).mul(sin(t.mul(0.9))).mul(0.3).sub(1.15), 0.0, sin(t.mul(1.3)).mul(0.3).add(0.25)).mul(talks),
    clapping.mul(claps), pumping.mul(armsUp),
    vec3(0.1, float(3.1).sub(high).add(sin(t.mul(7.5).mul(pace)).mul(0.38)), 0.0).mul(waves), vec3(-1.35, 0.0, 0.55).mul(film)
  );
  const jump1 = max(0.0, sin(t.mul(8.5).mul(pace))).mul(0.07).mul(armsUp).mul(two).mul(smoothstep(0.5, 0.9, level));
  // Watching the car, or else looking about, at the phone, at a neighbour
  const glance = t.mul(0.21).toVar();
  const about = mix(hash(floor(glance).add(seed)), hash(floor(glance).add(1.0).add(seed)), smoothstep(0.8, 1.0, fract(glance))).sub(0.5);
  const hy1 = mix(hy0.add(about.mul(1.5).mul(not(watch)).mul(not(reads))), select(who.x.lessThan(0.5), float(-1.0), float(1.0)), talks);
  const hx1 = sum(
    watch.mul(clamp(atan(aLook.z.mul(1.6).sub(toCar.y).sub(0.7), length(toCar.xz)), -0.35, 0.45)),
    reads.mul(0.55), sin(t.mul(2.3)).mul(0.07).mul(talks), armsUp.mul(-0.12)
  );
  const lean1 = stir.mul(0.05).add(who.z.sub(0.5).mul(0.07));

  const byRoad = standing.greaterThan(0.5);
  const upperL = select(byRoad, upperL1, upperL0);
  const upperR = select(byRoad, upperR1, upperR0);
  const foreL = select(byRoad, foreL1, foreL0);
  const foreR = select(byRoad, foreR1, foreR0);
  const jump = select(byRoad, jump1, jump0);
  const hy = select(byRoad, hy1, hy0).toVar();
  const hx = hx1.mul(standing);
  const lean = select(byRoad, lean1, react.mul(0.08));
  // Their weight goes from one foot to the other
  const shift = clamp(sin(t.mul(0.4).mul(pace)).mul(1.7), -1.0, 1.0).mul(standing).toVar();

  const torsoYaw = hy.mul(0.35).mul(not(sitAmt.mul(0.5)));
  // Which part this vertex is
  const isRight = is(part, 4.0).add(is(part, 5.0)).add(is(part, 8.0)).add(is(part, 9.0)).toVar();
  const isArm = step(1.5, part).mul(step(part, 5.5)).toVar();
  const isHead = is(part, 1.0).toVar();
  const isLeg = step(5.5, part).mul(step(part, 9.5)).toVar();
  const isShin = is(part, 7.0).add(is(part, 9.0)).toVar();
  const isFlash = step(9.5, part).toVar();
  // (the share of its joint's turn a vertex takes, and of the torso's: the near figure bends smoothly)
  const isFore = is(part, 3.0).add(is(part, 5.0)).mul(aRig.z);
  const upper = aRig.w;
  const sx = mix(-1.0, 1.0, isRight).toVar();
  const other = abs(isRight.sub(mirror)).toVar();
  const ua = mix(upperL, upperR, other).mul(vec2(1.0, sx)).mul(isArm).toVar();
  const fa = mix(foreL, foreR, other).mul(vec3(1.0, sx, sx.negate())).mul(isFore).toVar();
  // (the foot with no weight on it stands with its knee bent)
  const loose = max(0.0, sx.negate().mul(shift));
  const thighA = sitAmt.mul(-1.45).sub(loose.mul(0.2)).mul(isLeg);
  const shinA = sitAmt.mul(1.45).add(loose.mul(0.38)).mul(isShin).mul(aRig.z);
  const turned = hy.mul(isHead).mul(aRig.z);
  const nodded = hx.mul(isHead).mul(aRig.z);
  // Who they are: a woman, long hair, a hat (a cap or a straw one), a dress or shorts, long sleeves, an open jacket
  const nearFigure = step(aLook.w, -0.5).toVar();
  const slim = max(standing, nearFigure).toVar();
  const woman = standing.mul(step(fract(seed.mul(11.3)), 0.42)).toVar();
  const longHair = woman.mul(step(0.25, fract(seed.mul(17.9))));
  const hat = standing.mul(step(0.72, fract(seed.mul(4.3)))).toVar();
  const cap = step(0.5, fract(seed.mul(8.7))).toVar();
  const legs = fract(seed.mul(6.1));
  const dress = woman.mul(step(0.7, legs)).toVar();
  const shorts = max(dress, standing.mul(step(0.72, legs))).mul(isShin).toVar();
  const sleeves = standing.mul(step(0.45, fract(seed.mul(19.3)))).mul(not(dress)).toVar();
  const jacket = sleeves.mul(step(0.5, fract(seed.mul(23.9)))).toVar();
  const child = standing.mul(not(smoothstep(0.66, 0.86, aLook.z))).toVar();
  const girth = mix(1.0, mix(0.9, 1.14, fract(seed.mul(27.7))).sub(woman.mul(0.04)), standing).toVar();
  // What they don't have closes up to a point. No phone is drawn far off
  const off = distance(uNear.xyz, base).toVar();
  const gone = sum(
    is(tone, 7.0).add(is(tone, 8.0)).mul(not(hat)),
    is(tone, 9.0).mul(not(longHair)),
    is(tone, 12.0).mul(not(dress)),
    is(tone, 10.0).mul(not(step(0.3, phone).mul(step(off, 40.0))))
  );
  // The peak of a cap is in front only, and dips
  const peak = is(tone, 8.0).mul(cap);
  const ahead = smoothstep(0.55, 0.95, position.z.div(max(length(position.xz), 0.001)));
  const top = cap.mul(is(tone, 7.0)).mul(step(1.75, position.y)).toVar();
  const brim = mix(1.0, mix(0.54, 0.98, ahead), peak).mul(not(top.mul(0.2)));
  // Fingers closed to a fist
  const closed = fist.mul(nearFigure).mul(isArm).mul(is(tone, 0.0)).mul(step(position.y, 0.87)).toVar();
  const y = position.y.sub(peak.mul(ahead).mul(0.012)).sub(top.mul(0.008)).sub(closed.mul(position.y.sub(0.87)).mul(0.38)).toVar();
  // Their shoulders, waist and hips
  const isTorso = is(part, 0.0);
  const waist = smoothstep(0.95, 1.12, y).mul(-0.13).add(0.05).add(smoothstep(1.12, 1.3, y).mul(0.01));
  // (under a skirt the shirt has no hem)
  const tuck = not(dress.mul(isTorso).mul(nearFigure).mul(not(is(tone, 12.0))).mul(not(smoothstep(0.98, 1.1, y))).mul(0.2)).toVar();
  const z = position.z.mul(brim).mul(not(closed.mul(0.15)));
  const bust = woman.mul(isTorso).mul(nearFigure).mul(0.022).mul(step(0.0, z)).mul(smoothstep(1.12, 1.26, y)).mul(not(smoothstep(1.28, 1.4, y)));
  const armX = mix(0.245, mix(0.19, 0.172, woman), slim).toVar();
  const x = position.x.add(position.x.sub(sx.mul(0.245)).mul(closed).mul(0.9)).mul(brim).mul(woman.mul(isTorso).mul(waist).add(1.0)).mul(tuck).add(sx.mul(armX.sub(0.245)).mul(isArm));
  // The near figure fills out inside the far one as the camera comes up, then the far one thins away inside it
  const comes = clamp(uNear.w.sub(off).div(uNear.w.mul(0.18).add(0.001)), 0.0, 1.0).mul(standing.add(marshal));
  const filled = clamp(mix(float(2.0).sub(comes.mul(2.0)), comes.mul(2.0), nearFigure), 0.0, 1.0);
  const axis = sx.mul(armX.mul(isArm).add(isLeg.mul(0.09)));
  // By the road the far figure's boxes taper to shoulders, a chin, wrists and ankles, a straw hat widens to its brim,
  // and their light goes round them
  const soft = standing.mul(not(nearFigure)).mul(not(isFlash)).toVar();
  const isHair = is(tone, 3.0).toVar();
  const highEnd = sum(isTorso.mul(step(1.4, y)), isHead.mul(step(1.7, y)).mul(mix(1.0, step(1.76, y), isHair)), isArm.mul(step(1.4, y)));
  const lowEnd = sum(isHead.mul(not(isHair)).mul(step(y, 1.52)), isArm.mul(step(y, 0.84)), isShin.mul(step(y, 0.01)));
  const hatBrim = isHair.mul(hat).mul(not(cap)).mul(step(y, 1.73));
  const thick = filled.mul(not(soft.mul(sum(highEnd.mul(mix(0.27, 0.34, isHair)), lowEnd.mul(mix(0.34, 0.26, isHead)), hatBrim.mul(-0.5))))).toVar();
  // (its hair comes down behind)
  const mop = soft.mul(isHair).mul(not(hat)).toVar();
  const down = mop.mul(step(y, 1.73)).mul(longHair.mul(0.2).add(0.1)).add(soft.mul(isHead).mul(not(isHair)).mul(step(1.7, y)).mul(0.025));
  const behind = mop.mul(0.04);
  const narrow = mix(1.0, girth, isHead);
  const nape = vec3(0.0, 1.5, 0.0);
  const built = vec3(mix(axis, x, thick).div(narrow), y.sub(down), z.sub(behind).add(bust).mul(tuck).mul(thick).div(narrow)).toVar();
  // (a child's head is as big as a grown-up's)
  let p: N = mix(mix(built, nape.add(built.sub(nape).mul(child.mul(0.32).add(1.0))), isHead), nape, gone).toVar();
  let n: N = normalize(mix(normal, vec3(x.sub(axis), 0.0, z.sub(behind)).mul(9.0), soft.mul(0.5).mul(not(abs(normal.y))))).toVar();
  const elbow = vec3(armX.mul(sx), 1.13, 0.0);
  const shoulder = vec3(armX.mul(sx), 1.42, 0.0);
  const neck = vec3(0.0, 1.5, 0.0);
  const hipC = vec3(0.0, 0.9, 0.0);
  const knee = vec3(sx.mul(0.09), 0.48, 0.0);
  const hip = vec3(sx.mul(0.09), 0.92, 0.0);
  p = elbow.add(rotY(rotZ(rotX(p.sub(elbow), fa.x), fa.y), fa.z)).toVar();
  n = rotY(rotZ(rotX(n, fa.x), fa.y), fa.z).toVar();
  p = shoulder.add(rotZ(rotX(p.sub(shoulder), ua.x), ua.y)).toVar();
  n = rotZ(rotX(n, ua.x), ua.y).toVar();
  // (a shoulder goes up with its arm)
  p = p.add(vec3(0.0, smoothstep(1.0, 2.2, abs(ua.y)).mul(0.035).mul(slim), 0.0));
  p = neck.add(rotY(rotX(p.sub(neck), nodded), turned)).toVar();
  n = rotY(rotX(n, nodded), turned).toVar();
  p = hipC.add(rotY(rotX(p.sub(hipC), lean.mul(upper)), torsoYaw.mul(upper))).toVar();
  n = rotY(rotX(n, lean.mul(upper)), torsoYaw.mul(upper)).toVar();
  p = knee.add(rotX(p.sub(knee), shinA)).toVar();
  n = rotX(n, shinA).toVar();
  p = hip.add(rotX(p.sub(hip), thighA)).toVar();
  n = rotX(n, thighA).toVar();
  p = p.add(vec3(0.0, jump.sub(sitAmt.mul(0.8)), sitAmt.mul(-0.12))).toVar();
  p = p.add(vec3(shift.mul(clamp(p.y.div(0.9), 0.0, 1.0).mul(0.035).sub(smoothstep(0.95, 1.5, p.y).mul(0.02))), 0.0, 0.0));
  // Only the flash of a flash point: the figure collapses to a point
  p = p.mul(not(flashOnly)).mul(vec3(girth, 1.0, girth));
  const scale = aLook.z;
  const body = base.add(rotY(p.mul(scale), yaw));
  // The camera flash: a small diamond facing the camera, at the head, for a moment. By day none at all: the hash is
  // exactly 0 once in a few hundred times, which is not under a rate of 0 but passes the step
  const slot = floor(uTime.mul(12.0).add(seed.mul(7.0)));
  const rate = uNight.mul(aLook.w).mul(excite.mul(0.025).add(0.0015)).toVar();
  const on = step(hash(slot.mul(1.37).add(seed.mul(113.0))), rate).mul(step(1e-6, rate)).toVar();
  const fc = base.add(rotY(vec3(0.0, float(1.62).sub(sitAmt.mul(0.8)), 0.28).mul(scale).mul(not(flashOnly)), yaw)).toVar();
  const toCam = normalize(cameraPosition.sub(fc)).toVar();
  const right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam).add(vec3(1e-4, 0.0, 0.0)));
  const up = cross(toCam, right);
  const size = on.mul(0.07).mul(length(cameraPosition.sub(fc)).div(45.0).add(1.0));
  const flash = fc.add(right.mul(position.x).add(up.mul(position.y)).mul(size));
  const outPos = mix(body, flash, isFlash);
  const outNrm = normalize(mix(rotY(n, yaw), toCam, isFlash));
  // Colours: skin, shirt, trousers, hair (marshals all orange)
  const skin = mix(vec3(0.63, 0.42, 0.3), vec3(0.12, 0.06, 0.035), pow(hash(seed.mul(3.1)), standing.mul(1.5).add(1.0))).toVar();
  // By the road, in summer: jeans, chinos, grey, black and white; straw hats and caps
  const w = aCol.w;
  const jeans = mix(vec3(0.016, 0.03, 0.075), vec3(0.09, 0.15, 0.26), fract(w.mul(9.0)));
  const plain = mix(
    mix(mix(vec3(0.33, 0.26, 0.16), vec3(0.12, 0.12, 0.125), step(0.64, w)), vec3(0.016, 0.016, 0.018), step(0.8, w)),
    vec3(0.6, 0.58, 0.52),
    step(0.93, w)
  );
  const seatedTrousers = select(w.greaterThan(1.5), aCol.xyz, mix(vec3(0.02, 0.03, 0.06), vec3(0.35, 0.3, 0.22), w));
  const trousers = mix(mix(mix(seatedTrousers, mix(jeans, plain, step(0.48, w)), standing), aCol.xyz, dress), skin, shorts);
  const capHue = fract(seed.mul(41.3));
  const capColor = mix(
    mix(mix(vec3(0.012, 0.018, 0.05), vec3(0.7, 0.7, 0.67), step(0.35, capHue)), vec3(0.24, 0.2, 0.12), step(0.6, capHue)),
    vec3(0.03, 0.065, 0.04),
    step(0.85, capHue)
  );
  const hatColor = mix(mix(vec3(0.6, 0.47, 0.27), vec3(0.62, 0.58, 0.5), step(0.6, capHue)), capColor, cap).toVar();
  // (the far figure's hair is its hat too)
  const hair = mix(
    mix(mix(vec3(0.01, 0.008, 0.006), vec3(0.35, 0.22, 0.08), pow(hash(seed.mul(5.7)), 3.0)), vec3(0.3, 0.29, 0.28), standing.mul(step(0.8, fract(seed.mul(33.1))))),
    hatColor,
    hat.mul(not(nearFigure))
  );
  const under = mix(aCol.xyz, mix(vec3(0.7, 0.7, 0.68), vec3(0.28, 0.4, 0.58), step(0.6, fract(seed.mul(43.7)))), jacket);
  const shoes = mix(vec3(0.03, 0.022, 0.017), vec3(0.55, 0.55, 0.53), standing.mul(step(0.68, fract(seed.mul(47.9)))));
  const col = sum(
    skin.mul(is(tone, 0.0)),
    aCol.xyz.mul(is(tone, 1.0).add(is(tone, 12.0))),
    trousers.mul(is(tone, 2.0)),
    hair.mul(is(tone, 3.0).add(is(tone, 9.0))),
    shoes.mul(is(tone, 5.0)),
    mix(skin, aCol.xyz, sleeves).mul(is(tone, 6.0)),
    hatColor.mul(is(tone, 7.0).add(is(tone, 8.0))),
    vec3(0.05, 0.06, 0.075).mul(is(tone, 10.0)),
    under.mul(is(tone, 11.0))
  );
  const vColor = varying(col.mul(not(fract(aRig.y))).mul(not(isFlash)), "vCrowdColor");
  const vFlash = varying(isFlash.mul(on), "vCrowdFlash");
  // What the fragment draws on it: 1 to 4 a face (with sunglasses, a beard, both), 5 cloth, 6 stripes, 7 checks
  const face = sum(step(0.66, fract(seed.mul(29.7))), not(woman).mul(step(child, 0.01)).mul(step(0.68, fract(seed.mul(31.1)))).mul(2.0), float(1.0));
  const pattern = fract(seed.mul(37.7));
  const shirt = sum(is(tone, 1.0), is(tone, 11.0), is(tone, 12.0), is(tone, 6.0).mul(sleeves)).mul(not(jacket)).mul(standing);
  const cloth = shirt.mul(within(pattern, 0.0, 0.09).add(within(pattern, 0.09, 0.2).mul(2.0))).add(5.0);
  const bare = max(is(tone, 6.0).mul(not(sleeves)), is(tone, 2.0).mul(shorts));
  const drawn = is(tone, 0.0)
    .mul(isHead)
    .mul(face)
    .add(sum(is(tone, 1.0), is(tone, 2.0), is(tone, 6.0), is(tone, 11.0), is(tone, 12.0)).mul(not(bare)).mul(cloth));
  const vAt = varying(vec4(position, drawn.mul(nearFigure)), "vCrowdAt");

  const m = material as unknown as { positionNode: N; colorNode: N; emissiveNode: N };
  m.positionNode = outPos;
  m.colorNode = vec4(crowdDrawn(vColor, vAt), 1.0);
  m.emissiveNode = vec3(40.0, 38.0, 35.0).mul(vFlash);
  hookStep(material as unknown as THREE.Material, "setupPosition", { after: () => void normalLocal.assign(outNrm) });
  previousFromPlaced(material as unknown as THREE.Material);
});

/** What the near figure has drawn on it: its face, the folds and the pattern of its clothes (crowds.ts DETAIL_GLSL) */
function crowdDrawn(plain: N, vAt: N): N {
  const spot = (v: N, rx: number, ry: number): N => not(smoothstep(0.65, 1.0, length(v.div(vec2(rx, ry)))));
  const kind = floor(vAt.w.add(0.5)).toVar();
  const p = vAt.xyz;
  // A face
  const front = smoothstep(0.03, 0.06, p.z).toVar();
  const glasses = step(1.5, kind).sub(step(2.5, kind)).add(step(3.5, kind));
  const e = vec2(abs(p.x).sub(0.031), p.y.sub(1.642)).toVar();
  let c: N = plain.mul(not(front.mul(0.2).mul(spot(e, 0.026, 0.017))));
  c = mix(c, vec3(0.42, 0.4, 0.38), front.mul(0.55).mul(spot(e, 0.0145, 0.0062)));
  c = mix(c, vec3(0.02, 0.014, 0.01), front.mul(spot(e, 0.0062, 0.0062)));
  c = c.mul(not(front.mul(0.65).mul(spot(e.sub(vec2(0.002, 0.0185)), 0.021, 0.0045))));
  c = c.mul(not(front.mul(0.3).mul(spot(vec2(p.x, p.y.sub(1.6)), 0.018, 0.006)))).toVar();
  const beard = step(2.5, kind).mul(smoothstep(0.0, 0.03, p.z)).mul(not(smoothstep(1.585, 1.605, p.y.sub(abs(p.x).mul(0.5)).add(0.02)))).mul(step(1.52, p.y));
  c = mix(c, c.mul(vec3(0.3, 0.26, 0.24)), beard.mul(0.85)).toVar();
  c = mix(c, c.mul(vec3(0.6, 0.36, 0.34)), front.mul(spot(vec2(p.x, p.y.sub(1.575)), 0.025, 0.0062)));
  const lens = max(spot(e.sub(vec2(0.003, -0.002)), 0.029, 0.021), step(abs(p.y.sub(1.65)), 0.0035).mul(step(0.0, p.z)));
  const face = mix(c, vec3(0.012, 0.012, 0.014), glasses.mul(lens));
  // Cloth
  const stripe = smoothstep(-0.15, 0.15, sin(p.y.mul(130.0)));
  const across = smoothstep(-0.15, 0.15, sin(p.x.mul(150.0)));
  const fold = sin(sum(p.y.mul(34.0), p.x.mul(26.0), sin(p.x.mul(17.0).sub(p.z.mul(21.0))).mul(2.0))).mul(sin(sum(p.y.mul(7.0), p.x.mul(-23.0), p.z.mul(15.0))));
  const cloth = plain
    .mul(not(is(kind, 6.0).mul(0.4).mul(stripe)))
    .mul(not(is(kind, 7.0).mul(0.22).mul(stripe.add(across))))
    .mul(fold.mul(0.075).add(1.0));
  return select(kind.lessThan(0.5), plain, select(kind.lessThan(4.5), face, cloth));
}
