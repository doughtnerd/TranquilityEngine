/**
 * The graph compiler's condition programs (ADR 0372): each structured condition as one prefix-order tree in the
 * `CONDITION_PROGRAMS` / `CONDITION_NODES` tables (all / any groups up to `GRAPH_LIMITS.conditionDepth` deep),
 * type-checked against the parameters: float and int parameters compare numbers, bool parameters `==`/`!=` a boolean;
 * vectors, quaternions and nodes don't compare.
 */
import { CMP_OPS, GRAPH_LIMITS, STATE_OPERANDS, type Condition } from "../animGraph";
import { f32Bits } from "../binaryWriter";
import { finiteF32, isNum, type CompileContext, type ParameterTable } from "./context";

/** @internal One `CONDITION_NODES` record, with its source path (what the debugger names, T52). */
export interface CondRecord {
  readonly code: number;
  readonly op: number;
  readonly src: number;
  readonly operand: number;
  readonly value: number;
  readonly path: string;
}

/** @internal The condition tables of one compile. */
export class ConditionPrograms {
  /** `CONDITION_PROGRAMS`: each program's first node and node count. */
  readonly programs: [number, number][] = [];
  /** `CONDITION_NODES`, every program's in order. */
  readonly nodes: CondRecord[] = [];

  constructor(private readonly ctx: CompileContext, private readonly params: ParameterTable) {}

  /** A condition program's index, or null (with problems) when the condition is invalid. */
  program(c: Condition, at: string): number | null {
    const nodes: CondRecord[] = [];
    if (!this.cond(c, at, 1, nodes)) return null;
    if (nodes.length > GRAPH_LIMITS.conditionTerms) {
      this.ctx.error(at, `a condition has at most ${GRAPH_LIMITS.conditionTerms} terms.`);
      return null;
    }
    this.programs.push([this.nodes.length, nodes.length]);
    this.nodes.push(...nodes);
    return this.programs.length - 1;
  }

  private cond(c: Condition, at: string, depth: number, out: CondRecord[]): boolean {
    const ctx = this.ctx;
    const fail = (path: string, message: string): false => (ctx.error(path, message), false);
    if (typeof c !== "object" || c === null) return fail(at, "a condition must be an object.");
    if ("all" in c || "any" in c) {
      const group = "all" in c ? "all" : "any";
      const items = (c as Record<string, readonly Condition[]>)[group];
      if (depth > GRAPH_LIMITS.conditionDepth) return fail(at, `conditions nest at most ${GRAPH_LIMITS.conditionDepth} deep.`);
      if (!Array.isArray(items) || items.length === 0) return fail(`${at}.${group}`, `an "${group}" group needs at least one condition.`);
      out.push({ code: group === "all" ? 0 : 1, op: 0, src: 0, operand: items.length, value: 0, path: at });
      return items.every((x, i) => this.cond(x, `${at}.${group}[${i}]`, depth + 1, out));
    }
    if (depth > GRAPH_LIMITS.conditionDepth) return fail(at, `conditions nest at most ${GRAPH_LIMITS.conditionDepth} deep.`);
    const op = CMP_OPS.indexOf((c as { op: (typeof CMP_OPS)[number] }).op);
    if (op < 0) return fail(`${at}.op`, `${JSON.stringify((c as { op: unknown }).op)} isn't one of ${CMP_OPS.join(" ")}.`);
    const floatValue = (v: unknown): number | null => (isNum(v) && finiteF32(v) ? f32Bits(v) : (ctx.error(`${at}.value`, "must be a finite number."), null));
    if ("request" in c) {
      if (!c.request) return fail(`${at}.request`, "a request needs a name.");
      if (op > 1) return fail(`${at}.op`, "a request compares with == or != only.");
      if (typeof c.value !== "boolean") return fail(`${at}.value`, "a request's value is true or false.");
      out.push({ code: 2, op, src: 5, operand: ctx.intern(c.request), value: c.value ? 1 : 0, path: at });
      return true;
    }
    if ("param" in c) {
      const p = this.params.index.get(c.param);
      if (p === undefined) return fail(`${at}.param`, `"${c.param}" isn't a parameter of this graph.`);
      const type = this.params.types[p];
      if (type === "bool") {
        if (op > 1) return fail(`${at}.op`, "a bool parameter compares with == or != only.");
        if (typeof c.value !== "boolean") return fail(`${at}.value`, `"${c.param}" is a bool parameter; compare it with true or false.`);
        out.push({ code: 2, op, src: 0, operand: p, value: c.value ? 1 : 0, path: at });
        return true;
      }
      if (type === "int") {
        if (!Number.isInteger(c.value) || Math.abs(c.value as number) > 0x7fffffff) return fail(`${at}.value`, `"${c.param}" is an int parameter; compare it with a whole number.`);
        out.push({ code: 2, op, src: 0, operand: p, value: (c.value as number) >>> 0, path: at });
        return true;
      }
      if (type !== "float") return fail(`${at}.param`, `"${c.param}" is a ${type} parameter, which isn't comparable.`);
      if (typeof c.value !== "number") return fail(`${at}.value`, `"${c.param}" is a float parameter; compare it with a number.`);
      const v = floatValue(c.value);
      if (v === null) return false;
      out.push({ code: 2, op, src: 0, operand: p, value: v, path: at });
      return true;
    }
    if ("operand" in c) {
      const src = STATE_OPERANDS.indexOf(c.operand);
      if (src < 0) return fail(`${at}.operand`, `must be one of ${STATE_OPERANDS.join(", ")}.`);
      const v = floatValue(c.value);
      if (v === null) return false;
      out.push({ code: 2, op, src: src + 1, operand: 0, value: v, path: at });
      return true;
    }
    if ("curve" in c) {
      if (!c.curve) return fail(`${at}.curve`, "a curve needs a name.");
      const v = floatValue(c.value);
      if (v === null) return false;
      out.push({ code: 2, op, src: 4, operand: ctx.intern(c.curve), value: v, path: at });
      return true;
    }
    return fail(at, "a condition is all, any, or a comparison of a param, operand, curve or request.");
  }
}
