// Applying a sequence edit (ADR 0343, 0517), shared by the Sequence view and its Inspector: an edit runs against the
// sequence as drawn; a refusal is a toast ("Can't split clip: …"), a change one labelled undo step through `onEdit`,
// re-run against the document's sequence when it lands. Tap tempo goes through it too. Pure: the caller gives the
// sequence and where edits and notes go.
import type { SequenceSettings } from "../../../../engine/audio/playlist/types";
import { accept, type EditResult } from "../../../../editor/sdk/editResult";
import { setTempo } from "./sequenceEdits";
import { keepTaps, tapTempo } from "./sequenceGrid";
import { onSequence, type BodyEdit, type SeqEdit } from "./sequenceModel";

export interface SequenceRunner {
  /**
   * Run `edit` as one undo step labelled `label` (refusals as a toast; nothing when read-only); `pick` takes the sequence
   * out of its result and `after` gets the result (new ids to select). True when it ran.
   */
  run<X>(label: string, edit: (s: SequenceSettings) => EditResult<X>, pick: (x: X) => SequenceSettings, after?: (x: X) => void): boolean;
  /** An edit that gives the sequence itself. */
  runSeq(label: string, edit: SeqEdit, after?: (s: SequenceSettings) => void): boolean;
  /** An edit that gives the sequence with more (`{ seq, id }`). */
  runWith<X extends { readonly seq: SequenceSettings }>(label: string, edit: (s: SequenceSettings) => EditResult<X>, after?: (x: X) => void): boolean;
  /** A tap of tap tempo at `now` (ms) after `taps`: sets the tempo once two or more taps agree; returns the taps to keep. */
  tap(taps: readonly number[], now: number): number[];
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function sequenceRunner(seq: SequenceSettings, writable: boolean, onEdit: (label: string, edit: BodyEdit) => void, onNotify: (text: string) => void): SequenceRunner {
  function run<X>(label: string, edit: (s: SequenceSettings) => EditResult<X>, pick: (x: X) => SequenceSettings, after?: (x: X) => void): boolean {
    if (!writable) return false;
    const r = edit(seq);
    if ("refused" in r) {
      onNotify(`Can't ${lowerFirst(label)}: ${r.refused}.`);
      return false;
    }
    if (pick(r.next) !== seq) {
      onEdit(label, onSequence((cur) => {
        const r2 = edit(cur);
        return "refused" in r2 ? r2 : accept(pick(r2.next));
      }));
    }
    after?.(r.next);
    return true;
  }
  const runSeq = (label: string, edit: SeqEdit, after?: (s: SequenceSettings) => void) => run(label, edit, (x) => x, after);
  return {
    run,
    runSeq,
    runWith: (label, edit, after) => run(label, edit, (x) => x.seq, after),
    tap(taps, now) {
      const next = keepTaps([...taps], now);
      const bpm = tapTempo(next);
      if (bpm !== null) runSeq("Tap tempo", (q) => setTempo(q, bpm));
      else onNotify("Tap again on the next beat");
      return next;
    },
  };
}
