/**
 * The graph compiler's parameter pass (ADR 0372): the `PARAMS` records in the source's order, with the replicate /
 * predicted / computed flags and the defaults, and the table later passes read parameters from.
 */
import { GRAPH_LIMITS, GRAPH_PARAM_TYPES, type GraphParameter, type GraphParamType } from "../animGraph";
import { ByteWriter, f32Bits } from "../binaryWriter";
import { NONE } from "../graphNodes";
import { finiteF32, isNum, type CompileContext, type ParameterTable } from "./context";

/** Parameter flags (`PARAM_REPLICATE`, `PARAM_PREDICTED`, `PARAM_COMPUTED`). */
const PARAM_REPLICATE = 1, PARAM_PREDICTED = 2, PARAM_COMPUTED = 4;

/** @internal The parameters' records, their names in index order, and the table. Bad ones are dropped or defaulted, with a problem. */
export function compileParameters(ctx: CompileContext, parameters: readonly GraphParameter[]): { readonly table: ParameterTable; readonly names: string[]; readonly records: Uint8Array } {
  const index = new Map<string, number>();
  const types: GraphParamType[] = [];
  const names: string[] = [];
  const records = new ByteWriter();
  parameters.forEach((p, i) => {
    const at = `parameters[${i}]`;
    if (names.length >= GRAPH_LIMITS.parameters) return ctx.error(at, `a graph has at most ${GRAPH_LIMITS.parameters} parameters; dropped.`);
    if (!p.name || index.has(p.name)) return ctx.error(`${at}.name`, p.name ? `parameter "${p.name}" is defined twice; dropped.` : "a parameter needs a name; dropped.");
    const type = (GRAPH_PARAM_TYPES as readonly string[]).includes(p.type) ? p.type : (ctx.error(`${at}.type`, `${JSON.stringify(p.type)} isn't a parameter type; using "float".`), "float");
    const name = ctx.intern(p.name);
    const words = defaultWords(ctx, type, p.default, `${at}.default`);
    index.set(p.name, names.length);
    types.push(type);
    names.push(p.name);
    records.u32(name).u8(GRAPH_PARAM_TYPES.indexOf(type)).u8((p.replicate ? PARAM_REPLICATE : 0) | (p.predicted ? PARAM_PREDICTED : 0) | (p.computed ? PARAM_COMPUTED : 0)).u16(0).u32s(words);
  });
  return { table: { index, types }, names, records: records.finish() };
}

/** A parameter's default as its record's four value words. */
function defaultWords(ctx: CompileContext, type: GraphParamType, v: unknown, at: string): number[] {
  const width = type === "vec2" ? 2 : type === "vec3" ? 3 : type === "quat" ? 4 : 1;
  const zero = type === "quat" ? [0, 0, 0, 1] : [0, 0, 0, 0].slice(0, width);
  const pad = (w: number[]) => [...w, 0, 0, 0, 0].slice(0, 4);
  switch (type) {
    case "float":
      if (v === undefined || v === null) return pad([0]);
      if (isNum(v) && finiteF32(v)) return pad([f32Bits(v)]);
      ctx.error(at, "must be a finite float; using 0.");
      return pad([0]);
    case "int":
      if (v === undefined || v === null) return pad([0]);
      if (Number.isInteger(v) && Math.abs(v as number) <= 0x7fffffff) return pad([(v as number) >>> 0]);
      ctx.error(at, "must be a whole number in the i32 range; using 0.");
      return pad([0]);
    case "bool":
      if (v === undefined || v === null || typeof v === "boolean") return pad([v ? 1 : 0]);
      ctx.error(at, "must be true or false; using false.");
      return pad([0]);
    case "node":
      if (v === undefined || v === null || v === "") return pad([NONE]);
      if (typeof v === "string") return pad([ctx.intern(v)]);
      ctx.error(at, "must be a node path or null; using none.");
      return pad([NONE]);
    default:
      if (v === undefined || v === null) return pad(zero.map(f32Bits));
      if (Array.isArray(v) && v.length === width && v.every((x) => isNum(x) && finiteF32(x))) return pad(v.map(f32Bits));
      ctx.error(at, `must be ${width} finite numbers; using ${JSON.stringify(zero)}.`);
      return pad(zero.map(f32Bits));
  }
}
