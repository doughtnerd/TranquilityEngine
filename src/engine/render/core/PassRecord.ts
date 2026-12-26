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
 * passes of the kinds' modules (CM3; layout revision 11's names 80 to 90) are `skin`, `instanceCull`, `pyramid`,
 * `clustersEarly`, `clustersLate`, `clusterShadowCull`, `crowdShadowCull`, `crowds`, `terrain`, `terrainDetails` and
 * `hairPrepass`, the names the core's own key ranges have (`pipeline/keys.rs`); any other text id is `pass <id>`. At
 * most {@link MAX_PASSES} names; the passes of later ones are summed into `core / other`.
 *
 * Internal to the render core: never part of the public API. Imports only the renderer-neutral naming of pass times.
 */
import { passName, type PassMs } from "../passTimes";
import {
  PASS_NAME_CASCADES_AFTER,
  PASS_NAME_CASCADES_BEFORE,
  PASS_NAME_CLUSTER_SHADOW_CULL,
  PASS_NAME_CLUSTERS_EARLY,
  PASS_NAME_CLUSTERS_LATE,
  PASS_NAME_COLOUR,
  PASS_NAME_CROWD_SHADOW_CULL,
  PASS_NAME_CROWDS,
  PASS_NAME_GEOMETRY,
  PASS_NAME_HAIR_PREPASS,
  PASS_NAME_INSTANCE_CULL,
  PASS_NAME_PRESENT,
  PASS_NAME_PYRAMID,
  PASS_NAME_SHADOW_FIRST,
  PASS_NAME_SHADOW_MOST,
  PASS_NAME_SKIN,
  PASS_NAME_TERRAIN,
  PASS_NAME_TERRAIN_DETAILS,
  PASS_NAME_TONEMAP,
} from "./abi";

/**
 * Names a record holds at most (the frame graph's own `PassTimes` holds 256): room for every name the core has, its
 * six fixed passes, the eleven kinds' modules and `PASS_NAME_SHADOW_MOST` shadow maps.
 */
export const MAX_PASSES = 128;

const KNOWN = new Map<number, string>([
  [PASS_NAME_CASCADES_BEFORE, "cascadesBefore"],
  [PASS_NAME_CASCADES_AFTER, "cascadesAfter"],
  [PASS_NAME_GEOMETRY, "geometry"],
  [PASS_NAME_COLOUR, "colour"],
  [PASS_NAME_TONEMAP, "tonemap"],
  [PASS_NAME_PRESENT, "present"],
  [PASS_NAME_SKIN, "skin"],
  [PASS_NAME_INSTANCE_CULL, "instanceCull"],
  [PASS_NAME_PYRAMID, "pyramid"],
  [PASS_NAME_CLUSTERS_EARLY, "clustersEarly"],
  [PASS_NAME_CLUSTERS_LATE, "clustersLate"],
  [PASS_NAME_CLUSTER_SHADOW_CULL, "clusterShadowCull"],
  [PASS_NAME_CROWD_SHADOW_CULL, "crowdShadowCull"],
  [PASS_NAME_CROWDS, "crowds"],
  [PASS_NAME_TERRAIN, "terrain"],
  [PASS_NAME_TERRAIN_DETAILS, "terrainDetails"],
  [PASS_NAME_HAIR_PREPASS, "hairPrepass"],
]);

/** The label of a name id that is not one of the fixed names: a shadow map's `shadow<i>`, else `pass <id>`. */
function labelOf(id: number): string {
  const shadow = id - PASS_NAME_SHADOW_FIRST;
  return shadow >= 0 && shadow < PASS_NAME_SHADOW_MOST ? `shadow${shadow}` : `pass ${id}`;
}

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

  /** Adds a pass of text id `id` that took `ms`. */
  add(id: number, ms: number): void {
    let slot = this.slots.get(id);
    if (slot === undefined) slot = this.define(id);
    this.sums[slot] = this.sums[slot]! + ms;
  }

  private define(id: number): number {
    let slot: number;
    if (this.named < MAX_PASSES) {
      slot = this.name(passName("core", KNOWN.get(id) ?? labelOf(id)));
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
