// Shared by every page and the worker: the scene, the TypeScript consumer, statistics.
const fr = Math.fround;

export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/** Six inward planes of a 90 degree frustum looking down -z, near 0.1, far 700 (f32). */
export function makePlanes() {
  const s = fr(Math.SQRT1_2);
  return new Float32Array([s, 0, -s, 0, -s, 0, -s, 0, 0, s, -s, 0, 0, -s, -s, 0, 0, 0, -1, -0.1, 0, 0, 1, 700]);
}

/** Entity data in plain arrays: base positions, local bounds, ids, flags. Same for every variant (seeded). */
export function makeScene(E) {
  const r = rng(12345);
  const base = new Float32Array(E * 3), bounds = new Float32Array(E * 6);
  const mesh = new Uint32Array(E), material = new Uint32Array(E), flags = new Uint32Array(E);
  for (let i = 0; i < E; i++) {
    base[i * 3] = fr((r() - 0.5) * 1000); base[i * 3 + 1] = fr((r() - 0.5) * 1000); base[i * 3 + 2] = fr((r() - 0.5) * 1000);
    const h = fr(0.5 + r() * 1.5);
    bounds[i * 6] = -h; bounds[i * 6 + 1] = -h; bounds[i * 6 + 2] = -h; bounds[i * 6 + 3] = h; bounds[i * 6 + 4] = h; bounds[i * 6 + 5] = h;
    mesh[i] = i % 97; material[i] = i % 13; flags[i] = (i & 7) === 7 ? 0 : 1;
  }
  return { base, bounds, mesh, material, flags };
}

/** Write entity i's world matrix for frame f (f < 0: the initial population) into `mats`: all 16 floats. */
export function writeMatrix(mats, base, i, f) {
  const o = i * 16, off = f < 0 ? 0 : (((f * 7 + i) & 63) - 32) * 0.25;
  mats[o] = 1; mats[o + 1] = 0; mats[o + 2] = 0; mats[o + 3] = 0;
  mats[o + 4] = 0; mats[o + 5] = 1; mats[o + 6] = 0; mats[o + 7] = 0;
  mats[o + 8] = 0; mats[o + 9] = 0; mats[o + 10] = 1; mats[o + 11] = 0;
  mats[o + 12] = base[i * 3] + off; mats[o + 13] = base[i * 3 + 1] + off; mats[o + 14] = base[i * 3 + 2] + off; mats[o + 15] = 1;
}

/** Which entities change in frame f: every k-th, starting at f % k. k = round(1 / fraction). */
export const stepFor = (frac) => Math.round(1 / frac);

/** The frustum test in TypeScript, step for step the same f32 arithmetic as rust/cull.rs. */
export function cullTS(mats, bounds, flags, n, planes, out) {
  let count = 0;
  for (let i = 0; i < n; i++) {
    if ((flags[i] & 1) === 0) continue;
    const m = i * 16, b = i * 6;
    const tx = mats[m + 12], ty = mats[m + 13], tz = mats[m + 14];
    const minx = fr(tx + bounds[b]), miny = fr(ty + bounds[b + 1]), minz = fr(tz + bounds[b + 2]);
    const maxx = fr(tx + bounds[b + 3]), maxy = fr(ty + bounds[b + 4]), maxz = fr(tz + bounds[b + 5]);
    let inside = true;
    for (let p = 0; p < 24; p += 4) {
      const nx = planes[p], ny = planes[p + 1], nz = planes[p + 2];
      const px = nx >= 0 ? maxx : minx, py = ny >= 0 ? maxy : miny, pz = nz >= 0 ? maxz : minz;
      const d = fr(fr(fr(fr(nx * px) + fr(ny * py)) + fr(nz * pz)) + planes[p + 3]);
      if (d < 0) { inside = false; break; }
    }
    if (inside) {
      const o = count * 16;
      for (let k = 0; k < 16; k++) out[o + k] = mats[m + k];
      count++;
    }
  }
  return count;
}

export function checksumTS(outU32, count) {
  let h = 0x811c9dc5;
  for (let j = 0; j < count * 16; j++) h = Math.imul(h ^ outU32[j], 16777619) >>> 0;
  return (Math.imul((h ^ count) >>> 0, 16777619)) >>> 0;
}

export function stats(samples) {
  const s = Float64Array.from(samples).sort();
  const at = (q) => s[Math.min(s.length - 1, Math.ceil(q * (s.length - 1)))];
  return { n: s.length, p50: s[Math.floor(0.5 * (s.length - 1))], p99: at(0.99), p999: at(0.999), max: s[s.length - 1] };
}

/** The smallest non-zero step performance.now() takes, in ms. */
export function timerResolution() {
  let best = Infinity;
  for (let k = 0; k < 20000; k++) { const a = performance.now(); let b = performance.now(); while (b === a) b = performance.now(); best = Math.min(best, b - a); }
  return best;
}

const noop = () => {};
export async function loadCore(imports = { js0: noop, js4i: noop, js8i: noop, js4f: noop, js8f: noop }) {
  const bytes = await (await fetch("/build/core.wasm")).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, { env: imports });
  return instance.exports;
}

export const env = () => ({ crossOriginIsolated: self.crossOriginIsolated, sab: typeof SharedArrayBuffer, ua: navigator.userAgent, hw: navigator.hardwareConcurrency });
