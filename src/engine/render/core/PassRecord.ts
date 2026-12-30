/**
 * The core's pass times as the `FrameStats.passMs` record (ADR 0825): pass name to ms, summed over the passes of a
 * name, one object reused for ever (a name keeps its key, at 0 in a frame its pass did not run). The renderer-neutral
 * `PassTimes` keeps its sums in the record, an object keyed by name, and storing a number there boxes it each time. The
 * sums are here in one `Float64Array` and each name is a getter that reads its slot, so a steady frame allocates nothing.
 * The record reads like the other: `record["core / cascadesBefore"]`, spread, or `JSON.stringify`.
 *
 * The names are `core / ` and a label: the layout's names for the core's passes (`PASS_NAME_*`) are `cascadesBefore`,
 * `cascadesAfter`, `geometry`, `colour`, `tonemap` and `present`; `PASS_NAME_SHADOW_FIRST + i` (the core frame's shadow map of
 * its shadowed light `i`, `PASS_NAME_SHADOW_MOST` of them) is `shadow<i>`, Babylon's task name for the same map; the
 * passes of the kinds' modules (layout revisions 11 and 15, names 80 to 93) are `skin`, `instanceCull`, `pyramid`,
 * `clustersEarly`, `clustersLate`, `clusterShadowCull`, `crowdShadowCull`, `crowds`, `terrain`, `terrainDetails`,
 * `hairPrepass`, `decals`, `ambientOcclusion` and `contactShadows`, the names the core's own key ranges have (`pipeline/keys.rs`); any other text id is `pass <id>`. At
 * most {@link MAX_PASSES} names; the passes of later ones are summed into `core / other`.
 *
 * Internal to the render core: never part of the public API. The names are `passNames.ts`'s, shared with the draw log. Imports only the renderer-neutral naming of pass times and that table.
 */
import { passName, type PassMs } from "../passTimes";
import { passNameLabel } from "./passNames";

/**
 * Names a record holds at most (the frame graph's own `PassTimes` holds 256): room for every name the core has, its
 * six fixed passes, the eleven kinds' modules and `PASS_NAME_SHADOW_MOST` shadow maps.
 */
export const MAX_PASSES = 128;

/** See the file's header. */
export class PassRecord {
  /** The record `FrameStats.passMs` is set to: one object, whose values change. */
  readonly record: PassMs = {};
  private readonly sums = new Float64Array(MAX_PASSES + 1);
  private readonly slots = new Map<number, number>();
  private named = 0;
  private other = -1;

  /** Zero every pass; the next frame's {@link add}s sum into the record. */
  begin(): void {
    this.sums.fill(0);
  }

  /**
   * Adds a pass of text id `id` that took `micros` microseconds (the ring's own unit, a whole number). The division to
   * ms is here, not at the caller: a fraction passed to a call V8 does not inline is boxed, a small allocation each
   * pass each frame, while a whole number under 2³¹ is not.
   */
  add(id: number, micros: number): void {
    let slot = this.slots.get(id);
    if (slot === undefined) slot = this.define(id);
    this.sums[slot] = this.sums[slot]! + micros / 1000;
  }

  private define(id: number): number {
    let slot: number;
    if (this.named < MAX_PASSES) {
      slot = this.name(passName("core", passNameLabel(id)));
    } else {
      if (this.other < 0) this.other = this.name(passName("core", "other"));
      slot = this.other;
    }
    this.slots.set(id, slot);
    return slot;
  }

  private name(key: string): number {
    const slot = this.named++;
    const sums = this.sums;
    Object.defineProperty(this.record, key, { enumerable: true, get: () => sums[slot]! });
    return slot;
  }
}
