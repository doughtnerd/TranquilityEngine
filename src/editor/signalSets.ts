// A set of keys held in a signal (the rows a tree has opened or closed, the images whose slices show): one way to put a
// key in or take it out, replacing the set so readers redraw; and sets kept per owner (a tree's rows per document).
import { signal } from "@preact/signals";

/** A set of keys readers redraw on: a signal, or a `KeyedSets` showing one owner's set. */
export interface KeySet {
  value: ReadonlySet<string>;
}

/** Put `key` in the set or take it out; nothing changes (and nothing redraws) when it's already so. */
export function setMember(set: KeySet, key: string, member: boolean): void {
  if (set.value.has(key) === member) return;
  const next = new Set(set.value);
  if (member) next.add(key);
  else next.delete(key);
  set.value = next;
}

const EMPTY: ReadonlySet<string> = new Set();

/**
 * One set of keys per owner, showing the set of the owner `owner()` names (read tracked, so readers redraw when either
 * changes): a tree's open rows kept per document, so the rows of one scene tab don't open or close another's.
 */
export class KeyedSets implements KeySet {
  private readonly sets = signal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  constructor(private readonly owner: () => string) {}

  get value(): ReadonlySet<string> {
    return this.sets.value.get(this.owner()) ?? EMPTY;
  }

  set value(next: ReadonlySet<string>) {
    const owner = this.owner();
    if (this.sets.peek().get(owner) === next) return;
    this.sets.value = new Map(this.sets.peek()).set(owner, next);
  }
}
