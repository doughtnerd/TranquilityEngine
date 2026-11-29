// ADR 0534: a controlled control's change reads the user's choice and puts the control back as it was rendered, so a
// refused edit (no re-render) leaves it showing the document's value. The panels' stories check it in place.
import { describe, expect, it } from "vitest";
import { takeChecked, takeValue } from "./controlledInput";

describe("a controlled control's change", () => {
  it("reads a ticked checkbox and puts it back unticked until a render sets it", () => {
    const box = { checked: true };
    expect(takeChecked({ currentTarget: box as unknown as EventTarget })).toBe(true);
    expect(box.checked).toBe(false);
    box.checked = false;
    expect(takeChecked({ currentTarget: box as unknown as EventTarget })).toBe(false);
    expect(box.checked).toBe(true);
  });

  it("reads a select's choice and puts back the rendered value", () => {
    const select = { value: "bool" };
    expect(takeValue({ currentTarget: select as unknown as EventTarget }, "float")).toBe("bool");
    expect(select.value).toBe("float");
  });
});
