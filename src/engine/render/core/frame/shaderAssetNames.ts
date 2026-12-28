/**
 * @internal Where the old renderer's names (`shaderGraph/oldNames.ts`) stand in the files of a shader asset or a shader
 * graph, for what the core frame says of them (CM3 task D22): the file and line of each. Pure: the files are read by the
 * caller's `read`.
 */
import { normalizeAssetPath } from "../../../scene/assetPath";
import { parseShaderAsset } from "../../../scene/shaderAsset";
import { parseShaderGraph, SHADER_SUBGRAPH_SUFFIX } from "../../../scene/shaderGraph";
import { oldNames } from "../../shaderGraph/oldNames";

/** An old name at its place in the project's files. */
export interface OldNameSite {
  readonly name: string;
  /** The file and the line, as a message says it. */
  readonly at: string;
  /** The core has it under another name. */
  readonly rewritten: boolean;
}

/** A project's own WGSL: `head` is put before it (one line), so its names are what they are inside their function. */
interface Source {
  readonly code: string;
  readonly head: string;
  readonly at: (line: number) => string;
}

function sitesOf({ code, head, at }: Source): OldNameSite[] {
  const text = head ? `${head}\n${code}\n}` : code;
  return oldNames(text).map((n) => ({ name: n.name, at: at(text.slice(0, n.start).split("\n").length - (head ? 1 : 0)), rewritten: n.to !== null }));
}

function fileSource(file: string, head: string, read: (path: string) => unknown): Source[] {
  const code = read(file);
  return typeof code === "string" ? [{ code, head, at: (line) => `${file}:${line}` }] : [];
}

/** The Custom Functions of the graph (or sub-graph) file `path`. */
function functionSources(raw: unknown, path: string, read: (path: string) => unknown): Source[] {
  return parseShaderGraph(raw, path).graph.nodes.flatMap((node) => {
    const f = node.type === "customFunction" ? node.function : undefined;
    if (!f) return [];
    const params = f.inputs.flatMap((p) => (p.type === "texture" ? [p.name, `${p.name}Sampler`] : [p.name])).map((name) => `${name}: f32`);
    const head = `fn mycoOldScan(${params.join(", ")}) {${f.outputs.map((p) => ` var ${p.name}: f32;`).join("")}`;
    if (f.file) return fileSource(normalizeAssetPath(f.file), head, read);
    return f.wgsl ? [{ code: f.wgsl, head, at: (line: number) => `${path} (line ${line} of node "${node.id}"'s WGSL)` }] : [];
  });
}

/**
 * The old names in the project's own WGSL that the shader asset or graph `raw` (the file `path`) is made of, a name once
 * a line. `dependencies` are the files its compile read: the sub-graphs among them are looked through.
 */
export function oldNameSites(raw: unknown, path: string, shaderAsset: boolean, dependencies: readonly string[], read: (path: string) => unknown): OldNameSite[] {
  let sources: Source[];
  if (shaderAsset) {
    const wgsl = parseShaderAsset(raw, path).shader.wgsl;
    if (!wgsl) return [];
    sources = "file" in wgsl ? fileSource(normalizeAssetPath(wgsl.file), "", read) : [{ code: wgsl.code, head: "", at: (line) => `${path} (line ${line} of its WGSL)` }];
  } else {
    const subGraphs = dependencies.filter((d) => d.endsWith(SHADER_SUBGRAPH_SUFFIX)).map((d) => [d, read(d)] as const);
    sources = [[path, raw] as const, ...subGraphs].flatMap(([file, content]) => (content === undefined ? [] : functionSources(content, file, read)));
  }
  const once = new Map(sources.flatMap(sitesOf).map((s) => [`${s.name} ${s.at}`, s]));
  return [...once.values()];
}
