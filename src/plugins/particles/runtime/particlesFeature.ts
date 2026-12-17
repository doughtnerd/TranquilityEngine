// The Particles plugin's render feature (ADR 0057, 0130, 0135): plays a World's ParticleSystems. Its
// own module, statically importing the particle player, so the renderer loads both together on first
// need (ADR 0083) through the loader the plugin registers. Only this feature uses `BabylonParticles`
// (the World adapter); it stays in the renderer folder because Babylon does (ADR 0075), and the effect
// player under it (`effectPlayer.ts`, ADR 0153) also plays the particle graph's preview and the thumbnails.
// ADR 0154: the renderer names nothing here. The factory builds the player's host from the renderer's
// core host, the editor's preview arrives as render policy, and the feature answers the renderer's
// generic hooks (warm items, a drawn object's description, its diagnostics).
import type { Component } from "../../../engine/core/Component";
import type { World } from "../../../engine/core/World";
import { _worldRaycast } from "../../../engine/core/worldServices";
import { PARTICLE_SCALE } from "../../../engine/core/graphics";
import type { WarmContent, WarmEffect } from "../../../engine/scene/warmUp";
import { ParticleSystem } from "../../../engine/render/components";
import { Graphics } from "../../../engine/render/Graphics";
import type { ParticleStats } from "../../../engine/render/RenderSurface";
import type { BabylonFeature, BabylonFeatureFactory, BabylonFeatureHost, DrawnDescription } from "../../../engine/render/babylon/feature";
import { BabylonParticles, type BabylonParticleHost } from "../../../engine/render/babylon/particles";
import { WARM_PREFIX, type WarmCustom, type WarmItem } from "../../../engine/render/babylon/warmUp";
import { normalizeAssetPath } from "../../../engine/scene/assetPath";
import { OriginFollower, renderSpace } from "../../../engine/render/renderOrigin";

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Particles plugin's counts (ADR 0057), once its feature has loaded. */
    particles?: ParticleStats;
  }
}

/** The particle player's host, from the renderer's core host (ADR 0130's model, ADR 0154). */
function particleHost(host: BabylonFeatureHost): BabylonParticleHost {
  return {
    scene: host.scene,
    particlePreview: () => host.policy().particlePreview,
    worldMatrix: (c) => {
      const e = c.node.entity;
      return renderSpace(host.world()!).matrix(host.world()!, e).subarray(e * 16, e * 16 + 16);
    },
    texture: (path) => host.materials.loadTexture(path),
    tierScale: () => PARTICLE_SCALE[Graphics.tier.particles],
    particleQuality: () => Graphics.tier.particles, // effect types cull by its level (ADR 0671)
    halfResParticles: () => Graphics.tier.halfResParticles, // half-res outputs draw half only where the tier allows (ADR 0673)
    sortOrder: (layer, order, y) => host.quads.place(layer, order, { y }), // 2D systems (ADR 0415, 0440): the one place rule (ADR 0450)
    materials2D: host.materials2D, // 2D systems' lighting (ADR 0415, 0418)
    warnOnce: (key, message) => host.warnOnce(key, message),
    material: (path) => host.materials.material(path), // shared with MeshRenderers; null while missing
    materialCopy: (path, name) => host.materials.copy(path, name), // soft and kernel particles (ADR 0126)
    // A World service that answers ray queries (3D physics, ADR 0135); null while the World has none
    raycast: (ox, oy, oz, dx, dy, dz, maxDistance) => {
      const world = host.world();
      const hit = world && _worldRaycast(world, { x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz }, maxDistance);
      return hit ? { point: [hit.point.x, hit.point.y, hit.point.z], normal: [hit.normal.x, hit.normal.y, hit.normal.z], distance: hit.distance } : null;
    },
  };
}

/**
 * @internal The particle player as a feature. The editor's preview (which nodes play, the playback,
 * the restart count) is render policy, read through the host each sync (ADR 0154).
 */
export class ParticlesFeature implements BabylonFeature {
  readonly particles: BabylonParticles;
  /** The preview's restart count already acted on. */
  private restarts: number;
  /** The render origin the particles' world-space state is in (ADR 0786 §3.2). */
  private readonly origin = new OriginFollower();

  constructor(private readonly host: BabylonParticleHost) {
    this.particles = new BabylonParticles(host);
    this.restarts = host.particlePreview()?.restarts ?? 0;
  }

  sync(world: World): void {
    const restarts = this.host.particlePreview()?.restarts ?? this.restarts;
    if (restarts !== this.restarts) {
      this.restarts = restarts;
      this.particles.restartAll(); // the overlay's Restart (ADR 0057)
    }
    const o = this.origin;
    if (o.follow(renderSpace(world).frame)) this.particles.rebase(o.dx, o.dy, o.dz);
    this.particles.sync(world._componentsOfType(ParticleSystem), world.time.deltaTime, world.time.unscaledDeltaTime);
  }

  release(c: Component): void {
    if (c instanceof ParticleSystem) this.particles.release(c);
  }

  /** One warm item per effect the content uses (ADR 0080): an effect player's warm state (its draws, drawn once). */
  warm(content: WarmContent): WarmItem[] {
    return content.effects.map((e) => this.warmEffect(e));
  }

  private warmEffect(effect: WarmEffect): WarmCustom {
    const name = `${WARM_PREFIX}particles:${typeof effect === "string" ? effect : "embedded"}`;
    return {
      key: typeof effect === "string" ? name : `${name}:${JSON.stringify(effect)}`,
      build: (_at, _position, camera) => this.particles.warm(effect, name, camera), // null while a texture or model is still loading
    };
  }

  /** `RenderDiagnostics.features.particles`. */
  diagnostics(): ParticleStats {
    return this.particles.state();
  }

  /** The particle effect that drew `drawn` (the variant report), naming its effect asset. */
  describe(drawn: object): DrawnDescription | null {
    const system = this.particles.ownerOf(drawn);
    if (!system) return null;
    // An effect asset is a warm item (ADR 0616 §3); an embedded effect (deprecated, ADR 0060) can't be recorded.
    return { node: system.node, what: `The particle effect of "${system.node.name}"`, ...(system.effect ? { asset: normalizeAssetPath(system.effect), warm: { effect: normalizeAssetPath(system.effect) } } : {}) };
  }

  dispose(): void {
    this.particles.dispose();
  }
}

/** @internal Builds the feature from the renderer's core services. */
export const createParticlesFeature: BabylonFeatureFactory = (host) => new ParticlesFeature(particleHost(host));
