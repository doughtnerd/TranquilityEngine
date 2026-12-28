/**
 * @internal The words for the core's reports that something of a frame was left out (ADR 0834; the correctness review's
 * P1, C5 and C3; `docs/design/0827-render-core/layouts.md` section 17), read off the error ring: which list, or which of
 * a crowd's limits, and how many entries it left out. A list's room is counted by the feeds from what they ask to be
 * drawn (`frame/listRoom.ts`), so the engine's own frame makes none of a list; one that arrives says which count was
 * short.
 *
 * The records are of code `STATUS_BAD_ARGUMENT`, told apart by their `text_id`, with the count as `arg`:
 *
 * - **A list cut short** (`render-core`'s `results::short`): {@link LIST_SHORT_TEXT} plus the list.
 * - **What the frame's crowds left out** (`passes/kinds/crowd_shadow_cull.rs`' `say`, `crowds/plan.rs`' `LeftOut`):
 *   {@link CROWD_TEXT} plus the reason. These are fixed limits, or rows that name what is not there; no capacity.
 *
 * No layout revision carries these values: they are those modules' and this file's, held together by
 * `frame/coreDrawRoom.test.ts`, which has the core say the first three (`render-core`'s `tests/list_room.rs`,
 * `local_shadows_pass.rs` and `shadows_pass.rs` have it say the rest).
 */
import { STATUS_BAD_ARGUMENT } from "./abi";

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

/** What an error record of `code` and `textId` says was left out, with its count `count`; null for any other record. */
export function listShortText(code: number, textId: number, count: number): string | null {
  if (code !== STATUS_BAD_ARGUMENT) return null;
  const s = LISTS[textId - LIST_SHORT_TEXT] ?? CROWDS[textId - CROWD_TEXT];
  return s === undefined ? null : `${s[0]} cut short: ${count} ${s[1]} were left out of the frame (${s[2]})`;
}
