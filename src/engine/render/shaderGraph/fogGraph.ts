/**
 * Fog graphs (ADR 0676): a shader graph with the `fog` target describes volumetric fog's medium at a point, and
 * compiles to one KSL function (ADR 0250) that the froxel media pass calls per froxel, on WebGPU and WebGL2 alike, and
 * that a test can run as JavaScript:
 *
 * ```
 * FN(KV4, <name>, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3)  // returns (albedo, density ≥ 0)
 * GLOBAL(KV3, <name>Emission);                                        // set by the call
 * ```
 *
 * World Position reads `p`, Object Position `l` (a fog volume's unit-sphere point; the Fog's is `p`), Time `t`, and
 * the fog nodes the Fog's or a FogVolume's values in `s0`…`s3` (layout in `nodes.ts`). What fog graphs lack (UVs,
 * normals, the view, textures, lights, keywords, Custom Functions) reads zero, reported. Properties are uniforms named
 * `<name>_…`, declared in the code; the helpers the code calls are listed by name, for the caller to join once
 * (`fogHelpersKsl`) ahead of every graph's code. The walk is the surface compiler's (`graphWalk.ts`).
 */
import type { ShaderLevel } from "../../core/graphics";
import { OUTPUT_NODE_TYPE, parseShaderGraph, type ShaderGraph } from "../../scene/shaderGraph";
import { outputPorts, type ValueType } from "./nodes";
import { HELPERS_KSL } from "./kslHelpers";
import { helperOrder, type HelperName } from "./wgslHelpers";
import { hash, ident, walkShaderGraph, type CompiledUniform, type GraphLanguage } from "./graphWalk";
// JSON imports carry their attribute so Node (the server and CLIs, run from source) loads them as Vite does.
import fogGraphJson from "./fog/fog.shadergraph.json" with { type: "json" };
import volumeGraphJson from "./fog/volume.shadergraph.json" with { type: "json" };

export interface CompiledFogGraph {
  /** KSL: the graph's UNIFORM declarations, any custom functions, the emission global and the function. Helpers are NOT included (see `helperNames`). */
  code: string;
  /** The function's name (`name`). Signature: FN(KV4, <name>, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3): returns KV4(albedo, density) and sets GLOBAL(KV3, <name>Emission) (declared in `code`). */
  fn: string;
  /** `${name}Emission`. */
  emission: string;
  /** KSL helper functions the code calls, by name; the caller joins `fogHelpersKsl(union of names)` once before every graph's code. */
  helperNames: string[];
  /** Property uniforms, named `${name}_<…>` (types as `CompiledUniform`'s); value = the property's default. Fog graphs have no textures. */
  uniforms: CompiledUniform[];
  /** Everything wrong, as "Title (id): message". */
  problems: string[];
  /** The same problems by node id, for the editor. */
  nodeProblems: Record<string, string[]>;
  /** Resolved type of each output port (`node.port`). */
  portTypes: Record<string, ValueType>;
  /** Resolved type of each node's dynamic ports. */
  dynamicTypes: Record<string, ValueType>;
  /** Sub-graph files the graph uses (asset paths without `asset:`). */
  dependencies: string[];
  /** The graph has a Quality Branch, so the code depends on the shader level. */
  usesShaderLevel: boolean;
  /** A hash of the code and helper names: equal keys mean the same KSL. */
  key: string;
}

/** The built-in graphs (ADR 0676): what an empty `material` on the Fog and on a FogVolume draws. */
export const FOG_GRAPH_BUILTIN = "builtin:fog/fog.shadergraph.json";
export const FOG_VOLUME_GRAPH_BUILTIN = "builtin:fog/volume.shadergraph.json";

const BUILTINS: Record<string, unknown> = { [FOG_GRAPH_BUILTIN]: fogGraphJson, [FOG_VOLUME_GRAPH_BUILTIN]: volumeGraphJson };

/** A built-in fog graph, parsed (a fresh copy each call), or null for another reference. */
export function builtinFogGraph(ref: string): ShaderGraph | null {
  const raw = BUILTINS[ref];
  return raw === undefined ? null : parseShaderGraph(raw, ref).graph;
}

const KSL_TYPES: Record<ValueType, string> = { float: "KF", vec2: "KV2", vec3: "KV3", vec4: "KV4", texture: "KF" };
const UNIFORM_KSL: Record<CompiledUniform["type"], string> = { float: "KF", vec2: "KV2", vec3: "KV3", vec4: "KV4", sampler2D: "KF" };

/** KSL as a fog graph's function sees it: `p`, `l` and `t` are its parameters; nothing else built in exists. */
function fogLanguage(fn: string): GraphLanguage {
  return {
    id: "ksl",
    typeName: (t) => KSL_TYPES[t],
    declare: (type, name, expr) => `VAR(${KSL_TYPES[type]}, ${name}) = ${expr};`,
    builtin: (_stage, b) => (b === "worldPosition" ? "p" : b === "objectPosition" ? "l" : b === "time" ? "t" : null),
    uniformName: (index, property) => `${fn}_uP${index}_${ident(property)}`,
    readUniform: (name) => `UNI(${name})`,
    sample: null,
    hasHelper: (h) => HELPERS_KSL[h] !== undefined,
    limitedIn: "fog graphs",
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Compile `graph` as a fog graph into the KSL function `name` (an identifier; anything else is made one). Never throws
 * for a bad graph; see `problems`. A graph of another target compiles as if it were a fog graph (the caller decides
 * whether to use it).
 */
export function compileFogGraph(graph: ShaderGraph, name: string, options: { shaderLevel?: ShaderLevel } = {}): CompiledFogGraph {
  const fn = IDENTIFIER.test(name) ? name : ident(name);
  const walk = walkShaderGraph(graph, { language: fogLanguage(fn), target: "fog", shaderLevel: options.shaderLevel ?? "high" });
  const stage = walk.stage("fragment"); // one stage: per froxel
  const output = graph.nodes.find((n) => n.type === OUTPUT_NODE_TYPE) ?? { id: "output", type: OUTPUT_NODE_TYPE, position: [0, 0] as [number, number] };
  const ports = outputPorts("fog");
  const port = (id: string) => ports.find((p) => p.id === id)!;
  const density = stage.surface(output, port("density"));
  const albedo = stage.surface(output, port("albedo"));
  const emissionValue = stage.surface(output, port("emission"));
  const emission = `${fn}Emission`;
  const helperNames = helperOrder(stage.helpers);
  const code = [
    `// Myco fog graph ${fn} (ADR 0676)`,
    ...walk.uniforms.map((u) => `UNIFORM(${UNIFORM_KSL[u.type]}, ${u.name});`),
    `GLOBAL(KV3, ${emission});`,
    ...stage.functions.values(),
    `FN(KV4, ${fn}, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3) {`,
    ...stage.lines.map((l) => `  ${l}`),
    `  ${emission} = ${emissionValue};`,
    `  return KV4(${albedo}, max(${density}, 0.0));`,
    "}",
    "",
  ].join("\n");
  const { portTypes, dynamicTypes } = walk.types();
  return {
    code,
    fn,
    emission,
    helperNames,
    uniforms: walk.uniforms,
    problems: walk.problems,
    nodeProblems: walk.nodeProblems,
    portTypes,
    dynamicTypes,
    dependencies: [...walk.dependencies],
    usesShaderLevel: walk.usesShaderLevel(),
    key: hash(`${code}\u0000${helperNames.join(",")}`),
  };
}

/** The KSL of the helpers `names` (from `CompiledFogGraph.helperNames`), with those they need first, each once. Unknown names are skipped. */
export function fogHelpersKsl(names: Iterable<string>): string {
  const known = [...names].filter((n): n is HelperName => HELPERS_KSL[n as HelperName] !== undefined);
  return helperOrder(known)
    .map((h) => HELPERS_KSL[h])
    .join("");
}
