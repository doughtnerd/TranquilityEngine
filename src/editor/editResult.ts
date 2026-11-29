// One refused-or-next result for every editor's edits (ADR 0307, 0313, 0523): every pure edit a user can get refused
// (segment, rule, event and music tree, every settings edit with a rule of its own, parameter list) returns `EditResult`.
// These are plain values with no editor state, so models anywhere (the editor's root, its views, the Studio) build and
// read them; applying one (the status bar, the message log, the undo step) is the SDK's `applyEdit` (`sdk/editResult.ts`),
// which re-exports these under the same `myco/editor` names.

/** The next value, or why the edit was refused (nothing changes). */
export type EditResult<T> = { readonly next: T } | { readonly refused: string };

export const accept = <T>(next: T): EditResult<T> => ({ next });
export const refuse = (reason: string): { readonly refused: string } => ({ refused: reason });

/**
 * Why `result` was refused, or null when it was accepted. A view's "disabled" check asks the edit itself (ADR 0313):
 * `disabled={refusalOf(duplicateNode(root, path)) !== null}`, so the rule lives in one place.
 */
export const refusalOf = <T>(result: EditResult<T>): string | null => ("refused" in result ? result.refused : null);

/** `result`'s next value passed through `f`; a refusal stays. */
export function mapEdit<T, U>(result: EditResult<T>, f: (next: T) => U): EditResult<U> {
  return "refused" in result ? result : { next: f(result.next) };
}

/**
 * Lift an edit of `part` (a segment, a container) into the `whole` it sits in: refused stays refused, `part` itself
 * (nothing changed) is `whole` itself, and a new part is `place(next)`.
 */
export function placeEdit<P, W>(result: EditResult<P>, part: P, whole: W, place: (next: P) => W): EditResult<W> {
  if ("refused" in result) return result;
  return accept(result.next === part ? whole : place(result.next));
}
