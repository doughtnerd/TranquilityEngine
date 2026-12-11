// A graph instance's parameter values on the host (ADR 0372, 0549): typed writes by name or index (encoded four words a
// parameter, `parameters.ts`), which are dirty, which were ever written (the rest hold the graph's defaults in the
// core), and the flush into the core: the instance's blackboard row for parameters 0–63, `SET_PARAM` commands after.
import type { CommandWriter } from "../../core/commands";
import type { RecordFields } from "../../core/records";
import type { AnimatorParameterValue } from "../../types";
import { HANDLE_INDEX_MASK } from "../../wasm/wire/core";
import { BLACKBOARD_DIRTY, BLACKBOARD_PARAMS, BLACKBOARD_STRIDE, BLACKBOARD_VALUES, SET_PARAM } from "../../wasm/wire/graph";
import type { GraphMeta } from "./asset";
import { decodeParameter, decodeParameterShared, encodeParameter, PARAM_TYPE_IDS } from "./parameters";
import { warnOnce } from "./warnOnce";

function describe(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return `an array of ${v.length}`;
  if (typeof v === "object") return `a ${(v as object).constructor?.name ?? "object"}`;
  return `${typeof v} ${String(v)}`;
}

/** The `SET_PARAM` values `flush` fills for each parameter past the blackboard (`put` copies them at once). */
const setParamValues: RecordFields<typeof SET_PARAM> = { instance: 0, param: 0, paramType: 0, w0: 0, w1: 0, w2: 0, w3: 0 };

export class ParameterBlock {
  /** Parameter words waiting for the blackboard (4 per parameter) and which are dirty. */
  private readonly values: Uint32Array;
  private readonly dirty: Uint8Array;
  /** Parameters the host has written at least once. */
  private readonly everWritten: Uint8Array;
  private anyDirty = false;

  /** `path`: the graph's, and `who()`: the Animator's node name, for warnings. */
  constructor(
    private readonly meta: Pick<GraphMeta, "params" | "paramTypes" | "compiled">,
    private readonly path: string,
    private readonly who: () => string,
  ) {
    const n = meta.paramTypes.length;
    this.values = new Uint32Array(n * 4);
    this.dirty = new Uint8Array(n);
    this.everWritten = new Uint8Array(n);
  }

  /**
   * Writes parameter `name` (or index), landing at the next flush; false (warned once, by `label`, default `name` as a
   * string) when there's no such parameter or the value doesn't fit its type. Allocates nothing when it lands (scripts
   * and computed parameters write every frame).
   */
  write(name: string | number, value: AnimatorParameterValue | readonly number[], label?: string): boolean {
    const meta = this.meta;
    const index = typeof name === "number" ? (Number.isInteger(name) && name >= 0 && name < meta.paramTypes.length ? name : -1) : (meta.params.get(name) ?? -1);
    if (index < 0) {
      label ??= String(name);
      warnOnce(`param:${this.path}:${label}`, `[myco] ${this.who()}: the graph "${this.path}" has no parameter ${JSON.stringify(label)}; set ignored.`);
      return false;
    }
    const type = meta.paramTypes[index]!;
    if (!encodeParameter(type, value, this.values, index * 4)) {
      warnOnce(`ptype:${this.path}:${index}`, `[myco] ${this.who()}: parameter "${meta.compiled.parameters[index]}" of "${this.path}" is a ${type}; ${describe(value)} doesn't fit, ignored.`);
      return false;
    }
    this.dirty[index] = 1;
    this.everWritten[index] = 1;
    this.anyDirty = true;
    return true;
  }

  /**
   * The values written to parameters `include` accepts (by index), as plain values (`decodeParameter`; `node`
   * parameters are left out). Parameters never written are left out too.
   */
  written(include: (index: number) => boolean): [number, number | boolean | number[]][] {
    const out: [number, number | boolean | number[]][] = [];
    const types = this.meta.paramTypes;
    for (let i = 0; i < types.length; i++) {
      if (!this.everWritten[i] || !include(i)) continue;
      const v = decodeParameter(types[i]!, this.values, i * 4);
      if (v !== null) out.push([i, v]);
    }
    return out;
  }

  /**
   * Calls `visit` with each parameter ever written that `include` accepts, in index order, as `written` lists them but
   * allocating nothing: a vector value is a shared array, valid only during its `visit` call.
   */
  visitWritten(include: (index: number) => boolean, visit: (index: number, value: number | boolean | readonly number[]) => void): void {
    const types = this.meta.paramTypes;
    for (let i = 0; i < types.length; i++) {
      if (!this.everWritten[i] || !include(i)) continue;
      const v = decodeParameterShared(types[i]!, this.values, i * 4);
      if (v !== null) visit(i, v);
    }
  }

  /** Copies dirty parameters into `instance`'s row of the core's `blackboard` (0–63) or `SET_PARAM` commands (64 and up). */
  flush(blackboard: DataView, commands: CommandWriter, instance: number): void {
    if (!this.anyDirty) return;
    this.anyDirty = false;
    const bb = blackboard;
    const row = (instance & HANDLE_INDEX_MASK) * BLACKBOARD_STRIDE;
    let lo = bb.getUint32(row + BLACKBOARD_DIRTY, true), hi = bb.getUint32(row + BLACKBOARD_DIRTY + 4, true);
    const types = this.meta.paramTypes;
    const values = this.values;
    for (let i = 0; i < this.dirty.length; i++) {
      if (!this.dirty[i]) continue;
      this.dirty[i] = 0;
      const w = i * 4;
      if (i < BLACKBOARD_PARAMS) {
        const at = row + BLACKBOARD_VALUES + 16 * i;
        for (let k = 0; k < 4; k++) bb.setUint32(at + 4 * k, values[w + k]!, true);
        if (i < 32) lo |= 1 << i;
        else hi |= 1 << (i - 32);
      } else {
        const put = setParamValues;
        put.instance = instance;
        put.param = i;
        put.paramType = PARAM_TYPE_IDS[types[i]!];
        put.w0 = values[w]!;
        put.w1 = values[w + 1]!;
        put.w2 = values[w + 2]!;
        put.w3 = values[w + 3]!;
        commands.put(SET_PARAM, put);
      }
    }
    bb.setUint32(row + BLACKBOARD_DIRTY, lo >>> 0, true);
    bb.setUint32(row + BLACKBOARD_DIRTY + 4, hi >>> 0, true);
  }
}
