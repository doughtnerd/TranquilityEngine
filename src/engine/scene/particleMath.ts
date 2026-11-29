// Internal (ADR 0094, 0250, 0491): the Noise and HSV particle nodes' math, in one place, so the graph evaluator
// (`particleNodes.ts`) and the kernel executors (`render/particles/gpu/kernelOps.ts`) draw identical numbers. The
// shaders' copies are KSL (`k_vnoise`, `k_hsv` in `render/particles/gpu/kernelMath.ts`).

/** The Noise node's lattice hash, in -1..1. */
function hash1(n: number, seed: number): number {
  let x = (Math.imul(n | 0, 374761393) + Math.imul(seed | 0, 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return ((x >>> 0) / 4294967295) * 2 - 1;
}

/** The Noise node's smooth 1D value noise in -1..1: random lattice values blended with a smoothstep. */
export function valueNoise(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const a = hash1(i, seed);
  return a + (hash1(i + 1, seed) - a) * u;
}

/** HSV (hue wraps) to RGBA. */
export function hsv(h: number, s: number, v: number, a: number): [number, number, number, number] {
  const hh = (((h % 1) + 1) % 1) * 6;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const rgb = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6];
  return [rgb[0], rgb[1], rgb[2], a];
}
