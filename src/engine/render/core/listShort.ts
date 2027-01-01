/**
 * @internal The words for the core's reports that something of a frame was left out (ADR 0834; the correctness review's
 * P1, C5 and C3; `docs/design/0827-render-core/layouts.md` section 17), read off the error ring: which list, or which of
 * a crowd's limits, and how many entries it left out. A list's room is counted by the feeds from what they ask to be
 * drawn (`frame/listRoom.ts`), so the engine's own frame makes none of a list; one that arrives says which count was
 * short.
 *
 * The records are of code `STATUS_BAD_ARGUMENT` but for the clusters', told apart by their `text_id`, with the count as `arg`:
 *
 * - **A list cut short** (`render-core`'s `results::short`): {@link LIST_SHORT_TEXT} plus the list.
 * - **What the frame's crowds left out** (`passes/kinds/crowd_shadow_cull.rs`' `say`, `crowds/plan.rs`' `LeftOut`):
 *   {@link CROWD_TEXT} plus the reason. These are fixed limits, or rows that name what is not there; no capacity.
 *
 * - **What the frame's terrain details left out** (`passes/kinds/terrain_details.rs`' `say`, `terrain/details/plan.rs`'
 *   `LeftOut`): {@link DETAILS_TEXT} plus the reason. Rows that name what is not there; no capacity.
 *
 * - **What a view's cluster culls had no room for** (`clusters/drops.rs`), of code `STATUS_MEMORY_REFUSED`:
 *   {@link CLUSTERS_TEXT} plus the cause. Fixed rooms as well.
 *
 * No layout revision carries these values: they are those modules' and this file's, held together by
 * `frame/coreDrawRoom.test.ts`, which has the core say the first three (`render-core`'s `tests/list_room.rs` and
 * `local_shadows_pass.rs` have it say the rest); the clusters' ids and rooms are pinned on both sides, in `render-core`'s
 * `tests/clusters_drops.rs` and in `Results.test.ts`.
 */
import { STATUS_BAD_ARGUMENT, STATUS_MEMORY_REFUSED } from "./abi";

/** What was cut (with its verb), what was left out, and why. */
type Short = readonly [what: string, left: string, why: string];

/** The error record's `text_id` of list 0; the lists follow in {@link LISTS}' order. */
const LIST_SHORT_TEXT = 0x100;

/** Each list, with the capacity that counted too little. */
const LISTS: readonly Short[] = [
  ["the passes' range table was", "ranges (with their instances)", "Capacities.ranges counts fewer than a range for each batch of each pass"],
  ["the passes' instance streams were", "instances", "Capacities.instances counts fewer than an instance for each drawable of each pass, and a second for each that crossfades"],
  ["the cameras' draw list was", "draws", "Capacities.ranges counts fewer than a draw for each submesh of each batch of each camera's pass"],
  ["the cameras' instance records were", "instance records", "Capacities.instances counts fewer than the instances the cameras' draws pack"],
  ["the shadow passes' instance lists were", "instances", "Capacities.ranges or .instances counts fewer than each shadow view's list and the casters' hold"],
  ["the shadow plan was", "shadowed lights", "Capacities.cascades or .passes counts fewer than the lights' shadow rows"],
  ["the cascades' draw list was", "draws", "Capacities.ranges counts fewer than a draw for each submesh of each batch of each cascade's lists"],
  ["the local lights' shadow draw list was", "draws", "Capacities.ranges counts fewer than a draw for each submesh of each batch of each local shadow view's lists"],
  ["the virtual shadow maps' caster list was", "casters (parts of objects, which cast no shadow there)", "Capacities.casters counts fewer than a row for each submesh of each drawable, and a second for each that crossfades"],
];

/** The error record's `text_id` of a crowd's first reason; the reasons follow in {@link CROWDS}' order. */
const CROWD_TEXT = 1;

/** What a frame's crowds leave out, by reason (`LeftOut`'s order). */
const CROWDS: readonly Short[] = [
  ["the crowds' agents were", "agents", "their archetype's row is not live or past the 64 a frame draws, or has no mesh for their tier"],
  ["the crowds' agents were", "agents", "a frame draws 65,536 agents, and no more than its skinned palettes have joints for"],
  ["the crowds' views were", "views", "a frame draws crowds in 48 views, with 1,024 draws and 4,194,304 listed agents over them"],
  ["the crowds' archetypes were", "archetypes", "their bake is not the one the frame's crowds draw with"],
  ["the crowds' levels of detail were", "levels of detail", "their material is blended, or is one the core does not draw"],
  ["the crowds' shadows were", "levels of detail", "their shadow takes more than 262,144 instances, so they cast none"],
];

/** The error record's `text_id` of the clusters' first cause ("cl", and its counter's word, 4); the causes follow in {@link CLUSTERS}' order. */
const CLUSTERS_TEXT = 0x636c0004;

/** What a view's cluster culls had no room for, by cause (`COUNTER_DROPPED_*`, then `COUNTER_LATE_DROPPED_*`). */
const CLUSTERS: readonly Short[] = [
  ["the cluster walk's stack was", "nodes", "early phase; a stack holds 64"],
  ["the clusters' walk queue was", "clusters", "a view has room for 262,144"],
  ["the clusters' draw queue was", "clusters", "early phase; a view has room for 131,072"],
  ["the clusters' late queue of instances was", "hidden instances", "a view has room for 4,096"],
  ["the clusters' late queue of nodes was", "hidden nodes", "a view has room for 16,384"],
  ["the clusters' late queue was", "hidden clusters", "a view has room for 65,536"],
  ["the cluster walk's stack was", "nodes", "late phase; a stack holds 64"],
  ["the clusters' late queue was", "uncovered clusters", "late phase; a view has room for 65,536"],
  ["the clusters' draw queue was", "clusters", "late phase; a view has room for 131,072"],
];

/** The error record's `text_id` of the first thing a plan leaves out of the clusters ("cl", past the counters' sixteen words; `clusters/drops.rs`' `TEXT_SHADOW_VIEWS`, `TEXT_SHADOW_SURFACES`, `TEXT_SURFACES`: the review's K66 and K57's). */
const CLUSTER_PLAN_TEXT = 0x636c0010;

/** What the frame's plan left out of the clusters' shadows and views: fixed limits, of code `STATUS_MEMORY_REFUSED` as the culls' are. */
const CLUSTER_PLAN: readonly Short[] = [
  ["the clusters' shadow views were", "cascade rows", "a frame has 32 shadow views over 16 cascade layers; no cluster casts in the others"],
  ["the clusters' shadow bins were", "casting surfaces", "a shadow view has 1,024 bins; the others cast nothing through their clusters"],
  ["the clusters' bins were", "surfaces", "a frame has 4,096 bins, one for each material and winding; the others are not drawn"],
];

/** The error record's `text_id` of the terrain details' first reason ("td"); the reasons follow in {@link DETAILS}' order. */
const DETAILS_TEXT = 0x74640001;

/** What a frame's terrain details leave out, by reason (`LeftOut`'s order). */
const DETAILS: readonly Short[] = [
  ["the terrains' details were", "rows of details", "their terrain or mesh is not there, they name no slot, or their range is not inside the instances' buffer"],
  ["the terrains' details were", "rows of details", "their buffer of instances is not the one the frame draws from, or was not given to the core"],
];

/** What an error record of `code` and `textId` says was left out, with its count `count`; null for any other record. */
export function listShortText(code: number, textId: number, count: number): string | null {
  const s =
    code === STATUS_BAD_ARGUMENT
      ? (LISTS[textId - LIST_SHORT_TEXT] ?? CROWDS[textId - CROWD_TEXT] ?? DETAILS[textId - DETAILS_TEXT])
      : code === STATUS_MEMORY_REFUSED
        ? (CLUSTERS[textId - CLUSTERS_TEXT] ?? CLUSTER_PLAN[textId - CLUSTER_PLAN_TEXT])
        : undefined;
  return s === undefined ? null : `${s[0]} cut short: ${count} ${s[1]} were left out of the frame (${s[2]})`;
}
