// ADR 0524 (extends 0516; api-and-models §5.2, §5.3 NAMES): the capture's name tables, in their order. A NAMES record's
// `table` and the event sink's interned maps index this list, and META's `names` has one key per entry.
//
// **Chunk boundary.** The codec (`format.ts` and the rest of `capture/`) is a lazy chunk (ADR 0230), while `capture.ts`, the
// service every game has, seeds and reads the tables too. So, as `keyframeLayout.ts` holds the KEYFRAME row layout, this file
// holds only the list: it imports nothing, `format.ts` re-exports it, and `capture.ts` value-imports it, never the codec.

/** NAMES `table`, and the META `names` keys in the same order. The `buses` table is keyed by bus **slot** (`busRef & 0xff`), written into META by the saver; the event sink never interns into it. */
export const NAME_TABLES = ["clips", "buses", "events", "parameters", "snapshots", "targets"] as const;
export type NameTable = (typeof NAME_TABLES)[number];
