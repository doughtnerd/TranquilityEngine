/**
 * Virtual shadow maps in lit materials on the Babylon backend (ADR 0782 §5, wave-2 tasks T14 and T15): the sun's VSM
 * shadow multiplies its light's `shadow` at `lightShadow`, read from the camera's projection mask (opaque draws into the
 * camera's own size) or looked up in the maps (`vsm/receiver.ts`: blended draws, and opaque draws into a target of
 * another size). WebGPU only: the WebGL2 path keeps cascades, so GLSL never gets this code.
 *
 * The code rides in the contact-shadow plugin (`contactShadowMaterial.ts`), the one plugin at the `lightShadow` point;
 * this module holds the scene's state, the defines' rule, the WGSL and the per-draw binding.
 *
 * - **`MYCO_VSM`** (the mask): opaque draws that take part in screen-space shadows (the mask is projected from the
 *   opaque depth, as contact shadows' is).
 * - **`MYCO_VSM_DIRECT`** (the lookup): every draw that receives shadows. An opaque draw has both, and chooses per draw
 *   (`mycoVsm.y`): the mask when it draws into a target of the mask's size, else the lookup.
 * - **Which light:** the sun's index in the mesh's `lightSources` (`mycoVsm.x`, −1 for none), written at every draw as
 *   contact shadows' table is. Its Babylon light has no shadow generator on this path, so its `shadow` is 1 before.
 * - **Bound per draw:** the mask (a texture, no sampler), the page table, maps, lists and items (storage buffers), and
 *   both pools (`texture_depth_2d`), with the camera's footprint and the biases as three `vec4` uniforms.
 * - **Local lights** (wave 4, T23): a shadowed spot or point light's shadow is the camera's local mask (`rg32uint`, four
 *   bits a slot: `vsm/rules.ts`'s `vsmLocalPack`), read under `MYCO_VSM` when the mask fits. Each of the mesh's first
 *   eight lights' slot in the camera (−1: none) rides in two `vec4` uniforms (`mycoVsmSlots0`, `mycoVsmSlots1`).
 * - **Local lights in the lookup** (after wave 4): a draw that reads no mask (blended, or into a target of another size:
 *   probe faces, half-resolution passes) looks its spot and point lights up in their maps (`vsm/receiver.ts`'s
 *   `mycoVsmLocalLight`): the same two uniforms then hold each light's row of the core's forward light records
 *   (`VsmMaterialState.forwardLight`, −1: none), bound as `mycoVsmLights`; `mycoVsm.z` is the local mips' bias. A light
 *   with no maps this frame reads lit. The frame's records are view-independent, so every probe face reads them.
 * - **Footprint:** a draw into the camera's own size uses the camera's (`VsmMaterialState.footprint`, the upscaling
 *   mode's); any other target its own, from the scene's projection this draw and the target's height (a probe face's
 *   90° over its resolution), so the lookup reads the level or mip its pixels need.
 *
 * Relies on Babylon internals: `WebGPUEngine.setStorageBuffer` binding by name on the current draw, and a wrapped
 * texture's hardware view (`_hardwareTexture.view`). Re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { DataBuffer } from "@babylonjs/core/Buffers/dataBuffer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { VSM_RECEIVER_BINDINGS, VSM_RECEIVER_DECLARATIONS, VSM_RECEIVER_FUNCTIONS, VSM_RECEIVER_LOCAL_DECLARATIONS, VSM_RECEIVER_LOCAL_FUNCTIONS } from "../vsm/receiver";
import { VSM_LOCAL_MASK } from "../vsm/rules";
import { drawsGeometryOnly } from "./geometryOnly";
import { drawTakesPart } from "./queues";

/** A buffer the draw context binds (`StorageBuffer`, or a wrapped `GPUBuffer`). */
export interface VsmStorage {
  getBuffer(): DataBuffer;
}

/** A camera's mask this frame. */
export interface VsmMaterialMask {
  readonly texture: ThinTexture;
  /** Its local lights' shadows (`rg32uint`, 4 bits a slot), the same size. */
  readonly local: ThinTexture;
  readonly width: number;
  readonly height: number;
}

/** What the scene's materials read (the virtual-shadow task's, `virtualShadowTask.ts`). */
export interface VsmMaterialState {
  /** The sun's Babylon light, or null when only local lights cast through virtual maps. */
  readonly sun: unknown;
  readonly pageTable: VsmStorage;
  readonly maps: VsmStorage;
  readonly lists: VsmStorage;
  readonly items: VsmStorage;
  readonly staticPool: ThinTexture;
  readonly compositePool: ThinTexture;
  /** `receiver.ts`'s `p1` but the bias: sun levels, static and composite pool columns. */
  readonly levels: number;
  readonly staticColumns: number;
  readonly compositeColumns: number;
  /** The tier's sun level bias; the normal bias in texels; the Light's `shadowNormalBias`, metres. */
  readonly sunBias: number;
  readonly normalBias: number;
  readonly lightBias: number;
  /**
   * The sun's coarse level this frame (`vsm/pageMath.ts`'s `coarseLevel`): its pages are always resident within
   * `shadowDistance`, so volumetric fog goes to it where its froxels' own pages are missing (ADR 0782 §5, 0812).
   */
  readonly coarseLevel: number;
  /** `camera`'s mask this frame, or null (it has no projection, or it hasn't run). */
  mask(camera: TargetCamera): VsmMaterialMask | null;
  /** `camera`'s footprint: metres a pixel spans per metre of distance, then at distance 0. */
  footprint(camera: TargetCamera, out: [number, number]): void;
  /** The slot (0…15) Babylon light `light` holds in `camera`'s local mask this frame, or −1. */
  localSlot(camera: TargetCamera, light: unknown): number;
  /** The core's light records (`VsmBuffers.lights`): the local lookup's. */
  readonly lights: VsmStorage;
  /** The local mips' bias: the tier's `localLodBias` plus pool pressure, as marking's. */
  readonly localBias: number;
  /** Babylon light `light`'s row in `lights` for the local lookup this frame (any camera), or −1 (no maps: lit). */
  forwardLight(light: unknown): number;
}

const states = new WeakMap<Scene, VsmMaterialState>();

/**
 * @internal The virtual-shadow task: the scene's VSM sun and what its materials bind, or null when the sun is back on
 * cascades. Turning it on or off marks the scene's materials dirty so they compile it in or out.
 */
export function setVirtualShadowMaterials(scene: Scene, state: VsmMaterialState | null): void {
  const was = states.has(scene);
  if (state) states.set(scene, state);
  else states.delete(scene);
  if (was !== !!state) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal The scene's VSM state, or null while its sun is on cascades: what volumetric fog's media pass binds to read
 * the sun's coarse level (`volumetricFog.ts`, ADR 0782 §5).
 */
export function virtualShadowMaterialState(scene: Scene): VsmMaterialState | null {
  return states.get(scene) ?? null;
}

/** The defines a draw compiles with. */
export interface VsmDefines {
  MYCO_VSM: boolean;
  MYCO_VSM_DIRECT: boolean;
}

/** Sets `defines` for a draw of `material` on `mesh` (see the head of this file). */
export function virtualShadowDefines(defines: VsmDefines, scene: Scene, mesh: AbstractMesh, material: Material): void {
  const on = material.shaderLanguage === ShaderLanguage.WGSL && states.has(scene) && mesh.receiveShadows && !drawsGeometryOnly(scene);
  defines.MYCO_VSM = on && drawTakesPart(mesh, material, "contactShadows");
  defines.MYCO_VSM_DIRECT = on;
}

/** Textures a draw with `defines` binds: both masks, and both pools for the lookup. */
export function virtualShadowTextures(defines: VsmDefines): number {
  return (defines.MYCO_VSM ? 2 : 0) + (defines.MYCO_VSM_DIRECT ? 2 : 0);
}

/** The uniforms (vec4 each). */
export const VSM_UNIFORMS = ["mycoVsm", "mycoVsmView", "mycoVsmPools", "mycoVsmSlots0", "mycoVsmSlots1"] as const;
const MASK = "mycoVsmMask";
const LOCAL_MASK = "mycoVsmLocalMask";
/** The mesh's lights with a slot uniform (the lit materials' `maxSimultaneousLights`). */
const SLOT_LIGHTS = 8;
const ON = "#if defined(MYCO_VSM) || defined(MYCO_VSM_DIRECT)";

/** WGSL: the declarations and functions. */
export const VSM_WGSL_DEFINITIONS = `#ifdef MYCO_VSM
var ${MASK}: texture_2d<f32>;
var ${LOCAL_MASK}: texture_2d<u32>;
${VSM_LOCAL_MASK.text("wgsl")}
#endif
#ifdef MYCO_VSM_DIRECT
${VSM_RECEIVER_DECLARATIONS}${VSM_RECEIVER_LOCAL_DECLARATIONS}${VSM_RECEIVER_FUNCTIONS}${VSM_RECEIVER_LOCAL_FUNCTIONS}#endif
`;

/** WGSL, once before the lights: the sun's factor at this fragment. */
export const VSM_WGSL_BEFORE_LIGHTS = `${ON}
var mycoVsmFactor = 1.0;
#ifdef MYCO_VSM
var mycoVsmLocal = vec2u(0xffffffffu);
if (uniforms.mycoVsm.y > 0.5) {
  let mycoVsmDims = vec2f(textureDimensions(${MASK}));
  let mycoVsmTexel = vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), mycoVsmDims - 1.0));
  mycoVsmFactor = textureLoad(${MASK}, mycoVsmTexel, 0).r;
  mycoVsmLocal = textureLoad(${LOCAL_MASK}, mycoVsmTexel, 0).rg;
}
#endif
#ifdef MYCO_VSM_DIRECT
let mycoVsmFootprint = distance(scene.vEyePosition.xyz, fragmentInputs.vPositionW) * uniforms.mycoVsmView.x + uniforms.mycoVsmView.y;
if (uniforms.mycoVsm.y < 0.5 && uniforms.mycoVsm.x >= 0.0) {
  mycoVsmFactor = mycoVsmSun(fragmentInputs.vPositionW, geometricNormalW, distance(scene.vEyePosition.xyz, fragmentInputs.vPositionW), uniforms.mycoVsmView, uniforms.mycoVsmPools);
}
#endif
#endif
`;

/**
 * WGSL, at light `{X}`'s `lightShadow`: the sun's factor; a local light's slot of the local mask where the mask fits,
 * else its lookup in its maps (`mycoVsmLocalLight`, from its forward record).
 */
export const VSM_WGSL_SHADOW = `${ON}
if (abs(f32({X}) - uniforms.mycoVsm.x) < 0.5) { shadow *= mycoVsmFactor; }
#ifdef MYCO_VSM
if ({X} < ${SLOT_LIGHTS} && uniforms.mycoVsm.y > 0.5) {
  let mycoVsmSlot = select(uniforms.mycoVsmSlots1[{X} % 4], uniforms.mycoVsmSlots0[{X} % 4], {X} < 4);
  if (mycoVsmSlot >= 0.0) {
    let mycoVsmS = u32(mycoVsmSlot);
    shadow *= vsmLocalUnpack(select(mycoVsmLocal.y, mycoVsmLocal.x, mycoVsmS < 8u), mycoVsmS);
  }
}
#endif
#ifdef MYCO_VSM_DIRECT
if ({X} < ${SLOT_LIGHTS} && uniforms.mycoVsm.y < 0.5) {
  let mycoVsmRecord = select(uniforms.mycoVsmSlots1[{X} % 4], uniforms.mycoVsmSlots0[{X} % 4], {X} < 4);
  if (mycoVsmRecord >= 0.0) {
    shadow *= mycoVsmLocalLight(u32(mycoVsmRecord), fragmentInputs.vPositionW, geometricNormalW, mycoVsmFootprint, uniforms.mycoVsm.z, uniforms.mycoVsmView.w, uniforms.mycoVsmPools.zw);
  }
}
#endif
#endif`;

/** An engine that binds a storage buffer on the current draw (`WebGPUEngine`). */
interface StorageBinding {
  setStorageBuffer(name: string, buffer: VsmStorage | null): void;
}

const footprint: [number, number] = [0, 0];
const slots = new Float32Array(SLOT_LIGHTS);
const placeholders = new WeakMap<Scene, RawTexture>();
const localPlaceholders = new WeakMap<Scene, RawTexture>();

/** A texel with every slot lit (15s), bound as the local mask by draws that don't read it. */
function localPlaceholder(scene: Scene): RawTexture {
  let t = localPlaceholders.get(scene);
  if (!t) {
    t = new RawTexture(new Uint32Array([0xffffffff, 0xffffffff]), 1, 1, Constants.TEXTUREFORMAT_RG_INTEGER, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_INTEGER);
    t.name = "myco.vsmLocalMaskNone";
    localPlaceholders.set(scene, t);
  }
  return t;
}

/** A white texel, bound as the mask by draws that read the lookup instead. */
function placeholder(scene: Scene): RawTexture {
  let t = placeholders.get(scene);
  if (!t) {
    t = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    t.name = "myco.vsmMaskNone";
    placeholders.set(scene, t);
  }
  return t;
}

/**
 * `footprint` for a draw into a target that isn't its camera's (a probe face, a half-resolution pass, a camera with no
 * view): metres a pixel spans per metre of distance (perspective), or at any distance (orthographic), from the scene's
 * projection this draw and the target's height, as the task's `packView` makes a view's.
 */
function targetFootprint(scene: Scene, engine: AbstractEngine): void {
  const p = scene.getProjectionMatrix().m;
  const pixel = 2 / ((Math.abs(p[5]!) || 1) * Math.max(1, engine.getRenderHeight()));
  const perspective = p[15] === 0;
  footprint[0] = perspective ? pixel : 0;
  footprint[1] = perspective ? 0 : pixel;
}

/**
 * Every draw with `MYCO_VSM` or `MYCO_VSM_DIRECT`: which of the mesh's lights is the sun, the mask or the lookup, and
 * the lookup's resources and uniforms.
 */
export function bindVirtualShadows(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh, defines: VsmDefines): void {
  if (!defines.MYCO_VSM && !defines.MYCO_VSM_DIRECT) return;
  const s = states.get(scene);
  const camera = scene.activeCamera as TargetCamera | null;
  let index = -1;
  const mask = s && camera ? s.mask(camera) : null;
  // A draw into the camera's own target (its mask's size); `fits` when it also reads the mask.
  const own = !!mask && mask.width === engine.getRenderWidth() && mask.height === engine.getRenderHeight();
  const fits = own && defines.MYCO_VSM;
  const direct = defines.MYCO_VSM_DIRECT;
  slots.fill(-1);
  if (s) {
    const sources = subMesh.getMesh().lightSources;
    for (let i = 0; i < sources.length; i++) {
      if (s.sun && sources[i] === s.sun) index = i;
      else if (i >= SLOT_LIGHTS) continue;
      else if (fits) slots[i] = s.localSlot(camera!, sources[i]);
      else if (direct) slots[i] = s.forwardLight(sources[i]);
    }
  }
  // Neither the mask nor the lookup: lit (no sun index).
  if (!fits && !direct) index = -1;
  ubo.updateFloat4("mycoVsm", index, fits ? 1 : 0, s?.localBias ?? 0, 0);
  if (s && camera && own) s.footprint(camera, footprint);
  else targetFootprint(scene, engine);
  ubo.updateFloat4("mycoVsmView", footprint[0], footprint[1], s?.sunBias ?? 0, s?.normalBias ?? 0);
  ubo.updateFloat4("mycoVsmPools", s?.lightBias ?? 0, s ? s.levels : 0, s?.staticColumns ?? 1, s?.compositeColumns ?? 1);
  ubo.updateFloat4("mycoVsmSlots0", slots[0]!, slots[1]!, slots[2]!, slots[3]!);
  ubo.updateFloat4("mycoVsmSlots1", slots[4]!, slots[5]!, slots[6]!, slots[7]!);
  if (defines.MYCO_VSM) {
    ubo.setTexture(MASK, fits ? mask.texture : placeholder(scene));
    ubo.setTexture(LOCAL_MASK, fits ? mask.local : localPlaceholder(scene));
  }
  if (defines.MYCO_VSM_DIRECT && s) {
    ubo.setTexture(VSM_RECEIVER_BINDINGS.staticPool, s.staticPool);
    ubo.setTexture(VSM_RECEIVER_BINDINGS.compositePool, s.compositePool);
    if ("setStorageBuffer" in engine) {
      const b = engine as unknown as StorageBinding;
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.pageTable, s.pageTable);
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.maps, s.maps);
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.lists, s.lists);
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.items, s.items);
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.lights, s.lights);
    }
  }
}
