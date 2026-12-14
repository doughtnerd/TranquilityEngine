/**
 * Passes take a mesh's instances as one group (ADR 0736).
 *
 * For each pass, Babylon 9.32 (`ObjectRenderer._prepareRenderingManager`) walks every mesh of the list: is it ready,
 * which level of detail, is it masked, then registers it with the mesh it's an instance of. The instances of one mesh
 * draw together, so their answers are the same and only the registering matters. Here Babylon is given one instance of
 * each mesh, and the others then join it in the list it draws. The camera's passes share one cull list, so it is
 * grouped once for all of them.
 *
 * An instance that could be answered for differently (its own layer, a mirrored transform, outlined edges, a bounding
 * box, left out of the scene depth…) goes through Babylon by itself, with all the instances of its mesh.
 *
 * Relies on Babylon internals: re-check on each Babylon upgrade. Imported for its effect by `enginePbr.ts`. WebGPU only
 * (elsewhere the passes share one list of instances). Not public API (ADR 0010).
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { drawsAtHalfResolution } from "./lowResTransparency";
import { keptOutOfSceneDepth } from "./sceneDepthRegistry";

/** The instances of `source` in a list. */
interface Group {
  source: Mesh;
  instances: AbstractMesh[];
  /** Whether one instance can answer for all of them. */
  alike: boolean;
}
/** A list with one instance of each mesh, and the rest by mesh. */
interface Grouped {
  list: AbstractMesh[];
  groups: Group[];
}

/** Babylon's per-pass record of which instances to draw, by render id. */
interface PassInstances {
  visibleInstances: Record<number, AbstractMesh[] | undefined> | null | undefined;
}
interface SourceInternals {
  _instanceDataStorage: { useMonoDataStorageRenderPass: boolean };
  _getInstanceDataStorage(): PassInstances;
  _getWorldMatrixDeterminant(): number;
  _edgesRenderer: unknown;
}

/** Whether Babylon would do with `mesh` what it does with `first`, an instance of the same mesh. */
function alike(mesh: InstancedMesh, first: AbstractMesh, source: Mesh): boolean {
  const internals = mesh as unknown as SourceInternals;
  return (
    mesh.layerMask === first.layerMask &&
    internals._getWorldMatrixDeterminant() >= 0 === (source as unknown as SourceInternals)._getWorldMatrixDeterminant() >= 0 &&
    !internals._edgesRenderer &&
    !mesh.showBoundingBox &&
    !keptOutOfSceneDepth(mesh) &&
    !drawsAtHalfResolution(mesh)
  );
}

function group(list: readonly AbstractMesh[]): Grouped {
  const by = new Map<Mesh, Group>();
  const groups: Group[] = [];
  // Babylon sorts submeshes in the order their first mesh comes, so the order is the list's.
  let out: AbstractMesh[] = [];
  let mixed = false;
  let source: Mesh | null = null;
  let g: Group | undefined;
  for (const mesh of list) {
    if (!mesh?.isAnInstance) {
      out.push(mesh);
      continue;
    }
    if (mesh.isBlocked || !mesh.isEnabled() || !mesh.isVisible) continue; // Babylon leaves these out
    if ((mesh as InstancedMesh).sourceMesh !== source) {
      source = (mesh as InstancedMesh).sourceMesh;
      g = by.get(source);
    }
    if (!g) {
      const plain = !source.hasLODLevels && !source.edgesShareWithInstances && !(source as unknown as SourceInternals)._instanceDataStorage.useMonoDataStorageRenderPass;
      by.set(source, (g = { source, instances: [], alike: plain }));
      groups.push(g);
      out.push(mesh);
    }
    g.instances.push(mesh);
    if (g.alike && !alike(mesh as InstancedMesh, g.instances[0]!, source)) g.alike = false;
    if (!g.alike) mixed = true;
  }
  if (mixed) {
    out = [];
    for (const mesh of list) {
      const of = mesh?.isAnInstance ? by.get((mesh as InstancedMesh).sourceMesh) : undefined;
      if (!of || !of.alike || of.instances[0] === mesh) out.push(mesh);
    }
  }
  return { list: out, groups: groups.filter((x) => x.alike && x.instances.length > 1) };
}

/** Lists grouped this frame. */
const lists = new WeakMap<readonly AbstractMesh[], { frame: number; length: number; grouped: Grouped }>();

/** `list` grouped, once a frame: the passes of one camera are given the same array. */
function groupedOnce(list: readonly AbstractMesh[], frame: number): Grouped {
  const was = lists.get(list);
  if (was && was.frame === frame && was.length === list.length) return was.grouped;
  const grouped = group(list);
  lists.set(list, { frame, length: list.length, grouped });
  return grouped;
}

/** Babylon 9.32's `ObjectRenderer`, as far as preparing a pass goes. */
interface Renderer {
  _scene: Scene;
  _engine: { isWebGPU: boolean };
  renderList: AbstractMesh[] | null;
  enableBoundingBoxRendering: boolean;
  getCustomRenderList: ((layer: number, list: readonly AbstractMesh[] | null, length: number) => readonly AbstractMesh[] | null) | null;
}
type Prepare = (this: Renderer, passIndex?: number, winterIsComing?: boolean) => readonly AbstractMesh[];

const renderers = ObjectRenderer.prototype as unknown as { _prepareRenderingManager: Prepare & { grouped?: boolean } };
const prepareEach = renderers._prepareRenderingManager;
if (!prepareEach.grouped) {
  const prepare: Prepare & { grouped?: boolean } = function (this: Renderer, passIndex = 0, winterIsComing = false) {
    const scene = this._scene;
    const outlined = this.enableBoundingBoxRendering && scene.forceShowBoundingBoxes;
    // Babylon also masks by layer a list of its own choosing (no `renderList`), and keeps frozen lists.
    if (!this._engine.isWebGPU || !this.renderList || scene._activeMeshesFrozen || (scene.customLODSelector as unknown) || outlined) return prepareEach.call(this, passIndex, winterIsComing);
    const choose = this.getCustomRenderList;
    const chosen = choose ? choose.call(this, passIndex, this.renderList, this.renderList.length) : null;
    const list = chosen ?? this.renderList;
    const { list: short, groups } = chosen ? group(list) : groupedOnce(list, scene.getFrameId());
    const id = scene.getRenderId();
    const passes: (PassInstances["visibleInstances"])[] = [];
    for (const g of groups) {
      // Babylon adds to the list of a pass drawn again in one render; that one may be a group's, which others share.
      const drawn = (g.source as unknown as SourceInternals)._getInstanceDataStorage().visibleInstances;
      const held = drawn?.[id];
      if (held) drawn![id] = held.slice();
      passes.push(drawn);
    }
    this.getCustomRenderList = () => short;
    try {
      prepareEach.call(this, passIndex, winterIsComing);
    } finally {
      this.getCustomRenderList = choose;
    }
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]!;
      const drawn = passes[i] ?? (g.source as unknown as SourceInternals)._getInstanceDataStorage().visibleInstances;
      const now = drawn?.[id];
      if (!now || now[now.length - 1] !== g.instances[0]) continue; // not ready, or masked: none of them draws
      if (now.length === 1) drawn![id] = g.instances;
      else for (let k = 1; k < g.instances.length; k++) now.push(g.instances[k]!);
    }
    return list;
  };
  prepare.grouped = true;
  renderers._prepareRenderingManager = prepare;
}
