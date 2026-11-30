// One JSON text writer for saved files (ADR 0498): two-space JSON and a final newline (every Myco JSON file's layout),
// optionally with short arrays on one line so files stay short and diff well. Each format keeps the inlining it has
// always written, so saved files don't churn:
//
// - "numbers": an array holding only numbers goes on one line, `[1, 2, 3]` (materials, import settings);
// - "scalars": an array holding only numbers, strings, booleans and nulls goes on one line, `[1, "a", true]` (particle
//   graphs and assets).
//
// Arrays of arrays or objects stay spread out (each inner array of plain values is inlined by itself). Pure.

/** Which arrays go on one line: only numbers, or any plain values (numbers, strings, booleans, null). */
export type InlineArrays = "numbers" | "scalars";

export interface FormatJsonOptions {
  /** Arrays to write on one line; absent, every array is spread out as `JSON.stringify` does. */
  readonly inlineArrays?: InlineArrays;
}

// Each pattern first matches a whole JSON string, which is given back unchanged, so a `[` or `]` inside a string (`"a [ 1 ]"`)
// is never taken for an array.
const STRING = String.raw`"(?:[^"\\\n]|\\.)*"`;
const SCALAR = String.raw`(?:-?[\d.eE+-]+|${STRING}|true|false|null)`;
const NUMBERS = new RegExp(String.raw`${STRING}|\[\s+([-\d.e+,\s]+?)\s+\]`, "g");
const SCALARS = new RegExp(String.raw`${STRING}|\[(\s*${SCALAR}(?:,\s*${SCALAR})*\s*)\]`, "g");

/** `value` as file text: `JSON.stringify(value, null, 2)`, the arrays `options.inlineArrays` names on one line, and "\n". */
export function formatJson(value: unknown, options: FormatJsonOptions = {}): string {
  let text = JSON.stringify(value, null, 2);
  if (options.inlineArrays === "numbers") text = text.replace(NUMBERS, (match, inner: string | undefined) => (inner === undefined ? match : `[${inner.split(/,\s*/).join(", ")}]`));
  // JSON strings never hold a raw newline, so every newline in a match is layout.
  else if (options.inlineArrays === "scalars") text = text.replace(SCALARS, (match, items: string | undefined) => (items === undefined ? match : `[${items.trim().replace(/\n\s*/g, " ")}]`));
  return `${text}\n`;
}
