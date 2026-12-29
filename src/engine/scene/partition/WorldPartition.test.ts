// ADR 0786 §1.7 (T28): a partitioned scene with a build streams in its World through the public API: `SceneManager.load`
// instantiates its persistent part, cells near a `StreamingSource` load and activate (their actors made), far ones stay
// out; `WorldPartition` reports states and events, `prepare` with `hold` holds the World until a far cell is in, content
// layers set before the partition starts apply, a replacing load stops streaming. Headless: the cell loader's worker
// core runs in-thread on a MessageChannel and reads the archive through `Assets` (a data: URL here).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameBehavior, SceneManager, WorldPartition, type PartitionCell } from "../../index";
import { World } from "../../core/World";
import { steadyAllocations } from "../../tests/allocationProfile";
import { registerComponent } from "../../core/registry";
import { DRAW_FLAGS, DRAW_ROW, NO_INDEX, writeCellArchive, writeCellEntry } from "./cellFile";
import { staticBlockRoute } from "../../render/staticBlocks";
import { writeHlodProxyEntry } from "../../models/hlod/proxyFile";
import { cellKey, cellKeyText } from "./grid";
import { PARTITION_FORMAT, type CellKey, type CellRecord, type HlodCellRecord, type PartitionManifest } from "./types";

const made: string[] = [];
class Marker extends GameBehavior {
  awake(): void {
    made.push(`awake ${this.node.name}`);
  }
  onDestroy(): void {
    made.push(`destroy ${this.node.name}`);
  }
}
registerComponent("test.partition.Marker", Marker);

const enc = new TextEncoder();
const NEAR = cellKey(0, 0, 0, 0);
const FAR = cellKey(0, 10, 0, 0); // x 1,280–1,408: far past the load range of a source at the origin
const NIGHT = cellKey(0, 1, 0, 0); // next to the origin, on the "night" layer

function actorEntry(key: CellKey, name: string, x: number, layer = 0, draws = 0): Uint8Array {
  const actors = { format: "myco.scene@6", groups: [{ layer, count: 1, bounds: [x, 0, 0, x + 1, 1, 1], nodes: [{ id: name, name, components: [{ type: "engine.Transform", data: { position: [x, 0, 0] } }, { type: "test.partition.Marker", data: {} }] }] }] };
  // `draws` static rows of the built-in cube (the cell's asset 0, the manifest's asset 0), a metre apart.
  const rows = new Uint32Array(draws * DRAW_ROW.WORDS);
  const f = new Float32Array(rows.buffer);
  for (let r = 0; r < draws; r++) {
    rows[r * DRAW_ROW.WORDS + DRAW_ROW.MATERIAL] = NO_INDEX;
    rows[r * DRAW_ROW.WORDS + DRAW_ROW.FLAGS] = DRAW_FLAGS.CASTS | DRAW_FLAGS.RECEIVES;
    f.set([1, 0, 0, r, 0, 1, 0, 0, 0, 0, 1, 0], r * DRAW_ROW.WORDS + DRAW_ROW.MATRIX);
  }
  const sections = [{ kind: "actors" as const, bytes: enc.encode(JSON.stringify(actors)) }, ...(draws ? [{ kind: "draws" as const, bytes: new Uint8Array(rows.buffer) }] : [])];
  return writeCellEntry({ key: cellKeyText(key, true), origin: [x, 0, 0], counts: { draws, lodGroups: 0, colliders: 0, shapes: 0, actors: 1 }, assets: draws ? [0] : [] }, sections);
}

// HLOD proxies (§2.3): a "near" proxy per cell (within 2 km), and one "far" proxy over 16 × 16 cells (always), each a
// one-triangle merged proxy entry (the renderer decodes a proxy before it can draw, T22).
const proxyEntry = (cell: string, x: number): Uint8Array => {
  const streams = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: null, uvs: null, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
  return writeHlodProxyEntry({ cell, layer: "near", origin: [x, 0, 0], meshes: [{ material: "", streams, indices: new Uint32Array([0, 1, 2]) }], sourceTriangles: 1, triangles: 1, bounds: [0, 0, 0, 1, 1, 0] }, null);
};
const HLOD_ENTRIES = [...[0, 1, 10].map((x) => proxyEntry(`0,${x},0`, x * 128)), proxyEntry("1,0,0", 0)];
const HLOD_OFFSETS = HLOD_ENTRIES.map((_, i) => HLOD_ENTRIES.slice(0, i).reduce((n, e) => n + e.byteLength, 0));
const HLOD_CELLS: HlodCellRecord[] = [
  ...[0, 1, 10].map((x, i) => ({ layer: 0, key: `0,${x},0`, bounds: [x * 128, 0, 0, x * 128 + 128, 1, 128] as const, offset: HLOD_OFFSETS[i]!, length: HLOD_ENTRIES[i]!.byteLength })),
  { layer: 1, key: "1,0,0", bounds: [0, 0, 0, 2048, 1, 2048] as const, offset: HLOD_OFFSETS[3]!, length: HLOD_ENTRIES[3]!.byteLength },
];
const HLOD_ARCHIVE = new Uint8Array(HLOD_ENTRIES.reduce((n, e) => n + e.byteLength, 0));
HLOD_ENTRIES.forEach((e, i) => HLOD_ARCHIVE.set(e, HLOD_OFFSETS[i]!));

const toBase64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

/** A cell whose one actor group is an instance of the recycled vendor prefab (T35). */
function vendorEntry(key: CellKey, id: string, x: number): Uint8Array {
  const pose = [{ component: "engine.Transform", field: "position", value: [x, 0, 0] }];
  const actors = { format: "myco.scene@6", groups: [{ layer: 0, count: 1, bounds: [x, 0, 0, x + 1, 1, 1], nodes: [{ id, prefab: "prefabs/vendor.prefab.json", overrides: pose }] }] };
  return writeCellEntry({ key: cellKeyText(key, true), origin: [x, 0, 0], counts: { draws: 0, lodGroups: 0, colliders: 0, shapes: 0, actors: 1 }, assets: [] }, [{ kind: "actors", bytes: enc.encode(JSON.stringify(actors)) }]);
}

/** "scenes/market.scene.json": a vendor near the origin and one far away, both recycled prefab instances. */
async function market(): Promise<Record<string, unknown>> {
  const archive = await writeCellArchive([
    { key: NEAR, bytes: vendorEntry(NEAR, "v-near", 20) },
    { key: FAR, bytes: vendorEntry(FAR, "v-far", 1300) },
  ]);
  const settings = { enabled: true, cellSize: 128, loadRange: 200, activateRange: 160, levels: 1 };
  const cell = (key: CellKey, x: number): CellRecord => ({ key: cellKeyText(key, true), bounds: [x, 0, 0, x + 1, 1, 1], offset: 0, length: 0, assets: [], layers: [0] });
  const manifest: PartitionManifest = { format: PARTITION_FORMAT, settings: { ...settings, is2D: true, physicsOrigin: [0, 0, 0], hlod: "" }, layers: [""], assets: [], cells: [cell(NEAR, 20), cell(FAR, 1300)], hlodCells: [], sceneHash: "test" };
  const player = { id: "player", name: "Player", components: [{ type: "engine.Transform", data: { position: [0, 0, 0] } }, { type: "engine.StreamingSource", data: { predict: 0 } }] };
  const vendor = { format: "myco.scene@6", nodes: [{ id: "root", name: "Vendor", components: [{ type: "engine.Transform", data: {} }, { type: "test.partition.Marker", data: {} }, { type: "engine.Streaming", data: { mode: "actor", recycle: true } }] }] };
  return {
    "prefabs/vendor.prefab.json": vendor,
    "scenes/market.scene.json": { format: "myco.scene@6", settings: { partition: settings }, nodes: [player] },
    "scenes/market.partition/partition.json": manifest,
    "scenes/market.partition/persistent.scene.json": { format: "myco.scene@6", settings: { partition: settings }, nodes: [player] },
    "scenes/market.partition/cells.mycocells": `data:application/octet-stream;base64,${toBase64(archive)}`,
  };
}

async function project(): Promise<Record<string, unknown>> {
  const archive = await writeCellArchive([
    { key: NEAR, bytes: actorEntry(NEAR, "Guard", 20, 0, 3) },
    { key: FAR, bytes: actorEntry(FAR, "Hermit", 1300) },
    { key: NIGHT, bytes: actorEntry(NIGHT, "Owl", 150, 1) },
  ]);
  const settings = { enabled: true, cellSize: 128, loadRange: 200, activateRange: 160, levels: 1 };
  const cell = (key: CellKey, x: number, layers: number[]): CellRecord => ({ key: cellKeyText(key, true), bounds: [x, 0, 0, x + 1, 1, 1], offset: 0, length: 0, assets: [], layers });
  const manifest: PartitionManifest = {
    format: PARTITION_FORMAT,
    settings: { enabled: true, cellSize: 128, loadRange: 200, activateRange: 160, levels: 1, is2D: true, physicsOrigin: [0, 0, 0], hlod: "scenes/city.hlod.json" },
    layers: ["", "night"],
    assets: ["builtin:cube"],
    cells: [cell(NEAR, 20, [0]), cell(FAR, 1300, [0]), cell(NIGHT, 150, [1])],
    hlodCells: HLOD_CELLS,
    sceneHash: "test",
  };
  const player = { id: "player", name: "Player", components: [{ type: "engine.Transform", data: { position: [0, 0, 0] } }, { type: "engine.StreamingSource", data: { predict: 0 } }] };
  return {
    "scenes/city.scene.json": { format: "myco.scene@6", settings: { partition: settings }, nodes: [player, { id: "all", name: "Whole City", components: [] }] },
    "scenes/city.partition/partition.json": manifest,
    "scenes/city.partition/persistent.scene.json": { format: "myco.scene@6", settings: { partition: settings }, nodes: [player] },
    "scenes/city.partition/cells.mycocells": `data:application/octet-stream;base64,${toBase64(archive)}`,
    "scenes/city.partition/hlod.mycocells": `data:application/octet-stream;base64,${toBase64(HLOD_ARCHIVE)}`,
    "scenes/city.hlod.json": { layers: [{ name: "near", builder: "merged", cells: 1, loadRange: 2000 }, { name: "far", builder: "approximate", cells: 16, loadRange: "always" }] },
    "scenes/unbuilt.scene.json": { format: "myco.scene@6", settings: { partition: settings }, nodes: [{ id: "all", name: "Whole Town", components: [] }] },
    "scenes/plain.scene.json": { format: "myco.scene@6", nodes: [{ id: "p", name: "Plain", components: [] }] },
  };
}

let engine: Engine;

beforeEach(async () => {
  made.length = 0;
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ ...(await project()), ...(await market()) }));
  engine = await Engine.create({ headless: true, bootstrap: { worlds: [{ name: "Main" }] } });
});
afterEach(() => {
  engine.dispose();
  vi.restoreAllMocks();
});

/** Steps frames, letting the in-thread loader's messages through, until `done` (or fails after many). */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) {
    engine.step(1 / 60);
    await new Promise((r) => setTimeout(r, 0));
  }
  expect(done()).toBe(true);
}

const names = (): string[] => World.require().activeScene!.children.map((n) => n.name);

describe("WorldPartition (ADR 0786 §1.7, T28)", () => {
  it("streams a built scene: its persistent part loads, near cells activate, far ones stay out", async () => {
    const activated: string[] = [];
    WorldPartition.onCellActivated((c: PartitionCell) => activated.push(c.key));
    await SceneManager.load("scenes/city.scene.json");
    expect(names()).toEqual(["Player"]); // the persistent part only: not the whole scene
    expect(WorldPartition.enabled).toBe(true);
    await until(() => WorldPartition.isActive({ x: 20, y: 0, z: 0 }) && WorldPartition.isActive({ x: 150, y: 0, z: 0 }));
    expect(made).toContain("awake Guard");
    expect(made).toContain("awake Owl");
    expect(made).not.toContain("awake Hermit");
    expect(names()).toEqual(expect.arrayContaining(["Player", "Guard", "Owl"]));
    expect(WorldPartition.stateAt({ x: 1300, y: 0, z: 0 })).toBe("unloaded");
    expect(activated.sort()).toEqual(["0,0,0", "0,1,0"]);
    expect(WorldPartition.stats).toMatchObject({ active: 2, unloaded: 1, loadFailures: 0 });
    expect(WorldPartition.stats.bytesResident).toBeGreaterThan(0);
  });

  it("prepare with hold holds the World until a far cell is active, then plays again", async () => {
    await SceneManager.load("scenes/city.scene.json");
    const handle = engine.findWorld("Main")!;
    let ready = false;
    const prepared = WorldPartition.prepare({ x: 1300, y: 0, z: 0 }, { hold: true, radius: 10 }).then(() => (ready = true));
    engine.step(1 / 60); // the hold applies at the end of the frame
    expect(handle.state).toBe("held");
    await until(() => ready);
    await prepared;
    expect(made).toContain("awake Hermit");
    await until(() => handle.state === "playing");
  });

  it("prepare around a box covers the box, and resolves at once where nothing streams", async () => {
    await expect(WorldPartition.prepare({ x: 0, y: 0, z: 0 })).resolves.toBeUndefined(); // no partition yet
    await SceneManager.load("scenes/city.scene.json");
    let ready = false;
    void WorldPartition.prepare({ min: { x: 1290, y: 0, z: -5 }, max: { x: 1310, y: 1, z: 5 } }, { radius: 0 }).then(() => (ready = true));
    await until(() => ready);
    expect(WorldPartition.stateAt({ x: 1300, y: 0, z: 0 })).toBe("active");
    expect(() => WorldPartition.prepare({ x: 0, y: 0, z: 0 }, { radius: -1 })).toThrow(/radius/);
  });

  it("applies a layer state set before the partition starts, and turns layers on and off", async () => {
    WorldPartition.setLayer("night", "unloaded");
    expect(WorldPartition.layer("night")).toBe("unloaded");
    await SceneManager.load("scenes/city.scene.json");
    await until(() => WorldPartition.isActive({ x: 20, y: 0, z: 0 }));
    expect(made).not.toContain("awake Owl");
    expect(WorldPartition.layer("night")).toBe("unloaded");
    WorldPartition.setLayer("night", "active");
    await until(() => made.includes("awake Owl"));
    const deactivating: string[] = [];
    WorldPartition.onCellDeactivating((c) => deactivating.push(c.key));
    WorldPartition.setLayer("night", "loaded");
    await until(() => made.includes("destroy Owl"));
    expect(deactivating).toEqual(["0,1,0"]);
    expect(WorldPartition.stateAt({ x: 150, y: 0, z: 0 })).toBe("loaded");
    expect(() => WorldPartition.setLayer("", "unloaded")).toThrow(/default layer/);
  });

  it("hands an active cell's static rows to the World's static blocks, and removes them when streaming stops (T14)", async () => {
    await SceneManager.load("scenes/city.scene.json");
    await until(() => made.includes("awake Guard"));
    // Headless: no renderer has attached an apply half, so the block waits; one attached (a recording sink) takes it.
    const route = staticBlockRoute(World.require());
    expect(route.blocks.waitingBlocks).toBe(1);
    const calls: string[] = [];
    route.attach({
      add: (b) => (calls.push(`add ${b.rows} ${b.assets.join(",")} ${b.origin.join(",")}`), true),
      show: (_id, layers) => void calls.push(`show ${layers}`),
      hide: () => void calls.push("hide"),
      remove: () => void calls.push("remove"),
      ready: () => true,
    });
    route.frame();
    expect(route.blocks.stats).toMatchObject({ blocks: 1, shown: 1 });
    await SceneManager.load("scenes/plain.scene.json");
    engine.step(1 / 60);
    expect(calls).toEqual(["add 3 builtin:cube 20,0,0", "show 4294967295", "hide", "remove"]);
    expect(route.blocks.stats).toMatchObject({ blocks: 0, shown: 0 });
  });

  it("stops streaming when a replacing load takes the scene away", async () => {
    await SceneManager.load("scenes/city.scene.json");
    await until(() => made.includes("awake Guard"));
    await SceneManager.load("scenes/plain.scene.json");
    engine.step(1 / 60);
    expect(WorldPartition.enabled).toBe(false);
    expect(made).toContain("destroy Guard");
    expect(WorldPartition.stateAt({ x: 20, y: 0, z: 0 })).toBe("active"); // nothing streams: everything counts as in
  });

  it("allocates nothing in a steady streaming frame, its source moving inside its cell", async () => {
    await SceneManager.load("scenes/city.scene.json");
    await until(() => WorldPartition.stats.active === 2);
    const player = World.require().activeScene!.children.find((n) => n.name === "Player")!.transform!;
    let i = 0;
    const run = () => {
      player.position.x = (i++ % 10) * 0.5;
      engine.step(1 / 60);
    };
    for (let w = 0; w < 1600; w++) run(); // warm: the tick and what it calls reach optimised code
    // The streaming glue (sources, stats, activation, residency, the loader, the tier's budgets) allocates nothing. Not
    // counted: the clock's reads (`performance.now()`'s double is boxed when the call isn't inlined, 16 bytes a read) and
    // the service's own double arithmetic (`service.ts`, `grid.ts`), whose steady-tick test runs on whole-number positions.
    const ours = /scene\/partition\/(runtime|sources|stats|activation|assetResidency|bufferPool|cellLoader|hlodLoader)\.ts|render\/(partitionPorts|hlod\/(selection|proxies))\.ts/;
    const sampled = await steadyAllocations(ours, run, { tries: 40, ignore: /^runtime\.ts:now:/ });
    // The same clock read where V8 inlined `clock.now` into the residency's tick (a sample names the outermost function
    // of an optimised frame, and what is inlined differs from run to run): one boxed double a frame, 16 bytes over the
    // sample's 400 frames, with a quarter's room for the sampling. Anything more of the tick's is counted.
    const clockRead = 400 * 16 * 1.25;
    expect(sampled.filter(([at, bytes]) => !(at.startsWith("assetResidency.ts:tick:") && bytes <= clockRead))).toEqual([]);
  }, 20_000);

  it("counts recycled instances in stats: a vendor parked by one cell comes back for the next (T35)", async () => {
    await SceneManager.load("scenes/market.scene.json");
    await until(() => WorldPartition.isActive({ x: 20, y: 0, z: 0 }));
    expect(WorldPartition.stats).toMatchObject({ recycleMade: 1, recycleReused: 0, recyclePooled: 0, recycleRefused: 0 });
    World.require().activeScene!.children.find((n) => n.name === "Player")!.transform!.position.x = 1300;
    await until(() => WorldPartition.isActive({ x: 1300, y: 0, z: 0 }) && WorldPartition.stats.active === 1);
    engine.step(1 / 60);
    expect(WorldPartition.stats).toMatchObject({ recycleMade: 1, recycleReused: 1, recyclePooled: 0, recycleRefused: 0 });
    expect(made.filter((m) => m === "awake Vendor")).toHaveLength(1); // the same instance, never made again
  });

  it("streams HLOD proxies and draws them where cells aren't active (ADR 0786 §2.1, T21)", async () => {
    await SceneManager.load("scenes/city.scene.json");
    await until(() => WorldPartition.stats.active === 2 && WorldPartition.stats.hlodLoaded === 4);
    engine.step(1 / 60);
    // The far cell (x 1,280) isn't active: its near proxy draws. The far proxy covers active cells, so it gives way.
    expect(WorldPartition.stats).toMatchObject({ hlodLoaded: 4, hlodDrawn: 1 });
    expect(WorldPartition.stats.bytesResident).toBeGreaterThanOrEqual(32);
    // The player walks to the far cell: it activates and its proxy gives way; the cells left behind draw as proxies.
    World.require().activeScene!.children.find((n) => n.name === "Player")!.transform!.position.x = 1300;
    await until(() => WorldPartition.isActive({ x: 1300, y: 0, z: 0 }) && WorldPartition.stats.active === 1);
    await until(() => WorldPartition.stats.hlodDrawn === 2);
  });

  it("keeps a proxy over an active cell until the cell's rows are drawn, and not for a cell with none to draw (C9)", async () => {
    await SceneManager.load("scenes/city.scene.json");
    const route = staticBlockRoute(World.require());
    let drawn = false, taken = true;
    route.attach({ add: () => taken, show: () => {}, hide: () => {}, remove: () => {}, ready: () => drawn });
    const step = (n: number): void => {
      for (let i = 0; i < n; i++) {
        route.frame(); // as the renderer does
        engine.step(1 / 60);
      }
    };
    await until(() => WorldPartition.stats.active === 2 && WorldPartition.stats.hlodLoaded === 4);
    step(20); // past a crossfade
    // the far cell's proxy, and that of the near cell, whose rows are not drawn yet; the night cell has no rows
    expect(WorldPartition.stats.hlodDrawn).toBe(2);
    drawn = true;
    step(20);
    expect(WorldPartition.stats.hlodDrawn).toBe(1);
    // refused by a full table: nothing of it is drawn
    taken = false;
    route.attach({ add: () => taken, show: () => {}, hide: () => {}, remove: () => {}, ready: () => true });
    step(20);
    expect(WorldPartition.stats.hlodDrawn).toBe(2);
    taken = true;
    step(20);
    expect(WorldPartition.stats.hlodDrawn).toBe(1);
  });

  it("loads a partitioned scene without a build whole, with one warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await SceneManager.load("scenes/unbuilt.scene.json");
    expect(names()).toEqual(["Whole Town"]);
    expect(WorldPartition.enabled).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("npm run partition"));
  });
});
