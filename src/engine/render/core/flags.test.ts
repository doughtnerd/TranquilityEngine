import { afterEach, describe, expect, it } from "vitest";
import { Graphics } from "../Graphics";
import { renderCoreWanted } from "./flags";

describe("Graphics.renderCore (ADR 0829, ADR 0834)", () => {
  afterEach(() => {
    Graphics.renderCore.extraction = false;
    Graphics.renderCore.casterFeed = false;
    Graphics.renderCore.cascades = false;
    Graphics.renderCore.frame = false;
    Graphics.renderCore.worker = false;
  });

  it("is off by default, so the core's module is not wanted", () => {
    expect(Graphics.renderCore).toEqual({ extraction: false, casterFeed: false, cascades: false, frame: false, worker: false });
    expect(renderCoreWanted()).toBe(false);
  });

  it("worker alone wants nothing of the core: it only places the frame, which needs frame on", () => {
    Graphics.renderCore.worker = true;
    expect(renderCoreWanted()).toBe(false);
    Graphics.renderCore.frame = true;
    expect(renderCoreWanted()).toBe(true);
  });

  it.each(["extraction", "casterFeed", "cascades", "frame"] as const)("%s alone makes the core wanted, and off again does not", (field) => {
    Graphics.renderCore[field] = true;
    expect(renderCoreWanted()).toBe(true);
    Graphics.renderCore[field] = false;
    expect(renderCoreWanted()).toBe(false);
  });

  it("does not change the active tier or its version", () => {
    const tier = Graphics.tier;
    Graphics.renderCore.extraction = true;
    Graphics.renderCore.frame = true;
    expect(Graphics.tier).toBe(tier);
  });
});
