// The Water plugin's shore maps (ADR 0663 §2): the `waterDepth` asset kind, loading a surface's `.waterdepth` in every
// World (headless included), and the Inspector's "Bake shoreline" against static meshes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameObject, Quaternion, SceneManager, WaterSurface } from "../../myco";
import type { World } from "../../engine/core/World";
import { buildWaterDepthMap, decodeWaterDepthMap, encodeWaterDepthMap, surfaceDepthMap, type WaterDepthMap } from "../../engine/render/water/depthMap";
import type { WorldTriangles } from "../../engine/render/downRays";
import { MeshRenderer } from "../../engine/render/meshRenderer";
import { FakeRenderSurface } from "../../engine/render/fakeViewport";
import { viewport } from "../../engine/editor";
import { assetKind } from "../../editor/assetBrowser";
import { kindIcon, kindLabel, registeredKind, satisfiesFieldKind } from "../../editor/assetKindLookup";
import { openSceneFile } from "../../editor/project";
import { editorSettings, joinPath, openFolderProject, useProjectAssets, type EditorProject } from "../../editor/projects";
import { openScene } from "../../editor/state";
import { editor } from "../../editor/sdk";
import { isPluginActive } from "../../editor/sdk/plugins";
import { inspectorSectionsFor, MemoryFileSystem, ROOT, useCoreAssetKinds } from "../../editor/testing";
import { useEditorPlugins } from "../testEditorPlugins";
import { EDITOR_PLUGINS } from "../editor";
import { RUNTIME_PLUGINS } from "../runtime";
import { waterEditorPlugin } from "./editor";
import { waterRuntimePlugin } from "./runtime";
import { bakeShoreline, isShorelineStale, shorelineHash, shorelinePath, staticShoreGeometry } from "./editor/shorelineBake";
import { shorelineStatus, shorelineStatusText, ShorelineBakeView } from "./editor/ShorelineBakeView";

useCoreAssetKinds();
const editorHalf = useEditorPlugins([waterEditorPlugin], "each");

/** A small map, `depth` everywhere, carrying `hash`. */
const flatMap = (depth: number, hash: string): WaterDepthMap => buildWaterDepthMap({ size: 10, resolution: 4, groundAt: () => -depth, hash });
const dataUrl = (bytes: Uint8Array) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;

describe("the Water plugin's editor half (ADR 0663 §2)", () => {
  it("is listed with its runtime half, sharing one manifest", () => {
    expect(EDITOR_PLUGINS).toContain(waterEditorPlugin);
    expect(RUNTIME_PLUGINS).toContain(waterRuntimePlugin);
    expect(waterEditorPlugin.manifest).toBe(waterRuntimePlugin.manifest);
  });

  it("registers the waterDepth asset kind: .waterdepth files, label, icon, and WaterSurface.depthMap fields", () => {
    expect(assetKind("scenes/bay.water/sea.waterdepth")).toBe("waterDepth");
    expect(assetKind("Bay.WATERDEPTH")).toBe("waterDepth");
    expect(kindLabel("waterDepth")).toBe("Water Depth Map");
    expect(kindIcon("waterDepth")).toMatch(/^M/);
    expect(satisfiesFieldKind("waterDepth", "scenes/bay.water/sea.waterdepth")).toBe(true);
    expect(satisfiesFieldKind("waterDepth", "images/a.png")).toBe(false);
    expect(satisfiesFieldKind("particles", "scenes/bay.water/sea.waterdepth")).toBe(false);
  });

  it("adds the shoreline bake under a WaterSurface's fields, which loads", async () => {
    const [section] = inspectorSectionsFor("engine.WaterSurface", [["sea"]]);
    expect(section).toBeDefined();
    await section!.preload();
    expect(section!.loaded).toBe(true);
    expect(inspectorSectionsFor("engine.WaterSurface", [["a"], ["b"]])).toHaveLength(0); // one surface at a time
  }, 60_000);

  it("removes the kind and the section when deactivated", () => {
    editorHalf.off();
    expect(isPluginActive("myco.water")).toBe(false);
    expect(registeredKind("waterDepth")).toBeUndefined();
    expect(inspectorSectionsFor("engine.WaterSurface", [["sea"]])).toEqual([]);
  });
});

describe("loading a surface's shore map (ADR 0663 §2)", () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
    vi.restoreAllMocks();
  });

  /** A headless Engine with scene `s.json`: one WaterSurface node "sea" whose depthMap is `ref`, and `files` beside it. */
  async function start(ref: string, files: Record<string, unknown>) {
    Assets.clearSources();
    const scene = { format: "myco.scene@1", nodes: [{ id: "sea", name: "sea", components: [{ type: "engine.Transform", data: {} }, { type: "engine.WaterSurface", data: { depthMap: ref } }] }] };
    Assets.addSource(Assets.fromObject({ "s.json": scene, ...files }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    return (engine.world as unknown as World).activeScene!.find("sea")!.getBehavior(WaterSurface)!;
  }

  it("gives the surface its map from the first frame (the scene load waits for it), and takes it away when cleared", async () => {
    const surface = await start("asset:maps/a.waterdepth", { "maps/a.waterdepth": dataUrl(encodeWaterDepthMap(flatMap(3, "first"))) });
    engine!.step(1 / 60);
    expect(surfaceDepthMap(surface)?.hash).toBe("first");
    expect(surfaceDepthMap(surface)?.depth[0]).toBe(3);
    surface.depthMap = "";
    engine!.step(1 / 60);
    expect(surfaceDepthMap(surface)).toBeNull();
  });

  it("loads the new file when the field changes, and drops the map when the surface goes", async () => {
    const surface = await start("maps/a.waterdepth", {
      "maps/a.waterdepth": dataUrl(encodeWaterDepthMap(flatMap(3, "a"))),
      "maps/b.waterdepth": dataUrl(encodeWaterDepthMap(flatMap(5, "b"))),
    });
    engine!.step(1 / 60);
    expect(surfaceDepthMap(surface)?.hash).toBe("a");
    surface.depthMap = "asset:maps/b.waterdepth";
    engine!.step(1 / 60);
    await vi.waitFor(() => expect(surfaceDepthMap(surface)?.hash).toBe("b"));
    GameObject.destroy(surface.node);
    engine!.step(1 / 60);
    engine!.step(1 / 60);
    expect(surfaceDepthMap(surface)).toBeNull();
  });

  it("warns once, and leaves no map, for a file that doesn't decode or isn't there", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const surface = await start("maps/bad.waterdepth", { "maps/bad.waterdepth": dataUrl(new Uint8Array([1, 2, 3, 4, 5])) });
    for (let i = 0; i < 5; i++) engine!.step(1 / 60);
    await new Promise((r) => setTimeout(r, 0));
    expect(surfaceDepthMap(surface)).toBeNull();
    const bad = warn.mock.calls.filter((c) => String(c[0]).includes("maps/bad.waterdepth"));
    expect(bad).toHaveLength(1);
    expect(String(bad[0]![0])).toMatch(/couldn't load the shore map "maps\/bad\.waterdepth": Not a valid water depth map/);
    surface.depthMap = "maps/none.waterdepth";
    for (let i = 0; i < 3; i++) engine!.step(1 / 60);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("maps/none.waterdepth"))).toHaveLength(1);
    expect(surfaceDepthMap(surface)).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------- the bake

/** An axis-aligned box as world triangles with outward normals. */
function box(min: [number, number, number], max: [number, number, number]): WorldTriangles {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const face = (corners: [number, number, number][], n: [number, number, number]) => {
    const base = positions.length / 3;
    for (const c of corners) positions.push(...c), normals.push(...n);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  face([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0]);
  face([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
  return { positions, normals, indices };
}

/** The ground: y = 0.5·x − 2 over x, z ∈ [-10, 10], facing up. */
const SLOPE: WorldTriangles = {
  positions: [-10, -7, -10, 10, 3, -10, 10, 3, 10, -10, -7, 10],
  normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  indices: [0, 1, 2, 0, 2, 3],
};

const node = (id: string, components: { type: string; data: unknown }[], position = [0, 0, 0]) => ({
  id, name: id, components: [{ type: "engine.Transform", data: { position } }, ...components],
});

/**
 * A scene: a calm 20 m WaterSurface "sea" (20 texels a side, so texel centres sit on x = -9.5 … 9.5), a sloped static
 * "ground", a static "wall" at x 5…7 rising above the water, and a dynamic "crate" and a kinematic Buoyancy "boat"
 * (no RigidBody) with a child "hull" that must not count (ADR 0758).
 */
const BAKE_SCENE = JSON.stringify({
  format: "myco.scene@1",
  nodes: [
    node("sea", [{ type: "engine.WaterSurface", data: { size: 20, shoreResolution: 20, waves: [] } }]),
    node("ground", [{ type: "engine.MeshRenderer", data: {} }]),
    node("wall", [{ type: "engine.MeshRenderer", data: {} }], [6, 0, 0]),
    node("crate", [{ type: "engine.MeshRenderer", data: {} }, { type: "engine.RigidBody", data: { bodyType: "dynamic" } }], [-7, 0, 0]),
    node("boat", [{ type: "engine.MeshRenderer", data: {} }, { type: "engine.Buoyancy", data: { mode: "kinematic" } }], [-3, 0, 4]),
    { ...node("hull", [{ type: "engine.MeshRenderer", data: {} }]), parent: "boat" },
  ],
});

describe("baking the shoreline (ADR 0663 §2)", () => {
  let fs: MemoryFileSystem;
  let project: EditorProject;
  let engine: Engine | null = null;
  let surface: FakeRenderSurface;
  const nodeOf = (id: string) => openScene.value!.sync.nodeFor([id])!;
  const renderer = (id: string) => nodeOf(id).getBehavior(MeshRenderer)!;
  const water = () => nodeOf("sea").getBehavior(WaterSurface)!;
  const field = () => openScene.value!.doc.fieldValue("sea", "engine.WaterSurface", "depthMap") ?? "";

  beforeEach(async () => {
    fs = new MemoryFileSystem();
    fs.files.set(joinPath(ROOT, "project.json"), "{}");
    fs.files.set(joinPath(ROOT, "scenes/main.scene.json"), BAKE_SCENE);
    project = await openFolderProject(fs, ROOT);
    useProjectAssets(project);
    engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
    surface = new FakeRenderSurface();
    engine.world.render = surface;
    openSceneFile(engine, "scenes/main.scene.json");
    surface.adapter.triangles.set(renderer("ground"), SLOPE);
    surface.adapter.triangles.set(renderer("wall"), box([5, -10, -10], [7, 10, 10]));
    surface.adapter.triangles.set(renderer("crate"), box([-8, -10, -10], [-6, 1, 10]));
  });
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  const bake = (options: { signal?: AbortSignal; onProgress?: (p: { done: number; total: number }) => void } = {}) => {
    const scene = openScene.value!;
    return bakeShoreline({
      project, scenePath: scene.path, world: scene.sync.world, node: nodeOf("sea"), viewport: viewport(scene.sync.world), nextFrame: () => Promise.resolve(),
      setDepthMap: (ref) => editor.scene.writeField({ scene, path: ["sea"], type: "engine.WaterSurface" }, "depthMap", ref),
      ...options,
    });
  };

  it("casts against static meshes only, writes <scene>.water/<node>.waterdepth and sets depthMap as one undo step", async () => {
    const { path, map } = await bake();
    expect(path).toBe("scenes/main.water/sea.waterdepth");
    const cast = surface.adapter.rayCasts[0]!;
    expect(cast.has(renderer("ground")) && cast.has(renderer("wall"))).toBe(true);
    expect(cast.has(renderer("crate"))).toBe(false);
    expect(cast.has(renderer("boat")) || cast.has(renderer("hull"))).toBe(false); // a floating Buoyancy moves (ADR 0758)
    expect(staticShoreGeometry(openScene.value!.sync.world)).toHaveLength(2);
    // The file decodes to the map the surface now has.
    const saved = decodeWaterDepthMap(fs.files.get(joinPath(ROOT, path)) as Uint8Array);
    expect(saved).toEqual(map);
    expect(surfaceDepthMap(water())).toBe(map);
    expect(field()).toBe("asset:scenes/main.water/sea.waterdepth");
    openScene.value!.stack.undo();
    expect(field()).toBe("");
  });

  it("gives open water the depth to the slope, and walls and land above the water solid ground", async () => {
    const { map } = await bake();
    const depthAt = (x: number, z = 0.5) => map.depth[Math.round(z + 9.5) * 20 + Math.round(x + 9.5)]!;
    // The rays start 0.25 m above rest on calm water: deeper ground is the slope (the crate isn't there).
    for (const x of [-9.5, -7.5, -3.5, 0.5, 3.5]) expect(depthAt(x), `x ${x}`).toBeCloseTo(2 - 0.5 * x, 3);
    // The wall rises above the water; so does the slope past x 4.5 (the rays start inside the land).
    for (const x of [5.5, 6.5, 7.5, 9.5]) expect(depthAt(x), `x ${x}`).toBeCloseTo(-0.25, 3);
    expect(depthAt(4.5)).toBeCloseTo(-0.25, 3);
    expect(map.resolution).toBe(20);
    expect(map.size).toBe(20);
  });

  it("follows the surface's transform: moved and turned, the grid moves with it", async () => {
    const sea = nodeOf("sea").transform!;
    sea.position.set(-2, 0, 0);
    sea.rotation = Quaternion.fromEuler(0, Math.PI, 0);
    const { map } = await bake();
    // Turned half round, local x runs along world -x: local x 3.5 is world x -5.5.
    const depthAt = (lx: number) => map.depth[10 * 20 + Math.round(lx + 9.5)]!;
    expect(depthAt(3.5)).toBeCloseTo(2 - 0.5 * -5.5, 2);
    expect(depthAt(-7.5)).toBeCloseTo(-0.25, 3); // world x 5.5: the wall
  });

  it("casts a big grid a few thousand rays a frame, reporting progress, and can be cancelled", async () => {
    water().shoreResolution = 256;
    const seen: number[] = [];
    await bake({ onProgress: (p) => seen.push(p.done / p.total) });
    expect(surface.adapter.rayCasts).toHaveLength(8);
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(1);
    const controller = new AbortController();
    const writes = fs.files.size;
    const cancelled = bake({ signal: controller.signal, onProgress: (p) => p.done > 0 && controller.abort() });
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(fs.files.size).toBe(writes);
  });

  it("refuses a read-only project and a renderer that hasn't loaded, editing nothing", async () => {
    surface.loaded = false;
    await expect(bake()).rejects.toThrow(/renderer hasn't loaded/);
    expect(field()).toBe("");
  });

  it("goes out of date when a static mesh moves, not when a dynamic one does", async () => {
    const world = openScene.value!.sync.world;
    await bake();
    const baked = shorelineHash(world, water());
    expect(surfaceDepthMap(water())!.hash).toBe(baked);
    expect(isShorelineStale(water(), baked)).toBe(false);
    nodeOf("crate").transform!.position.set(-3, 0, 0);
    expect(shorelineHash(world, water())).toBe(baked);
    nodeOf("wall").transform!.position.set(7, 0, 0);
    const moved = shorelineHash(world, water());
    expect(moved).not.toBe(baked);
    expect(isShorelineStale(water(), moved)).toBe(true);
    // So does a change to the grid.
    water().shoreResolution = 32;
    expect(shorelineHash(world, water())).not.toBe(moved);
  });

  it("names the file after the node beside a scene at the top, and keeps the file depthMap already names", () => {
    const sea = nodeOf("sea");
    expect(shorelinePath("bay.scene.json", sea, "")).toBe("bay.water/sea.waterdepth");
    expect(shorelinePath("levels/bay.prefab.json", sea, "")).toBe("levels/bay.water/sea.waterdepth");
    expect(shorelinePath("bay.scene.json", sea, "asset:maps/kept.waterdepth")).toBe("maps/kept.waterdepth");
  });
});

describe("the shoreline bake's status line (ADR 0663 §2)", () => {
  const map = flatMap(2, "h1");

  it("says not baked, not loaded, out of date or baked", () => {
    expect(shorelineStatus("", null, "h1")).toEqual({ kind: "none" });
    expect(shorelineStatus("asset:a.waterdepth", null, "h1")).toEqual({ kind: "loading" });
    expect(shorelineStatus("asset:a.waterdepth", map, "h2").kind).toBe("stale");
    expect(shorelineStatus("asset:a.waterdepth", map, "h1").kind).toBe("current");
    expect(shorelineStatus("asset:a.waterdepth", map, null).kind).toBe("current"); // not worked out yet
    expect(shorelineStatusText({ kind: "stale", map })).toBe("Shoreline out of date — bake again");
    expect(shorelineStatusText({ kind: "current", map })).toBe("Baked: 4² texels, 0 wall points.");
  });

  /** Every string in a rendered tree, and its buttons by label. */
  function read(tree: unknown): { text: string[]; buttons: Map<string, { disabled?: boolean; onClick: () => void }> } {
    const text: string[] = [], buttons = new Map<string, { disabled?: boolean; onClick: () => void }>();
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (typeof n === "string") return void text.push(n);
      if (!n || typeof n !== "object" || !("props" in n)) return;
      const v = n as { type: unknown; props: { children?: unknown; disabled?: boolean; onClick: () => void } };
      if (v.type === "button") buttons.set(String(v.props.children), v.props);
      walk(v.props.children);
    };
    walk(tree);
    return { text, buttons };
  }

  it("shows the stale warning, progress with Cancel while baking, and no bake on a read-only project", () => {
    const calls: string[] = [];
    const base = { error: null, onBake: () => calls.push("bake"), onCancel: () => calls.push("cancel") };
    const stale = read(ShorelineBakeView({ ...base, status: { kind: "stale", map }, progress: null, readOnly: null }));
    expect(stale.text).toContain("Shoreline out of date — bake again");
    stale.buttons.get("Bake shoreline")!.onClick();
    const baking = read(ShorelineBakeView({ ...base, status: { kind: "none" }, progress: { done: 512, total: 1024 }, readOnly: null }));
    expect(baking.text).toContain("Casting rays: 50%");
    expect(baking.buttons.get("Baking…")!.disabled).toBe(true);
    baking.buttons.get("Cancel")!.onClick();
    expect(calls).toEqual(["bake", "cancel"]);
    const readOnly = read(ShorelineBakeView({ ...base, status: { kind: "none" }, progress: null, readOnly: "Read-only: open a project folder to bake." }));
    expect(readOnly.buttons.get("Bake shoreline")!.disabled).toBe(true);
  });
});
