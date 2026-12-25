/**
 * Contact shadows in lit materials on the Babylon backend (ADR 0688): every PBR material carries this plugin, which
 * compiles in while the scene has contact-shadow lights (`setContactShadowLights`, the lighting rig each frame) and
 * the mesh receives shadows. Turning it on or off recompiles lit materials once; which lights hold the channels is a
 * uniform.
 *
 * - **Where it multiplies:** at the `lightShadow` point (`pbrInjection.ts`), once per light of Babylon's unrolled light
 *   loop, just after the light's `shadow` is computed (1 without a shadow map) and before Babylon multiplies the light's
 *   diffuse, specular, clear coat and sheen by it, so the mask darkens exactly what a shadow map would. The same code
 *   runs in WGSL and GLSL; light X's factor is the mask channel whose light index is X, else 1.
 * - **Which index is which light:** a light's index in the shader is its place in the mesh's `lightSources`, which
 *   differs per mesh, so the channel → light-index table (`mycoContactLights`, -1 for none) is written for every draw in
 *   `hardBindForSubMesh` (Babylon skips `bindForSubMesh` between draws of one material). Lights in the clustered
 *   container have no index of their own, so a Light with contact shadows stays out of it (`lighting.ts`).
 * - **Opaque draws only:** the mask is marched from the opaque depth, so a blended draw (water) would take the shadow of
 *   the surface behind it; blended materials compile without it, as Unreal's screen-space contact shadows skip
 *   translucency.
 * - **The mask:** the camera's `contactShadowMask` (`sceneDepthRegistry.ts`), fetched at each draw, read at the fragment's
 *   pixel. A draw into a target of another size (a probe, a half-res pass) or a camera without the pass gets a white
 *   texture and no channels.
 *
 * Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { CONTACT_SHADOW_CHANNELS } from "../lights/lightRules";
import { contactShadowMask } from "./sceneDepthRegistry";
import { cloudShadowPerLight } from "./cloudShadowMaterial";
import { cookiePerLight } from "./cookieLights";
import { drawsGeometryOnly } from "./geometryOnly";
import { manyLightsRatioPerLight } from "./manyLightsMaterial";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import { skinThickTransmissionPerLight } from "./skinMaterial";
import { drawTakesPart } from "./queues";
import { bindVirtualShadows, virtualShadowDefines, virtualShadowTextures, VSM_UNIFORMS, VSM_WGSL_BEFORE_LIGHTS, VSM_WGSL_DEFINITIONS, VSM_WGSL_SHADOW } from "./virtualShadowMaterial";
import type { SlotContribution } from "../feature/slots";

/** A scene's contact-shadow lights: each channel's Babylon light (the first `count`). */
interface ContactState {
  count: number;
  readonly lights: unknown[];
  placeholder: RawTexture | null;
}

const states = new WeakMap<Scene, ContactState>();

function stateOf(scene: Scene): ContactState {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { count: 0, lights: [], placeholder: null }));
  return s;
}

/**
 * @internal The lighting rig, each frame: the Babylon light holding each contact-shadow channel (the first `count` of
 * `lights`). Going from none to some, or back, marks the scene's materials dirty so they compile the plugin in or out;
 * otherwise only the table each draw writes changes.
 */
export function setContactShadowLights(scene: Scene, lights: readonly unknown[], count: number): void {
  const s = stateOf(scene);
  const was = s.count > 0;
  s.count = Math.min(CONTACT_SHADOW_CHANNELS, count);
  for (let c = 0; c < CONTACT_SHADOW_CHANNELS; c++) s.lights[c] = c < s.count ? lights[c] : null;
  if (was !== s.count > 0) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/** A white texel: every channel lit, for draws with no mask. */
function placeholder(scene: Scene, s: ContactState): RawTexture {
  if (!s.placeholder) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    s.placeholder.name = "myco.contactShadowsNone";
  }
  return s.placeholder;
}

class ContactShadowDefines extends MaterialDefines {
  MYCO_CONTACT_SHADOWS = false;
  // ADR 0782 §5: the sun's virtual shadow maps (`virtualShadowMaterial.ts`), WGSL only.
  MYCO_VSM = false;
  MYCO_VSM_DIRECT = false;
}

const MASK = "mycoContactMask";

const WGSL_DEFINITIONS = `#ifdef MYCO_CONTACT_SHADOWS
var ${MASK}Sampler: sampler;
var ${MASK}: texture_2d<f32>;
fn mycoContactFactor(index: f32, mask: vec4f, lights: vec4f) -> f32 {
  let m = select(vec4f(1.0), mask, abs(lights - vec4f(index)) < vec4f(0.5));
  return m.x * m.y * m.z * m.w;
}
#endif
`;
const WGSL_BEFORE_LIGHTS = `#ifdef MYCO_CONTACT_SHADOWS
let mycoContactDims = vec2f(textureDimensions(${MASK}));
let mycoContact = textureLoad(${MASK}, vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), mycoContactDims - 1.0)), 0);
#endif
`;
const WGSL_SHADOW = "#ifdef MYCO_CONTACT_SHADOWS\nshadow *= mycoContactFactor(f32({X}), mycoContact, uniforms.mycoContactLights);\n#endif";

const GLSL_DEFINITIONS = `#ifdef MYCO_CONTACT_SHADOWS
uniform sampler2D ${MASK};
float mycoContactFactor(float index, vec4 mask, vec4 lights) {
  vec4 m = mix(mask, vec4(1.0), step(vec4(0.5), abs(lights - vec4(index))));
  return m.x * m.y * m.z * m.w;
}
#endif
`;
const GLSL_BEFORE_LIGHTS = `#ifdef MYCO_CONTACT_SHADOWS
vec4 mycoContact = texelFetch(${MASK}, clamp(ivec2(gl_FragCoord.xy), ivec2(0), textureSize(${MASK}, 0) - 1), 0);
#endif
`;
const GLSL_SHADOW = "#ifdef MYCO_CONTACT_SHADOWS\nshadow *= mycoContactFactor(float({X}), mycoContact, mycoContactLights);\n#endif";

/** @internal Contact shadows on one PBR material (ADR 0688). */
export class MycoContactShadowPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoContactShadows", 240, new ContactShadowDefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoContactShadowPlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: ContactShadowDefines, scene: Scene, mesh: AbstractMesh): void {
    // Opaque draws only, as Unreal's screen-space contact shadows: the mask is marched from the opaque depth, so a
    // blended surface in front of it (water over the seabed) took the shadow of what lies behind it.
    defines.MYCO_CONTACT_SHADOWS = !drawsGeometryOnly(scene) && (states.get(scene)?.count ?? 0) > 0 && mesh.receiveShadows && drawTakesPart(mesh, this._material, "contactShadows");
    virtualShadowDefines(defines, scene, mesh, this._material);
  }

  override fragmentTextures(defines: MaterialDefines): number {
    const d = defines as unknown as ContactShadowDefines;
    return (d.MYCO_CONTACT_SHADOWS ? 1 : 0) + virtualShadowTextures(d);
  }

  override getUniforms(shaderLanguage?: ShaderLanguage): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    const ubo = [{ name: "mycoContactLights", size: 4, type: "vec4" }];
    // ADR 0782 §5: the virtual shadow maps' uniforms, WGSL only (GLSL keeps cascades).
    if (shaderLanguage === ShaderLanguage.WGSL) for (const name of VSM_UNIFORMS) ubo.push({ name, size: 4, type: "vec4" });
    return { ubo, fragment: "" };
  }

  /** Every draw: the camera's mask, and which of this mesh's light indices each channel's light holds. */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    const defines = subMesh?.materialDefines as ContactShadowDefines | null;
    if (defines) bindVirtualShadows(ubo, scene, engine, subMesh, defines);
    if (!defines?.MYCO_CONTACT_SHADOWS) return;
    const s = stateOf(scene);
    const camera = scene.activeCamera as TargetCamera | null;
    const mask = camera ? contactShadowMask(scene, camera) : null;
    const fits = !!mask && mask.width === engine.getRenderWidth() && mask.height === engine.getRenderHeight();
    let l0 = -1, l1 = -1, l2 = -1, l3 = -1;
    if (fits) {
      const sources = subMesh.getMesh().lightSources;
      for (let i = 0; i < sources.length; i++) {
        const light = sources[i];
        if (s.count > 0 && light === s.lights[0]) l0 = i;
        else if (s.count > 1 && light === s.lights[1]) l1 = i;
        else if (s.count > 2 && light === s.lights[2]) l2 = i;
        else if (s.count > 3 && light === s.lights[3]) l3 = i;
      }
    }
    ubo.updateFloat4("mycoContactLights", l0, l1, l2, l3);
    ubo.setTexture(MASK, fits ? mask.texture : placeholder(scene, s));
  }

  /**
   * The mask and the plugin's own definitions and statements (ADR 0827 §6.2). The uniforms stay in `getUniforms`: the
   * virtual shadow maps' are WGSL only, and a contribution's are the same in both languages.
   */
  override slotContribution(): SlotContribution {
    return {
      owner: this.name,
      textures: [{ name: MASK, dim: "2d" }],
      slots: [
        // ADR 0782 §5: the sun's virtual shadow maps are WebGPU only (WebGL2 keeps cascades), so GLSL gets none of their code.
        { slot: "fragment.definitions", wgsl: `${WGSL_DEFINITIONS}${VSM_WGSL_DEFINITIONS}`, glsl: GLSL_DEFINITIONS },
        { slot: "fragment.beforeLights", wgsl: `${WGSL_BEFORE_LIGHTS}${VSM_WGSL_BEFORE_LIGHTS}`, glsl: GLSL_BEFORE_LIGHTS },
      ],
    };
  }

  /**
   * The contribution's code, and at the `lightShadow` point the one the contribution cannot carry yet: it reads the
   * sun's and the lights' shadow maps and matrices (`shadowTexture`, `lightMatrix`, `vPositionFromLight`), each light's
   * position and depth range (`light.vLightData`, `depthValues`), and the light's lobes before they are summed (`info`,
   * `preInfo`, `diffuseTransmissionBase`, `subSurfaceOut`), none of which the slot's context (`slots.ts`, `lightShadow`)
   * provides, so a lighting slot's `reads` cannot name them.
   */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const code = super.getCustomCode(shaderType, shaderLanguage);
    if (shaderType !== "fragment") return code;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    const ubo = this._material.getScene().getEngine().supportsUniformBuffers;
    // The one plugin at the `lightShadow` point: Babylon would join a second plugin's code for the same pattern into a
    // duplicated light loop, so skin's thick transmission (ADR 0785 §5.3, first: it reads the light's shadow
    // map, not `shadow`, and adds its own transmitted light), the cookies' statement (ADR 0785 §2.4: it scales the
    // lighting, not the shadow), the virtual shadow maps' (ADR 0782 §5), the cloud shadows' (ADR 0723) and the
    // many-lights ratio (ADR 0783 §1) ride here.
    return {
      ...code,
      ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", {
        lightShadow: wgsl
          ? `${skinThickTransmissionPerLight()}\n${cookiePerLight("wgsl", ubo)}\n${VSM_WGSL_SHADOW}\n${WGSL_SHADOW}\n${cloudShadowPerLight("wgsl")}\n${manyLightsRatioPerLight()}`
          : `${skinThickTransmissionPerLight("glsl", ubo)}\n${cookiePerLight("glsl", ubo)}\n${GLSL_SHADOW}\n${cloudShadowPerLight("glsl")}\n${manyLightsRatioPerLight()}`,
      }),
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene has contact-shadow lights).
const registerContactShadows = (): void => RegisterMaterialPlugin("MycoContactShadows", (material: Material) => (material instanceof PBRMaterial ? new MycoContactShadowPlugin(material) : null));
registerContactShadows();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerContactShadows);
