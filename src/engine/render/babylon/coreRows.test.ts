// ADR 0827, ADR 0829 (the proof's task P3b): the mesh feature's rows in the render core. Every renderer mesh has a
// drawable row from the sync that works out what it draws, whether or not a view ever drew it, with the batch of
// every level; the frame's views, their inputs and the passes are rows too. A `BabylonMeshes` feature on Babylon's
// NullEngine, driven as the renderer drives it (`sync`, `prepareViews`), and a core host made with the feeds of its
// scene, on the committed module. What a frame wrote is read where a later feed reads it: the host's tables.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Color, Engine, GameObject, Material, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes, loadModel, type ModelData, type ModelMesh } from "../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../components";
import {
  BATCH,
  BATCH_FLAGS,
  DRAWABLE,
  DRAWABLE_FLAGS,
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSPARENT,
  MESH,
  PASS,
  PASS_FLAGS,
  PASS_KIND_CASTERS,
  PASS_KIND_VIEW,
  SUBMESH,
  VIEW,
  VIEW_FLAGS,
  VIEW_INPUTS,
  VIEW_KIND_CAMERA,
} from "../core/abi";
import { CoreHost, type PlanResult } from "../core/CoreHost";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { LOD_CULLED, type VisibilityResult, type VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { coreFeedsOf, coreMeshRowsOf, coreViewRowsOf, offerCoreFeed } from "./coreFeeds";
import type { CoreMeshRows } from "./coreMeshRows";
import type { CoreViewRows } from "./coreViewRows";
import type { FeatureView } from "./feature";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { CASTERS_PASS } from "./meshBatches";
import { BabylonMeshes } from "./meshes";
import { stampSurface } from "./queues";
import { surfaceOf } from "../surfaceRules";
import { viewFor } from "./featureIds.testSupport";

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs): a model the import pipeline gives levels. */
function bumpyObj(rows = 16, columns = 24): string {
  const lines = ["o Rock"];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const k = 1 + 0.08 * Math.sin(5 * theta) * Math.cos(3 * phi);
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * k * 0.5).toFixed(5)} ${(y * k * 0.5).toFixed(5)} ${(z * k * 0.5).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * (columns + 1) + c + 1;
      const [a, b, d, e] = [i, i + 1, i + columns + 1, i + columns + 2];
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(a, d, b));
      if (r < rows - 1) lines.push(f(b, d, e));
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Two bumpy spheres as two objects of one OBJ, side by side: a model of two meshes, each with levels and no groups. */
function pairObj(): string {
  const one = bumpyObj();
  const vertices = one.split("\n").filter((line) => line.startsWith("v ")).length;
  const two = one
    .replace("o Rock", "o Other")
    .replace(/^v (\S+)/gm, (_, x: string) => `v ${(Number(x) + 2).toFixed(5)}`)
    .replace(/^f .*$/gm, (line) => line.replace(/\d+/g, (n) => String(Number(n) + vertices)));
  return one + two;
}

const ROCK = "asset:models/rock.obj";
const PAIR = "asset:models/pair.obj";
const CUBE = "builtin:cube";
const GREEN = "asset:materials/green.material.json";
const BLUE = "asset:materials/blue.material.json";
const OFF = "asset:materials/off.material.json";

describe("the mesh feature's rows in the render core (ADR 0827, 0829)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;
  let rows: CoreMeshRows;
  let viewRows: CoreViewRows;
  let service: VisibilityService;
  let rock: ModelMesh;
  let cube: ModelMesh;
  let frames = 0;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "models/pair.obj": `data:text/plain;base64,${Buffer.from(pairObj()).toString("base64")}`,
        "models/pair.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "pair.prefab.json": { format: "myco.scene@1", nodes: [{ id: "p", name: "Pair", components: [{ type: "engine.MeshRenderer", data: { mesh: PAIR } }] }] },
        "materials/green.material.json": { format: "myco.material@1", color: "#00ff00" },
        "materials/blue.material.json": { format: "myco.material@1", color: "#0000ff" },
        "materials/off.material.json": { format: "myco.material@1", color: "#ff0000", instancing: "off" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    [rock] = await loadMeshes(ROCK);
    [cube] = await loadMeshes(CUBE);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    // as the renderer does: the host runs the feeds its scene's features offered
    host = await CoreHost.create(coreFeedsOf(scene));
    rows = coreMeshRowsOf(scene)!;
    viewRows = coreViewRowsOf(scene)!;
    service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    frames = 0;
  });
  afterEach(() => {
    host.dispose();
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  /** A group of size 1 at z with three levels (level 1 from 2 away, level 2 from 4, culled past 10), and its renderers. */
  const group = (name: string, z: number, meshes: readonly { mesh: string; material?: string }[] = [{ mesh: ROCK }]): MeshRenderer[] => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.5, 0.2, 0.05];
    g.size = 1;
    return meshes.map((m, i) => GameObject.create(`${name}-${i}`, { parent: node }).addBehavior(MeshRenderer, m));
  };
  /** A view at z looking along +Z with a 90° field of view, 1080 pixels square. */
  const viewAt = (key: string, z: number): VisibilityView =>
    makeView({ key, kind: "camera", position: [0, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });

  /** One frame as the renderer runs it: the World stepped and synced, the views selected and listed, the core's frame. */
  const frame = (views: readonly VisibilityView[] = [viewAt("a/camera", 0)]): { summary: PlanResult; results: VisibilityResult[] } => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    const listed: FeatureView[] = views.map((visibility) => ({ view: viewFor(null), camera: null, visibility, result: service.select(visibility) }));
    feature.prepareViews(listed, listed[0]?.result ?? null);
    frames++;
    const summary = host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] });
    return { summary, results: listed.map((v) => v.result!) };
  };

  /** The live drawable rows a renderer owns. */
  const rowsOf = (r: MeshRenderer): number[] => {
    const d = host.table(DRAWABLE);
    const out: number[] = [];
    for (let row = 1; row < d.owner.length; row++) if (d.owner[row] === r.node.entity && d.flags[row]! & DRAWABLE_FLAGS.LIVE) out.push(row);
    return out;
  };
  const levelsOf = (row: number): number[] => [...host.table(DRAWABLE).levelBatch.subarray(row * 8, row * 8 + 8)];
  const castersOf = (row: number): number[] => [...host.table(DRAWABLE).casterBatch.subarray(row * 8, row * 8 + 8)];
  const live = (table: { id: number }): number => host.diagnostics().rowsLive[table.id]!;

  it("gives a renderer no view ever saw its row, with the batch of every level; a mesh with fewer levels than its group draws its last from there on", () => {
    // behind the view, and it stays there: off screen in every frame
    const [rocky, boxy] = group("behind", -50, [{ mesh: ROCK }, { mesh: CUBE }]) as [MeshRenderer, MeshRenderer];
    const { results } = frame();
    frame();
    const slot = service.slotOf(rocky);
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(results[0]!.hidden[slot]).not.toBe(0); // the view did not see it

    const d = host.table(DRAWABLE), b = host.table(BATCH);
    const [row] = rowsOf(rocky);
    expect(rowsOf(rocky).length).toBe(1);
    expect(d.flags[row!]! & (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.PER_OBJECT)).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
    expect(d.visSlot[row!]).toBe(slot);
    expect(d.layerMask[row!]).toBe(1);
    expect([d.world[row! * 16 + 12], d.world[row! * 16 + 13], d.world[row! * 16 + 14]]).toEqual([0, 0, -50]);

    // every level the service can answer has its batch: the model's own levels, then its last
    const count = rock.lods!.levels.length;
    expect(count).toBeGreaterThanOrEqual(3);
    const levels = levelsOf(row!);
    for (let k = 0; k < 8; k++) {
      const at = Math.min(k, count - 1);
      expect(levels[k], `level ${k}`).not.toBe(0);
      expect(levels[k]).toBe(levels[at]);
      const key = rows.batchKey(levels[k]!)!;
      expect(key.src === (at === 0 ? rock : rock.lods!.levels[at]!.mesh), `level ${k}'s mesh`).toBe(true);
      expect(key.fade ?? false).toBe(false);
      // the batch's row names that mesh's row, and is a thin batch that can draw
      expect(b.mesh[levels[k]!]).toBe(rows.meshRow(key.src));
      expect(b.flags[levels[k]!]! & (BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN)).toBe(BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN);
      expect(b.materialCount[levels[k]!]).toBeGreaterThanOrEqual(1);
      expect(b.material[levels[k]!]).not.toBe(0);
    }
    expect(new Set(levels.slice(0, count)).size).toBe(count);
    // it casts with the same batches (no impostor), and its mesh is level 0's
    expect(castersOf(row!)).toEqual(levels);
    expect(d.mesh[row!]).toBe(rows.meshRow(rock));
    expect(rows.meshRow(rock)).not.toBe(0);
    // a row that can crossfade names its batches' fading twins, which draw the same mesh
    const fades = (d.flags[row!]! & DRAWABLE_FLAGS.FADE) !== 0;
    for (let k = 0; k < count; k++) {
      const twin = b.fadeBatch[levels[k]!]!;
      expect(twin !== 0).toBe(fades);
      if (!fades) continue;
      expect(rows.batchKey(twin)!.fade).toBe(true);
      expect(rows.batchKey(twin)!.src === rows.batchKey(levels[k]!)!.src).toBe(true);
      expect(b.flags[twin]! & BATCH_FLAGS.FADE).toBe(BATCH_FLAGS.FADE);
    }

    // the cube has one level: the group's three, and every level past them, draw it
    const [box] = rowsOf(boxy);
    const boxLevels = levelsOf(box!);
    expect(boxLevels[0]).not.toBe(0);
    expect(boxLevels).toEqual(new Array(8).fill(boxLevels[0]));
    expect(rows.batchKey(boxLevels[0]!)!.src === cube).toBe(true);
    expect(levels).not.toContain(boxLevels[0]);

    expect(live(DRAWABLE)).toBe(2);
    expect(host.diagnostics().staleWrites).toBe(0);
    expect(host.diagnostics().createRefused).toBe(0);
  });

  it("makes no more rows than the loaders reserved: a model of several meshes under one renderer, meshes without groups, their LOD levels (ADR 0827, B15)", async () => {
    // what the loaders tell the World's surface, counted as a surface with a core counts
    type Counts = { drawables?: number; meshes?: number; submeshes?: number };
    const told: Counts = { drawables: 0, meshes: 0, submeshes: 0 };
    const world = engine.world;
    world.render = {
      reserveObjects: <T,>(count: (source: T) => Counts, source: T) => {
        const c = count(source);
        told.drawables! += c.drawables ?? 0;
        told.meshes! += c.meshes ?? 0;
        told.submeshes! += c.submeshes ?? 0;
      },
      release: () => undefined,
    } as unknown as typeof world.render;
    let model: ModelData;
    try {
      model = await loadModel(PAIR, world); // as a scene load's assets phase does
      await Promise.resolve();
      GameObject.instantiate("pair.prefab.json"); // its renderer draws the whole model
    } finally {
      world.render = null;
    }
    // the model is what the test means: two meshes, each with levels and without geometry groups
    expect(model.meshes.length).toBe(2);
    for (const m of model.meshes) {
      expect(m.data.groups.length).toBe(0);
      expect(m.lods!.levels.length).toBeGreaterThanOrEqual(3);
    }
    frame();
    frame();
    expect(live(DRAWABLE)).toBe(2);
    expect(live(MESH)).toBe(2 + model.meshes.reduce((n, m) => n + m.lods!.levels.length - 1, 0));
    expect(told).toEqual({ drawables: live(DRAWABLE), meshes: live(MESH), submeshes: live(SUBMESH) });
    expect(host.diagnostics().createRefused).toBe(0);
  });

  it("clears a disabled renderer's visible flag and keeps its row and its batches", () => {
    const [r] = group("g", 3) as [MeshRenderer];
    frame();
    const [row] = rowsOf(r);
    const levels = levelsOf(row!);
    const flags = () => host.table(DRAWABLE).flags[row!]! & (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
    expect(flags()).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
    r.enabled = false;
    frame();
    expect(rowsOf(r)).toEqual([row]);
    expect(flags()).toBe(DRAWABLE_FLAGS.LIVE);
    expect(levelsOf(row!)).toEqual(levels);
    r.enabled = true;
    frame();
    expect(flags()).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
    expect(rowsOf(r)).toEqual([row]);
  });

  it("writes a material's row again when the material changes after its first frame, and what its batches say of it", () => {
    const [r] = group("g", 3, [{ mesh: CUBE, material: GREEN }]) as [MeshRenderer];
    frame();
    frame();
    const batchOf = () => levelsOf(rowsOf(r)[0]!)[0]!;
    const materialOf = () => host.table(BATCH).material[batchOf()]!;
    const m = host.table(MATERIAL);
    const before = materialOf();
    expect(m.surface[before]).toBe(MATERIAL_SURFACE_OPAQUE);
    expect(m.flags[before]! & MATERIAL_FLAGS.CASTS).toBe(MATERIAL_FLAGS.CASTS);
    expect(host.table(BATCH).flags[batchOf()]! & BATCH_FLAGS.GPU_CULLED).toBe(BATCH_FLAGS.GPU_CULLED);
    const version = m.version[before]!;

    // half transparent: the surface blends from now on
    Material.shared(GREEN).setColor("color", new Color(0, 1, 0, 0.5));
    frame();
    frame();
    const after = materialOf();
    const now = host.table(MATERIAL);
    expect(now.surface[after]).toBe(MATERIAL_SURFACE_TRANSPARENT);
    expect(now.flags[after]! & MATERIAL_FLAGS.CASTS).toBe(0);
    expect(host.table(BATCH).flags[batchOf()]! & BATCH_FLAGS.GPU_CULLED).toBe(0);
    if (after === before) expect(now.version[after]).toBeGreaterThan(version);
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  it("lets an alpha texture's id go when no material row names it, and gives it to the next texture named (P7h)", () => {
    const [a] = group("a", 3, [{ mesh: CUBE, material: GREEN }]) as [MeshRenderer];
    const [b] = group("b", 5, [{ mesh: CUBE, material: BLUE }]) as [MeshRenderer];
    frame();
    frame();
    const batchOf = (r: MeshRenderer) => levelsOf(rowsOf(r)[0]!)[0]!;
    const named = (r: MeshRenderer) => host.table(MATERIAL).alphaSlot[host.table(BATCH).material[batchOf(r)]!];
    // A material made a cutout with an alpha texture, as its mapping module stamps it (`queues.ts`).
    const cut = (r: MeshRenderer, texture: object | null) => {
      const m = rows.batchKey(batchOf(r))!.material as { getAlphaTestTexture(): unknown };
      stampSurface(m as never, surfaceOf(texture ? "cutout" : "opaque"));
      m.getAlphaTestTexture = () => texture;
    };
    const one = { name: "one" }, two = { name: "two" };
    expect([named(a), named(b), rows.textureCount]).toEqual([0, 0, 0]);
    cut(a, one);
    frame();
    expect(named(a)).toBe(1);
    expect(rows.alphaTexture(1)).toBe(one);
    const version = rows.textureVersion;
    frame();
    expect(rows.textureVersion).toBe(version); // nothing changed: the same version
    cut(a, null); // no row names it any more
    frame();
    expect(named(a)).toBe(0);
    expect(rows.alphaTexture(1)).toBeNull();
    expect(rows.textureVersion).not.toBe(version);
    cut(b, two); // the next texture named takes the id let go
    frame();
    expect(named(b)).toBe(1);
    expect(rows.alphaTexture(1)).toBe(two);
    expect(rows.textureCount).toBe(1);
    // A renderer gone with the last material row that named its texture: the id goes with them.
    GameObject.destroy(b.node.parent!);
    feature.release(b);
    frame();
    expect(rows.alphaTexture(1)).toBeNull();
    cut(a, one);
    frame();
    expect([named(a), rows.textureCount]).toEqual([1, 1]);
    expect(rows.alphaTexture(1)).toBe(one);
  });

  it("keeps a row with no batch for a renderer whose material is not drawn in thin batches", () => {
    const [r] = group("g", 3, [{ mesh: CUBE, material: OFF }]) as [MeshRenderer];
    frame();
    const [row] = rowsOf(r);
    const d = host.table(DRAWABLE);
    expect(d.flags[row!]! & (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.PER_OBJECT)).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.PER_OBJECT);
    expect(levelsOf(row!)).toEqual(new Array(8).fill(0));
    expect(castersOf(row!)).toEqual(new Array(8).fill(0));
    expect(d.world[row! * 16 + 14]).toBe(3);
    expect(live(BATCH)).toBe(0);
  });

  it("writes a moved renderer's matrix and nothing of the ones that did not move, and frees a destroyed renderer's rows and what only it drew with", () => {
    const [mover] = group("mover", 3, [{ mesh: CUBE }]) as [MeshRenderer];
    const [still] = group("still", 5, [{ mesh: ROCK }]) as [MeshRenderer];
    frame();
    frame();
    const [moving] = rowsOf(mover), [staying] = rowsOf(still);
    // what each frame's feeds wrote, read where a later feed reads it: the log, before `plan` empties it
    const logged: number[][] = [];
    const stop = offerCoreFeed(scene, {
      part: null,
      prepare() {},
      write(h) {
        const log = h.memory.log(DRAWABLE.id);
        logged.push([...log.subarray(1, 1 + log[0]!)]);
      },
      apply() {},
      detach() {},
    });

    frame();
    expect(logged[0]).toEqual([]); // nothing changed: no row written
    mover.node.parent!.transform!.position.set(1, 0, 3);
    frame();
    expect(logged[1]).toEqual([moving]);
    const d = host.table(DRAWABLE);
    expect(d.world[moving! * 16 + 12]).toBe(1);
    expect(d.prevWorld[moving! * 16 + 12]).toBe(0); // the frame before's matrix, kept by the core
    expect(d.world[staying! * 16 + 14]).toBe(5);
    frame();
    expect(logged[2]).toEqual([]);
    expect(host.table(DRAWABLE).prevWorld[moving! * 16 + 12]).toBe(1);
    stop();

    const batches = live(BATCH), meshes = live(MESH), submeshes = live(SUBMESH), materials = live(MATERIAL);
    GameObject.destroy(mover.node.parent!);
    feature.release(mover); // as the renderer's feature set does for a destroyed component
    frame();
    frame(); // the core frees a row at the `plan` after it was given back
    expect(rowsOf(mover)).toEqual([]);
    expect(rowsOf(still)).toEqual([staying]);
    expect(live(DRAWABLE)).toBe(1);
    expect(live(BATCH)).toBeLessThan(batches);
    expect(live(MESH)).toBeLessThan(meshes);
    expect(live(SUBMESH)).toBeLessThan(submeshes);
    expect(live(MATERIAL)).toBeLessThanOrEqual(materials);
    expect(rows.meshRow(cube)).toBe(0);
    expect(rows.meshRow(rock)).not.toBe(0);
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  it("writes through the drawable writer only what changed: a steady frame makes no writer call and logs nothing, N moved renderer meshes make N transform writes of the World's doubles (tasks B2, B7)", () => {
    const renderers = Array.from({ length: 6 }, (_, i) => group(`g${i}`, 3 + i, [{ mesh: i % 2 ? CUBE : ROCK }])[0]!);
    frame();
    frame();
    const writer = host.drawables;
    const methods = ["create", "release", "setTransform", "setPalette", "setFlags", "setLevels", "setMaterials", "setParams", "setOwner"] as const;
    const spies = methods.map((name) => vi.spyOn(writer, name));
    // A row's matrix goes to the transform part as the World's doubles (task B7), not through `setTransform`.
    const worlds = vi.spyOn(host.transforms, "writeWorld");
    const calls = (): number => spies.reduce((n, spy) => n + spy.mock.calls.length, 0) + worlds.mock.calls.length;
    const logged: number[][] = [];
    const stop = offerCoreFeed(scene, {
      part: null,
      prepare() {},
      write(h) {
        const log = h.memory.log(DRAWABLE.id);
        logged.push([...log.subarray(1, 1 + log[0]!)]);
      },
      apply() {},
      detach() {},
    });

    for (let i = 0; i < 5; i++) frame();
    expect(calls()).toBe(0);
    expect(logged).toEqual([[], [], [], [], []]);

    const moved = [renderers[0]!, renderers[3]!, renderers[4]!];
    for (const r of moved) r.node.parent!.transform!.position.x += 1;
    frame();
    expect(spies[methods.indexOf("setTransform")]!).not.toHaveBeenCalled();
    expect(worlds).toHaveBeenCalledTimes(moved.length);
    expect(calls()).toBe(moved.length);
    expect(new Set(worlds.mock.calls.map((c) => c[2] / 16))).toEqual(new Set(moved.map((r) => r.node.entity)));
    for (const c of worlds.mock.calls) expect(c[1]).toBe(engine.world.worldMatrix64(c[2] / 16));
    expect(logged[5]!.sort((a, b) => a - b)).toEqual(moved.map((r) => rowsOf(r)[0]!).sort((a, b) => a - b));

    // and steady again
    frame();
    expect(calls()).toBe(moved.length);
    expect(logged[6]).toEqual([]);
    stop();
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  describe("the write window (ruling R55)", () => {
    /** The first half of `frame`: the World stepped and synced, which is where renderers move. */
    const sync = (): void => {
      engine.step(1 / 60);
      feature.sync(engine.world);
    };
    /** The second half: the views listed and the core's frame. */
    const coreFrame = (): PlanResult => {
      const visibility = viewAt("a/camera", 0);
      const listed: FeatureView[] = [{ view: viewFor(null), camera: null, visibility, result: service.select(visibility) }];
      feature.prepareViews(listed, listed[0]!.result);
      frames++;
      return host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] });
    };
    const x = (row: number): number => host.table(DRAWABLE).world[row * 16 + 12]!;
    const prevX = (row: number): number => host.table(DRAWABLE).prevWorld[row * 16 + 12]!;

    it("a renderer moved while the World is synced is in the core's table when the sync ends, and its matrix before is prev_world after the frame", () => {
      const [mover] = group("mover", 3, [{ mesh: CUBE }]) as [MeshRenderer];
      frame();
      frame();
      const [row] = rowsOf(mover);
      expect(x(row!)).toBe(0);
      const open = vi.spyOn(host.memory.call, "frame_open");

      mover.node.parent!.transform!.position.set(1, 0, 3);
      sync();
      // written at the sync, once, straight into the row: before frame_begin
      expect(x(row!)).toBe(1);
      expect(prevX(row!)).toBe(0);
      expect(open).toHaveBeenCalledTimes(1);
      expect(host.memory.log(DRAWABLE.id)[0]).toBe(1);
      expect(coreFrame().refused).toBe(false);
      expect(x(row!)).toBe(1);
      expect(prevX(row!)).toBe(0);
      expect(open).toHaveBeenCalledTimes(1);

      // the frame after, with no move: prev_world catches up
      frame();
      expect(prevX(row!)).toBe(1);
      expect(host.diagnostics().staleWrites).toBe(0);
    });

    it("a renderer moved and then destroyed in one sync: its row is freed with nothing stale", () => {
      const [mover] = group("mover", 3, [{ mesh: CUBE }]) as [MeshRenderer];
      const [still] = group("still", 5, [{ mesh: ROCK }]) as [MeshRenderer];
      frame();
      frame();
      const [row] = rowsOf(mover), [staying] = rowsOf(still);
      mover.node.parent!.transform!.position.set(1, 0, 3);
      sync();
      expect(x(row!)).toBe(1);
      GameObject.destroy(mover.node.parent!);
      feature.release(mover);
      coreFrame();
      frame();
      expect(rowsOf(mover)).toEqual([]);
      expect(rowsOf(still)).toEqual([staying]);
      expect(live(DRAWABLE)).toBe(1);
      // the freed row starts clean
      expect([...host.table(DRAWABLE).world.subarray(row! * 16, row! * 16 + 16)]).toEqual(new Array(16).fill(0));
      expect(host.diagnostics().staleWrites).toBe(0);
    });

    it("a renderer made and moved before its first frame takes its last matrix when its row is made", () => {
      const [made] = group("made", 3, [{ mesh: CUBE }]) as [MeshRenderer];
      made.node.parent!.transform!.position.set(2, 0, 3);
      sync();
      expect(rowsOf(made)).toEqual([]); // no row yet: rows are made after frame_begin
      coreFrame();
      const [row] = rowsOf(made);
      expect(x(row!)).toBe(2);
      expect(prevX(row!)).toBe(2); // a row written for the first time
      // moved again in the next sync: written then
      made.node.parent!.transform!.position.set(4, 0, 3);
      sync();
      expect(x(row!)).toBe(4);
      coreFrame();
      expect(prevX(row!)).toBe(2);
      expect(host.diagnostics().staleWrites).toBe(0);
    });
  });

  it("writes a row a view with the view's own planes, and a pass for each view and for the casters", () => {
    group("near", 3);
    const a = viewAt("a/camera", 0), b = viewAt("b/camera", -20);
    const { summary, results } = frame([a, b]);
    expect([summary.viewCount, summary.passCount]).toEqual([2, 3]);
    const v = host.table(VIEW), p = host.table(PASS);
    for (const [row, view] of [[0, a], [1, b]] as const) {
      expect(viewRows.viewRowOf(view.key)).toBe(row);
      expect([...v.planes.subarray(row * 24, row * 24 + 24)]).toEqual([...view.planes]);
      expect([...v.viewProjection.subarray(row * 16, row * 16 + 16)]).toEqual([...view.viewProjection]);
      expect([v.viewId[row], v.kind[row], v.width[row], v.height[row]]).toEqual([row, VIEW_KIND_CAMERA, 1080, 1080]);
      expect(v.near[row]).toBeCloseTo(0.1);
      expect(v.far[row]).toBe(1000);
      expect(v.fovY[row]).toBeCloseTo(Math.PI / 2);
    }
    expect(a.planes.some((x) => x !== 0)).toBe(true);
    // the casters' levels are the first view's: its row says so, the other's does not
    expect(v.flags[0]! & VIEW_FLAGS.CASTERS).toBe(VIEW_FLAGS.CASTERS);
    expect(v.flags[1]! & VIEW_FLAGS.CASTERS).toBe(0);
    expect(v.keyHash[0]).not.toBe(v.keyHash[1]);

    expect([viewRows.passRowOf("a/camera"), viewRows.passRowOf("b/camera"), viewRows.passRowOf(CASTERS_PASS), viewRows.passRowOf("no such pass")]).toEqual([0, 1, 2, -1]);
    expect([viewRows.castersPass, viewRows.castersView]).toEqual([2, 0]);
    expect([p.kind[0], p.kind[1], p.kind[2]]).toEqual([PASS_KIND_VIEW, PASS_KIND_VIEW, PASS_KIND_CASTERS]);
    expect([p.view[0], p.view[1], p.view[2]]).toEqual([0, 1, 0]);
    // nothing culls on the GPU here, and no view draws clusters: a view pass lists what its view sees
    expect([p.flags[0], p.flags[1], p.flags[2]]).toEqual([PASS_FLAGS.SEEN_ONLY, PASS_FLAGS.SEEN_ONLY, 0]);
    expect(p.keyHash[0]).toBe(v.keyHash[0]);
    expect(new Set([p.keyHash[0], p.keyHash[1], p.keyHash[2]]).size).toBe(3);
    expect(results.length).toBe(2);

    // a frame with one view: one view row, two passes
    const next = frame([b]).summary;
    expect([next.viewCount, next.passCount]).toEqual([1, 2]);
    expect([viewRows.viewRowOf("b/camera"), viewRows.viewRowOf("a/camera"), viewRows.castersPass]).toEqual([0, -1, 1]);
  });

  it("copies each view's result into its own block of the inputs, at the stride the host sent, as the slots grow and shrink", () => {
    /** Checks both views' blocks against their results, and returns the stride. */
    const check = (results: readonly VisibilityResult[]): number => {
      const stride = host.sent.visSlots;
      const n = service.slots;
      expect(stride).toBeGreaterThanOrEqual(n);
      const inputs = host.table(VIEW_INPUTS);
      expect(inputs.levels.length).toBeGreaterThanOrEqual(results.length * stride);
      results.forEach((result, view) => {
        const at = view * stride;
        expect([...inputs.levels.subarray(at, at + n)], `view ${view}'s levels`).toEqual([...result.levels.subarray(0, n)]);
        expect([...inputs.hidden.subarray(at, at + n)], `view ${view}'s hidden`).toEqual([...result.hidden.subarray(0, n)]);
        expect([...inputs.fade.subarray(at, at + n)], `view ${view}'s fade`).toEqual([...result.fade.subarray(0, n)]);
        const outgoing = service.fadeLevels(result);
        expect([...inputs.fadeLevels.subarray(at, at + n)], `view ${view}'s outgoing levels`).toEqual(outgoing ? [...outgoing.subarray(0, n)] : new Array(n).fill(LOD_CULLED));
        // past the slots there are: a renderer with no answer draws whole at level 0
        const length = result.levels.length;
        expect([...inputs.levels.subarray(at + length, at + stride)]).toEqual(new Array(Math.max(0, stride - length)).fill(0));
        expect([...inputs.fadeLevels.subarray(at + length, at + stride)]).toEqual(new Array(Math.max(0, stride - length)).fill(LOD_CULLED));
      });
      // the casters' levels are the first view's
      expect([...inputs.casterLevels.subarray(0, n)]).toEqual([...results[0]!.casterLevels.subarray(0, n)]);
      return stride;
    };
    // level 1 from a's place and culled from b's; level 0 from b's and behind a
    const a = viewAt("a/camera", 0), b = viewAt("b/camera", -20);
    group("one", 3);
    group("two", -19);
    let results = frame([a, b]).results;
    results = frame([a, b]).results;
    const first = check(results);
    const n = service.slots;
    expect([...results[0]!.levels.subarray(0, n)]).not.toEqual([...results[1]!.levels.subarray(0, n)]); // the two blocks differ

    // more renderers: more slots, a wider block, and the second view's block further on
    const more = Array.from({ length: 40 }, (_, i) => group(`more${i}`, i % 2 ? 2 + i * 0.2 : -18 + i * 0.1)[0]!);
    frame([a, b]);
    results = frame([a, b]).results;
    const second = check(results);
    expect(second).toBeGreaterThan(first);
    expect(service.slots).toBeGreaterThan(n);

    // another feed asks for more slots than the service has: the blocks are as wide as the host sent the core,
    // which is where the core reads the second view's
    const stop = offerCoreFeed(scene, {
      part: null,
      prepare(_host, capacities) {
        capacities.visSlots = Math.max(capacities.visSlots, 500);
      },
      write() {},
      apply() {},
      detach() {},
    });
    results = frame([a, b]).results;
    expect(host.sent.visSlots).toBe(500);
    expect(service.slots).toBeLessThan(500);
    expect(check(results)).toBe(500);
    stop();
    // and a capacity never goes down: the stride stays when that feed is gone and renderers go
    for (const r of more) {
      GameObject.destroy(r.node.parent!);
      feature.release(r);
    }
    frame([a, b]);
    results = frame([a, b]).results;
    expect(check(results)).toBe(500);
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  it("writes no view and no pass in a frame whose views were not listed", () => {
    group("g", 3);
    frame();
    // a frame of the core with no `prepareViews` before it
    engine.step(1 / 60);
    feature.sync(engine.world);
    const summary = host.frame({ frame: 99, dt: 1 / 60, time: 2, origin: [0, 0, 0] });
    expect([summary.viewCount, summary.passCount, summary.refused]).toEqual([0, 0, false]);
    expect(viewRows.viewRowOf("a/camera")).toBe(-1);
    expect(live(DRAWABLE)).toBe(1); // the scene's rows are there all the same
  });
});
