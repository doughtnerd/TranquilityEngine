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
 * - **Which lights:** spot (a 2D cookie through the cone, Godot's projector), point (an octahedral square),
 *   directional (tiled on the light's plane, HDRP's) and rectangle area lights, which emit theirs: Babylon's
 *   `emissionTexture` reads a whole texture, not an atlas rectangle, so the statement does the textured LTC fetch itself
 *   (`AREA_COOKIE_LOOKUP`, Heitz and Hill 2016 §6, as Godot's `area_lights_inc.glsl`): the diffuse lobe and the specular
 *   lobe each read the cookie's prefiltered chain where their footprint falls on the rectangle, and scale that lobe. A cookie light is one of the scene's own lights, never in the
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
import { AREA_COOKIE_LOOKUP, COOKIE_ROW_FLOATS, COOKIE_ROW_VEC4S } from "../lights/cookieRows";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

export { COOKIE_KINDS, COOKIE_LOOKUP, COOKIE_ROW_FLOATS, COOKIE_ROW_VEC4S, writeCookieRow, type CookieLightPose } from "../lights/cookieRows";

/** The most lights a material lights with (`maxSimultaneousLights`, `enginePbr.ts`): the table has a row for each. */
export const COOKIE_MATERIAL_LIGHTS = 8;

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

/** An area light's read: the cookie for one LTC lobe (`AREA_COOKIE_LOOKUP`), at its prefiltered level. */
const WGSL_AREA_READ = `fn mycoAreaCookie(toLight: vec3f, w: vec3f, h: vec3f, n: vec3f, v: vec3f, t1: vec4f, specular: f32, r0: vec4f, r2: vec4f, r3: vec4f) -> vec3f {
  let l = mycoAreaCookieLookup(toLight, w, h, n, v, t1, specular, r0, r2, r3);
  return mycoCookieValue(textureSampleLevel(${ATLAS}, ${ATLAS}Sampler, l.xy, l.z));
}`;
const GLSL_AREA_READ = `vec3 mycoAreaCookie(vec3 toLight, vec3 w, vec3 h, vec3 n, vec3 v, vec4 t1, float specular, vec4 r0, vec4 r2, vec4 r3) {
  vec3 l = mycoAreaCookieLookup(toLight, w, h, n, v, t1, specular, r0, r2, r3);
  return mycoCookieValue(textureLod(${ATLAS}, l.xy, l.z));
}`;

// AREA_COOKIE_LOOKUP carries COOKIE_LOOKUP.
const definitions = (wgsl: boolean): string =>
  wgsl
    ? `#ifdef MYCO_COOKIES\nvar ${ATLAS}Sampler: sampler;\nvar ${ATLAS}: texture_2d<f32>;\n${AREA_COOKIE_LOOKUP.text("wgsl")}\n${WGSL_READ}\n${WGSL_AREA_READ}\n#endif\n`
    : `#ifdef MYCO_COOKIES\nuniform sampler2D ${ATLAS};\n${AREA_COOKIE_LOOKUP.text("glsl")}\n${GLSL_READ}\n${GLSL_AREA_READ}\n#endif\n`;

// The world position's screen derivatives, once, before the lights (outside the loop's branches).
const WGSL_BEFORE_LIGHTS = "#ifdef MYCO_COOKIES\nlet mycoCookieDpx = dpdx(fragmentInputs.vPositionW);\nlet mycoCookieDpy = dpdy(fragmentInputs.vPositionW);\n#endif\n";
const GLSL_BEFORE_LIGHTS = "#ifdef MYCO_COOKIES\nvec3 mycoCookieDpx = dFdx(vPositionW);\nvec3 mycoCookieDpy = dFdy(vPositionW);\n#endif\n";

/** Light {X}'s row, vec4 `k`, as the language reads the table. */
const row = (wgsl: boolean, k: number): string => (wgsl ? `uniforms.${TABLE}[{X} * ${COOKIE_ROW_VEC4S} + ${k}]` : `${TABLE}[{X} * ${COOKIE_ROW_VEC4S} + ${k}]`);

/**
 * @internal Light {X}'s statement at the `lightShadow` point (see the module). The contact-shadow plugin, which owns the
 * point, appends it (compiled out without `MYCO_COOKIES`).
 */
export function cookiePerLight(language: "wgsl" | "glsl", ubo: boolean): string {
  const wgsl = language === "wgsl";
  const rows = [0, 1, 2, 3, 4].map((k) => row(wgsl, k)).join(", ");
  const p = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  const v4 = wgsl ? "vec4f" : "vec4";
  const decl = wgsl ? "let" : "vec3";
  // An area light (its own branch of Babylon's loop): the light's rectangle from its uniforms, LTC1 as Babylon reads it.
  const light = (name: string): string => (ubo ? `light{X}.${name}` : `${name}{X}`);
  const t1uv = "LTCUv(normalW, viewDirectionW, roughness)";
  const t1 = wgsl ? `textureSampleLevel(areaLightsLTC1Sampler, areaLightsLTC1SamplerSampler, ${t1uv}, 0.0)` : `textureLod(areaLightsLTC1Sampler, ${t1uv}, 0.0)`;
  const area = (specular: string): string =>
    `mycoAreaCookie(${light("vLightData")}.xyz - ${p}, ${light("vLightWidth")}.xyz, ${light("vLightHeight")}.xyz, normalW, viewDirectionW, mycoCkT1, ${specular}, ${row(wgsl, 0)}, ${row(wgsl, 2)}, ${row(wgsl, 3)})`;
  return [
    "#ifdef MYCO_COOKIES",
    `if (${row(wgsl, 1)}.w > 0.5) {`,
    "#ifdef AREALIGHT{X}",
    `${wgsl ? "let" : "vec4"} mycoCkT1 = ${t1};`,
    `info.diffuse *= ${area("0.0")};`,
    "#ifdef SPECULARTERM",
    `info.specular *= ${area("1.0")};`,
    "#endif",
    "#else",
    `${decl} mycoCk = mycoCookie(${rows}, ${p}, mycoCookieDpx, mycoCookieDpy);`,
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
