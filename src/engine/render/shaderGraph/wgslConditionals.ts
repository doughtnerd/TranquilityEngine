/**
 * Whether a place in a WGSL text is kept by the composer's conditionals (`#if`, `#ifdef`, `#ifndef`, `#elif`, `#else`,
 * `#endif`) for a set of defines, as `render-shader`'s `compose.rs` and `expr.rs` read them, where the text's reader
 * knows some of the defines alone ({@link mayKeep}), and what holds at a place, for a reader that knows none
 * ({@link termsAt}, {@link anyHolds}). Pure text: a condition that cannot be decided, a malformed one too, may keep its
 * branch, and so may an `#else` after one.
 */

/** What the reader knows of a define: its number; null: it is not defined; undefined: the reader cannot say. */
export type DefineValue = (name: string) => number | null | undefined;

/** A condition's value: null where it cannot be decided. */
type Value = number | null;
const truth = (v: Value): boolean | null => (v === null ? null : v !== 0);
const not = (v: boolean | null): boolean | null => (v === null ? null : !v);
const and = (a: boolean | null, b: boolean | null): boolean | null => (a === false || b === false ? false : a === null || b === null ? null : true);
const or = (a: boolean | null, b: boolean | null): boolean | null => not(and(not(a), not(b)));
const number = (v: boolean | null): Value => (v === null ? null : Number(v));

const TOKEN = /-?0[xX][\da-fA-F]+|-?\d+|[A-Za-z_]\w*|&&|\|\||[=!<>]=|[<>!()]|\S/g;
const COMPARES: Readonly<Record<string, (a: number, b: number) => boolean>> = { "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b };
/** The binary operators, loosest first. */
const LEVELS: readonly (readonly string[])[] = [["||"], ["&&"], ["==", "!="], ["<", "<=", ">", ">="]];

/** Whether the condition `text` holds; null where that cannot be decided. */
function holds(text: string, define: DefineValue): boolean | null {
  const tokens = text.match(TOKEN) ?? [];
  let at = 0, malformed = false;
  const eat = (token: string): boolean => tokens[at] === token && ++at > 0;

  const binary = (level: number): Value => {
    const operators = LEVELS[level];
    if (operators === undefined) return unary();
    let value = binary(level + 1);
    while (operators.includes(tokens[at]!)) {
      const operator = tokens[at++]!, right = binary(level + 1);
      if (operator === "||") value = number(or(truth(value), truth(right)));
      else if (operator === "&&") value = number(and(truth(value), truth(right)));
      else value = value === null || right === null ? null : Number(COMPARES[operator]!(value, right));
    }
    return value;
  };
  const unary = (): Value => {
    if (eat("!")) return number(not(truth(unary())));
    if (eat("(")) {
      const value = binary(0);
      if (!eat(")")) malformed = true;
      return value;
    }
    const token = tokens[at++] ?? "";
    if (token === "defined") {
      const open = eat("("), value = define(tokens[at++] ?? "");
      if (open && !eat(")")) malformed = true;
      return value === undefined ? null : Number(value !== null);
    }
    if (/^-?\d/.test(token)) return token.startsWith("-") ? -Number(token.slice(1)) : Number(token);
    if (!/^[A-Za-z_]/.test(token)) malformed = true;
    return define(token) ?? null; // (the value of a name that is not defined is the composer's error)
  };

  const value = truth(binary(0));
  return malformed || at !== tokens.length ? null : value;
}

/** A condition as the composer reads it (`#ifdef X` is `defined(X)`), and whether it holds. */
export interface Term {
  readonly condition: string;
  readonly holds: boolean;
}

/** What holds where the text at `offset` of `code` is kept: the terms of each conditional it is in, outermost first; none outside. */
export function termsAt(code: string, offset: number): Term[] {
  /** Each open conditional's terms: of its earlier branches, that they do not hold, and of the one it is in. */
  const open: { before: Term[]; now: Term[] }[] = [];
  for (const line of code.slice(0, offset).matchAll(/^[ \t]*#([a-z]+)([^\n]*)/gm)) {
    const word = line[1]!, argument = line[2]!.replace(/\/\/.*/, "").trim().replace(/\s+/g, " "), top = open.at(-1);
    if (word === "if") open.push({ before: [], now: [termOf(argument, true)] });
    else if (word === "ifdef" || word === "ifndef") open.push({ before: [], now: [termOf(`defined(${argument})`, word === "ifdef")] });
    else if (top === undefined) continue;
    else if (word === "endif") open.pop();
    else if (word === "elif" || word === "else") {
      top.before.push(...top.now.map((term) => ({ ...term, holds: !term.holds })));
      top.now = word === "elif" ? [termOf(argument, true)] : [];
    }
  }
  return open.flatMap(({ before, now }) => [...before, ...now]);
}

/** `condition` as a term: `!defined(X)` is `defined(X)` that does not hold. */
function termOf(condition: string, holds: boolean): Term {
  const negated = /^!\s*(defined\(\w+\))$/.exec(condition);
  return negated ? { condition: negated[1]!, holds: !holds } : { condition, holds };
}

/**
 * Whether one of `any` (each the terms of a place) holds where all of `given` do: true or false when that is so
 * whatever the defines, else the condition that asks it, as `#if` takes it. A condition's text is all that is compared.
 */
export function anyHolds(any: readonly (readonly Term[])[], given: readonly Term[]): boolean | string {
  const known = new Map(given.map((term) => [term.condition, term.holds]));
  const holding = (terms: readonly (readonly Term[])[], values: ReadonlyMap<string, boolean>): Term[][] =>
    terms.filter((each) => each.every((t) => (values.get(t.condition) ?? t.holds) === t.holds)).map((each) => each.filter((t) => !values.has(t.condition)));
  const always = (terms: readonly (readonly Term[])[]): boolean => {
    if (terms.some((each) => each.length === 0)) return true;
    const first = terms[0]?.[0]?.condition;
    return first !== undefined && [true, false].every((value) => always(holding(terms, new Map([[first, value]]))));
  };
  const left = holding(any, known);
  if (left.length === 0) return false;
  if (always(left)) return true;
  // (all of each place's terms, in their order: `&&` stops before a condition whose names an outer one asks for)
  return any.map((each) => each.map((t) => (t.holds ? (/^defined\(\w+\)$/.test(t.condition) ? t.condition : `(${t.condition})`) : `!(${t.condition})`)).join(" && ")).join(" || ");
}

/** Whether the text at `offset` of `code` may be kept: false where the defines `define` knows take it out. */
export function mayKeep(code: string, offset: number, define: DefineValue): boolean {
  /** Each open conditional: whether the branch it is in is taken, and whether the condition of it or of one before it holds. */
  const open: { taking: boolean | null; held: boolean | null }[] = [];
  for (const line of code.slice(0, offset).matchAll(/^[ \t]*#([a-z]+)([^\n]*)/gm)) {
    const word = line[1]!, argument = line[2]!.replace(/\/\/.*/, "").trim(), top = open.at(-1);
    if (word === "ifdef" || word === "ifndef" || word === "if") {
      const value = word === "if" ? holds(argument, define) : holds(`defined(${argument})`, define), taking = word === "ifndef" ? not(value) : value;
      open.push({ taking, held: taking });
    } else if (top === undefined) continue;
    else if (word === "endif") open.pop();
    else if (word === "elif" || word === "else") {
      const value = word === "else" ? true : holds(argument, define);
      top.taking = and(not(top.held), value);
      top.held = or(top.held, value);
    }
  }
  return open.every(({ taking }) => taking !== false);
}
