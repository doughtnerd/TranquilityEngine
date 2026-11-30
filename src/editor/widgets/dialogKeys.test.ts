// The Enter rule of form dialogs (dialogKeys.ts): a field or checkbox confirms, a button presses itself.
import { describe, expect, it } from "vitest";
import { confirmsDialog } from "./dialogKeys";

const on = (tagName: string | null, key = "Enter") => ({ key, target: tagName === null ? null : ({ tagName } as unknown as EventTarget) });

describe("confirmsDialog", () => {
  it("confirms on Enter from a text field, a checkbox, a select or the dialog itself", () => {
    expect(confirmsDialog(on("INPUT"))).toBe(true);
    expect(confirmsDialog(on("SELECT"))).toBe(true);
    expect(confirmsDialog(on("DIV"))).toBe(true);
    expect(confirmsDialog(on(null))).toBe(true);
  });

  it("leaves Enter on a button (Cancel), a link or a text area to that element", () => {
    expect(confirmsDialog(on("BUTTON"))).toBe(false);
    expect(confirmsDialog(on("button"))).toBe(false); // an XHTML document's lower-case tag names
    expect(confirmsDialog(on("A"))).toBe(false);
    expect(confirmsDialog(on("TEXTAREA"))).toBe(false);
  });

  it("ignores other keys", () => {
    expect(confirmsDialog(on("INPUT", "Escape"))).toBe(false);
    expect(confirmsDialog(on("INPUT", " "))).toBe(false);
  });
});
