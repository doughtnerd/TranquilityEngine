/**
 * The Play Stats panel's Crowds table (ADR 0786 §4.9, T30): each running crowd's agents per tier, simulation time,
 * heroes and promotions a second (`runtime/profiler.ts`). Reading the table turns on the crowds' step timing (the clock
 * allocates, so it is off until a Profiler reads). Internal to the plugin.
 */
import type { World } from "../../../engine/core/World";
import type { PlayStatsRow } from "../../../editor/sdk";
import type { CrowdApi } from "../runtime/api";
import { runningCrowds } from "../runtime/crowdService";
import { CrowdProfiler } from "../runtime/profiler";

const profilers = new WeakMap<CrowdApi, CrowdProfiler>();

/** The World's crowd rows, or null without a running crowd. */
export function crowdTableRows(world: World, nowMs = performance.now()): readonly PlayStatsRow[] | null {
  const running = runningCrowds(world)?.crowds;
  if (!running || running.size === 0) return null;
  const rows: PlayStatsRow[] = [];
  const many = running.size > 1;
  for (const [crowd, { api }] of running) {
    api.timed = true;
    let p = profilers.get(api);
    if (!p) profilers.set(api, (p = new CrowdProfiler()));
    for (const r of p.rows(api.stats, nowMs)) rows.push(many ? { ...r, label: `${crowd.node.name}: ${r.label}` } : r);
  }
  return rows;
}
