/** `v` within `lo..hi`, and 0 for a value that isn't a finite number (NaN from a device reads as at rest). */
export function clampFinite(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : Number.isFinite(v) ? v : 0;
}
