// ADR 0158 §3; ADR 0525: the CURVES record, encoded once. The command writer stages it (`CommandWriter.curves`) and the
// automation mirror's REPLAY header writes it (`CoreAutomation.replayHeader`); both split an upload into records of at
// most `CURVES_RECORD_BUDGET` bytes the same way (`curvesRunEnd`) and write each with `writeCurvesRun`, straight from
// the engine's `Curve` arrays (no wire objects, so the writer's steady state allocates nothing). The byte layout is the
// generated one (api-and-models §4.2; `readCurves` reads it back).
import { curveKeyHandles, curveKeyInterpCode, type Curve } from "../../../../engine/core/curve";
import { CURVE_KEY_LIMIT } from "../../../../engine/audio/lenientRead";
import { ASAP, CURVES_CURVES_FIXED_END, CURVES_CURVES_KEYS_FIXED_END, CURVES_FIXED_END, Op } from "../wire.generated";

/** The core's curve table keeps this many keys (`automation.rs` `CURVE_KEYS`; ADR 0346's limit, declared once as `CURVE_KEY_LIMIT`, ADR 0469). */
export const CORE_CURVE_KEYS = CURVE_KEY_LIMIT;
/** Most bytes of curves in one CURVES record: larger uploads are split into several records (each fits a batch). */
export const CURVES_RECORD_BUDGET = 32 * 1024;
/** Bytes `curve` takes in a CURVES record (its key count, then at most `CORE_CURVE_KEYS` keys); a record adds `CURVES_FIXED_END`. */
export const curveBytes = (curve: Curve): number => CURVES_CURVES_FIXED_END + CURVES_CURVES_KEYS_FIXED_END * Math.min(curve.length, CORE_CURVE_KEYS);

/** The end (exclusive) of the run of `curves` from `from` that one CURVES record carries: as many as fit `CURVES_RECORD_BUDGET`, at least one. */
export function curvesRunEnd(curves: readonly Curve[], from: number): number {
  let end = from;
  let bytes = CURVES_FIXED_END;
  while (end < curves.length) {
    const size = curveBytes(curves[end]!);
    if (end > from && bytes + size > CURVES_RECORD_BUDGET) break;
    bytes += size;
    end++;
  }
  return end;
}

/** The bytes of the CURVES record carrying `curves[from..end)`. */
export function curvesRunBytes(curves: readonly Curve[], from: number, end: number): number {
  let bytes = CURVES_FIXED_END;
  for (let c = from; c < end; c++) bytes += curveBytes(curves[c]!);
  return bytes;
}

/**
 * Writes the CURVES record defining curve ids `firstId`, `firstId + 1`, … from `curves[from..end)` at `at` in `v` (asap;
 * past `CORE_CURVE_KEYS` keys a curve is cut). Returns its length in bytes (`curvesRunBytes`).
 */
export function writeCurvesRun(v: DataView, at: number, firstId: number, curves: readonly Curve[], from: number, end: number): number {
  const bytes = curvesRunBytes(curves, from, end);
  v.setUint16(at, Op.CURVES, true);
  v.setUint16(at + 2, bytes / 4, true);
  v.setUint32(at + 4, 0, true);
  v.setUint32(at + 8, ASAP, true);
  v.setUint32(at + 12, firstId >>> 0, true);
  v.setUint32(at + 16, end - from, true);
  let off = at + CURVES_FIXED_END;
  for (let c = from; c < end; c++) {
    const keys = curves[c]!;
    const n = Math.min(keys.length, CORE_CURVE_KEYS);
    v.setUint16(off, n, true);
    v.setUint16(off + 2, 0, true);
    off += CURVES_CURVES_FIXED_END;
    for (let k = 0; k < n; k++) {
      const key = keys[k]!;
      const h = curveKeyHandles(key);
      v.setFloat32(off, key[0], true);
      v.setFloat32(off + 4, key[1], true);
      v.setUint32(off + 8, curveKeyInterpCode(key), true);
      v.setFloat32(off + 12, h ? h.in[0] : 0, true);
      v.setFloat32(off + 16, h ? h.in[1] : 0, true);
      v.setFloat32(off + 20, h ? h.out[0] : 0, true);
      v.setFloat32(off + 24, h ? h.out[1] : 0, true);
      off += CURVES_CURVES_KEYS_FIXED_END;
    }
  }
  return bytes;
}
