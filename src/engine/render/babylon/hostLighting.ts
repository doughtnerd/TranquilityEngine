/**
 * @internal The render interface's lighting contribution and probe lookup on the Babylon backend (ADR 0827 §2.2, stage
 * (a)): `LightingHost` over the lighting rig (`BabylonLighting.contribute`, ADR 0252) and `ProbeLookup` over the
 * reflection probes (ADR 0130), with textures named by the handles of `hostTextures.ts`.
 *
 * - **Lighting.** The rig reads the fields it is given during the call and keeps the sun until its next resolve, so one
 *   contribution and one sun serve every call: a steady frame allocates nothing. A sky environment and a sun's cloud
 *   shadow are `TextureId`s resolved here (an array index). The neutral `LightDesc.cloudShadow` carries the map's
 *   texture alone; the map's centre, side and the light let through at the camera (Babylon's `CloudShadowMap`) are not
 *   in it yet, so a neutral feature's map is placed at the world origin, `CLOUD_SHADOW_EXTENT` a side, fully lit at the
 *   camera (the Sky builtin contributes its own, placed, through the rig directly).
 * - **Probes.** A hit's textures (the probe's cube, a neighbour's) are adopted, so the same probe always answers with
 *   the same id. The hit is one record reused for every lookup (copy what you keep), as is its blend.
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { CLOUD_SHADOW_EXTENT } from "../clouds/cloudFrame";
import type { TextureId } from "../feature/ids";
import type { LightingContribution, LightingHost, ProbeHit, ProbeLookup } from "../feature/services";
import type { BlendBox } from "../probeBoxes";
import type { CloudShadowMap } from "./cloudShadowMaterial";
import type { BabylonFeatureHost } from "./feature";
import type { LightingContribution as BabylonLightingContribution, LightingContributions } from "./lighting";

/** What lighting and probes need of the textures: a handle's texture, and a backend texture's handle. */
export interface HostTextureNames {
  get(t: TextureId): BaseTexture | null;
  adopt(texture: BaseTexture): TextureId;
}

/** A writable sun, cloud shadow map and contribution, reused for every call. */
interface Sun {
  direction: readonly number[];
  color: readonly number[];
  intensity: number;
  cloudShadow: CloudShadowMap | null | undefined;
}
interface CloudMap {
  texture: BaseTexture;
  x: number;
  z: number;
  extent: number;
  atCamera: number;
}

/** `LightingHost` over the rig. */
export function hostLighting(rig: LightingContributions, textures: HostTextureNames): LightingHost {
  const scratch: BabylonLightingContribution = { sun: undefined, skyEnvironment: undefined, skyFog: undefined };
  const sun: Sun = { direction: [], color: [], intensity: 0, cloudShadow: undefined };
  const map: CloudMap = { texture: null as unknown as BaseTexture, x: 0, z: 0, extent: CLOUD_SHADOW_EXTENT, atCamera: 1 };
  return {
    contribute(c: LightingContribution): void {
      scratch.sun = undefined;
      scratch.skyEnvironment = undefined;
      scratch.skyFog = c.skyFog;
      if (c.sun) {
        sun.direction = c.sun.direction;
        sun.color = c.sun.color;
        sun.intensity = c.sun.intensity;
        sun.cloudShadow = undefined;
        const cloud = c.sun.cloudShadow;
        if (cloud === null) sun.cloudShadow = null;
        else if (cloud !== undefined) {
          const texture = textures.get(cloud);
          if (texture) {
            map.texture = texture;
            sun.cloudShadow = map;
          } else sun.cloudShadow = null;
        }
        scratch.sun = sun;
      } else if (c.sun === null) scratch.sun = null;
      if (c.skyEnvironment === null) scratch.skyEnvironment = null;
      else if (c.skyEnvironment !== undefined) scratch.skyEnvironment = textures.get(c.skyEnvironment);
      rig.contribute(scratch);
    },
  };
}

/** A hit's blend as a record reused for every lookup. */
interface Blend {
  texture: TextureId;
  intensity: number;
  weight: number;
  box: BlendBox | null;
}
interface Hit {
  texture: TextureId;
  intensity: number;
  blend: Blend | null;
}

/** `ProbeLookup` over the reflection probes. */
export function hostProbes(probes: BabylonFeatureHost["probes"], textures: HostTextureNames): ProbeLookup {
  const hit: Hit = { texture: 0 as TextureId, intensity: 0, blend: null };
  const blend: Blend = { texture: 0 as TextureId, intensity: 0, weight: 0, box: null };
  return {
    get any() {
      return probes.any;
    },
    get version() {
      return probes.version;
    },
    lookup(x: number, y: number, z: number): ProbeHit | null {
      const h = probes.lookup(x, y, z);
      if (!h) return null;
      hit.texture = textures.adopt(h.texture);
      hit.intensity = h.intensity;
      hit.blend = null;
      if (h.blend) {
        blend.texture = textures.adopt(h.blend.texture);
        blend.intensity = h.blend.intensity;
        blend.weight = h.blend.weight;
        blend.box = h.blend.box;
        hit.blend = blend;
      }
      return hit;
    },
    reflected: (count) => probes.reflected(count),
  };
}
