/**
 * Opaque draws that are last frame's are played back without running Babylon (ADR 0737), as Unreal caches its mesh draw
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
 * While they are the same, the pass gets the draw's bundle and nothing else runs: instances that moved are written to the
 * buffers the bundle reads. Any difference, and any draw Babylon
 * runs more than a plain draw for (observers, outlines, occlusion queries, two culling passes), goes through Babylon.
 *
 * Relies on Babylon internals (`RenderingGroup._RenderSorted`, `Mesh.render`, the WebGPU contexts): re-check on each
 * Babylon upgrade. Imported for its effect by `enginePbr.ts`. WebGPU only. Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RenderingGroup } from "@babylonjs/core/Rendering/renderingGroup.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { type DrawStamp, stampDraw } from "./drawStamps";
import { type Kept, keptDraw, useOwnValues } from "./steadyMaterials";
import { feedInstances, stillReady, thinVersion } from "./steadyDraws";
import { type DrawContext, type Gpu, type MaterialContext, viewHolds, type View } from "./viewValues";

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
  _bundleList: { addBundle(bundle: object): void };
  _currentRenderTarget: object | null;
  _currentEffect: { _pipelineContext: { shaderProcessingContext: { attributeNamesFromEffect: string[] } } };
  _cacheRenderPipeline: { indexBuffer: { underlyingResource: unknown } | null; _vertexBuffers: Buffers | null; _overrideVertexBuffers: Buffers | null; _mrtEnabledMask: number; _writeMask: number };
  _depthCullingState: { depthTest: boolean; depthMask: boolean; depthFunc: number | null; zOffset: number; zOffsetUnits: number };
  _stencilStateComposer: { enabled: boolean };
  _alphaState: { alphaBlend: boolean };
  _drawCalls?: { current: number };
  currentSampleCount: number;
  getColorWrite(): boolean;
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
  _geometry: { _vertexBuffers: Buffers; getIndexBuffer(): { underlyingResource: unknown } | null } | null;
  renderOutline?: boolean;
  renderOverlay?: boolean;
}

// --- the pass -------------------------------------------------------------------------------------------------------

/** The engine state a list of draws starts from, as values to compare. */
const pass: unknown[] = [];

function readPass(scene: Scene, engine: Engine): void {
  const d = engine._depthCullingState;
  pass[0] = engine._currentRenderTarget;
  pass[1] = engine.currentSampleCount;
  pass[2] = (d.depthTest ? 1 : 0) | (d.depthMask ? 2 : 0) | (engine.getColorWrite() ? 4 : 0) | (engine._stencilStateComposer.enabled ? 8 : 0) | (engine._alphaState.alphaBlend ? 16 : 0);
  pass[3] = d.depthFunc;
  pass[4] = engine.cullBackFaces;
  pass[5] = scene.forceWireframe;
  pass[6] = scene.forcePointsCloud;
  pass[7] = scene.needsPreviousWorldMatrices;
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
  view: View;
  viewVersion: number;
  pass: unknown[];
  thin: number;
  count: number;
  /** Each vertex buffer it reads of the mesh's geometry, and the GPU buffer it was. */
  names: string[];
  buffers: (VertexBuffer | null | undefined)[];
  gpu: unknown[];
  index: unknown;
}
const recorded = new WeakMap<object, Recorded>();
/** Each thin draw's `thinVersion` when last drawn: the frame after a change still writes last frame's matrices. */
const thinDrawn = new WeakMap<object, number>();

const now: DrawStamp = { material: 0, mesh: 0, scene: 0 };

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

/** How `mesh` draws: alone, thin instances, or instances. */
const instanced = (mesh: Mesh): boolean => mesh.hasThinInstances || mesh.hasInstances;

/** Plays `subMesh` back when its draw would be the one recorded. */
function replay(subMesh: SubMesh, scene: Scene, engine: Engine): boolean {
  const wrapper = subMesh._drawWrapper;
  const context = wrapper.drawContext as unknown as Context | undefined;
  const r = context && recorded.get(context);
  if (!r || context.fastBundle !== r.bundle || r.wrapper !== wrapper || r.effect !== wrapper.effect) return false;
  const textures = wrapper.materialContext as unknown as Textures | undefined;
  if (!textures || textures.isDirty || textures.forceBindGroupCreation || context.isDirty(textures.updateId)) return false;
  const mesh = subMesh.getRenderingMesh();
  if (subMesh.getMaterial() !== r.material || !viewHolds(r.view, scene, mesh, engine) || r.view.version !== r.viewVersion) return false;
  for (let i = 0; i < r.pass.length; i++) if (r.pass[i] !== pass[i]) return false;
  if (!stampDraw(now, r.material, mesh, subMesh, engine) || now.material !== r.stamp.material || now.mesh !== r.stamp.mesh || now.scene !== r.stamp.scene) return false;
  if (!simple(mesh, subMesh)) return false;
  if (mesh.hasThinInstances && (mesh.thinInstanceCount !== r.count || thinVersion(mesh) !== r.thin)) return false;
  if (!stillReady(r.material, subMesh, instanced(mesh))) return false;
  const geometry = (mesh as unknown as MeshInternals)._geometry;
  if (!geometry || geometry.getIndexBuffer()?.underlyingResource !== r.index) return false;
  for (let i = 0; i < r.names.length; i++) {
    const b = r.buffers[i];
    if (b?.effectiveBuffer?.underlyingResource !== r.gpu[i]) return false;
    const named = geometry._vertexBuffers[r.names[i]!];
    if (named && named !== b) return false;
  }
  if (mesh.hasInstances && !mesh.hasThinInstances && !feedInstances(mesh, subMesh)) return false;
  const k = r.kept;
  if (k.uniforms && !useOwnValues(k.uniforms, k.slot)) return false;

  const flags = (subMesh.getMesh() as unknown as MeshInternals)._internalAbstractMeshDataInfo;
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
  const state = engine._cacheRenderPipeline;
  const names = engine._currentEffect._pipelineContext.shaderProcessingContext.attributeNamesFromEffect;
  const buffers = names.map((name) => state._overrideVertexBuffers?.[name] ?? state._vertexBuffers?.[name]);
  const geometry = (mesh as unknown as MeshInternals)._geometry;
  recorded.set(context, {
    bundle: context.fastBundle,
    wrapper,
    effect: kept.effect,
    material,
    kept,
    stamp: { ...kept.stamp },
    view: kept.view,
    viewVersion: kept.view.version,
    pass: [...pass],
    thin,
    count: mesh.hasThinInstances ? mesh.thinInstanceCount : 0,
    names,
    buffers,
    gpu: buffers.map((b) => b?.effectiveBuffer?.underlyingResource),
    index: geometry?.getIndexBuffer()?.underlyingResource,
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
if (!renderEach.replays) {
  const render: RenderSorted & { replays?: boolean } = (subMeshes, compare, camera, transparent, disableDepthPrePass) => {
    const scene = subMeshes.data[0]?.getMesh().getScene();
    const engine = scene?.getEngine() as unknown as Engine | undefined;
    if (transparent || !scene || !engine?.isWebGPU || engine.compatibilityMode || engine.snapshotRendering || scene._activeMeshesFrozen) {
      renderEach(subMeshes, compare, camera, transparent, disableDepthPrePass);
      return;
    }
    const list = subMeshes.length === subMeshes.data.length ? subMeshes.data : subMeshes.data.slice(0, subMeshes.length);
    if (compare) list.sort(compare);
    readPass(scene, engine);
    for (const subMesh of list) {
      if (replay(subMesh, scene, engine)) continue;
      const calls = engine._drawCalls?.current ?? 0;
      subMesh.render(false);
      record(subMesh, engine, calls);
    }
  };
  render.replays = true;
  groups._RenderSorted = render;
}
