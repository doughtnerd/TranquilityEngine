# 0524. A stopped playlist instance takes no parameter, and the capture's leftover copies get their owners

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0230, 0343, 0514, 0516, 0521

## Context

ADRs 0514 and 0516 left open items:

- **Stale playlist handles (0514).** A stopped instance's `AudioPlaylistHandle.setParameter` still changed its local and
  wrote the instance's automation group slot. Once its last voice ends the group goes back to the host. After all 1,024
  groups have been used once, the next play reuses it, so a stale handle's write moved the **newer** instance's parameter.
  The other handle members already do nothing after stop (`stop`, `pause`, `resume`, `trigger`, `onMusic`; `fade` doesn't
  reach leaving voices), and the event handle (`core/handle.ts` `AudioHandle`) treats every call on a voice that is no
  longer current as a silent no-op.
- **`TABLES` in `capture.ts` (0516).** The capture service copied `NAME_TABLES` because it lives outside the lazy codec
  chunk (`CAPTURE_CODEC` in `vite.shared.ts`) and can't value-import `format.ts`.
- **`cutUtf8` (0516, 0521).** `format.ts` had its own code-point cut while `engine/core/byteCursor.ts` owns `utf8Prefix`.
- **Raw offsets in the saver (0516).** `save.ts` `mergeRequests` and `compressCapture` (and `assemble.ts`'s last-head walk
  and the ring's `distance`) read the record head's length and seq and the header's flags by raw byte offsets.

## Decision

We will:

1. Make `PlaylistInstance.setParameter` a silent no-op once the instance is stopped (fading out included), like the event
   handle's members after stop. `getParameter` keeps reading the value it stopped with. No generation counter is needed:
   each play has its own instance and the handle belongs to that instance, so `stopped` is the generation check.
2. Move `NAME_TABLES` / `NameTable` to `capture/nameTables.ts`: imports nothing, like `keyframeLayout.ts`, and is listed with
   it among the non-lazy files of `CAPTURE_CODEC`. `format.ts` re-exports both (its importers keep their names); `capture.ts`
   value-imports it and its `TABLES` copy is gone.
3. Add `utf8PrefixString(s, maxBytes): string` to `engine/core/byteCursor.ts` beside `utf8Prefix`. It shares the cut and
   returns `s` itself when it fits, as `cutUtf8` did. `cutUtf8` is removed; `format.ts`, `events.ts` and `recorder.ts` call
   the core function. `engine/core` is in every chunk, so this doesn't break the lazy rule.
4. Give `format.ts` the readers a writer uses on its own trusted bytes: `recordBytesAt(view, off)`,
   `recordSeqAt(view, off)`, `recordStampAt(view, off)` (epoch, seq, frame) and `setCaptureHeaderFlag(view, flag)`. The saver,
   `assemble.ts` and `ring.ts` `distance` use them. Untrusted bytes still go through `readRecordHead` / `readCaptureHeader`.
   The ring's hot-path head writes stay inline, because they must not allocate.

## Alternatives considered

- **A generation number on the handle, checked against the group** — it adds state for nothing `stopped` doesn't already say.
- **Warn once on a stale `setParameter`** — the event handle doesn't warn on stale calls, and a game that stops then
  tweaks in the same frame would get noise.
- **Use `readRecordHead` in the saver** — it validates and allocates, and it could refuse a writer's own unusual frame
  values. Trusted readers keep the bytes identical and the saver unable to refuse its own output.

## Consequences

**Positive**
- A stale playlist handle can't move another instance's parameter.
- The name-table list, the UTF-8 cut and the record-head and header-flag layout each have one owner.

**Negative / costs**
- `capture/` gains one tiny file, plus one import edge to `engine/core/byteCursor.ts` (stable).

**Behaviour changed on purpose**
- **Bug fixed: a stopped playlist instance's handle wrote its reused group's slot.** `setParameter` after `stop()` now does
  nothing, including during the stop's fade-out (before, the local and the slot changed, but the tree ignored it because
  `onParameter` already returned when stopped). Proven by `host.test.ts` "ADR 0524: a stopped instance's handle sets no
  parameter, so it can't reach the newer instance that took its group", which fails without the fix (the newer voice went
  to volume 1 instead of 0.2).
- Capture bytes are unchanged: the format round-trip, vector and save tests pass as before.

## Deprecates

`cutUtf8` (`capture/format.ts`), use `utf8PrefixString`. The `TABLES` copy in `capture.ts`.

## Open questions

None.

## References

- ADR 0514 and 0516 open questions; `npm run deps -- edges` before and after (wave 11).
