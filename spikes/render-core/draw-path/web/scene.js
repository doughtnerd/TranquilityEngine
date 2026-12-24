// The one picture all implementations draw. Everything here is deterministic; the Rust and native paths get this data
// handed to them (wasm: through the page; native: through scene-N.bin written by export-scene.mjs).
export const W = 1280, H = 720, NPIPE = 8, NMESH = 32, STRIDE = 256;
export const INST_TOTAL = 100000, INST_DRAWS = 50;

const hash32 = (x) => { x = Math.imul(x ^ (x >>> 16), 0x7feb352d); x = Math.imul(x ^ (x >>> 15), 0x846ca68b); return (x ^ (x >>> 16)) >>> 0; };
const unit = (x) => hash32(x) / 4294967296;

export function wgsl() {
  const tints = [[1, 1, 1], [1, .85, .85], [.85, 1, .85], [.85, .85, 1], [1, 1, .8], [1, .8, 1], [.8, 1, 1], [.9, .9, .9]];
  let s = `
struct Globals { scale: vec4<f32> };
struct Draw { model: mat4x4<f32>, color: vec4<f32> };
@group(0) @binding(0) var<uniform> g: Globals;
@group(1) @binding(0) var<uniform> d: Draw;
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec4<f32> };
fn project(m: mat4x4<f32>, pos: vec3<f32>) -> vec4<f32> {
  let w = m * vec4<f32>(pos, 1.0);
  return vec4<f32>(w.x * g.scale.x - 1.0, 1.0 - w.y * g.scale.y, w.z, 1.0);
}
@vertex fn vs_draw(@location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>) -> VOut {
  var o: VOut; o.p = project(d.model, pos); o.n = nrm; o.c = d.color; return o;
}
@vertex fn vs_inst(@location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) m0: vec4<f32>, @location(3) m1: vec4<f32>, @location(4) m2: vec4<f32>, @location(5) m3: vec4<f32>,
  @location(6) col: vec4<f32>) -> VOut {
  var o: VOut; o.p = project(mat4x4<f32>(m0, m1, m2, m3), pos); o.n = nrm; o.c = col; return o;
}
fn shade(n: vec3<f32>, c: vec4<f32>, tint: vec3<f32>) -> vec4<f32> {
  let l = normalize(vec3<f32>(0.3, -0.4, 0.86));
  let k = 0.35 + 0.65 * max(dot(normalize(n), l), 0.0);
  return vec4<f32>(c.rgb * k * tint, c.a);
}
`;
  tints.forEach((t, i) => { s += `@fragment fn fs${i}(v: VOut) -> @location(0) vec4<f32> { return shade(v.n, v.c, vec3<f32>(${t.map((x) => x.toFixed(2)).join(", ")})); }\n`; });
  return s;
}

/** 32 triangle-fan meshes of 3..12 segments: vertex = pos xyz + normal xyz (stride 24), indices u16 wound CCW in NDC. */
export function meshes() {
  const out = [];
  for (let k = 0; k < NMESH; k++) {
    const seg = 3 + (k % 10);
    const v = [0, 0, 0, 0, 0, 1];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2 + k * 0.1, x = Math.cos(a), y = Math.sin(a);
      const l = Math.hypot(x * 0.6, y * 0.6, 1);
      v.push(x, y, 0, (x * 0.6) / l, (y * 0.6) / l, 1 / l);
    }
    const idx = [];
    for (let i = 0; i < seg; i++) idx.push(0, 1 + ((i + 1) % seg), 1 + i);
    out.push({ verts: new Float32Array(v), idx: new Uint16Array(idx) });
  }
  return out;
}

function putModel(f, o, r, tx, ty, tz) {
  f[o] = r; f[o + 5] = r; f[o + 10] = 1; f[o + 12] = tx; f[o + 13] = ty; f[o + 14] = tz; f[o + 15] = 1;
}
const colorOf = (i) => [0.25 + 0.75 * unit(i * 3 + 1), 0.25 + 0.75 * unit(i * 3 + 2), 0.25 + 0.75 * unit(i * 3 + 3)];

/** N draws sorted by pipeline; the mesh changes every 4 draws; one 256-byte uniform slot (mat4 + colour) per draw. */
export function drawList(n) {
  const draws = new Uint32Array(n * 2);
  const uni = new Float32Array(n * (STRIDE / 4));
  const cols = Math.ceil(Math.sqrt((n * W) / H)), cell = W / cols;
  for (let i = 0; i < n; i++) {
    draws[i * 2] = Math.floor((i * NPIPE) / n);
    draws[i * 2 + 1] = hash32(Math.floor(i / 4) + 77) % NMESH;
    const o = i * (STRIDE / 4);
    const r = cell * (0.4 + 0.4 * unit(i + 5)) * 0.5;
    putModel(uni, o, r, (i % cols) * cell + cell / 2, Math.floor(i / cols) * cell + cell / 2, 0.05 + 0.9 * unit(i + 9));
    const c = colorOf(i);
    uni[o + 16] = c[0]; uni[o + 17] = c[1]; uni[o + 18] = c[2]; uni[o + 19] = (Math.floor((i * NPIPE) / n) & 4) ? 0.85 : 1;
  }
  return { draws, uniforms: new Uint8Array(uni.buffer) };
}

/** 100,000 instances (mat4 + colour, 80 bytes each) in 50 draws of 2000, sorted by pipeline. */
export function instanceList() {
  const draws = new Uint32Array(INST_DRAWS * 3);
  const per = INST_TOTAL / INST_DRAWS;
  for (let k = 0; k < INST_DRAWS; k++) { draws[k * 3] = Math.floor((k * NPIPE) / INST_DRAWS); draws[k * 3 + 1] = hash32(k + 123) % NMESH; draws[k * 3 + 2] = per; }
  const data = new Float32Array(INST_TOTAL * 20);
  const cols = 400, cw = W / cols, ch = H / 250;
  for (let i = 0; i < INST_TOTAL; i++) {
    const o = i * 20, pipe = draws[Math.floor(i / per) * 3];
    putModel(data, o, cw * (0.5 + 0.5 * unit(i + 11)) * 0.9, (i % cols) * cw + cw / 2, Math.floor(i / cols) * ch + ch / 2, 0.05 + 0.9 * unit(i + 13));
    const c = colorOf(i + 1000000);
    data[o + 16] = c[0]; data[o + 17] = c[1]; data[o + 18] = c[2]; data[o + 19] = (pipe & 4) ? 0.85 : 1;
  }
  return { draws, data };
}
export const fnv1a = (b) => { let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 16777619); } return h >>> 0; };
