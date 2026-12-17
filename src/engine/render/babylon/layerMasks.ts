/**
 * @internal Layers on the Babylon side (ADR 0696): layer `n` is bit `n` of a mesh's `layerMask`, a camera's
 * `layerMask` is its culling mask, and a light's `includeOnlyWithLayerMask` its own. Bit 31 is the editor's
 * (`EDITOR_LAYER_MASK`: the grid and axes), which only the scene view's cameras add. Babylon types stay in this folder
 * (ADR 0010).
 */
import type { Light as BabylonLight } from "@babylonjs/core/Lights/light.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { EVERYTHING, LAYER_BITS } from "../../core/layers";
import { EDITOR_LAYER_MASK } from "./editorContext";

/** The mask Babylon gives every new mesh. */
const BABYLON_DEFAULT_MASK = 0x0fffffff;

/** A mesh's mask for a node on `layer`. */
export function layerBit(layer: number): number {
  return 1 << layer;
}

/** The mask of something drawn on every layer (the sky: as in Unity, layers don't hide it). */
export const EVERY_LAYER = LAYER_BITS;

/** Put `mesh` on `layer` (only when it changed: Babylon's setter re-evaluates the mesh). */
export function setMeshLayer(mesh: AbstractMesh, layer: number): void {
  const mask = 1 << layer;
  if (mesh.layerMask !== mask) mesh.layerMask = mask;
}

/**
 * A view's camera mask: the camera's culling mask on layers 0–30; the scene view (`editorContent`) adds the editor's
 * bit and keeps only the layers its Layers menu shows (`sceneLayers`).
 */
export function cameraLayerMask(cullingMask: number, editorContent: boolean, sceneLayers: number): number {
  const layers = cullingMask & LAYER_BITS;
  return editorContent ? (layers & sceneLayers) | EDITOR_LAYER_MASK : layers;
}

/**
 * Light only the layers in `cullingMask`: Everything is Babylon's 0 ("every mesh"), Nothing excludes every bit, any
 * other mask includes only its layers. Writes only what changed (Babylon marks the lit meshes dirty on a write).
 */
export function setLightLayers(light: BabylonLight, cullingMask: number): void {
  const mask = cullingMask | 0;
  const include = mask === EVERYTHING || mask === 0 ? 0 : mask & LAYER_BITS;
  const exclude = mask === 0 ? -1 : 0;
  if (light.includeOnlyWithLayerMask !== include) light.includeOnlyWithLayerMask = include;
  if (light.excludeWithLayerMask !== exclude) light.excludeWithLayerMask = exclude;
}

/**
 * A mesh still on Babylon's default mask, which would put it on layers 0–27, goes on the Default layer (bit 0): a mesh
 * no render feature puts on its node's layer is then on Default, and a camera that leaves Default out leaves it out. A
 * mesh with a mask of its own (a feature's, a copy of another's) keeps it. The renderer runs it over the scene's meshes
 * each sync, before anything draws (Babylon announces new meshes only on a later tick).
 */
export function onDefaultLayer(mesh: AbstractMesh): void {
  if (mesh.layerMask === BABYLON_DEFAULT_MASK) mesh.layerMask = 1;
}

/**
 * Puts a scene's new meshes on the Default layer (`onDefaultLayer`), each once, when first swept. A sweep looks only at
 * the meshes added since the last one: Babylon appends a new mesh to `scene.meshes` and removes one with a splice, so the
 * meshes already looked at are a prefix of the list, which a removal from it shortens (Babylon reports a removal at once,
 * an addition only on a later tick). Before, the renderer asked a set about every mesh of the scene each frame.
 */
export class DefaultLayerSweep {
  /** The meshes looked at: always the first `swept` of the scene's list, and perhaps meshes no longer in it. */
  private readonly seen = new WeakSet<AbstractMesh>();
  private swept = 0;
  private readonly removed: Observer<AbstractMesh>;

  constructor(private readonly scene: Scene) {
    this.removed = scene.onMeshRemovedObservable.add((mesh) => {
      // One looked at left the prefix. (One removed again after being added back may be counted when it isn't in it:
      // the prefix then only shrinks further, and the next sweep looks at a few meshes again.)
      if (this.swept > 0 && this.seen.has(mesh)) this.swept--;
    });
  }

  /** Put the meshes added since the last sweep on Default, unless something gave them a mask of their own. */
  sweep(): void {
    const meshes = this.scene.meshes;
    const n = meshes.length;
    if (this.swept > n) this.swept = n;
    for (let i = this.swept; i < n; i++) {
      const mesh = meshes[i]!;
      if (this.seen.has(mesh)) continue;
      this.seen.add(mesh);
      onDefaultLayer(mesh);
    }
    this.swept = n;
  }

  dispose(): void {
    this.scene.onMeshRemovedObservable.remove(this.removed);
  }
}
