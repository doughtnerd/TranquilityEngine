/**
 * The engine's lenient JSON reading (ADR 0306, 0469, 0486): a bad value falls back to its default with one problem line
 * under `where`, a value out of range is clamped with one problem line, and nothing throws. Every lenient data format
 * reads with it: audio (effects, attenuation, playlists, samples, the project and its settings, encoding, occlusion,
 * the legacy migrators), animation, and localisation (languages, string tables, translations, subtitle settings, the
 * build's strings). It sits in `core/` because those folders may not import one another.
 *
 * Pure; no plugin, no DOM. Internal: not public API.
 */
import { parseCurve, type Curve } from "./curve";
import { NUMBERED, uniqueName } from "./uniqueName";

export type JsonRecord = Record<string, unknown>;

export const isRecord = (v: unknown): v is JsonRecord => typeof v === "object" && v !== null && !Array.isArray(v);
export const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** How a number reads (`LenientReader.num`, `int`, `optNum`). */
export interface NumberOptions {
  /**
   * A whole number: clamped first, then a fraction is rounded with a problem. `"quietly"` rounds without one: only the
   * legacy migrators, whose formats (ADR 0158, 0166) took a fraction as a whole number silently.
   */
  whole?: boolean | "quietly";
  /** Word a non-number's problem with the range: `must be a number from 0 to 5` (default `must be a number`). */
  ranged?: boolean;
  /** A unit for that wording: `must be a number of milliseconds from 0 to 5`. */
  unit?: string;
}

/** How a pair reports a clamped end: per end (the default) or once for the pair. */
export interface PairOptions {
  clamps?: "ends" | "pair";
}

/** A bound or clamped value as a problem shows it: whole numbers as they are, others to 6 significant digits (`MAX_DB` reads 6.0206). */
const shown = (x: number): number => (Number.isInteger(x) || !Number.isFinite(x) ? x : Number(x.toPrecision(6)));

/** Reads values into a shared problem list. */
export class LenientReader {
  constructor(readonly problems: string[]) {}

  problem(where: string, message: string): void {
    this.problems.push(`${where}: ${message}`);
  }

  /**
   * A finite number in `min..max` (clamped with a problem); absent gives `fallback` silently; anything else gives
   * `fallback` with `must be a number; using <fallback>.` (`opts` words that, and `whole` makes it a whole number).
   */
  num(raw: unknown, where: string, fallback: number, min = -Infinity, max = Infinity, opts: NumberOptions = {}): number {
    if (raw === undefined) return fallback;
    return this.readNumber(raw, where, min, max, opts, `using ${fallback}`) ?? fallback;
  }

  /** A whole number in `min..max`: `num` with `whole` (clamped first, then a fraction is rounded with a problem). */
  int(raw: unknown, where: string, fallback: number, min = -Infinity, max = Infinity, opts: NumberOptions = {}): number {
    return this.num(raw, where, fallback, min, max, { ...opts, whole: opts.whole || true });
  }

  /**
   * An optional number in `min..max`, read as `num` reads one: absent stays absent; anything not a finite number is
   * absent with a problem ending in `opts.ifBad` (default `dropped`; null ends it after the wording).
   */
  optNum(raw: unknown, where: string, min = -Infinity, max = Infinity, opts: NumberOptions & { ifBad?: "dropped" | "ignored" | null } = {}): number | undefined {
    if (raw === undefined) return undefined;
    return this.readNumber(raw, where, min, max, opts, opts.ifBad === undefined ? "dropped" : opts.ifBad);
  }

  /**
   * The one number rule (ADR 0469): a non-number is undefined with `must be <wording>[; <bad>].`; out of `min..max` is
   * clamped with `<raw> is outside <min>..<max>; using <c>.`; then, for a whole number, a fraction is rounded with
   * `must be a whole number; using <r>.`; -0 reads as 0.
   */
  private readNumber(raw: unknown, where: string, min: number, max: number, opts: NumberOptions, bad: string | null): number | undefined {
    if (!isFiniteNumber(raw)) {
      const what = `${opts.whole ? "a whole number" : "a number"}${opts.unit ? ` of ${opts.unit}` : ""}${opts.ranged ? ` from ${shown(min)} to ${shown(max)}` : ""}`;
      this.problem(where, `must be ${what}${bad === null ? "" : `; ${bad}`}.`);
      return undefined;
    }
    let n = raw + 0; // `+ 0` turns -0 into 0, so a value the writer leaves out as "0" reads back the same.
    if (n < min || n > max) {
      n = Math.min(max, Math.max(min, n)) + 0;
      this.problem(where, `${raw} is outside ${shown(min)}..${shown(max)}; using ${shown(n)}.`);
    }
    if (opts.whole && !Number.isInteger(n)) {
      n = Math.min(max, Math.max(min, Math.round(n))) + 0;
      if (opts.whole !== "quietly") this.problem(where, `must be a whole number; using ${n}.`);
    }
    return n;
  }

  bool(raw: unknown, where: string, fallback: boolean): boolean {
    if (raw === undefined) return fallback;
    if (typeof raw !== "boolean") {
      this.problem(where, `must be true or false; using ${fallback}.`);
      return fallback;
    }
    return raw;
  }

  str(raw: unknown, where: string, fallback: string): string {
    if (raw === undefined) return fallback;
    if (typeof raw !== "string") {
      this.problem(where, `must be a string; using "${fallback}".`);
      return fallback;
    }
    return raw;
  }

  /** A string or null (absent gives `fallback`). */
  strOrNull(raw: unknown, where: string, fallback: string | null): string | null {
    if (raw === undefined) return fallback;
    if (raw === null) return null;
    if (typeof raw !== "string") {
      this.problem(where, `must be a string or null; using ${JSON.stringify(fallback)}.`);
      return fallback;
    }
    return raw;
  }

  /** An optional string: absent stays absent; a non-string is dropped with a problem. */
  optStr(raw: unknown, where: string): string | undefined {
    if (raw === undefined) return undefined;
    if (typeof raw !== "string") {
      this.problem(where, "must be a string; dropped.");
      return undefined;
    }
    return raw;
  }

  pick<T extends string>(raw: unknown, where: string, options: readonly T[], fallback: T): T {
    if (raw === undefined) return fallback;
    if (typeof raw === "string" && (options as readonly string[]).includes(raw)) return raw as T;
    this.problem(where, `must be one of ${options.join(", ")}; using "${fallback}".`);
    return fallback;
  }

  /**
   * `[lo, hi]` finite numbers, each read as `num` reads one in `min..max` (clamped per element with a problem), with
   * lo <= hi (swapped with a problem); absent gives `fallback`, and so does a value that isn't two numbers, with a
   * problem (with no fallback, the pair is absent: `dropped`). `clamps: "pair"` reports clamping once for the pair
   * (`clamped to <min>..<max>.`), the legacy migrators' wording.
   */
  pair(raw: unknown, where: string, fallback: [number, number], min?: number, max?: number, opts?: PairOptions): [number, number];
  pair(raw: unknown, where: string, fallback: [number, number] | undefined, min?: number, max?: number, opts?: PairOptions): [number, number] | undefined;
  pair(raw: unknown, where: string, fallback: [number, number] | undefined, min = -Infinity, max = Infinity, opts: PairOptions = {}): [number, number] | undefined {
    const back = (): [number, number] | undefined => fallback && [fallback[0], fallback[1]];
    if (raw === undefined) return back();
    if (!Array.isArray(raw) || raw.length !== 2 || !isFiniteNumber(raw[0]) || !isFiniteNumber(raw[1])) {
      this.problem(where, `must be [low, high] numbers; ${fallback ? `using [${fallback.join(", ")}]` : "dropped"}.`);
      return back();
    }
    const ends = opts.clamps === "pair" ? new LenientReader([]) : this;
    let lo = ends.num(raw[0], `${where}[0]`, 0, min, max);
    let hi = ends.num(raw[1], `${where}[1]`, 0, min, max);
    if (ends !== this && ends.problems.length > 0) this.problem(where, `clamped to ${shown(min)}..${shown(max)}.`);
    if (lo > hi) {
      this.problem(where, "low was above high; swapped.");
      [lo, hi] = [hi, lo];
    }
    return [lo, hi];
  }

  /** A list, or `[]` with a problem when it isn't one (absent: `[]`). */
  list(raw: unknown, where: string): unknown[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      this.problem(where, "must be a list; ignored.");
      return [];
    }
    return raw;
  }

  /** An object, or null with a problem when it isn't one (absent: null). */
  record(raw: unknown, where: string): JsonRecord | null {
    if (raw === undefined || raw === null) return null;
    if (!isRecord(raw)) {
      this.problem(where, "must be an object; ignored.");
      return null;
    }
    return raw;
  }

  /** A list of strings, at most `limit`; a non-string entry is dropped with a problem, and so is each past the limit. */
  strings(raw: unknown, where: string, limit = Infinity): string[] {
    const out: string[] = [];
    this.list(raw, where).forEach((v, i) => {
      if (typeof v !== "string") return void this.problem(`${where}[${i}]`, "must be a string; dropped.");
      if (out.length >= limit) return void this.problem(`${where}[${i}]`, `at most ${limit}; dropped.`);
      out.push(v);
    });
    return out;
  }

  /**
   * An engine curve (`parseCurve`) of at most `maxKeys` keys (more are dropped with a problem); null when it isn't a
   * list (with `parseCurve`'s problem) or, silently, when it has fewer than `minKeys` keys (the caller says what that
   * means for its entry). Audio formats read through `audioCurve`, which caps at the core's `CURVE_KEY_LIMIT`.
   */
  curve(raw: unknown, where: string, opts: { minKeys?: number; maxKeys?: number } = {}): Curve | null {
    const keys = parseCurve(raw, where, this.problems);
    if (!keys || keys.length < (opts.minKeys ?? 0)) return null;
    const max = opts.maxKeys ?? Infinity;
    if (keys.length > max) {
      this.problem(where, `at most ${max} keys; the rest are dropped.`);
      keys.length = max;
    }
    return keys;
  }
}

/**
 * Hands out ids unique within one scope: `take(raw, where, prefix)` keeps a valid unused id and otherwise makes a fresh
 * one (`prefix1`, `prefix2`, …) with a problem.
 */
export class IdScope {
  private readonly used = new Set<string>();
  constructor(private readonly r: LenientReader) {}

  has(id: string): boolean {
    return this.used.has(id);
  }

  fresh(prefix: string): string {
    const id = uniqueName(prefix, this.used, NUMBERED);
    this.used.add(id);
    return id;
  }

  take(raw: unknown, where: string, prefix: string): string {
    if (typeof raw === "string" && raw !== "" && !this.used.has(raw)) {
      this.used.add(raw);
      return raw;
    }
    const id = this.fresh(prefix);
    if (raw === undefined) this.r.problem(where, `has no id; using "${id}".`);
    else if (typeof raw === "string" && raw !== "") this.r.problem(where, `id "${raw}" is used twice; using "${id}".`);
    else this.r.problem(where, `id must be a non-empty string; using "${id}".`);
    return id;
  }
}
