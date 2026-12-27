/**
 * @internal The clouds' shadow map read on every lit surface, as a plugin of the render core (task D5a): the port of
 * `render/babylon/cloudShadowMaterial.ts` (ADR 0723), and the first plugin with values and a texture of its own.
 *
 * - **What it computes.** A fragment at world P is on the sun's ray from the ground point
 *   G = P.xz − sun.xz · P.y / sun.y, so it reads the map (the clouds' top-down light, a square of `extent` metres
 *   centred on `x`, `z`) at G; outside the map it takes the light at the camera. The result is in
 *   `cloud_shadow_lit`, in the colour pass.
 * - **What uses it: nothing yet.** Babylon's plugin multiplies the sun's own shadow by it at `lightShadow`, a lighting
 *   slot, which the core's templates have no point for until CM4 (task D5b). Then one more entry of this contribution
 *   does it (`if (light.index == …) { … *= cloud_shadow_lit; }`), and this layer is registered by whoever draws the
 *   core's clouds (task D12), which has the map. Until then no part registers it and no picture has it.
 * - **Difference from Babylon's.** There the mesh's `receiveShadows` compiles it in; here a layer is laid over
 *   materials, so a mesh that receives no shadow drawn with the same material must be told apart at `lightShadow`,
 *   where the light's own shadow is.
 *
 * Costs: while there is no map, no material has the code. A map that moves writes the materials' rows again
 * (`materialResolvers.ts`, layers' point 4), so one that follows the camera every frame costs that every frame: its
 * owner should move it in steps, or the values belong in the view (task D12 decides).
 *
 * Imports nothing of Babylon.
 */
import type { SlotContribution } from "../../feature/slots";
import type { MaterialFeatures, MaterialSource, MaterialTextureRef, PluginColumns } from "../frame/materialResolvers";
import { MATERIAL_SAMPLER } from "../abi";

/** The clouds' shadow map for the sun. */
export interface CloudShadowMap {
  /** The light let through to the ground, 0 to 1 in red. */
  readonly texture: MaterialTextureRef;
  /** The world x and z of its centre, in metres. */
  readonly x: number;
  readonly z: number;
  /** Metres a side. */
  readonly extent: number;
  /** The light let through at the camera, which anything outside the map takes. */
  readonly atCamera: number;
}

// `map`: the centre x and z, 1 / extent, 0. `sun`: sun.x / sun.y, sun.z / sun.y, the light at the camera, 0.
const DEFINITIONS = /* wgsl */ `
#ifdef TEMPLATE_COLOUR
var<private> cloud_shadow_lit: f32 = 1.0;
#endif
`;
const BEFORE_LIGHTS = /* wgsl */ `
#ifdef TEMPLATE_COLOUR
let ground = surface.pos_w.xz - plugin.cloud_shadow.sun.xy * max(surface.pos_w.y, 0.0);
let at = (ground - plugin.cloud_shadow.map.xy) * plugin.cloud_shadow.map.z + 0.5;
let inside = all(at > vec2f(0.0)) && all(at < vec2f(1.0));
let read = textureSampleLevel(cloud_shadow_light, cloud_shadow_light_sampler, clamp(at, vec2f(0.0), vec2f(1.0)), 0.0).r;
cloud_shadow_lit = select(plugin.cloud_shadow.sun.z, read, inside);
#endif
`;

const CONTRIBUTION: SlotContribution = {
  owner: "cloud_shadow",
  uniforms: [
    { name: "map", type: "vec4f" },
    { name: "sun", type: "vec4f" },
  ],
  textures: [{ name: "light", dim: "2d" }],
  slots: [
    { slot: "fragment.definitions", wgsl: DEFINITIONS },
    { slot: "fragment.beforeLights", wgsl: BEFORE_LIGHTS },
  ],
};

/** The cloud shadows laid over every material while there is a map: give it to `registerMaterialFeatures`. */
export class CloudShadowLayer implements MaterialFeatures {
  readonly name = "cloud shadows";
  readonly plugin = CONTRIBUTION;
  version = 0;
  private map: CloudShadowMap | null = null;
  private readonly sun = new Float32Array(3);

  /** The map on the sun, and the direction towards it (unit length); null for either: no cloud shadow. */
  set(map: CloudShadowMap | null, towardSun: ArrayLike<number> | null): void {
    const next = towardSun === null ? null : map, before = this.map, sun = this.sun;
    const [x, y, z] = next === null ? [0, 0, 0] : [Math.fround(towardSun![0]!), Math.fround(towardSun![1]!), Math.fround(towardSun![2]!)];
    const same =
      next === null || before === null
        ? next === before
        : next.texture === before.texture && next.x === before.x && next.z === before.z && next.extent === before.extent && next.atCamera === before.atCamera && x === sun[0] && y === sun[1] && z === sun[2];
    if (same) return;
    this.map = next === null ? null : { ...next };
    sun[0] = x;
    sun[1] = y;
    sun[2] = z;
    this.version++;
  }

  claims(_source: MaterialSource): boolean {
    return this.map !== null;
  }

  write(_source: MaterialSource, out: PluginColumns): void {
    const map = this.map!, sun = this.sun;
    const height = Math.max(sun[1]!, 0.02); // a sun at the horizon: Babylon's bound
    out.set("map", [map.x, map.z, 1 / map.extent, 0]);
    out.set("sun", [sun[0]! / height, sun[2]! / height, map.atCamera, 0]);
    out.texture("light", map.texture, "data", MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V);
  }
}
