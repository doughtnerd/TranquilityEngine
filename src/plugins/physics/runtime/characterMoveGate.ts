/**
 * The rule both character controllers follow for `move` (ADR 0631): a controller that is disabled, or on an inactive
 * node, has no collider in the physics world, so it can't collide; its `move` does nothing (the node stays, the flags
 * and velocity of the last move stay) and warns once per controller kind, as Unity's does.
 */
import { onceWarner } from "../../../engine/core/onceWarnings";
import type { Component } from "../../../engine/core/Component";

const warnOnce = onceWarner({ prefix: "[myco] " });

/** True (with one warning) when `controller` may not move now: it is disabled or its node is inactive. */
export function refusesMove(controller: Component, kind: string): boolean {
  if (controller.isActiveAndEnabled) return false;
  warnOnce(kind, `${kind}.move: "${controller.node.name}" is disabled or its node is inactive, so it doesn't move; enable it first.`);
  return true;
}
