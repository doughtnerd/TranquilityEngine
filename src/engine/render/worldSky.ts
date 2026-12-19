/**
 * The World's Environment and which sky asset it uses (ADR 0112, 0511, 0552). Render owns the Environment component,
 * so the lookup lives here; `engine/sky` stays the sky format and math, and doesn't import render.
 */
import type { World } from "../core/World";
import { Environment } from "./components";
import { isSkyPath } from "../sky/skyFormat";
import { normalizeAssetPath } from "../scene/assetPath";

/** @internal The World's Environment, the one that sets its lighting and sky: its first active one, or null. */
export function worldEnvironment(world: World): Environment | null {
  return world._componentsOfType(Environment).find((e) => e.isActiveAndEnabled) ?? null;
}

/** @internal The sky asset path of the World's first active Environment, or "" when it has no sky. */
export function worldSkyPath(world: World): string {
  const env = worldEnvironment(world);
  const path = env ? normalizeAssetPath(env.map) : "";
  return isSkyPath(path) ? path : "";
}

/**
 * @internal ADR 0809: the height (the World's y, metres) an Environment's sky is captured from for lighting, its node's:
 * where Unreal's sky light captures. The runtime's sky bake and a lightmap bake see the height fog from there.
 */
export function environmentHeight(world: World, env: Environment): number {
  const e = env.node.entity;
  return world.worldMatrix(e)[e * 16 + 13]!;
}
