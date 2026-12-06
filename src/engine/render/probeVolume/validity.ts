/**
 * Probe validity (ADR 0687 §1; Wronski 2014): the share of a probe's rays that didn't start inside geometry. A probe
 * whose nearby rays mostly hit back faces sits inside a wall or a rock, and its capture sees the inside of it (dark) or
 * through it (a leak). Such probes (validity under `PROBE_VALIDITY_THRESHOLD`) take their valid neighbours' average
 * (`fillInvalidProbes`), so trilinear sampling between probes never blends one in.
 *
 * The rays are `VALIDITY_RAYS` (an even spread over the sphere), each as long as the grid's largest step: the renderer
 * casts them (`probeValidity` takes its answer per ray) and this module turns hits into a validity and fills.
 */
import { probeIndex, type ProbeGrid } from "./grid";
import { SH_FLOATS } from "./sh";

/** Below this validity a probe is replaced by its neighbours' average. */
export const PROBE_VALIDITY_THRESHOLD = 0.5;

/** How many rays each probe casts. */
export const VALIDITY_RAY_COUNT = 16;

/** `VALIDITY_RAY_COUNT` unit directions on a Fibonacci spiral (xyz). */
export const VALIDITY_RAYS: Float32Array = (() => {
  const out = new Float32Array(VALIDITY_RAY_COUNT * 3);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < VALIDITY_RAY_COUNT; i++) {
    const y = 1 - ((i + 0.5) / VALIDITY_RAY_COUNT) * 2, r = Math.sqrt(1 - y * y), a = i * golden;
    out[i * 3] = Math.cos(a) * r;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = Math.sin(a) * r;
  }
  return out;
})();

/** What a ray met first: nothing in reach, a surface facing it, or the back of one (it started inside). */
export type RayHit = "none" | "front" | "back";

/** A probe's validity from what each of `VALIDITY_RAYS` met (`cast(dx, dy, dz)` per ray): the share that didn't hit a back face. */
export function probeValidity(cast: (dx: number, dy: number, dz: number) => RayHit): number {
  let back = 0;
  for (let i = 0; i < VALIDITY_RAY_COUNT; i++) if (cast(VALIDITY_RAYS[i * 3]!, VALIDITY_RAYS[i * 3 + 1]!, VALIDITY_RAYS[i * 3 + 2]!) === "back") back++;
  return 1 - back / VALIDITY_RAY_COUNT;
}

/**
 * Give each invalid probe (validity under the threshold) its valid neighbours' average, in place in `coeffs`
 * (`SH_FLOATS` per probe). Neighbours are the 26 around it; a probe with none takes, on a later round, the average of
 * neighbours filled on an earlier one, so a thick wall fills from its faces inwards. Probes nothing reaches (a volume
 * with no valid probe at all) keep their own capture. `validity` is left as it was. Returns how many probes were filled.
 */
export function fillInvalidProbes(grid: ProbeGrid, coeffs: Float32Array, validity: ArrayLike<number>): number {
  const [nx, ny, nz] = grid.counts;
  const known = new Uint8Array(grid.count);
  let left = 0;
  for (let p = 0; p < grid.count; p++) {
    if (validity[p]! >= PROBE_VALIDITY_THRESHOLD) known[p] = 1;
    else left++;
  }
  let filled = 0;
  const sum = new Float64Array(SH_FLOATS);
  const round: number[] = [];
  while (left > 0) {
    round.length = 0;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const p = probeIndex(grid, i, j, k);
          if (known[p]) continue;
          sum.fill(0);
          let n = 0;
          for (let dk = -1; dk <= 1; dk++)
            for (let dj = -1; dj <= 1; dj++)
              for (let di = -1; di <= 1; di++) {
                const a = i + di, b = j + dj, c = k + dk;
                if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) continue;
                const q = probeIndex(grid, a, b, c);
                if (known[q] !== 1) continue; // 2: filled this round, not yet a source
                for (let s = 0; s < SH_FLOATS; s++) sum[s] += coeffs[q * SH_FLOATS + s]!;
                n++;
              }
          if (!n) continue;
          for (let s = 0; s < SH_FLOATS; s++) coeffs[p * SH_FLOATS + s] = sum[s]! / n;
          known[p] = 2;
          round.push(p);
        }
    if (!round.length) break; // nothing valid reaches the rest
    for (const p of round) known[p] = 1;
    filled += round.length;
    left -= round.length;
  }
  return filled;
}
