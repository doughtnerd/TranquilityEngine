// Layers in the editor (ADR 0696): the choices of the node header's Layer dropdown and the layer-mask dropdown's
// label and toggles, from the project's layer table (`render.layers`, index = layer number). Pure, so the views stay
// thin.
import { EVERYTHING, MAX_LAYERS } from "../engine/core/layers";

/** One layer in a dropdown: its number and label (`3: Water`, or `Layer 7` for an unnamed one a node is on). */
export interface LayerChoice {
  readonly layer: number;
  readonly label: string;
}

/** The named layers in number order, plus each of `current` that isn't named (so a node's own layer always shows). */
export function layerChoices(layers: readonly string[], current: readonly number[] = []): LayerChoice[] {
  const out: LayerChoice[] = [];
  for (let i = 0; i < Math.min(layers.length, MAX_LAYERS); i++) if (layers[i]) out.push({ layer: i, label: `${i}: ${layers[i]}` });
  for (const layer of current) if (!out.some((c) => c.layer === layer)) out.push({ layer, label: `Layer ${layer}` });
  return out.sort((a, b) => a.layer - b.layer);
}

/** The bits of the named layers. */
export function namedLayersMask(layers: readonly string[]): number {
  let mask = 0;
  for (let i = 0; i < Math.min(layers.length, MAX_LAYERS); i++) if (layers[i]) mask |= 1 << i;
  return mask;
}

/**
 * What a layer mask dropdown shows, as Unity's does: "Nothing", "Everything" (every named layer in it), the one layer's
 * name, or "Mixed…".
 */
export function maskLabel(mask: number, layers: readonly string[]): string {
  const named = namedLayersMask(layers);
  const shown = mask & named;
  if (shown === 0) return "Nothing";
  if (shown === named) return "Everything";
  const one = layerChoices(layers).filter((c) => (shown & (1 << c.layer)) !== 0);
  return one.length === 1 ? layers[one[0].layer] : "Mixed…";
}

/** `mask` with `layer` switched on or off. Switching on the last named layer gives Everything (-1), as Unity's does. */
export function withLayer(mask: number, layer: number, on: boolean, layers: readonly string[]): number {
  const next = on ? mask | (1 << layer) : mask & ~(1 << layer);
  const named = namedLayersMask(layers);
  return (next & named) === named ? EVERYTHING : next | 0;
}
