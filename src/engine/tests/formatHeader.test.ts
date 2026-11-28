// One check reads an asset file's format header (ADR 0474), seen through the format readers.
import { describe, expect, it } from "vitest";
import { checkFormat } from "../scene/formatHeader";
import { MATERIAL_FORMAT, parseMaterial } from "../scene/material";
import { parseShaderAsset } from "../scene/shaderAsset";
import { parseImportSettings } from "../scene/importSettings";
import { parseShaderGraph } from "../scene/shaderGraph";
import { parseParticleEffect } from "../scene/particles";
import { parseBlockAsset, parseSubgraphAsset } from "../scene/particleSubgraphs";
import { parseParticleGraph } from "../scene/particleGraphFormat";
import { parseSky } from "../sky/skyFormat";

const thrown = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("format header", () => {
  it("accepts the engine's former name for formats other than scenes", () => {
    expect(parseMaterial({ format: "tranquility.material@1", roughness: 0.25 }).settings.roughness).toBe(0.25);
    expect(parseShaderGraph({ format: "tranquility.shadersubgraph@1" }).graph.subgraph).toBeDefined();
    expect(parseParticleEffect({ format: "tranquility.particles@1", emitters: [] }).problems).toEqual([]);
    expect(parseParticleGraph({ format: "tranquility.particles@1", emitters: [] }).migrated).toBe(true);
    expect(parseSubgraphAsset({ format: "tranquility.particlesubgraph@1" })).not.toBeNull();
    expect(parseSky({ format: "tranquility.sky@1" }).problems).toEqual([]);
    expect(checkFormat({ format: "tranquility.material@1" }, MATERIAL_FORMAT, "m")).toMatchObject({ ok: true, format: MATERIAL_FORMAT });
    // Only the prefix is renamed: another format under the old name is still another format.
    expect(thrown(() => parseMaterial({ format: "tranquility.shader@1" }))).toBe('material: unknown format "tranquility.shader@1"; expected "myco.material@1".');
  });

  it("words a wrong header the same way for every format", () => {
    expect(thrown(() => parseMaterial({ format: "x" }, "a.mat"))).toBe('a.mat: unknown format "x"; expected "myco.material@1".');
    expect(thrown(() => parseParticleEffect({ format: "x" }, "a.fx"))).toBe('a.fx: unknown format "x"; expected "myco.particles@1".');
    expect(thrown(() => parseImportSettings({ format: 2 }, "a.meta"))).toBe('a.meta: unknown format 2; expected "myco.import@1".');
    expect(parseParticleGraph({ format: "x" }, "b.fx").problems[0]!.message).toBe('b.fx: unknown format "x"; expected "myco.particles@2" or "myco.particles@1".');
    // A sky reads anyway, with the same words and what it does about it.
    expect(parseSky({ format: "x" }, "s.sky").problems).toEqual([{ severity: "warning", message: 's.sky: unknown format "x"; expected "myco.sky@1". Reading it as "myco.sky@1".' }]);
    expect(parseBlockAsset({ format: "x" })).toBeNull();
  });

  it("keeps each format's missing-header policy and words a refusal one way", () => {
    expect(thrown(() => parseMaterial({}, "a.mat"))).toBe('a.mat: missing "format"; expected "myco.material@1".');
    expect(thrown(() => parseShaderAsset({}, "a.shader"))).toBe('a.shader: missing "format"; expected "myco.shader@1".');
    expect(thrown(() => parseImportSettings({}, "a.meta"))).toBe('a.meta: missing "format"; expected "myco.import@1".');
    expect(thrown(() => parseShaderGraph({}, "a.sg"))).toBe('a.sg: missing "format"; expected "myco.shadergraph@1" or "myco.shadersubgraph@1".');
    expect(parseSubgraphAsset({})).toBeNull();
    expect(parseBlockAsset({})).toBeNull();
    // Accepted without a header:
    expect(parseParticleEffect({ emitters: [] }).problems).toEqual([]);
    expect(parseParticleGraph({ emitters: [] }).migrated).toBe(true);
    expect(parseParticleGraph({}).problems).toEqual([]);
    expect(parseSky({}).problems).toEqual([]);
  });

  it("words a file that isn't an object one way", () => {
    expect(thrown(() => parseMaterial(3, "a.mat"))).toBe('a.mat: expected a JSON object with "format": "myco.material@1".');
    expect(parseSky([], "s.sky").problems).toEqual([{ severity: "error", message: 's.sky: expected a JSON object with "format": "myco.sky@1".' }]);
  });
});
