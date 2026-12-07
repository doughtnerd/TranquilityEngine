/**
 * Layers (ADR 0695, Unity's): the project's layer table (`render.layers`, index = layer number), the masks cameras and
 * lights cull by, and the `LayerMask` helpers scripts call. A mask is a 32-bit integer: bit `n` is layer `n`; -1 is
 * Everything. Layers are 0 to `MAX_LAYERS - 1`; bit 31 is the editor's (editor-only meshes), never a layer.
 */
import { MAX_LAYERS } from "./settings";
import { World } from "./World";

export { MAX_LAYERS };

/** The layer a node is on unless it says otherwise. */
export const DEFAULT_LAYER = 0;

/** Every layer (Unity's Everything): what a camera or light draws unless told otherwise. */
export const EVERYTHING = -1;

/** The bits that are layers: 0–30. */
export const LAYER_BITS = 0x7fffffff;

/** Whether `layer` is a layer number a node can be on: a whole number from 0 to `MAX_LAYERS - 1`. */
export function isLayer(layer: unknown): layer is number {
  return typeof layer === "number" && Number.isInteger(layer) && layer >= 0 && layer < MAX_LAYERS;
}

/** The layer number named `name` in `layers` (the first, if repeated), or -1. An empty name names no layer. */
export function layerIndex(layers: readonly string[], name: string): number {
  if (name === "") return -1;
  return layers.indexOf(name);
}

/** The mask of the layers `names` name in `layers`; unknown names add nothing. */
export function maskOf(layers: readonly string[], names: readonly string[]): number {
  let mask = 0;
  for (const name of names) {
    const i = layerIndex(layers, name);
    if (i >= 0) mask |= 1 << i;
  }
  return mask;
}

/** A mask as the 32-bit integer scene files hold: anything else (a fraction, NaN, a string) reads as Everything. */
export function normalMask(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value | 0 : EVERYTHING;
}

/**
 * Unity's `LayerMask` helpers over the current World's layer table (`render.layers`). Masks are plain numbers, as
 * `Camera.cullingMask` and `Light.cullingMask` hold them.
 */
export class LayerMask {
  /** Every layer. */
  static readonly everything = EVERYTHING;
  /** No layer. */
  static readonly nothing = 0;

  /** The mask of the named layers (`LayerMask.getMask("Water", "UI")`); unknown names add nothing. */
  static getMask(...names: string[]): number {
    return maskOf(World.require().settings.render.layers, names);
  }

  /** The number of the layer named `name`, or -1 when the project has none of that name. */
  static nameToLayer(name: string): number {
    return layerIndex(World.require().settings.render.layers, name);
  }

  /** The name of layer `layer`, or "" when it's unnamed or not a layer. */
  static layerToName(layer: number): string {
    return isLayer(layer) ? (World.require().settings.render.layers[layer] ?? "") : "";
  }

  /** Whether `mask` includes layer `layer`. */
  static contains(mask: number, layer: number): boolean {
    return isLayer(layer) && (mask & (1 << layer)) !== 0;
  }
}
