// Following a shader graph's renames into the files that name what it renamed (ADR 0618). A graph's property and
// keyword names are what materials drawn with it key their values by (`properties`, `keywords`), and a sub-graph's
// inputs and outputs are its Sub Graph nodes' ports in the graphs that use it (their wires and input values). Renaming
// one in the Shader Graph panel changes those files too, through `editor.assets.rewrite` (each file's owner: an open
// document across its history). Undoing the rename in the graph doesn't change them back.
import { portRef } from "../../../engine/scene/shaderGraph";
import { assetRefTarget, editor, type EditorProject } from "../../../editor/sdk";

/** A rename in a graph: a property (a sub-graph's input), a keyword, or a sub-graph's output. */
export interface GraphRename {
  readonly what: "property" | "keyword" | "output";
  readonly from: string;
  readonly to: string;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const names = (ref: unknown, path: string) => typeof ref === "string" && assetRefTarget(ref) === path;

/** `record` with key `from` renamed `to` in its place (a stale `to` replaced), or null when it has no `from`. */
function renamedKey(record: unknown, from: string, to: string): Json | null {
  if (!isObject(record) || !Object.prototype.hasOwnProperty.call(record, from)) return null;
  const out: Json = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === from) out[to] = v;
    else if (k !== to) out[k] = v;
  }
  return out;
}

/** A material file's JSON with its values for `graph`'s renamed property or keyword following it, or null. */
function renamedInMaterial(json: unknown, graph: string, r: GraphRename): Json | null {
  if (!isObject(json) || !names(json.shader, graph) || r.what === "output") return null;
  const key = r.what === "property" ? "properties" : "keywords";
  const next = renamedKey(json[key], r.from, r.to);
  return next ? { ...json, [key]: next } : null;
}

/** A graph file's JSON with its Sub Graph nodes drawing `sub` following its renamed input or output, or null. */
function renamedInSubGraphUser(json: unknown, sub: string, r: GraphRename): Json | null {
  if (!isObject(json) || !Array.isArray(json.nodes) || r.what === "keyword") return null;
  const users = json.nodes.filter((n): n is Json => isObject(n) && n.type === "subgraph" && isObject(n.settings) && names(n.settings.subgraph, sub));
  if (users.length === 0) return null;
  const ids = new Set(users.map((n) => String(n.id)));
  let changed = false;
  const nodes = json.nodes.map((n) => {
    if (r.what !== "property" || !isObject(n) || !ids.has(String(n.id))) return n;
    const inputs = renamedKey(n.inputs, r.from, r.to);
    if (!inputs) return n;
    changed = true;
    return { ...n, inputs };
  });
  const end = r.what === "property" ? "to" : "from";
  const refs = new Map([...ids].map((id) => [portRef(id, r.from), portRef(id, r.to)]));
  const edges = Array.isArray(json.edges)
    ? json.edges.map((e) => {
        const next = isObject(e) && typeof e[end] === "string" ? refs.get(e[end]) : undefined;
        if (!next) return e;
        changed = true;
        return { ...e, [end]: next };
      })
    : json.edges;
  return changed ? { ...json, nodes, edges } : null;
}

/**
 * Follow a rename in the graph at `graphPath` (done already) into the project's files: materials drawn with a graph
 * keep their values for a renamed property or keyword; graphs using a sub-graph keep the wires and values of a renamed
 * input or output. The status bar says which files it updated. Resolves to them.
 */
export async function followGraphRename(project: EditorProject, graphPath: string, r: GraphRename): Promise<string[]> {
  if (r.from === r.to) return [];
  const sub = editor.assets.kindOf(graphPath) === "shadersubgraph";
  const file = editor.assets.fileName(graphPath);
  const changed = await editor.assets.rewrite(project, {
    mentioned: (text) => text.includes(file),
    json: (json, path) => {
      if (path === graphPath) return null;
      const kind = editor.assets.kindOf(path);
      if (kind === "material") return sub ? null : renamedInMaterial(json, graphPath, r);
      if (kind === "shadergraph" || kind === "shadersubgraph") return sub ? renamedInSubGraphUser(json, graphPath, r) : null;
      return null;
    },
  });
  if (changed.length > 0) {
    const where = changed.length === 1 ? editor.assets.fileName(changed[0]) : `${changed.length} files`;
    editor.messages.info(`Renamed ${r.what} ${r.from} to ${r.to} in ${where} using ${file}.`, changed.join("\n"));
  }
  return changed;
}
