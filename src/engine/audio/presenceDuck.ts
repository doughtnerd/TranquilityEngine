/**
 * Presence ducking on the main thread (ADR 0172 §1.1, 0386 Q20; ADR 0529): the Babylon fallback's duck lane. On the core
 * backend the core computes it (`duck.rs`) and the mixer reads it back (`Mixer._setDuckSource`).
 *
 * A bus heads for the lowest multiplier any presence rule on it asks for while the rule's trigger has voices, easing
 * `dt / attack` of the way as it deepens, or `dt / release` as it lifts: to a shallower rule's level at the longest
 * release of the deeper rules it leaves, to none at the longest release of all its rules.
 *
 * Pure; no plugin, no DOM.
 */
import type { DuckingRule } from "./settings";

/** A duck this close to its goal (gain; about 1e-6 dB at full scale) is there. */
const DUCK_SETTLE = 1e-7;

/** The presence rules of `rules` (level rules are the core's only). */
export const presenceRules = (rules: readonly DuckingRule[]): DuckingRule[] => rules.filter((r) => r.mode !== "level");

/**
 * Bus `target`'s duck lane `dt` seconds after it read `duck`, under presence rules `rules` (`presenceRules`) whose
 * triggers `playing` says have voices.
 */
export function presenceDuckStep(rules: readonly DuckingRule[], target: string, duck: number, playing: (trigger: string) => boolean, dt: number): number {
  let goal = 1, time = 0.5;
  for (const r of rules) {
    if (r.target !== target || !playing(r.trigger)) continue;
    if (r.amount < goal) { goal = r.amount; time = r.attack; }
  }
  if (goal === 1) time = rules.filter((r) => r.target === target).reduce((m, r) => Math.max(m, r.release), 0);
  else if (goal > duck) {
    // Q20 (ADR 0386): the duck lifting to a shallower rule's level (a deeper trigger stopped) eases at the release of
    // the deeper rules it leaves, as the core's per-rule followers do; attack is only for a deepening duck.
    time = rules.filter((r) => r.target === target && r.amount < goal).reduce((m, r) => Math.max(m, r.release), 0);
  }
  if (duck === goal) return duck;
  const step = time > 0 ? Math.min(1, dt / time) : 1;
  const next = step >= 1 ? goal : duck + (goal - duck) * step;
  // The ease only nears its goal, and rounding stalls it a few ulps short: snap once the rest is inaudible.
  return Math.abs(goal - next) < DUCK_SETTLE ? goal : next;
}
