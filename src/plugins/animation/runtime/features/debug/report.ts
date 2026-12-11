// The graph debug report (ADR 0372, 0373; the `debug` wire family, `../../wasm/wire/debug.ts`), decoded: the one reader
// of the core's debug buffer. `Animator.state()` (`../graph/runtime.ts`, D116) reads machines and node phases from it;
// the live debugger (T52) reads all of it: active nodes with weights and phases, state machines, each candidate
// transition with what blocks it, and request lifetimes. A pure library over a byte view.
import { getRecord, recordOpcode, type RecordFields } from "../../core/records";
import { DEBUG_HEADER, DEBUG_MACHINE, DEBUG_NODE, DEBUG_REQUEST, DEBUG_TRANSITION } from "../../wasm/wire/debug";

/** @internal An active node: its index, effective weight, timing clip, playhead and normalised playhead. */
export type DebugNodeRecord = RecordFields<typeof DEBUG_NODE>;
/** @internal A state machine: current and target state, the transition in progress, its fade, times. */
export type DebugMachineRecord = RecordFields<typeof DEBUG_MACHINE>;
/** @internal A candidate transition of a machine's current state and its blocker (`BLOCK_*`). */
export type DebugTransitionRecord = RecordFields<typeof DEBUG_TRANSITION>;
/** @internal A request name (a string id) and its remaining lifetime (0: not live). */
export type DebugRequestRecord = RecordFields<typeof DEBUG_REQUEST>;

/** @internal One instance's debug report, as of its last evaluate. */
export interface DebugReport {
  readonly instance: number;
  /** Nodes the output's weighted walk reaches, in walk order. */
  readonly nodes: readonly DebugNodeRecord[];
  readonly machines: readonly DebugMachineRecord[];
  /** Candidate transitions, per machine in the order the machine tries them. */
  readonly transitions: readonly DebugTransitionRecord[];
  readonly requests: readonly DebugRequestRecord[];
  /** Records that didn't fit the debug buffer. */
  readonly dropped: number;
}

/** The value `NONE` fields hold (no state, no transition). */
export const DEBUG_NONE = 0xffffffff;

const STRIDES = new Map<number, number>([
  [DEBUG_NODE.opcode, DEBUG_NODE.stride],
  [DEBUG_MACHINE.opcode, DEBUG_MACHINE.stride],
  [DEBUG_TRANSITION.opcode, DEBUG_TRANSITION.stride],
  [DEBUG_REQUEST.opcode, DEBUG_REQUEST.stride],
]);

/** @internal A report that {@link readDebugReportInto} fills in place: its arrays and record objects are reused. */
export interface MutableDebugReport extends DebugReport {
  instance: number;
  readonly nodes: DebugNodeRecord[];
  readonly machines: DebugMachineRecord[];
  readonly transitions: DebugTransitionRecord[];
  readonly requests: DebugRequestRecord[];
  dropped: number;
}

/** @internal An empty report to fill with {@link readDebugReportInto}. */
export function newDebugReport(): MutableDebugReport {
  return { instance: 0, nodes: [], machines: [], transitions: [], requests: [], dropped: 0 };
}

const header = {} as RecordFields<typeof DEBUG_HEADER>;

/** Record `i` of `list` read from `at` into the object already there (a new one past the end). */
function readAt<L extends typeof DEBUG_NODE | typeof DEBUG_MACHINE | typeof DEBUG_TRANSITION | typeof DEBUG_REQUEST>(list: RecordFields<L>[], i: number, data: DataView, at: number, layout: L): void {
  if (i < list.length) getRecord(data, at, layout, list[i]);
  else list.push(getRecord(data, at, layout));
}

/** Drops `list`'s entries past `n` (only when it has more: a steady report keeps its arrays as they are). */
function trim(list: unknown[], n: number): void {
  if (list.length > n) list.length = n;
}

/**
 * @internal Decodes the report at byte `base` of `data` (a header, then its records) into `out`, reusing its arrays and
 * record objects, and returns it: allocation-free once `out` has held as many records. An unknown record ends the read
 * (what was read so far is kept); a header with another opcode gives an empty report.
 */
export function readDebugReportInto(data: DataView, base: number, out: MutableDebugReport): MutableDebugReport {
  let nodes = 0, machines = 0, transitions = 0, requests = 0;
  out.instance = 0;
  out.dropped = 0;
  if (base + DEBUG_HEADER.stride <= data.byteLength && recordOpcode(data, base) === DEBUG_HEADER.opcode) {
    getRecord(data, base, DEBUG_HEADER, header);
    let at = base + DEBUG_HEADER.stride;
    const end = Math.min(data.byteLength, at + header.recordBytes);
    while (at < end) {
      const op = recordOpcode(data, at);
      const stride = op === DEBUG_NODE.opcode ? DEBUG_NODE.stride : op === DEBUG_MACHINE.opcode ? DEBUG_MACHINE.stride : op === DEBUG_TRANSITION.opcode ? DEBUG_TRANSITION.stride : op === DEBUG_REQUEST.opcode ? DEBUG_REQUEST.stride : 0;
      if (!stride || at + stride > end) break;
      if (op === DEBUG_NODE.opcode) readAt(out.nodes, nodes++, data, at, DEBUG_NODE);
      else if (op === DEBUG_MACHINE.opcode) readAt(out.machines, machines++, data, at, DEBUG_MACHINE);
      else if (op === DEBUG_TRANSITION.opcode) readAt(out.transitions, transitions++, data, at, DEBUG_TRANSITION);
      else readAt(out.requests, requests++, data, at, DEBUG_REQUEST);
      at += stride;
    }
    out.instance = header.instance;
    out.dropped = header.dropped;
  }
  trim(out.nodes, nodes);
  trim(out.machines, machines);
  trim(out.transitions, transitions);
  trim(out.requests, requests);
  return out;
}

/**
 * @internal Decodes the report at byte `base` of `data` into a new report (for the debugger, which keeps it). An unknown
 * record ends the read (what was read so far is kept); a header with another opcode gives an empty report.
 */
export function readDebugReport(data: DataView, base: number): DebugReport {
  return readDebugReportInto(data, base, newDebugReport());
}

/** @internal Machine `machine`'s record in `report`, or undefined when the walk didn't reach it. */
export function reportMachine(report: DebugReport, machine: number): DebugMachineRecord | undefined {
  const list = report.machines;
  for (let i = 0; i < list.length; i++) if (list[i]!.machine === machine) return list[i];
  return undefined;
}

/** @internal Node `node`'s record in `report`, or undefined when inactive. */
export function reportNode(report: DebugReport, node: number): DebugNodeRecord | undefined {
  const list = report.nodes;
  for (let i = 0; i < list.length; i++) if (list[i]!.node === node) return list[i];
  return undefined;
}
