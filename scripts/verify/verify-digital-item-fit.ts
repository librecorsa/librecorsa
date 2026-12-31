/**
 * The bound on an Assetto Corsa wheel's texts (#480: a gear digit three times the height of its screen): digits are
 * never drawn taller than the surface under them.
 *   npx tsx scripts/verify/verify-digital-item-fit.ts
 *
 * Covers the rule and its measurement (src/lib/render/digital-item-fit.ts) on a wheel made here: a plate with a screen
 * on it. A digit too large that still lies on one surface is past that rule: the Vanwall's was, and its font's own
 * metrics size it (`atDrawnSize`). `AcDigitalItems` itself draws on a canvas and needs a browser; no ported car's model
 * is read (the Vanwall's is hosted sealed), so its gear item's numbers below are its mod's digital_instruments.ini's.
 */
import assert from "node:assert/strict";
import * as THREE from "three";
import { atDrawnSize, fontMetrics, quadCenterX, type AcDigitalItem } from "../../src/lib/render/ac-digital-items";
import {
  FIT_TOLERANCE,
  MIN_FIT_SCALE,
  fitGlyphToSurface,
  fitItemToSurface,
  surfaceCaster,
  surfaceMeshes,
  surfaceUnderGlyph,
} from "../../src/lib/render/digital-item-fit";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);

console.log("== The rule");
check("digits on their surface from top to bottom are left alone, and so are ones with no surface found", () => {
  assert.equal(fitGlyphToSurface({ bottom: 0, top: 0.01 }, { bottom: 0, top: 0.01 }), null);
  assert.equal(fitGlyphToSurface({ bottom: 0, top: 0.01 }, { bottom: 0.0005, top: 0.0095 }), null, "within the tolerance");
  assert.equal(fitGlyphToSurface({ bottom: 0, top: 0.01 }, null), null);
  assert.ok(FIT_TOLERANCE > 0.5 && FIT_TOLERANCE < 1);
});
check("digits taller than their surface take its height, centred on it", () => {
  const fit = fitGlyphToSurface({ bottom: 0, top: 0.037 }, { bottom: 0.012, top: 0.022 });
  assert.ok(fit);
  near(fit.scale, 10 / 37, 1e-9, "scale");
  near(fit.centerY, 0.017, 1e-9, "centre");
  assert.equal(fitGlyphToSurface({ bottom: 0, top: 1 }, { bottom: 0.5, top: 0.5001 })?.scale, MIN_FIT_SCALE, "never to nothing");
});

console.log("== The surface under the digits");
check("a flat screen that ends inside the digits' span is found to its edges", () => {
  // A screen from y = 4 mm to 14 mm at 1 mm deep; a plate 6 mm behind it below, nothing above
  const cast = (y: number) => (y >= 0.004 && y <= 0.014 ? 0.001 : y < 0.004 ? 0.007 : null);
  const s = surfaceUnderGlyph(cast, { bottom: -0.01, top: 0.03 });
  assert.ok(s);
  near(s.bottom, 0.004, 0.0002, "bottom");
  near(s.top, 0.014, 0.0002, "top");
});
check("a tilted screen and a window sunk a millimetre into its plate are one surface", () => {
  const tilted = surfaceUnderGlyph((y) => 0.002 + 0.08 * y, { bottom: 0, top: 0.02 });
  assert.deepEqual(tilted, { bottom: 0, top: 0.02 });
  // The BMW's cells: the screen 1 mm behind POSITION, the plate round it 0.3 mm
  const sunk = surfaceUnderGlyph((y) => (y > 0.003 && y < 0.009 ? 0.001 : 0.0003), { bottom: 0, top: 0.012 });
  assert.deepEqual(sunk, { bottom: 0, top: 0.012 });
});
check("no surface under the digits' middle: nothing is measured", () => {
  assert.equal(surfaceUnderGlyph(() => null, { bottom: 0, top: 0.01 }), null);
});

console.log("== On a wheel");
/**
 * A wheel: a screen 60 x 14 mm, 1 mm behind the node's plane, glass over it, on a hub face 6 mm further back that is
 * `faceH` tall (open air past it). `flush`: the face lies level with the screen instead
 */
function wheel(faceH = 0.2, flush = false) {
  const car = new THREE.Group();
  const steer = new THREE.Group();
  steer.name = "STEER";
  steer.position.set(0.3, 0.9, 0.4);
  steer.rotation.set(0.35, 0, 0);
  car.add(steer);
  const face = (w: number, h: number, z: number, y: number, name: string) => {
    // Facing the driver (-Z)
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial());
    m.rotation.y = Math.PI;
    m.position.set(0, y, z);
    m.name = name;
    steer.add(m);
    return m;
  };
  face(0.06, 0.014, 0.001, 0.01, "screen");
  face(0.2, faceH, flush ? 0.0015 : 0.007, 0.01, "face");
  const glass = face(0.06, 0.014, 0.0005, 0.01, "glass");
  (glass.material as THREE.MeshBasicMaterial).transparent = true;
  steer.updateWorldMatrix(true, true);
  return steer;
}
const IDENTITY = new THREE.Matrix4().toArray();
/** The screen's middle is 10 mm up the node; a digit of SIZE 12 mm on this line stands in it */
const LINE_Y = 0.01 - (0.22 + 0.34) * 0.012;
const gear = (size: number, over: Partial<AcDigitalItem> = {}): AcDigitalItem => ({
  attach: "STEER",
  frame: IDENTITY,
  type: "GEAR",
  position: [0, LINE_Y, 0],
  size,
  color: [1, 1, 1, 1],
  intensity: 1,
  font: "arial_big",
  align: "CENTER",
  ...over,
});
const fitted = (steer: THREE.Object3D, item: AcDigitalItem) =>
  fitItemToSurface(item, fontMetrics(item.font), surfaceCaster(steer, new THREE.Matrix4().fromArray(item.frame), surfaceMeshes(steer), quadCenterX(item), item.position[2]));
/** The digits' span, up the item's node */
const digits = (item: AcDigitalItem) => {
  const m = fontMetrics(item.font);
  return { bottom: item.position[1] + m.lift * item.size, top: item.position[1] + (m.lift + m.digitH) * item.size };
};

check("the glass over a screen is looked through, the screen and the face are surfaces", () => {
  assert.deepEqual(surfaceMeshes(wheel()).map((m) => m.name).sort(), ["face", "screen"]);
});
check("a gear digit that fits its screen is drawn as the mod sets it", () => {
  const item = gear(0.012);
  assert.equal(fitted(wheel(), item), item);
  assert.equal(fitted(wheel(0.03), item), item);
});
check("a digit whose middle is on the screen and that runs past its edges is drawn at the screen's height, inside it", () => {
  // Twice the size, on a line that keeps its middle on the screen: 16 mm of digit on a 14 mm screen, the face 6 mm back
  const item = gear(0.024, { position: [0, 0.01 - (0.22 + 0.34) * 0.024 + 0.004, 0] });
  const before = digits(item);
  assert.ok(before.top > 0.017 && before.bottom < 0.017, "it ran past the screen's top edge");
  const drawn = fitted(wheel(), item);
  assert.notEqual(drawn, item);
  const d = digits(drawn);
  assert.ok(d.top - d.bottom < before.top - before.bottom - 0.004, "smaller");
  assert.ok(d.bottom >= 0.003 - 0.0005 && d.top <= 0.017 + 0.0005, `inside the screen (${d.bottom} .. ${d.top})`);
  assert.equal(drawn.position[0], item.position[0]);
  assert.equal(drawn.type, "GEAR");
});
check("a gear digit 3.7 times too large that runs off the wheel's face is drawn on the face (#480's size)", () => {
  // The hub's face is 40 mm tall round the screen; the digit, 30 mm of it, stands 13 mm past its top edge
  const steer = wheel(0.04);
  const item = gear(0.012 * 3.7);
  const before = digits(item);
  assert.ok(before.top > 0.03 + 0.01, "it ran past the face's top edge");
  const drawn = fitted(steer, item);
  assert.notEqual(drawn, item);
  const d = digits(drawn);
  // Its middle stood on the face above the screen: that strip, from the screen's top edge to the face's, is its surface
  assert.ok(d.top <= 0.03 + 0.0005 && d.bottom >= 0.017 - 0.0005, `on the face (${d.bottom} .. ${d.top})`);
  near(d.top - d.bottom, 0.03 - 0.017, 0.001, "as tall as the strip of face it stood on");
});
check("the bound's limit: an oversized digit that still lies on one flat surface is not touched", () => {
  // The face level with the screen and wider than the digit is tall: the digit is too large for its screen and the
  // bound cannot tell. That takes the item's own numbers
  const item = gear(0.012 * 3.7);
  assert.equal(fitted(wheel(0.2, true), item), item);
});
check("on a parent node that carries a scale, the measure is in the node's own units", () => {
  const k = 3.7;
  // The node scaled 3.7 times about the screen's middle: a SIZE right for the screen is 3.7 times too tall on the wheel
  const frame = new THREE.Matrix4().makeTranslation(0, 0.01, 0).multiply(new THREE.Matrix4().makeScale(k, k, 1)).toArray();
  const item = gear(0.012, { frame, position: [0, -(0.22 + 0.34) * 0.012, 0] });
  const drawn = fitted(wheel(), item);
  assert.notEqual(drawn, item);
  const d = digits(drawn);
  near((d.top - d.bottom) * k, 0.014, 0.0008, "digit height on the wheel = the screen's");
  assert.equal(fitted(wheel(), gear(0.012 / k, { frame, position: [0, -(0.22 + 0.34) * (0.012 / k), 0] })).size, 0.012 / k, "one sized for the scale is left");
});
check("a text with nothing under it (a node off the wheel) is left as it is", () => {
  const item = gear(0.05, { position: [0.5, 0, 0] });
  assert.equal(fitted(wheel(), item), item);
});
check("a right-aligned text is measured under its box's middle, not at its POSITION", () => {
  const item = gear(0.012, { type: "SPEED", align: "RIGHT", position: [-0.02, 0.003, 0] });
  assert.ok(quadCenterX(item) > item.position[0], "the box runs from POSITION along +X of the node (the driver's left)");
  const left = gear(0.012, { type: "SPEED", align: "LEFT", position: [0.02, 0.003, 0] });
  assert.ok(quadCenterX(left) < left.position[0]);
  assert.equal(quadCenterX(gear(0.012)), 0);
});

console.log("== A font whose sheet leaves its cell mostly empty");
check("the Vanwall's gear is as tall as its sheet draws it, round its window's node", () => {
  // arial_hd's digits are the top fifth of its cell (rows 0.04 to 0.22 of it), so the item's SIZE of 68 mm, set 59 mm
  // under the node, draws a 12 mm digit with its middle on the node; drawn as a plain sans it was 46 mm
  const drawn = atDrawnSize(gear(0.068, { font: "arial_hd", position: [0.0008, -0.059, 0] }));
  const d = digits(drawn);
  near(d.top - d.bottom, 0.18 * 0.068, 0.0003, "height");
  near((d.top + d.bottom) / 2, 0, 0.0008, "middle");
  assert.equal(drawn.position[0], 0.0008);
});

console.log(`\n${passed} checks passed`);
