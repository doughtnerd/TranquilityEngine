// ADR 0785 §6.2: the DBuffer's blend state per target as Babylon's alpha state takes it (GL factor enums on every
// engine), and when the tint plane can have one of its own.
import { describe, expect, it } from "vitest";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { dbufferBlendParameters, dbufferTintPlane } from "../render/babylon/geometryPasses";

// GL's ZERO, ONE, ONE_MINUS_SRC_ALPHA and DST_COLOR (WebGL 2, §5.14.3; WebGPU's engine maps the same numbers).
const ZERO = 0;
const ONE = 1;
const ONE_MINUS_SRC_ALPHA = 0x0303;
const DST_COLOR = 0x0306;

describe("the DBuffer's blend state", () => {
  it("is premultiplied over on db0–db2: colour ONE, 1 − srcA; weight ZERO, 1 − srcA (the weights multiply down)", () => {
    const over = [ONE, ONE_MINUS_SRC_ALPHA, ZERO, ONE_MINUS_SRC_ALPHA];
    expect(dbufferBlendParameters(false)).toEqual([over, over, over]);
    expect(Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA).toBe(ONE_MINUS_SRC_ALPHA);
  });

  it("multiplies the tint plane db3 (colour DST_COLOR, ZERO; alpha kept) when it is allocated", () => {
    const params = dbufferBlendParameters(true);
    expect(params).toHaveLength(4);
    expect(params[3]).toEqual([DST_COLOR, ZERO, ZERO, ONE]);
    expect(params.slice(0, 3)).toEqual(dbufferBlendParameters(false));
    expect(Constants.GL_ALPHA_FUNCTION_DST_COLOR).toBe(DST_COLOR);
  });

  it("is made once: the same frozen arrays every call (no per-frame allocation)", () => {
    expect(dbufferBlendParameters(true)).toBe(dbufferBlendParameters(true));
    expect(Object.isFrozen(dbufferBlendParameters(false))).toBe(true);
    expect(Object.isFrozen(dbufferBlendParameters(false)[0])).toBe(true);
  });

  it("allocates the tint plane only where the device blends each target on its own", () => {
    const engine = new NullEngine();
    try {
      const caps = engine.getCaps();
      caps.blendParametersPerTarget = true; // WebGPU, or WebGL2 with OES_draw_buffers_indexed
      expect(dbufferTintPlane(engine)).toBe(true);
      caps.blendParametersPerTarget = false;
      expect(dbufferTintPlane(engine)).toBe(false);
    } finally {
      engine.dispose();
    }
  });
});
