/**
 * @internal ADR 0615: what runs after a non-stepping World's idle network pump (held, activating, paused), in
 * registration order, so it reads what that pump received this frame (replication's newest-state apply for held
 * Worlds). Its own module, importing nothing: the session and replication import each other through others.
 */
import type { World } from "../core/World";

const steps: ((world: World) => void)[] = [];

/** Run `step` after each idle pump of a World that doesn't step. */
export function _afterIdlePump(step: (world: World) => void): void {
  steps.push(step);
}

/** The session, after it pumped `world`: run the steps. */
export function _runAfterIdlePump(world: World): void {
  for (const step of steps) step(world);
}
