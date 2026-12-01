/**
 * The graph compiler's node lowering (ADR 0372): one node's parameter block, packed by its catalogue entry
 * (`graphNodes/`) through the catalogue's `NodePacker`: full length, defaults explicit, `NONE` for absent words, values
 * checked against the entry's schema (clamped with a warning, defaulted with an error). Parameter, asset, bone, IK
 * target, ray, layer and tag references resolve against what the pass is given.
 */
import type { GraphNode, NodeParamValue } from "../animGraph";
import { f32Bits } from "../binaryWriter";
import { NONE, type NodeKindSchema, type NodePacker, type NodeParamSchema } from "../graphNodes";
import { HUMANOID_ROLES } from "../humanoidRoles";
import { finiteF32, isNum, type CompileContext, type ParameterTable } from "./context";

/** IK target slots per instance (`rig::view::MAX_TARGETS`) and ray rows (`MAX_RAYS`). */
const MAX_TARGETS = 16, MAX_RAYS = 8;
/** One word's whole-number range: a schema `int` without a bound is held in it rather than wrapping past 2^32. */
const I32_MIN = -0x80000000, I32_MAX = 0x7fffffff;
/** `rig::ROLE`. */
const ROLE = 0x80000000;

/** @internal The per-instance rig slots the graph's nodes take: IK target names (slot index order) and ray rows. */
export interface RigSlots {
  readonly ikTargets: string[];
  rays: number;
}

/** @internal What node lowering reads besides the node. */
export interface PackEnvironment {
  readonly params: ParameterTable;
  /** The compiled layers' names, in layer index order (a dropped layer isn't one). */
  readonly layers: readonly string[];
  readonly rig: RigSlots;
  /** The skeleton's bone names (bone references by name; Humanoid role names work without it). */
  readonly bones?: readonly string[];
  /** A pose database's tag names (`database` null: a `matchTags` node's). */
  readonly poseDatabaseTags?: (database: string | null) => readonly string[] | undefined;
}

/** @internal A node's parameter block; unknown parameters warn, and a block the catalogue can't pack is empty (with an error). */
export function packNode(ctx: CompileContext, env: PackEnvironment, n: GraphNode, schema: NodeKindSchema, at: string, inputCount: number): number[] {
  const known = new Set(schema.params.map((p) => p.name));
  for (const k of Object.keys(n.params)) if (!known.has(k)) ctx.warn(`${at}.params.${k}`, `a ${n.kind} node has no parameter "${k}"; ignored.`);
  const packer = new Packer(ctx, env, n, schema, at, inputCount);
  try {
    schema.pack(packer);
  } catch (e) {
    ctx.error(at, `the ${n.kind} node couldn't be packed (${e instanceof Error ? e.message : String(e)}); its block is empty.`);
    return [];
  }
  return packer.words;
}

/** Packs one node's parameters (the catalogue's `NodePacker`). */
class Packer implements NodePacker {
  readonly words: number[] = [];
  constructor(
    private readonly c: CompileContext,
    private readonly env: PackEnvironment,
    private readonly n: GraphNode,
    private readonly schema: NodeKindSchema,
    private readonly at: string,
    readonly inputCount: number,
  ) {}

  private s(name: string): NodeParamSchema {
    const s = this.schema.params.find((p) => p.name === name);
    if (!s) throw new Error(`the catalogue reads undeclared parameter "${name}"`);
    return s;
  }
  private raw(name: string): NodeParamValue | undefined {
    this.s(name);
    return this.n.params[name];
  }
  private path(name?: string): string {
    return name ? `${this.at}.params.${name}` : this.at;
  }
  problem(message: string, param?: string, warning = false): void {
    if (warning) this.c.warn(this.path(param), message);
    else this.c.error(this.path(param), message);
  }

  push(...words: number[]): void {
    for (const w of words) this.words.push(w >>> 0);
  }
  f32(v: number): void {
    this.words.push(f32Bits(v));
  }
  has(name: string): boolean {
    return this.raw(name) !== undefined;
  }
  value(name: string): NodeParamValue | undefined {
    return this.raw(name);
  }

  /** `v` in the parameter's range; a whole-number one is also held in one word's i32 range where the schema gives no bound. */
  private clamp(s: NodeParamSchema, v: number, what = "value", whole = false): number {
    const lo = s.min ?? (whole ? I32_MIN : -Infinity), hi = s.max ?? (whole ? I32_MAX : Infinity);
    if (v < lo || v > hi) {
      const c = Math.min(hi, Math.max(lo, v));
      const show = (b: number) => (b === Infinity ? "∞" : b === -Infinity ? "-∞" : String(b));
      this.problem(`${what} ${v} is outside ${show(lo)}..${show(hi)}; using ${c}.`, s.name, true);
      return c;
    }
    return v;
  }

  num(name: string): number {
    const s = this.s(name);
    const v = this.n.params[name];
    const def = typeof s.default === "number" ? s.default : 0;
    if (v === undefined) return def;
    if (!isNum(v) || !finiteF32(v)) return this.problem(`must be a finite number; using ${def}.`, name), def;
    return this.clamp(s, v);
  }
  int(name: string): number | null {
    const s = this.s(name);
    const v = this.n.params[name];
    const def = typeof s.default === "number" ? s.default : null;
    if (v === undefined) return def;
    if (!Number.isInteger(v)) return this.problem(`must be a whole number; using ${def ?? "none"}.`, name), def;
    return this.clamp(s, v as number, "value", true);
  }
  bool(name: string): boolean {
    const s = this.s(name);
    const v = this.n.params[name];
    const def = s.default === true;
    if (v === undefined) return def;
    if (typeof v !== "boolean") return this.problem(`must be true or false; using ${def}.`, name), def;
    return v;
  }
  choice(name: string): number {
    const s = this.s(name);
    const choices = s.choices ?? [];
    let v = this.n.params[name];
    if (v === undefined) return Math.max(0, choices.indexOf(String(s.default)));
    // A boolean for a loop-style choice: true → "loop", false → "once".
    if (typeof v === "boolean" && choices.includes("loop") && choices.includes("once")) v = v ? "loop" : "once";
    const i = typeof v === "string" ? choices.indexOf(v) : -1;
    if (i < 0) {
      const def = Math.max(0, choices.indexOf(String(s.default)));
      this.problem(`${JSON.stringify(v)} isn't one of ${choices.join(", ")}; using "${choices[def]}".`, name);
      return def;
    }
    return i;
  }
  vec(name: string): number[] {
    const s = this.s(name);
    const width = s.kind === "vec2" ? 2 : s.kind === "vec3" ? 3 : 4;
    const def = Array.isArray(s.default) ? (s.default as number[]) : new Array<number>(width).fill(0);
    const v = this.n.params[name];
    if (v === undefined) return def;
    if (!Array.isArray(v) || v.length !== width || !v.every((x) => isNum(x) && finiteF32(x))) return this.problem(`must be ${width} finite numbers; using ${JSON.stringify(def)}.`, name), def;
    return v as number[];
  }
  animated(name: string): [number, number] {
    const s = this.s(name);
    const v = this.n.params[name];
    if (typeof v === "string") return [typeof s.default === "number" ? s.default : 0, this.paramRef(s, v)];
    return [this.num(name), NONE];
  }
  private paramRef(s: NodeParamSchema, v: string, what = ""): number {
    if (v === "") return NONE;
    const params = this.env.params;
    const i = params.index.get(v);
    if (i === undefined) return this.problem(`${what}"${v}" isn't a parameter of this graph; none.`, s.name), NONE;
    const types = s.parameterTypes ?? [];
    if (types.length && !types.includes(params.types[i])) return this.problem(`${what}"${v}" is a ${params.types[i]} parameter; this takes ${types.join(" or ")}. None.`, s.name), NONE;
    return i;
  }
  parameter(name: string): number {
    const s = this.s(name);
    const v = this.n.params[name];
    if (v === undefined) return NONE;
    if (typeof v !== "string") return this.problem("must name a graph parameter; none.", name), NONE;
    return this.paramRef(s, v);
  }
  asset(name: string): number {
    const s = this.s(name);
    const v = this.n.params[name];
    if (v === undefined || v === "") return NONE;
    if (typeof v !== "string") return this.problem("must be an asset reference; none.", name), NONE;
    return this.c.assetRef(v, s.asset!, this.path(name));
  }
  name(name: string): number {
    const v = this.raw(name);
    if (v === undefined || v === "") return NONE;
    if (typeof v !== "string") return this.problem("must be a name; none.", name), NONE;
    return this.c.intern(v);
  }
  texts(name: string): string[] {
    const v = this.raw(name);
    return Array.isArray(v) ? v.map(String) : [];
  }
  layerIndex(name: string): number {
    const v = this.raw(name);
    if (v === undefined || v === "") return NONE;
    const i = typeof v === "string" ? this.env.layers.indexOf(v) : -1;
    if (i < 0) return this.problem(`${JSON.stringify(v)} isn't a layer of this graph; none.`, name), NONE;
    return i;
  }
  boneByName(name: string, param?: string): number {
    const role = HUMANOID_ROLES.indexOf(name);
    if (role >= 0) return (ROLE | role) >>> 0;
    const bone = this.env.bones?.indexOf(name) ?? -1;
    if (bone >= 0) return bone;
    this.problem(`"${name}" isn't a Humanoid role${this.env.bones ? " or a bone of the skeleton" : " (bone names need the skeleton)"}; none.`, param);
    return NONE;
  }
  private boneValue(v: unknown, param: string): number {
    if (typeof v === "number") {
      if (Number.isInteger(v) && v >= 0 && v < 0xffff) return v;
      return this.problem(`${v} isn't a bone index; none.`, param), NONE;
    }
    if (typeof v === "string" && v !== "") return this.boneByName(v, param);
    return NONE;
  }
  bone(name: string): number {
    const v = this.raw(name);
    if (v === undefined) return NONE;
    if (typeof v !== "number" && typeof v !== "string") return this.problem("must be a bone index or name; none.", name), NONE;
    return this.boneValue(v, name);
  }
  private targetValue(v: string, param: string): number {
    if (v === "") return NONE;
    const targets = this.env.rig.ikTargets;
    let i = targets.indexOf(v);
    if (i < 0) {
      if (targets.length >= MAX_TARGETS) return this.problem(`an instance has ${MAX_TARGETS} IK target slots; "${v}" gets none.`, param), NONE;
      i = targets.push(v) - 1;
    }
    return i;
  }
  target(name: string): number {
    const v = this.raw(name);
    if (v === undefined) return NONE;
    if (typeof v !== "string") return this.problem("must name an IK target; none.", name), NONE;
    return this.targetValue(v, name);
  }
  rays(n: number): number {
    const rig = this.env.rig;
    const first = rig.rays;
    if (first + n > MAX_RAYS) {
      this.problem(`the grounders need ${first + n} ray rows; an instance has ${MAX_RAYS}.`);
      return Math.max(0, MAX_RAYS - n);
    }
    rig.rays += n;
    return first;
  }
  list(name: string): number[] {
    const s = this.s(name);
    let v = this.n.params[name];
    if (v === undefined) return [];
    if (!Array.isArray(v)) return this.problem("must be a list; none.", name), [];
    if (s.maxItems !== undefined && v.length > s.maxItems) {
      this.problem(`has ${v.length} entries, at most ${s.maxItems}; the rest are dropped.`, name);
      v = v.slice(0, s.maxItems) as typeof v;
    }
    const items = v as readonly (number | string)[];
    switch (s.kind) {
      case "floatList":
        return items.map((x, i) => (isNum(x) && finiteF32(x) ? f32Bits(this.clamp(s, x, `entry ${i}`)) : (this.problem(`entry ${i} must be a finite number; using 0.`, name), 0)));
      case "intList":
        return items.map((x, i) => {
          if (typeof x === "string" && name.endsWith("Tags")) return this.tag(x, i, name);
          if (!Number.isInteger(x)) return this.problem(`entry ${i} must be a whole number; using 0.`, name), 0;
          return this.clamp(s, x as number, `entry ${i}`, true) >>> 0;
        });
      case "boneList":
        return items.map((x) => this.boneValue(x, name));
      case "targetList":
        return items.map((x) => this.targetValue(String(x), name));
      case "parameterList":
        return items.map((x, i) => (typeof x === "string" ? this.paramRef(s, x, `entry ${i}: `) : (this.problem(`entry ${i} must name a parameter; none.`, name), NONE)));
      case "nameList":
        return items.map((x) => (x === "" ? NONE : this.c.intern(String(x))));
      default:
        throw new Error(`"${name}" isn't a list parameter`);
    }
  }
  private tag(t: string, i: number, param: string): number {
    const db = this.schema.params.some((p) => p.name === "database") && typeof this.n.params.database === "string" ? (this.n.params.database as string) : null;
    const tags = this.env.poseDatabaseTags?.(db);
    const k = tags?.indexOf(t) ?? -1;
    if (k < 0) return this.problem(`entry ${i}: tag "${t}" ${tags ? "isn't one of the database's tags" : "needs the database's tag names"}; dropped.`, param), NONE;
    // A database holds more tags than a node's masks have bits: a tag past them can't filter.
    const max = this.s(param).max;
    if (max !== undefined && k > max) return this.problem(`entry ${i}: tag "${t}" is the database's tag ${k}; this node filters on tags 0..${max} only; dropped.`, param), NONE;
    return k;
  }
}
