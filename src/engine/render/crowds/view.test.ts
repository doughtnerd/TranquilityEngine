// ADR 0786 §3.2, §4.5 (T19): crowd culling tests agents against last frame's pyramid through last frame's view-projection;
// on a rebase frame that matrix moves with render space, so an agent standing still keeps the pixel it had.
import { describe, expect, it } from "vitest";
import { Mat4 } from "../../core/mat4";
import type { RenderOriginFrame } from "../renderOrigin";
import { CrowdViewHistory } from "./view";

const origin = (x: number, z: number, epoch: number): RenderOriginFrame => ({ x, y: 0, z, rebased: false, dx: 0, dy: 0, dz: 0, epoch });

/** A view-projection looking down −Z from `eye` (render space), column-major: a GL perspective × translate(−eye). */
const viewProjection = (eye: [number, number, number]): Float32Array => {
  const f = 1 / Math.tan(Math.PI / 6), n = 0.1, far = 1000;
  const p = [f, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + n) / (n - far), -1, 0, 0, (2 * far * n) / (n - far), 0];
  const t = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -eye[0], -eye[1], -eye[2], 1];
  const out = new Float32Array(16);
  Mat4.multiply(out, 0, Float64Array.from(p), 0, Float64Array.from(t), 0);
  return out;
};

const project = (m: ArrayLike<number>, p: [number, number, number]) => {
  const x = m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!;
  const y = m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!;
  const w = m[3]! * p[0] + m[7]! * p[1] + m[11]! * p[2] + m[15]!;
  return [x / w, y / w];
};

describe("crowd view history (T19)", () => {
  it("hands back the pyramid's matrix as it was drawn, none without a pyramid", () => {
    const h = new CrowdViewHistory();
    const a = viewProjection([0, 2, 0]);
    expect(h.held(null, origin(0, 0, 0))).toBeNull();
    expect([...h.held(a, origin(0, 0, 0))!]).toEqual([...a]);
  });

  it("moves last frame's matrix with a rebase, so a still agent projects where it did", () => {
    const h = new CrowdViewHistory();
    // Last frame, origin 0: the pyramid was drawn from the camera at (1000, 2, 1000); an agent stands at world (1003, 0, 990).
    const drawn = viewProjection([1000, 2, 1000]);
    expect(h.held(null, origin(0, 0, 0))).toBeNull(); // the first frame: no pyramid yet
    const was = project(drawn, [1003, 0, 990]);
    // This frame the origin moved to (1024, 0, 1024); rows are relative to it, the pyramid is last frame's.
    const kept = h.held(drawn, origin(1024, 1024, 1))!;
    const agent: [number, number, number] = [1003 - 1024, 0, 990 - 1024];
    const at = project(kept, agent);
    expect(at[0]).toBeCloseTo(was[0]!, 4);
    expect(at[1]).toBeCloseTo(was[1]!, 4);
    // Without the move it would be off by the whole rebase.
    expect(Math.abs(project(drawn, agent)[0]! - was[0]!)).toBeGreaterThan(0.5);
    // The next frame, no rebase: as drawn.
    expect([...h.held(drawn, origin(1024, 1024, 1))!]).toEqual([...drawn]);
  });
});
