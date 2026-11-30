// A set of keys held in a signal (the rows a tree has opened or closed, the images whose slices show): one way to put a
// key in or take it out, replacing the set so readers redraw.
import type { Signal } from "@preact/signals";

/** Put `key` in the set or take it out; nothing changes (and nothing redraws) when it's already so. */
export function setMember(set: Signal<ReadonlySet<string>>, key: string, member: boolean): void {
  if (set.value.has(key) === member) return;
  const next = new Set(set.value);
  if (member) next.add(key);
  else next.delete(key);
  set.value = next;
}
