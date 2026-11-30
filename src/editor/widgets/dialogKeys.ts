// The Enter rule of form dialogs (Save Layout, Add Panels, New Script, New Project): Enter confirms the dialog from a
// field or a checkbox, but not from a button, which Enter presses itself (Enter on Cancel cancels). Pure, so it is
// tested without a DOM; the tag name is read rather than `instanceof`, since a detached panel window (ADR 0174) has
// its own element classes.

/** The parts of a key event the rule reads. */
export interface DialogKey {
  readonly key: string;
  readonly target: EventTarget | null;
}

/** Elements that act on Enter themselves: a button presses, a link follows, a text area takes a new line. */
const OWN_ENTER = new Set(["BUTTON", "A", "TEXTAREA"]);

/** Whether this key press confirms the dialog: Enter, from anything but an element that acts on Enter itself. */
export function confirmsDialog(e: DialogKey): boolean {
  if (e.key !== "Enter") return false;
  const tag = (e.target as { tagName?: unknown } | null)?.tagName;
  return !(typeof tag === "string" && OWN_ENTER.has(tag.toUpperCase()));
}
