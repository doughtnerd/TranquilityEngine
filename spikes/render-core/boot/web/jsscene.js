// JavaScript twin of common/scene.rs + common/scene.wgsl, for the "plain JavaScript" boot floor.
export const GRID = 64, INSTANCES = GRID * GRID, W = 1280, H = 720;
export const WGSL = `
struct U { mvp: mat4x4<f32>, light: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) off: vec4<f32>, @location(3) col: vec4<f32>,
};
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec3<f32> };
@vertex fn vs(i: VIn) -> VOut {
  var o: VOut;
  o.p = u.mvp * vec4<f32>(i.pos * i.off.w + i.off.xyz, 1.0);
  o.n = i.nrm; o.c = i.col.rgb;
  return o;
}
@fragment fn fs(v: VOut) -> @location(0) vec4<f32> {
  let l = max(dot(normalize(v.n), -u.light.xyz), 0.0);
  return vec4<f32>(v.c * (0.15 + 0.85 * l), 1.0);
}`;
export function cube() {
  const faces = [
    [[1,0,0],[0,1,0],[0,0,1]], [[-1,0,0],[0,0,1],[0,1,0]], [[0,1,0],[0,0,1],[1,0,0]],
    [[0,-1,0],[1,0,0],[0,0,1]], [[0,0,1],[1,0,0],[0,1,0]], [[0,0,-1],[0,1,0],[1,0,0]],
  ];
  const v = [], idx = [];
  faces.forEach(([n, a, b], fi) => {
    for (const [sa, sb] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
      for (let k = 0; k < 3; k++) v.push(n[k]*0.5 + a[k]*sa*0.5 + b[k]*sb*0.5);
      v.push(...n);
    }
    const o = fi * 4; idx.push(o, o+1, o+2, o, o+2, o+3);
  });
  return [new Float32Array(v), new Uint16Array(idx)];
}
export function instances() {
  const v = new Float32Array(INSTANCES * 8); let i = 0;
  for (let z = 0; z < GRID; z++) for (let x = 0; x < GRID; x++) {
    const fx = x - GRID/2, fz = z - GRID/2, h = (Math.sin(fx*0.35) + Math.cos(fz*0.27)) * 1.5;
    v.set([fx*1.5, h, fz*1.5, 0.9, x/GRID, 0.5+0.5*h/3, z/GRID, 1], i); i += 8;
  }
  return v;
}
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c*4+r] += a[k*4+r]*b[c*4+k];
  return o;
}
export function uniforms(t, aspect) {
  const f = 1/Math.tan(0.5), n = 0.1, fa = 400;
  const proj = [f/aspect,0,0,0, 0,f,0,0, 0,0,fa/(n-fa),-1, 0,0,n*fa/(n-fa),0];
  const a = t*0.2, s = Math.sin(a), c = Math.cos(a), eye = [70*s, 40, 70*c];
  const l = Math.hypot(...eye), fwd = eye.map((e) => -e/l);
  let r = [fwd[1]*0 - fwd[2]*1, fwd[2]*0 - fwd[0]*0, fwd[0]*1 - fwd[1]*0]; const rl = Math.hypot(...r); r = r.map((e) => e/rl);
  const up = [r[1]*fwd[2]-r[2]*fwd[1], r[2]*fwd[0]-r[0]*fwd[2], r[0]*fwd[1]-r[1]*fwd[0]];
  const d = (p, q) => p[0]*q[0]+p[1]*q[1]+p[2]*q[2];
  const view = [r[0],up[0],-fwd[0],0, r[1],up[1],-fwd[1],0, r[2],up[2],-fwd[2],0, -d(r,eye),-d(up,eye),d(fwd,eye),1];
  const o = new Float32Array(24); o.set(mul(proj, view)); o.set([-0.4,-0.8,-0.3,0], 16); return o;
}
