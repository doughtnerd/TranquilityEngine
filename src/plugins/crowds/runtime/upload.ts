/**
 * The crowd's upload (ADR 0786 §4.3 "Upload"): each frame, one 32-byte row (`render/crowds/layout.ts`'s `AGENT`) per
 * agent within the draw range, written into its `CrowdFrame` relative to the render origin (`world − O` in doubles,
 * then f32). Promoted agents are written hidden (their hero draws them, but the row keeps their place for motion
 * vectors and `CrowdAgentsView`); agents past the draw range and free slots are left out. Tiers up to `castsUpTo` carry
 * the shadow flag (§4.6: `near` casts tiers 0–1, `all` tiers 0–2). Allocation-free. Internal to the crowds plugin.
 */
import { AGENT_FLAGS, writeAgentRow } from "../../../engine/render/crowds/layout";
import type { CrowdFrame } from "../../../engine/render/crowds/frames";
import { TIER_NOT_DRAWN } from "./sim";
import { AGENT_STATE, type CrowdAgents } from "./types";

/** Rewrites `frame`'s rows from `agents` relative to `origin` (x, y, z); returns how many were written. */
export function writeCrowdFrame(agents: CrowdAgents, frame: CrowdFrame, origin: Float64Array, castsUpTo: number): number {
  const ox = origin[0]!, oy = origin[1]!, oz = origin[2]!;
  frame.origin[0] = ox;
  frame.origin[1] = oy;
  frame.origin[2] = oz;
  const f32 = frame.f32, u32 = frame.u32, cap = frame.capacity;
  let n = 0;
  for (let i = 0; i < agents.count && n < cap; i++) {
    const st = agents.state[i]!;
    if (st === AGENT_STATE.FREE) continue;
    const tier = agents.tier[i]!;
    if (tier === TIER_NOT_DRAWN) continue;
    let flags = st === AGENT_STATE.PROMOTED ? AGENT_FLAGS.HIDDEN : 0;
    if (tier <= castsUpTo) flags |= AGENT_FLAGS.CASTS;
    writeAgentRow(f32, u32, n++, agents.x[i]! - ox, agents.y[i]! - oy, agents.z[i]! - oz, agents.heading[i]!, agents.clipA[i]!, agents.clipB[i]!, agents.phaseA[i]!, agents.phaseB[i]!, agents.blend[i]!, agents.variant[i]!, tier, 1, agents.archetype[i]!, flags);
  }
  frame.count = n;
  frame.version++;
  return n;
}
