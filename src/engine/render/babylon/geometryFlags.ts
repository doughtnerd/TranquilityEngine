/**
 * What the geometry pass writes about each draw besides its surface (ADR 0785 §6.6, ADR 0780 §1.4), in the geometry
 * configuration of every PBR material (built-ins, graphs, models, terrain, water: all are PBR materials):
 *
 * - **Flags**, in the normal target's alpha (`geometryNormalAlpha`, `pbrInjection.ts`): the bits of `render/geometryFlags.ts`
 *   times Babylon's `writeGeometryInfo`, so a pixel no draw covered reads 0. Bit 0, receives decals: on by default for
 *   opaque and cutout draws (`setMeshGeometryFlag` turns it off per mesh: `MeshRenderer.receiveDecals`; a material can
 *   refuse it, `refuseGeometryFlags`: water); a depth-prepass transparent never has it (the DBuffer is read by the opaque
 *   queues only, §6.5). Bit 1, planar receiver: off by default; the planar receiver sets it per mesh (§1.4).
 * - **Reactive**, in the linear motion target's blue (`linearVelocityBlue`): the material's `Surface.reactive`, for the
 *   upscaler's composition mask (ADR 0780 §1.4: written into its G by `reactiveMask.ts`). The target is RGBA only on
 *   cameras that upscale (`GeometryTextures.reactive`); elsewhere the blue is dropped.
 *
 * One `vec2` uniform per draw (`mycoGeometryTags`), written in the geometry pass only (other passes compile no code that
 * reads it: Babylon's geometry outputs are inside `#ifdef PREPASS`). Its values are the draw's own (`keptValues`), so a
 * steady draw isn't bound again (ADR 0735). An instance draws with its source mesh's flags.
 *
 * Why not the stencil: the geometry pass's depth is `depth32float` with no stencil (§6.6). Why not a separate pass for
 * reactive (ADR 0780 §1.4 proposed a depth-equal pass over reactive meshes): the geometry pass already draws every opaque
 * and cutout surface with the same vertex code and depth, so writing the value there costs no draw, no compile and no
 * material variant; the cost is the motion target's 4 more bytes per pixel on upscaling cameras.
 *
 * Not public API (ADR 0010).
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../geometryFlags";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import { surfaceOfMaterial } from "./queues";

/** The uniform: x the flags, y the reactive value. */
export const GEOMETRY_TAGS_UNIFORM = "mycoGeometryTags";

/** Meshes whose flags aren't the default (bit 0 on). */
const meshFlags = new WeakMap<AbstractMesh, number>();
/** Materials that refuse some flags (water refuses decals): the bits they let through. */
const materialMasks = new WeakMap<Material, number>();

/** The flags a mesh carries before its material's mask: receives decals unless turned off. */
const flagsOfMesh = (mesh: AbstractMesh): number => meshFlags.get(mesh) ?? GEOMETRY_FLAG_RECEIVES_DECALS;

/**
 * Turn one of `render/geometryFlags.ts`'s bits on or off for `mesh`'s draws: `GEOMETRY_FLAG_RECEIVES_DECALS` from its
 * `MeshRenderer.receiveDecals` (on by default), `GEOMETRY_FLAG_PLANAR_RECEIVER` from the planar receiver (off by default).
 */
export function setMeshGeometryFlag(mesh: AbstractMesh, flag: number, on: boolean): void {
  const was = flagsOfMesh(mesh);
  const now = on ? was | flag : was & ~flag;
  if (now === GEOMETRY_FLAG_RECEIVES_DECALS) meshFlags.delete(mesh);
  else meshFlags.set(mesh, now);
}

/** Make `material`'s draws never carry `flags` (water refuses decals, ADR 0785 §6.5); 0 lets every flag through again. */
export function refuseGeometryFlags(material: Material, flags: number): void {
  if (flags) materialMasks.set(material, ~flags);
  else materialMasks.delete(material);
}

/**
 * The flags a draw of `material` on `mesh` writes (`render/geometryFlags.ts`): the mesh's, through the material's mask;
 * decals only for the opaque and cutout surfaces (a depth-prepass transparent draws in the geometry pass too).
 */
export function geometryFlagsOf(mesh: AbstractMesh, material: Material): number {
  const surface = surfaceOfMaterial(material);
  let flags = flagsOfMesh(mesh) & (materialMasks.get(material) ?? ~0);
  if (surface.kind === "transparent") flags &= ~GEOMETRY_FLAG_RECEIVES_DECALS;
  return flags;
}

/** The two statements' code in each language (fixed: the values are the uniform's). */
const CODE: Record<"wgsl" | "glsl", { [point: string]: string }> = {
  wgsl: pbrInjections("wgsl", "fragment", { geometryNormalAlpha: `writeGeometryInfo*uniforms.${GEOMETRY_TAGS_UNIFORM}.x`, linearVelocityBlue: `writeGeometryInfo*uniforms.${GEOMETRY_TAGS_UNIFORM}.y` }),
  glsl: pbrInjections("glsl", "fragment", { geometryNormalAlpha: `writeGeometryInfo*${GEOMETRY_TAGS_UNIFORM}.x`, linearVelocityBlue: `writeGeometryInfo*${GEOMETRY_TAGS_UNIFORM}.y` }),
};

/** @internal The geometry flags and reactive value on one PBR material. */
export class MycoGeometryFlagsPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    // Its one define, always on, keeps its shaders apart from those of materials made before it was registered (Babylon
    // keys compiled effects by their defines, not their plugins).
    super(material, "MycoGeometryFlags", 900, { MYCO_GEOMETRY_TAGS: true });
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw: the flags are the mesh's
    this.register();
  }

  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, unknown>).MYCO_GEOMETRY_TAGS = true;
  }

  override getClassName(): string {
    return "MycoGeometryFlagsPlugin";
  }

  /** The draw's own values: its flags and its material's reactive value. */
  override keptValues(put: (value: unknown) => void, subMesh: SubMesh): void {
    put(geometryFlagsOf(subMesh.getMesh(), this._material));
    put(surfaceOfMaterial(this._material).reactive);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return { ubo: [{ name: GEOMETRY_TAGS_UNIFORM, size: 2, type: "vec2" }], fragment: "" };
  }

  /** Every draw of the geometry pass: its flags and reactive value (other passes read neither). */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!drawsGeometryOnly(scene)) return;
    ubo.updateFloat2(GEOMETRY_TAGS_UNIFORM, geometryFlagsOf(subMesh.getMesh(), this._material), surfaceOfMaterial(this._material).reactive);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return shaderLanguage === ShaderLanguage.WGSL ? CODE.wgsl : CODE.glsl;
  }
}

const PLUGIN_NAME = "MycoGeometryFlags";
const register = (): void => RegisterMaterialPlugin(PLUGIN_NAME, (material: Material) => (material instanceof PBRMaterial ? new MycoGeometryFlagsPlugin(material) : null));
let registered: Observer<AbstractEngine> | null = null;

/**
 * Put the plugin on every PBR material made from now on (once; again after Babylon drops its plugins when its last engine
 * is disposed). The frame graph calls it when made, before the World's materials.
 */
export function registerGeometryFlags(): void {
  if (registered) return;
  register();
  registered = EngineStore.OnEnginesDisposedObservable.add(register);
}

/** Stop putting the plugin on new materials (the counterpart of `registerGeometryFlags`). */
export function unregisterGeometryFlags(): void {
  if (!registered) return;
  EngineStore.OnEnginesDisposedObservable.remove(registered);
  registered = null;
  UnregisterMaterialPlugin(PLUGIN_NAME);
}
