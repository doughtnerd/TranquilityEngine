// Following a shader graph's renames into the files that name what it renamed (ADR 0618). A graph's property and
// keyword names are what materials drawn with it key their values by (`properties`, `keywords`), and a sub-graph's
// inputs and outputs are its Sub Graph nodes' ports in the graphs that use it (their wires and input values). Renaming
// one in the Shader Graph panel changes those files too, through `editor.assets.rewrite` (each file's owner: an open
// document across its history). A sub-graph's keyword is the keyword of every graph using it that doesn't declare one of
// that name itself, so materials drawn with those graphs follow too (ADR 0659). Undoing the rename in the graph doesn't
// change the other files back (ADR 0302's per-file undo); scripts naming the old name aren't rewritten, but the status
// message lists them (ADR 0659). Animation clips and timelines animating the old property on a MeshRenderer
// (`material.<name>`, `materials[N].<name>`) are listed the same way, not rewritten (ADR 0661): a track names a node
// path relative to whichever Animator or director plays it, so which material it reaches is only known per instance.
import { parseFieldPath } from "../../../engine/animation/bindingPath";
import { ANIM_SOURCE_SUFFIX } from "../../../engine/animation/animSource";
import { TIMELINE_SUFFIX } from "../../../engine/animation/timeline";
import { portRef, type ShaderGraph } from "../../../engine/scene/shaderGraph";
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

/** A material file's JSON with its values for a renamed property or keyword of the graph it draws (one of `graphs`) following it, or null. */
function renamedInMaterial(json: unknown, graphs: ReadonlySet<string>, r: GraphRename): Json | null {
  if (!isObject(json) || typeof json.shader !== "string" || !graphs.has(assetRefTarget(json.shader)) || r.what === "output") return null;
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

const isGraphKind = (kind: string) => kind === "shadergraph" || kind === "shadersubgraph";

/**
 * The shader graphs (not sub-graphs) whose keyword `keyword` is sub-graph `sub`'s: those using it, directly or through
 * other sub-graphs, that don't declare a keyword of that name themselves (theirs would win, ADR 0106).
 */
function graphsTakingSubKeyword(project: EditorProject, sub: string, keyword: string): Set<string> {
  const graphs = new Map<string, ShaderGraph>();
  for (const f of project.files) if (f !== sub && isGraphKind(editor.assets.kindOf(f))) graphs.set(f, editor.assets.read<ShaderGraph>(project, f).value);
  const users = new Set<string>();
  for (let found = [sub]; found.length > 0; ) {
    const next: string[] = [];
    for (const [path, graph] of graphs) {
      if (users.has(path)) continue;
      if (graph.nodes.some((n) => n.type === "subgraph" && found.some((s) => names(n.settings?.subgraph, s)))) {
        users.add(path);
        next.push(path);
      }
    }
    found = next;
  }
  return new Set([...users].filter((p) => !graphs.get(p)!.subgraph && !(graphs.get(p)!.keywords ?? []).some((k) => k.name === keyword)));
}

/** The material methods scripts set, read or clear a property or keyword with by name (ADR 0049, 0106, 0107). */
const SCRIPT_METHODS: Record<"property" | "keyword", string> = {
  property: "setMaterialProperty|getMaterialProperty|clearMaterialProperty|setColor|setFloat|setVector|setTexture|getColor|getFloat|getVector|getTexture|hasOverride|clear",
  keyword: "setKeyword|getKeyword|isKeywordEnabled|clearKeyword",
};
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each script line (`path:line`) passing property or keyword `name` to a material method as a string literal. */
function scriptUses(project: EditorProject, what: "property" | "keyword", name: string): string[] {
  const call = new RegExp(`\\.(?:${SCRIPT_METHODS[what]})\\s*\\(\\s*(["'\`])${escapeRegExp(name)}\\1`);
  const out: string[] = [];
  for (const path of [...project.scripts.keys()].sort()) {
    project.scripts.get(path)!.split("\n").forEach((line, i) => {
      if (call.test(line)) out.push(`${path}:${i + 1}`);
    });
  }
  return out;
}

const MESH_RENDERER = "engine.MeshRenderer";

/** Whether `json` holds, at any depth, a track target animating MeshRenderer material property `name`. */
function animatesMaterialProperty(json: unknown, name: string): boolean {
  if (Array.isArray(json)) return json.some((v) => animatesMaterialProperty(v, name));
  if (!isObject(json)) return false;
  const t = json.target;
  if (isObject(t) && t.component === MESH_RENDERER && typeof t.field === "string" && parseFieldPath(t.field).material?.name === name) return true;
  return Object.values(json).some((v) => isObject(v) || Array.isArray(v) ? animatesMaterialProperty(v, name) : false);
}

/**
 * The animation clips and timelines with a track animating MeshRenderer material property `name` (ADR 0661). They are
 * listed, not rewritten: a track's node path is relative to whichever Animator or director plays it, and the renderer's
 * material can differ per instance, so a track can't be tied to the renamed graph's materials safely.
 */
function clipUses(project: EditorProject, name: string): string[] {
  const out: string[] = [];
  for (const path of [...project.files].sort()) {
    if (!path.endsWith(ANIM_SOURCE_SUFFIX) && !path.endsWith(TIMELINE_SUFFIX)) continue;
    const text = project.textOf(path);
    if (!text || !text.includes(name) || !text.includes(MESH_RENDERER)) continue;
    try {
      if (animatesMaterialProperty(JSON.parse(text), name)) out.push(path);
    } catch {
      // A broken file animates nothing.
    }
  }
  return out;
}

/**
 * Follow a rename in the graph at `graphPath` (done already) into the project's files: materials drawn with a graph
 * keep their values for a renamed property or keyword (a sub-graph's keyword: materials drawn with the graphs taking
 * it); graphs using a sub-graph keep the wires and values of a renamed input or output. The status bar says which files
 * it updated, which script lines still name the old property or keyword (scripts aren't rewritten, ADR 0659), and
 * which animation clips and timelines still animate the old property (listed, not rewritten, ADR 0661).
 * Resolves to the files updated.
 */
export async function followGraphRename(project: EditorProject, graphPath: string, r: GraphRename): Promise<string[]> {
  if (r.from === r.to) return [];
  const sub = editor.assets.kindOf(graphPath) === "shadersubgraph";
  const file = editor.assets.fileName(graphPath);
  // The graphs whose materials key a value by the renamed name: the graph itself, or those taking a sub-graph's keyword.
  const materialGraphs = !sub ? new Set([graphPath]) : r.what === "keyword" ? graphsTakingSubKeyword(project, graphPath, r.from) : new Set<string>();
  const mentioned = [...(sub ? [file] : []), ...[...materialGraphs].map((g) => editor.assets.fileName(g))];
  const changed = await editor.assets.rewrite(project, {
    mentioned: (text) => mentioned.some((f) => text.includes(f)),
    json: (json, path) => {
      if (path === graphPath) return null;
      const kind = editor.assets.kindOf(path);
      if (kind === "material") return renamedInMaterial(json, materialGraphs, r);
      if (isGraphKind(kind)) return sub ? renamedInSubGraphUser(json, graphPath, r) : null;
      return null;
    },
  });
  // Scripts name a material's properties and keywords: not a sub-graph's inputs or outputs.
  const scripts = r.what !== "output" && materialGraphs.size > 0 ? scriptUses(project, r.what, r.from) : [];
  // Clips animate material properties only (ADR 0452): keywords aren't animatable.
  const clips = r.what === "property" && materialGraphs.size > 0 ? clipUses(project, r.from) : [];
  const parts: string[] = [];
  if (changed.length > 0) parts.push(`Renamed ${r.what} ${r.from} to ${r.to} in ${changed.length === 1 ? editor.assets.fileName(changed[0]) : `${changed.length} files`} using ${file}.`);
  if (scripts.length > 0) parts.push(`${scripts.length === 1 ? `${scripts[0]} still names` : `${scripts.length} script lines still name`} ${r.what} "${r.from}": scripts aren't renamed.`);
  if (clips.length > 0) parts.push(`${clips.length === 1 ? `${editor.assets.fileName(clips[0])} may still animate` : `${clips.length} animations may still animate`} property "${r.from}": animations aren't renamed.`);
  if (parts.length > 0) {
    const at = scripts[0]?.match(/^(.*):(\d+)$/);
    const open = at
      ? { label: "Open", run: () => editor.assets.openScript(at[1], { line: Number(at[2]), column: 1 }) }
      : clips.length > 0
        ? { label: "Open", run: () => void editor.assets.open(clips[0]) }
        : undefined;
    editor.messages.info(parts.join(" "), [...changed, ...scripts, ...clips].join("\n"), open);
  }
  return changed;
}
