/**
 * Which shadow casters move (ADR 0741's mover rule, moved here by ADR 0782 §3 so the kept cascades and the virtual
 * shadow maps use one rule): a caster is a **mover** while it moved within its settle frames, or always when its
 * vertices move without its world matrix (a skeleton, morph targets, a material whose vertices move with time, a
 * fading LOD: the caller says so with `always`). A mover is drawn over cached depth each frame and never cached; a
 * still caster is cached until it changes.
 *
 * A caster seen for the first time counts as having settled. One that moves again after it settled is given twice
 * as long each time (up to 16 times the base), so one that fidgets stays a mover instead of invalidating its cache
 * over and over.
 *
 * Renderer-neutral: the caller decides what "moved" means (Babylon: the world matrix's update flag or the thin
 * instances' version) and keeps one `CasterMotion` per caster, made once. Allocates nothing. Not public API.
 *
 * References: Unreal's VSM documentation (cached pages invalidated by moving casters); ADR 0741 (`cascadeCache.ts`'s
 * `CasterWatch`, where the rule was first written).
 */

/** Frames a caster counts as moving after it last moved. */
export const CASTER_SETTLE_FRAMES = 30;

/** The settle frames of one that moved again after it had settled: twice as long each time, up to 16 × the base. */
export const settleAgain = (frames: number): number => Math.min(frames * 2, 16 * CASTER_SETTLE_FRAMES);

/** One caster's motion, kept from frame to frame by its owner. */
export interface CasterMotion {
  /** The frame it last moved (a first sight counts as settled). */
  movedAt: number;
  /** Frames it has to stand still to count as still. */
  settle: number;
  /** Whether it counted as still at its last `stepCasterMotion`. */
  still: boolean;
}

/** A caster's motion when first seen on `frame`: settled, so still unless it always moves. */
export function casterMotion(frame: number): CasterMotion {
  return { movedAt: frame - CASTER_SETTLE_FRAMES, settle: CASTER_SETTLE_FRAMES, still: false };
}

/** Sets `m` back to a first sight on `frame` (for an owner that reuses its records). */
export function resetCasterMotion(m: CasterMotion, frame: number): void {
  m.movedAt = frame - CASTER_SETTLE_FRAMES;
  m.settle = CASTER_SETTLE_FRAMES;
  m.still = false;
}

/**
 * Steps `m` to `frame` (once a frame, frames increasing): `moved` whether it moved since the last step, `always`
 * whether its vertices move whatever its matrix does. Returns whether it is still this frame (not a mover).
 */
export function stepCasterMotion(m: CasterMotion, frame: number, moved: boolean, always: boolean): boolean {
  if (moved) m.movedAt = frame;
  const still = !always && frame - m.movedAt >= m.settle;
  if (m.still && !still && m.movedAt === frame) m.settle = settleAgain(m.settle);
  m.still = still;
  return still;
}
