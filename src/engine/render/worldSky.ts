/**
 * Which sky asset the World's Environment uses (ADR 0112, 0511). Render owns the Environment component, so the
 * lookup lives here; `engine/sky` stays the sky format and math, and doesn't import render.
 */
import type { World } from "../core/World";
import { Environment } from "./components";
import { isSkyPath } from "../sky/skyFormat";
import { normalizeAssetPath } from "../scene/assetPath";

/** @internal The sky asset path of the World's first active Environment, or "" when it has no sky. */
export function worldSkyPath(world: World): string {
  const env = world._componentsOfType(Environment).find((e) => e.isActiveAndEnabled);
  const path = env ? normalizeAssetPath(env.map) : "";
  return isSkyPath(path) ? path : "";
}
