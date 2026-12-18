/**
 * Refraction for the transmissive queue (ADR 0779 §2 step 8): a transmissive PBR draw (glass, a graph with a Refraction
 * output) shows the camera's scene colour copy (`sceneColor`, the finished opaque image in a mip chain) bent through it,
 * instead of blending over the target unrefracted.
 *
 * - **The offset:** as HDRP's and Unreal's screen-space refraction with a thickness proxy. The view ray refracts at the
 *   surface (Snell, the material's IOR) and travels the material's thickness (`subSurface.maximumThickness`, metres) to
 *   a hit point; the copy is read where that point projects. A graph's Refraction output adds its own offset (a share of
 *   the view's size, along the fragment position's axes), as Godot's distortion does with `SCREEN_UV`.
 * - **The blur:** the copy's mip level from the roughness, as Godot 4's BaseMaterial3D refraction
 *   (`scene/resources/material.cpp`: `textureLod(screen_texture, ref_ofs, ROUGHNESS * 8.0)`).
 * - **The composite:** the draw's colour over what it refracts by its alpha (Godot: `ALBEDO *= 1 - ref_amount`, then
 *   `ALPHA = 1`): `rgb * a + behind * (1 - a)`, written opaque. Without an offset at level 0 that equals the blend it
 *   replaces, so glass whose thickness is ~0 looks as it did.
 * - **No copy:** a camera without one this frame (none in view yet, a probe or a pass of another size) binds a texel and
 *   draws as before, blended.
 *
 * Put on a material when it becomes transmissive (`attachRefraction`); its code compiles in while the material's draw is
 * in the transmissive queue (`queues.ts`), never in geometry-only passes.
 *
 * Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { queueOfDraw } from "./queues";
import { sceneColor } from "./sceneDepthRegistry";

const TEX = "mycoSceneColor";
/** Godot's level at roughness 1 (`ROUGHNESS * 8.0`), or the copy's coarsest when it has fewer. */
const MAX_LOD = 8;

class RefractionDefines extends MaterialDefines {
  MYCO_REFRACTION = false;
}

const placeholders = new WeakMap<Scene, RawTexture>();

/** A black texel, bound when there is no copy (the code then leaves the colour as it is). */
function placeholder(scene: Scene): RawTexture {
  let t = placeholders.get(scene);
  if (!t) {
    t = RawTexture.CreateRGBATexture(new Uint8Array([0, 0, 0, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    t.name = "myco.sceneColorNone";
    placeholders.set(scene, t);
  }
  return t;
}

/**
 * The refraction, in the language's terms. `mycoSceneColorInfo`: 1 / the target's size, whether a copy is bound, its
 * coarsest level used; `mycoRefraction`: IOR, thickness. The pixel offset divides the projected offset by the projected
 * position's change per pixel, so it holds whichever way the target's y runs; the derivatives come first, outside any
 * branch.
 */
const apply = (wgsl: boolean): string => {
  const v = (s: string) => (wgsl ? `uniforms.${s}` : s);
  const vec = (n: number) => (wgsl ? `vec${n}f` : `vec${n}`);
  const decl = (name: string, type: number, value: string) => (wgsl ? `let ${name} = ${value};` : `${type === 1 ? "float" : vec(type)} ${name} = ${value};`);
  const position = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  const fragCoord = wgsl ? "fragmentInputs.position.xy" : "gl_FragCoord.xy";
  const view = wgsl ? "scene.view" : "view";
  const projection = wgsl ? "scene.projection" : "projection";
  return `#ifdef MYCO_REFRACTION
{
${decl("mycoPv", 3, `(${view} * ${vec(4)}(${position}, 1.0)).xyz`)}
${decl("mycoNv", 3, `normalize((${view} * ${vec(4)}(normalW, 0.0)).xyz)`)}
${decl("mycoRay", 3, `refract(normalize(mycoPv), mycoNv, 1.0 / max(${v("mycoRefraction")}.x, 1.0))`)}
${decl("mycoC0", 4, `${projection} * ${vec(4)}(mycoPv, 1.0)`)}
${decl("mycoC1", 4, `${projection} * ${vec(4)}(mycoPv + mycoRay * ${v("mycoRefraction")}.y, 1.0)`)}
${decl("mycoN0", 2, "mycoC0.xy / mycoC0.w")}
${decl("mycoPerPixel", 2, `${vec(2)}(${wgsl ? "dpdx" : "dFdx"}(mycoN0.x), ${wgsl ? "dpdy" : "dFdy"}(mycoN0.y))`)}
${decl("mycoSafe", 2, `${wgsl ? "select(mycoPerPixel, vec2f(1e-6), abs(mycoPerPixel) < vec2f(1e-6))" : "mix(mycoPerPixel, vec2(1e-6), lessThan(abs(mycoPerPixel), vec2(1e-6)))"}`)}
${decl("mycoShift", 2, `(mycoC1.xy / mycoC1.w - mycoN0) / mycoSafe`)}
#ifdef UNLIT
${decl("mycoRough", 1, `0.0`)}
#else
${decl("mycoRough", 1, "reflectivityOut.roughness")}
#endif
if (${v("mycoSceneColorInfo")}.z > 0.5) {
${decl("mycoUv", 2, `clamp((${fragCoord} + mycoShift) * ${v("mycoSceneColorInfo")}.xy + ${wgsl ? "mycoRefractionOffset" : "vec2(0.0)"}, ${v("mycoSceneColorInfo")}.xy * 0.5, 1.0 - ${v("mycoSceneColorInfo")}.xy * 0.5)`)}
${decl("mycoBehind", 3, wgsl ? `textureSampleLevel(${TEX}, ${TEX}Sampler, mycoUv, mycoRough * ${v("mycoSceneColorInfo")}.w).rgb` : `textureLod(${TEX}, mycoUv, mycoRough * mycoSceneColorInfo.w).rgb`)}
finalColor = ${vec(4)}(finalColor.rgb * finalColor.a + mycoBehind * (1.0 - finalColor.a), 1.0);
}
}
#endif
`;
};

const WGSL_DEFINITIONS = `#ifdef MYCO_REFRACTION
var ${TEX}Sampler: sampler;
var ${TEX}: texture_2d<f32>;
var<private> mycoRefractionOffset: vec2f = vec2f(0.0);
#endif
`;
const GLSL_DEFINITIONS = `#ifdef MYCO_REFRACTION
uniform sampler2D ${TEX};
#endif
`;

/** @internal Refraction of the camera's scene colour copy through one transmissive PBR material (ADR 0779 §2 step 8). */
export class MycoRefractionPlugin extends MycoMaterialPlugin {
  /**
   * `thick`: the ray travels the material's thickness (`subSurface.maximumThickness`): glass. Without it (a graph, whose
   * thickness and IOR are per pixel and whose material fields are Babylon's defaults) only the graph's offset moves it.
   */
  constructor(
    material: PBRBaseMaterial,
    private thick = true,
  ) {
    super(material, "MycoRefraction", 242, new RefractionDefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoRefractionPlugin";
  }

  override prepareDefines(defines: RefractionDefines, scene: Scene, mesh: AbstractMesh): void {
    defines.MYCO_REFRACTION = !drawsGeometryOnly(scene) && queueOfDraw(mesh, this._material) === "transmissive";
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_REFRACTION ? 1 : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(TEX);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return {
      ubo: [
        { name: "mycoSceneColorInfo", size: 4, type: "vec4" },
        { name: "mycoRefraction", size: 4, type: "vec4" },
      ],
      fragment: "",
    };
  }

  /** Every draw: the camera's copy when the draw is into a target of its size, else a texel; the material's IOR and thickness. */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    if (!(subMesh?.materialDefines as RefractionDefines | null)?.MYCO_REFRACTION) return;
    const camera = scene.activeCamera as TargetCamera | null;
    const copy = camera ? sceneColor(scene, camera) : null;
    const w = engine.getRenderWidth(), h = engine.getRenderHeight();
    const fits = !!copy && copy.width === w && copy.height === h;
    ubo.updateFloat4("mycoSceneColorInfo", 1 / Math.max(1, w), 1 / Math.max(1, h), fits ? 1 : 0, fits ? Math.min(MAX_LOD, copy.levels - 1) : 0);
    const m = this._material as PBRBaseMaterial;
    ubo.updateFloat4("mycoRefraction", m.subSurface.indexOfRefraction, this.thick ? Math.max(0, m.subSurface.maximumThickness) : 0, 0, 0);
    ubo.setTexture(TEX, fits ? copy.texture : placeholder(scene));
  }

  /**
   * ADR 0735: the IOR and thickness are the material's own values; the scene colour copy and its size are the view's
   * (`viewValues.ts`), bound by the pass's first draw, so a later draw that keeps its values plays back.
   */
  override keptValues(put: (value: unknown) => void): void {
    const s = (this._material as PBRBaseMaterial).subSurface;
    put(this.thick);
    put(s.indexOfRefraction);
    put(s.maximumThickness);
  }

  /** A clone's plugin (Babylon's `_clonePlugins`) takes whether it refracts through the thickness. */
  override copyTo(plugin: MycoRefractionPlugin): void {
    plugin.thick = this.thick;
  }

  override serialize(): ReturnType<MycoMaterialPlugin["serialize"]> {
    return { ...super.serialize(), refractionThick: this.thick };
  }

  override parse(source: { refractionThick?: boolean }, scene: Scene, rootUrl: string): void {
    super.parse(source, scene, rootUrl);
    if (source.refractionThick !== undefined) this.thick = source.refractionThick;
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return { CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFINITIONS : GLSL_DEFINITIONS, CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: apply(wgsl) };
  }
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`).
RegisterClass("BABYLON.MycoRefractionPlugin", MycoRefractionPlugin);

/**
 * @internal Puts the refraction on `material` (once; a material already carrying it keeps its own). `thick`: it refracts
 * through the material's thickness (glass); otherwise by a graph's Refraction output alone.
 */
export function attachRefraction(material: PBRBaseMaterial, thick: boolean): void {
  if (material.pluginManager?.getPlugin("MycoRefraction")) return;
  new MycoRefractionPlugin(material, thick);
}
