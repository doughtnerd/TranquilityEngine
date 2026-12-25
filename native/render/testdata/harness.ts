// What the render core's vector generators share (ADR 0827 section 10.1, task B13). A generator under
// `native/render/testdata/<stage>/` imports this file for:
//
//   - `Sequence`   the seeded random source, the Park-Miller sequence the core's Rust tests use too, so a seed means
//                  the same numbers on both sides;
//   - `bits`, `unhex`, `bitsOf`   a float as its f32 bits in hex (and back): vectors never write a decimal;
//   - `lines`, `linesEqual`, `firstDifference`   the comparison, which is **of lines, not of bytes**: a Windows
//                  checkout holds committed text with CRLF, and a generator writes LF;
//   - `checkOrWrite`   the generators' one entry: with `MYCO_WRITE_VECTORS=1` (or when the file does not exist yet) it
//                  writes the vectors, otherwise it holds the committed file to what the real TypeScript gives now.
//
// The generators written before this file (`batch/`, `lights/`, `occlusion/`) carry their own copies; they are not
// rewritten to import it. New generators do.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect } from "vitest";

/** The Park-Miller sequence (`seed × 16807 mod 2³¹−1`): the numbers in `0..1` the Rust tests' `Sequence` gives. */
export class Sequence {
  constructor(private seed: number) {}

  /** The next number in `[0, 1)`. */
  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  /** A number in `[lo, hi)`, rounded to an f32 (the core's columns are 32-bit). */
  in(lo: number, hi: number): number {
    return Math.fround(lo + (hi - lo) * this.next());
  }

  /** A whole number in `0..n`. */
  below(n: number): number {
    return Math.min(Math.floor(this.next() * n), n - 1);
  }
}

const view = new DataView(new ArrayBuffer(4));

/** The f32 bits of `value` as `u32`. */
export function bitsOf(value: number): number {
  view.setFloat32(0, value, true);
  return view.getUint32(0, true);
}

/** The f32 whose bits are `bits`. */
export function unhex(bits: string): number {
  view.setUint32(0, parseInt(bits, 16) >>> 0, true);
  return view.getFloat32(0, true);
}

/** A float as the vectors write it: its f32 bits, lower-case hex, no padding. */
export function bits(value: number): string {
  return bitsOf(value).toString(16);
}

/** Each of `values` as [`bits`], one space between. */
export function bitsList(values: ArrayLike<number>): string {
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) out.push(bits(values[i]!));
  return out.join(" ");
}

/** The scalars a column holds, by name (`abi.generated.ts`'s `ScalarName`). */
export type Scalar = "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "f32" | "u64" | "f64";

/**
 * A random value of `scalar` that a typed array holds exactly: finite floats (a NaN's payload is not kept), the
 * whole integer range, a `bigint` for `u64`. For writing through a view and reading the same value back.
 */
export function scalarValue(r: Sequence, scalar: Scalar): number | bigint {
  switch (scalar) {
    case "f32":
      return Math.fround((r.next() * 2 - 1) * 10 ** r.below(6));
    case "f64":
      return (r.next() * 2 - 1) * 10 ** r.below(12);
    case "u64":
      return (BigInt(r.below(0x100000000)) << 32n) | BigInt(r.below(0x100000000));
    case "u8":
      return r.below(2 ** 8);
    case "u16":
      return r.below(2 ** 16);
    case "u32":
      return r.below(2 ** 32);
    case "i8":
      return r.below(2 ** 8) - 2 ** 7;
    case "i16":
      return r.below(2 ** 16) - 2 ** 15;
    case "i32":
      return r.below(2 ** 32) - 2 ** 31;
  }
}

/** A text as its lines: CRLF and LF alike, and no empty line at the end. */
export function lines(text: string): string[] {
  const all = text.split(/\r?\n/);
  if (all.length > 0 && all[all.length - 1] === "") all.pop();
  return all;
}

/** Whether two texts hold the same lines. */
export function linesEqual(a: string, b: string): boolean {
  return firstDifference(a, b) === null;
}

/** The first line the two texts differ at, as a sentence, or `null` when they hold the same lines. */
export function firstDifference(committed: string, now: string): string | null {
  const a = lines(committed);
  const b = lines(now);
  const common = Math.min(a.length, b.length);
  for (let i = 0; i < common; i++) {
    if (a[i] !== b[i]) return `line ${i + 1}: committed "${a[i]!.slice(0, 80)}", now "${b[i]!.slice(0, 80)}"`;
  }
  if (a.length !== b.length) return `${a.length} lines committed, ${b.length} now`;
  return null;
}

/**
 * The generators' one entry. `MYCO_WRITE_VECTORS=1` writes `text` to `out` (LF line ends); otherwise the committed
 * file must hold the same lines as `text`, and a file that does not exist yet is written. `what` names the TypeScript
 * the vectors come from, for the failure's message.
 */
export function checkOrWrite(out: string, text: string, what: string): void {
  if (process.env.MYCO_WRITE_VECTORS === "1" || !existsSync(out)) {
    writeFileSync(out, text);
    return;
  }
  const difference = firstDifference(readFileSync(out, "utf8"), text);
  expect(difference, `the committed vectors are not what ${what} gives now`).toBeNull();
}
