// The Play Stats panel's Particles table (ADR 0146's table point, ADR 0671): a World's particle systems and particles,
// and how many systems their effect types culled last frame, by reason, from the particles feature's diagnostics.
import type { World } from "../../../engine/core/World";
import { renderDiagnostics } from "../../../engine/editor";
import type { ParticleStats } from "../../../engine/render/RenderSurface";
import type { PlayStatsRow } from "../../../editor/sdk";

/** The rows for particle counts `s`: systems (with how many are culled), particles, and the culled ones by reason. */
function particleStatsRows(s: ParticleStats): PlayStatsRow[] {
  const { distance, offscreen, instances } = s.culled;
  const culled = distance + offscreen + instances;
  return [
    { label: "Systems", value: String(s.systems), ...(culled ? { detail: `${culled} culled` } : {}) },
    { label: "Particles", value: String(s.particles) },
    { label: "Culled", value: String(culled), detail: `distance ${distance} · off-screen ${offscreen} · instances ${instances}` },
  ];
}

/** A World's Particles table, or nothing while its particles feature hasn't loaded (no ParticleSystem yet). */
export function particlesTableRows(world: World): readonly PlayStatsRow[] | null {
  const stats = renderDiagnostics(world)?.features.particles as ParticleStats | undefined;
  return stats ? particleStatsRows(stats) : null;
}
