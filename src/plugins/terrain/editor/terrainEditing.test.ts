// The terrain editor's logic (ADR 0689 §2): aiming at the surface, strokes and their undo steps, saving the pngs and
// the asset, importing a heightmap.
import { describe, expect, it } from "vitest";
import { defaultTerrainSettings, parseTerrain } from "../runtime/format";
import { flatHeightmap, HEIGHT_MAX, localHeightAt } from "../runtime/heightmap";
import { decodePng, encodePng } from "../../../engine/core/png";
import { blankSplat } from "../runtime/splat";
import { TerrainData } from "../runtime/terrainData";
import { importEdit, importHeightmap, saveTerrain, TerrainHistory, TerrainStroke, terrainFilePath, weldTerrainTile, DEFAULT_TERRAIN_BRUSH, type TerrainEdit, type TerrainTile } from "./terrainEditing";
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

describe("welding a terrain tile's seams before its heights are written (ADR 0786 §1.9)", () => {
  const tileAt = (ix: number, iz: number, path: string, height: number, resolution = 65): TerrainTile => {
    const s = defaultTerrainSettings();
    return { key: [ix, iz], path, data: new TerrainData(s, flatHeightmap(resolution, height), blankSplat(resolution, 1), []) };
  };
  const edge = (t: TerrainTile, side: "negX" | "posX" | "negZ" | "posZ"): number[] => {
    const n = t.data.heights.resolution, d = t.data.heights.data, out: number[] = [];
    for (let k = 0; k < n; k++) out.push(d[side === "negX" ? k * n : side === "posX" ? k * n + n - 1 : side === "negZ" ? k : (n - 1) * n + k]!);
    return out;
  };

  it("after an import, every loaded neighbour shares the mean along its edge, and both tiles hear of it", () => {
    const own = tileAt(0, 0, "t/a.terrain.json", 4000);
    const east = tileAt(1, 0, "t/b.terrain.json", 2000), west = tileAt(-1, 0, "t/c.terrain.json", 4000), far = tileAt(5, 5, "t/d.terrain.json", 0);
    const versions = [own, east, west].map((t) => t.data.heightVersion);
    const changed = weldTerrainTile(own.path, [own, east, west, far], "both");
    expect(changed).toEqual([east]); // west already matched: nothing to write
    expect(edge(own, "posX")).toEqual(new Array(65).fill(3000));
    expect(edge(east, "negX")).toEqual(new Array(65).fill(3000));
    expect(own.data.heights.data[1]).toBe(4000); // only the shared column
    expect([own, east, west].map((t) => t.data.heightVersion)).toEqual([versions[0]! + 1, versions[1]! + 1, versions[2]]);
    expect(own.data.lastHeightChange).toEqual({ x0: 64, z0: 0, x1: 64, z1: 64 });
    expect(east.data.lastHeightChange).toEqual({ x0: 0, z0: 0, x1: 0, z1: 64 });
  });

  it("after strokes, the edited tile's edge wins", () => {
    const own = tileAt(0, 0, "t/a.terrain.json", 4000), south = tileAt(0, -1, "t/s.terrain.json", 1000);
    expect(weldTerrainTile(own.path, [own, south], "edited")).toEqual([south]);
    expect(edge(own, "negZ")).toEqual(new Array(65).fill(4000));
    expect(edge(south, "posZ")).toEqual(new Array(65).fill(4000));
  });

  it("leaves a terrain that isn't a tile, and a neighbour of another resolution, alone", () => {
    const own = tileAt(0, 0, "t/a.terrain.json", 4000), west = tileAt(-1, 0, "t/w.terrain.json", 1000, 33);
    expect(weldTerrainTile(own.path, [own, west], "both")).toEqual([]);
    expect(edge(west, "posX")).toEqual(new Array(33).fill(1000));
    expect(weldTerrainTile("t/alone.terrain.json", [own, west], "both")).toEqual([]);
  });
});
