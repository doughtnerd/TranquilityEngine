/**
 * The shader graph walk (ADR 0047, 0676): what the compiler does for every output language. It types each node's
 * ports, then turns each node an output reaches into locals (one per output port) in dependency order, so a value used
 * twice is computed once. Problems never stop a walk: an unknown node, a missing property or a loop is reported, and
 * the input it fed reads its default.
 *
 * The language (`GraphLanguage`) says how a local is declared, what a type, a built-in value and a uniform read are
 * called, and what the graph can't read there. `compile.ts` walks in WGSL for surfaces (Babylon's PBR material);
 * `fogGraph.ts` walks in KSL for fog graphs (the froxel media pass, ADR 0676). Pure TypeScript, no renderer.
 */
import type { ShaderLevel } from "../../core/graphics";
import { parseHex, srgbToLinear } from "../../core/colorSpace";
import { Assets, normalizeAssetPath } from "../../scene/Assets";
import { projectFileKind } from "../../scene/projectFiles";
import { keywordClash, keywordConstant, type ShaderKeyword } from "../../scene/shaderKeywords";
import { OUTPUT_NODE_TYPE, portRef, splitPortRef, type GraphNode, type GraphPropertyType, type GraphValue, type InputValue, type ShaderGraph, type ShaderGraphTarget } from "../../scene/shaderGraph";
import { PORT_SIZE, canConnectTypes, nodeDef, nodePorts, nodeWorksIn, type Builtin, type EmitContext, type FrameValue, type PortDef, type ShaderStage, type ValueType } from "./nodes";
import { HELPER_DEPS, type HelperName } from "./wgslHelpers";
import { resolveSubGraph } from "./subGraphs";
import { wgslType } from "./wgsl";

export interface CompiledUniform {
  name: string;
  type: "float" | "vec2" | "vec3" | "vec4" | "sampler2D";
  /** Set for a graph property: its name and type (a material may override its value). */
  property?: string;
  propertyType?: GraphPropertyType;
  /** The value: the property's default, or an inline texture's path ("" reads white). */
  value: GraphValue;
  /** Textures: sampled as linear data (normal maps), not sRGB colour (ADR 0048). */
  linear?: boolean;
}

/** How a walk writes code: one per output language. */
export interface GraphLanguage {
  /** What node emits are told (`EmitContext.language`). */
  readonly id: "wgsl" | "ksl";
  /** A value type's name: `vec3f` in WGSL, `KV3` in KSL. */
  typeName(t: ValueType): string;
  /** A local's declaration. */
  declare(type: ValueType, name: string, expr: string): string;
  /** A built-in value's expression in a stage, or null where the graph can't read it (it reads zero, reported). */
  builtin(stage: ShaderStage, b: Builtin | FrameValue): string | null;
  /** The uniform of the graph's `index`th property, named `property`. */
  uniformName(index: number, property: string): string;
  /** A uniform read: `uniforms.<name>`, `UNI(<name>)`. */
  readUniform(name: string): string;
  /** A texture sample in a stage; null where there are no textures (texture inputs and properties read zero). */
  readonly sample: ((texture: string, uv: string, stage: ShaderStage) => string) | null;
  /** True when the language has a node's helper (`EmitContext.helper`); a node that needs a missing one reads zero, reported. */
  hasHelper(h: HelperName): boolean;
  /** Where its limits come from, for problems: "fog graphs" ("doesn't work in fog graphs"). */
  readonly limitedIn: string;
}

/** A value read by a node: an expression and its type. */
export interface Value {
  expr: string;
  type: ValueType;
}

const BUILTIN_TYPES: Record<Builtin | FrameValue, ValueType> = {
  uv: "vec2",
  objectPosition: "vec3",
  worldPosition: "vec3",
  viewPosition: "vec3",
  objectNormal: "vec3",
  worldNormal: "vec3",
  viewNormal: "vec3",
  viewDirection: "vec3",
  vertexColor: "vec4",
  time: "float",
  resolution: "vec2",
  pixel: "vec2",
  lightColor2D: "vec3",
  lightDirection2D: "vec3",
};

/** Built-in values as problems name them. */
const BUILTIN_LABELS: Record<Builtin | FrameValue, string> = {
  uv: "UV",
  objectPosition: "object position",
  worldPosition: "world position",
  viewPosition: "view position",
  objectNormal: "object normal",
  worldNormal: "world normal",
  viewNormal: "view normal",
  viewDirection: "view direction",
  vertexColor: "vertex colour",
  time: "time",
  resolution: "screen resolution",
  pixel: "screen position",
  lightColor2D: "2D light colour",
  lightDirection2D: "2D light direction",
};

/** A float literal: `1` → `1.0`. */
function floatLiteral(n: number): string {
  if (!Number.isFinite(n)) return "0.0";
  const s = String(n);
  return /[.e]/i.test(s) ? s : `${s}.0`;
}

const SIZE_TYPE = ["float", "float", "vec2", "vec3", "vec4"] as const;
const sizeOf = (t: ValueType) => (t === "texture" ? 1 : PORT_SIZE[t]);

/** A hex colour (`#rgb[a]`, `#rrggbb[aa]`, ADR 0461) as linear `[r, g, b, a]`; anything else reads as white. */
export function linearColor(hex: string): [number, number, number, number] {
  const [r, g, b, a] = parseHex(hex) ?? [1, 1, 1, 1];
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), a];
}

/** Convert an expression between value types (type names from `typeName`): floats fill every component, wider vectors are truncated, narrower ones padded (alpha with 1). */
export function convertIn(typeName: (t: ValueType) => string, expr: string, from: ValueType, to: ValueType): string {
  if (from === to || from === "texture" || to === "texture") return expr;
  const T = typeName(to);
  if (from === "float") return `${T}(${expr})`;
  const n = PORT_SIZE[from], m = PORT_SIZE[to];
  if (m === 1) return `${expr}.x`;
  if (m < n) return `${expr}.${"xyzw".slice(0, m)}`;
  const pad = m === 4 ? (n === 2 ? ", 0.0, 1.0" : ", 1.0") : ", 0.0";
  return `${T}(${expr}${pad})`;
}

/** An inline value as a literal of `type` (type names from `typeName`); colours are sRGB and become linear. */
function literalIn(typeName: (t: ValueType) => string, value: InputValue, type: ValueType, color: boolean): string {
  const lin = (v: number, i: number) => (color && i < 3 ? srgbToLinear(v) : v);
  if (type === "texture") return "0.0";
  const size = PORT_SIZE[type];
  const T = typeName(type);
  if (typeof value === "number") {
    const v = floatLiteral(lin(value, 0));
    return size === 1 ? v : `${T}(${color ? [0, 1, 2].slice(0, size).map((i) => floatLiteral(lin(value, i))).concat(size === 4 ? ["1.0"] : []).join(", ") : v})`;
  }
  const parts = Array.from({ length: size }, (_, i) => floatLiteral(lin(value[i] ?? (i === 3 ? 1 : 0), i)));
  return size === 1 ? parts[0] : `${T}(${parts.join(", ")})`;
}

const inlineType = (v: InputValue | undefined): ValueType => (Array.isArray(v) ? SIZE_TYPE[Math.min(4, Math.max(2, v.length))] : "float");

/** A shader-safe identifier fragment. */
export const ident = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "x";
/** A port id usable as it is after `m<n>_` in a local's name. */
const PORT_IDENT = /^[A-Za-z0-9_]+$/;

/** A graph property's uniform type. */
export const PROPERTY_UNIFORM: Record<GraphPropertyType, CompiledUniform["type"]> = { float: "float", vector2: "vec2", vector3: "vec3", vector4: "vec4", color: "vec4", texture: "sampler2D" };
const valueTypeOf = (t: CompiledUniform["type"]): ValueType => (t === "sampler2D" ? "texture" : t);

export function hash(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 + c, 2246822519) ^ (h2 >>> 13);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

interface NodeTypes {
  dynamic: ValueType;
  outputs: Record<string, ValueType>;
}

type Source = { node: string; port: string };

/** One graph being compiled: the root graph, or a sub-graph expanded inside it (ADR 0048). */
export interface Scope {
  graph: ShaderGraph;
  nodes: Map<string, GraphNode>;
  index: Map<string, number>;
  incoming: Map<string, Source>;
  types: Map<string, NodeTypes>;
  typing: Set<string>;
  /** Prefix for the locals of this scope's nodes, so two uses of a sub-graph don't collide. */
  prefix: string;
  /** A sub-graph's property values, from its Sub Graph node's inputs; null for the root graph (uniforms). */
  bindings: Map<string, Value> | null;
  /** Report a problem about one of this scope's nodes. */
  problem(id: string, message: string): void;
  /** Sub-graph files this scope sits inside, to refuse one that contains itself. */
  stack: string[];
}

const titleOf = (node: GraphNode | undefined, id: string) => (node && nodeDef(node.type)?.title) ?? node?.type ?? id;

function makeScope(graph: ShaderGraph, prefix: string, bindings: Map<string, Value> | null, problem: Scope["problem"], stack: string[]): Scope {
  const scope: Scope = {
    graph,
    nodes: new Map(graph.nodes.map((n) => [n.id, n])),
    index: new Map(graph.nodes.map((n, i) => [n.id, i])),
    incoming: new Map(),
    types: new Map(),
    typing: new Set(),
    prefix,
    bindings,
    problem,
    stack,
  };
  for (const e of graph.edges) {
    const from = splitPortRef(e.from), to = splitPortRef(e.to);
    const a = scope.nodes.get(from.node), b = scope.nodes.get(to.node);
    const out = a && nodePorts(a, graph).outputs.find((p) => p.id === from.port);
    const inp = b && nodePorts(b, graph).inputs.find((p) => p.id === to.port);
    if (!out || !inp) {
      problem(b ? to.node : from.node, `the connection ${e.from} → ${e.to} goes to a port that isn't there`);
      continue;
    }
    if (!canConnectTypes(out.type, inp.type)) {
      problem(to.node, `${inp.label} can't take ${out.type === "texture" ? "a texture" : "a number or vector"}`);
      continue;
    }
    if (!scope.incoming.has(e.to)) scope.incoming.set(e.to, from);
  }
  return scope;
}

function nodeTypes(scope: Scope, id: string): NodeTypes {
  const known = scope.types.get(id);
  if (known) return known;
  const node = scope.nodes.get(id);
  if (!node || scope.typing.has(id)) return { dynamic: "float", outputs: {} };
  scope.typing.add(id);
  const ports = nodePorts(node, scope.graph);
  let width = 1;
  for (const p of ports.inputs) {
    if (p.type !== "dynamic") continue;
    const src = scope.incoming.get(portRef(id, p.id));
    const t = src ? (nodeTypes(scope, src.node).outputs[src.port] ?? "float") : inlineType(node.inputs?.[p.id]);
    width = Math.max(width, sizeOf(t));
  }
  const dynamic = SIZE_TYPE[width];
  const outputs: Record<string, ValueType> = {};
  for (const o of ports.outputs) outputs[o.id] = o.type === "dynamic" ? dynamic : o.type;
  scope.typing.delete(id);
  const result = { dynamic, outputs };
  scope.types.set(id, result);
  return result;
}

/** One shader stage's code: its statements, the helpers and functions they call, the textures they sample. */
export interface WalkStage {
  readonly stage: ShaderStage;
  readonly lines: string[];
  readonly helpers: Set<HelperName>;
  readonly functions: Map<string, string>;
  /** Texture uniforms this stage samples (WGSL declares them per stage). */
  readonly textures: Set<string>;
  /** A built-in value; where the language can't read it, zero, and `problem` hears why. */
  builtin(b: Builtin | FrameValue, problem?: (m: string) => void): string;
  sample(texture: string, uv: string): string;
  helper(name: HelperName): void;
  /** A node input's expression, converted to the port's type (`dynamic` resolved to `dynamic`). */
  input(scope: Scope, node: GraphNode, port: PortDef, dynamic: ValueType): string;
  /** Evaluate an output-node input into a local (`mOut_<port>`), returning its name. */
  surface(output: GraphNode, port: PortDef): string;
}

/** A walk over one graph: its stages share the uniforms, problems and types. */
export interface GraphWalk {
  readonly root: Scope;
  /** A new stage to evaluate output inputs in. */
  stage(stage: ShaderStage): WalkStage;
  readonly uniforms: CompiledUniform[];
  readonly problems: string[];
  readonly nodeProblems: Record<string, string[]>;
  readonly dependencies: Set<string>;
  /** The graph's keywords, then those only sub-graphs declare that Keyword nodes use (ADR 0106). */
  readonly keywords: ShaderKeyword[];
  /** A Quality Branch was reached, so the code depends on the shader level. */
  usesShaderLevel(): boolean;
  /** Types for every node, reached or not (the editor colours all wires). */
  types(): { portTypes: Record<string, ValueType>; dynamicTypes: Record<string, ValueType> };
  literal(value: InputValue, type: ValueType, color: boolean): string;
  convert(expr: string, from: ValueType, to: ValueType): string;
  declare(type: ValueType, name: string, expr: string): string;
}

/**
 * Start walking `graph` in `language`, as a graph of `target` (which nodes work: `NodeDef.targets`, and in fog graphs
 * `NodeDef.notInFog`). Stages evaluate what they're asked for; nothing is emitted until then.
 */
export function walkShaderGraph(graph: ShaderGraph, options: { language: GraphLanguage; target: ShaderGraphTarget; shaderLevel: ShaderLevel }): GraphWalk {
  const { language: lang, target, shaderLevel } = options;
  const literalOf = (value: InputValue, type: ValueType, color: boolean) => literalIn(lang.typeName, value, type, color);
  const convertTo = (expr: string, from: ValueType, to: ValueType) => convertIn(lang.typeName, expr, from, to);
  const declare = lang.declare;
  const fog = target === "fog";
  const unavailable = `doesn't work in ${lang.limitedIn}; it reads zero`;
  let usesShaderLevel = false;
  const problems: string[] = [];
  const nodeProblems: Record<string, string[]> = {};
  const dependencies = new Set<string>();
  const keywords: ShaderKeyword[] = [...(graph.keywords ?? [])];
  const root = makeScope(
    graph,
    "",
    null,
    (id, message) => {
      const list = (nodeProblems[id] ??= []);
      if (list.includes(message)) return;
      list.push(message);
      problems.push(`${titleOf(graph.nodes.find((n) => n.id === id), id)} (${id}): ${message}`);
    },
    [],
  );

  // --- uniforms ------------------------------------------------------------------------------------
  const uniforms: CompiledUniform[] = [];
  const textures = lang.sample !== null;
  const propertyUniform = (name: string): Value | null => {
    const i = graph.properties.findIndex((p) => p.name === name);
    if (i < 0) return null;
    const p = graph.properties[i];
    if (p.type === "texture" && !textures) return { expr: "0.0", type: "texture" };
    const uname = lang.uniformName(i, p.name);
    if (!uniforms.some((u) => u.name === uname)) uniforms.push({ name: uname, type: PROPERTY_UNIFORM[p.type], property: p.name, propertyType: p.type, value: p.value });
    return { expr: p.type !== "texture" ? lang.readUniform(uname) : uname, type: valueTypeOf(PROPERTY_UNIFORM[p.type]) };
  };
  /** A texture the drawing component supplies (ADR 0415: `@sprite`, `@secondary:<name>`), as a texture property it overrides. */
  const drawTextureUniform = (name: string): string => {
    if (!textures) return "0.0";
    const uname = `uDraw_${ident(name.replace(/^@/, "").replace(/:/g, "_"))}`;
    if (!uniforms.some((u) => u.name === uname)) uniforms.push({ name: uname, type: "sampler2D", property: name, propertyType: "texture", value: "" });
    return uname;
  };
  const textureUniform = (path: string, linear = false): string => {
    if (!textures) return "0.0";
    const existing = uniforms.find((u) => u.type === "sampler2D" && u.property === undefined && u.value === path && !!u.linear === linear);
    if (existing) return existing.name;
    const name = `uTex${uniforms.filter((u) => u.type === "sampler2D" && u.property === undefined).length}`;
    uniforms.push({ name, type: "sampler2D", value: path, ...(linear ? { linear: true } : {}) });
    return name;
  };
  /** How each texture uniform is sampled; a property sampled both ways reads as colour. */
  const modes = new Map<string, Set<boolean>>();
  const sampleMode = (name: string, linear: boolean, problem: (m: string) => void) => {
    const u = uniforms.find((v) => v.name === name);
    if (!u) return;
    const set = modes.get(name) ?? new Set<boolean>();
    set.add(linear);
    modes.set(name, set);
    if (set.size > 1) {
      problem(`texture property "${u.property ?? u.value}" is sampled both as a colour and as a normal map; it reads as a colour`);
      delete u.linear;
    } else if (linear) u.linear = true;
  };

  // --- stages --------------------------------------------------------------------------------------
  class Stage implements WalkStage {
    readonly lines: string[] = [];
    readonly helpers = new Set<HelperName>();
    readonly functions = new Map<string, string>();
    readonly values = new Map<string, Record<string, Value> | null>();
    readonly visiting = new Set<string>();
    readonly textures = new Set<string>();
    constructor(readonly stage: ShaderStage) {}

    builtin(b: Builtin | FrameValue, problem?: (m: string) => void): string {
      const e = lang.builtin(this.stage, b);
      if (e !== null) return e;
      const label = BUILTIN_LABELS[b];
      problem?.(`${label[0].toUpperCase()}${label.slice(1)} ${unavailable}`);
      return literalOf(0, BUILTIN_TYPES[b], false);
    }

    /** A texture sample in this stage. */
    sample(texture: string, uv: string): string {
      if (!lang.sample) return literalOf(0, "vec4", false);
      this.textures.add(texture);
      return lang.sample(texture, uv, this.stage);
    }

    helper(name: HelperName): void {
      for (const dep of HELPER_DEPS[name] ?? []) this.helper(dep);
      this.helpers.add(name);
    }

    input(scope: Scope, node: GraphNode, port: PortDef, dynamic: ValueType): string {
      const want: ValueType = port.type === "dynamic" ? dynamic : port.type;
      const src = scope.incoming.get(portRef(node.id, port.id));
      if (src) {
        const v = this.node(scope, src.node)?.[src.port];
        if (v) return convertTo(v.expr, v.type, want);
      }
      if (want === "texture") return textureUniform(node.settings?.[port.id] ?? port.texture ?? "", node.type === "sampleTexture" && node.settings?.type === "normal");
      if (port.bind) {
        const bind = port.bind;
        return convertTo(this.builtin(bind, () => scope.problem(node.id, `unconnected, ${port.label} reads ${BUILTIN_LABELS[bind]}, which ${unavailable}`)), BUILTIN_TYPES[bind], want);
      }
      return literalOf(node.inputs?.[port.id] ?? port.default ?? 0, want, !!port.color);
    }

    /** A node's output local. Port ids that are identifiers stay whole (`a` and `a_` are two ports); others are made safe. */
    local(scope: Scope, id: string, port: string): string {
      return `m${scope.prefix}${scope.index.get(id)}_${PORT_IDENT.test(port) ? port : ident(port)}`;
    }

    node(scope: Scope, id: string): Record<string, Value> | null {
      const key = `${scope.prefix}|${id}`;
      if (this.values.has(key)) return this.values.get(key)!;
      if (this.visiting.has(key)) {
        scope.problem(id, "is part of a loop; the connection that closes it is ignored");
        return null;
      }
      const node = scope.nodes.get(id)!;
      const def = nodeDef(node.type);
      if (!def || def.type === OUTPUT_NODE_TYPE) {
        if (!def) scope.problem(id, `unknown node type "${node.type}"`);
        this.values.set(key, null);
        return null;
      }
      if (def.fragmentOnly && this.stage === "vertex") {
        scope.problem(id, "only works per pixel, so it can't feed Vertex Offset");
        this.values.set(key, null);
        return null;
      }
      this.visiting.add(key);
      const notHere = fog && def.notInFog; // ADR 0676: reported and read as zero by builtinNode
      const result = node.type === "subgraph" ? this.subgraph(scope, node) : node.type === "customFunction" && !notHere ? this.customFunction(scope, node) : this.builtinNode(scope, node);
      this.visiting.delete(key);
      this.values.set(key, result);
      return result;
    }

    builtinNode(scope: Scope, node: GraphNode): Record<string, Value> {
      const def = nodeDef(node.type)!;
      const id = node.id;
      const ports = nodePorts(node, scope.graph);
      const { dynamic } = nodeTypes(scope, id);
      const problem = (m: string) => scope.problem(id, m);
      const zeros = () => Object.fromEntries(ports.outputs.map((o) => [o.id, o.type === "texture" ? textureUniform("") : literalOf(0, (o.type === "dynamic" ? dynamic : o.type) as ValueType, false)]));
      // A node that needs what fog graphs lack (ADR 0676) reads zero, reported, without evaluating its inputs.
      const notHere = fog && def.notInFog;
      if (notHere) problem(unavailable);
      const ins: Record<string, string> = {};
      if (def.branch) usesShaderLevel = true;
      // A branch node evaluates only the input for the shader level; the others are never reached.
      if (!notHere) for (const p of ports.inputs) ins[p.id] = def.branch && p.id !== shaderLevel ? literalOf(0, dynamic, false) : this.input(scope, node, p, dynamic);
      const settings: Record<string, string> = {};
      for (const s of def.settings ?? []) settings[s.id] = node.settings?.[s.id] ?? s.default;
      let missingHelper = false;
      const ctx: EmitContext = {
        in: ins,
        type: dynamic,
        settings,
        stage: this.stage,
        language: lang.id,
        typeName: lang.typeName,
        sample: (texture, uv) => this.sample(texture, uv),
        shaderLevel,
        builtin: (b) => this.builtin(b, problem),
        helper: (h) => {
          if (lang.hasHelper(h)) this.helper(h);
          else missingHelper = true;
        },
        texture: (path) => textureUniform(path),
        drawTexture: (name) => drawTextureUniform(name),
        target,
        property: (name) => {
          const v = scope.bindings ? (scope.bindings.get(name) ?? null) : propertyUniform(name);
          return v && { uniform: v.expr, type: v.type };
        },
        keyword: (name) => {
          // The outer graph's keyword of that name wins; a sub-graph's own declaration is added to the shader's.
          const k = graph.keywords?.find((q) => q.name === name) ?? scope.graph.keywords?.find((q) => q.name === name);
          if (!k) return null;
          if (!keywords.some((q) => q.name === k.name)) {
            // A sub-graph's keyword whose defines another keyword sets would switch both (ADR 0574).
            const clash = keywordClash(keywords, k);
            if (clash) {
              problem(clash);
              return null;
            }
            keywords.push(k);
          }
          return { constant: keywordConstant(k.name), values: k.values ? [...k.values] : null };
        },
        color: (hex) => literalOf(linearColor(hex), "vec4", false),
        sampleMode: (u, linear) => sampleMode(u, linear, problem),
        problem,
      };
      // A node for other targets (ADR 0415) reads zero (a texture, white), reported: its code could need what this target lacks.
      const offTarget = !notHere && !nodeWorksIn(def, target);
      if (offTarget) problem(`only works in ${def.targets!.map((t) => `"${t}"`).join(", ")} graphs; it reads zero here`);
      let exprs = notHere || offTarget ? zeros() : def.emit(ctx);
      if (missingHelper) {
        problem(unavailable);
        exprs = zeros();
      }
      const result: Record<string, Value> = {};
      for (const o of ports.outputs) {
        const type: ValueType = o.type === "dynamic" ? dynamic : o.type;
        const expr = exprs[o.id];
        if (type === "texture") {
          result[o.id] = { expr: expr ?? textureUniform(""), type };
          continue;
        }
        const name = this.local(scope, id, o.id);
        this.lines.push(declare(type, name, expr ?? literalOf(0, type, false)));
        result[o.id] = { expr: name, type };
      }
      return result;
    }

    /** A Sub Graph node: the sub-graph's nodes, expanded inline with its properties bound to the node's inputs. */
    subgraph(scope: Scope, node: GraphNode): Record<string, Value> | null {
      const path = normalizeAssetPath(node.settings?.subgraph ?? "");
      if (!path) {
        scope.problem(node.id, "pick a sub-graph");
        return null;
      }
      dependencies.add(path);
      const r = resolveSubGraph(path);
      if (!r) {
        scope.problem(node.id, `the sub-graph "${path}" isn't in the project`);
        return null;
      }
      if (r.error !== undefined) {
        scope.problem(node.id, r.error);
        return null;
      }
      if (scope.stack.includes(path)) {
        scope.problem(node.id, `the sub-graph "${path}" contains itself`);
        return null;
      }
      const sub = r.graph;
      const ports = nodePorts(node, scope.graph);
      const bindings = new Map<string, Value>();
      for (const p of ports.inputs) bindings.set(p.id, { expr: this.input(scope, node, p, p.type as ValueType), type: p.type as ValueType });
      const name = path.slice(path.lastIndexOf("/") + 1);
      const inner = makeScope(sub, `${scope.prefix}${scope.index.get(node.id)}s`, bindings, (id, m) => scope.problem(node.id, `in ${name}, ${titleOf(sub.nodes.find((n) => n.id === id), id)}: ${m}`), [...scope.stack, path]);
      const output = sub.nodes.find((n) => n.type === OUTPUT_NODE_TYPE)!;
      const result: Record<string, Value> = {};
      for (const o of ports.outputs) {
        const type = o.type as ValueType;
        const expr = this.input(inner, output, { id: o.id, label: o.label, type, default: 0 }, type);
        if (type === "texture") {
          // A sampler can't be a local: the output stands for the uniform it leads back to.
          result[o.id] = { expr, type };
          continue;
        }
        const local = this.local(scope, node.id, o.id);
        this.lines.push(declare(type, local, expr));
        result[o.id] = { expr: local, type };
      }
      return result;
    }

    /** A Custom Function node: its WGSL as a function, called with the node's inputs (WGSL walks only: fog graphs have none). */
    customFunction(scope: Scope, node: GraphNode): Record<string, Value> | null {
      const f = node.function;
      if (!f) {
        scope.problem(node.id, "has no function");
        return null;
      }
      return this.customFunctionWgsl(scope, node, f, `${ident(f.name)}_${scope.prefix}${scope.index.get(node.id)}`);
    }

    /**
     * WGSL has no `out` parameters: the function takes the inputs (a texture as a texture and its
     * sampler), starts a `var` per output, runs the body, and returns them in a struct.
     */
    customFunctionWgsl(scope: Scope, node: GraphNode, f: NonNullable<GraphNode["function"]>, fn: string): Record<string, Value> {
      let body = f.wgsl;
      let fileProblem: string | null = null;
      if (f.file) {
        const path = normalizeAssetPath(f.file);
        dependencies.add(path);
        if (!path || !Assets.has(path)) fileProblem = `the WGSL file "${path}" isn't in the project; its outputs read their defaults`;
        else if (projectFileKind(path) !== "text") fileProblem = `${path} isn't a text file; its outputs read their defaults`;
        else body = Assets.text(path);
      }
      if (fileProblem || !body) {
        // Report it and let every output read its default.
        scope.problem(node.id, fileProblem ?? (f.body?.trim() ? "this Custom Function has only GLSL code, which nothing compiles since the three.js backend went (ADR 0081): write it in WGSL; its outputs read their defaults" : "this Custom Function has no WGSL code; its outputs read their defaults"));
        const missing: Record<string, Value> = {};
        for (const o of nodePorts(node, scope.graph).outputs) {
          const type = o.type as ValueType;
          if (type === "texture") {
            missing[o.id] = { expr: textureUniform(""), type };
            continue;
          }
          const local = this.local(scope, node.id, o.id);
          this.lines.push(declare(type, local, literalOf(0, type, false)));
          missing[o.id] = { expr: local, type };
        }
        return missing;
      }
      const params = f.inputs.map((p) => (p.type === "texture" ? `${p.name}: texture_2d<f32>, ${p.name}Sampler: sampler` : `${p.name}: ${wgslType(p.type)}`));
      const outs = f.outputs.filter((p) => p.type !== "texture");
      const decls = outs.map((p) => `  var ${p.name}: ${wgslType(p.type)} = ${literalOf(0, p.type, false)};`);
      const text = [
        ...(outs.length ? [`struct ${fn}_Out { ${outs.map((p) => `${p.name}: ${wgslType(p.type)}`).join(", ")} }`] : []),
        `fn ${fn}(${params.join(", ")})${outs.length ? ` -> ${fn}_Out` : ""} {`,
        ...decls,
        body,
        ...(outs.length ? [`  return ${fn}_Out(${outs.map((p) => p.name).join(", ")});`] : []),
        "}",
      ].join("\n");
      this.functions.set(fn, text);
      const ports = nodePorts(node, scope.graph);
      const args = ports.inputs.flatMap((p) => {
        const a = this.input(scope, node, p, p.type as ValueType);
        if (p.type !== "texture") return [a];
        this.textures.add(a);
        return [a, `${a}Sampler`];
      });
      const result: Record<string, Value> = {};
      // The returned struct's local: no underscore after the node's number, so no output's local (`m<n>_<port>`) can be named the same.
      const ret = `m${scope.prefix}${scope.index.get(node.id)}ret`;
      this.lines.push(outs.length ? `var ${ret}: ${fn}_Out = ${fn}(${args.join(", ")});` : `${fn}(${args.join(", ")});`);
      for (const o of ports.outputs) {
        const type = o.type as ValueType;
        if (type === "texture") {
          scope.problem(node.id, `can't output a texture in WGSL; ${o.id} reads white`);
          result[o.id] = { expr: textureUniform(""), type };
          continue;
        }
        const local = this.local(scope, node.id, o.id);
        this.lines.push(declare(type, local, `${ret}.${o.id}`));
        result[o.id] = { expr: local, type };
      }
      return result;
    }

    surface(output: GraphNode, port: PortDef): string {
      const want = port.type as ValueType;
      const expr = this.input(root, output, port, want);
      const name = `mOut_${ident(port.id)}`;
      this.lines.push(declare(want, name, expr));
      return name;
    }
  }

  return {
    root,
    stage: (s) => new Stage(s),
    uniforms,
    problems,
    nodeProblems,
    dependencies,
    keywords,
    usesShaderLevel: () => usesShaderLevel,
    types: () => {
      const portTypes: Record<string, ValueType> = {};
      const dynamicTypes: Record<string, ValueType> = {};
      for (const n of graph.nodes) {
        const t = nodeTypes(root, n.id);
        dynamicTypes[n.id] = t.dynamic;
        for (const [p, type] of Object.entries(t.outputs)) portTypes[portRef(n.id, p)] = type;
      }
      return { portTypes, dynamicTypes };
    },
    literal: literalOf,
    convert: convertTo,
    declare,
  };
}
