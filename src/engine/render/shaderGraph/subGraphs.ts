/**
 * Reading a shader sub-graph file (ADR 0048, 0551) through `Assets`, parsed once per version of the file. The node
 * library's Sub Graph node and the compiler both read sub-graphs here.
 */
import { Assets, normalizeAssetPath } from "../../scene/Assets";
import type { ShaderGraph } from "../../scene/shaderGraph";
import { parseShaderGraph } from "../../scene/shaderGraph";

/** A sub-graph file read through `Assets`: the graph, an error, or null when there's no such file. */
export type ResolvedSubGraph = { graph: ShaderGraph; error?: undefined } | { graph?: undefined; error: string } | null;
const parsedSubGraphs = new WeakMap<object, ResolvedSubGraph>();

/** Read a sub-graph (ADR 0048) by asset path; parsed once per version of the file. */
export function resolveSubGraph(path: string): ResolvedSubGraph {
  const p = normalizeAssetPath(path);
  if (!p || !Assets.has(p)) return null;
  let raw: unknown;
  try {
    raw = Assets.json(p);
  } catch (err) {
    return { error: (err as Error).message };
  }
  if (typeof raw !== "object" || raw === null) return { error: `${p} isn't a sub-graph` };
  let r = parsedSubGraphs.get(raw);
  if (!r) {
    try {
      const { graph } = parseShaderGraph(raw, p);
      r = graph.subgraph ? { graph } : { error: `${p} is a shader graph, not a sub-graph` };
    } catch (err) {
      r = { error: (err as Error).message };
    }
    parsedSubGraphs.set(raw, r);
  }
  return r;
}
