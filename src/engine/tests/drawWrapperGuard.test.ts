import { describe, expect, it } from "vitest";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import "../render/babylon/drawWrapperGuard";

/** An engine that makes material contexts, as WebGPU's does (NullEngine's makes none). */
function fakeEngine(): { engine: AbstractEngine; made: object[] } {
  const made: object[] = [];
  const engine = {
    createMaterialContext: () => {
      const ctx = {};
      made.push(ctx);
      return ctx;
    },
    createDrawContext: () => undefined,
  } as unknown as AbstractEngine;
  return { engine, made };
}

describe("draw wrapper guard", () => {
  it("gives a wrapper whose context was cleared a new one when it gets an effect", () => {
    const { engine, made } = fakeEngine();
    const wrapper = new DrawWrapper(engine);
    // As `SubMesh.setEffect(null)` leaves it when the mesh's material changes during a shadow pass.
    wrapper.setEffect(null);
    wrapper.materialContext = undefined;
    const effect = { getEngine: () => engine } as unknown as Effect;
    wrapper.setEffect(effect, "");
    expect(wrapper.effect).toBe(effect);
    expect(wrapper.materialContext).toBe(made[made.length - 1]);
    expect(made).toHaveLength(2); // the constructor's and the new one
  });

  it("keeps a wrapper's own context", () => {
    const { engine, made } = fakeEngine();
    const wrapper = new DrawWrapper(engine);
    const own = wrapper.materialContext;
    wrapper.setEffect({ getEngine: () => engine } as unknown as Effect, "");
    expect(wrapper.materialContext).toBe(own);
    expect(made).toHaveLength(1);
  });
});
