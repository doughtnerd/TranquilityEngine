// Seeded random numbers so every spike generates the same scene on every machine (pure; tested in rng.test.ts).

/** mulberry32: a small, fast 32-bit generator. Returns floats in [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A float in [lo, hi) from a generator. */
export function range(next: () => number, lo: number, hi: number): number {
  return lo + (hi - lo) * next();
}
