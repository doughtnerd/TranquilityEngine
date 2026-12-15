// The Terrain card's detail edits (ADR 0761 §7): a terrain's settings with a layer's details added, removed or changed,
// as new values (the asset document keeps each as an undo step and writes the file).
import { defaultTerrainDetail, type TerrainLayerDetail, type TerrainSettings } from "../runtime/format";

/** `s` with layer `layer`'s details replaced by `details(old)`; `s` itself for a layer it doesn't have. */
function withDetails(s: TerrainSettings, layer: number, details: (old: readonly TerrainLayerDetail[]) => TerrainLayerDetail[]): TerrainSettings {
  const l = s.layers[layer];
  if (!l) return s;
  return { ...s, layers: s.layers.map((x, i) => (i === layer ? { ...x, details: details(x.details) } : x)) };
}

/** A new detail (the defaults: built-in grass) at the end of layer `layer`'s list. */
export function addDetail(s: TerrainSettings, layer: number): TerrainSettings {
  return withDetails(s, layer, (d) => [...d, defaultTerrainDetail()]);
}

/** Layer `layer` without its `index`th detail. */
export function removeDetail(s: TerrainSettings, layer: number, index: number): TerrainSettings {
  if (!s.layers[layer]?.details[index]) return s;
  return withDetails(s, layer, (d) => d.filter((_, i) => i !== index));
}

/** Layer `layer`'s `index`th detail with `patch` applied (ranges kept in order: a scale's min never passes its max). */
export function setDetail(s: TerrainSettings, layer: number, index: number, patch: Partial<TerrainLayerDetail>): TerrainSettings {
  const old = s.layers[layer]?.details[index];
  if (!old) return s;
  const next: TerrainLayerDetail = { ...old, ...patch };
  if (patch.scale) next.scale = [Math.min(patch.scale[0], patch.scale[1]), Math.max(patch.scale[0], patch.scale[1])];
  return withDetails(s, layer, (d) => d.map((x, i) => (i === index ? next : x)));
}
