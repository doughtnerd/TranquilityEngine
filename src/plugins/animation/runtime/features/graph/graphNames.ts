// How the Animator API names a graph's layers and machines (ADR 0372, 0542): 0, undefined and "Base" the base layer,
// n ≥ 1 layer n − 1 of the compiled graph, otherwise a layer's name or a machine node's id.
import type { AnimatorLayer } from "../../types";
import type { GraphMeta } from "./asset";

/** @internal The machine `layer` names (default and 0: "Base"; a layer's name, n ≥ 1 its index + 1, or a machine node's id), or -1. */
export function machineFor(meta: GraphMeta, layer: AnimatorLayer | undefined): number {
  let key: string | undefined;
  if (layer === undefined || layer === 0 || layer === "Base") key = "Base";
  else if (typeof layer === "number") key = meta.compiled.layers[layer - 1];
  else key = layer;
  return key === undefined ? -1 : (meta.layerMachines.get(key) ?? -1);
}

/** @internal The input view's weight index of `layer` (a layer's name, or n ≥ 1 for layer n − 1), or -1. */
export function layerWeightIndex(meta: GraphMeta, layer: AnimatorLayer): number {
  const i = typeof layer === "number" ? layer - 1 : meta.compiled.layers.indexOf(layer);
  return Number.isInteger(i) && i >= 0 && i < meta.compiled.layers.length ? i : -1;
}
