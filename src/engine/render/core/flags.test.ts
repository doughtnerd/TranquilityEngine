import { afterEach, describe, expect, it } from "vitest";
import { Graphics } from "../Graphics";
import { renderCoreWanted } from "./flags";

describe("Graphics.renderCore (ADR 0829)", () => {
  afterEach(() => {
    Graphics.renderCore.extraction = false;
    Graphics.renderCore.casterFeed = false;
    Graphics.renderCore.cascades = false;
  });

  it("is off by default, so the core's module is not wanted", () => {
    expect(Graphics.renderCore).toEqual({ extraction: false, casterFeed: false, cascades: false });
    expect(renderCoreWanted()).toBe(false);
  });

  it.each(["extraction", "casterFeed", "cascades"] as const)("%s alone makes the core wanted, and off again does not", (field) => {
    Graphics.renderCore[field] = true;
    expect(renderCoreWanted()).toBe(true);
    Graphics.renderCore[field] = false;
    expect(renderCoreWanted()).toBe(false);
  });

  it("does not change the active tier or its version", () => {
    const tier = Graphics.tier;
    Graphics.renderCore.extraction = true;
    expect(Graphics.tier).toBe(tier);
  });
});
