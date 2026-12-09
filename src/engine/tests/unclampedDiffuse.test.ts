// ADR 0704: a sky bake's diffuse light is read without Babylon's 4096 clamp. A physical sky is tens of thousands of nits;
// clamped, its ambient light was three to four times too dark and lit surfaces drew black under a bright sky.
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { CubeMapToSphericalPolynomialTools } from "@babylonjs/core/Misc/HighDynamicRange/cubemapToSphericalPolynomial.js";
import { describe, expect, it } from "vitest";
import { unclampedDiffuse } from "../render/babylon/prefilterGuard";

/** A 4² cube texture every texel of which is `nits` (RGBA floats), as Babylon reads one back. */
function uniformCube(nits: number): BaseTexture {
  const face = new Float32Array(4 * 4 * 4).map((_, i) => (i % 4 === 3 ? 1 : nits));
  return {
    isCube: true,
    isRenderTarget: true,
    gammaSpace: false,
    noMipmap: true,
    _sphericalPolynomialTargetSize: 0,
    getScene: () => null,
    getSize: () => ({ width: 4, height: 4 }),
    getInternalTexture: () => ({}),
    readPixels: () => Promise.resolve(face),
  } as unknown as BaseTexture;
}

/** The polynomial's average over every direction (its x², y², z² terms), as `ambientRadiance` reads it. */
const average = async (texture: BaseTexture) => {
  const p = (await CubeMapToSphericalPolynomialTools.ConvertCubeMapTextureToSphericalPolynomial(texture))!;
  return (p.xx.x + p.yy.x + p.zz.x) / 3;
};

describe("a sky bake's diffuse light", () => {
  it("keeps a bright sky's light that Babylon's clamp cuts", async () => {
    const clamped = await average(uniformCube(30000));
    const marked = uniformCube(30000);
    unclampedDiffuse(marked);
    const full = await average(marked);
    expect(clamped).toBeCloseTo(await average(uniformCube(4096)), 3); // Babylon's clamp, for any other cube
    expect(full / clamped).toBeCloseTo(30000 / 4096, 2);
  });

  it("leaves the clamp in place for every other read", async () => {
    const marked = uniformCube(30000);
    unclampedDiffuse(marked);
    await average(marked);
    expect((CubeMapToSphericalPolynomialTools as unknown as { MAX_HDRI_VALUE: number }).MAX_HDRI_VALUE).toBe(4096);
  });
});
