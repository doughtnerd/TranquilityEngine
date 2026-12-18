import { describe, expect, it } from "vitest";
import { DrawCounter, type DrawingEngine } from "./drawCounter";

/** An engine that records what it was asked to draw. */
function engine() {
  const drawn: string[] = [];
  const e: DrawingEngine = {
    drawElementsType: (mode, start, count, instances) => void drawn.push(`e${mode}:${start}:${count}:${instances}`),
    drawArraysType: (mode, start, count, instances) => void drawn.push(`a${mode}:${start}:${count}:${instances}`),
  };
  return { e, drawn };
}

describe("DrawCounter", () => {
  it("adds indexed and unindexed triangle draws, times their instances, and still draws", () => {
    const { e, drawn } = engine();
    const c = new DrawCounter();
    c.attach(e);
    e.drawElementsType(0, 0, 300); // not instanced: one
    e.drawElementsType(0, 6, 30, 5); // 10 triangles x 5
    e.drawArraysType(0, 0, 9, 0); // 0 instances means not instanced
    c.beginFrame();
    expect(c.triangles).toBe(100 + 50 + 3);
    expect(drawn).toEqual(["e0:0:300:undefined", "e0:6:30:5", "a0:0:9:0"]);
  });

  it("counts strips and fans as count - 2, and ignores lines and points", () => {
    const { e } = engine();
    const c = new DrawCounter();
    c.attach(e);
    e.drawElementsType(7, 0, 6);
    e.drawElementsType(8, 0, 5, 2);
    e.drawElementsType(1, 0, 600); // wireframe
    e.drawElementsType(2, 0, 600); // points
    e.drawArraysType(4, 0, 600); // line list
    c.beginFrame();
    expect(c.triangles).toBe(4 + 6);
  });

  it("reports the last finished frame, never the one in progress", () => {
    const { e } = engine();
    const c = new DrawCounter();
    c.attach(e);
    c.beginFrame();
    e.drawElementsType(0, 0, 30); // a shadow pass
    e.drawElementsType(0, 0, 60); // the main view
    expect(c.triangles).toBe(0); // the first frame hasn't finished
    c.beginFrame();
    expect(c.triangles).toBe(30); // read early in the next frame, before it draws anything
    e.drawElementsType(0, 0, 3);
    expect(c.triangles).toBe(30);
    expect(c.frameTriangles).toBe(1); // the frame in progress, so far
    c.beginFrame();
    expect(c.triangles).toBe(1);
    expect(c.frameTriangles).toBe(0);
  });

  it("counts a draw played back from its recorded bundle (ADR 0737) as the draw that recorded it, and a bundle a draw adds once", () => {
    // A WebGPU engine as the counter sees it: each draw records (or reuses) its context's bundle and adds it to the pass.
    const added: object[] = [];
    const context: { fastBundle?: object } = {};
    const bundle = { id: "crate" };
    const e: DrawingEngine = {
      _bundleList: { addBundle: (b) => void added.push(b) },
      _currentDrawContext: context,
      drawElementsType(_mode, _start, _count, _instances) {
        context.fastBundle = bundle; // Babylon's `_draw`: the draw records its bundle, then adds it
        this._bundleList!.addBundle(bundle);
      },
      drawArraysType: () => {},
    };
    const c = new DrawCounter();
    c.attach(e);
    c.beginFrame();
    e.drawElementsType(0, 0, 36, 4); // 12 triangles x 4 instances, recorded
    e._bundleList!.addBundle(bundle); // played back by replayedDraws.ts, without a draw
    e._bundleList!.addBundle({ id: "clear" }); // a bundle no draw recorded (a clear quad): no triangles
    c.beginFrame();
    expect(c.triangles).toBe(48 + 48);
    expect(added).toHaveLength(3); // every bundle still reaches the pass
  });
});
