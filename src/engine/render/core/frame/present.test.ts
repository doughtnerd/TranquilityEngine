// The core frame's presenter (task D23): through the hook's interface (`Presenter`, `hooks.ts`), with a host whose
// planned view rows are plain columns, as `CoreHost.plannedViews` gives them. What the core draws of them is
// `render-core`'s `tests/present.rs`; the calls on the null device are `coreFrameCalls.test.ts`.
import { describe, expect, it } from "vitest";
import { World } from "../../../core/World";
import { VIEW_KIND_CAMERA, VIEW_KIND_PREVIEW, VIEW_KIND_PROBE, VIEW_KIND_TEXTURE } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreFrameContext } from "./hooks";
import { presenter } from "./present";

/** A host with `count` planned rows of these kinds, and their `presentSurface` column as a writer left it. */
function context(kinds: number[], shown: number[], count = kinds.length) {
  const columns = { kind: Uint8Array.from(kinds), presentSurface: Uint32Array.from(shown) };
  const planned = { count, columns };
  let asked = 0;
  const host = {
    plannedViews: () => {
      asked++;
      return planned;
    },
  } as unknown as CoreHost;
  return { ctx: { host } as unknown as CoreFrameContext, columns, planned, asked: () => asked };
}

const world = new World("runtime", {}, { name: "present" });

describe("the core frame's presenter (D23)", () => {
  it("shows every canvas camera's view on the configured surface, and leaves a texture's and a probe's as written", () => {
    const { ctx, columns } = context([VIEW_KIND_CAMERA, VIEW_KIND_TEXTURE, VIEW_KIND_CAMERA, VIEW_KIND_PROBE, VIEW_KIND_PREVIEW], [0, 0, 0, 0, 0]);
    const part = presenter(ctx);
    part.configured!(3, 640, 360);
    part.frame!(world);
    expect([...columns.presentSurface]).toEqual([3, 0, 3, 0, 3]);
  });

  it("follows the surface: a new handle after a device is replaced, none once released", () => {
    const { ctx, columns } = context([VIEW_KIND_CAMERA, VIEW_KIND_CAMERA], [0, 0]);
    const part = presenter(ctx);
    part.configured!(1, 640, 360);
    part.frame!(world);
    expect([...columns.presentSurface]).toEqual([1, 1]);
    part.released!(1);
    part.frame!(world);
    expect([...columns.presentSurface]).toEqual([0, 0]);
    part.configured!(2, 640, 360);
    part.released!(1); // an old handle's release does not take the new one away
    part.frame!(world);
    expect([...columns.presentSurface]).toEqual([2, 2]);
  });

  it("writes only the rows this frame planned, reading the rows afresh each frame", () => {
    const { ctx, columns, planned, asked } = context([VIEW_KIND_CAMERA, VIEW_KIND_CAMERA, VIEW_KIND_CAMERA], [0, 0, 9], 2);
    const part = presenter(ctx);
    part.configured!(4, 320, 200);
    part.frame!(world);
    expect([...columns.presentSurface]).toEqual([4, 4, 9]);
    planned.count = 3;
    part.frame!(world);
    expect([...columns.presentSurface]).toEqual([4, 4, 4]);
    expect(asked()).toBe(2);
  });

  it("writes 0 before the surface is sized", () => {
    const { ctx, columns } = context([VIEW_KIND_CAMERA], [5]);
    presenter(ctx).frame!(world);
    expect([...columns.presentSurface]).toEqual([0]);
  });
});
