/**
 * The Babylon render host's slot registry (ADR 0827 §6.2): a contribution registered here goes on every material its
 * slots fit that is made after (Babylon's `RegisterMaterialPlugin`, as the engine's own always-on plugins do), as a
 * material plugin whose code, uniforms and samplers are the contribution's (`MycoMaterialPlugin`, `slotInjections`). Its
 * features are the plugin's defines, on. The registry orders and lints (`SlotContributions`); Babylon orders plugins
 * on a material by priority, which here is the owner's rank (ties by registration, as Babylon keeps plugins with equal
 * priorities in the order they were added).
 *
 * Materials made before a registration don't take it, and `shadingModel` doesn't choose materials yet: Babylon's
 * materials carry no shading model until the material table does (task C16).
 *
 * Not public API (ADR 0010).
 */
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { SlotContribution, SlotRegistry } from "../feature/slots";
import { SlotContributions } from "../feature/slotRegistry";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { SLOT_OF_CUSTOM_POINT } from "./slotInjection";

/** Where registered contributions sit among the engine's own plugins (200 to 9010): the owner's rank is added. */
const SLOT_PRIORITY = 1000;

const WHOLE_STAGE_SLOTS = new Set<string>(Object.values(SLOT_OF_CUSTOM_POINT));

/** A registered contribution on one material. */
class ContributedPlugin extends MycoMaterialPlugin {
  constructor(
    material: Material,
    private readonly contribution: SlotContribution,
    priority: number,
  ) {
    super(material, contribution.owner, priority, Object.fromEntries((contribution.features ?? []).map((f) => [f, true])));
    this.register();
  }

  /** One class name an owner: Babylon gives each its own define, so materials with different contributions never share a compiled effect. */
  override getClassName(): string {
    return `MycoSlots_${this.contribution.owner}`;
  }

  override slotContribution(): SlotContribution {
    return this.contribution;
  }
}

/** Whether `material` has the points `contribution` names: PBR's for a named point, a standard material's too for whole-stage slots alone. */
function fits(material: Material, contribution: SlotContribution): boolean {
  if (material instanceof PBRBaseMaterial) return true;
  return material instanceof StandardMaterial && contribution.slots.every((s) => WHOLE_STAGE_SLOTS.has(s.slot));
}

/** @internal The slot registry of the Babylon render host. */
export class BabylonSlotRegistry implements SlotRegistry {
  private readonly contributions: SlotContributions;

  /** `rank` places an owner among the others (the plugin order, lower first); registration order without it. */
  constructor(private readonly rank: (owner: string) => number = () => 0) {
    this.contributions = new SlotContributions(rank);
  }

  register(contribution: SlotContribution): () => void {
    const remove = this.contributions.register(contribution);
    const priority = SLOT_PRIORITY + this.rank(contribution.owner);
    const name = `MycoSlots:${contribution.owner}`;
    const install = (): void => RegisterMaterialPlugin(name, (material: Material) => (fits(material, contribution) ? new ContributedPlugin(material, contribution, priority) : null));
    install();
    // Babylon drops every registered plugin when its last engine is disposed: register again after it does.
    const reinstall = EngineStore.OnEnginesDisposedObservable.add(install);
    return () => {
      remove();
      EngineStore.OnEnginesDisposedObservable.remove(reinstall);
      UnregisterMaterialPlugin(name);
    };
  }
}
