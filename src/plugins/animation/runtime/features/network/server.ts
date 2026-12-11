// Servers write each replicated Animator's state into its replicated fields (ADR 0370 "Networking"; T33), from
// `animation.Apply` (`stages/apply/network.ts`), so 0033's replication sends it with the tick's snapshot (its send
// runs after lateUpdate scripts): each layer machine's state and the tick it was entered on, the parameters declared
// `replicate` that code has set (quantised; the tick they last changed), each slot's latest play, and run-time link
// choices. Fixed-mode Animators are written in the fixed pass that evaluated them, the others in lateUpdate. A field is
// assigned only when its string changes.
//
// Per tick, each field's inputs are compared with the last tick's (numbers and references, no strings built); a field is
// encoded again only when they differ, so a steady Animator allocates nothing here beyond what the graph's own queries
// return (`graphState`, `writtenParameters`).
import type { AnimationFrame } from "../../stages/frame";
import type { Animator } from "../../components/Animator";
import type { GraphMeta } from "../graph/asset";
import { graphMeta, graphState, visitWrittenParameters, writtenParameters } from "../graph/runtime";
import type { AnimatorStateOut } from "../graph/machineClocks";
import { warnOnce } from "../graph/warnOnce";
import { animatorsOf, type AnimatorRuntime } from "../instances";
import type { NetSession } from "../../../../../engine/net/session";
import { roleOf, sessionOf } from "./ghosts";
import { netAnimator, resolveTrack, toNetSlot, type NetAnimator, type SlotTrack } from "./state";
import { encodeLinks, encodeParameters, encodeSlots, encodeStates, PARAMETER_STEP, quantizeParameter, type Encoded, type NetLink, type NetParameterValue, type NetSlot, type NetState } from "./wire";

/** The state `graphState` fills in place for each machine read (one at a time). */
const stateScratch: AnimatorStateOut = { name: "", time: 0, normalizedTime: 0, weight: 0, transitioningTo: null };

type NetField = "netStates" | "netParameters" | "netSlots" | "netLinks";

/** Numbers and references compared with the last tick's, in order: `end()` says whether any differed (true at first). */
class Signature {
  readonly nums: number[] = [];
  readonly refs: unknown[] = [];
  private n = 0;
  private r = 0;
  private changed = true;

  begin(): void {
    this.n = 0;
    this.r = 0;
  }

  /** NaN equals NaN (both encode as `null`), 0 equals -0 (both encode as `0`). */
  num(v: number): void {
    const i = this.n++;
    const nums = this.nums;
    if (i === nums.length) {
      nums.push(v);
      this.changed = true;
    } else if (nums[i] !== v && !(v !== v && nums[i] !== nums[i])) {
      nums[i] = v;
      this.changed = true;
    }
  }

  ref(v: unknown): void {
    const i = this.r++;
    const refs = this.refs;
    if (i === refs.length) {
      refs.push(v);
      this.changed = true;
    } else if (refs[i] !== v) {
      refs[i] = v;
      this.changed = true;
    }
  }

  /** The next `end()` reports a change. */
  invalidate(): void {
    this.changed = true;
  }

  end(): boolean {
    if (this.nums.length !== this.n) {
      this.nums.length = this.n;
      this.changed = true;
    }
    if (this.refs.length !== this.r) {
      this.refs.length = this.r;
      this.changed = true;
    }
    const changed = this.changed;
    this.changed = false;
    return changed;
  }
}

const NOTHING: Encoded = { raw: "", dropped: 0 };

/** What a server last encoded for one Animator, and the inputs it was encoded from. */
interface Sent {
  /** The core instance the parameter tick is for (a new one starts it again, as `forgetInstance` does). */
  instance: number;
  readonly states: Signature;
  readonly params: Signature;
  readonly slots: Signature;
  readonly links: Signature;
  statesRaw: Encoded;
  paramsRaw: Encoded;
  slotsRaw: Encoded;
  linksRaw: Encoded;
}

const sent = new WeakMap<NetAnimator, Sent>();

function sentOf(na: NetAnimator): Sent {
  let s = sent.get(na);
  if (!s) {
    s = { instance: na.instance, states: new Signature(), params: new Signature(), slots: new Signature(), links: new Signature(), statesRaw: NOTHING, paramsRaw: NOTHING, slotsRaw: NOTHING, linksRaw: NOTHING };
    sent.set(na, s);
  } else if (s.instance !== na.instance) {
    s.instance = na.instance;
    s.params.invalidate();
  }
  return s;
}

/** Warns once when `e` left entries out (called when a field is encoded again). */
function warnDropped(animator: Animator, field: NetField, e: Encoded): void {
  if (e.dropped) warnOnce(`net-${field}:${animator.node.name}`, `[myco] ${animator.node.name}: the Animator's replicated ${field} is over 255 bytes; ${e.dropped} entr${e.dropped === 1 ? "y was" : "ies were"} left out.`);
}

const quantize = (v: number): number => (Number.isInteger(v) ? v : Math.round(v / PARAMETER_STEP) * PARAMETER_STEP);

/** The machines' states into `sig` as (machine, state, entered tick) triples. */
function stateInputs(na: NetAnimator, a: Animator, meta: GraphMeta, tick: number, sig: Signature): void {
  const machines = meta.machines;
  for (let machine = 0; machine < machines.length; machine++) {
    const m = machines[machine];
    if (m === undefined || m.layer === null) continue;
    const info = graphState(a, m.layer, stateScratch);
    const state = m.states.indexOf(info.transitioningTo ?? info.name);
    if (state < 0) continue;
    let known = na.states.get(machine);
    if (!known || known.state !== state) na.states.set(machine, (known = { state, tick }));
    sig.num(machine);
    sig.num(state);
    sig.num(known.tick);
  }
}

function encodeStateInputs(nums: readonly number[]): Encoded {
  const states: NetState[] = [];
  for (let i = 0; i + 2 < nums.length; i += 3) states.push({ machine: nums[i]!, state: nums[i + 1]!, tick: nums[i + 2]! });
  return encodeStates(states);
}

/** The parameter set `writtenParameters` filters with (one callback, reading the Animator being written). */
let includeMeta: GraphMeta | null = null;
const includeReplicated = (i: number): boolean => includeMeta!.paramReplication[i]?.replicate === true;
/** The signature `visitParameter` writes into (one callback made once, reading the Animator being written). */
let paramSig: Signature | null = null;
const visitParameter = (index: number, v: number | boolean | readonly number[]): void => parameterInput(paramSig!, index, v);

/** A parameter value as it replicates (quantised), into `sig`: a kind tag, then its numbers; NaN for a non-finite number. */
function parameterInput(sig: Signature, index: number, v: number | boolean | readonly number[]): void {
  sig.num(index);
  if (typeof v === "boolean") {
    sig.num(1);
    sig.num(v ? 1 : 0);
  } else if (typeof v === "number") {
    sig.num(0);
    const q = quantize(v);
    sig.num(Number.isFinite(q) ? q : NaN);
  } else {
    sig.num(2);
    sig.num(v.length);
    for (let i = 0; i < v.length; i++) {
      const q = quantize(v[i]!);
      sig.num(Number.isFinite(q) ? q : NaN);
    }
  }
}

/** The tracks `addSlot` collects into (module slots, so `Map.forEach` takes one callback made once). */
let slotSig: Signature | null = null;
let slotAnimator: Animator | null = null;

function addSlot(t: SlotTrack): void {
  if (!resolveTrack(t, slotAnimator!)) return;
  const sig = slotSig!;
  // `slot`, `clip`, `speed`, `loop` and `fade` are fixed per track: its identity stands for them.
  sig.ref(t);
  sig.num(t.tick);
  sig.num(t.start);
  sig.num(t.end);
  sig.num(t.stopTick);
  sig.num(t.stopFade);
}

let linkSig: Signature | null = null;
const addLink = (l: NetLink): void => linkSig!.ref(l);

/** Sets the field to `e`'s string when it differs (also when something else wrote it since). */
function assign(animator: Animator, field: NetField, e: Encoded): void {
  if (animator[field] !== e.raw) animator[field] = e.raw;
}

function writeOne(rt: AnimatorRuntime, session: NetSession, tick: number, fixed: boolean): void {
  const a = rt.animator;
  if ((a.updateMode === "fixed") !== fixed || !rt.instance || roleOf(rt, session) !== "server") return;
  const meta = graphMeta(a);
  if (!meta) return;
  const na = netAnimator(rt);
  const s = sentOf(na);

  s.states.begin();
  stateInputs(na, a, meta, tick, s.states);
  if (s.states.end()) warnDropped(a, "netStates", (s.statesRaw = encodeStateInputs(s.states.nums)));
  assign(a, "netStates", s.statesRaw);

  includeMeta = meta;
  s.params.begin();
  paramSig = s.params;
  visitWrittenParameters(a, includeReplicated, visitParameter);
  paramSig = null;
  if (s.params.end()) {
    const written = writtenParameters(a, includeReplicated); // only when a value changed: the encode keeps them
    na.paramTick = tick;
    const values: (readonly [number, NetParameterValue])[] = [];
    for (let i = 0; i < written.length; i++) values.push([written[i]![0], quantizeParameter(written[i]![1])]);
    warnDropped(a, "netParameters", (s.paramsRaw = encodeParameters({ tick: na.paramTick, values })));
  }
  includeMeta = null;
  assign(a, "netParameters", s.paramsRaw);

  s.slots.begin();
  slotSig = s.slots;
  slotAnimator = a;
  na.slots.forEach(addSlot);
  slotSig = null;
  slotAnimator = null;
  if (s.slots.end()) {
    const slots: NetSlot[] = [];
    for (let i = 0; i < s.slots.refs.length; i++) slots.push(toNetSlot(s.slots.refs[i] as SlotTrack));
    warnDropped(a, "netSlots", (s.slotsRaw = encodeSlots(slots)));
  }
  assign(a, "netSlots", s.slotsRaw);

  s.links.begin();
  linkSig = s.links;
  na.links.forEach(addLink);
  linkSig = null;
  if (s.links.end()) warnDropped(a, "netLinks", (s.linksRaw = encodeLinks(s.links.refs as NetLink[])));
  assign(a, "netLinks", s.linksRaw);
}

/** The pass `writeEach` writes for (module slots, so the per-Animator callback is made once, not per frame). */
let passSession: NetSession | null = null;
let passTick = 0;
let passFixed = false;
const writeEach = (rt: AnimatorRuntime): void => writeOne(rt, passSession!, passTick, passFixed);


/** @internal Servers: the replicated fields of `frame`'s Animators. */
export function writeReplicated(frame: AnimationFrame): void {
  const session = sessionOf(frame.world);
  if (!session?.isServer) return;
  // Saved and restored around the pass, so one reached from inside it (another World's frame) leaves this one's alone.
  const outerSession = passSession, outerTick = passTick, outerFixed = passFixed;
  passSession = session;
  passTick = session.simulatedTick;
  passFixed = frame.fixed;
  try {
    animatorsOf(frame.world).forEach(writeEach); // `forEach` with a hoisted callback: no iterator per frame
  } finally {
    passSession = outerSession;
    passTick = outerTick;
    passFixed = outerFixed;
  }
}
