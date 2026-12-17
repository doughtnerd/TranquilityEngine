/**
 * The crowd's upload (ADR 0786 §4.3 "Upload"): each frame, one 32-byte row (`render/crowds/layout.ts`'s `AGENT`) per
 * agent slot up to the population's high-water mark (`CrowdAgents.count`), written into its `CrowdFrame` relative to the
 * render origin (`world − O` in doubles, then f32).
 * - **Stable rows:** slot `i` is row `i`, every frame, so the renderer's motion vectors read last frame's row `i` as the
 *   same agent (§4.5, T25). Free slots and agents past the draw range are written `HIDDEN` (only their flags word: the
 *   culling skips them before reading anything else); promoted agents are written hidden too (their hero draws them).
 * - **Reused slots:** an agent whose slot held another agent last frame (its generation moved), or held nothing drawn,
 *   is flagged `NEW`, so the fill reads it still instead of smearing it from the other agent's place.
 * - **Shadows:** tiers up to `castsUpTo` carry the shadow flag (§4.6: `near` casts tiers 0–1, `all` tiers 0–2).
 * The culling walks the high-water mark rather than the drawn agents; the simulation reuses the most recently freed
 * slot first, so the mark stays near the population. Allocation-free per frame. Internal to the crowds plugin.
 */
import { AGENT_FLAGS, AGENT_WORDS, writeAgentRow } from "../../../engine/render/crowds/layout";
import type { CrowdFrame } from "../../../engine/render/crowds/frames";
import { TIER_NOT_DRAWN } from "./sim";
import { AGENT_STATE, type CrowdAgents } from "./types";

const HIDDEN_ROW = (AGENT_FLAGS.HIDDEN << 16) >>> 0;

/** One crowd's upload: remembers which agent each row held last frame. */
export class CrowdUpload {
  /** Per slot: the generation + 1 of the agent its row held last frame, 0 for a hidden row with no agent. */
  private readonly held: Uint32Array;

  constructor(readonly capacity: number) {
    this.held = new Uint32Array(Math.max(1, capacity));
  }

  /** Rewrites `frame`'s rows from `agents` relative to `origin` (x, y, z); returns the rows written (drawn or hidden). */
  write(agents: CrowdAgents, frame: CrowdFrame, origin: Float64Array, castsUpTo: number): number {
    const ox = origin[0]!, oy = origin[1]!, oz = origin[2]!;
    frame.origin[0] = ox;
    frame.origin[1] = oy;
    frame.origin[2] = oz;
    const f32 = frame.f32, u32 = frame.u32, held = this.held;
    const n = Math.min(agents.count, frame.capacity, held.length);
    for (let i = 0; i < n; i++) {
      const st = agents.state[i]!;
      const tier = agents.tier[i]!;
      if (st === AGENT_STATE.FREE || tier === TIER_NOT_DRAWN) {
        u32[i * AGENT_WORDS.WORDS + AGENT_WORDS.ARCHETYPE] = HIDDEN_ROW;
        held[i] = 0;
        continue;
      }
      const id = agents.generation[i]! + 1;
      let flags = st === AGENT_STATE.PROMOTED ? AGENT_FLAGS.HIDDEN : 0;
      if (tier <= castsUpTo) flags |= AGENT_FLAGS.CASTS;
      if (held[i] !== id) flags |= AGENT_FLAGS.NEW;
      held[i] = id;
      writeAgentRow(f32, u32, i, agents.x[i]! - ox, agents.y[i]! - oy, agents.z[i]! - oz, agents.heading[i]!, agents.clipA[i]!, agents.clipB[i]!, agents.phaseA[i]!, agents.phaseB[i]!, agents.blend[i]!, agents.variant[i]!, tier, 1, agents.archetype[i]!, flags);
    }
    // Rows past the mark held nothing this frame: an agent spawned there later is new.
    for (let i = n; i < frame.count && i < held.length; i++) held[i] = 0;
    frame.count = n;
    frame.version++;
    return n;
  }
}
