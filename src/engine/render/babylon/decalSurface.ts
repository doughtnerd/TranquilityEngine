/**
 * The DBuffer read (ADR 0785 §6.5): opaque and cutout PBR materials load the packed DBuffer texel at their pixel (one
 * `texelFetch`/`textureLoad`, no sampler, `decalBuffer.ts`) and mix it into their surface before lighting, so a decal is
 * lit once, with the surface: its shadows, ambient occlusion, GI, reflections and fog are the surface's.
 *
 * - albedo, at Babylon's `CUSTOM_FRAGMENT_UPDATE_ALPHA` (just after the albedo block): `albedo × tint × w₀ + A`;
 * - normal, at `pbrInjection.ts`'s `surfaceNormal`: `normalize(N × w₁ + Nd)`;
 * - metallic and roughness, at Babylon's `CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS` (inside the reflectivity block,
 *   after its maps), and ambient occlusion before the geometry info block (the first code that reads it):
 *   `(metallic, AO, roughness) × w₂ + Md`.
 *
 * These are Godot's mixes in premultiplied form (`servers/rendering/renderer_rd/shaders/forward_clustered/
 * scene_forward_clustered.glsl:1614` albedo, `:1628` normal, `:1638-1640` ORM).
 *
 * The read is compiled into every opaque and cutout PBR material of a scene once its decals feature loads (the plugin is
 * put on its materials then and on every one made after), so decals coming and going never recompile: without a DBuffer
 * this frame the material binds the 1 × 1 neutral texel. Transparent and transmissive surfaces don't read it (no
 * geometry-pass depth under them, 0779 §4), nor the decal boxes, nor the geometry pass (it writes the surface the
 * resolve then patches).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { DBUFFER_KSL, DBUFFER_SOURCE } from "../decalPacking";
import { dbufferNeutral, dbufferPacked } from "./decalBuffer";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import type { SlotContribution } from "../feature/slots";
import { surfaceOfMaterial } from "./queues";

const PLUGIN_NAME = "MycoDecalSurface";
/** The packed DBuffer's sampler name: a view texture (`viewValues.ts`'s `mycoDecal…`), bound per camera. */
const TEXTURE = "mycoDecalDBuffer";
const DEFINE = "MYCO_DBUFFER_READ";
const GUARD = `#if defined(${DEFINE}) && !defined(PREPASS)`;

const guarded = (code: string): string => `\n${GUARD}\n${code}\n#endif\n`;

/** The read's code in one language (see the file comment), by where it goes. */
function surfaceParts(language: "glsl" | "wgsl") {
  const glsl = language === "glsl";
  const { albedo, tint, normal, mask } = DBUFFER_KSL;
  const definitions = glsl
    ? ["precision highp int;", `uniform highp usampler2D ${TEXTURE};`, DBUFFER_SOURCE.text("glsl"), "vec4 mycoDbAlbedoW;", "vec3 mycoDbTint;", "vec4 mycoDbNormalW;", "vec4 mycoDbMaskW;"]
    : [
        `var ${TEXTURE}: texture_2d<u32>;`,
        DBUFFER_SOURCE.text("wgsl"),
        "var<private> mycoDbAlbedoW: vec4f = vec4f(0.0, 0.0, 0.0, 1.0);",
        "var<private> mycoDbTint: vec3f = vec3f(1.0);",
        "var<private> mycoDbNormalW: vec4f = vec4f(0.0, 0.0, 0.0, 1.0);",
        "var<private> mycoDbMaskW: vec4f = vec4f(0.0, 0.0, 0.0, 1.0);",
      ];
  // The texel at the pixel, held to the texture (the neutral one is 1 × 1).
  const load = glsl
    ? [
        "{",
        `  ivec2 mycoDbSize = textureSize(${TEXTURE}, 0);`,
        `  highp uvec4 mycoDbWords = texelFetch(${TEXTURE}, min(ivec2(gl_FragCoord.xy), mycoDbSize - ivec2(1)), 0);`,
        `  mycoDbAlbedoW = ${albedo}(mycoDbWords.x);`,
        `  mycoDbTint = ${tint}(mycoDbWords.y);`,
        `  mycoDbNormalW = ${normal}(mycoDbWords.y, mycoDbWords.z);`,
        `  mycoDbMaskW = ${mask}(mycoDbWords.w);`,
        "}",
      ]
    : [
        "{",
        `  let mycoDbSize = vec2i(textureDimensions(${TEXTURE}, 0));`,
        `  let mycoDbWords = textureLoad(${TEXTURE}, min(vec2i(fragmentInputs.position.xy), mycoDbSize - vec2i(1)), 0);`,
        `  mycoDbAlbedoW = ${albedo}(mycoDbWords.x);`,
        `  mycoDbTint = ${tint}(mycoDbWords.y);`,
        `  mycoDbNormalW = ${normal}(mycoDbWords.y, mycoDbWords.z);`,
        `  mycoDbMaskW = ${mask}(mycoDbWords.w);`,
        "}",
      ];
  const v2 = glsl ? "vec2" : "vec2f";
  const v3 = glsl ? "vec3" : "vec3f";
  return {
    definitions: guarded(definitions.join("\n")),
    begin: guarded(load.join("\n")),
    albedo: guarded("surfaceAlbedo = surfaceAlbedo * mycoDbTint * mycoDbAlbedoW.w + mycoDbAlbedoW.rgb;"),
    metallicRoughness: guarded(`metallicRoughness = ${v2}(metallicRoughness.r * mycoDbMaskW.w + mycoDbMaskW.x, metallicRoughness.g * mycoDbMaskW.w + mycoDbMaskW.z);`),
    normal: guarded("normalW = normalize(normalW * mycoDbNormalW.w + mycoDbNormalW.xyz);"),
    // AO: before the geometry info block, the first code after the reflectivity block's AO that reads it. Babylon names no
    // point there (no slot is there either); the replacement restates the match after the code and ends the code with a newline.
    aoPattern: glsl ? "!(float\\s+NdotVUnclamped\\s*=)" : "!(var\\s+NdotVUnclamped\\s*:\\s*f32\\s*=)",
    ao: `${guarded(`aoOut.ambientOcclusionColor = aoOut.ambientOcclusionColor * mycoDbMaskW.w + ${v3}(mycoDbMaskW.y);`)}$1`,
  };
}

const CODE = { glsl: surfaceParts("glsl"), wgsl: surfaceParts("wgsl") };

/** Whether `material` reads the DBuffer: an opaque or cutout surface that isn't a decal box. */
function reads(material: Material): boolean {
  const s = surfaceOfMaterial(material);
  return s.kind !== "transparent" && !s.transmissive && !material.pluginManager?.getPlugin("MycoDecal");
}

/** @internal The DBuffer read on one PBR material (see the file comment). */
export class MycoDecalSurfacePlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, PLUGIN_NAME, 245, { [DEFINE]: false });
    this.register();
  }

  override getClassName(): string {
    return "MycoDecalSurfacePlugin";
  }

  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, unknown>)[DEFINE] = reads(this._material);
  }

  /** It binds the view's texture only (ADR 0735). */
  override keptValues(): void {}

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>)[DEFINE] ? 1 : 0;
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    ubo.setTexture(TEXTURE, dbufferPacked(scene, scene.activeCamera) ?? dbufferNeutral(scene));
  }

  override slotContribution(): SlotContribution {
    const { wgsl, glsl } = CODE;
    return {
      owner: this.name,
      textures: [{ name: TEXTURE, dim: "2d" }],
      slots: [
        { slot: "fragment.definitions", wgsl: wgsl.definitions, glsl: glsl.definitions },
        { slot: "fragment.begin", wgsl: wgsl.begin, glsl: glsl.begin },
        { slot: "fragment.alpha", wgsl: wgsl.albedo, glsl: glsl.albedo },
        { slot: "fragment.metallicRoughness", wgsl: wgsl.metallicRoughness, glsl: glsl.metallicRoughness },
        { slot: "surfaceNormal", wgsl: wgsl.normal },
      ],
    };
  }

  /**
   * The contribution's entries with the occlusion's patch before the normal's, where it was. It restates a match Babylon
   * has no point at (`NdotVUnclamped`): no slot is there, so it stays here.
   */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const slots = super.getCustomCode(shaderType, shaderLanguage);
    if (!slots) return slots;
    const parts = shaderLanguage === ShaderLanguage.WGSL ? CODE.wgsl : CODE.glsl;
    const entries = Object.entries(slots);
    const at = entries.findIndex(([key]) => key.startsWith("!"));
    entries.splice(at < 0 ? entries.length : at, 0, [parts.aoPattern, parts.ao]);
    return Object.fromEntries(entries);
  }
}

/** The scenes whose decals feature is loaded: their PBR materials get the read. */
const readingScenes = new WeakSet<Scene>();
const register = (): void => RegisterMaterialPlugin(PLUGIN_NAME, (material: Material) => (material instanceof PBRMaterial && readingScenes.has(material.getScene()) ? new MycoDecalSurfacePlugin(material) : null));
let registered: Observer<AbstractEngine> | null = null;

/**
 * @internal ADR 0785 §6.5: from now on `scene`'s PBR materials read the DBuffer: the ones it has (marked to recompile
 * once) and every one made after.
 */
export function readDecalsOn(scene: Scene): void {
  if (!registered) {
    register();
    registered = EngineStore.OnEnginesDisposedObservable.add(register);
  }
  if (readingScenes.has(scene)) return;
  readingScenes.add(scene);
  for (const m of scene.materials) {
    if (!(m instanceof PBRMaterial) || m.pluginManager?.getPlugin(PLUGIN_NAME)) continue;
    new MycoDecalSurfacePlugin(m);
    m.markAsDirty(PBRMaterial.MiscDirtyFlag);
  }
}

/** @internal Materials made from now on don't read the DBuffer; those that do bind the neutral texel. */
export function stopReadingDecalsOn(scene: Scene): void {
  readingScenes.delete(scene);
}
