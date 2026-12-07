// The terrain editor's logic (ADR 0689 §2): aiming at the surface, strokes and their undo steps, saving the pngs and
// the asset, importing a heightmap.
import { describe, expect, it } from "vitest";
import { defaultTerrainSettings, parseTerrain } from "../runtime/format";
import { flatHeightmap, HEIGHT_MAX, localHeightAt } from "../runtime/heightmap";
import { decodePng, encodePng } from "../../../engine/core/png";
import { blankSplat } from "../runtime/splat";
import { TerrainData } from "../runtime/terrainData";
import { importEdit, importHeightmap, saveTerrain, TerrainHistory, TerrainStroke, terrainFilePath, DEFAULT_TERRAIN_BRUSH, type TerrainEdit } from "./terrainEditing";
import { rayHitTerrain } from "./terrainRay";

/** A 65² terrain 64 m a side and 32 m high, flat at 8 m, with three layers. */
function terrain(): TerrainData {
  const s = defaultTerrainSettings();
  s.size = [64, 64];
  s.height = 32;
  s.layers = [s.layers[0]!, { ...s.layers[0]! }, { ...s.layers[0]! }];
  return new TerrainData(s, flatHeightmap(65, HEIGHT_MAX / 4), blankSplat(65, 3), []);
}

describe("aiming at the terrain", () => {
  it("finds where a ray meets the surface, and misses beside it", () => {
    const d = terrain();
    const hit = rayHitTerrain(d.heights, 64, 64, 32, [10, 50, 20], [0.3, -1, 0.1]);
    expect(hit).not.toBeNull();
    expect(hit![1]).toBeCloseTo(8, 2);
    expect(hit![0]).toBeCloseTo(10 + 0.3 * 42, 1);
    expect(rayHitTerrain(d.heights, 64, 64, 32, [-10, 50, 20], [0, -1, 0])).toBeNull();
    expect(rayHitTerrain(d.heights, 64, 64, 32, [10, 50, 20], [0, 1, 0])).toBeNull();
  });

  it("stops at a hill before the ground behind it", () => {
    const d = terrain();
    new TerrainStroke("t", d, { ...DEFAULT_TERRAIN_BRUSH, tool: "setHeight", target: 30, radius: 6, falloff: 0 }).dab(32, 32);
    const hit = rayHitTerrain(d.heights, 64, 64, 32, [0, 20, 32], [1, -0.05, 0])!;
    expect(hit[0]).toBeLessThan(32);
    expect(hit[1]).toBeGreaterThan(8.5);
  });
});

describe("strokes and their undo steps", () => {
  it("raises along the pointer's path and undoes and redoes as one step", () => {
    const d = terrain();
    const saved: TerrainEdit[] = [];
    const history = new TerrainHistory((e) => saved.push(e));
    const stroke = new TerrainStroke("t.terrain.json", d, { ...DEFAULT_TERRAIN_BRUSH, radius: 4, strength: 1 });
    stroke.moveTo(10, 10);
    stroke.moveTo(40, 10);
    const h = (x: number, z: number) => localHeightAt(d.heights, 64, 64, 32, x, z);
    expect(h(25, 10)).toBeGreaterThan(8.1);
    expect(h(25, 40)).toBeCloseTo(8, 3);
    const version = d.heightVersion;
    const edit = stroke.finish()!;
    expect(edit.label).toBe("Raise terrain");
    history.push(edit);
    expect(history.canUndo).toBe(true);
    history.undo();
    expect(h(25, 10)).toBeCloseTo(8, 3);
    expect(d.heightVersion).toBeGreaterThan(version);
    expect(history.redoLabel).toBe("Raise terrain");
    history.redo();
    expect(h(25, 10)).toBeGreaterThan(8.1);
    expect(saved.length).toBe(3);
  });

  it("flattens to the height where the stroke started", () => {
    const d = terrain();
    new TerrainStroke("t", d, { ...DEFAULT_TERRAIN_BRUSH, tool: "setHeight", target: 20, radius: 8, strength: 1, falloff: 0 }).dab(20, 20);
    const flat = new TerrainStroke("t", d, { ...DEFAULT_TERRAIN_BRUSH, tool: "flatten", radius: 4, strength: 1, falloff: 0 });
    flat.dab(20, 20);
    flat.moveTo(40, 20);
    expect(localHeightAt(d.heights, 64, 64, 32, 38, 20)).toBeCloseTo(20, 0);
  });

  it("paints a layer, reverts a cancelled stroke, and changes nothing outside the brush", () => {
    const d = terrain();
    const paint = new TerrainStroke("t", d, { ...DEFAULT_TERRAIN_BRUSH, tool: "paint", layer: 2, radius: 3, strength: 1 });
    paint.dab(32, 32);
    const t = 32 * 65 + 32;
    expect(d.splat.maps[0]![t * 4 + 2]).toBeGreaterThan(200);
    paint.revert();
    expect(d.splat.maps[0]![t * 4]).toBe(255);
    expect(d.splat.maps[0]![t * 4 + 2]).toBe(0);
    expect(new TerrainStroke("t", d, DEFAULT_TERRAIN_BRUSH).finish()).toBeNull();
  });

  it("imports a heightmap (png or .raw) at its own resolution, undoably", async () => {
    const d = terrain();
    const png = await encodePng({ width: 33, height: 33, channels: 1, depth: 16, data: new Uint16Array(33 * 33).fill(HEIGHT_MAX) });
    const map = await importHeightmap("cliff.png", png);
    expect(map.resolution).toBe(33);
    const history = new TerrainHistory(() => {});
    history.push(importEdit("t", d, map));
    expect(d.heights.resolution).toBe(33);
    expect(d.splat.resolution).toBe(33);
    expect(localHeightAt(d.heights, 64, 64, 32, 5, 5)).toBeCloseTo(32);
    history.undo();
    expect(d.heights.resolution).toBe(65);
    expect(localHeightAt(d.heights, 64, 64, 32, 5, 5)).toBeCloseTo(8, 2);
    const raw = await importHeightmap("h.raw", new Uint8Array(40 * 40 * 2));
    expect(raw.resolution).toBe(65);
  });
});

describe("saving", () => {
  it("writes the pngs beside the asset and names them in it the first time", async () => {
    const d = terrain();
    const written = new Map<string, Uint8Array | string>();
    const files = { canSave: true, writeBinary: async (p: string, b: Uint8Array) => void written.set(p, b), writeFile: async (p: string, t: string) => void written.set(p, t) };
    await saveTerrain(files, "levels/ground.terrain.json", d, { heights: true, splat: true });
    expect([...written.keys()].sort()).toEqual(["levels/ground.height.png", "levels/ground.splat0.png", "levels/ground.terrain.json"]);
    const asset = parseTerrain(JSON.parse(written.get("levels/ground.terrain.json") as string), "x").settings;
    expect(asset.heightmap).toBe("asset:levels/ground.height.png");
    expect(asset.splat).toEqual(["asset:levels/ground.splat0.png"]);
    const heights = await decodePng(written.get("levels/ground.height.png") as Uint8Array);
    expect(heights).toMatchObject({ width: 65, channels: 1, depth: 16 });
    expect(heights.data[0]).toBe(Math.floor(HEIGHT_MAX / 4));
    // Once named, a save writes only the pngs.
    d.setSettings(asset);
    written.clear();
    await saveTerrain(files, "levels/ground.terrain.json", d, { heights: true, splat: false });
    expect([...written.keys()]).toEqual(["levels/ground.height.png"]);
    expect(terrainFilePath("a.terrain.json", { ...asset, heightmap: "asset:maps/h.png" }, "heightmap")).toBe("maps/h.png");
    await expect(saveTerrain({ ...files, canSave: false }, "a.terrain.json", d, { heights: true, splat: false })).rejects.toThrow(/Read-only/);
  });
});
