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

  const numberInput = (attrs: Record<string, string>, value: string) => {
    const el = new UIRenderElement("input");
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.value = value;
    return el;
  };

  it("steps a number field on its step from min, within min..max", () => {
    const el = numberInput({ type: "number", min: "1", max: "10", step: "3" }, "1");
    el.stepUp();
    expect(el.value).toBe("4");
    el.stepUp(2);
    expect(el.value).toBe("10");
    el.stepUp();
    expect(el.value).toBe("10");
    const off = numberInput({ type: "number", step: "0.5" }, "1.2");
    off.stepDown();
    expect(off.value).toBe("1");
  });

  it("leaves the value when the clamp to max would step it backwards (HTML's stepUp)", () => {
    // 10 is off the step from 0; the step up (12) is past max and the last step under it (9) is below 10.
    const el = numberInput({ type: "number", min: "0", max: "10", step: "3" }, "10");
    el.stepUp();
    expect(el.value).toBe("10");
    const down = numberInput({ type: "number", min: "1", max: "20", step: "5" }, "0");
    down.stepDown();
    expect(down.value).toBe("0");
  });

  it("doesn't step when min is above max", () => {
    const crossed = numberInput({ type: "number", min: "10", max: "5" }, "7");
    crossed.stepUp();
    expect(crossed.value).toBe("7");
    crossed.stepDown();
    expect(crossed.value).toBe("7");
  });

  it("keeps a media element's volume, muted state and rate until its component is made", () => {
    const video = new UIRenderElement("video");
    expect([video.volume, video.muted, video.playbackRate, video.paused]).toEqual([1, false, 1, true]);
    video.volume = 2;
    video.muted = true;
    video.playbackRate = 0;
    video.currentTime = 3;
    void video.play();
    expect([video.volume, video.muted, video.playbackRate, video.currentTime, video.paused]).toEqual([1, true, 1, 3, false]);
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
