/**
 * @internal Reflection probe copies of built-in materials (ADR 0054, 0110, 0566): one per material, probe and blend (a
 * neighbour's map and the primary's share), kept for reuse and freed when their base or a probe's map goes. A blended
 * copy a sync made is freed at the end of the first sync that doesn't draw it, so a mesh moving through a blend zone
 * keeps only the copies drawn now; copies asked for outside a sync (the warm-up's) stay.
 */
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { MaterialCopies } from "./materialCopies";
import { onOwnerDisposed } from "./materialClone";
import { MycoProbeBlendPlugin } from "./probeBlend";
import type { ProbeHit } from "./probes";
import type { MaterialPropertyValue } from "../components";
import { followTextures } from "./copyTextures";
import { applySlotOverrides } from "./materialOverrides";
import { unmarked } from "./materialDirty";

/** No slot overrides: `applySlotOverrides` with it gives a copy its base's values. */
const NO_OVERRIDES: ReadonlyMap<string, MaterialPropertyValue> = new Map();

/**
 * One base's probe copies: by the probe's map, and blended ones by the map, the neighbour's map and the primary's share.
 * Keyed by the textures themselves, not a string made of their ids: a renderer asks for its copy every sync (W2-A).
 */
interface BaseCopies {
  readonly plain: Map<BaseTexture, PBRMaterial>;
  readonly blended: Map<BaseTexture, Map<BaseTexture, Map<number, PBRMaterial>>>;
}

/** Every copy of `copies`. */
function allCopies(copies: BaseCopies): PBRMaterial[] {
  const out = [...copies.plain.values()];
  for (const byNeighbour of copies.blended.values()) for (const byWeight of byNeighbour.values()) out.push(...byWeight.values());
  return out;
}

/** @internal */
export class ProbeCopies {
  private readonly byBase = new WeakMap<PBRMaterial, BaseCopies>();
  /** The blended copies a sync made, each with whether a renderer drew it this sync. */
  private readonly synced = new Map<PBRMaterial, boolean>();
  private syncing = false;
  /**
   * Each copy's base stamp when it last took its base's values (a copy of a copy changed in place, a renderer's
   * overrides, follows it; -1: not yet), and the probe intensity it was given. Kept here rather than read back from
   * Babylon's `environmentIntensity` accessor, whose number comes back boxed (W2-A).
   */
  private readonly states = new WeakMap<PBRMaterial, { stamp: number; intensity: number }>();

  constructor(private readonly copies: MaterialCopies) {}

  beginSync(): void {
    this.syncing = true;
    // `forEach` with callbacks made once: a sync a frame allocates no entries, iterators or snapshot.
    if (this.synced.size) this.synced.forEach(this.unsee);
  }

  /** Free the blended copies no renderer drew since {@link beginSync}. */
  endSync(): void {
    this.syncing = false;
    // Freeing deletes from `synced` while `forEach` walks it, which Map defines (the rest are still visited once).
    if (this.synced.size) this.synced.forEach(this.freeUnseen);
  }

  private readonly unsee = (_seen: boolean, m: PBRMaterial): void => {
    this.synced.set(m, false);
  };

  private readonly freeUnseen = (seen: boolean, m: PBRMaterial): void => {
    if (!seen) this.copies.free(m);
  };

  /** `base` reflecting `hit`'s map (and its blend), made on first use. */
  copy(base: PBRMaterial, hit: ProbeHit): PBRMaterial {
    // Making things (closures among them) is in methods of their own: V8 would make this function's closure context
    // on every call, the kept copies' too (W2-A: the night city asks for each drawn copy every sync).
    const byProbe = this.byBase.get(base) ?? this.copiesOf(base);
    const b = hit.blend;
    let m = b ? byProbe.blended.get(hit.texture)?.get(b.texture)?.get(b.weight) : byProbe.plain.get(hit.texture);
    if (!m) {
      m = this.make(base, hit, byProbe);
    } else if (this.synced.has(m)) {
      if (this.syncing) this.synced.set(m, true);
      else this.synced.delete(m); // the warm-up's too now: kept
    }
    // The base changed in place since the copy was taken (a renderer's or slot's overrides set again, a script
    // Material's values): the copy takes its values again, as the base took them from its own asset.
    const stamp = this.copies.stamp(base);
    const state = this.states.get(m)!;
    if (state.stamp !== stamp) {
      if (state.stamp >= 0) {
        applySlotOverrides(m, base, NO_OVERRIDES);
        if (m.albedoTexture !== base.albedoTexture) m.albedoTexture = base.albedoTexture; // a `texture` value
      }
      state.stamp = stamp;
    }
    // A base whose maps arrived after this copy was taken (an override copy following its own base's, which changes
    // no stamp): the copy takes them too, on the next ask.
    followTextures(m, base, false);
    if (state.intensity !== hit.intensity) {
      state.intensity = hit.intensity;
      m.environmentIntensity = hit.intensity;
    }
    if (b) {
      const plugin = m.pluginManager?.getPlugin<MycoProbeBlendPlugin>("MycoProbeBlend");
      if (plugin) {
        plugin.state.intensityRatio = hit.intensity > 0 ? b.intensity / hit.intensity : 0;
        plugin.state.box = b.box;
      }
    }
    return m;
  }

  /** A base's copies, kept from its first copy until it is freed. */
  private copiesOf(base: PBRMaterial): BaseCopies {
    const copies: BaseCopies = { plain: new Map(), blended: new Map() };
    this.byBase.set(base, copies);
    // The base freed (an asset rebuilt, a renderer's or instance's copy released): so are its probe copies.
    base.onDisposeObservable.addOnce(() => {
      if (this.byBase.get(base) === copies) this.byBase.delete(base);
      for (const c of allCopies(copies)) this.copies.free(c);
      copies.plain.clear();
      copies.blended.clear();
    });
    return copies;
  }

  /** A new copy of `base` reflecting `hit`, kept in `copies`. */
  private make(base: PBRMaterial, hit: ProbeHit, copies: BaseCopies): PBRMaterial {
    const b = hit.blend;
    const made = this.copies.clone(base, `${base.name}:probe`);
    this.states.set(made, { stamp: -1, intensity: made.environmentIntensity });
    // Nothing draws with the copy yet: no submesh to mark dirty (ADR 0698 §3).
    unmarked(made.getScene(), () => {
      made.reflectionTexture = hit.texture;
      if (b) new MycoProbeBlendPlugin(made, { texture: b.texture, weight: b.weight, intensityRatio: 1, box: null });
    });
    const texture = hit.texture;
    if (b) {
      const neighbour = b.texture, weight = b.weight;
      let byNeighbour = copies.blended.get(texture);
      if (!byNeighbour) copies.blended.set(texture, (byNeighbour = new Map()));
      let byWeight = byNeighbour.get(neighbour);
      if (!byWeight) byNeighbour.set(neighbour, (byWeight = new Map()));
      byWeight.set(weight, made);
      // A probe's map freed (the probe gone, recaptured at another size, baked): nothing finds this copy again.
      made.onDisposeObservable.addOnce(() => {
        this.synced.delete(made);
        const at = copies.blended.get(texture)?.get(neighbour);
        if (at?.get(weight) === made) at.delete(weight);
      });
    } else {
      copies.plain.set(texture, made);
      made.onDisposeObservable.addOnce(() => {
        this.synced.delete(made);
        if (copies.plain.get(texture) === made) copies.plain.delete(texture);
      });
    }
    onOwnerDisposed(made, b ? [hit.texture, b.texture] : [hit.texture], () => this.copies.free(made));
    if (b && this.syncing) this.synced.set(made, true);
    return made;
  }
}
