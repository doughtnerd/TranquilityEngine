/**
 * Names in natural order (ADR 0495): numbers by value ("Take 9" before "Take 10"), letter case and accents ignored.
 * One comparator for the trees and lists that sort file, folder and item names, so they all order alike.
 * Pure.
 */

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** `a` before `b` (negative), after (positive) or the same (0) in natural order: a `sort` comparator. */
export const naturalOrder = (a: string, b: string): number => collator.compare(a, b);
