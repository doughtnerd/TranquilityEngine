/**
 * What every pass of the graph compiler (`graphCompile.ts`, ADR 0372, 0532) writes into: its problems, the string
 * table and the asset bindings. Each pass gets this and only the other tables it reads, passed in.
 */
import { normalizeAssetPath } from "../../scene/assetPath";
import type { GraphParamType } from "../animGraph";
import { NONE, type AssetRefKind } from "../graphNodes";

/** @internal One problem: where in the source model, what, and how bad. */
export interface CompileProblem {
  readonly path: string;
  readonly message: string;
  readonly severity: "error" | "warning";
}

/** @internal A string id the loader binds to an asset handle. */
export interface GraphBinding {
  readonly stringId: number;
  /** The reference as written (`asset:clips/walk.anim.json`). */
  readonly ref: string;
  readonly asset: AssetRefKind;
}

/** @internal Problems, strings and bindings of one compile. */
export class CompileContext {
  readonly problems: CompileProblem[] = [];
  readonly strings: string[] = [];
  private readonly stringIds = new Map<string, number>();
  readonly bindings = new Map<number, GraphBinding>();

  error(path: string, message: string): void {
    this.problems.push({ path, message, severity: "error" });
  }
  warn(path: string, message: string): void {
    this.problems.push({ path, message, severity: "warning" });
  }
  get hasErrors(): boolean {
    return this.problems.some((p) => p.severity === "error");
  }

  /** A string's id in the table, added the first time. */
  intern(s: string): number {
    let id = this.stringIds.get(s);
    if (id === undefined) {
      id = this.strings.length;
      this.strings.push(s);
      this.stringIds.set(s, id);
    }
    return id;
  }
  /** A name's id, or `NONE` for none. */
  optName(s: string | null | undefined): number {
    return s ? this.intern(s) : NONE;
  }
  /** An asset reference's string id (its project path), bound to its kind of asset; `NONE` for an empty reference. */
  assetRef(ref: string, asset: AssetRefKind, path: string): number {
    const key = normalizeAssetPath(ref);
    if (key === "") return NONE;
    const id = this.intern(key);
    const had = this.bindings.get(id);
    if (had && had.asset !== asset) this.error(path, `${JSON.stringify(ref)} is bound as a ${had.asset} elsewhere in this graph; one string can't name two kinds of asset.`);
    else if (!had) this.bindings.set(id, { stringId: id, ref, asset });
    return id;
  }
}

/** @internal The graph's parameters as the passes after them read them: index by name, and each one's type. */
export interface ParameterTable {
  readonly index: ReadonlyMap<string, number>;
  readonly types: readonly GraphParamType[];
}

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const finiteF32 = (v: number): boolean => Number.isFinite(Math.fround(v));
