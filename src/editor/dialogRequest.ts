// A question an in-editor dialog answers (ADR 0513): app code asks and awaits the answer; the dialog's view reads the
// question showing and answers it. The question lives here, apart from the view, so actions and the session can ask
// without importing a view (views depend on app modules, never the other way).
import { signal, type ReadonlySignal } from "@preact/signals";

export interface DialogRequest<Q, A> {
  /** The question showing, or null when the dialog is closed. Reading it tracks it, like a signal. */
  readonly current: ReadonlySignal<Q | null>;
  /** Show `question`; resolves with the dialog's answer. A question already showing is answered `dismissed` first. */
  ask(question: Q): Promise<A>;
  /** Close the dialog with `answer` (the view calls it). Does nothing while no question is showing. */
  answer(answer: A): void;
}

/** A dialog's question and answer; `dismissed` answers a question that a newer one replaces. */
export function dialogRequest<Q, A>(dismissed: A): DialogRequest<Q, A> {
  const current = signal<Q | null>(null);
  let resolve: ((answer: A) => void) | null = null;
  const answer = (a: A) => {
    const r = resolve;
    if (!r) return;
    resolve = null;
    current.value = null;
    r(a);
  };
  return {
    current,
    ask(question) {
      answer(dismissed);
      return new Promise<A>((r) => {
        resolve = r;
        current.value = question;
      });
    },
    answer,
  };
}
