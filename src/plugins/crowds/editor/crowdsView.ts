/**
 * The scene view's crowd debug views (ADR 0786 §4.10, T27): a crowd's lanes (walkable edges and crossings apart, closed
 * crossings apart again) and, in play, each agent as a small cross coloured by its tier. Segment arrays as the editor
 * overlay draws them (6 floats a segment). Pure. Internal to the plugin.
 */
import { AGENT_STATE, LANE_FLAGS, type CrowdAgents, type CrowdLanesAsset } from "../runtime/types";

/** What the overlay shows. */
export type CrowdDebugView = "none" | "lanes" | "tiers" | "both";
export const CROWD_DEBUG_VIEWS: readonly CrowdDebugView[] = ["none", "lanes", "tiers", "both"];

/** Lanes lifted this far above their nodes, so they draw over the ground. */
const LIFT = 0.05;
/** Half an agent cross's arm, metres, and its height above the agent's feet. */
const ARM = 0.3;
const MARK_Y = 1;

export interface LaneSegments {
  readonly walk: Float32Array;
  readonly crossings: Float32Array;
  readonly closed: Float32Array;
}

/** The lanes' edges as segments, by kind. Edges naming missing nodes are skipped. */
export function laneSegments(lanes: CrowdLanesAsset): LaneSegments {
  const walk: number[] = [], crossings: number[] = [], closed: number[] = [];
  for (const [a, b, , flags = 0] of lanes.edges) {
    const p = lanes.nodes[a], q = lanes.nodes[b];
    if (!p || !q) continue;
    const out = flags & LANE_FLAGS.CLOSED ? closed : flags & LANE_FLAGS.CROSSING ? crossings : walk;
    out.push(p[0], p[1] + LIFT, p[2], q[0], q[1] + LIFT, q[2]);
  }
  return { walk: Float32Array.from(walk), crossings: Float32Array.from(crossings), closed: Float32Array.from(closed) };
}

/**
 * Every live agent as a cross (two segments) by tier: index 0–4 the tiers (0 promoted to heroes), 5 not drawn.
 * Positions are world space.
 */
export function agentTierSegments(agents: Pick<CrowdAgents, "count" | "state" | "tier" | "x" | "y" | "z">): Float32Array[] {
  const counts = new Uint32Array(6);
  const slotOf = (t: number) => (t > 4 ? 5 : t);
  for (let i = 0; i < agents.count; i++) if (agents.state[i] !== AGENT_STATE.FREE) counts[slotOf(agents.tier[i]!)]!++;
  const out = Array.from(counts, (n) => new Float32Array(n * 12));
  const fill = new Uint32Array(6);
  for (let i = 0; i < agents.count; i++) {
    if (agents.state[i] === AGENT_STATE.FREE) continue;
    const s = slotOf(agents.tier[i]!), o = fill[s]!, arr = out[s]!;
    const x = agents.x[i]!, y = agents.y[i]! + MARK_Y, z = agents.z[i]!;
    arr.set([x - ARM, y, z, x + ARM, y, z, x, y, z - ARM, x, y, z + ARM], o);
    fill[s] = o + 12;
  }
  return out;
}
