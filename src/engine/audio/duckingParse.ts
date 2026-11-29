/**
 * The `audio.ducking` list's parse (ADR 0171 §2.1 and §2.2; split out of `settings.ts` by ADR 0536): the rule count
 * caps, the tree check (a level rule's trigger must mix before its target) and the level-rule cycle check, which names
 * every rule on the cycle.
 *
 * Pure; no plugin, no DOM.
 */
import { isRecord, LenientReader } from "../core/lenientRead";
import {
  DEFAULT_DUCK_DETECTOR, DEFAULT_DUCK_THRESHOLD, MAX_DUCK_RULES, MAX_LEVEL_RULES, type BusSettings, type DuckingRule,
} from "./settingsModel";
import { clampQuietly as num } from "./lenientRead";

/** True when `ancestor` is `name` or above it in the bus tree. */
function isAboveInTree(buses: readonly BusSettings[], ancestor: string, name: string): boolean {
  const seen = new Set<string>();
  for (let b = buses.find((o) => o.name === name); b && !seen.has(b.name); b = buses.find((o) => o.name === b!.parent)) {
    if (b.name === ancestor) return true;
    seen.add(b.name);
  }
  return false;
}

/**
 * The list indexes of the level rules on a path of mix order from `from` to `to` (a bus mixes before its parent; a
 * level rule's trigger is measured before its target mixes), or `null` when there is no path. A path from a new
 * rule's target to its trigger means the rule would close a cycle.
 */
function levelPath(buses: readonly BusSettings[], levelRules: readonly { index: number; rule: DuckingRule }[], from: string, to: string): number[] | null {
  const visited = new Set<string>();
  const walk = (at: string): number[] | null => {
    if (at === to) return [];
    if (visited.has(at)) return null;
    visited.add(at);
    const parent = buses.find((b) => b.name === at)?.parent;
    if (parent !== undefined) { const rest = walk(parent); if (rest) return rest; }
    for (const { index, rule } of levelRules) {
      if (rule.trigger !== at) continue;
      const rest = walk(rule.target);
      if (rest) return [index, ...rest];
    }
    return null;
  };
  return walk(from);
}

/**
 * ADR 0171 §2.1 and §2.2: the `ducking` list against the parsed bus tree `buses`: the accepted rules, in order, with
 * each problem appended to `problems`.
 */
export function parseDucking(list: readonly unknown[], buses: readonly BusSettings[], problems: string[]): DuckingRule[] {
  const ducking: DuckingRule[] = [];
  const known = (name: unknown): name is string => typeof name === "string" && buses.some((b) => b.name === name);
  const r = new LenientReader(problems);
  const levelRules: { index: number; rule: DuckingRule }[] = [];
  for (const [i, raw] of list.entries()) {
    const where = `audio.ducking[${i}]`;
    if (ducking.length >= MAX_DUCK_RULES) { problems.push(`audio.ducking: at most ${MAX_DUCK_RULES} rules; the rest are ignored.`); break; }
    if (!isRecord(raw) || !known(raw.target) || !known(raw.trigger)) { problems.push(`${where}: target and trigger must name buses.`); continue; }
    if (raw.target === raw.trigger) { problems.push(`${where}: a bus can't duck itself.`); continue; }
    if (raw.mode !== "level" && raw.mode !== "presence") { problems.push(`${where}: mode must be "level" or "presence"; the rule is dropped.`); continue; }
    if (isAboveInTree(buses, raw.trigger, raw.target)) {
      problems.push(`${where}: ${raw.trigger} is above ${raw.target} in the tree, so its level can't be measured before ${raw.target} is mixed.`);
      continue;
    }
    const rule: DuckingRule = { target: raw.target, trigger: raw.trigger, mode: raw.mode, amount: num(raw.amount, 0.4, 0, 1), attack: num(raw.attack, 0.1, 0, 10), release: num(raw.release, 0.5, 0, 10) };
    if (raw.mode === "presence") {
      if (raw.detector !== undefined) problems.push(`${where}: detector applies to level rules only; ignored.`);
      if (raw.threshold !== undefined) problems.push(`${where}: threshold applies to level rules only; ignored.`);
    } else {
      if (levelRules.length >= MAX_LEVEL_RULES) { problems.push(`${where}: at most ${MAX_LEVEL_RULES} level rules; the rule is dropped.`); continue; }
      const path = levelPath(buses, levelRules, raw.target, raw.trigger);
      if (path) {
        const describe = (n: number): string => {
          const d = n === i ? { trigger: raw.trigger as string, target: raw.target as string } : levelRules.find((l) => l.index === n)!.rule;
          return `ducking[${n}] (${d.trigger} ducks ${d.target})`;
        };
        problems.push(`${where}: level rules can't form a cycle, so the rule is dropped: ${[...path, i].map(describe).join(", ")}.`);
        continue;
      }
      rule.detector = r.pick(raw.detector, `${where}.detector`, ["peak", "rms"] as const, DEFAULT_DUCK_DETECTOR);
      rule.threshold = r.num(raw.threshold, `${where}.threshold`, DEFAULT_DUCK_THRESHOLD, -80, 0, { ranged: true, unit: "dBFS" });
      levelRules.push({ index: i, rule });
    }
    ducking.push(rule);
  }
  return ducking;
}
