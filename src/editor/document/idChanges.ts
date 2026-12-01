// Which node ids a scene document's edits changed between two states of its edit history (ADR 0648): read from the
// history itself, so it holds for undo, redo, branches and a history restored from disk. Saving a file whose ids
// changed follows them into the overrides of its instances elsewhere (`instanceIdChanges.ts`).
import { mapEntryNodeRefs } from "../../engine/scene/nodeReferences";
import type { HistoryState } from "./HistoryTree";
import type { DocPatch } from "./patch";

/** The ids a patch removes and the ids it adds (relative to the state it applies to, `other` being the reverse patch). */
function removedAndAdded(patch: DocPatch | undefined, other: DocPatch | undefined): { removed: string[]; added: string[] } {
  const removed: string[] = [], added: string[] = [];
  for (const [id, value] of Object.entries(patch?.nodes ?? {})) {
    if (value === null) removed.push(id);
    else if (other?.nodes?.[id] === null) added.push(id);
  }
  return { removed, added };
}

/**
 * One step in one direction: `[from, to]` when it is a Change Id (it removed one node entry and added the same node
 * under another id, references to it following, as `RenameNodeId` does), else the ids it removed.
 */
function stepOf(patch: DocPatch | undefined, other: DocPatch | undefined): { renamed: [string, string] } | { removed: string[] } {
  const { removed, added } = removedAndAdded(patch, other);
  if (removed.length === 1 && added.length === 1) {
    const [from] = removed, [to] = added;
    const before = other?.nodes?.[from], after = patch?.nodes?.[to];
    const remap = (id: string) => (id === from ? to : id);
    if (before && after && JSON.stringify(mapEntryNodeRefs({ ...before, id: to }, remap)) === JSON.stringify(after)) return { renamed: [from, to] };
  }
  return { removed };
}

/**
 * The node ids changed between history states `from` and `to` (both of `states`): each id of the document in state
 * `from` whose node has another id in state `to`, mapped to that id. Nodes removed on the way (and new nodes that took
 * a removed node's id) aren't in it. Empty when either state isn't in the history.
 */
export function idChangesBetween(states: readonly HistoryState[], from: number, to: number): Map<string, string> {
  const bySeq = new Map(states.map((s) => [s.seq, s]));
  if (!bySeq.has(from) || !bySeq.has(to) || from === to) return new Map();
  const toRoot = (seq: number) => {
    const out: HistoryState[] = [];
    for (let s = bySeq.get(seq); s; s = bySeq.get(s.parent)) out.push(s);
    return out;
  };
  const upAll = toRoot(from), downAll = toRoot(to);
  const onDown = new Set(downAll.map((s) => s.seq));
  const common = upAll.findIndex((s) => onDown.has(s.seq));
  if (common < 0) return new Map();
  const up = upAll.slice(0, common);
  const down = downAll.slice(0, downAll.findIndex((s) => s.seq === upAll[common].seq)).reverse();

  // Each id of state `from` → the id its node has now (null once removed).
  const now = new Map<string, string | null>();
  const holderOf = (id: string): string | null => {
    for (const [k, v] of now) if (v === id) return k;
    return now.has(id) ? null : id; // an id already moved away or removed names a new node now
  };
  const walk = (step: ReturnType<typeof stepOf>) => {
    if ("renamed" in step) {
      const holder = holderOf(step.renamed[0]);
      if (holder !== null) now.set(holder, step.renamed[1]);
    } else {
      for (const id of step.removed) {
        const holder = holderOf(id);
        if (holder !== null) now.set(holder, null);
      }
    }
  };
  for (const s of up) walk(stepOf(s.undo, s.redo));
  for (const s of down) walk(stepOf(s.redo, s.undo));
  const out = new Map<string, string>();
  for (const [k, v] of now) if (v !== null && v !== k) out.set(k, v);
  return out;
}
