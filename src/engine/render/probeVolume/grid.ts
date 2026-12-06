/**
 * A light probe volume's grid (ADR 0687 §1): probes fill the box `size` (metres) on a regular lattice at most
 * `spacing` metres apart, corners and faces included, 2 to `PROBE_VOLUME_MAX_PER_AXIS` per axis. Probe `(i, j, k)` is
 * index `i + nx · (j + ny · k)` and sits `(i, j, k) · step` from the box's minimum corner.
 */

/** The most probes along one axis. */
export const PROBE_VOLUME_MAX_PER_AXIS = 64;

/** The most probes in one volume (ADR 0687: 32,768); a bigger grid is thinned evenly on its longest axes. */
export const PROBE_VOLUME_MAX_PROBES = 32_768;

export type Vec3 = readonly [number, number, number];

/** A volume's lattice. */
export interface ProbeGrid {
  /** Probes per axis. */
  readonly counts: Vec3;
  /** The box's size in metres. */
  readonly size: Vec3;
  /** Metres between neighbouring probes per axis (`size / (count - 1)`), at most the asked spacing. */
  readonly step: Vec3;
  /** All probes: `nx · ny · nz`. */
  readonly count: number;
}

const axisCount = (size: number, spacing: number): number => {
  if (!(size > 0) || !Number.isFinite(size)) return 2;
  return Math.min(PROBE_VOLUME_MAX_PER_AXIS, Math.max(2, Math.ceil(size / spacing - 1e-6) + 1));
};

/** The grid that fills a box of `size` metres with probes at most `spacing` apart (a non-positive spacing reads as 2). */
export function probeGrid(size: Vec3, spacing: number): ProbeGrid {
  const s = spacing > 0 && Number.isFinite(spacing) ? spacing : 2;
  const sz: Vec3 = [Math.abs(size[0]) || 0, Math.abs(size[1]) || 0, Math.abs(size[2]) || 0];
  const counts: [number, number, number] = [axisCount(sz[0], s), axisCount(sz[1], s), axisCount(sz[2], s)];
  // Over the per-volume cap: take a probe off the axis with the most until it fits.
  while (counts[0] * counts[1] * counts[2] > PROBE_VOLUME_MAX_PROBES) {
    const a = counts[0] >= counts[1] && counts[0] >= counts[2] ? 0 : counts[1] >= counts[2] ? 1 : 2;
    counts[a]--;
  }
  return gridOf(counts, sz);
}

/** The grid with these probe counts over a box of `size` metres (a decoded file's). */
export function gridOf(counts: Vec3, size: Vec3): ProbeGrid {
  const step: Vec3 = [size[0] / (counts[0] - 1), size[1] / (counts[1] - 1), size[2] / (counts[2] - 1)];
  return { counts: [counts[0], counts[1], counts[2]], size: [size[0], size[1], size[2]], step, count: counts[0] * counts[1] * counts[2] };
}

/** Probe `(i, j, k)`'s index. */
export function probeIndex(grid: ProbeGrid, i: number, j: number, k: number): number {
  return i + grid.counts[0] * (j + grid.counts[1] * k);
}

/** Probe `index`'s world position for a box centred on `center`, into `out` (returned). */
export function probePosition(grid: ProbeGrid, center: Vec3, index: number, out: [number, number, number]): [number, number, number] {
  const nx = grid.counts[0], ny = grid.counts[1];
  const i = index % nx, j = Math.floor(index / nx) % ny, k = Math.floor(index / (nx * ny));
  out[0] = center[0] - grid.size[0] / 2 + i * grid.step[0];
  out[1] = center[1] - grid.size[1] / 2 + j * grid.step[1];
  out[2] = center[2] - grid.size[2] / 2 + k * grid.step[2];
  return out;
}

/** Whether two grids have the same counts and (to a millimetre) the same size. */
export function sameGrid(a: ProbeGrid, b: ProbeGrid): boolean {
  for (let c = 0; c < 3; c++) if (a.counts[c] !== b.counts[c] || Math.abs(a.size[c]! - b.size[c]!) > 1e-3) return false;
  return true;
}
