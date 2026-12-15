// ADR 0761 §7: the Terrain card's detail edits, as new settings that format to the terrain file.
import { describe, expect, it } from "vitest";
import { BUILTIN_GRASS, defaultTerrainDetail, defaultTerrainSettings, formatTerrain, parseTerrain } from "../runtime/format";
import { addDetail, removeDetail, setDetail } from "./terrainDetailEdits";

describe("terrain detail edits (ADR 0761 §7)", () => {
  it("adds, changes and removes a layer's details without touching the settings they came from", () => {
    const s0 = defaultTerrainSettings();
    s0.layers.push({ ...s0.layers[0]!, details: [] });
    const s1 = addDetail(s0, 1);
    expect(s0.layers[1]!.details).toEqual([]);
    expect(s1.layers[1]!.details).toEqual([defaultTerrainDetail()]);
    expect(s1.layers[0]).toBe(s0.layers[0]);
    const s2 = setDetail(addDetail(s1, 1), 1, 1, { mesh: "asset:models/fern.glb", density: 3, scale: [2, 0.5] });
    expect(s2.layers[1]!.details.map((d) => d.mesh)).toEqual([BUILTIN_GRASS, "asset:models/fern.glb"]);
    expect(s2.layers[1]!.details[1]!.scale).toEqual([0.5, 2]);
    // What the card writes reads back the same.
    expect(parseTerrain(JSON.parse(formatTerrain(s2)), "t").settings.layers[1]!.details).toEqual(s2.layers[1]!.details);
    const s3 = removeDetail(s2, 1, 0);
    expect(s3.layers[1]!.details.map((d) => d.mesh)).toEqual(["asset:models/fern.glb"]);
    // Out of range: unchanged.
    expect(addDetail(s3, 5)).toBe(s3);
    expect(removeDetail(s3, 1, 4)).toBe(s3);
    expect(setDetail(s3, 0, 0, { density: 1 })).toBe(s3);
  });
});
