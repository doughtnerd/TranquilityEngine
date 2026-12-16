/**
 * @internal Reflection probe copies of built-in materials (ADR 0054, 0110, 0566): one per material, probe and blend (a
 * neighbour's map and the primary's share), kept for reuse and freed when their base or a probe's map goes. A blended
 * copy a sync made is freed at the end of the first sync that doesn't draw it, so a mesh moving through a blend zone
 * keeps only the copies drawn now; copies asked for outside a sync (the warm-up's) stay.
 */
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { MaterialCopies } from "./materialCopies";
import { onOwnerDisposed } from "./materialClone";
import { MycoProbeBlendPlugin } from "./probeBlend";
import type { ProbeHit } from "./probes";
import type { MaterialPropertyValue } from "../components";
import { applySlotOverrides } from "./materialOverrides";
import { unmarked } from "./materialDirty";

/** No slot overrides: `applySlotOverrides` with it gives a copy its base's values. */
const NO_OVERRIDES: ReadonlyMap<string, MaterialPropertyValue> = new Map();

/** @internal */
export class ProbeCopies {
  private readonly byBase = new WeakMap<PBRMaterial, Map<string, PBRMaterial>>();
  /** The blended copies a sync made, each with whether a renderer drew it this sync. */
  private readonly synced = new Map<PBRMaterial, boolean>();
  private syncing = false;
  /** Each copy's base stamp when it last took its base's values: a copy of a copy changed in place (a renderer's overrides) follows it. */
  private readonly baseStamps = new WeakMap<PBRMaterial, number>();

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
    let byProbe = this.byBase.get(base);
    if (!byProbe) {
      const copies = (byProbe = new Map<string, PBRMaterial>());
      this.byBase.set(base, copies);
      // The base freed (an asset rebuilt, a renderer's or instance's copy released): so are its probe copies.
      base.onDisposeObservable.addOnce(() => {
        if (this.byBase.get(base) === copies) this.byBase.delete(base);
        for (const c of [...copies.values()]) this.copies.free(c);
        copies.clear();
      });
    }
    const b = hit.blend;
    const key = b ? `${hit.texture.uniqueId}|${b.texture.uniqueId}|${b.weight}` : `${hit.texture.uniqueId}`;
    let m = byProbe.get(key);
    if (!m) {
      const made = (m = this.copies.clone(base, `${base.name}:probe`));
      // Nothing draws with the copy yet: no submesh to mark dirty (ADR 0698 §3).
      unmarked(made.getScene(), () => {
        made.reflectionTexture = hit.texture;
        if (b) new MycoProbeBlendPlugin(made, { texture: b.texture, weight: b.weight, intensityRatio: 1, box: null });
      });
      byProbe.set(key, made);
      // A probe's map freed (the probe gone, recaptured at another size, baked): nothing finds this copy again.
      const copies = byProbe;
      made.onDisposeObservable.addOnce(() => {
        this.synced.delete(made);
        if (copies.get(key) === made) copies.delete(key);
      });
      onOwnerDisposed(made, b ? [hit.texture, b.texture] : [hit.texture], () => this.copies.free(made));
      if (b && this.syncing) this.synced.set(made, true);
    } else if (this.synced.has(m)) {
      if (this.syncing) this.synced.set(m, true);
      else this.synced.delete(m); // the warm-up's too now: kept
    }
    // The base changed in place since the copy was taken (a renderer's or slot's overrides set again, a script
    // Material's values): the copy takes its values again, as the base took them from its own asset.
    const stamp = this.copies.stamp(base);
    if (this.baseStamps.get(m) !== stamp) {
      if (this.baseStamps.has(m)) {
        applySlotOverrides(m, base, NO_OVERRIDES);
        if (m.albedoTexture !== base.albedoTexture) m.albedoTexture = base.albedoTexture; // a `texture` value
      }
      this.baseStamps.set(m, stamp);
    }
    m.environmentIntensity = hit.intensity;
    if (b) {
      const plugin = m.pluginManager?.getPlugin<MycoProbeBlendPlugin>("MycoProbeBlend");
      if (plugin) {
        plugin.state.intensityRatio = hit.intensity > 0 ? b.intensity / hit.intensity : 0;
        plugin.state.box = b.box;
      }
    }
    return m;
  }
}
