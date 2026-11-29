/**
 * The layout of a compiled `myco.animgraph@1` file (`native/anim/crates/anim-format/src/graph.rs`, the contract): its
 * sections in kind order and each record's words, from the tables the compiler's passes built. Only this module knows
 * the record layouts and section kinds.
 */
import { ByteWriter, encodeStringTable, writeContainer } from "../binaryWriter";
import type { CondRecord } from "./conditions";
import type { TransitionRecord } from "./machines";

const MAGIC = "MYCOAGPH";

/** @internal One `NODES` record, with its inputs and parameter block. */
export interface NodeRecord {
  readonly family: number;
  readonly kind: number;
  readonly inputs: readonly number[];
  readonly words: readonly number[];
  readonly name: number;
}

/** @internal Everything a compiled graph file holds. Row tables are lists of u32 words per record (padding added here). */
export interface GraphTables {
  readonly strings: readonly string[];
  /** `INFO`: the graph's name, its output node and its skeleton. */
  readonly info: { readonly name: number; readonly output: number; readonly skeleton: number };
  /** `PARAMS`, already written (`compileParameters`). */
  readonly params: { readonly count: number; readonly records: Uint8Array };
  readonly nodes: readonly NodeRecord[];
  /** `MACHINES`: node, name, first state, state count, entry, first any-state transition, their count. */
  readonly machines: readonly (readonly number[])[];
  readonly states: readonly (readonly number[])[];
  readonly transitions: readonly TransitionRecord[];
  readonly interrupts: readonly number[];
  readonly programs: readonly (readonly number[])[];
  readonly conditions: readonly CondRecord[];
  readonly slots: readonly (readonly number[])[];
  readonly linked: readonly (readonly number[])[];
  /** `LAYERS`: name, root, mask, mode, weight (f32), weight parameter. */
  readonly layers: readonly { readonly name: number; readonly root: number; readonly mask: number; readonly mode: number; readonly weight: number; readonly weightParameter: number }[];
  readonly choosers: readonly (readonly number[])[];
  readonly chooserRows: readonly (readonly number[])[];
}

/** @internal The file's bytes. */
export function writeGraphFile(t: GraphTables): Uint8Array {
  const nodes = new ByteWriter(), nodeInputs = new ByteWriter(), blocks = new ByteWriter();
  let inputCount = 0, wordCount = 0;
  for (const r of t.nodes) {
    nodes.u8(r.family).u8(0).u16(r.kind).u32s([inputCount, r.inputs.length, wordCount, r.words.length, r.name]);
    nodeInputs.u32s(r.inputs);
    blocks.u32s(r.words);
    inputCount += r.inputs.length;
    wordCount += r.words.length;
  }
  const rows = (list: readonly (readonly number[])[]) => {
    const w = new ByteWriter();
    for (const r of list) w.u32s(r);
    return w.finish();
  };
  const tw = new ByteWriter();
  for (const x of t.transitions) tw.u32(x.target).u32(x.condition).u8(x.when).u8(x.how).u8(x.mode).u8(0).u32(x.whenValue).f32(x.duration).u32(x.shape).u32(x.bridge).u32(x.first).u32(x.count).u32(0);
  const cw = new ByteWriter();
  for (const c of t.conditions) cw.u8(c.code).u8(c.op).u8(c.src).u8(0).u32(c.operand).u32(c.value).u32(0);
  const lw = new ByteWriter();
  for (const l of t.layers) lw.u32(l.name).u32(l.root).u32(l.mask).u32(l.mode).f32(l.weight).u32(l.weightParameter);
  return writeContainer(MAGIC, 1, 0, [
    { kind: 1, count: t.strings.length, data: encodeStringTable(t.strings) },
    { kind: 2, count: 1, data: rows([[t.info.name, t.info.output, t.info.skeleton, 0]]) },
    { kind: 3, count: t.params.count, data: t.params.records },
    { kind: 4, count: t.nodes.length, data: nodes.finish() },
    { kind: 5, count: inputCount, data: nodeInputs.finish() },
    { kind: 6, count: wordCount, data: blocks.finish() },
    { kind: 7, count: t.machines.length, data: rows(t.machines.map((m) => [...m, 0])) },
    { kind: 8, count: t.states.length, data: rows(t.states.map((s) => [...s, 0])) },
    { kind: 9, count: t.transitions.length, data: tw.finish() },
    { kind: 10, count: t.interrupts.length, data: rows([t.interrupts]) },
    { kind: 11, count: t.programs.length, data: rows(t.programs) },
    { kind: 12, count: t.conditions.length, data: cw.finish() },
    { kind: 13, count: t.slots.length, data: rows(t.slots) },
    { kind: 14, count: t.linked.length, data: rows(t.linked) },
    { kind: 15, count: t.layers.length, data: lw.finish() },
    { kind: 16, count: t.choosers.length, data: rows(t.choosers) },
    { kind: 17, count: t.chooserRows.length, data: rows(t.chooserRows) },
  ]);
}
