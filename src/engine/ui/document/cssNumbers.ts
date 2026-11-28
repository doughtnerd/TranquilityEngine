/**
 * Numbers, lengths, angles and ratios in UI stylesheet text (ADR 0473), read one way for every property, attribute and
 * media query, as CSS Values and Units 4 reads them:
 *
 * - a number has an optional sign, an integer and/or a fraction, and an optional exponent (`-1.5`, `+.5`, `1e2`, `2E-1`);
 * - a dimension is a number directly followed by its unit, matched ASCII case-insensitively (`10px`, `10PX`, `1e2px`);
 * - a length needs a unit, except 0; an angle needs a unit, except 0;
 * - a ratio is `a / b` or one number, neither negative.
 *
 * The engine's own conveniences are options the caller names: `bareOk` reads a bare number as UI pixels (component
 * fields hold UI pixels, so attributes and the fields' own declarations take `width="100"`), and `bareDegrees` reads a
 * bare number as degrees (`rotate="45"`). Pure: a value that isn't one comes back undefined.
 */

/** A CSS `<number>` token, as regular-expression source (no anchors, no groups that capture). */
export const NUMBER = "[+-]?(?:\\d*\\.\\d+|\\d+)(?:[eE][+-]?\\d+)?";

const NUMBER_ONLY = new RegExp(`^${NUMBER}$`);
const DIMENSION = new RegExp(`^(${NUMBER})(%|[a-zA-Z]+)?$`);

/** A number as written (`1.5`, `+2`, `1e3`), or undefined. */
export function parseNumber(raw: string): number | undefined {
  const s = raw.trim();
  return NUMBER_ONLY.test(s) ? Number(s) : undefined;
}

/** A number and its unit, lowercased (`""` when bare, `"%"` for a percentage), or undefined. */
export function parseDimension(raw: string): { readonly value: number; readonly unit: string } | undefined {
  const m = DIMENSION.exec(raw.trim());
  return m ? { value: Number(m[1]), unit: (m[2] ?? "").toLowerCase() } : undefined;
}

/** A percentage's number (`40%` is 40), or undefined. */
export function parsePercent(raw: string): number | undefined {
  const d = parseDimension(raw);
  return d?.unit === "%" ? d.value : undefined;
}

export interface PxOptions {
  /** A bare number is UI pixels (the engine's fields), not only 0. */
  readonly bareOk?: boolean;
  /** Pixels per `em` and `rem`, which are then read (a media query's 16); without it they aren't lengths here. */
  readonly em?: number;
}

/** A length in UI pixels: `px` (any case), a bare 0 (any bare number with `bareOk`), `em`/`rem` when `em` is given. */
export function parsePx(raw: string, opts: PxOptions = {}): number | undefined {
  const d = parseDimension(raw);
  if (!d) return undefined;
  if (d.unit === "px") return d.value;
  if (d.unit === "") return d.value === 0 || opts.bareOk ? d.value : undefined;
  if ((d.unit === "em" || d.unit === "rem") && opts.em !== undefined) return d.value * opts.em;
  return undefined;
}

export interface AngleOptions {
  /** A bare number is degrees (`rotate="45"`), not only 0. */
  readonly bareDegrees?: boolean;
}

const DEGREES_PER: Readonly<Record<string, number>> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

/** An angle in degrees: `deg`, `grad`, `rad`, `turn` (any case), a bare 0 (any bare number with `bareDegrees`). */
export function parseAngle(raw: string, opts: AngleOptions = {}): number | undefined {
  const d = parseDimension(raw);
  if (!d) return undefined;
  if (d.unit === "") return d.value === 0 || opts.bareDegrees ? d.value : undefined;
  const k = DEGREES_PER[d.unit];
  return k === undefined ? undefined : d.value * k;
}

const RATIO = new RegExp(`^(${NUMBER})\\s*(?:/\\s*(${NUMBER}))?$`);

/** A ratio, `16 / 9` or `1.5`, as one number; undefined when it isn't one, is negative or divides by 0. */
export function parseRatio(raw: string): number | undefined {
  const m = RATIO.exec(raw.trim());
  if (!m) return undefined;
  const a = Number(m[1]), b = m[2] !== undefined ? Number(m[2]) : 1;
  if (a < 0 || b < 0) return undefined;
  const r = a / b;
  return Number.isFinite(r) ? r : undefined;
}
