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
 * Anything else changes nothing the defines say, so the effect Babylon would pick is the one held. Kept per draw wrapper
 * (each pass has its own) with the generator it was ready for; a hit sets the generator's alpha texture as Babylon's own
 * check would (the draw binds it). Blurred exponential maps are left to Babylon.
 *
 * A material that draws its own shadow depth (`shadowDepthWrapper`: shader graphs, terrain) is kept too (W2-A). Its
 * draw's defines are only the generator's (`_prepareShadowDefines`: light, texture type, filter, normal bias with the
 * mesh's normals, soft transparency, the cascades' depth clamp); the depth effect is the wrapper's entry for the submesh
 * and generator, made from the base material's effect. A standalone wrapper's base material is still asked first, every
 * time, as Babylon asks it (its own readiness is `steadyDraws.ts`'s); then the answer is kept while the defines, the base
 * effect the wrapper holds for the submesh, and the entry with its depth effect and the defines it was made from are what
 * they were. Kept per entry: one per submesh and generator.
 *
 * Imported for its effect by `shadowPasses.ts`.
 *
 * Not public API (ADR 0010).
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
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

/** Whether a generator's draws are Babylon's to check: blurred exponential maps. */
function blurred(g: ShadowGenerator): boolean {
  const gi = g as unknown as GeneratorInternals;
  return !!(gi._kernelBlurXPostprocess || gi._boxBlurPostprocess || g.useBlurExponentialShadowMap || g.useBlurCloseExponentialShadowMap);
}

/** The generator's settings its own defines are made from (`_prepareShadowDefines`, the cascades' `_isReadyCustomDefines`). */
function generatorBits(g: ShadowGenerator): number {
  const gi = g as unknown as GeneratorInternals;
  let bits = 0;
  if (g.enableSoftTransparentShadow) bits |= 1 << 18;
  if (g.useOpacityTextureForTransparentShadow) bits |= 1 << 19;
  if (gi._depthClamp) bits |= 1 << 20;
  return bits + (gi._textureType & 0xff) * (1 << 21) + (gi._filter & 0xff) * (1 << 29); // past 2^31: still exact
}

/** Fill `now` for a caster's draw (a material without its own shadow depth). */
function read(g: ShadowGenerator, subMesh: SubMesh, material: Material, useInstances: boolean, isTransparent: boolean): void {
  const gi = g as unknown as GeneratorInternals;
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
  bits += generatorBits(g);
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
}

function same(a: Ready, b: Ready): boolean {
  return a.generator === b.generator && a.material === b.material && a.opacity === b.opacity && a.bits === b.bits && a.cutoff === b.cutoff && a.skeleton === b.skeleton && a.bones === b.bones && a.morph === b.morph && a.morphs === b.morphs && a.options === b.options;
}

/** The Babylon 9.32 internals of a `ShadowDepthWrapper` the check reads (as `graphMaterial.ts`'s `shareShadowEffects`). */
interface DepthInternals {
  _subMeshToEffect: Map<SubMesh, [Effect, number]>;
  _subMeshToDepthWrapper: { mm: Map<SubMesh, Map<object, DepthEntry>> };
}
/** A submesh's draw into one generator's map, as the wrapper keeps it. */
interface DepthEntry {
  mainDrawWrapper: DrawWrapper;
  depthDefines: string;
}
/** What a draw with its own shadow depth was ready with. */
interface DepthReady {
  material: Material;
  wrapper: ShadowDepthWrapper;
  bits: number;
  base: Effect;
  effect: Effect;
  defines: string;
}
const depthReady = new WeakMap<DepthEntry, DepthReady>();

/** The defines' inputs of a draw with its own shadow depth: the generator's, the mesh's normals, the call's flags. */
function depthBits(g: ShadowGenerator, subMesh: SubMesh, useInstances: boolean, isTransparent: boolean): number {
  let bits = (useInstances ? 1 : 0) | (isTransparent ? 2 : 0);
  if (g.normalBias && subMesh.getMesh().isVerticesDataPresent(VertexBuffer.NormalKind)) bits |= 8;
  return bits + generatorBits(g);
}

type IsReady = (this: ShadowGenerator, subMesh: SubMesh, useInstances: boolean, isTransparent: boolean) => boolean;
const generators = ShadowGenerator.prototype as unknown as { isReady: IsReady & { cached?: boolean } };
const workOut = generators.isReady;
if (!workOut.cached) {
  const isReady: IsReady & { cached?: boolean } = function (this: ShadowGenerator, subMesh, useInstances, isTransparent) {
    const material = subMesh.getMaterial();
    if (!material || !(this as unknown as GeneratorInternals)._shadersLoaded || blurred(this)) return workOut.call(this, subMesh, useInstances, isTransparent);
    const own = material.shadowDepthWrapper;
    if (own) return ownDepthReady(this, subMesh, material, own, !!useInstances, !!isTransparent);
    read(this, subMesh, material, !!useInstances, !!isTransparent);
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

/** `isReady` for a draw whose material has its own shadow depth (no closures: called per caster per map per frame). */
function ownDepthReady(g: ShadowGenerator, subMesh: SubMesh, material: Material, own: ShadowDepthWrapper, useInstances: boolean, isTransparent: boolean): boolean {
  const internals = own as unknown as DepthInternals;
  const bits = depthBits(g, subMesh, useInstances, isTransparent);
  const entry = internals._subMeshToDepthWrapper.mm.get(subMesh)?.get(g);
  const was = entry ? depthReady.get(entry) : undefined;
  if (was && was.material === material && was.wrapper === own && was.bits === bits && was.effect === entry!.mainDrawWrapper.effect && was.defines === entry!.depthDefines) {
    (g as unknown as GeneratorInternals)._opacityTexture = null;
    // As Babylon asks: a standalone wrapper's base material first, which may make it a new effect (the wrapper then drops
    // the entry), then the base effect and the depth effect.
    if (own.standalone && !own.baseMaterial.isReadyForSubMesh(subMesh.getMesh(), subMesh, useInstances)) return false;
    const base = internals._subMeshToEffect.get(subMesh);
    if (base && base[0] === was.base && internals._subMeshToDepthWrapper.mm.get(subMesh)?.get(g) === entry) return was.base.isReady() && was.effect.isReady();
  }
  const result = workOut.call(g, subMesh, useInstances, isTransparent);
  const now = internals._subMeshToDepthWrapper.mm.get(subMesh)?.get(g);
  const base = internals._subMeshToEffect.get(subMesh);
  const effect = now?.mainDrawWrapper.effect;
  if (result && now && base && effect) {
    const keep = depthReady.get(now) ?? ({} as DepthReady);
    keep.material = material;
    keep.wrapper = own;
    keep.bits = bits;
    keep.base = base[0];
    keep.effect = effect;
    keep.defines = now.depthDefines;
    depthReady.set(now, keep);
  } else if (now) depthReady.delete(now);
  return result;
}
