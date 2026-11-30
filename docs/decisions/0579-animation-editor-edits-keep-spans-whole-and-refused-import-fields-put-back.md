# 0579. Animation editor edits keep spans whole, count condition terms as the parse does, and refused import fields go back

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0373, 0534, 0547

## Context

Wave 19 reviewed the animation plugin's editor half (`src/plugins/animation/editor/`: the Animation and Timeline
windows, the graph editor, clip import settings, the skeleton, bone map and profile editors, the pose database, the 2D
tools, the debugger). No file there passes ~550 lines and each module owns one job (the `*Logic.ts` edits are pure and
tested through their interfaces), so nothing was split. The review found:

1. **Moving a ranged key in the Animation window cut it short.** `moveKeys` clamped the group by the key *starts*
   only; `withChannelKeys` then clamped each end to the clip's end, so dragging an activation span (or a subclip, notify
   state) toward the end silently shortened it. The Timeline's `moveItems` already clamps by the items' full spans.
2. **The condition editor's term limit was off by one.** `addRow` counted the join's group only when there were already
   two rows, and an "any" join of one row (which is a group too) not at all, so a row could be added that the parse
   then dropped (`a condition has at most 64 terms; dropped.`).
3. **A camera cut landed on any empty control track**, including one bound to a node for its particle or slot items
   (`every` over no keys is true).
4. **Refusable fields still read `e.currentTarget` directly** (ADR 0547 missed them): the whole clip import card (name,
   from, to, loop, mirror, compression, root motion, additive reference), its marker, event and curve rows, the
   profile editor's joint-range numbers, the bone map's bone select, the 2D bone editor's parent select, and the
   "Add property…"/"Add track…" pickers of both windows. A refused edit left the refused text or choice showing; an
   emptied number field read as 0.

## Decision

- `moveKeys` clamps the group by its extent with ranged keys' lengths (`time + len`), so a span stops whole at the
  clip's end, as the Timeline does. `selectionSpan` (key times, for copy) is unchanged. The private `channels()` copy in
  `clipEditLogic.ts` is gone; it uses `trackRowsLogic.channelsOf`.
- `addRow` counts `countTerms(rowsCondition(next))`: the condition exactly as it will be written and parsed.
- `addCameraCut` puts the cut on the track that already holds camera cuts, else on an empty control track bound to no
  node (`nodePath ""`), else makes one.
- Every field listed in 4 reads through `takeValue` / `takeNumber` / `takeChecked`. The clip card's optional numbers
  (to, compression error and rate) read through a local `takeOptional` (empty: null, inherit). The rows' number cells
  keep "not a number: no change".

## Alternatives considered

- **Refuse a move that would cut a span** — the Timeline clamps; the two windows should drag the same way.
- **Fix the term count by special cases** — counting the written condition can't drift from `rowsCondition`.

## Consequences

**Positive**
- Tests that fail without the fixes: `animationWindowLogic.test.ts` "stops a ranged key's end at the clip's end…",
  `conditionLogic.test.ts` "counts the term limit as the parse does…", `timelineLogic.test.ts` "leaves an empty control
  track bound to a node…", and the story play `ClipImportSettings.stories.tsx` `RefusedEditsPutFieldsBack`.

**Negative / costs**
- Behaviour change: an emptied From field or number cell in the clip card is now refused (it used to set 0).

## Deprecates

Nothing.

## Open questions

- `removeClip` leaves another clip's `additive.reference` naming the removed clip (the card shows it as a stale option);
  nothing reads the reference yet (T19's compile will).
- `setClipRange` doesn't check that markers, events and curve keys still fit a shortened clip.
