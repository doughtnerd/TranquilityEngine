/**
 * ADR 0616/0615: what a World shows now, as warm content: its enabled MeshRenderers, the particle effects its
 * ParticleSystems play and whether it has a planar reflection probe (ADR 0785 §1.3; a plugin's components, decals
 * among them, aren't seen here). Activation warms what of it no warm-up drew yet: content that scripts made in `start()`
 * (the pirates sample's buoys), which no scene file names, so no load's warm set had it. No renderer types.
 */
import type { GameObject } from "../core/GameObject";
import type { World } from "../core/World";
import { normalizeAssetPath } from "../scene/assetPath";
import { getComponentId, type ComponentClass } from "../core/registry";
import { warmsBlended, type WarmContent, type WarmEffect, type WarmMesh } from "../scene/warmUp";
import { warmMeshKey } from "../scene/warmRecording";
import { MeshRenderer, ParticleSystem, PlanarReflectionProbe } from "./components";
import { worldLightmaps } from "./lightmaps/worldLightmaps";

/**
 * @internal The warm content of what `world` shows now (meshes deduplicated by what they draw, a blended one covering
 * the plain one). A renderer on a node with a script on it or an ancestor warms its blended variant too, as a scene's warm
 * set does (`warmsBlended`).
 */
export function liveWarmContent(world: World): WarmContent {
  const meshes = new Map<string, WarmMesh>();
  const lightmaps = worldLightmaps(world);
  for (const r of world._componentsOfType(MeshRenderer)) {
    if (!r.isActiveAndEnabled) continue;
    const slots = r.materials.some(Boolean) ? [...r.materials] : null;
    const m: WarmMesh = { mesh: r.mesh, material: r.material, ...(slots ? { materials: slots } : {}), castShadows: r.castShadows, receiveShadows: r.receiveShadows, blended: scripted(r), ...lightmaps.warmFieldsOf(r) }; // ADR 0690 §7
    const key = warmMeshKey(m);
    const had = meshes.get(key);
    if (!had || (m.blended && !had.blended)) meshes.set(key, m);
  }
  const effects = new Map<unknown, WarmEffect>();
  for (const p of world._componentsOfType(ParticleSystem)) {
    if (!p.isActiveAndEnabled) continue;
    if (p.effect) effects.set(normalizeAssetPath(p.effect), normalizeAssetPath(p.effect));
    else if (p.embeddedEffect) effects.set(p.embeddedEffect, p.embeddedEffect);
  }
  // ADR 0785 §1.3: a probe a script made turns the receivers' variant on for every lit material.
  const planar = world._componentsOfType(PlanarReflectionProbe).some((p) => p.isActiveAndEnabled);
  return { meshes: [...meshes.values()], effects: [...effects.values()], worldUI: false, ...(planar ? { planar } : {}) };
}

/** Whether the renderer's node or an ancestor has a script (`warmsBlended` over its components' type ids). */
function scripted(r: MeshRenderer): boolean {
  for (let node: GameObject | null = r.node; node; node = node.parent) {
    if (warmsBlended(r._world._componentsOf(node.entity).map((c) => getComponentId(c.constructor as ComponentClass)))) return true;
  }
  return false;
}
