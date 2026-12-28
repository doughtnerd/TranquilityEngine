/**
 * @internal The core's reports that a list of a frame was cut short (ADR 0834; the correctness review's P1, C5 and C3;
 * `docs/design/0827-render-core/layouts.md` section 17), read off the error ring: which list, and how many entries it
 * left out. A list's room is counted by the feeds from what they ask to be drawn (`frame/listRoom.ts`), so the
 * engine's own frame makes none of these; one that arrives says which count was short.
 *
 * The record is `render-core`'s `results::short`: code `STATUS_BAD_ARGUMENT`, `text_id` {@link LIST_SHORT_TEXT} plus
 * the list, `arg` the count. No layout revision carries these values: they are that module's and this file's, held
 * together by `frame/coreDrawRoom.test.ts`, which has the core say the first three (the fourth is next in the core's
 * order; `render-core`'s `tests/list_room.rs` has the core say it).
 */
import { STATUS_BAD_ARGUMENT } from "./abi";

/** The error record's `text_id` of list 0; the lists follow in {@link LISTS}' order. */
const LIST_SHORT_TEXT = 0x100;

/** Each list: what was cut (with its verb) and what was left out, and the capacity that counted too little. */
const LISTS: readonly { readonly what: string; readonly left: string; readonly capacity: string }[] = [
  { what: "the passes' range table was", left: "ranges (with their instances)", capacity: "Capacities.ranges counts fewer than a range for each batch of each pass" },
  { what: "the passes' instance streams were", left: "instances", capacity: "Capacities.instances counts fewer than an instance for each drawable of each pass, and a second for each that crossfades" },
  { what: "the cameras' draw list was", left: "draws", capacity: "Capacities.ranges counts fewer than a draw for each submesh of each batch of each camera's pass" },
  { what: "the cameras' instance records were", left: "instance records", capacity: "Capacities.instances counts fewer than the instances the cameras' draws pack" },
];

/** The list an error record of `code` and `textId` says was cut short (its place in the core's order, under 32), or -1 for any other record. */
export function listShort(code: number, textId: number): number {
  const list = textId - LIST_SHORT_TEXT;
  return code === STATUS_BAD_ARGUMENT && list >= 0 && list < LISTS.length ? list : -1;
}

/** What to say of list `list` (from {@link listShort}) cut short by `count` entries. */
export function listShortText(list: number, count: number): string {
  const l = LISTS[list]!;
  return `${l.what} cut short: ${count} ${l.left} were left out of the frame (${l.capacity})`;
}
