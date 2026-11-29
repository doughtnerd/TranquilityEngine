import { describe, expect, it } from "vitest";
import { UIRenderElement } from "./renderer";

// The renderer's nodes as actions, attachments and `bind:this` use them: the DOM's Element subset (ADR 0423, 0512).
describe("renderer nodes: the Element subset", () => {
  it("adds each class once, as the DOM's classList does", () => {
    const el = new UIRenderElement("div");
    el.classList.add("a", "a", "b");
    expect(el.className).toBe("a b");
    el.classList.add("b", "c", "c");
    expect(el.className).toBe("a b c");
  });

  it("names a dataset key's attribute by HTML's rule, cssFloat too", () => {
    const el = new UIRenderElement("div");
    el.dataset.cssFloat = "left";
    el.dataset.fooBar = "1";
    expect(el.getAttribute("data-css-float")).toBe("left");
    expect(el.hasAttribute("data-float")).toBe(false);
    expect(el.dataset.cssFloat).toBe("left");
    expect(Object.keys(el.dataset)).toEqual(["cssFloat", "fooBar"]);
    delete el.dataset.cssFloat;
    expect(el.getAttributeNames()).toEqual(["data-foo-bar"]);
  });

  it("keeps attributes named like Object's members as attributes", () => {
    const box = new UIRenderElement("input");
    box.setAttribute("type", "checkbox");
    // Not one of HTML's defaults (`defaultValue`, `defaultChecked`, `defaultSelected`): it doesn't check the box.
    box.setAttribute("constructor", "x");
    expect(box.getAttribute("constructor")).toBe("x");
    expect(box.checked).toBe(false);
    expect(box.defaultChecked).toBe(false);
    const div = new UIRenderElement("div");
    // Not an enumerated attribute (`translate`, `draggable`, `spellcheck`): the boolean is written as its word.
    div.setAttribute("toString", true);
    expect(div.getAttribute("toString")).toBe("true");
    div.setAttribute("draggable", false);
    expect(div.getAttribute("draggable")).toBe("false");
  });
});
