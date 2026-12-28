// Which rows' pipelines the worker's core has made, from its answers (task FX23, Q2): `pagePipelines.ts`. The rows'
// side, over a real World and the worker's own logic, is in `WorkerSurface.test.ts`.
import { describe, expect, it } from "vitest";
import { PagePipelines } from "./pagePipelines";

/** Rows written now, and then sent as message `id`; whether their pipelines are made. */
function listed(p: PagePipelines, id: number): () => boolean {
  const mark = p.mark();
  p.sent(id);
  return () => p.settled() >= mark;
}

describe("PagePipelines", () => {
  it("settles rows by the answer of the frame that carried them, or a later one's, with nothing pending", () => {
    const p = new PagePipelines();
    p.sent(1);
    const ready = listed(p, 2);
    expect(ready()).toBe(false); // before any answer
    p.drew(1, 0); // a frame without them
    expect(ready()).toBe(false);
    p.drew(2, 3);
    expect(ready()).toBe(false);
    p.sent(3);
    p.drew(3, 0);
    expect(ready()).toBe(true);
  });

  it("does not take the answer of a frame drawn without a missed one's rows", () => {
    const p = new PagePipelines();
    p.sent(1);
    p.drew(1, 0);
    const ready = listed(p, 2);
    p.sent(3); // in flight behind it, as 2 is missed
    p.missed();
    p.drew(3, 0);
    expect(ready()).toBe(false);
    p.sent(4); // whole again
    p.drew(4, 0);
    expect(ready()).toBe(true);
  });

  it("knows nothing of another device's pipelines until a frame sent after it is drawn", () => {
    const p = new PagePipelines();
    p.sent(1);
    p.drew(1, 0);
    p.forget();
    expect(p.settled()).toBe(-1);
    p.drew(1, 0); // late, of the device before
    expect(p.settled()).toBe(-1);
    p.sent(2);
    p.drew(2, 0);
    expect(p.settled()).toBe(2);
  });
});
