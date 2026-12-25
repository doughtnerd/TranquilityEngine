/**
 * Disc and tube area lights on the Babylon backend (ADR 0785 §3.2). Every area light stays a Babylon `RectAreaLight`
 * (`MycoAreaLight`), so it keeps its light slot, its uniform block and the tier's `areaLights` cap; its shape rides in
 * that block (`vLightData.w`, which Babylon writes 0 and never reads for area lights), so the branch is on a uniform:
 * no define and no shader variant per shape.
 *
 * - **Where it shades:** at the `areaLighting` point (`pbrInjection.ts`), once per area light, right after Babylon's LTC
 *   evaluated the rectangle. For a disc or tube the plugin evaluates the shape's LTC integrals
 *   (`render/lights/areaShapes.ts`, KSL: Heitz and Hill 2017's disk, and their line integral as a thin cylinder) and
 *   replaces `preInfo.areaLightDiffuse` and `preInfo.areaLightSpecular`; Babylon's Fresnel terms (LTC2) and the rest of
 *   its area path (colour, specular colour, clear coat) apply as for a rectangle.
 * - **The frame:** as Babylon's `LTCEvaluate`: the shading point at the origin, its normal +Z, the view in the XZ plane;
 *   the inverse LTC matrix from Babylon's LTC1 table at (roughness, √(1 − N·V)) (`LTCUv`). Our Y axis is N × T1
 *   (right-handed, which the shape functions' one-sided tests assume); Babylon's is its negation, which the LTC matrix
 *   (symmetric in Y) doesn't see.
 * - **The axes:** Babylon's width edge runs along the node's −X (`lighting.ts`, `poseArea`), so the shape's X half-axis
 *   is `−vLightWidth`, its Y half-axis `vLightHeight`: a disc faces the node's +Z, a tube runs along X with radius
 *   `height / 2`.
 * - **Compiled in** while the scene has a lit disc or tube (`setAreaShapes`, the lighting rig each frame); a scene of
 *   rectangles compiles nothing more.
 * - **The light's uniforms are spelled as the shader has them:** `light{X}.vLightData` where the engine has uniform
 *   buffers (WebGPU, WebGL2), `vLightData{X}` where Babylon flattens them (no uniform buffers).
 *
 * Cost: a disc about a rectangle (one table read, the eigen-solve, no clipping); a tube about 60 % of one, plus two discs
 * where it is wider than a tenth of its length. Babylon's rectangle evaluation before it still runs (the point is after
 * it). Not public API (ADR 0010).
 */
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import { RectAreaLight } from "@babylonjs/core/Lights/rectAreaLight.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { AREA_SHAPE_FUNCTIONS, AREA_SHAPE_IDS, type AreaShape } from "../lights/areaShapes";
import { shaderSource } from "../shaderSource/shaderSource";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import type { SlotContribution } from "../feature/slots";

/** What Babylon's area light keeps to itself and this subclass reads. */
interface AreaInternals {
  _scene: Scene;
  _uniformBuffer: { updateFloat4(name: string, x: number, y: number, z: number, w: number, suffix?: string): void };
  _pointTransformedPosition: Vector3;
  _computeTransformedInformation(): boolean;
}

/**
 * @internal An area light with a shape (ADR 0785 §3): Babylon's rectangle light, whose `vLightData.w` carries
 * `AREA_SHAPE_IDS[shape]`. A rectangle writes what Babylon writes.
 */
export class MycoAreaLight extends RectAreaLight {
  /** `AREA_SHAPE_IDS` of its shape. */
  shapeId = 0;

  /** The shape, as `Light.areaShape` names it. */
  setShape(shape: AreaShape): void {
    this.shapeId = AREA_SHAPE_IDS[shape] ?? 0;
  }

  override transferToEffect(effect: Effect, lightIndex: string): RectAreaLight {
    super.transferToEffect(effect, lightIndex);
    if (this.shapeId === 0) return this;
    // Babylon's own position (floating origin applied), with the shape in w.
    const self = this as unknown as AreaInternals;
    const offset = self._scene.floatingOriginOffset;
    const p = self._computeTransformedInformation() ? self._pointTransformedPosition : this.position;
    self._uniformBuffer.updateFloat4("vLightData", p.x - offset.x, p.y - offset.y, p.z - offset.z, this.shapeId, lightIndex);
    return this;
  }
}

/** A scene's lit discs and tubes: whether there are any. */
const states = new WeakMap<Scene, { on: boolean }>();

/**
 * @internal The lighting rig, each frame: whether the scene lights with a disc or tube. Going from none to some, or back,
 * marks the scene's materials dirty so they compile the shapes in or out.
 */
export function setAreaShapes(scene: Scene, on: boolean): void {
  let s = states.get(scene);
  if (!s) {
    if (!on) return;
    states.set(scene, (s = { on: false }));
  }
  if (s.on === on) return;
  s.on = on;
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * The plugin's own KSL (beside the shapes'): `KV2 mycoAreaShape(shape, toLight, halfX, halfY, n, v, t1)`, the shape's
 * (diffuse, specular) form factors from world-space vectors (`toLight` the light's centre from the shading point, `n`
 * the normal, `v` toward the eye) and LTC1's texel `t1`.
 */
const AREA_SHAPE_ENTRY = shaderSource(
  AREA_SHAPE_FUNCTIONS,
  /* KSL */ `
FN(KV2, mycoAreaShape, KF shape, KV3 toLight, KV3 halfX, KV3 halfY, KV3 n, KV3 v, KV4 t1) {
  VAR(KV3, t) = v - n * dot(v, n);
  if (dot(t, t) < 0.00000001) {
    t = cross(n, KV3(0.0, 1.0, 0.0));
    if (dot(t, t) < 0.00000001) {
      t = cross(n, KV3(1.0, 0.0, 0.0));
    }
  }
  VAR(KV3, e1) = normalize(t);
  VAR(KV3, e2) = cross(n, e1);
  VAR(KV3, c) = KV3(dot(e1, toLight), dot(e2, toLight), dot(n, toLight));
  VAR(KV3, hx) = KV3(dot(e1, halfX), dot(e2, halfX), dot(n, halfX));
  VAR(KV3, hy) = KV3(dot(e1, halfY), dot(e2, halfY), dot(n, halfY));
  VAR(KM3, minv) = KM3(t1.x, 0.0, t1.y, 0.0, 1.0, 0.0, t1.z, 0.0, t1.w);
  return mycoAreaShapeLight(shape, minv, c, hx, hy);
}
`,
);

class AreaShapeDefines extends MaterialDefines {
  MYCO_AREA_SHAPES = false;
}

/** Light {X}'s uniform `name`, as the shader spells it with or without uniform buffers. */
const lightUniform = (name: string, ubo: boolean): string => (ubo ? `light{X}.${name}` : `${name}{X}`);

/** The `areaLighting` statement (see the module). */
function areaShapeCode(wgsl: boolean, ubo: boolean): string {
  const data = lightUniform("vLightData", ubo), width = lightUniform("vLightWidth", ubo), height = lightUniform("vLightHeight", ubo);
  const p = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  const uv = "LTCUv(normalW, viewDirectionW, roughness)";
  const t1 = wgsl ? `textureSampleLevel(areaLightsLTC1Sampler, areaLightsLTC1SamplerSampler, ${uv}, 0.0)` : `textureLod(areaLightsLTC1Sampler, ${uv}, 0.0)`;
  return [
    "#ifdef MYCO_AREA_SHAPES",
    `if (${data}.w > 0.5) {`,
    `${wgsl ? "let" : "vec2"} mycoAs = mycoAreaShape(${data}.w, ${data}.xyz - ${p}, -${width}.xyz, ${height}.xyz, normalW, viewDirectionW, ${t1});`,
    `preInfo.areaLightDiffuse = ${wgsl ? "vec3f" : "vec3"}(mycoAs.x);`,
    "#ifdef SPECULARTERM",
    `preInfo.areaLightSpecular = ${wgsl ? "vec3f" : "vec3"}(mycoAs.y);`,
    "#endif",
    "}",
    "#endif",
  ].join("\n");
}

/**
 * ADR 0811 §2: the area specular's Fresnel, F0·x + (F90 − F0)·y from LTC2's two terms, as Heitz's and three.js's rect
 * lights and Babylon's OpenPBR area path. Babylon's PBR function weighs them by the light's colour instead of F0 (three.js's
 * `material.specularColor` taken as the light's), then multiplies by that colour again: the specular grew with the square
 * of the light's intensity, harmless near 1 and hundreds of times too bright for a light in nits. Same text in both languages.
 */
const AREA_SPECULAR_FRESNEL = "reflectance0*info.areaLightFresnel.x+(reflectance90-reflectance0)*info.areaLightFresnel.y";

/** @internal Disc and tube area lights on one PBR material (ADR 0785 §3.2), and every area light's specular (ADR 0811 §2). */
export class MycoAreaShapePlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoAreaShapes", 237, new AreaShapeDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoAreaShapePlugin";
  }

  /** It binds nothing: the shape is in the light's own uniforms. */
  override keptValues(): void {}

  override prepareDefines(defines: AreaShapeDefines, scene: Scene, _mesh: AbstractMesh): void {
    defines.MYCO_AREA_SHAPES = !drawsGeometryOnly(scene) && !!states.get(scene)?.on;
  }

  override fragmentTextures(): number {
    return 0;
  }

  /**
   * The shape functions and the specular's Fresnel terms. The `areaLighting` statement below isn't here: it reads the area
   * light's own place, axes and shape (`vLightData`, `vLightWidth`, `vLightHeight`) and Babylon's LTC table, which the
   * slot's context (`LightCtx`, `AREA`) doesn't give (ADR 0827 §6.3, task D2), so a contribution can't declare it truthfully yet.
   */
  override slotContribution(): SlotContribution {
    return {
      owner: this.name,
      slots: [
        { slot: "fragment.definitions", wgsl: `#ifdef MYCO_AREA_SHAPES\n${AREA_SHAPE_ENTRY.text("wgsl")}\n#endif\n`, glsl: `#ifdef MYCO_AREA_SHAPES\n${AREA_SHAPE_ENTRY.text("glsl")}\n#endif\n` },
        { slot: "areaSpecularFresnel", wgsl: AREA_SPECULAR_FRESNEL, reads: ["area_fresnel", "reflectivity"] },
      ],
    };
  }

  /** The contribution's entries, with the `areaLighting` statement between the definitions and the Fresnel terms, where it was. */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const slots = super.getCustomCode(shaderType, shaderLanguage);
    if (shaderType !== "fragment" || !slots) return slots;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    const ubo = this._material.getScene().getEngine().supportsUniformBuffers;
    const { CUSTOM_FRAGMENT_DEFINITIONS, ...rest } = slots;
    return { CUSTOM_FRAGMENT_DEFINITIONS: CUSTOM_FRAGMENT_DEFINITIONS!, ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", { areaLighting: areaShapeCode(wgsl, ubo) }), ...rest };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene has a disc or tube).
const registerAreaShapes = (): void => RegisterMaterialPlugin("MycoAreaShapes", (material: Material) => (material instanceof PBRMaterial ? new MycoAreaShapePlugin(material) : null));
registerAreaShapes();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerAreaShapes);
