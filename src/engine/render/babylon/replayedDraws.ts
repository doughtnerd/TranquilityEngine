/**
 * Draws that are last frame's are played back without running Babylon (ADR 0737), as Unreal caches its mesh draw
 * commands and Unity's BatchRendererGroup its draws.
 *
 * A steady draw already keeps its commands (a render bundle, ADR 0734), its values (ADR 0735) and its instances (ADR 0732),
 * but Babylon's `Mesh.render` still walked its material, its bindings and the pipeline state for every draw of every
 * pass to find that out: most of the main thread's frame. Here each draw that came through unchanged is noted with
 * everything its commands depend on:
 *
 * - its material, mesh and scene, as versions read once a frame (`drawStamps.ts`);
 * - its view (`viewValues.ts`): the view's first draw of a pass still runs in full, which brings the view up to date;
 * - its instances, vertex buffers, effect, and the engine state the pass draws with.
 *
 * While they are the same, the pass gets the draw's bundle and nothing else runs: the matrices of a mesh or instances that
 * moved are written to the buffers the bundle reads, and when its material's values alone changed (an animated sign), its
 * material is bound again for them to reach its buffers, as Unity's SRP Batcher uploads only what changed. Any other difference, and any draw Babylon
 * runs more than a plain draw for (observers, outlines, occlusion queries, two culling passes), goes through Babylon.
 *
 * Relies on Babylon internals (`RenderingGroup._RenderSorted`, `Mesh.render`, the WebGPU contexts): re-check on each
 * Babylon upgrade. Imported for its effect by `enginePbr.ts`. WebGPU only. Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { WebGPUShaderProcessor } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessor.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RenderingGroup } from "@babylonjs/core/Rendering/renderingGroup.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { activePlugins, type DrawStamp, type DrawStamps, type Plugin, restamp, stampsOf } from "./drawStamps";
import { follow, type Kept, keptDraw, useOwnValues } from "./steadyMaterials";
import { feedInstances, readyWith, stillReady, thinVersion } from "./steadyDraws";
import { blendedDepthPrepass } from "./queues";
import { type DrawContext, type Gpu, type MaterialContext, type Pipeline, viewHolds, type View } from "./viewValues";

// --- Babylon's internals --------------------------------------------------------------------------------------------

interface Context extends DrawContext {
  fastBundle?: object;
  isDirty(materialUpdateId: number): boolean;
}
interface Textures extends MaterialContext {
  updateId: number;
  isDirty: boolean;
  forceBindGroupCreation: boolean;
}
interface VertexBuffer {
  effectiveBuffer?: { underlyingResource: unknown } | null;
}
interface Engine extends Gpu {
  compatibilityMode: boolean;
  snapshotRendering: boolean;
  _currentDrawContext: Context | undefined;
  _currentEffect: Effect | null;
  _bundleList: { addBundle(bundle: object): void };
  _currentRenderTarget: object | null;
  _cacheRenderPipeline: { indexBuffer: { underlyingResource: unknown } | null; _vertexBuffers: Buffers | null; _overrideVertexBuffers: Buffers | null; _mrtEnabledMask: number; _writeMask: number };
  _depthCullingState: { depthTest: boolean; depthMask: boolean; depthFunc: number | null; zOffset: number; zOffsetUnits: number };
  _stencilStateComposer: { enabled: boolean };
  _alphaState: { alphaBlend: boolean };
  _drawCalls?: { current: number };
  currentSampleCount: number;
  getColorWrite(): boolean;
  setColorWrite(enable: boolean): void;
  setAlphaMode(mode: number): void;
  cullBackFaces: boolean | null;
  _reportDrawCall(): void;
}
type Buffers = Record<string, VertexBuffer | null | undefined>;
interface Observers {
  hasObservers(): boolean;
}
interface MeshInternals {
  _internalMeshDataInfo: Record<"_onBeforeRenderObservable" | "_onBeforeBindObservable" | "_onAfterRenderObservable" | "_onBeforeDrawObservable" | "_onBetweenPassObservable", Observers | null | undefined>;
  _internalAbstractMeshDataInfo: { _isActiveIntermediate: boolean; _isActive: boolean; _actAsRegularMesh: boolean };
  _occlusionDataStorage?: { occlusionType: number } | null;
  _geometry: { _vertexBuffers: Buffers } | null;
  renderOutline?: boolean;
  renderOverlay?: boolean;
}

// --- the pass -------------------------------------------------------------------------------------------------------

/** The engine and scene state a list of draws starts from, as values to compare. */
type Pass = readonly unknown[];
let pass: Pass = [];
let reading: unknown[] = [];

/** The last states each target was drawn from: draws from the same one share the object. */
const passes = new WeakMap<object, Pass[]>();
const KEEP_PASSES = 8;
const SCREEN = {};

function readPass(scene: Scene, engine: Engine): void {
  const d = engine._depthCullingState;
  const p = reading;
  p[0] = engine.currentSampleCount;
  p[1] = (d.depthTest ? 1 : 0) | (d.depthMask ? 2 : 0) | (engine.getColorWrite() ? 4 : 0) | (engine._stencilStateComposer.enabled ? 8 : 0) | (engine._alphaState.alphaBlend ? 16 : 0);
  p[2] = d.depthFunc;
  p[3] = engine.cullBackFaces;
  p[4] = scene.forceWireframe;
  p[5] = scene.forcePointsCloud;
  p[6] = scene.needsPreviousWorldMatrices;
  p[7] = readyWith(scene);
  const target = engine._currentRenderTarget ?? SCREEN;
  let known = passes.get(target);
  if (!known) passes.set(target, (known = []));
  const same = known.find((k) => k.every((v, i) => v === p[i]));
  if (same) {
    pass = same;
    return;
  }
  pass = p;
  reading = [];
  known.push(pass);
  if (known.length > KEEP_PASSES) known.shift();
}

// --- recorded draws -------------------------------------------------------------------------------------------------

/** A draw as it was recorded: what its commands depend on. */
interface Recorded {
  bundle: object;
  wrapper: DrawWrapper;
  effect: Effect;
  material: PBRBaseMaterial;
  kept: Kept;
  stamp: DrawStamp;
  /** Where its stamps are read from, looked up once. */
  stamps: DrawStamps;
  /** The mesh that draws it, and the flags of the mesh it is of. */
  mesh: Mesh;
  flags: MeshInternals["_internalAbstractMeshDataInfo"];
  view: View;
  viewVersion: number;
  pass: Pass;
  thin: number;
  count: number;
  /** Whether its mesh was mirrored, which turns its faces. */
  mirrored: boolean;
  instanced: boolean;
  /** Each vertex buffer it reads that isn't its geometry's (a stamp covers those), and the GPU buffer it was. */
  buffers: VertexBuffer[];
  gpu: unknown[];
  /**
   * The material's plugins whose draws do more than write values (`keptDraw`: a note that the material drew, engine
   * state for the draw), and the kind of draw each said this was when recorded. Null for a material with none.
   */
  notes: Plugin[] | null;
  kinds: number[] | null;
}
const recorded = new WeakMap<object, Recorded>();

/** The plugins of `material` that are told of a draw that isn't bound. */
function notesOf(material: PBRBaseMaterial): Plugin[] | null {
  const plugins = activePlugins(material);
  let notes: Plugin[] | null = null;
  if (plugins) for (let i = 0; i < plugins.length; i++) if (plugins[i]!.keptDraw) (notes ??= []).push(plugins[i]!);
  return notes;
}
/** Each thin draw's `thinVersion` when last drawn: the frame after a change still writes last frame's matrices. */
const thinDrawn = new WeakMap<object, number>();

const now: DrawStamp = { material: 0, shape: 0, mesh: 0, scene: 0, world: 0 };

/** Whether Babylon would do no more for `mesh` than draw it. */
function simple(mesh: Mesh, subMesh: SubMesh): boolean {
  const m = mesh as unknown as MeshInternals;
  const on = m._internalMeshDataInfo;
  return !(
    (subMesh.getMesh() as unknown as MeshInternals)._internalAbstractMeshDataInfo._actAsRegularMesh ||
    mesh.ignoreCameraMaxZ ||
    m.renderOutline ||
    m.renderOverlay ||
    m._occlusionDataStorage?.occlusionType ||
    on._onBeforeRenderObservable?.hasObservers() ||
    on._onBeforeBindObservable?.hasObservers() ||
    on._onAfterRenderObservable?.hasObservers() ||
    on._onBeforeDrawObservable?.hasObservers() ||
    on._onBetweenPassObservable?.hasObservers()
  );
}

const mirrored = (mesh: Mesh): boolean => mesh._getWorldMatrixDeterminant() < 0;

/** How `mesh` draws: alone, thin instances, or instances. */
const instanced = (mesh: Mesh): boolean => mesh.hasThinInstances || mesh.hasInstances;

/**
 * Write the values of a recorded draw whose material's values alone changed (an animated colour or intensity) to the
 * buffers its commands read, as Unity's SRP Batcher uploads only what changed: its material binds as Babylon binds it,
 * without the rest of a draw. False when that bind gave the draw other buffers or textures than its commands hold.
 */
function bindValues(r: Recorded, subMesh: SubMesh, context: Context, textures: Textures, engine: Engine): boolean {
  const { mesh, material, effect, kept: k } = r;
  const draw = engine._currentDrawContext;
  const own = engine._currentMaterialContext;
  const current = engine._currentEffect;
  engine._currentDrawContext = context;
  engine._currentMaterialContext = textures;
  engine._currentEffect = effect;
  material.bindForSubMesh(mesh.getWorldMatrix(), mesh, subMesh);
  // What Babylon's draw does with the effect's own block: its values go to the draw's buffer.
  const uniforms = (effect.getPipelineContext() as unknown as Pipeline | null)?.uniformBuffer;
  let same = keptDraw(context) === k;
  if (uniforms && same) {
    uniforms._updateOwnerKeyed(context);
    const slot = uniforms._slotByOwner.get(context);
    const buffer = uniforms.getBuffer();
    same = slot !== undefined && uniforms._buffers[slot]?.[0] === buffer;
    context.setBuffer(WebGPUShaderProcessor.LeftOvertUBOName, buffer);
  }
  material.unbind();
  engine._currentDrawContext = draw;
  engine._currentMaterialContext = own;
  engine._currentEffect = current;
  return same && !textures.isDirty && !textures.forceBindGroupCreation && !context.isDirty(textures.updateId);
}

/** Plays `subMesh` back when its draw would be the one recorded. */
function replay(subMesh: SubMesh, scene: Scene, engine: Engine): boolean {
  const wrapper = subMesh._drawWrapper;
  const context = wrapper.drawContext as unknown as Context | undefined;
  const r = context && recorded.get(context);
  if (!r || r.pass !== pass || context.fastBundle !== r.bundle || r.wrapper !== wrapper || r.effect !== wrapper.effect) return false;
  const textures = wrapper.materialContext as unknown as Textures | undefined;
  if (!textures || textures.isDirty || textures.forceBindGroupCreation || context.isDirty(textures.updateId)) return false;
  const mesh = r.mesh;
  if (subMesh.getRenderingMesh() !== mesh || subMesh.getMaterial() !== r.material || r.view.version !== r.viewVersion || !viewHolds(r.view, scene, mesh, engine)) return false;
  const was = r.stamp;
  if (!restamp(now, r.stamps, mesh, engine) || now.shape !== was.shape || now.mesh !== was.mesh || now.scene !== was.scene) return false;
  if (!simple(mesh, subMesh)) return false;
  if (mesh.hasThinInstances && (mesh.thinInstanceCount !== r.count || thinVersion(mesh) !== r.thin)) return false;
  if (instanced(mesh) !== r.instanced || (wrapper.defines as { isDirty?: boolean } | null)?.isDirty !== false) return false;
  for (let i = 0; i < r.buffers.length; i++) if (r.buffers[i]!.effectiveBuffer?.underlyingResource !== r.gpu[i]) return false;
  if (mesh.hasInstances && !mesh.hasThinInstances && !feedInstances(mesh, subMesh)) return false;
  const k = r.kept;
  const moved = k.stamp.world !== now.world;
  if (moved && mirrored(mesh) !== r.mirrored) return false;
  if (now.material !== was.material) {
    // Its material's values alone changed: they are bound, with its place, and the commands stay.
    if (!bindValues(r, subMesh, context, textures, engine)) return false;
    was.material = now.material;
  } else {
    if (k.uniforms && !useOwnValues(k.uniforms, k.slot)) return false;
    if (moved || k.moved) {
      const current = engine._currentDrawContext;
      engine._currentDrawContext = context;
      follow(k, now.world, engine);
      engine._currentDrawContext = current;
      if (context.isDirty(textures.updateId)) return false; // the mesh's values are in another buffer
    }
  }

  // Last, since it tells the plugins the material drew: the draw must still be the kind its commands were recorded as.
  const notes = r.notes;
  if (notes) for (let i = 0; i < notes.length; i++) if (notes[i]!.keptDraw!(subMesh, scene, engine as unknown as AbstractEngine, true) !== r.kinds![i]) return false;

  const flags = r.flags;
  if (flags._isActiveIntermediate) flags._isActiveIntermediate = false;
  else flags._isActive = false;
  engine._bundleList.addBundle(r.bundle);
  engine._reportDrawCall();
  return true;
}

/** Notes the draw Babylon just made of `subMesh`, when it can be played back. */
function record(subMesh: SubMesh, engine: Engine, calls: number): void {
  const wrapper = subMesh._drawWrapper;
  const context = wrapper.drawContext as unknown as Context | undefined;
  if (!context) return;
  recorded.delete(context);
  const mesh = subMesh.getRenderingMesh();
  const thin = mesh.hasThinInstances ? thinVersion(mesh) : 0;
  const thinSettled = thinDrawn.get(context) === thin;
  thinDrawn.set(context, thin);
  const kept = keptDraw(context);
  const material = subMesh.getMaterial();
  // One plain draw, with values that were last frame's too.
  if (!kept?.view || !thinSettled || !context.fastBundle || !(material instanceof PBRBaseMaterial) || kept.material !== material || kept.effect !== wrapper.effect) return;
  if ((engine._drawCalls?.current ?? 0) - calls !== 1 || engine._currentDrawContext !== context || engine._stencilStateComposer.enabled || !simple(mesh, subMesh)) return;
  if (mesh.hasInstances && !mesh.hasThinInstances && mesh.isVisible) return; // it draws itself too
  if (!stillReady(material, subMesh, instanced(mesh))) return;
  const state = engine._cacheRenderPipeline;
  const names = (engine._currentEffect as unknown as { _pipelineContext: { shaderProcessingContext: { attributeNamesFromEffect: string[] } } })._pipelineContext.shaderProcessingContext.attributeNamesFromEffect;
  const geometry = (mesh as unknown as MeshInternals)._geometry;
  const buffers: VertexBuffer[] = [];
  for (const name of names) {
    const buffer = state._overrideVertexBuffers?.[name] ?? state._vertexBuffers?.[name];
    if (buffer && buffer !== geometry?._vertexBuffers[name]) buffers.push(buffer);
  }
  const notes = notesOf(material);
  recorded.set(context, {
    bundle: context.fastBundle,
    wrapper,
    effect: kept.effect,
    material,
    kept,
    stamp: { ...kept.stamp },
    stamps: stampsOf(material, subMesh, engine),
    mesh,
    flags: (subMesh.getMesh() as unknown as MeshInternals)._internalAbstractMeshDataInfo,
    view: kept.view,
    viewVersion: kept.view.version,
    pass,
    thin,
    count: mesh.hasThinInstances ? mesh.thinInstanceCount : 0,
    mirrored: mirrored(mesh),
    instanced: instanced(mesh),
    buffers,
    gpu: buffers.map((b) => b.effectiveBuffer?.underlyingResource),
    notes,
    // Read in the pass it just drew in, where each plugin says again what its hard bind decided for that draw.
    kinds: notes && notes.map((p) => p.keptDraw!(subMesh, material.getScene(), engine as unknown as AbstractEngine, true)),
  });
}

// --- the lists a pass draws -----------------------------------------------------------------------------------------

interface SubMeshes {
  data: SubMesh[];
  length: number;
}
type RenderSorted = (subMeshes: SubMeshes, compare: ((a: SubMesh, b: SubMesh) => number) | null | undefined, camera: Camera | null, transparent: boolean, disableDepthPrePass: boolean) => void;
const groups = RenderingGroup as unknown as { _RenderSorted: RenderSorted & { replays?: boolean } };
const renderEach = groups._RenderSorted;
/** The lists being drawn, by depth (a draw may draw a list of its own), reused so a pass allocates none. */
const lists: SubMesh[][] = [];
let depth = 0;
if (!renderEach.replays) {
  const render: RenderSorted & { replays?: boolean } = (subMeshes, compare, camera, transparent, disableDepthPrePass) => {
    const scene = subMeshes.data[0]?.getMesh().getScene();
    const engine = scene?.getEngine() as unknown as Engine | undefined;
    if (!scene || !engine?.isWebGPU || engine.compatibilityMode || engine.snapshotRendering || scene._activeMeshesFrozen) {
      renderEach(subMeshes, compare, camera, transparent, disableDepthPrePass);
      return;
    }
    const n = subMeshes.length;
    let list = subMeshes.data;
    if (n !== list.length) {
      // The drawn part of Babylon's array, which is longer: copied, as Babylon's `slice` does, to a list kept for it.
      const into = (lists[depth] ??= []);
      for (let i = 0; i < n; i++) into[i] = list[i]!;
      into.length = n;
      list = into;
    }
    if (transparent) {
      const eye = camera ? camera.globalPosition : Vector3.ZeroReadOnly;
      for (const subMesh of list) {
        subMesh._alphaIndex = subMesh.getMesh().alphaIndex;
        subMesh._distanceToCamera = Vector3.Distance(subMesh.getBoundingInfo().boundingSphere.centerWorld, eye);
      }
    }
    if (compare) list.sort(compare);
    readPass(scene, engine);
    depth++;
    try {
      drawList(list, scene, engine, transparent, disableDepthPrePass);
    } finally {
      depth--;
    }
  };
  render.replays = true;
  groups._RenderSorted = render;
}

/** Draws a sorted list: each draw played back when it can be, else through Babylon. */
function drawList(list: SubMesh[], scene: Scene, engine: Engine, transparent: boolean, disableDepthPrePass: boolean): void {
  for (let i = 0; i < list.length; i++) {
    const subMesh = list[i]!;
    if (transparent && !disableDepthPrePass && blendedDepthPrepass(subMesh)) {
      engine.setColorWrite(false);
      engine.setAlphaMode(0);
      subMesh.render(false);
      engine.setColorWrite(true);
      subMesh.render(true);
      continue;
    }
    if (replay(subMesh, scene, engine)) continue;
    const calls = engine._drawCalls?.current ?? 0;
    subMesh.render(transparent);
    record(subMesh, engine, calls);
  }
}
