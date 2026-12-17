// ADR 0786 §2.4 (T22): an HLOD proxy's occluder stand-in is the proxy simplified to at most 512 triangles, then
// hole-trimmed as a model's stand-in, indexing the proxy's own positions.
import { describe, expect, it } from "vitest";
import { HLOD_STAND_IN_TRIANGLES, hlodStandIn } from "./standIn";

/** A bumpy n × n grid of quads (2n² triangles), 1 m apart. */
function grid(n: number): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) positions.set([x, 0.05 * Math.sin(x) * Math.cos(z), z], (z * (n + 1) + x) * 3);
  const indices: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return { positions, indices: Uint32Array.from(indices) };
}

describe("HLOD occluder stand-in (ADR 0786 §2.4, T22)", () => {
  it("simplifies a proxy to at most 512 triangles, trimmed, over the proxy's own positions", async () => {
    const { positions, indices } = grid(40); // 3,200 triangles
    const s = await hlodStandIn(positions, indices);
    expect(s).not.toBeNull();
    const triangles = s!.indices.length / 3;
    expect(triangles).toBeGreaterThan(0);
    expect(triangles).toBeLessThanOrEqual(HLOD_STAND_IN_TRIANGLES);
    expect(Math.max(...s!.indices)).toBeLessThan(positions.length / 3);
    expect(s!.triangleErrors.length).toBe(triangles);
    expect(s!.neighbors.length).toBe(triangles * 3);
    // Measured as a model's stand-in: a small fraction of the diagonal off the bumpy grid.
    expect(s!.error).toBeGreaterThan(0);
    expect(s!.error).toBeLessThan(0.05);
  });

  it("keeps a small proxy's triangles, and has none for an empty one", async () => {
    const { positions, indices } = grid(4); // 32 triangles
    expect((await hlodStandIn(positions, indices))!.indices.length).toBe(indices.length);
    expect(await hlodStandIn(positions, new Uint32Array(0))).toBeNull();
  });
});
