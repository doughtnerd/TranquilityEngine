// The `particles` builtin (ADR 0827 §2.3): the particle player (`BabylonParticles`, ADR 0057, 0153) as a feature, with its
// host made from the renderer's core host (ADR 0154), as the Particles plugin built it: the editor's preview arrives as
// render policy, and the feature answers the renderer's generic hooks (warm items, a drawn object's description, its
// diagnostics). Loaded by `hostBuiltins.ts` on first need.
import type { Component } from "../../core/Component";
import { PARTICLE_SCALE } from "../../core/graphics";
import type { World } from "../../core/World";
import { _worldRaycast } from "../../core/worldServices";
import { normalizeAssetPath } from "../../scene/assetPath";
import type { WarmContent, WarmEffect } from "../../scene/warmUp";
import { ParticleSystem } from "../components";
import { Graphics } from "../Graphics";
import type { ParticleStats } from "../RenderSurface";
import { OriginFollower, renderSpace } from "../renderOrigin";
import { facade, type BuiltinMaker } from "./builtinFacade";
import type { BabylonFeature, BabylonFeatureHost, DrawnDescription } from "./feature";
import { BabylonParticles, type BabylonParticleHost } from "./particles";
import { WARM_PREFIX, type WarmCustom, type WarmItem } from "./warmUp";

/** The particle player's host, from the renderer's core host. */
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

/** The particle player as a feature: the editor's preview (restarts) is render policy, read each sync. */
class ParticlesDrawer implements BabylonFeature {
  private readonly particles: BabylonParticles;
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

/** @internal */
export const make: BuiltinMaker<"particles"> = ({ babylon: host }) => facade(host, new ParticlesDrawer(particleHost(host)));
