// A controlled control's change read through an edit that may refuse it (ADR 0534). Preact writes a controlled
// checkbox's `checked` or a select's `value` only when it re-renders, and it compares with the element's own value
// then. A refused edit (an EditResult refusal, a read-only project's document, a validation rule) changes no state, so
// nothing re-renders and the element would keep showing the refused choice. These read the user's choice and put the
// element back as it was rendered: an accepted edit re-renders it with the new value (which now differs from the
// element, so Preact writes it), a refused one leaves it showing what the document holds. Call once per change, before
// the edit.

/** The element a change event came from (its `currentTarget`). */
type ChangeEvent = Pick<Event, "currentTarget">;

/** A controlled checkbox's change: whether the user ticked it. The box goes back to how it was rendered (the opposite). */
export function takeChecked(e: ChangeEvent): boolean {
  const box = e.currentTarget as HTMLInputElement;
  const on = box.checked;
  box.checked = !on;
  return on;
}

/** A controlled select's (or field's) change: the value the user chose. The element goes back to `shown`, its rendered value. */
export function takeValue(e: ChangeEvent, shown: string): string {
  const el = e.currentTarget as HTMLSelectElement | HTMLInputElement;
  const value = el.value;
  el.value = shown;
  return value;
}

/**
 * A controlled number field's change (ADR 0540): the number the user entered, NaN when the field is empty or isn't a
 * number. The field goes back to `shown`, its rendered value (`""` for none).
 */
export function takeNumber(e: ChangeEvent, shown: number | string): number {
  const text = takeValue(e, String(shown)).trim();
  return text === "" ? NaN : Number(text);
}
