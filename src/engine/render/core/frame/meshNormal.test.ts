// A tangent-space normal in the mesh's own frame (`meshNormal.ts`), run as JavaScript from the KSL a shader graph compiles,
// against the lit template's rule written out from its source (`native/render/shaders/geometry.wgsl`: `perturb_normal_mesh`,
// then `two_sided_normal`), on both faces and for tangents of either hand.
import { describe, expect, it } from "vitest";
import { MESH_NORMAL } from "./meshNormal";

type V3 = [number, number, number];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const times = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const plus = (...v: V3[]): V3 => v.reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
const unit = (a: V3): V3 => times(a, 1 / Math.sqrt(dot(a, a)));
const near = (a: readonly number[], b: readonly number[]): void => a.forEach((x, i) => expect(x, `[${i}]`).toBeCloseTo(b[i]!, 6));

describe("a normal map in the mesh's own frame", () => {
  const meshNormal = MESH_NORMAL.js().fn("mycoMeshNormal") as unknown as (n: V3, tangent: number[], across: V3, mapped: V3) => V3;
  /** The lit template's normal: the mesh's normal `n` and tangent, the strength 1. */
  const lit = (n: V3, t: V3, w: number, m: V3, front: boolean): V3 => {
    const mapped = unit(plus(times(t, m[0]), times(cross(n, t), w * m[1]), times(n, m[2])));
    return front ? mapped : times(mapped, -1);
  };
  const N = unit([0.2, 0.9, -0.3]), T = unit(cross(N, [0.3, 0.1, 1]));
  const MAPS: V3[] = [[0, 0, 1], [0.6, 0, 0.8], [0, 0.6, 0.8], [-0.36, 0.48, 0.8]];

  it("shades as the lit template does, on a front and on a back face, whatever the tangent's hand", () => {
    for (const w of [1, -1])
      for (const m of MAPS) {
        const v = times(cross(N, T), w * 0.01); // the way v grows on the surface, whichever side it is seen from
        near(meshNormal(N, [...T, w], v, m), lit(N, T, w, m, true));
        near(meshNormal(times(N, -1), [...T, w], v, m), lit(N, T, w, m, false));
      }
  });

  it("needs no derivative on a one-sided surface, and leaves the normal where the mesh gives no tangent", () => {
    near(meshNormal(N, [...T, -1], [0, 0, 0], [0.36, 0.48, 0.8]), lit(N, T, -1, [0.36, 0.48, 0.8], true));
    near(meshNormal(N, [0, 0, 0, 1], [0, 0, 0], [0.6, 0, 0.8]), N);
    expect(meshNormal([0, 0, 0], [0, 0, 0, 1], [0, 0, 0], [0.6, 0, 0.8])).toEqual([0, 0, 0]);
  });
});
