// ADR 0821 (gap 13): a canvas keeps its last image while its frame graph is rebuilt.
import { describe, expect, it } from "vitest";
import { HOLD_MS, ImageHold } from "../render/imageHold";

describe("the image a canvas keeps while its renderer can't draw (ADR 0821)", () => {
  it("is nothing before a frame was drawn: the first frames show the clear colour", () => {
    const hold = new ImageHold();
    expect(hold.keep(800, 600, 0)).toBe(false);
  });

  it("is the last drawn frame, for every frame of a rebuild", () => {
    const hold = new ImageHold();
    hold.drew(800, 600);
    expect(hold.keep(800, 600, 100)).toBe(true);
    expect(hold.keep(800, 600, 116)).toBe(true);
    expect(hold.keep(800, 600, 100 + HOLD_MS)).toBe(true);
  });

  it("is given up when the drawing buffer has another size: the browser cleared the canvas", () => {
    const hold = new ImageHold();
    hold.drew(800, 600);
    expect(hold.keep(1024, 600, 100)).toBe(false);
    expect(hold.keep(800, 601, 100)).toBe(false);
  });

  it("is given up once a rebuild has taken too long, counted from its first frame", () => {
    const hold = new ImageHold();
    hold.drew(800, 600);
    expect(hold.keep(800, 600, 5000)).toBe(true);
    expect(hold.keep(800, 600, 5000 + HOLD_MS + 1)).toBe(false);
    hold.cleared();
    expect(hold.keep(800, 600, 5000 + HOLD_MS + 17)).toBe(false); // cleared: nothing to keep until the next drawn frame
  });

  it("starts a new count with each rebuild", () => {
    const hold = new ImageHold();
    hold.drew(800, 600);
    expect(hold.keep(800, 600, 0)).toBe(true);
    hold.drew(800, 600);
    expect(hold.keep(800, 600, HOLD_MS + 500)).toBe(true);
  });

  it("is nothing after the canvas was cleared for a frame without cameras", () => {
    const hold = new ImageHold();
    hold.drew(800, 600);
    hold.cleared();
    expect(hold.keep(800, 600, 10)).toBe(false);
  });

  it("says whether the canvas shows a frame of a size (gap 17: frames drawn off it keep that frame)", () => {
    const hold = new ImageHold();
    expect(hold.shows(800, 600)).toBe(false); // nothing drawn yet
    hold.drew(800, 600);
    expect(hold.shows(800, 600)).toBe(true);
    expect(hold.shows(1024, 600)).toBe(false); // resized: the browser cleared it
    expect(hold.keep(800, 600, 0)).toBe(true);
    expect(hold.shows(800, 600)).toBe(true); // however long the frames off the canvas go on
    hold.cleared();
    expect(hold.shows(800, 600)).toBe(false);
  });
});
