// The surface maths of hair and skin (task D18′; `hairSkinSurface.ts`), run as JavaScript from the KSL the frame's shaders
// compile (`hairSkinEyeWgsl.ts`).
import { describe, expect, it } from "vitest";
import { HAIR_STRAND, SKIN_SURFACE } from "./hairSkinSurface";

type V2 = [number, number];
type V3 = [number, number, number];

function near(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i], `[${i}]`).toBeCloseTo(expected[i]!, 5);
}

describe("the surface maths of hair and skin", () => {
  const strand = HAIR_STRAND.js().fn("mycoHairStrand") as unknown as (N: V3, tangent: number[], dp1: V3, dp2: V3, duv1: V2, duv2: V2, flow: V2) => V3;
  const N: V3 = [0, 0, 1], NONE = [0, 0, 0, 0];
  /** A card facing +Z whose u runs along `u` and v along `v` (unit, in its plane), a pixel right and up being 1 mm of +X and +Y. */
  const card = (u: V2, v: V2): [V3, V3, V2, V2] => [[0.001, 0, 0], [0, 0.001, 0], [u[0] * 0.001, v[0] * 0.001], [u[1] * 0.001, v[1] * 0.001]];
  const flat = card([1, 0], [0, 1]);
  /** The same card drawn the other way up (Babylon's `dpdy`): both y derivatives turn. */
  const flipped = ([dp1, dp2, duv1, duv2]: [V3, V3, V2, V2]): [V3, V3, V2, V2] => [dp1, dp2.map((x) => -x) as V3, duv1, duv2.map((x) => -x) as V2];

  it("runs hair's strand along the tangent, or along u where the mesh has none, whichever way up the frame is drawn", () => {
    near(strand(N, NONE, ...flat, [0, 0]), [1, 0, 0]);
    near(strand(N, NONE, ...flipped(flat), [0, 0]), [1, 0, 0]);
    near(strand(N, NONE, ...card([0, 1], [-1, 0]), [0, 0]), [0, 1, 0]);
    near(strand(N, [0, 1, 0, 1], ...flat, [0, 0]), [0, 1, 0]); // the mesh's own tangent wins
    near(strand([0, Math.SQRT1_2, Math.SQRT1_2], [0, 1, 0, 1], ...flat, [0, 0]), [0, Math.SQRT1_2, -Math.SQRT1_2]); // along the surface
    near(strand(N, NONE, [0.001, 0, 0], [0, 0.001, 0], [0, 0], [0, 0], [0, 0]), [0, 0, 0]); // no UV: no strand
  });

  it("turns it by the flow map: red along u, green along v, mirrored UVs and tangents of either hand alike", () => {
    const d = Math.SQRT1_2;
    near(strand(N, NONE, ...flat, [0, 1]), [0, 1, 0]);
    near(strand(N, NONE, ...flipped(flat), [0, 1]), [0, 1, 0]);
    near(strand(N, NONE, ...flat, [-0.5, 0.5]), [-d, d, 0]);
    const mirrored = card([-1, 0], [0, 1]);
    near(strand(N, NONE, ...mirrored, [1, 0]), [-1, 0, 0]);
    near(strand(N, NONE, ...mirrored, [0, 1]), [0, 1, 0]);
    near(strand(N, [1, 0, 0, 1], ...flat, [0, 1]), [0, 1, 0]);
    near(strand(N, [-1, 0, 0, -1], ...mirrored, [0, 1]), [0, 1, 0]);
    // 8 bits have no exact 0.5: 127 and 128 are both none
    for (const b of [127, 128]) near(strand(N, NONE, ...flat, [(b / 255) * 2 - 1, (b / 255) * 2 - 1]), [1, 0, 0]);
  });

  it("takes skin's curvature from how fast the normal turns: 1/12 per mm on a 12 mm ball", () => {
    const curvature = SKIN_SURFACE.js().fn("mycoSkinCurvature") as unknown as (dn: V3, dp: V3) => number;
    const angle = 0.001;
    const dn: V3 = [Math.sin(angle), 0, Math.cos(angle) - 1];
    expect(curvature(dn, dn.map((x) => x * 0.012) as V3)).toBeCloseTo(1 / 12, 5);
    expect(curvature([0, 0, 0], [0.001, 0, 0])).toBe(0);
    expect(curvature([0, 0, 0], [0, 0, 0])).toBe(0);
  });

  it("gives the diffuse what the specular map takes from F0 (Babylon's reflectivity block)", () => {
    const scale = SKIN_SURFACE.js().fn("mycoSkinDiffuse") as unknown as (f0: number, specular: number) => number;
    const f0 = 0.028, base = 0.6;
    // the template made `base * (1 - f0)`; Babylon makes `base * (1 - f0 * specular)`
    for (const specular of [0, 0.5, 1]) expect(base * (1 - f0) * scale(f0, specular)).toBeCloseTo(base * (1 - f0 * specular), 9);
    expect(Number.isFinite(scale(1, 0.5))).toBe(true);
  });
});
