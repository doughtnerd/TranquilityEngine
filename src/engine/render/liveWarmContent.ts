/**
 * ADR 0614/0615: what a World shows now, as warm content: its enabled MeshRenderers and the particle effects its
 * ParticleSystems play. Activation warms what of it no warm-up drew yet: content that scripts made in `start()`
 * (the pirates sample's buoys), which no scene file names, so no load's warm set had it. No renderer types.
 */
import type { World } from "../core/World";
import { normalizeAssetPath } from "../scene/assetPath";
import type { WarmContent, WarmEffect, WarmMesh } from "../scene/warmUp";
import { MeshRenderer, ParticleSystem } from "./components";

/** @internal The warm content of what `world` shows now (meshes deduplicated by what they draw). */
export function liveWarmContent(world: World): WarmContent {
  const meshes = new Map<string, WarmMesh>();
  for (const r of world._componentsOfType(MeshRenderer)) {
    if (!r.isActiveAndEnabled) continue;
    const slots = r.materials.some(Boolean) ? [...r.materials] : null;
    const m: WarmMesh = { mesh: r.mesh, material: r.material, ...(slots ? { materials: slots } : {}), castShadows: r.castShadows, receiveShadows: r.receiveShadows, blended: false };
    meshes.set(`${m.mesh}|${m.material}|${slots?.join(",") ?? ""}|${m.castShadows}|${m.receiveShadows}`, m);
  }
  const effects = new Map<unknown, WarmEffect>();
  for (const p of world._componentsOfType(ParticleSystem)) {
    if (!p.isActiveAndEnabled) continue;
    if (p.effect) effects.set(normalizeAssetPath(p.effect), normalizeAssetPath(p.effect));
    else if (p.embeddedEffect) effects.set(p.embeddedEffect, p.embeddedEffect);
  }
  return { meshes: [...meshes.values()], effects: [...effects.values()], worldUI: false };
}
