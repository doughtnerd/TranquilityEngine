import { HDRFiltering } from "@babylonjs/core/Materials/Textures/Filtering/hdrFiltering.js";
import { CubeMapToSphericalPolynomialTools } from "@babylonjs/core/Misc/HighDynamicRange/cubemapToSphericalPolynomial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";

/**
 * Babylon starts an environment cube's prefiltering from its load callback as a floating promise
 * (`void (async () => …)()`), and the filter reads `texture._texture` after awaiting its shader's
 * compilation. A cube disposed in between (a project closed, or a scene torn down, right after the
 * studio room or an environment map began loading) leaves it null, and the promise rejects with
 * "Cannot read properties of null (reading '_irradianceTexture')": an unhandled rejection nothing can
 * catch, for a texture nobody wants any more. Swallow exactly that case; any other failure still throws.
 * Imported for its effect by everything that makes an HDR cube.
 */
const original = HDRFiltering.prototype.prefilter;
if (!(original as { guarded?: boolean }).guarded) {
  const guarded = async function (this: HDRFiltering, texture: BaseTexture): Promise<void> {
    try {
      await original.call(this, texture);
    } catch (err) {
      if (texture.getInternalTexture()) throw err; // still alive: a real failure
    }
  };
  (guarded as { guarded?: boolean }).guarded = true;
  HDRFiltering.prototype.prefilter = guarded;
}

/** Cubes whose diffuse light is read without Babylon's clamp (`unclampedDiffuse`). */
const unclamped = new WeakSet<BaseTexture>();

/**
 * Read `texture`'s diffuse light (its spherical polynomial) without Babylon's clamp of every texel at
 * `MAX_HDRI_VALUE` (4096). The clamp keeps a photographed sun from swamping an HDRI's few coefficients, in the
 * HDRI's relative units; the engine's sky bakes leave the sun disc out (the sun is a Light), and a sky in physical
 * units (ADR 0686) is tens of thousands of nits, so the clamp cut its ambient light three- to fourfold and lit surfaces
 * drew black under a bright sky (ADR 0704). Unreal's sky light and HDRP's ambient probe don't clamp either.
 */
export function unclampedDiffuse(texture: BaseTexture): void {
  unclamped.add(texture);
}

/** The tools as `this` for an unclamped read: the polynomial worked out with the clamp lifted, just for that call. */
const unclampedTools = Object.create(CubeMapToSphericalPolynomialTools, {
  ConvertCubeMapToSphericalPolynomial: {
    value: (info: Parameters<typeof CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial>[0]) => {
      const tools = CubeMapToSphericalPolynomialTools as unknown as { MAX_HDRI_VALUE: number };
      const max = tools.MAX_HDRI_VALUE;
      tools.MAX_HDRI_VALUE = Number.MAX_VALUE;
      try {
        return CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial(info);
      } finally {
        tools.MAX_HDRI_VALUE = max;
      }
    },
  },
}) as typeof CubeMapToSphericalPolynomialTools;

/**
 * A cube's diffuse light is the same story: Babylon reads the faces back and stores the result on
 * `texture._texture` from a floating promise, which throws ("setting '_sphericalPolynomial'") when the cube was
 * disposed meanwhile (a sky preview made again while its bake is read back). Nobody wants that result: leave the
 * promise pending, for the collector.
 */
const convert = CubeMapToSphericalPolynomialTools.ConvertCubeMapTextureToSphericalPolynomial;
if (!(convert as { guarded?: boolean }).guarded) {
  const guarded = function (texture: BaseTexture): ReturnType<typeof convert> {
    const read = convert.call(unclamped.has(texture) ? unclampedTools : CubeMapToSphericalPolynomialTools, texture);
    return (
      read &&
      new Promise((resolve, reject) => {
        read.then(
          (p) => texture.getInternalTexture() && resolve(p),
          (err: unknown) => texture.getInternalTexture() && reject(err),
        );
      })
    );
  };
  (guarded as { guarded?: boolean }).guarded = true;
  CubeMapToSphericalPolynomialTools.ConvertCubeMapTextureToSphericalPolynomial = guarded;
}
