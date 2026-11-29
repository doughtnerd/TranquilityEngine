/**
 * The graph compiler (ADR 0372, T30): an animation graph (`myco.animgraph-source@1`, `animGraph.ts`) lowered to the
 * binary `myco.animgraph@1` the core loads (`native/anim/crates/anim-format/src/graph.rs`, the contract).
 *
 * # What it writes
 *
 * - **Parameters** (`PARAMS`) in the source's order, with the replicate / predicted / computed flags and their defaults.
 * - **Nodes** (`NODES`, `NODE_INPUTS`, `PARAM_BLOCKS`) in a valid order: children first (inputs, state roots, bridge
 *   nodes, chooser results), otherwise the source's order (a stable topological sort), so a source already written
 *   children-first keeps its order. Each block is packed by the node's catalogue entry (`graphNodes/`), full length,
 *   defaults explicit, `NONE` for absent words.
 * - **State machines** (`MACHINES`, `STATES`, `TRANSITIONS`, `INTERRUPTS`): per machine its any-state transitions, then
 *   each state's, each list in priority order (highest first). `when` (now, exit, `marker:<name>`, a normalised time),
 *   `how` (crossfade, cut, inertialize, bridge with its node), the duration, the fade shape (D53's ids: 0 linear,
 *   1 smoothstep, 2 ease in, 3 ease out) and the interrupt mode (never, any, or a list of the machine's transition
 *   ids). A state with no root gets a shared empty clip player (it outputs nothing).
 * - **Condition programs** (`CONDITION_PROGRAMS`, `CONDITION_NODES`): each structured condition as one prefix-order
 *   tree (all / any groups up to 16 deep), type-checked against the parameters (float and int parameters compare
 *   numbers, bool parameters `==`/`!=` a boolean; vectors, quaternions and nodes don't compare).
 * - **Slots, linked graphs** (with the capacities their nodes declare, D56), **choosers** and **layers**: each top-level
 *   layer becomes a `mixing/layer` node stacked over the output in order (Unity's layers), with its `LAYERS` record
 *   naming its root (`anim.layerWeight` sets index i's weight; the core's input view has 4 layer weights).
 * - **Strings** (`STRINGS`): the graph's name, then parameter names, request names (the blackboard's globals), then each
 *   node's strings in node order (its debug name, parameter strings, side-table names), then layers.
 *
 * # Names and assets
 *
 * Names the core matches across tables (sync, exit and cue markers, curves, linked-graph parameters) are stored as
 * strings and hashed by the core with FNV-1a (D55); the compiler only places them. **Asset references** (clips, masks,
 * linked and source graphs, pose databases, retarget maps, plugin modules) are stored as their project path (the
 * reference without `asset:` or a leading `./`; a `#sub-asset` kept), and listed in `bindings`: the loader binds each
 * string id to the loaded asset's handle (`graph_bind`), as the core expects (`anim-wasm/src/assets.rs`: one binding
 * per string id).
 *
 * # Problems
 *
 * Never throws. Each problem names a path into the source model (`nodes[3].params.speed`,
 * `nodes[5].machine.states[1].transitions[0].if.any[1]`) and is an error or a warning. Errors: unknown kinds, wrong
 * input counts, cycles, type mismatches, references to nothing; warnings: unreachable states and nodes, clamped values,
 * unknown node parameters. The bytes are written whenever a valid file can be (a bad piece is dropped or defaulted);
 * they are null only without nodes, without an output, or with a cycle.
 *
 * Pure; no plugin, no DOM. Internal: not public API.
 *
 * # Passes (ADR 0532)
 *
 * This file orders and checks the graph's nodes (references, input counts, cycles, reachability; the edge rule is
 * `sideReferences` in `animGraph.ts`, shared with the editor) and lowers them in order, with the slot, linked-graph,
 * chooser and layer tables. The other jobs are focused modules in `graphCompiler/`, each given only what it reads:
 * `context.ts` (problems, strings, bindings), `parameters.ts`, `conditions.ts`, `machines.ts`, `packer.ts` (a node's
 * parameter block), `topoOrder.ts` and `container.ts` (the file's layout).
 */
import { GRAPH_FAMILIES, LAYER_MODES, parseAnimGraph, sideReferences, type AnimGraph, type Condition, type GraphLayer, type GraphNode } from "./animGraph";
import { f32Bits } from "./binaryWriter";
import { familyId, NONE, nodeKindSchema, type NodeKindSchema, type NodeResolveContext } from "./graphNodes";
import { pluginNodeModuleDescriptor } from "./graphNodes/plugin";
import type { PluginModuleDescriptor } from "./pluginDescriptor";
import { normalizeAssetPath } from "../scene/assetPath";
import { ConditionPrograms } from "./graphCompiler/conditions";
import { CompileContext, isNum, type CompileProblem, type GraphBinding } from "./graphCompiler/context";
import { writeGraphFile, type NodeRecord } from "./graphCompiler/container";
import { MachineTables } from "./graphCompiler/machines";
import { packNode, type RigSlots } from "./graphCompiler/packer";
import { compileParameters } from "./graphCompiler/parameters";
import { stableTopoOrder } from "./graphCompiler/topoOrder";

export type { CompileProblem, GraphBinding } from "./graphCompiler/context";

/** @internal What a compile produced. */
export interface CompiledAnimGraph {
  /** The `myco.animgraph@1` bytes, or null when no valid file could be written. */
  readonly bytes: Uint8Array | null;
  /** Bytes and no errors. */
  readonly ok: boolean;
  readonly problems: readonly CompileProblem[];
  readonly strings: readonly string[];
  readonly bindings: readonly GraphBinding[];
  /** Node index → the source node's id ("" for a node the compiler added). */
  readonly nodes: readonly string[];
  /** Parameter index → name. */
  readonly parameters: readonly string[];
  /** Machine index → its node's id and its state names (local index order). */
  readonly machines: readonly { readonly node: string; readonly states: readonly string[] }[];
  /** Slot, linked-graph and layer index → name. */
  readonly slots: readonly string[];
  readonly linked: readonly string[];
  readonly layers: readonly string[];
  /** IK target slot index → name (`anim.ik(name)`; at most 16). */
  readonly ikTargets: readonly string[];
  /** Ray rows the grounders use. */
  readonly rays: number;
  /**
   * Transition index (the `TRANSITIONS` table, over every machine) → its source path
   * (`nodes[3].machine.states[1].transitions[0]`, `nodes[3].machine.anyState[0]`): what the debugger's records name (T52).
   */
  readonly transitions: readonly string[];
  /** Condition term index (the `CONDITIONS` table) → its source path (`….transitions[0].if.all[1]`): a debug blocker's failing term (T52). */
  readonly conditions: readonly string[];
}

/** @internal What the compiler may know beyond the graph. */
export interface GraphCompileOptions {
  /** The skeleton's bone names (bone references by name; Humanoid role names work without it). */
  readonly bones?: readonly string[];
  /** A pose database's tag names, for tag lists given by name (`database` null: a `matchTags` node's). */
  readonly poseDatabaseTags?: (database: string | null) => readonly string[] | undefined;
  /**
   * A third-party node module's descriptor by project path, so plugin nodes that name a module node pack named
   * parameters (T45t). Absent: the catalogue's registry (`graphNodes/plugin.ts`, filled by the loaders).
   */
  readonly pluginDescriptors?: (module: string) => PluginModuleDescriptor | undefined;
}

/** Layer weights the input view carries (`anim-wire`'s `MAX_LAYERS`). */
const INPUT_LAYERS = 4;

/**
 * @internal Audio's fade shape (ADR 0350, `src/engine/audio/playlist/fadeShapes.ts`) with the same curve as each of the
 * core's transition shapes (D53): the ids differ (the core's 0–3 are fixed in `logic.rs`), the curves agree, so a graph
 * editor can preview a transition with audio's `shapeLevel`.
 */
export const AUDIO_FADE_SHAPE = Object.freeze({ linear: "linear", smoothstep: "sCurve", easeIn: "exp2", easeOut: "log2" } as const);

/** A node that outputs nothing: an empty clip player (no clip, speed 1). */
const emptyPlayer = (name: number): NodeRecord => ({ family: 0, kind: 0, inputs: [], words: [NONE, f32Bits(1), 0, 0, NONE], name });

/** @internal Parses a `*.animgraph.json` value and compiles it; parse problems come first (as errors of the parse). */
export function compileAnimGraphSource(raw: unknown, options: GraphCompileOptions = {}): CompiledAnimGraph {
  const parsed = parseAnimGraph(raw);
  const out = compileAnimGraph(parsed.value, options);
  const parseProblems: CompileProblem[] = parsed.problems.map((p) => {
    const i = p.indexOf(": ");
    return { path: i < 0 ? "" : p.slice(0, i), message: i < 0 ? p : p.slice(i + 2), severity: "error" };
  });
  const problems = [...parseProblems, ...out.problems];
  return { ...out, problems, ok: out.ok && parseProblems.length === 0 };
}

/** @internal Compiles a graph to `myco.animgraph@1` (never throws; see the module docs). */
export function compileAnimGraph(g: AnimGraph, options: GraphCompileOptions = {}): CompiledAnimGraph {
  const ctx = new CompileContext();
  const fail = (): CompiledAnimGraph => ({ bytes: null, ok: false, problems: ctx.problems, strings: ctx.strings, bindings: [], nodes: [], parameters: [], machines: [], slots: [], linked: [], layers: [], ikTargets: [], rays: 0, transitions: [], conditions: [] });
  const info = { name: ctx.optName(g.name), skeleton: g.skeleton ? ctx.intern(normalizeAssetPath(g.skeleton)) : NONE };
  const params = compileParameters(ctx, g.parameters);
  internRequests(ctx, g.nodes);

  if (g.nodes.length === 0) {
    ctx.error("nodes", "a graph needs at least one node.");
    return fail();
  }
  const srcIndex = new Map<string, number>();
  g.nodes.forEach((n, i) => {
    if (srcIndex.has(n.id)) ctx.error(`nodes[${i}].id`, `node id "${n.id}" is used twice; references go to the first.`);
    else srcIndex.set(n.id, i);
  });
  const ref = (id: string, path: string): number | null => {
    const i = srcIndex.get(id);
    if (i === undefined) ctx.error(path, `${JSON.stringify(id)} isn't a node of this graph; dropped.`);
    return i ?? null;
  };

  // Children per node (inputs, then state roots, bridges, chooser results), inputs checked against the catalogue.
  const resolveContext: NodeResolveContext = { pluginDescriptor: (module) => (options.pluginDescriptors ?? pluginNodeModuleDescriptor)(module) };
  const schemas = g.nodes.map((n, i) => schemaOf(ctx, n, `nodes[${i}]`, resolveContext));
  const inputs: number[][] = g.nodes.map((n, i) => {
    const list = n.inputs.map((x, k) => ref(x, `nodes[${i}].inputs[${k}]`)).filter((x): x is number => x !== null);
    const s = schemas[i];
    if (!s) return list;
    if (list.length < s.inputs.min) ctx.error(`nodes[${i}].inputs`, `a ${n.kind} node needs ${s.inputs.min === s.inputs.max ? "" : "at least "}${s.inputs.min} input${s.inputs.min === 1 ? "" : "s"}${s.inputs.names.length ? ` (${s.inputs.names.join(", ")})` : ""}, has ${list.length}.`);
    if (list.length > s.inputs.max) {
      ctx.error(`nodes[${i}].inputs`, s.inputs.max === 0 ? `a ${n.kind} node takes no inputs; dropped.` : `a ${n.kind} node takes at most ${s.inputs.max} inputs; the rest are dropped.`);
      return list.slice(0, s.inputs.max);
    }
    return list;
  });
  const extra: number[][] = g.nodes.map((n, i) => sideReferences(n).map((r) => ref(r.id, `nodes[${i}].${r.path}`)).filter((x): x is number => x !== null));
  const children = g.nodes.map((_, i) => [...inputs[i], ...extra[i]]);

  const sorted = stableTopoOrder(children);
  if ("cycle" in sorted) {
    const cycle = sorted.cycle.map((i) => `"${g.nodes[i].id}"`);
    ctx.error(`nodes[${sorted.from}]`, `the nodes ${cycle.join(" → ")} form a cycle (through inputs, state roots, bridges or chooser results); a graph must be acyclic.`);
    return fail();
  }
  const order = sorted.order;

  const outputSrc = g.output === null ? null : srcIndex.get(g.output) ?? null;
  if (outputSrc === null) {
    ctx.error("output", g.output === null ? "a graph needs an output node." : `${JSON.stringify(g.output)} isn't a node of this graph.`);
    return fail();
  }

  // Reachability from the output and the layers' roots.
  const reached = new Set<number>();
  const stack = [outputSrc, ...g.layers.map((l) => srcIndex.get(l.root)).filter((x): x is number => x !== undefined)];
  while (stack.length) {
    const v = stack.pop()!;
    if (reached.has(v)) continue;
    reached.add(v);
    stack.push(...children[v]);
  }
  g.nodes.forEach((n, i) => {
    if (!reached.has(i)) ctx.warn(`nodes[${i}]`, `node "${n.id}" doesn't feed the output or a layer; it never runs.`);
  });

  // Final indices: an empty player first when a state has no root, then the source nodes children-first.
  const needsEmpty = g.nodes.some((n) => n.kind === "stateMachine" && n.machine?.states.some((s) => s.root === null || !srcIndex.has(s.root)));
  const finalIndex = new Map<number, number>();
  const shift = needsEmpty ? 1 : 0;
  order.forEach((src, k) => finalIndex.set(src, k + shift));
  const records: NodeRecord[] = [];
  const nodeIds: string[] = [];
  const EMPTY = 0;
  if (needsEmpty) {
    records.push(emptyPlayer(NONE));
    nodeIds.push("");
  }
  const fi = (src: number) => finalIndex.get(src)!;

  // Side tables, built as their nodes are written.
  const conditions = new ConditionPrograms(ctx, params.table);
  const machineTables = new MachineTables(ctx, conditions);
  const nodeIndex = { source: (id: string) => srcIndex.get(id), final: fi };
  const rig: RigSlots = { ikTargets: [], rays: 0 };
  const layerNames = keptLayers(g.layers, srcIndex);
  const env = { params: params.table, layers: layerNames, rig, bones: options.bones, poseDatabaseTags: options.poseDatabaseTags };
  const machines: number[][] = [];
  const machineInfo: { node: string; states: string[] }[] = [];
  const slots: number[][] = [];
  const slotNames: string[] = [];
  const linked: number[][] = [];
  const linkedNames: string[] = [];
  const choosers: number[][] = [];
  const chooserRows: number[][] = [];

  for (const src of order) {
    const n = g.nodes[src];
    const at = `nodes[${src}]`;
    const schema = schemas[src];
    const name = ctx.optName(n.name);
    const ins = inputs[src].map(fi);
    if (!schema) {
      records.push(emptyPlayer(name));
      nodeIds.push(n.id);
      continue;
    }
    const words = packNode(ctx, env, n, schema, at, ins.length);
    let record: NodeRecord = { family: familyId(schema.family), kind: schema.id, inputs: ins, words, name };
    if (schema.side === "machine") {
      const m = machineTables.add(n, at, nodeIndex, needsEmpty ? EMPTY : NONE);
      if (m) {
        machines.push([fi(src), name, ...m.record]);
        machineInfo.push({ node: n.id, states: m.names });
      } else record = emptyPlayer(name);
    } else if (schema.side === "chooser") {
      const first = chooserRows.length;
      (n.chooser?.rows ?? []).forEach((r, k) => {
        const result = srcIndex.get(r.result);
        if (result === undefined) return;
        const prog = conditions.program(r.if, `${at}.chooser.rows[${k}].if`);
        if (prog === null) return ctx.error(`${at}.chooser.rows[${k}]`, "the row's condition is invalid; the row is dropped.");
        chooserRows.push([prog, fi(result)]);
      });
      const fb = n.chooser?.fallback ? srcIndex.get(n.chooser.fallback) : undefined;
      choosers.push([fi(src), first, chooserRows.length - first, fb === undefined ? NONE : fi(fb)]);
    } else if (schema.side === "slot") {
      let slotName = n.slot?.name ?? "";
      if (!slotName) {
        slotName = n.id;
        ctx.warn(`${at}.slot.name`, `a slot needs a name; using "${n.id}".`);
      }
      if (slotNames.includes(slotName)) ctx.error(`${at}.slot.name`, `slot "${slotName}" is defined twice; \`play\` reaches the first.`);
      slots.push([ctx.intern(slotName), fi(src), ctx.optName(n.slot?.group), 0]);
      slotNames.push(slotName);
    } else if (schema.side === "linked") {
      let linkedName = n.linked?.name ?? "";
      if (!linkedName) {
        linkedName = n.id;
        ctx.warn(`${at}.linked.name`, `a linked graph needs a name; using "${n.id}".`);
      }
      if (linkedNames.includes(linkedName)) ctx.error(`${at}.linked.name`, `linked graph "${linkedName}" is defined twice; \`link\` reaches the first.`);
      const def = n.linked?.graph ? ctx.assetRef(n.linked.graph, "graph", `${at}.linked.graph`) : NONE;
      linked.push([ctx.intern(linkedName), fi(src), def, 0]);
      linkedNames.push(linkedName);
    }
    records.push(record);
    nodeIds.push(n.id);
  }

  // Layers: a `mixing/layer` node per kept layer, stacked over the output, in `layerNames`' order.
  let output = fi(outputSrc);
  const layers: { name: number; root: number; mask: number; mode: number; weight: number; weightParameter: number }[] = [];
  g.layers.forEach((l, i) => {
    const at = `layers[${i}]`;
    const root = srcIndex.get(l.root);
    if (root === undefined) return ctx.error(`${at}.root`, `${JSON.stringify(l.root)} isn't a node of this graph; the layer is dropped.`);
    if (layerNames.indexOf(l.name) !== layers.length) return ctx.error(`${at}.name`, `layer "${l.name}" is defined twice; dropped.`);
    const index = layers.length;
    if (index === INPUT_LAYERS) ctx.warn(at, `the core takes runtime weights for the first ${INPUT_LAYERS} layers; this one and later ones keep their default weight.`);
    const mode = Math.max(0, LAYER_MODES.indexOf(l.mode));
    const mask = l.mask ? ctx.assetRef(l.mask, "mask", `${at}.mask`) : NONE;
    let weight = isNum(l.weight) ? l.weight : 1;
    if (weight < 0 || weight > 1) {
      ctx.warn(`${at}.weight`, `${weight} is outside 0..1; clamped.`);
      weight = Math.min(1, Math.max(0, weight));
    }
    let wp = NONE;
    if (l.weightParameter) {
      const p = params.table.index.get(l.weightParameter);
      if (p === undefined || params.table.types[p] !== "float") ctx.error(`${at}.weightParameter`, `${JSON.stringify(l.weightParameter)} isn't a float parameter; none.`);
      else wp = p;
    }
    const nameId = ctx.intern(l.name);
    records.push({ family: familyId("mixing"), kind: 2, inputs: [output, fi(root)], words: [index, mode, mask, f32Bits(weight), wp], name: nameId });
    nodeIds.push("");
    output = records.length - 1;
    layers.push({ name: nameId, root: fi(root), mask, mode, weight, weightParameter: wp });
  });

  const bytes = writeGraphFile({
    strings: ctx.strings, info: { name: info.name, output, skeleton: info.skeleton }, params: { count: params.names.length, records: params.records },
    nodes: records, machines, states: machineTables.states, transitions: machineTables.transitions, interrupts: machineTables.interrupts,
    programs: conditions.programs, conditions: conditions.nodes, slots, linked, layers, choosers, chooserRows,
  });
  return {
    bytes, ok: !ctx.hasErrors, problems: ctx.problems, strings: ctx.strings, bindings: [...ctx.bindings.values()],
    nodes: nodeIds, parameters: params.names, machines: machineInfo, slots: slotNames, linked: linkedNames, layers: layerNames, ikTargets: rig.ikTargets, rays: rig.rays,
    transitions: machineTables.paths, conditions: conditions.nodes.map((c) => c.path),
  };
}

/** Request names, the blackboard's other globals, go in the string table after the parameters' names. */
function internRequests(ctx: CompileContext, nodes: readonly GraphNode[]): void {
  const visit = (c: Condition | null) => {
    if (!c) return;
    if ("all" in c) c.all.forEach(visit);
    else if ("any" in c) c.any.forEach(visit);
    else if ("request" in c && c.request) ctx.intern(c.request);
  };
  for (const n of nodes) {
    if (n.kind === "stateMachine" && n.machine) {
      for (const s of n.machine.states) s.transitions.forEach((t) => visit(t.if));
      n.machine.anyState.forEach((t) => visit(t.if));
    }
    if (n.kind === "chooser" && n.chooser) n.chooser.rows.forEach((r) => visit(r.if));
  }
}

/**
 * The names of the layers that compile, in layer index order: a layer whose root isn't a node, or whose name an
 * earlier kept layer has, is dropped (the layer pass says so). Nodes name layers by these indices.
 */
function keptLayers(layers: readonly GraphLayer[], srcIndex: ReadonlyMap<string, number>): string[] {
  const names: string[] = [];
  for (const l of layers) if (srcIndex.has(l.root) && !names.includes(l.name)) names.push(l.name);
  return names;
}

/** The catalogue entry of a node's kind, or undefined with an error. */
function schemaOf(ctx: CompileContext, n: GraphNode, at: string, resolveContext: NodeResolveContext): NodeKindSchema | undefined {
  if (!(GRAPH_FAMILIES as readonly string[]).includes(n.family)) {
    ctx.error(`${at}.family`, `${JSON.stringify(n.family)} isn't a node family; the node outputs nothing.`);
    return undefined;
  }
  const s = nodeKindSchema(n.family, n.kind);
  if (!s) ctx.error(`${at}.kind`, `${JSON.stringify(n.kind)} isn't a "${n.family}" node kind; the node outputs nothing.`);
  // A kind may answer a more specific schema for this node (a plugin node's descriptor-generated kind, T45t).
  return s?.resolve?.(n.params, resolveContext) ?? s;
}
