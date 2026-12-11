// Graph-asset Animators at run time (ADR 0372; T32): their core instances, what the API queues for them, and what the
// core's graph state-change records tell them back.
//
// - **Instances.** An Animator with a `graph` gets a graph instance instead of the implicit graph's (`../instances.ts`
//   calls `createGraphInstance` through its `graphInstanceHooks`): the graph is compiled for the Skeleton's bones (or
//   for none: a zero-bone instance, D109) and loaded with its assets bound (`asset.ts`), the instance is created, the
//   Animator's `parameters` overrides and `linkedGraphs` choices are queued, and the instance is flagged for the debug
//   report `state()` reads. Losing the instance (deactivation, a Skeleton change) ends its slot plays `stopped`, its
//   travels `interrupted`, and drops its graph reference.
// - **Calls before the instance exists** (a `start()` setting parameters while the graph still loads) wait: parameter
//   values by name, commands in call order. Each gather turns them into blackboard writes (parameters 0–63, through
//   the blackboard view; later ones with `SET_PARAM`) and `graph` family commands, in call order; a slot play whose
//   clip, or a link whose graph, is still loading holds back what was queued after it (as `../playback/plays.ts` does).
// - **Apply** reads the graph state-change records: states entered (the `AnimatorStateChanges` buffer, travels that
//   arrived), slot plays finished, interrupted or stopped (their promises), and the core's refusals of graph commands
//   (`CHANGE_REFUSED` with the index the command named: an unreachable travel, a refused slot play or link).
//
// Its parts (ADR 0549): `parameterBlock.ts` (parameter values and their flush into the blackboard), `machineClocks.ts`
// (which state each machine is in, the `AnimatorStateChanges` records and `state()`), `slotSections.ts` (the part of
// a clip a slot play plays) and `graphNames.ts` (layer and machine names). This file keeps the instance's lifecycle,
// the API's queue and its translation into commands, and the routing of the core's records.
import type { Animator } from "../../components/Animator";
import { AnimatorStateChanges } from "../../buffers";
import type { AnimationWorldCore } from "../../core/AnimationWorldCore";
import type { RecordFields } from "../../core/records";
import type { AnimationFrame } from "../../stages/frame";
import type { AnimationPlayEndReason, AnimationPlayResult, AnimatorLayer, AnimatorParameterValue, AnimatorStateInfo, AnimatorTravelResult } from "../../types";
import { CHANGE_REFUSED, MAX_LAYERS, STATE_CHANGE, STATUS_TOO_LARGE } from "../../wasm/wire/core";
import {
  DEBUG,
  DEBUG_ON,
  GRAPH_CHANGE,
  GRAPH_SLOT_FINISHED,
  GRAPH_SLOT_INTERRUPTED,
  GRAPH_STATE_ENTERED,
  JUMP,
  LINK,
  REASON_STOPPED,
  REQUEST,
  SECTION_LOOP,
  SLOT_PLAY,
  SLOT_STOP,
  STATUS_UNREACHABLE,
  TRAVEL,
} from "../../wasm/wire/graph";
import { animatorRuntime, animatorListOf, clipEntry, skeletonProfileOf, type AnimatorRuntime, type ClipEntry, type SkeletonRuntime } from "../instances";
import { newDebugReport, readDebugReport, readDebugReportInto, type DebugReport, type MutableDebugReport } from "../debug/report";
import { acquireGraph, releaseGraph, type GraphMeta, type LoadedGraph } from "./asset";
import { layerWeightIndex, machineFor } from "./graphNames";
import { emptyInto, MachineClocks, type AnimatorStateOut } from "./machineClocks";
import { ParameterBlock } from "./parameterBlock";
import { sectionRangeOf, sectionToPlay, type SlotSection } from "./slotSections";
import { warnOnce } from "./warnOnce";
import { normalizeAssetPath } from "../../../../../engine/scene/assetPath";


// ------------------------------------------------------------------------------------------------ state

/** @internal A slot play (a one-shot over the graph). */
export interface SlotPlayRecord {
  id: number;
  readonly slot: string;
  readonly clip: ClipEntry;
  readonly name: string;
  readonly fade: number;
  readonly speed: number;
  readonly loop: boolean;
  readonly section: SlotSection;
  readonly normalizedTime: number;
  /** The network tick it was asked for on (`slotNetHooks.admit`; -1 outside networked Worlds, T33). */
  readonly tick: number;
  /** Clip seconds it starts late by (a replicated or re-simulated play joining after its start tick, T33); not for loops. */
  readonly offset: number;
  readonly promise: Promise<AnimationPlayResult>;
  readonly resolve: (r: AnimationPlayResult) => void;
  done: boolean;
}

/** @internal How the network feature admits a slot play (T33): its tick and late start, or an existing play's promise (a repeat). */
export type SlotPlayAdmission = { readonly tick: number; readonly offset: number } | Promise<AnimationPlayResult>;

/**
 * @internal What the network feature hears from graph Animators (ADR 0370 "Networking"; T33 fills these from
 * `network/register.ts`): slot plays are stamped with the tick they're asked for on (and a re-simulated tick's repeat
 * of a play answered with the first one's promise), told when the core starts one, and slot stops and links are
 * reported as they're sent to the core.
 */
export const slotNetHooks: {
  admit?(animator: Animator, slot: string, clip: string, explicit: { readonly tick: number; readonly offset: number } | undefined, speed: number): SlotPlayAdmission;
  queued?(animator: Animator, play: SlotPlayRecord): void;
  started?(animator: Animator, play: SlotPlayRecord): void;
  stopped?(animator: Animator, slot: string | null, fade: number): void;
  linked?(animator: Animator, node: string, path: string | null): void;
} = {};

/** @internal A travel waiting to arrive. */
interface TravelWait {
  readonly promise: Promise<AnimatorTravelResult>;
  readonly resolve: (r: AnimatorTravelResult) => void;
  machine: number;
  state: number;
  done: boolean;
}

type Intent =
  | { readonly kind: "request"; readonly name: string; readonly within: number }
  | { readonly kind: "travel"; readonly state: string; readonly layer: AnimatorLayer | undefined; readonly wait: TravelWait }
  | { readonly kind: "jump"; readonly state: string; readonly layer: AnimatorLayer | undefined; readonly normalizedTime: number; readonly time: number }
  | { readonly kind: "slot"; readonly play: SlotPlayRecord }
  | { readonly kind: "stop"; readonly slot: string | null; readonly fade: number }
  | { readonly kind: "link"; readonly node: string; readonly path: string | null; loaded?: LoadedGraph | null; loading?: boolean; dropped?: boolean }
  | { readonly kind: "weight"; readonly layer: AnimatorLayer; readonly weight: number };

/** @internal A graph instance's host state. */
interface GraphRuntime {
  readonly rt: AnimatorRuntime;
  readonly ns: AnimationWorldCore;
  readonly graph: LoadedGraph;
  readonly instance: number;
  readonly params: ParameterBlock;
  debugSent: boolean;
  readonly machines: MachineClocks;
  readonly plays: Map<number, SlotPlayRecord>;
  readonly travels: TravelWait[];
  /** Graphs linked at run time, by linked-graph slot. */
  readonly links: Map<number, LoadedGraph>;
  /** This frame's debug report, once read. */
  debug: DebugReport | null;
  /** The report `debug` is read into, reused every frame (allocated once, on the first read). */
  debugScratch: MutableDebugReport | null;
}

/** Per Animator, across its instances: what waits for an instance, computed parameters, the latest slot play. */
interface AnimatorGraph {
  readonly named: Map<string, AnimatorParameterValue | readonly number[]>;
  readonly queue: Intent[];
  readonly computes: Map<string, () => AnimatorParameterValue>;
  readonly computeErrors: Set<string>;
  latest: SlotPlayRecord | null;
  runtime: GraphRuntime | null;
}

const animatorGraphs = new WeakMap<Animator, AnimatorGraph>();
/** Graph runtimes by core instance handle, per World core. */
const byInstance = new WeakMap<AnimationWorldCore, Map<number, GraphRuntime>>();

/** @internal An Animator's graph state (made on first use). */
export function animatorGraph(animator: Animator): AnimatorGraph {
  let g = animatorGraphs.get(animator);
  if (!g) animatorGraphs.set(animator, (g = { named: new Map(), queue: [], computes: new Map(), computeErrors: new Set(), latest: null, runtime: null }));
  return g;
}

/** @internal The graph tables of an Animator's live graph instance, or null (no graph, or still loading). */
export function graphMeta(animator: Animator): GraphMeta | null {
  return animatorGraphs.get(animator)?.runtime?.graph.meta ?? null;
}

const STOPPED: AnimationPlayResult = Object.freeze({ reason: "stopped" });
let nextSlotPlayId = 1;

// ------------------------------------------------------------------------------------------------ instances

/**
 * @internal `graphInstanceHooks.create`: compiles and loads `rt`'s graph for `skeleton` (null: none), then, while
 * `current()` holds, creates its instance. Returns the instance, or 0.
 */
export async function createGraphInstance(rt: AnimatorRuntime, ns: AnimationWorldCore, skeleton: SkeletonRuntime | null, current: () => boolean): Promise<number> {
  const a = rt.animator;
  const retargetSource = (skeleton?.component as { retargetSource?: unknown } | undefined)?.retargetSource;
  const rig = skeleton?.info
    ? { path: skeleton.path, info: skeleton.info, profile: skeletonProfileOf(skeleton), retargetSource: typeof retargetSource === "string" ? retargetSource : "" }
    : null;
  const graph = await acquireGraph(ns, a.graph, rig);
  if (!graph) return 0;
  // Another activation of the same Animator (a Skeleton finishing its load) may have made the instance meanwhile.
  if (!current() || !ns.open || animatorGraph(a).runtime) {
    releaseGraph(ns, graph);
    return 0;
  }
  const instance = ns.createInstance(skeleton?.handle ?? 0, graph.handle);
  if (!instance) {
    console.warn(`[myco] ${a.node.name}: Animator couldn't get a graph instance (status ${ns.core.lastStatus()}).`);
    releaseGraph(ns, graph);
    return 0;
  }
  const meta = graph.meta;
  const g: GraphRuntime = {
    rt,
    ns,
    graph,
    instance,
    params: new ParameterBlock(meta, graph.path, () => a.node.name),
    debugSent: false,
    // Top machines start in their entry state at creation (the core doesn't report it; `apply` does, once).
    machines: new MachineClocks(meta.machines, (layer, from, to) => AnimatorStateChanges.push({ animator: a, layer, from, to })),
    plays: new Map(),
    travels: [],
    links: new Map(),
    debug: null,
    debugScratch: null,
  };
  let map = byInstance.get(ns);
  if (!map) byInstance.set(ns, (map = new Map()));
  map.set(instance, g);
  const ag = animatorGraph(a);
  ag.runtime = g;
  // The Animator's own starting values, then what code set while the graph loaded.
  for (const [name, value] of Object.entries(a.parameters ?? {})) g.params.write(name, value, `parameters.${name}`);
  for (const [name, value] of ag.named) g.params.write(name, value, name);
  ag.named.clear();
  // Linked-graph choices made in the Inspector go first, before anything code queued.
  const links: Intent[] = [];
  a.linkedGraphNodes.forEach((node, i) => {
    const path = a.linkedGraphs[i];
    if (node && path) links.push({ kind: "link", node, path });
  });
  ag.queue.unshift(...links);
  // Layer weights start at the graph's defaults (the input view's 4 weights).
  for (let l = 0; l < MAX_LAYERS; l++) if (Number.isNaN(rt.layerWeights[l]!) && l < meta.layerWeights.length) rt.layerWeights[l] = meta.layerWeights[l]!;
  return instance;
}

function endPlay(p: SlotPlayRecord, reason: AnimationPlayEndReason): void {
  if (p.done) return;
  p.done = true;
  p.resolve(reason === "stopped" ? STOPPED : { reason });
}

function endTravel(w: TravelWait, reason: AnimatorTravelResult["reason"]): void {
  if (w.done) return;
  w.done = true;
  w.resolve({ reason });
}

/** @internal `clipUsers`: the clips `rt`'s slot plays still use (queued or playing). */
export function* graphClipsInUse(rt: AnimatorRuntime): Iterable<ClipEntry> {
  const ag = animatorGraphs.get(rt.animator);
  if (!ag) return;
  for (const i of ag.queue) if (i.kind === "slot" && !i.play.done) yield i.play.clip;
  for (const p of ag.runtime?.plays.values() ?? []) if (!p.done) yield p.clip;
}

/** @internal `graphInstanceHooks.unbound`: the Animator's `instance` is going; its plays end, its graph is released. */
export function graphInstanceUnbound(rt: AnimatorRuntime, instance: number): void {
  const ag = animatorGraphs.get(rt.animator);
  // A stale instance (one given back before adoption) leaves the live one alone; 0: none was made yet.
  if (!ag || (instance !== 0 && ag.runtime?.instance !== instance)) return;
  for (const i of ag.queue.splice(0)) {
    if (i.kind === "slot") endPlay(i.play, "stopped");
    else if (i.kind === "travel") endTravel(i.wait, "interrupted");
    else if (i.kind === "link") {
      i.dropped = true;
      if (i.loaded && rt.ns) releaseGraph(rt.ns, i.loaded);
    }
  }
  const g = ag.runtime;
  if (!g) return;
  ag.runtime = null;
  byInstance.get(g.ns)?.delete(g.instance);
  for (const p of g.plays.values()) endPlay(p, "stopped");
  g.plays.clear();
  for (const w of g.travels) endTravel(w, "interrupted");
  g.travels.length = 0;
  for (const l of g.links.values()) releaseGraph(g.ns, l);
  g.links.clear();
  releaseGraph(g.ns, g.graph);
}

// ------------------------------------------------------------------------------------------------ parameters

/** @internal `Animator.set` and `AnimatorParams.set`: a typed write, landing at the next gather. */
export function setParameter(animator: Animator, name: string | number, value: AnimatorParameterValue): void {
  if (!animator.graph) {
    warnOnce(`nograph:${animator.node.name}`, `[myco] ${animator.node.name}: Animator has no graph, so it has no parameters; set ignored.`);
    return;
  }
  const ag = animatorGraph(animator);
  if (ag.runtime) ag.runtime.params.write(name, value); // its label (for a warning) is made only when one is needed
  else if (typeof name === "string") ag.named.set(name, value);
  else warnOnce(`early:${animator.node.name}`, `[myco] ${animator.node.name}: Animator's graph hasn't loaded yet, so parameters can't be set by index; set by name instead.`);
}

/** @internal `AnimatorParams.indexOf`. */
export function parameterIndex(animator: Animator, name: string): number {
  return graphMeta(animator)?.params.get(name) ?? -1;
}

/**
 * @internal The values the host has written to `animator`'s parameters that `include` accepts (by index), as plain
 * values (`decodeParameter`; `node` parameters are left out). Parameters never written hold the graph's defaults and
 * are left out too. Empty while the graph loads.
 */
export function writtenParameters(animator: Animator, include: (index: number) => boolean): [number, number | boolean | number[]][] {
  return animatorGraphs.get(animator)?.runtime?.params.written(include) ?? [];
}

/**
 * @internal {@link writtenParameters} without allocating: `visit` gets each written parameter `include` accepts, in index
 * order; a vector value is a shared array valid only during its call. Nothing without a graph instance.
 */
export function visitWrittenParameters(animator: Animator, include: (index: number) => boolean, visit: (index: number, value: number | boolean | readonly number[]) => void): void {
  animatorGraphs.get(animator)?.runtime?.params.visitWritten(include, visit);
}

// ------------------------------------------------------------------------------------------------ API intents

/** @internal Queues `intent` for `animator`'s next gather (refused with a warning without a graph). */
function queue(animator: Animator, intent: Intent, what: string): boolean {
  if (!animator.graph) {
    warnOnce(`nograph-${what}:${animator.node.name}`, `[myco] ${animator.node.name}: Animator has no graph; ${what} needs one and was ignored.`);
    return false;
  }
  if (!animatorRuntime(animator)) return false;
  animatorGraph(animator).queue.push(intent);
  return true;
}

/** @internal `Animator.request`. */
export function queueRequest(animator: Animator, name: string, within: number): void {
  queue(animator, { kind: "request", name, within }, "request()");
}

/** @internal `Animator.travel`: resolves when the machine enters `state`, or at once when it can't. */
export function queueTravel(animator: Animator, state: string, layer: AnimatorLayer | undefined): Promise<AnimatorTravelResult> {
  let resolve!: (r: AnimatorTravelResult) => void;
  const promise = new Promise<AnimatorTravelResult>((r) => (resolve = r));
  const wait: TravelWait = { promise, resolve, machine: -1, state: -1, done: false };
  if (!queue(animator, { kind: "travel", state, layer, wait }, "travel()")) endTravel(wait, "unreachable");
  return promise;
}

/**
 * @internal `Animator.jump`: the state is entered `normalizedTime` cycles of its clips plus `time` seconds in (T70: the
 * core's `JUMP` offsets; the network client passes the server's seconds since the state's entry tick).
 */
export function queueJump(animator: Animator, state: string, layer: AnimatorLayer | undefined, normalizedTime = 0, time = 0): void {
  const clean = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  queue(animator, { kind: "jump", state, layer, normalizedTime: clean(normalizedTime), time: clean(time) }, "jump()");
}

/** @internal `Animator.link`. */
export function queueLink(animator: Animator, node: string, path: string | null): void {
  const p = path ? normalizeAssetPath(path) : null;
  queue(animator, { kind: "link", node, path: p }, "link()");
}

/** @internal `Animator.layerWeight` on a graph Animator. */
export function queueLayerWeight(animator: Animator, layer: AnimatorLayer, weight: number): void {
  queue(animator, { kind: "weight", layer, weight }, "layerWeight()");
}

/**
 * @internal `Animator.play` with a slot. `net` (the network feature's replicated plays, T33) gives the play's tick and
 * late start instead of asking `slotNetHooks.admit`. `options.startIn`: clip seconds it starts late by on top of that
 * (a musical play released after its boundary, T72); not for loops.
 */
export function queueSlotPlay(
  animator: Animator,
  clip: string,
  options: { slot: string; fade: number; speed: number; loop: boolean; section: SlotSection; normalizedTime: number; startIn?: number },
  net?: { readonly tick: number; readonly offset: number },
): Promise<AnimationPlayResult> {
  const rt = animatorRuntime(animator);
  if (!rt || !clip) return Promise.resolve(STOPPED);
  const path = normalizeAssetPath(clip);
  let admission: SlotPlayAdmission = net ?? { tick: -1, offset: 0 };
  if (animator.graph && slotNetHooks.admit) admission = slotNetHooks.admit(animator, options.slot, path, net, options.speed);
  if (admission instanceof Promise) return admission; // a re-simulated tick asking again for a play it already made
  let resolve!: (r: AnimationPlayResult) => void;
  const promise = new Promise<AnimationPlayResult>((r) => (resolve = r));
  const play: SlotPlayRecord = {
    id: 0,
    slot: options.slot,
    clip: clipEntry(rt, path),
    name: clip,
    fade: options.fade,
    speed: options.speed,
    loop: options.loop,
    section: options.section,
    normalizedTime: options.normalizedTime,
    tick: admission.tick,
    offset: options.loop ? 0 : Math.max(0, admission.offset) + (options.startIn !== undefined && Number.isFinite(options.startIn) ? Math.max(0, options.startIn) : 0),
    promise,
    resolve,
    done: false,
  };
  if (!queue(animator, { kind: "slot", play }, "play() with a slot")) {
    endPlay(play, "stopped");
    return promise;
  }
  animatorGraph(animator).latest = play;
  slotNetHooks.queued?.(animator, play);
  return promise;
}

/** @internal `Animator.stop` on a graph Animator: one slot, or every slot. */
export function queueSlotStop(animator: Animator, slot: string | null, fade: number): void {
  queue(animator, { kind: "stop", slot, fade }, "stop()");
}

/** @internal The latest slot play's promise, or null. */
export function latestSlotPlay(animator: Animator): Promise<AnimationPlayResult> | null {
  return animatorGraphs.get(animator)?.latest?.promise ?? null;
}

/** @internal `Animator.compute`. */
export function setCompute(animator: Animator, name: string, fn: (() => AnimatorParameterValue) | null): void {
  const ag = animatorGraph(animator);
  if (fn) ag.computes.set(name, fn);
  else ag.computes.delete(name);
}

// ------------------------------------------------------------------------------------------------ gather

function machineAndState(g: GraphRuntime, layer: AnimatorLayer | undefined, state: string, what: string): [number, number] | null {
  const meta = g.graph.meta;
  const who = g.rt.animator.node.name;
  const m = machineFor(meta, layer);
  if (m < 0) {
    warnOnce(`layer:${g.graph.path}:${String(layer)}`, `[myco] ${who}: the graph "${g.graph.path}" has no state machine in layer ${JSON.stringify(layer ?? "Base")}; ${what} ignored.`);
    return null;
  }
  const s = meta.machines[m]!.states.indexOf(state);
  if (s < 0) {
    warnOnce(`state:${g.graph.path}:${m}:${state}`, `[myco] ${who}: the state machine "${meta.machines[m]!.node}" has no state "${state}"; ${what} ignored.`);
    return null;
  }
  return [m, s];
}

function slotIndex(g: GraphRuntime, slot: string): number {
  const i = g.graph.meta.compiled.slots.indexOf(slot);
  if (i < 0) warnOnce(`slot:${g.graph.path}:${slot}`, `[myco] ${g.rt.animator.node.name}: the graph "${g.graph.path}" has no slot "${slot}"; the play was refused.`);
  return i;
}

function linkedIndex(meta: GraphMeta, node: string): number {
  return meta.compiled.linked.indexOf(node);
}

/** The bytes of a slot play's loaded clip, for its cues. */
const cuesOf = (g: GraphRuntime, p: SlotPlayRecord) => () => g.ns.core.assetBytes(p.clip.handle!);

/**
 * @internal A slot play's section `[start, end)` in clip seconds, before any late start (end 0: the clip's end):
 * undefined while its clip or the graph loads, null when it can't play (no clip, no such cue).
 */
export function slotPlaySection(animator: Animator, p: SlotPlayRecord): { start: number; end: number } | null | undefined {
  const g = animatorGraphs.get(animator)?.runtime;
  if (!g || p.clip.handle === undefined) return undefined;
  return p.clip.handle ? sectionRangeOf(p, cuesOf(g, p), g.rt.animator.node.name) : null;
}

/** Turns one intent into commands; false when it must wait (later intents wait behind it). */
function flushIntent(frame: AnimationFrame, g: GraphRuntime, intent: Intent): boolean {
  const meta = g.graph.meta;
  const cmds = frame.core.commands;
  const instance = g.instance;
  const who = g.rt.animator.node.name;
  switch (intent.kind) {
    case "request": {
      const id = meta.requests.get(intent.name);
      if (id === undefined) warnOnce(`req:${g.graph.path}:${intent.name}`, `[myco] ${who}: no transition of "${g.graph.path}" reads the request "${intent.name}"; ignored.`);
      else cmds.put(REQUEST, { instance, name: id, lifetime: intent.within });
      return true;
    }
    case "travel":
    case "jump": {
      const ms = machineAndState(g, intent.layer, intent.state, intent.kind === "travel" ? "travel()" : "jump()");
      if (!ms) {
        if (intent.kind === "travel") endTravel(intent.wait, "unreachable");
        return true;
      }
      const [m, s] = ms;
      // A later travel or jump on the machine replaces a travel still on its way.
      for (const w of g.travels) if (w.machine === m) endTravel(w, "interrupted");
      if (intent.kind === "jump") {
        cmds.put(JUMP, { instance, machine: m, state: s, normalizedTime: intent.normalizedTime, time: intent.time });
        return true;
      }
      if (g.machines.current(m) === s) {
        endTravel(intent.wait, "arrived");
        return true;
      }
      intent.wait.machine = m;
      intent.wait.state = s;
      g.travels.push(intent.wait);
      cmds.put(TRAVEL, { instance, machine: m, state: s });
      return true;
    }
    case "slot": {
      const p = intent.play;
      if (p.done) return true;
      if (p.clip.handle === undefined) return false; // still loading
      const slot = slotIndex(g, p.slot);
      if (slot < 0 || !p.clip.handle) {
        endPlay(p, "stopped");
        return true;
      }
      const section = sectionToPlay(p, cuesOf(g, p), who);
      if (!section) {
        endPlay(p, "stopped");
        return true;
      }
      p.id = nextSlotPlayId;
      nextSlotPlayId = nextSlotPlayId >= 0xffffffff ? 1 : nextSlotPlayId + 1;
      g.plays.set(p.id, p);
      cmds.put(SLOT_PLAY, { instance, slot, clip: p.clip.handle, playId: p.id, blendIn: p.fade, blendOut: p.fade, speed: p.speed, start: section.start, end: section.end, flags: p.loop ? SECTION_LOOP : 0 });
      slotNetHooks.started?.(g.rt.animator, p);
      return true;
    }
    case "stop": {
      if (intent.slot === null) {
        meta.compiled.slots.forEach((_, slot) => cmds.put(SLOT_STOP, { instance, slot, playId: 0, fade: intent.fade }));
        slotNetHooks.stopped?.(g.rt.animator, null, intent.fade);
        return true;
      }
      const slot = meta.compiled.slots.indexOf(intent.slot);
      if (slot < 0) warnOnce(`slot:${g.graph.path}:${intent.slot}`, `[myco] ${who}: the graph "${g.graph.path}" has no slot "${intent.slot}"; stop ignored.`);
      else {
        cmds.put(SLOT_STOP, { instance, slot, playId: 0, fade: intent.fade });
        slotNetHooks.stopped?.(g.rt.animator, intent.slot, intent.fade);
      }
      return true;
    }
    case "link": {
      const index = linkedIndex(meta, intent.node);
      if (index < 0) {
        warnOnce(`linked:${g.graph.path}:${intent.node}`, `[myco] ${who}: the graph "${g.graph.path}" has no linked graph "${intent.node}"; link ignored.`);
        return true;
      }
      let handle = 0;
      if (intent.path === null) {
        const def = meta.linkedDefaults[index]!;
        handle = def ? (g.graph.graphHandles.get(def) ?? 0) : 0;
      } else {
        if (intent.loaded === undefined) {
          if (!intent.loading) {
            intent.loading = true;
            const rig = g.rt.skeleton?.info ? { path: g.rt.skeleton.path, info: g.rt.skeleton.info, profile: skeletonProfileOf(g.rt.skeleton) } : null;
            const ns = g.ns;
            void acquireGraph(ns, intent.path, rig).then((l) => {
              if (intent.dropped) {
                if (l) releaseGraph(ns, l); // the instance went while it loaded
              } else intent.loaded = l;
            });
          }
          return false;
        }
        if (!intent.loaded) return true; // couldn't load (warned)
        handle = intent.loaded.handle;
      }
      const old = g.links.get(index);
      if (intent.path !== null && intent.loaded) g.links.set(index, intent.loaded);
      else g.links.delete(index);
      if (old) releaseGraph(g.ns, old);
      cmds.put(LINK, { instance, linked: index, graph: handle });
      slotNetHooks.linked?.(g.rt.animator, intent.node, intent.path);
      return true;
    }
    case "weight": {
      const i = layerWeightIndex(meta, intent.layer);
      if (i < 0 || i >= MAX_LAYERS) {
        warnOnce(`lw:${g.graph.path}:${String(intent.layer)}`, `[myco] ${who}: the graph "${g.graph.path}" has no layer ${JSON.stringify(intent.layer)} with a run-time weight (the first ${MAX_LAYERS} named layers have one; "Base" has none); ignored.`);
        return true;
      }
      g.rt.layerWeights[i] = Math.min(1, Math.max(0, Number.isFinite(intent.weight) ? intent.weight : 0));
      return true;
    }
  }
}

// The Animator `runComputes` is running, for `runCompute` (hoisted, so the per-frame `forEach` makes no closure and no
// entry arrays; a compute can't start another gather, so one pair is enough).
let computeAg: AnimatorGraph | null = null;
let computeG: GraphRuntime | null = null;

function runCompute(fn: () => AnimatorParameterValue, name: string): void {
  const ag = computeAg!, g = computeG!;
  let value: AnimatorParameterValue;
  try {
    value = fn();
  } catch (err) {
    if (!ag.computeErrors.has(name)) {
      ag.computeErrors.add(name);
      console.error(`[myco] ${g.rt.animator.node.name}: the computed parameter "${name}" threw (logged once):`, err);
    }
    return;
  }
  g.params.write(name, value, name);
}

function runComputes(ag: AnimatorGraph, g: GraphRuntime): void {
  if (!ag.computes.size) return;
  computeAg = ag;
  computeG = g;
  try {
    ag.computes.forEach(runCompute);
  } finally {
    computeAg = computeG = null;
  }
}

/** @internal Whether `rt` runs in `frame`'s pass with a live graph instance. */
function graphInPass(frame: AnimationFrame, rt: AnimatorRuntime): GraphRuntime | null {
  if (rt.instance === 0 || rt.ns !== frame.core || (rt.animator.updateMode === "fixed") !== frame.fixed) return null;
  const g = animatorGraphs.get(rt.animator)?.runtime ?? null;
  return g && g.instance === rt.instance ? g : null;
}

/** @internal `animation.Gather`'s graph step: computed parameters, parameter rows, then queued commands in call order. */
export function gatherGraphs(frame: AnimationFrame): void {
  const animatorList = animatorListOf(frame.world);
  for (let ai = 0; ai < animatorList.length; ai++) {
    const rt = animatorList[ai]!;
    if (rt.detached) continue;
    const g = graphInPass(frame, rt);
    if (!g) continue;
    const ag = animatorGraph(rt.animator);
    runComputes(ag, g);
    g.params.flush(frame.core.core.views().blackboard, frame.core.commands, g.instance);
    if (!g.debugSent) {
      g.debugSent = true;
      frame.core.commands.put(DEBUG, { instance: g.instance, flags: DEBUG_ON });
    }
    if (ag.queue.length) flushIntents(frame, g, ag);
  }
}

function flushIntents(frame: AnimationFrame, g: GraphRuntime, ag: AnimatorGraph): void {
  while (ag.queue.length) {
    if (!flushIntent(frame, g, ag.queue[0]!)) break;
    ag.queue.shift();
  }
}

/**
 * @internal Sends `rt`'s queued graph commands now, in call order, when it takes part in `frame`'s pass: for intents
 * queued after the graph step of `animation.Gather` (musical timing releasing a held play, travel or request, T72).
 */
export function flushGraphQueue(frame: AnimationFrame, rt: AnimatorRuntime): void {
  const g = graphInPass(frame, rt);
  if (g) flushIntents(frame, g, animatorGraph(rt.animator));
}

// ------------------------------------------------------------------------------------------------ apply

const change = {} as RecordFields<typeof GRAPH_CHANGE>;
const refused = {} as RecordFields<typeof STATE_CHANGE>;

/** @internal `animation.Apply`'s graph step: state changes into `AnimatorStateChanges`, play and travel promises, clocks. */
export function applyGraphs(frame: AnimationFrame): void {
  const core = frame.core.core;
  const map = byInstance.get(frame.core);
  if (map && map.size) {
    const n = core.graphChangeCount();
    for (let i = 0; i < n; i++) {
      core.graphChange(i, change);
      const g = map.get(change.instance);
      if (!g) continue;
      g.machines.flushStarted();
      if (change.kind === GRAPH_STATE_ENTERED) entered(g, change.index, change.value);
      else if (change.kind === GRAPH_SLOT_FINISHED || change.kind === GRAPH_SLOT_INTERRUPTED) {
        const p = g.plays.get(change.value);
        if (!p) continue;
        g.plays.delete(change.value);
        endPlay(p, change.kind === GRAPH_SLOT_FINISHED ? "finished" : change.reason === REASON_STOPPED ? "stopped" : "interrupted");
      }
    }
    const r = core.stateChangeCount();
    for (let i = 0; i < r; i++) {
      core.stateChange(i, refused);
      if (refused.kind !== CHANGE_REFUSED) continue;
      const g = map.get(refused.instance);
      if (g) refusal(g, refused);
    }
  }
  const animatorList = animatorListOf(frame.world);
  for (let ai = 0; ai < animatorList.length; ai++) {
    const rt = animatorList[ai]!;
    if (rt.detached) continue;
    const g = graphInPass(frame, rt);
    if (!g) continue;
    g.debug = null;
    g.machines.flushStarted();
    g.machines.advance(rt.animator.updateMode === "unscaled" ? frame.unscaledDt : frame.dt);
  }
}

/** Machine `machine` entered `state`: the clocks follow, and travels to it arrive. */
function entered(g: GraphRuntime, machine: number, state: number): void {
  if (!g.machines.entered(machine, state)) return;
  for (let i = g.travels.length - 1; i >= 0; i--) {
    const w = g.travels[i]!;
    if (w.done) g.travels.splice(i, 1);
    else if (w.machine === machine && w.state === state) {
      endTravel(w, "arrived");
      g.travels.splice(i, 1);
    }
  }
}

function refusal(g: GraphRuntime, c: RecordFields<typeof STATE_CHANGE>): void {
  const who = g.rt.animator.node.name;
  if (c.playId) {
    const p = g.plays.get(c.playId);
    if (p) {
      g.plays.delete(c.playId);
      warnOnce(`slotref:${g.graph.path}:${p.clip.path}:${c.status}`, `[myco] ${who}: the animation core refused a slot play of "${p.name}" (status ${c.status}).`);
      endPlay(p, "stopped");
    }
    return;
  }
  if (c.status === STATUS_UNREACHABLE) {
    const w = g.travels.find((t) => !t.done && t.machine === c.layer);
    const meta = g.graph.meta.machines[c.layer];
    warnOnce(`unreach:${g.graph.path}:${c.layer}:${w?.state ?? -1}`, `[myco] ${who}: travel() can't reach "${w && meta ? meta.states[w.state] : "?"}" from the current state of "${meta?.node ?? c.layer}"; no path leads there.`);
    if (w) {
      endTravel(w, "unreachable");
      g.travels.splice(g.travels.indexOf(w), 1);
    }
    return;
  }
  const hint = c.status === STATUS_TOO_LARGE ? " (a linked graph larger than its node's declared capacity)" : "";
  warnOnce(`ref:${g.graph.path}:${c.status}:${c.layer}`, `[myco] ${who}: the animation core refused a graph command for index ${c.layer} of "${g.graph.path}" (status ${c.status}${hint}).`);
}

// ------------------------------------------------------------------------------------------------ state()

function debugView(g: GraphRuntime): DebugReport | null {
  if (g.debug) return g.debug;
  const core = g.ns.core;
  if (!g.ns.open || core.debugWrite(g.instance) === 0) return null;
  g.debug = readDebugReportInto(core.views().data, core.debugPtr(), (g.debugScratch ??= newDebugReport()));
  return g.debug;
}

/**
 * @internal The debug report of `animator`'s graph instance as of its last evaluate, as a new report the caller may keep
 * (the debugger), or null: no graph instance, still loading, or the core not open.
 */
export function graphDebugReport(animator: Animator): DebugReport | null {
  const g = animatorGraphs.get(animator)?.runtime;
  if (!g || !g.ns.open || g.ns.core.debugWrite(g.instance) === 0) return null;
  return readDebugReport(g.ns.core.views().data, g.ns.core.debugPtr());
}

/** @internal `animator`'s live graph instance: its handle, the loaded graph's handle and tables; null without one. */
export function graphInstanceOf(animator: Animator): { readonly instance: number; readonly graph: number; readonly meta: GraphMeta; readonly path: string } | null {
  const g = animatorGraphs.get(animator)?.runtime;
  return g ? { instance: g.instance, graph: g.graph.handle, meta: g.graph.meta, path: g.graph.path } : null;
}

const EMPTY_STATE: AnimatorStateInfo = Object.freeze({ name: "", time: 0, normalizedTime: 0, weight: 0, transitioningTo: null });

/**
 * @internal `Animator.state(layer)` on a graph Animator, as of the last evaluation. With `out` (a host stage reading it
 * every frame), the state is written into `out` and `out` returned, so nothing is allocated; without it, a new object
 * (or the frozen empty state), as `state()` gives scripts.
 */
export function graphState(animator: Animator, layer: AnimatorLayer, out?: AnimatorStateOut): AnimatorStateInfo {
  const g = animatorGraphs.get(animator)?.runtime;
  if (!g) return out ? emptyInto(out) : EMPTY_STATE;
  const m = machineFor(g.graph.meta, layer);
  if (g.machines.current(m) < 0) return out ? emptyInto(out) : EMPTY_STATE;
  return g.machines.stateInfo(m, debugView(g), out);
}
