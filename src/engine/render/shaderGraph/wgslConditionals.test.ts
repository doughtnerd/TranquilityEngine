import { describe, expect, it } from "vitest";
import { anyHolds, mayKeep, termsAt } from "./wgslConditionals";

/** Whether `HERE` in `code` may be kept with `A` 1, `B` 0 and `N` 3 defined, `OFF` not, and nothing known of any other name. */
const kept = (code: string): boolean => {
  const known: Record<string, number | null> = { A: 1, B: 0, N: 3, OFF: null };
  return mayKeep(code, code.indexOf("HERE"), (name) => known[name]);
};
const inIf = (condition: string): [boolean, boolean] => [kept(`#if ${condition}\nHERE\n#endif`), kept(`#if ${condition}\n#else\nHERE\n#endif`)];
const YES = [true, false], NO = [false, true], EITHER = [true, true];

describe("whether a place is kept wherever another is", () => {
  /** Of `code`: whether one of the places marked THERE is kept where HERE is, or the condition that asks it. */
  const there = (code: string): boolean | string => anyHolds([...code.matchAll(/THERE/g)].map((m) => termsAt(code, m.index)), termsAt(code, code.search(/\bHERE/)));

  it("knows it of the same branch, of one inside it, of the other branch, and of a place in every branch", () => {
    expect(there("#ifdef A\nTHERE\n#endif\n#if defined(A)\n#if N > 2\nHERE")).toBe(true);
    expect(there("#ifdef A\nTHERE\n#endif\n#ifndef A\nHERE")).toBe(false);
    expect(there("#if N == 1\nTHERE\n#elif N == 2\n#else\nTHERE\n#endif\n#if N == 1\n#elif N == 2\nHERE")).toBe(false);
    expect(there("#if N == 1\nTHERE\n#elif N == 2\nTHERE\n#else\nTHERE\n#endif\nHERE")).toBe(true);
    expect(there("#ifdef A\n#ifdef B\nTHERE\n#else\nTHERE\n#endif\n#endif\n#ifdef A\nHERE")).toBe(true);
  });

  it("else asks for it with the conditions of the branch, an outer one before those in it", () => {
    expect(there("#ifdef A\nTHERE\n#endif\nHERE")).toBe("defined(A)");
    expect(there("#ifdef A\n#if N > 2 // c\n#else\nTHERE\n#endif\n#endif\n#ifndef B\nTHERE\n#endif\nHERE")).toBe("defined(A) && !(N > 2) || !(defined(B))");
  });
});

describe("what the composer's conditionals keep of a text", () => {
  it("keeps what is in no branch, and what comes after one", () => {
    expect([kept("HERE"), kept("#ifdef OFF\nx\n#endif\nHERE")]).toEqual([true, true]);
  });

  it("asks an #ifdef whether the name is defined, whatever its number", () => {
    expect([kept("#ifdef A\nHERE"), kept("#ifdef B // c\nHERE"), kept("  #ifdef OFF\nHERE"), kept("#ifndef OFF\nHERE"), kept("#ifndef B\nHERE")]).toEqual([true, true, false, true, false]);
  });

  it("evaluates a condition as `expr.rs` does", () => {
    for (const yes of ["A", "!B", "A && !B", "B || N == 3", "N >= 3 && N < 4 && N != 2 && N <= 3 && N > 2", "0x10 == 16 && -1 < 0", "!A == 0", "defined(A)", "defined B", "!defined(OFF)", "A || OFF"]) expect(inIf(yes), yes).toEqual(YES);
    for (const no of ["B", "(A || B) && !(N == 3)", "defined(OFF)", "defined(OFF) && OFF > 1", "0"]) expect(inIf(no), no).toEqual(NO);
  });

  it("may keep both sides of what it cannot decide, and decides the rest beside it", () => {
    for (const either of ["OTHER", "defined(OTHER)", "OTHER > 1", "A && OTHER", "B || defined OTHER", "OFF", "(A", "A B", "A +", ""]) expect(inIf(either), either).toEqual(EITHER);
    expect(inIf("B && OTHER")).toEqual(NO);
    expect(inIf("A || defined(OTHER)")).toEqual(YES);
  });

  it("takes the first branch that holds, and those of an outer branch that is not taken not at all", () => {
    expect([kept("#if A\n#elif A\nHERE"), kept("#if B\n#elif A\nHERE"), kept("#if B\n#elif A\n#else\nHERE"), kept("#if OTHER\n#elif A\nHERE"), kept("#if OTHER\n#elif A\n#else\nHERE")]).toEqual([false, true, false, true, false]);
    expect([kept("#ifdef OFF\n#ifdef A\nHERE"), kept("#ifdef OFF\n#ifdef A\n#endif\n#else\nHERE")]).toEqual([false, true]);
  });
});
