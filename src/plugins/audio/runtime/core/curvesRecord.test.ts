// ADR 0525: the one CURVES encoder (the command writer's and the REPLAY header's): the generated reader reads back what
// it writes, and an upload splits into records of at most `CURVES_RECORD_BUDGET` bytes.
import { describe, expect, it } from "vitest";
import { curveKeyInterpCode, type Curve } from "../../../../engine/core/curve";
import { ASAP, CURVES_FIXED_END, readCurves } from "../wire.generated";
import { CORE_CURVE_KEYS, curveBytes, CURVES_RECORD_BUDGET, curvesRunBytes, curvesRunEnd, writeCurvesRun } from "./curvesRecord";

const full = (seed: number): Curve => Array.from({ length: CORE_CURVE_KEYS }, (_, k) => [k, seed + k / 100] as const);

describe("curvesRecord (ADR 0525)", () => {
  it("writes curves the generated reader reads back: keys, interp codes, Bézier handles; a long curve is cut", () => {
    const bezier: Curve = [[0, 0, "bezier", { in: [-0.1, 0], out: [0.25, 0.5] }], [1, 1]];
    const step: Curve = [[0, 1, "step"], [2, 0]];
    const long: Curve = Array.from({ length: CORE_CURVE_KEYS + 5 }, (_, k) => [k, k] as const);
    const curves = [bezier, step, long];
    const view = new DataView(new ArrayBuffer(64 * 1024));
    const bytes = writeCurvesRun(view, 8, 40, curves, 0, 3);
    expect(bytes).toBe(curvesRunBytes(curves, 0, 3));
    expect(bytes).toBe(CURVES_FIXED_END + curveBytes(bezier) + curveBytes(step) + curveBytes(long));
    const rec = readCurves(view, 8);
    expect(rec.voiceId).toBe(0);
    expect(rec.frameOffset).toBe(ASAP);
    expect(rec.firstCurve).toBe(40);
    expect(rec.curves.map((c) => c.keys.length)).toEqual([2, 2, CORE_CURVE_KEYS]);
    const b0 = rec.curves[0]!.keys[0]!;
    expect([b0.x, b0.y, b0.inDx, b0.inDy, b0.outDx, b0.outDy]).toEqual([0, 0, Math.fround(-0.1), 0, 0.25, 0.5]);
    rec.curves.forEach((c, ci) => c.keys.forEach((k, ki) => expect(k.interp).toBe(curveKeyInterpCode(curves[ci]![ki]!))));
    expect(rec.curves[1]!.keys[0]!.interp).not.toBe(0); // "step"
  });

  it("splits an upload into records of at most 32 KB, at least one curve each", () => {
    const curves = Array.from({ length: 40 }, (_, k) => full(k));
    const ends: number[] = [];
    for (let i = 0; i < curves.length; i = ends.at(-1)!) ends.push(curvesRunEnd(curves, i));
    const perRecord = Math.floor((CURVES_RECORD_BUDGET - CURVES_FIXED_END) / curveBytes(curves[0]!));
    expect(ends[0]).toBe(perRecord);
    expect(ends.at(-1)).toBe(40);
    let from = 0;
    for (const end of ends) {
      expect(curvesRunBytes(curves, from, end)).toBeLessThanOrEqual(CURVES_RECORD_BUDGET);
      from = end;
    }
  });
});
