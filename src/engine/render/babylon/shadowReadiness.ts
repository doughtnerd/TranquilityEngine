/**
 * Shadow map draws that are the same as last frame's skip the readiness work Babylon 9.32 repeats for them (CPU pass 3).
 *
 * `ShadowGenerator.isReady` runs for every caster of every shadow map every frame, and each time builds the caster's
 * defines as strings (light type, filter, normal bias, alpha test, bones, morph targets, clip planes, instances…), joins
 * them and compares the text with the effect's: the night city's laptop profile had it at 3.1 s and 394 MB over its
 * 3,600 frames, plus `_prepareShadowDefines`' 314 MB. Once a caster's draw is ready this answers for it, as
 * `steadyDraws.ts` does for PBR materials, while everything those defines are made from is what it was:
 *
 * - the generator and its settings (texture type, filter, normal bias, soft transparent shadows, opacity texture use,
 *   the cascades' depth clamp, its custom shader options);
 * - the caster's material, its alpha test and blending, cutoff and alpha texture (and that texture still ready);
 * - the mesh's normals with a normal bias, non-uniform scaling, bones (skeleton, bone count, influencers, bone texture),
 *   morph targets (manager, targets, influencers, target texture), baked vertex animation, thin instances, UVs;
 * - the clip planes, instancing and transparency the draw asks with;
 * - the effect the draw holds, still ready.
 *
 * Anything else changes nothing the defines say, so the effect Babylon would pick is the one held. Materials that draw
 * their own shadow depth (`shadowDepthWrapper`) and blurred exponential maps are left to Babylon. Kept per draw wrapper
 * (each pass has its own) with the generator it was ready for; a hit sets the generator's alpha texture as Babylon's own
 * check would (the draw binds it).
 *
 * Imported for its effect by `shadowPasses.ts`.
 *
 * Not public API (ADR 0010).
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";

/** What of the caster, its material and the generator Babylon 9.32's `isReady` builds the defines from. */
interface Ready {
  generator: ShadowGenerator;
  effect: Effect | null;
  material: Material | null;
  opacity: BaseTexture | null;
  bits: number;
  cutoff: number;
  skeleton: object | null;
  bones: number;
  morph: object | null;
  morphs: number;
  options: object | undefined;
}

/** The Babylon 9.32 internals of a generator the check reads. */
interface GeneratorInternals {
  _shadersLoaded: boolean;
  _opacityTexture: BaseTexture | null;
  _textureType: number;
  _filter: number;
  _depthClamp?: boolean;
  _kernelBlurXPostprocess?: unknown;
  _boxBlurPostprocess?: unknown;
}

/** The material values the check reads (PBR and standard materials have them; `getAlphaTestTexture` is every material's). */
interface AlphaMaterial {
  opacityTexture?: BaseTexture | null;
  alphaCutOff?: number;
}

/** A morph target manager's values that change the defines (`PrepareDefinesAndAttributesForMorphTargets`). */
interface Morphs {
  numInfluencers: number;
  numTargets: number;
  isUsingTextureForTargets: boolean;
}

const ready = new WeakMap<DrawWrapper, Ready>();
/** This call's values, compared with the kept ones and copied into them when Babylon finds the draw ready. */
const now: Ready = { generator: null as unknown as ShadowGenerator, effect: null, material: null, opacity: null, bits: 0, cutoff: 0, skeleton: null, bones: 0, morph: null, morphs: 0, options: undefined };

/** Fill `now` for a caster's draw; false when the draw is Babylon's to check (own shadow depth, blurred maps). */
function read(g: ShadowGenerator, subMesh: SubMesh, material: Material, useInstances: boolean, isTransparent: boolean): boolean {
  const gi = g as unknown as GeneratorInternals;
  if (material.shadowDepthWrapper || gi._kernelBlurXPostprocess || gi._boxBlurPostprocess || g.useBlurExponentialShadowMap || g.useBlurCloseExponentialShadowMap) return false;
  const mesh = subMesh.getMesh();
  const scene = mesh.getScene();
  const alpha = material as unknown as AlphaMaterial;
  let bits = (useInstances ? 1 : 0) | (isTransparent ? 2 : 0);
  if (subMesh.getRenderingMesh().hasThinInstances) bits |= 4;
  if (g.normalBias && mesh.isVerticesDataPresent(VertexBuffer.NormalKind)) bits |= 8 | (mesh.nonUniformScaling ? 16 : 0);
  const testing = material.needAlphaTestingForMesh(mesh);
  const blending = material.needAlphaBlendingForMesh(mesh);
  let opacity: BaseTexture | null = null;
  if (testing || blending) {
    bits |= (testing ? 32 : 0) | (blending ? 64 : 0);
    opacity = g.useOpacityTextureForTransparentShadow ? (alpha.opacityTexture ?? null) : material.getAlphaTestTexture();
    if (opacity) {
      if (mesh.isVerticesDataPresent(VertexBuffer.UVKind)) bits |= 128;
      if (mesh.isVerticesDataPresent(VertexBuffer.UV2Kind) && opacity.coordinatesIndex === 1) bits |= 256;
    }
  }
  const skinned = mesh.useBones && mesh.computeBonesUsingShaders && mesh.skeleton;
  if (skinned) bits |= 512 | (mesh.skeleton!.isUsingTextureForMatrices ? 1024 : 0);
  if (mesh.bakedVertexAnimationManager?.isEnabled) bits |= 2048;
  if (material.clipPlane ?? scene.clipPlane) bits |= 1 << 12;
  if (material.clipPlane2 ?? scene.clipPlane2) bits |= 1 << 13;
  if (material.clipPlane3 ?? scene.clipPlane3) bits |= 1 << 14;
  if (material.clipPlane4 ?? scene.clipPlane4) bits |= 1 << 15;
  if (material.clipPlane5 ?? scene.clipPlane5) bits |= 1 << 16;
  if (material.clipPlane6 ?? scene.clipPlane6) bits |= 1 << 17;
  // The generator's own defines (`_prepareShadowDefines`, the cascades' `_isReadyCustomDefines`).
  if (g.enableSoftTransparentShadow) bits |= 1 << 18;
  if (g.useOpacityTextureForTransparentShadow) bits |= 1 << 19;
  if (gi._depthClamp) bits |= 1 << 20;
  bits += (gi._textureType & 0xff) * (1 << 21) + (gi._filter & 0xff) * (1 << 29); // past 2^31: still exact
  const morph = mesh.morphTargetManager as unknown as Morphs | null;
  now.generator = g;
  now.material = material;
  now.opacity = opacity;
  now.bits = bits;
  now.cutoff = testing && opacity ? (alpha.alphaCutOff ?? ShadowGenerator.DEFAULT_ALPHA_CUTOFF) : 0;
  now.skeleton = skinned ? mesh.skeleton : null;
  now.bones = skinned ? mesh.numBoneInfluencers * 4096 + mesh.skeleton!.bones.length : 0;
  now.morph = morph;
  now.morphs = morph ? morph.numInfluencers * 65536 + morph.numTargets * 2 + (morph.isUsingTextureForTargets ? 1 : 0) : 0;
  now.options = g.customShaderOptions;
  return true;
}

function same(a: Ready, b: Ready): boolean {
  return a.generator === b.generator && a.material === b.material && a.opacity === b.opacity && a.bits === b.bits && a.cutoff === b.cutoff && a.skeleton === b.skeleton && a.bones === b.bones && a.morph === b.morph && a.morphs === b.morphs && a.options === b.options;
}

type IsReady = (this: ShadowGenerator, subMesh: SubMesh, useInstances: boolean, isTransparent: boolean) => boolean;
const generators = ShadowGenerator.prototype as unknown as { isReady: IsReady & { cached?: boolean } };
const workOut = generators.isReady;
if (!workOut.cached) {
  const isReady: IsReady & { cached?: boolean } = function (this: ShadowGenerator, subMesh, useInstances, isTransparent) {
    const material = subMesh.getMaterial();
    if (!material || !(this as unknown as GeneratorInternals)._shadersLoaded || !read(this, subMesh, material, !!useInstances, !!isTransparent)) return workOut.call(this, subMesh, useInstances, isTransparent);
    const wrapper = subMesh._getDrawWrapper(undefined, true)!;
    const was = ready.get(wrapper);
    if (was && was.effect === wrapper.effect && same(was, now) && was.effect!.isReady() && (!was.opacity || was.opacity.isReady())) {
      (this as unknown as GeneratorInternals)._opacityTexture = was.opacity;
      return true;
    }
    const result = workOut.call(this, subMesh, useInstances, isTransparent);
    const effect = wrapper.effect;
    if (result && effect) {
      const keep = was ?? ({} as Ready);
      Object.assign(keep, now);
      keep.effect = effect;
      if (!was) ready.set(wrapper, keep);
    } else if (was) ready.delete(wrapper);
    return result;
  };
  isReady.cached = true;
  generators.isReady = isReady;
}
