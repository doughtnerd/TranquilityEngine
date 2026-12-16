/**
 * Light cookies in lit materials on the Babylon backend (ADR 0785 §2.4, the forward light loop): every PBR material
 * carries this plugin, which compiles in while the scene has cookie lights (`setCookieLights`, the lighting rig each
 * frame). Turning it on or off recompiles lit materials once; which lights have which cookie is a uniform table.
 *
 * - **Where it multiplies:** at the `lightShadow` point (`pbrInjection.ts`), once per light of Babylon's unrolled loop,
 *   just after the light's diffuse, specular, clear coat, sheen and transmission are computed and before Babylon adds them
 *   to its totals: each is multiplied by the cookie's colour. The shadow is left alone (a cookie never changes what casts
 *   its shadow, §2.3), and IES, the cone and the falloff are already in them, so the three multiply. The contact-shadow
 *   plugin owns that point and appends this plugin's statement (`cookiePerLight`), as it does the cloud shadows'.
 * - **Which lights:** spot (a 2D cookie through the cone, Godot's projector), point (an octahedral square) and
 *   directional (tiled on the light's plane, HDRP's). A cookie light is one of the scene's own lights, never in the
 *   clustered container (it can't carry per-light textures; `lighting.ts`), so it has an index of its own.
 * - **The table:** per light index of the draw's mesh (its place in `lightSources`, at most 8), `COOKIE_ROW_VEC4S` vec4s
 *   (`writeCookieRow`): the atlas rectangle, the light's frame, its projection's parameters, and its mip range. Written
 *   for every draw in `hardBindForSubMesh`, as contact shadows' channel table is (`contactShadowMaterial.ts`).
 * - **The atlas:** one texture and one sampler for every cookie light (`cookieAtlas.ts`); Babylon's `projectionTexture`
 *   is never set.
 * - **Filtering:** the atlas is read at an explicit level (`textureSampleLevel` / `textureLod`), from the pixel's
 *   footprint on the cookie (the world position's screen derivatives pushed through the projection, taken once before
 *   the lights), so the read needs no derivatives inside the light loop, and the directional cookie's wrap (a `fract`
 *   inside its rectangle) picks its level from the unwrapped UV, without a seam (§2.3).
 *
 * Not public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { COOKIE_PROJECTIONS, type CookieRect } from "../lights/cookies";
import { shaderSource } from "../shaderSource/shaderSource";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** A cookie light's vec4s in the table (`writeCookieRow`). */
export const COOKIE_ROW_VEC4S = 5;
/** A cookie light's floats in the table. */
export const COOKIE_ROW_FLOATS = COOKIE_ROW_VEC4S * 4;
/** The most lights a material lights with (`maxSimultaneousLights`, `enginePbr.ts`): the table has a row for each. */
export const COOKIE_MATERIAL_LIGHTS = 8;

/** What a row says the light projects (its `r1.w`): 0 none. */
export const COOKIE_KINDS = Object.freeze({ none: 0, spot: 1, point: 2, directional: 3 });

/** How a cookie light is placed this frame: what `writeCookieRow` packs. Vectors are world space. */
export interface CookieLightPose {
  readonly kind: "spot" | "point" | "directional";
  /** The light's position (spot, point). */
  readonly origin: readonly [number, number, number];
  /** Unit axes of the light's node: X (the cookie's u), Y (its v) and Z (where a spot points). */
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  readonly forward: readonly [number, number, number];
  /** Spot: the cone's full angle in degrees (`Light.spotAngle`). */
  readonly spotAngle: number;
  /** Directional: metres per repeat (`Light.cookieSize`) and the shift in metres (`Light.cookieOffset`). */
  readonly size: readonly [number, number];
  readonly offset: readonly [number, number];
}

/**
 * One cookie light's row at `out[at…at + COOKIE_ROW_FLOATS)`:
 * - r0: the rectangle in atlas UV (x, y, width, height), `cookieRectUniform`'s;
 * - r1: the origin (spot, point) or (size x, size y, 0) (directional), and the kind (`COOKIE_KINDS`);
 * - r2: the right axis, and the rectangle's larger side in texels (the read's level);
 * - r3: the up axis, and the last level to read (the rectangle's `mips` − 1);
 * - r4: the forward axis and tan(half the cone) (spot), or (offset x / size x, offset y / size y, 0, 0) (directional:
 *   `cookieOffset` is metres, the projection adds repeats).
 */
export function writeCookieRow(out: Float32Array, at: number, pose: CookieLightPose, rect: CookieRect, atlasSize: number): void {
  out[at] = rect.x / atlasSize;
  out[at + 1] = rect.y / atlasSize;
  out[at + 2] = rect.width / atlasSize;
  out[at + 3] = rect.height / atlasSize;
  const directional = pose.kind === "directional";
  const sx = Math.max(1e-3, Math.abs(pose.size[0])) * (pose.size[0] < 0 ? -1 : 1);
  const sy = Math.max(1e-3, Math.abs(pose.size[1])) * (pose.size[1] < 0 ? -1 : 1);
  out[at + 4] = directional ? sx : pose.origin[0];
  out[at + 5] = directional ? sy : pose.origin[1];
  out[at + 6] = directional ? 0 : pose.origin[2];
  out[at + 7] = COOKIE_KINDS[pose.kind];
  out[at + 8] = pose.right[0];
  out[at + 9] = pose.right[1];
  out[at + 10] = pose.right[2];
  out[at + 11] = Math.max(rect.width, rect.height);
  out[at + 12] = pose.up[0];
  out[at + 13] = pose.up[1];
  out[at + 14] = pose.up[2];
  out[at + 15] = Math.max(0, rect.mips - 1);
  if (directional) {
    out[at + 16] = pose.offset[0] / sx;
    out[at + 17] = pose.offset[1] / sy;
    out[at + 18] = 0;
    out[at + 19] = 0;
  } else {
    out[at + 16] = pose.forward[0];
    out[at + 17] = pose.forward[1];
    out[at + 18] = pose.forward[2];
    out[at + 19] = Math.tan((Math.min(Math.max(pose.spotAngle, 1), 179) * Math.PI) / 360);
  }
}

/**
 * The cookie read's maths (ADR 0785 §2.3), in KSL with `COOKIE_PROJECTIONS`: from a row's five vec4s, the world position
 * and its screen derivatives, the atlas UV, the level to read it at, and whether the point takes the cookie (0 behind a
 * spot or off its cookie). Shared by the forward plugin and the fog's lights.
 *
 * - `KV2 mycoCookieLocalUv(r1, r2, r3, r4, p)`: the cookie UV at `p`, unwrapped (directional) or as the projection gives it.
 * - `KV4 mycoCookieLookup(r0, r1, r2, r3, r4, p, dpx, dpy)`: (atlas u, atlas v, level, inside). The level is the
 *   footprint of the pixel on the cookie in texels (log₂, from finite differences of the UV, or for a point light the
 *   angle the pixel spans, about 0.45 × the side texels a radian on the octahedral square), clamped to the rectangle's
 *   last mip.
 */
export const COOKIE_LOOKUP = shaderSource(
  COOKIE_PROJECTIONS,
  /* KSL */ `
FN(KV2, mycoCookieLocalUv, KV4 r1, KV4 r2, KV4 r3, KV4 r4, KV3 p) {
  if (r1.w > 2.5) {
    return mycoCookieDirectionalUv(p, KV3(r2.x, r2.y, r2.z), KV3(r3.x, r3.y, r3.z), KV2(r1.x, r1.y), KV2(r4.x, r4.y));
  }
  VAR(KV3, d) = p - KV3(r1.x, r1.y, r1.z);
  VAR(KV3, local) = KV3(dot(d, KV3(r2.x, r2.y, r2.z)), dot(d, KV3(r3.x, r3.y, r3.z)), dot(d, KV3(r4.x, r4.y, r4.z)));
  if (r1.w > 1.5) {
    return mycoCookiePointUv(local);
  }
  return mycoCookieSpotUv(local, r4.w);
}

FN(KV4, mycoCookieLookup, KV4 r0, KV4 r1, KV4 r2, KV4 r3, KV4 r4, KV3 p, KV3 dpx, KV3 dpy) {
  VAR(KV2, uv) = mycoCookieLocalUv(r1, r2, r3, r4, p);
  VAR(KF, inside) = 1.0;
  VAR(KF, foot) = 0.0;
  if (r1.w > 1.5 && r1.w < 2.5) {
    VAR(KF, dist) = max(length(p - KV3(r1.x, r1.y, r1.z)), 0.0001);
    foot = max(length(dpx), length(dpy)) / dist * 0.45;
    uv = clamp(uv, KV2(0.0), KV2(0.99999));
  } else {
    VAR(KV2, ux) = mycoCookieLocalUv(r1, r2, r3, r4, p + dpx) - uv;
    VAR(KV2, uy) = mycoCookieLocalUv(r1, r2, r3, r4, p + dpy) - uv;
    foot = max(length(ux), length(uy));
    if (r1.w < 1.5) {
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        inside = 0.0;
      }
      uv = clamp(uv, KV2(0.0), KV2(0.99999));
    }
  }
  VAR(KF, lod) = clamp(log2(max(foot * r2.w, 0.000001)), 0.0, r3.w);
  VAR(KV2, a) = mycoCookieAtlasUv(uv, r0);
  return KV4(a.x, a.y, lod, inside);
}
`,
);

/** The atlas's sampler name in the material. */
const ATLAS = "mycoCookieAtlas";
/** The table's uniform name. */
const TABLE = "mycoCookies";

/** A scene's cookie lights this frame: each one's Babylon light and row (the first `count`), and the atlas. */
interface CookieState {
  count: number;
  readonly lights: unknown[];
  /** What each light stands for (the `Light` component), for the fog, which knows components, not Babylon lights. */
  readonly owners: unknown[];
  rows: Float32Array;
  atlas: BaseTexture | null;
  placeholder: RawTexture | null;
}

const states = new WeakMap<Scene, CookieState>();

function stateOf(scene: Scene): CookieState {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { count: 0, lights: [], owners: [], rows: new Float32Array(0), atlas: null, placeholder: null }));
  return s;
}

/**
 * @internal The lighting rig, each frame: the atlas and the cookie lights (`lights[i]`'s row at `rows[i ×
 * COOKIE_ROW_FLOATS]`, the first `count`). Going from none to some, or back, marks the scene's materials dirty so they
 * compile the plugin in or out; otherwise only the table each draw writes changes. The rows are copied. `owners[i]`
 * (optional) is what `lights[i]` stands for, which `cookieOf` also finds it by.
 */
export function setCookieLights(scene: Scene, atlas: BaseTexture | null, lights: readonly unknown[], rows: Float32Array, count: number, owners?: readonly unknown[]): void {
  const s = stateOf(scene);
  const was = s.count > 0;
  s.count = atlas ? count : 0;
  s.atlas = atlas;
  if (s.rows.length < count * COOKIE_ROW_FLOATS) s.rows = new Float32Array(Math.max(count, 8) * COOKIE_ROW_FLOATS);
  for (let i = 0; i < s.count; i++) {
    s.lights[i] = lights[i];
    s.owners[i] = owners?.[i] ?? null;
  }
  s.lights.length = s.count;
  s.owners.length = s.count;
  for (let i = 0, n = s.count * COOKIE_ROW_FLOATS; i < n; i++) s.rows[i] = rows[i]!;
  if (was !== s.count > 0) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal Light `light`'s cookie this frame (a Babylon light, or the owner it was set with), for the fog's lights
 * (ADR 0785 §2.4): its row's place in `cookieTable`'s rows (× `COOKIE_ROW_FLOATS`), or −1 without one.
 */
export function cookieOf(scene: Scene, light: unknown): number {
  const s = states.get(scene);
  if (!s || !light) return -1;
  for (let i = 0; i < s.count; i++) if (s.lights[i] === light || s.owners[i] === light) return i;
  return -1;
}

/** @internal The scene's cookie rows (`setCookieLights`) and its atlas, for the fog. */
export function cookieTable(scene: Scene): { readonly rows: Float32Array; readonly atlas: BaseTexture | null } {
  return stateOf(scene);
}

/** A white texel (no cookie), bound while a material compiled with cookies draws before the scene has an atlas. */
function placeholder(scene: Scene, s: CookieState): RawTexture {
  if (!s.placeholder) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    s.placeholder.name = "myco.cookiesNone";
  }
  return s.placeholder;
}

class CookieDefines extends MaterialDefines {
  MYCO_COOKIES = false;
}

/** The function that reads light {X}'s cookie, after the KSL: a language's texture read. */
const WGSL_READ = `fn mycoCookie(r0: vec4f, r1: vec4f, r2: vec4f, r3: vec4f, r4: vec4f, p: vec3f, dpx: vec3f, dpy: vec3f) -> vec3f {
  let l = mycoCookieLookup(r0, r1, r2, r3, r4, p, dpx, dpy);
  return mycoCookieValue(textureSampleLevel(${ATLAS}, ${ATLAS}Sampler, l.xy, l.z)) * l.w;
}`;
const GLSL_READ = `vec3 mycoCookie(vec4 r0, vec4 r1, vec4 r2, vec4 r3, vec4 r4, vec3 p, vec3 dpx, vec3 dpy) {
  vec4 l = mycoCookieLookup(r0, r1, r2, r3, r4, p, dpx, dpy);
  return mycoCookieValue(textureLod(${ATLAS}, l.xy, l.z)) * l.w;
}`;

const definitions = (wgsl: boolean): string =>
  wgsl
    ? `#ifdef MYCO_COOKIES\nvar ${ATLAS}Sampler: sampler;\nvar ${ATLAS}: texture_2d<f32>;\n${COOKIE_LOOKUP.text("wgsl")}\n${WGSL_READ}\n#endif\n`
    : `#ifdef MYCO_COOKIES\nuniform sampler2D ${ATLAS};\n${COOKIE_LOOKUP.text("glsl")}\n${GLSL_READ}\n#endif\n`;

// The world position's screen derivatives, once, before the lights (outside the loop's branches).
const WGSL_BEFORE_LIGHTS = "#ifdef MYCO_COOKIES\nlet mycoCookieDpx = dpdx(fragmentInputs.vPositionW);\nlet mycoCookieDpy = dpdy(fragmentInputs.vPositionW);\n#endif\n";
const GLSL_BEFORE_LIGHTS = "#ifdef MYCO_COOKIES\nvec3 mycoCookieDpx = dFdx(vPositionW);\nvec3 mycoCookieDpy = dFdy(vPositionW);\n#endif\n";

/** Light {X}'s row, vec4 `k`, as the language reads the table. */
const row = (wgsl: boolean, k: number): string => (wgsl ? `uniforms.${TABLE}[{X} * ${COOKIE_ROW_VEC4S} + ${k}]` : `${TABLE}[{X} * ${COOKIE_ROW_VEC4S} + ${k}]`);

/**
 * @internal Light {X}'s statement at the `lightShadow` point (see the module). The contact-shadow plugin, which owns the
 * point, appends it (compiled out without `MYCO_COOKIES`).
 */
export function cookiePerLight(language: "wgsl" | "glsl"): string {
  const wgsl = language === "wgsl";
  const rows = [0, 1, 2, 3, 4].map((k) => row(wgsl, k)).join(", ");
  const p = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  const v4 = wgsl ? "vec4f" : "vec4";
  return [
    "#ifdef MYCO_COOKIES",
    `if (${row(wgsl, 1)}.w > 0.5) {`,
    `${wgsl ? "let" : "vec3"} mycoCk = mycoCookie(${rows}, ${p}, mycoCookieDpx, mycoCookieDpy);`,
    "info.diffuse *= mycoCk;",
    "#ifdef SPECULARTERM",
    "info.specular *= mycoCk;",
    "#endif",
    "#ifdef CLEARCOAT",
    `info.clearCoat = ${v4}(info.clearCoat.rgb * mycoCk, info.clearCoat.a);`,
    "#endif",
    "#ifdef SHEEN",
    `info.sheen = ${v4}(info.sheen.rgb * mycoCk, info.sheen.a);`,
    "#endif",
    "#ifdef SS_TRANSLUCENCY",
    "info.diffuseTransmission *= mycoCk;",
    "#endif",
    "}",
    "#endif",
  ].join("\n");
}

/** @internal Light cookies on one PBR material (ADR 0785 §2.4). */
export class MycoCookiePlugin extends MycoMaterialPlugin {
  /** The table this draw writes: a row per light index of the mesh. */
  private readonly table = new Float32Array(COOKIE_MATERIAL_LIGHTS * COOKIE_ROW_FLOATS);

  constructor(material: PBRMaterial) {
    super(material, "MycoCookies", 238, new CookieDefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoCookiePlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: CookieDefines, scene: Scene, _mesh: AbstractMesh): void {
    defines.MYCO_COOKIES = !drawsGeometryOnly(scene) && (states.get(scene)?.count ?? 0) > 0;
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_COOKIES ? 1 : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(ATLAS);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string; arraySize: number }[]; fragment: string } {
    return { ubo: [{ name: TABLE, size: 4, type: "vec4", arraySize: COOKIE_MATERIAL_LIGHTS * COOKIE_ROW_VEC4S }], fragment: "" };
  }

  /** Every draw: the atlas, and each of this mesh's light indices' row (kind 0 for lights without a cookie). */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!(subMesh?.materialDefines as CookieDefines | null)?.MYCO_COOKIES) return;
    const s = stateOf(scene);
    const t = this.table;
    const sources = subMesh.getMesh().lightSources;
    const n = Math.min(sources.length, COOKIE_MATERIAL_LIGHTS);
    for (let i = 0; i < COOKIE_MATERIAL_LIGHTS; i++) {
      const at = i * COOKIE_ROW_FLOATS;
      t[at + 7] = 0;
      if (i >= n) continue;
      const light = sources[i];
      for (let j = 0; j < s.count; j++) {
        if (s.lights[j] !== light) continue;
        const from = j * COOKIE_ROW_FLOATS;
        for (let k = 0; k < COOKIE_ROW_FLOATS; k++) t[at + k] = s.rows[from + k]!;
        break;
      }
    }
    ubo.updateFloatArray(TABLE, t);
    ubo.setTexture(ATLAS, s.atlas ?? placeholder(scene, s));
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: definitions(wgsl),
      CUSTOM_FRAGMENT_BEFORE_LIGHTS: wgsl ? WGSL_BEFORE_LIGHTS : GLSL_BEFORE_LIGHTS,
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene has cookie lights).
const registerCookies = (): void => RegisterMaterialPlugin("MycoCookies", (material: Material) => (material instanceof PBRMaterial ? new MycoCookiePlugin(material) : null));
registerCookies();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerCookies);
