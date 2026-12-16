import { describe, expect, it } from "vitest";
import { createPlanarView, PLANAR_EVERY_FRAME, PLANAR_RESOLUTION_SCALE } from "./planarReflection";

describe("planar reflection views (ADR 0785 §1)", () => {
  it("a new view has its matrices and flips the winding", () => {
    const v = createPlanarView();
    expect([v.view.length, v.projection.length, v.flipWinding, v.probe]).toEqual([16, 16, true, -1]);
  });

  it("fixed resolutions are a quarter, a half and all of the internal size; two probes render every frame", () => {
    expect(PLANAR_RESOLUTION_SCALE).toEqual({ quarter: 0.25, half: 0.5, full: 1 });
    expect(PLANAR_EVERY_FRAME).toBe(2);
  });

  it.todo("mirrorMatrix: reflects points through the plane (on-plane points stay), is its own inverse, determinant −1");
  it.todo("obliqueProjection: points on the clip plane land on the near plane (NDC z −1, or 0 with ndcHalfZ), points behind it are clipped, and the x/y projection is unchanged; for both depth ranges");
  it.todo("takesProbe: a box inside the slab, one crossing its edge and one past influenceDepth or outside the rectangle; a rotated and translated probe");
  it.todo("takesProbeAt: roughness at maxRoughness takes it, above doesn't; a normal facing away doesn't");
  it.todo("planarMipK and planarMip: 0 for roughness 0, log2(1 + r²·d·k), held to maxMip");
  it.todo("planarMipCount: down to a shorter side of 4 pixels, at least 1");
  it.todo("rankProbes: skips probes out of view or facing away, ranks by screenArea × receiverShare, keeps ties in order, stops at max (0 renders none)");
  it.todo("planarRendersOnFrame: ranks 0–1 every frame, later ranks on alternate frames, neighbours alternating");
  it.todo("planarViewSize: every PlanarResolution, the tier scale for `tier`, rounded and at least 1");
});
