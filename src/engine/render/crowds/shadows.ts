/**
 * Crowd shadows (ADR 0786 §4.6 "Shadows", T25): which agents a pass draws, and where the casters are.
 *
 * - **Which agents a pass draws** (`CROWD_SHADOW_RULES`, KSL compiled into the culling kernel and run as JavaScript in
 *   the tests): never a promoted agent (`HIDDEN`, a pooled entity draws it); in a casters pass only those the crowds
 *   plugin marked `CASTS` (tiers 0–1, or 2 with `crowdShadows: "all"`), so a thousand distant movers dirty no page.
 * - **Where the casters are** (`CrowdCasterBounds`): the render-space box around every casting agent's capsule this
 *   frame. The renderer gives it to the shadow casters (0782's caster feed reads a caster's box: the pages it dirties
 *   as a mover, and the cascades' culling), so the casters' pages are invalidated where the casters stand, not over the
 *   world. Made from the rows the draws upload; allocation-free.
 *
 * Motion vectors need nothing here: the fill folds last frame's row and palette into `previousWorld` (`fill.ts`).
 *
 * Renderer-neutral, no Babylon. Internal: not public API.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { AGENT_FLAGS, AGENT_WORDS } from "./layout";

/** The pass a culling serves (`crowdSkipsPass`'s `casters`). */
export const CROWD_PASS = { VIEW: 0, CASTERS: 1 } as const;

export const CROWD_SHADOW_RULES: ShaderSource = shaderSource(/* KSL */ `
FN(KB, crowdSkipsPass, KU flags, KU casters) {
  if ((flags & ${AGENT_FLAGS.HIDDEN}u) != 0u) {
    return true;
  }
  return casters != 0u && (flags & ${AGENT_FLAGS.CASTS}u) == 0u;
}
`);

/** The box around this frame's casting agents (see the module comment), render space. */
export class CrowdCasterBounds {
  /** Min x, y, z then max x, y, z; empty (min > max) while no agent casts. */
  readonly box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  /** Casting agents found by the last `update`. */
  casters = 0;

  /**
   * From `count` agent rows (`rowsF32`/`rowsU32`, `AGENT` records), each a capsule of `agent`'s radius and height standing
   * on its position. Returns whether the box changed.
   */
  update(rowsF32: Float32Array, rowsU32: Uint32Array, count: number, agent: { readonly radius: number; readonly height: number }): boolean {
    const radius = agent.radius, height = agent.height;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, n = 0;
    const W = AGENT_WORDS.WORDS, P = AGENT_WORDS.POSITION;
    for (let i = 0; i < count; i++) {
      const flags = rowsU32[i * W + AGENT_WORDS.ARCHETYPE]! >>> 16;
      if ((flags & AGENT_FLAGS.HIDDEN) !== 0 || (flags & AGENT_FLAGS.CASTS) === 0) continue;
      const x = rowsF32[i * W + P]!, y = rowsF32[i * W + P + 1]!, z = rowsF32[i * W + P + 2]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
      n++;
    }
    this.casters = n;
    const b = this.box;
    if (n) {
      x0 -= radius;
      z0 -= radius;
      x1 += radius;
      z1 += radius;
      y1 += height;
    }
    const changed = b[0] !== x0 || b[1] !== y0 || b[2] !== z0 || b[3] !== x1 || b[4] !== y1 || b[5] !== z1;
    b[0] = x0;
    b[1] = y0;
    b[2] = z0;
    b[3] = x1;
    b[4] = y1;
    b[5] = z1;
    return changed;
  }
}
