// A bitonic sorting network (ADR 0126): the compare-and-swap stages that sort `n` (a power of two)
// (key, value) pairs ascending, and one stage run in JavaScript, the reference for what each GPU pass of
// the particle sort (`sort.ts`) does. Pure.

/** The bitonic network's stages for `n` (a power of two): [k, j] pairs, in order. */
export function bitonicStages(n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 2; k <= n; k *= 2) for (let j = k / 2; j >= 1; j /= 2) out.push([k, j]);
  return out;
}

/** One dispatch of the sort over blocks (`bitonicPasses`). */
export interface BitonicPass {
  /**
   * `sort`: every stage up to k = the block, inside each block. `merge`: stage k from j = half the block down, inside
   * each block. `step`: the one stage (k, j), across blocks.
   */
  readonly kind: "sort" | "merge" | "step";
  readonly k: number;
  readonly j: number;
}

/**
 * The network's stages for `n` (a power of two) as few dispatches, when one workgroup can hold `block` pairs (a power of
 * two): a stage whose partners (j apart) lie inside a block runs in the workgroup's own memory, with the ones after it.
 */
export function bitonicPasses(n: number, block: number): BitonicPass[] {
  const half = block / 2;
  const out: BitonicPass[] = [{ kind: "sort", k: Math.min(n, block), j: Math.min(n, block) / 2 }];
  for (let k = block * 2; k <= n; k *= 2) {
    for (let j = k / 2; j > half; j /= 2) out.push({ kind: "step", k, j });
    out.push({ kind: "merge", k, j: half });
  }
  return out;
}

/** Apply one bitonic stage to (key, value) pairs in place: what one GPU pass does. */
export function bitonicStep(pairs: Float32Array, n: number, k: number, j: number): void {
  for (let i = 0; i < n; i++) {
    const l = i ^ j;
    if (l <= i) continue;
    const up = (i & k) === 0;
    const a = pairs[i * 2];
    const b = pairs[l * 2];
    if (up ? a > b : a < b) {
      const v = pairs[i * 2 + 1];
      pairs[i * 2] = b;
      pairs[i * 2 + 1] = pairs[l * 2 + 1];
      pairs[l * 2] = a;
      pairs[l * 2 + 1] = v;
    }
  }
}
