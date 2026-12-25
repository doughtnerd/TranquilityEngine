/**
 * The shader graph's WGSL helper library (ADR 0047, 0551): the functions a node's WGSL may call, by name. A node asks
 * for one through `EmitContext.helper`; the compiler adds it, with the helpers it needs first, to the stage's
 * declarations. The node library (`nodes.ts`) names helpers; this module holds their text. Fog graphs (ADR 0676) use
 * the KSL twins in `kslHelpers.ts`; Noise 3D is written once there and translated to WGSL here.
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { NOISE3D_KSL } from "./kslHelpers";

/** The helpers names a node can ask for (`EmitContext.helper`). */
export type HelperName = "random" | "valueNoise" | "simpleNoise" | "gradientNoise" | "voronoi" | "hsv" | "rotate" | "mainLight" | "tangentFrame" | "noise3D" | "parallaxOcclusion";

/**
 * Helper functions in WGSL, hand-written. WGSL has no overloading, so `mod` is spelled out as
 * `x - y * floor(x / y)`, `?:` is `select`, and every function is typed. The light helpers read the
 * scene's main light (`uMycoMainLightDir`, `uMycoMainLightColor`).
 */
export const HELPERS_WGSL: Record<HelperName, string> = {
  random: `fn mycoRandom(uv: vec2f) -> f32 { return fract(sin(dot(uv, vec2f(12.9898, 78.233))) * 43758.5453); }`,
  valueNoise: `fn mycoValueNoise(uv: vec2f) -> f32 {
  let i: vec2f = floor(uv);
  var f: vec2f = fract(uv);
  f = f * f * (3.0 - 2.0 * f);
  let a: f32 = mycoRandom(i);
  let b: f32 = mycoRandom(i + vec2f(1.0, 0.0));
  let c: f32 = mycoRandom(i + vec2f(0.0, 1.0));
  let d: f32 = mycoRandom(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}`,
  simpleNoise: `fn mycoSimpleNoise(uv: vec2f, scale: f32) -> f32 {
  var t: f32 = 0.0;
  for (var i: i32 = 0; i < 3; i++) {
    let freq: f32 = pow(2.0, f32(i));
    let amp: f32 = pow(0.5, f32(3 - i));
    t += mycoValueNoise(uv * scale / freq) * amp;
  }
  return t;
}`,
  gradientNoise: `fn mycoMod289(x: f32) -> f32 { return x - 289.0 * floor(x / 289.0); }
fn mycoGradientDir(pIn: vec2f) -> vec2f {
  let p: vec2f = pIn - 289.0 * floor(pIn / 289.0);
  var x: f32 = mycoMod289((34.0 * p.x + 1.0) * p.x) + p.y;
  x = mycoMod289((34.0 * x + 1.0) * x);
  x = fract(x / 41.0) * 2.0 - 1.0;
  return normalize(vec2f(x - floor(x + 0.5), abs(x) - 0.5));
}
fn mycoGradientNoise(uv: vec2f, scale: f32) -> f32 {
  let p: vec2f = uv * scale;
  let ip: vec2f = floor(p);
  var fp: vec2f = fract(p);
  let d00: f32 = dot(mycoGradientDir(ip), fp);
  let d01: f32 = dot(mycoGradientDir(ip + vec2f(0.0, 1.0)), fp - vec2f(0.0, 1.0));
  let d10: f32 = dot(mycoGradientDir(ip + vec2f(1.0, 0.0)), fp - vec2f(1.0, 0.0));
  let d11: f32 = dot(mycoGradientDir(ip + vec2f(1.0, 1.0)), fp - vec2f(1.0, 1.0));
  fp = fp * fp * fp * (fp * (fp * 6.0 - 15.0) + 10.0);
  return mix(mix(d00, d01, fp.y), mix(d10, d11, fp.y), fp.x) + 0.5;
}`,
  voronoi: `fn mycoVoronoiOffset(uvIn: vec2f, offset: f32) -> vec2f {
  let m: mat2x2f = mat2x2f(15.27, 47.63, 99.41, 89.98);
  let uv: vec2f = fract(sin(m * uvIn) * 46839.32);
  return vec2f(sin(uv.y * offset) * 0.5 + 0.5, cos(uv.x * offset) * 0.5 + 0.5);
}
fn mycoVoronoi(uv: vec2f, angleOffset: f32, cellDensity: f32) -> vec2f {
  let g: vec2f = floor(uv * cellDensity);
  let f: vec2f = fract(uv * cellDensity);
  var best: f32 = 8.0;
  var cell: f32 = 0.0;
  for (var y: i32 = -1; y <= 1; y++) {
    for (var x: i32 = -1; x <= 1; x++) {
      let lattice: vec2f = vec2f(f32(x), f32(y));
      let o: vec2f = mycoVoronoiOffset(lattice + g, angleOffset);
      let d: f32 = distance(lattice + o, f);
      if (d < best) { best = d; cell = o.x; }
    }
  }
  return vec2f(best, cell);
}`,
  hsv: `fn mycoRgbToHsv(c: vec3f) -> vec3f {
  let K: vec4f = vec4f(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  let p: vec4f = mix(vec4f(c.bg, K.wz), vec4f(c.gb, K.xy), step(c.b, c.g));
  let q: vec4f = mix(vec4f(p.xyw, c.r), vec4f(c.r, p.yzx), step(p.x, c.r));
  let d: f32 = q.x - min(q.w, q.y);
  let e: f32 = 1.0e-10;
  return vec3f(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
fn mycoHsvToRgb(c: vec3f) -> vec3f {
  let K: vec4f = vec4f(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p: vec3f = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3f(0.0), vec3f(1.0)), c.y);
}`,
  rotate: `fn mycoRotate(uv: vec2f, center: vec2f, r: f32) -> vec2f {
  let d: vec2f = uv - center;
  let s: f32 = sin(r);
  let c: f32 = cos(r);
  return vec2f(d.x * c - d.y * s, d.x * s + d.y * c) + center;
}`,
  // The Babylon backend binds the main light (the first shadow-casting directional light, else
  // the first directional one) as uniforms; Babylon's own light0 is whatever light the mesh lists first.
  mainLight: `fn mycoMainLightDirection() -> vec3f {
  return normalize(uniforms.uMycoMainLightDir);
}
fn mycoMainLightColor() -> vec3f {
  return uniforms.uMycoMainLightColor;
}`,
  tangentFrame: `fn mycoTangentFrame(eyePos: vec3f, n: vec3f, uv: vec2f) -> mat3x3f {
  let q0: vec3f = dpdx(eyePos);
  let q1: vec3f = dpdy(eyePos);
  let st0: vec2f = dpdx(uv);
  let st1: vec2f = dpdy(uv);
  let q1perp: vec3f = cross(n, q1); // left-handed order (ADR 0164)
  let q0perp: vec3f = cross(q0, n);
  let T: vec3f = q1perp * st0.x + q0perp * st1.x;
  let B: vec3f = q1perp * st0.y + q0perp * st1.y;
  let det: f32 = max(dot(T, T), dot(B, B));
  let scale: f32 = select(inverseSqrt(det), 0.0, det == 0.0);
  return mat3x3f(T * scale, B * scale, n);
}`,
  // ADR 0676: written once in KSL (fog graphs run it there), so every target's Noise 3D is the same noise.
  noise3D: shaderSource(NOISE3D_KSL).text("wgsl").trimEnd(),
  // ADR 0691 §1: parallax occlusion (Tatarchuk 2006). The view in tangent space, a march down from the top (height 1)
  // in up to 64 steps of the height map's red until the ray is below the surface, then the crossing between the last two
  // samples. Gradients are taken once, outside the loop, so the samples stay legal in non-uniform control flow and
  // keep the surface's mip level.
  parallaxOcclusion: `fn mycoParallaxOcclusion(t: texture_2d<f32>, s: sampler, uv: vec2f, tbn: mat3x3f, viewDir: vec3f, scale: f32, steps: f32) -> vec2f {
  let v: vec3f = transpose(tbn) * normalize(viewDir);
  let n: f32 = clamp(floor(steps), 1.0, 64.0);
  let gx: vec2f = dpdx(uv);
  let gy: vec2f = dpdy(uv);
  let stepUv: vec2f = v.xy / max(v.z, 0.05) * scale / n;
  let stepH: f32 = 1.0 / n;
  var ray: f32 = 1.0;
  var at: vec2f = uv;
  var h: f32 = textureSampleGrad(t, s, at, gx, gy).r;
  var lastH: f32 = h;
  for (var i: i32 = 0; i < 64; i++) {
    if (f32(i) >= n || h >= ray) { break; }
    lastH = h;
    at = at - stepUv;
    ray = ray - stepH;
    h = textureSampleGrad(t, s, at, gx, gy).r;
  }
  let below: f32 = h - ray;
  let above: f32 = (ray + stepH) - lastH;
  let w: f32 = select(clamp(below / (below + above), 0.0, 1.0), 0.0, below + above <= 0.0);
  return mix(at, at + stepUv, w);
}`,
};

/** Helpers each helper needs first. */
export const HELPER_DEPS: Partial<Record<HelperName, HelperName[]>> = { valueNoise: ["random"], simpleNoise: ["valueNoise"], parallaxOcclusion: ["tangentFrame"] };

/** `names` with the helpers each needs, those first, each once (the order a listing of their text needs). */
export function helperOrder(names: Iterable<HelperName>): HelperName[] {
  const out: HelperName[] = [];
  const add = (h: HelperName) => {
    if (out.includes(h)) return;
    for (const dep of HELPER_DEPS[h] ?? []) add(dep);
    out.push(h);
  };
  for (const h of names) add(h);
  return out;
}
