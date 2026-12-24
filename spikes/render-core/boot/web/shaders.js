// Generates large, distinct WGSL fragment shaders (an "uber shader" of ~1,500 lines) that share scene.wgsl's vertex stage and interface.
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const f = (x) => x.toFixed(4);
export const FUNCS = 44;

export function genWgsl(seed, funcs = FUNCS) {
  const r = rng(seed);
  const L = [];
  L.push(`struct U { mvp: mat4x4<f32>, light: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) off: vec4<f32>, @location(3) col: vec4<f32>,
};
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec3<f32> };
const SEED: f32 = ${f(seed % 9973)};
@vertex fn vs(i: VIn) -> VOut {
  var o: VOut;
  o.p = u.mvp * vec4<f32>(i.pos * i.off.w + i.off.xyz, 1.0);
  o.n = i.nrm; o.c = i.col.rgb;
  return o;
}`);
  for (let i = 0; i < funcs; i++) {
    const it = 1 + Math.floor(r() * 4), flag = r() < 0.5 ? 'true' : 'false';
    L.push(`
fn dist_${i}(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + ${f(r() * 0.2)};
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + ${f(1e-4 + r() * 1e-3)});
}
fn geo_${i}(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * ${f(0.125 + r() * 0.05)};
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_${i}(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, ${f(4 + r())});
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < ${it}; k = k + 1) {
    let w = f32(k) * ${f(r())} + ${f(r())};
    acc = acc + fres * (dist_${i}(n, h, rough + w * 0.01) * geo_${i}(nv, nl, rough)) / (4.0 * nv * nl + ${f(0.01 + r() * 0.02)});
    acc = acc + albedo * nl * ${f(r() * 0.3)} * sin(w + SEED);
  }
  if (${flag}) {
    acc = acc * ${f(0.5 + r())} + sin(acc * ${f(1 + r() * 4)});
  } else {
    acc = acc.zyx * ${f(0.5 + r())} + cos(acc * ${f(1 + r() * 3)});
  }
  return max(acc, vec3<f32>(0.0));
}`);
  }
  let body = `
@fragment fn fs(v: VOut) -> @location(0) vec4<f32> {
  let n = normalize(v.n);
  let view = normalize(vec3<f32>(0.3, 0.6, 0.7));
  let l = -normalize(u.light.xyz);
  var col = v.c * 0.12;`;
  for (let i = 0; i < funcs; i++) {
    body += `
  col = col + shade_${i}(n, view, l, v.c, ${f(0.2 + r() * 0.6)}) * ${f(0.002 + r() * 0.004)};`;
  }
  body += `
  return vec4<f32>(col, 1.0);
}`;
  L.push(body);
  return L.join('\n');
}
