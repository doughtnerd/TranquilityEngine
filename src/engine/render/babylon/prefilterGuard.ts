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

/**
 * A cube's diffuse light is the same story: Babylon reads the faces back and stores the result on
 * `texture._texture` from a floating promise, which throws ("setting '_sphericalPolynomial'") when the cube was
 * disposed meanwhile (a sky preview made again while its bake is read back). Nobody wants that result: leave the
 * promise pending, for the collector.
 */
const convert = CubeMapToSphericalPolynomialTools.ConvertCubeMapTextureToSphericalPolynomial;
if (!(convert as { guarded?: boolean }).guarded) {
  const guarded = function (texture: BaseTexture): ReturnType<typeof convert> {
    const read = convert.call(CubeMapToSphericalPolynomialTools, texture);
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
