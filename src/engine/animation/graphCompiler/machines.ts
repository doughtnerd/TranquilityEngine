/**
 * The graph compiler's state machine pass (ADR 0372): per machine its `STATES`, then its `TRANSITIONS` (any-state
 * first, then each state's, each list in priority order) and `INTERRUPTS`. `when` (now, exit, `marker:<name>`, a
 * normalised time), `how` (crossfade, cut, inertialize, bridge with its node), the duration, the fade shape (D53's ids:
 * 0 linear, 1 smoothstep, 2 ease in, 3 ease out) and the interrupt mode (never, any, or a list of the machine's
 * transition ids). Conditions go through `ConditionPrograms`.
 */
import { FADE_SHAPES, TRANSITION_HOWS, type GraphNode, type Transition } from "../animGraph";
import { f32Bits } from "../binaryWriter";
import { NONE } from "../graphNodes";
import type { ConditionPrograms } from "./conditions";
import { finiteF32, isNum, type CompileContext } from "./context";

const STATE_EXIT = 1;

/** @internal One `TRANSITIONS` record. */
export interface TransitionRecord {
  target: number;
  condition: number;
  when: number;
  whenValue: number;
  how: number;
  duration: number;
  shape: number;
  bridge: number;
  mode: number;
  first: number;
  count: number;
}

/** @internal Where the machine pass finds nodes: a source node's index by id, and a source index's final node index. */
export interface NodeIndex {
  source(id: string): number | undefined;
  final(source: number): number;
}

/** @internal The machine tables of one compile, filled machine by machine. */
export class MachineTables {
  /** `STATES`: name, root node, first transition, transition count, flags. */
  readonly states: number[][] = [];
  readonly transitions: TransitionRecord[] = [];
  readonly interrupts: number[] = [];
  /** Each `TRANSITIONS` record's source path, in table order. */
  readonly paths: string[] = [];

  constructor(private readonly ctx: CompileContext, private readonly conditions: ConditionPrograms) {}

  /**
   * A machine node's states and transitions, appended to the tables; its `MACHINES` record words after the node and
   * name (first state, state count, entry, first any-state transition, their count) and its state names. Null (with
   * an error) when it has no states. A state without a root plays `empty`.
   */
  add(n: GraphNode, at: string, nodes: NodeIndex, empty: number): { record: number[]; names: string[] } | null {
    const ctx = this.ctx;
    const { states, transitions, interrupts } = this;
    const m = n.machine;
    if (!m || m.states.length === 0) {
      ctx.error(`${at}.machine`, "a state machine needs at least one state; the node outputs nothing.");
      return null;
    }
    const local = new Map<string, number>();
    m.states.forEach((s, i) => {
      if (local.has(s.name)) ctx.error(`${at}.machine.states[${i}].name`, `state "${s.name}" is defined twice; transitions go to the first.`);
      else local.set(s.name, i);
    });
    // Conditions (programs) in state order then any-state, so each transition's problems come in source order.
    const build = (t: Transition, path: string): BuiltTransition => {
      let ok = true;
      if (!local.has(t.to)) {
        ctx.error(`${path}.to`, `${JSON.stringify(t.to)} isn't a state of this machine; the transition is dropped.`);
        ok = false;
      }
      let condition = NONE;
      if (ok && t.if) {
        const p = this.conditions.program(t.if, `${path}.if`);
        if (p === null) {
          ctx.error(path, "the transition's condition is invalid; the transition is dropped.");
          ok = false;
        } else condition = p;
      }
      return { t, path, condition, ok };
    };
    const stateLists = m.states.map((s, i) => s.transitions.map((t, k) => build(t, `${at}.machine.states[${i}].transitions[${k}]`)));
    const anyList = m.anyState.map((t, k) => build(t, `${at}.machine.anyState[${k}]`));

    // Global indices: any-state first, then each state's list.
    const ids = new Map<string, number>();
    let next = transitions.length;
    const assign = (list: BuiltTransition[]) => list.filter((b) => b.ok).forEach((b) => {
      if (b.t.id && ids.has(b.t.id)) ctx.error(`${b.path}.id`, `transition id "${b.t.id}" is used twice in this machine; interrupt lists name the first.`);
      else if (b.t.id) ids.set(b.t.id, next);
      next++;
    });
    assign(anyList);
    stateLists.forEach(assign);
    this.checkUnconditional(m.states.map((s) => s.name), local, stateLists, anyList);

    const write = (b: BuiltTransition) => {
      const t = b.t;
      const rec: TransitionRecord = { target: local.get(t.to)!, condition: b.condition, when: 0, whenValue: 0, how: 0, duration: 0, shape: 0, bridge: NONE, mode: 0, first: 0, count: 0 };
      if (t.when === "exit") rec.when = 1;
      else if (typeof t.when === "string" && t.when.startsWith("marker:") && t.when.length > 7) {
        rec.when = 2;
        rec.whenValue = ctx.intern(t.when.slice(7));
      } else if (typeof t.when === "number") {
        if (isNum(t.when) && t.when >= 0 && finiteF32(t.when)) {
          rec.when = 3;
          rec.whenValue = f32Bits(t.when);
        } else ctx.error(`${b.path}.when`, "a normalised time must be a finite number ≥ 0; using \"now\".");
      } else if (t.when !== "now") ctx.error(`${b.path}.when`, `${JSON.stringify(t.when)} isn't "now", "exit", "marker:<name>" or a normalised time; using "now".`);
      let how = TRANSITION_HOWS.indexOf(t.how);
      if (how < 0) {
        ctx.error(`${b.path}.how`, `${JSON.stringify(t.how)} isn't a transition kind; using "crossfade".`);
        how = 0;
      }
      if (how === 3) {
        const br = t.bridge === null ? undefined : nodes.source(t.bridge);
        if (br === undefined) {
          // An unknown bridge was reported with the node's children.
          if (t.bridge === null) ctx.error(`${b.path}.bridge`, "a bridge transition needs its bridge node; using a crossfade.");
          how = 0;
        } else rec.bridge = nodes.final(br);
      }
      rec.how = how;
      if (how !== 1) {
        let d = t.duration;
        if (!isNum(d) || d < 0 || !finiteF32(d)) {
          ctx.error(`${b.path}.duration`, "must be a finite number of seconds ≥ 0; using 0.2.");
          d = 0.2;
        }
        rec.duration = d;
        if (how === 0 || how === 3) {
          const shape = FADE_SHAPES.indexOf(t.shape);
          if (shape < 0) ctx.error(`${b.path}.shape`, `${JSON.stringify(t.shape)} isn't a fade shape (${FADE_SHAPES.join(", ")}); using linear.`);
          rec.shape = Math.max(0, shape);
        }
      }
      if (t.interrupt === "any") rec.mode = 1;
      else if (Array.isArray(t.interrupt)) {
        const list = (t.interrupt as readonly string[]).flatMap((id, k) => {
          const g = ids.get(id);
          if (g === undefined) ctx.error(`${b.path}.interrupt[${k}]`, `${JSON.stringify(id)} isn't a transition of this machine; dropped.`);
          return g === undefined ? [] : [g];
        });
        if (list.length) {
          rec.mode = 2;
          rec.first = interrupts.length;
          rec.count = list.length;
          interrupts.push(...list);
        }
      } else if (t.interrupt !== "never") ctx.error(`${b.path}.interrupt`, 'must be "never", "any" or a list of transition ids; using "never".');
      transitions.push(rec);
      this.paths.push(b.path);
    };
    const anyFirst = transitions.length;
    anyList.filter((b) => b.ok).forEach(write);
    const anyCount = transitions.length - anyFirst;
    const statesFirst = states.length;
    m.states.forEach((s, i) => {
      const first = transitions.length;
      stateLists[i].filter((b) => b.ok).forEach(write);
      const root = s.root === null ? undefined : nodes.source(s.root);
      states.push([ctx.intern(s.name), root === undefined ? empty : nodes.final(root), first, transitions.length - first, s.exit ? STATE_EXIT : 0]);
    });
    let entry = 0;
    if (m.entry !== null) {
      const e = local.get(m.entry);
      if (e === undefined) ctx.error(`${at}.machine.entry`, `${JSON.stringify(m.entry)} isn't a state of this machine; using the first.`);
      else entry = e;
    }

    // Reachability from the entry (any-state transitions reach their targets from anywhere).
    const reach = new Set<number>([entry]);
    for (const b of anyList) if (b.ok) reach.add(local.get(b.t.to)!);
    for (let grew = true; grew; ) {
      grew = false;
      stateLists.forEach((list, i) => {
        if (!reach.has(i)) return;
        for (const b of list) if (b.ok && !reach.has(local.get(b.t.to)!)) (reach.add(local.get(b.t.to)!), (grew = true));
      });
    }
    m.states.forEach((s, i) => {
      if (!reach.has(i)) ctx.warn(`${at}.machine.states[${i}]`, `state "${s.name}" can't be reached from the entry state by any transition (only \`jump\` enters it).`);
    });
    return { record: [statesFirst, m.states.length, entry, anyFirst, anyCount], names: m.states.map((s) => s.name) };
  }

  /**
   * Warnings for transitions with no condition that fire at once (`when: "now"`): one into its own state re-enters the
   * state every time it can; an any-state one pulls the machine into its target from every other state; and in a
   * state's list, the transitions after one only fire as interrupts or while travelling (one fires per update, the first
   * that holds).
   */
  private checkUnconditional(names: readonly string[], local: ReadonlyMap<string, number>, stateLists: readonly (readonly BuiltTransition[])[], anyList: readonly BuiltTransition[]): void {
    const always = (b: BuiltTransition) => b.ok && !b.t.if && b.t.when === "now";
    for (const b of anyList) if (always(b)) this.ctx.warn(b.path, `an any-state transition with no condition and when "now" takes the machine to "${b.t.to}" from every other state as soon as it can.`);
    stateLists.forEach((list, i) => {
      const k = list.findIndex(always);
      if (k < 0) return;
      if (local.get(list[k].t.to) === i) this.ctx.warn(list[k].path, `a transition from "${names[i]}" to itself with no condition and when "now" re-enters the state every time it can.`);
      for (const b of list.slice(k + 1)) if (b.ok) this.ctx.warn(b.path, `transition ${k} before it has no condition and fires at once (when "now"), so this one only fires as an interrupt or while travelling.`);
    });
  }
}

/** One source transition with its source path, condition program and whether it compiles. */
interface BuiltTransition {
  readonly t: Transition;
  readonly path: string;
  readonly condition: number;
  readonly ok: boolean;
}
