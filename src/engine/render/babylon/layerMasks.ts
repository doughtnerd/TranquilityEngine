/**
 * @internal Layers on the Babylon side (ADR 0696): layer `n` is bit `n` of a mesh's `layerMask`, a camera's
 * `layerMask` is its culling mask, and a light's `includeOnlyWithLayerMask` its own. Bit 31 is the editor's
 * (`EDITOR_LAYER_MASK`: the grid and axes), which only the scene view's cameras add. Babylon types stay in this folder
 * (ADR 0010).
 */
import type { Light as BabylonLight } from "@babylonjs/core/Lights/light.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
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
