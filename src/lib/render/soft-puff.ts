/**
 * A soft puff's shape on a camera-facing quad: round and wispy, nothing at the rim. Tyre smoke and dust
 * (sim/visual-fx.ts) and a car's exhaust smoke (car-ext-particles.ts) draw it; webgpu/effects.ts has the node twin.
 * `q` runs from the quad's middle, -0.5..0.5.
 */
export const PUFF_SHAPE_GLSL = /* glsl */ `
float puffHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float puffNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(puffHash(i), puffHash(i + vec2(1.0, 0.0)), f.x), mix(puffHash(i + vec2(0.0, 1.0)), puffHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float puffShape(vec2 q) {
  float r = length(q) * 2.0;
  if (r >= 1.0) return 0.0;
  float body = 1.0 - smoothstep(0.15, 1.0, r);
  float wisp = 0.55 * puffNoise(q * 5.0 + 3.1) + 0.45 * puffNoise(q * 11.0 - 1.7);
  return body * body * (0.45 + 0.75 * wisp);
}
`;
