/**
 * A material that hasn't changed is not bound again (ADR 0735), as Unity's SRP Batcher and Unreal's cached draws do it.
 *
 * Babylon 9.32 writes a WGSL material's values into one uniform block per shader, shared by every draw with it, so each
 * draw of each pass writes all its values again. Each draw's values already have a GPU buffer of their own (a slot per
 * draw context), which keeps them from frame to frame. So:
 *
 * - The first draw of a view in a pass binds as Babylon does, which works out everything that belongs to the view: shadows,
 *   fog, probes, occlusion, jitter (`viewValues.ts`).
 * - A later draw whose own values (`drawStamps.ts`) are those its buffer holds takes the view's from that first draw, and
 *   uploads nothing. When only the mesh's place changed, its matrix is uploaded, and last frame's where the pass draws motion.
 *
 * Draws this can't vouch for bind as before: a shader with a uniform or texture whose owner isn't known, a material with a
 * plugin that doesn't state its values (water, whose values are new each frame), deformed meshes, and other lights than
 * the lead's.
 *
 * Relies on Babylon internals (`PBRBaseMaterial.bindForSubMesh`, `UniformBuffer`'s slots, the WebGPU contexts): re-check
 * on each Babylon upgrade. Imported for its effect by `enginePbr.ts`. Not public API (ADR 0010).
 */
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { activePlugins, type DrawStamp, stampDraw } from "./drawStamps";
import { type DrawContext, type Gpu, leadView, type MaterialContext, ownView, type Pipeline, takeView, type Uniforms, type View } from "./viewValues";

/** What a draw was last bound with. */
export interface Kept {
  effect: Effect;
  material: PBRBaseMaterial;
  mesh: Mesh;
  /** Its textures: a reset or replaced material context has lost them. */
  textures: object;
  stamp: DrawStamp;
  /** Whether the place it was last drawn at (`stamp.world`) was new then, so last frame's has yet to become this one's. */
  moved: boolean;
  /** The frame it was last drawn at a place in. */
  frame: number;
  /** The view it took its values from when last bound, or null when it was bound in full. */
  view: View | null;
  /** The block its own values are in, and its slot there. */
  uniforms: Uniforms | undefined;
  slot: number;
}
const kept = new WeakMap<object, Kept>();

/** What the draw with draw context `context` was last bound with, when its values are known. */
export const keptDraw = (context: object): Kept | undefined => kept.get(context);

const now: DrawStamp = { material: 0, shape: 0, mesh: 0, scene: 0, world: 0 };

/** The draw's record when its values are those it was last bound with, its place aside; brings the record up to date. */
function unchanged(material: PBRBaseMaterial, mesh: Mesh, effect: Effect, draw: DrawContext, own: MaterialContext): Kept | null {
  const was = kept.get(draw);
  if (!was) {
    kept.set(draw, { effect, material, mesh, textures: own.textures, stamp: { ...now }, moved: true, frame: -1, view: null, uniforms: undefined, slot: -1 });
    return null;
  }
  const s = was.stamp;
  const same = was.effect === effect && was.material === material && was.mesh === mesh && was.textures === own.textures && s.material === now.material && s.mesh === now.mesh && s.scene === now.scene;
  was.effect = effect;
  was.material = material;
  was.mesh = mesh;
  was.textures = own.textures;
  s.material = now.material;
  s.shape = now.shape;
  s.mesh = now.mesh;
  s.scene = now.scene;
  was.view = null;
  return same ? was : null;
}

/** Note that a draw is at `world` in this `frame`; returns whether its matrices differ from those it last drew with. */
function place(k: Kept, world: number, frame: number): boolean {
  const moved = k.stamp.world !== world;
  const changed = moved || k.moved;
  k.moved = moved || (k.moved && k.frame === frame);
  k.stamp.world = world;
  k.frame = frame;
  return changed;
}

/** Stands in for a draw's effect where only last frame's matrix is wanted of what Babylon binds. */
const motion = {
  last: null as Matrix | null,
  setMatrix(name: string, matrix: Matrix): void {
    if (name === "previousWorld") this.last = matrix;
  },
  setFloat(): void {},
  setInt(): void {},
};

/**
 * Bring the matrices of a draw that keeps its values to where its mesh is now. The draw's context must be the current
 * one: the mesh's buffer is bound again, and may be another.
 */
export function follow(k: Kept, world: number, gpu: Gpu): void {
  if (!place(k, world, gpu.frameId)) return;
  const { mesh, uniforms } = k;
  mesh.getMeshUniformBuffer().bindToEffect(k.effect, "Mesh");
  mesh.transferToEffect(mesh.getWorldMatrix());
  const at = uniforms?._uniformLocations["previousWorld"];
  if (!uniforms || at === undefined) return;
  motion.last = null;
  MaterialHelperGeometryRendering.Bind(gpu.currentRenderPassId, motion as unknown as Effect, mesh, mesh.getWorldMatrix(), k.material);
  const last = motion.last as Matrix | null;
  const [buffer, values] = uniforms._buffers[k.slot]!;
  if (!last || !values) return;
  values.set(last.asArray(), at);
  gpu.updateUniformBuffer(buffer, values);
}

/** Mark slot `slot` of a draw's own values as drawn this frame; false when it was already: the GPU hasn't read those values yet, so Babylon gives the draw another buffer. */
export function useOwnValues(uniforms: Uniforms, slot: number): boolean {
  uniforms._checkNewFrame();
  if (!uniforms._buffers[slot]?.[1] || uniforms._slotFrameId[slot] === uniforms._currentFrameId) return false;
  uniforms._slotFrameId[slot] = uniforms._currentFrameId;
  return true;
}

/** Give the current draw its kept values and the view's; false when it has to be bound. */
function keep(was: Kept, material: PBRBaseMaterial, mesh: Mesh, subMesh: SubMesh, effect: Effect, gpu: Gpu, draw: DrawContext, own: MaterialContext): boolean {
  const scene = material.getScene();
  const plugins = activePlugins(material);
  const view = takeView(scene, mesh, effect, gpu, draw, own, plugins);
  if (!view) return false;
  const uniforms = (effect.getPipelineContext() as unknown as Pipeline).uniformBuffer;
  const slot = uniforms?._slotByOwner?.get(draw) ?? -1;
  if (uniforms) {
    if (!useOwnValues(uniforms, slot)) return false;
    uniforms._slotGeneration[slot] = uniforms._dataGeneration; // the slot is up to date: nothing to flush at the draw
  }
  const engine = scene.getEngine();
  if (plugins)
    for (const plugin of plugins) {
      if (plugin.bindKept) {
        const ubo = (material as unknown as { _uniformBuffer: UniformBuffer })._uniformBuffer;
        ubo.bindToEffect(effect, "Material");
        plugin.bindKept(ubo, scene, engine, subMesh);
      }
      // What its hard bind does besides writing values: Babylon draws this draw, so engine state it needs is set.
      plugin.keptDraw?.(subMesh, scene, engine, false);
    }
  // What `Material._afterBind` sets and `unbind` puts back.
  const m = material as unknown as { _activeEffect: Effect; _cachedDepthWriteState: boolean; _cachedDepthFunctionState: number };
  m._activeEffect = effect;
  if (material.disableDepthWrite) {
    m._cachedDepthWriteState = engine.getDepthWrite();
    engine.setDepthWrite(false);
  }
  if (material.depthFunction !== 0) {
    m._cachedDepthFunctionState = engine.getDepthFunction() || 0;
    engine.setDepthFunction(material.depthFunction);
  }
  was.view = view;
  was.uniforms = uniforms;
  was.slot = slot;
  follow(was, now.world, gpu);
  return true;
}

/**
 * The last full bind: what it bound, in which pass of which frame, and the material context it wrote to.
 * `_mustRebind`'s skip is right for that context, and for one that holds what it holds.
 */
const last = { into: null as MaterialContext | null, material: null as PBRBaseMaterial | null, effect: null as Effect | null, frame: -1, render: -1, pass: -1 };

/**
 * Whether material context `own` already holds what a bind of everything would give it: the last full bind was of the
 * same material and shader in this pass, and `own` has each texture and sampler the shader declares as that bind's
 * context has it. A context that is behind (a new environment, a texture loaded since, a draw never bound) differs in
 * one of them.
 */
function upToDate(own: MaterialContext, material: PBRBaseMaterial, effect: Effect, gpu: Gpu, render: number): boolean {
  const lead = last.into;
  if (!lead || last.material !== material || last.effect !== effect || last.frame !== gpu.frameId || last.render !== render || last.pass !== gpu.currentRenderPassId) return false;
  const shader = (effect.getPipelineContext() as unknown as Pipeline | null)?.shaderProcessingContext;
  if (!shader) return false;
  const textures = shader.textureNames, samplers = shader.samplerNames;
  for (let i = 0; i < textures.length; i++) {
    const name = textures[i]!;
    if ((own.textures[name]?.texture ?? null) !== (lead.textures[name]?.texture ?? null)) return false;
  }
  for (let i = 0; i < samplers.length; i++) {
    const name = samplers[i]!;
    if ((own.samplers[name]?.hashCode ?? 0) !== (lead.samplers[name]?.hashCode ?? 0)) return false;
  }
  return true;
}

type Bind = (this: PBRBaseMaterial, world: Matrix, mesh: Mesh, subMesh: SubMesh) => void;
const materials = PBRBaseMaterial.prototype as unknown as { bindForSubMesh: Bind & { steady?: boolean } };
const bindInFull = materials.bindForSubMesh;
if (!bindInFull.steady) {
  const bind: Bind & { steady?: boolean } = function (this: PBRBaseMaterial, world, mesh, subMesh) {
    const scene = this.getScene();
    const gpu = scene.getEngine() as unknown as Gpu;
    const effect = subMesh.effect;
    const draw = gpu._currentDrawContext;
    const own = gpu._currentMaterialContext;
    if (!gpu.isWebGPU || !effect || !draw || !own || !subMesh.materialDefines) {
      last.into = null;
      bindInFull.call(this, world, mesh, subMesh);
      return;
    }
    // An instance drawn by itself has another matrix than its mesh.
    if (world !== mesh.getWorldMatrix() || !stampDraw(now, this, mesh, subMesh, gpu)) kept.delete(draw);
    else {
      const was = unchanged(this, mesh, effect, draw, own);
      if (was && keep(was, this, mesh, subMesh, effect, gpu, draw, own)) return;
      const k = kept.get(draw)!;
      place(k, now.world, gpu.frameId);
      // Kept values needn't be those of the shared block it was marked as having.
      if (k.uniforms) k.uniforms._slotGeneration[k.slot] = -1;
    }
    // ADR 0811: Babylon skips the textures and values of a bind whose material and effect are those it bound last
    // (`_mustRebind`), as if the draw's material context were the one that bind wrote to. On WebGPU each draw has its
    // own, so a later draw of a shared material kept the textures of its first bind: after the sky was baked again,
    // the old map, which then was destroyed. A full bind into another context than the last one writes everything,
    // unless that context holds the same textures already (a run of draws with one material, each frame: Babylon's
    // skip is then as right as it is with one shared context, and the run's later draws set no texture again).
    const render = scene.getRenderId();
    if (own !== last.into && !upToDate(own, this, effect, gpu, render)) subMesh._drawWrapper._forceRebindOnNextCall = true;
    bindInFull.call(this, world, mesh, subMesh);
    last.into = own;
    last.material = this;
    last.effect = effect;
    last.frame = gpu.frameId;
    last.render = render;
    last.pass = gpu.currentRenderPassId;
    ownView(gpu);
    leadView(scene, mesh, effect, gpu, draw, own, activePlugins(this));
  };
  bind.steady = true;
  materials.bindForSubMesh = bind;
}
