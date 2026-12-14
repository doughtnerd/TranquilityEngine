/**
 * ADR 0709 §2: a PBR draw samples no more textures than the device lets a fragment shader have. WebGL2, WebKit and
 * WebGPU's default limits allow 16 (`maxTexturesImageUnits`); a draw's own maps, its plugins' textures and a shadow map
 * per shadowed light (two with PCSS) went past that in the tech demo's tavern, and Babylon's effect fallbacks dropped
 * shadows one compile at a time, or never compiled the draw at all.
 *
 * The plugin runs last of a material's plugins, when the draw's defines are prepared. It counts the fragment textures
 * those defines declare without the shadow maps (`materialTextures`, plus each engine plugin's `fragmentTextures`) and,
 * over budget, lights the shadowed lights farthest from the mesh unshadowed, so the shader compiles once and never goes
 * through the fallbacks. A directional light's cascades go last (the sun shadows everything). Counting declared
 * samplers, not the ones the compiler keeps, errs on the side of fewer shadows.
 *
 * Not public API (ADR 0010).
 */
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Light } from "@babylonjs/core/Lights/light.js";
import { LightConstants } from "@babylonjs/core/Lights/lightConstants.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { type Defines, fitShadows, materialTextures } from "./shadowFit";

/** Where the draw is: its world bounding sphere, or for a source of Babylon instances the middle of theirs. */
function drawCentre(mesh: AbstractMesh, out: { x: number; y: number; z: number }): void {
  const instances = (mesh as Mesh).instances;
  if (instances && instances.length > 0) {
    let x = 0, y = 0, z = 0;
    for (const inst of instances) {
      const c = inst.getBoundingInfo().boundingSphere.centerWorld;
      x += c.x;
      y += c.y;
      z += c.z;
    }
    out.x = x / instances.length;
    out.y = y / instances.length;
    out.z = z / instances.length;
    return;
  }
  const c = mesh.getBoundingInfo().boundingSphere.centerWorld;
  out.x = c.x;
  out.y = c.y;
  out.z = c.z;
}

const centre = { x: 0, y: 0, z: 0 };

/** How far light `light` is from `centre`, with a directional or ambient light nearest of all (it reaches everything). */
function lightDistance(light: Light | undefined): number {
  if (!light) return 0;
  const type = light.getTypeID();
  if (type === LightConstants.LIGHTTYPEID_DIRECTIONALLIGHT || type === LightConstants.LIGHTTYPEID_HEMISPHERICLIGHT) return -1;
  const p: Vector3 = light.getAbsolutePosition();
  return Math.hypot(p.x - centre.x, p.y - centre.y, p.z - centre.z);
}

/** The samplers the material's other engine plugins add under these defines. */
function pluginTextures(material: Material, d: MaterialDefines): number {
  let n = 0;
  for (const p of material.pluginManager?._plugins ?? []) if (p instanceof MycoMaterialPlugin && p !== budgetOf.get(material)) n += p.fragmentTextures(d);
  return n;
}

const budgetOf = new WeakMap<Material, MycoShadowBudgetPlugin>();

/** @internal ADR 0709 §2, on every PBR material: the draw's shadow maps fit the device's fragment-texture limit. */
export class MycoShadowBudgetPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoShadowBudget", 10000, {}); // last: it sees every other plugin's defines
    budgetOf.set(material, this);
    this.register();
  }

  override getClassName(): string {
    return "MycoShadowBudgetPlugin";
  }

  /** It binds nothing (ADR 0735). */
  override keptValues(): void {}

  override fragmentTextures(): number {
    return 0;
  }

  override prepareDefines(defines: MaterialDefines, scene: Scene, mesh: AbstractMesh): void {
    // Babylon prepares a draw's defines every frame but builds an effect only from dirty ones (`_prepareEffect`), and
    // sets the shadow defines again only when the lights are dirty: unchanged defines keep the shadows dropped last
    // time, so fit only dirty ones (fitting every draw every frame cost a millisecond a frame in the tech demo).
    if (!defines.isDirty) return;
    const d = defines as unknown as Defines;
    if (!d.SHADOWS) return;
    const budget = scene.getEngine().getCaps().maxTexturesImageUnits;
    if (!(budget > 0)) return;
    const own = materialTextures(d) + pluginTextures(this._material, defines);
    const lights = mesh.lightSources;
    let measured = false;
    fitShadows(d, own, budget, (i) => {
      if (!measured) {
        drawCentre(mesh, centre);
        measured = true;
      }
      return lightDistance(lights[i]);
    });
  }
}

const registerBudget = (): void => RegisterMaterialPlugin("MycoShadowBudget", (material: Material) => (material instanceof PBRMaterial ? new MycoShadowBudgetPlugin(material) : null));
registerBudget();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerBudget);
