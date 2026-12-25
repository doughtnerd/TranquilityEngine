// ADR 0542 §3: the mesh feature applies levels per view. Each view draws the drawable of the level its visibility
// result gives (none when hidden or LOD-culled), casters follow the main view's caster levels, thin batches draw
// through per-pass sources, level drawables are pooled and empty batches kept a while; without a visibility stage
// nothing changes. On Babylon's NullEngine, with a model whose levels come from the real import pipeline.
import { staticBlockRoute, STATIC_ROW } from "../staticBlocks";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Color, Component, Engine, GameObject, Graphics, Material, SceneManager } from "../../index";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { loadMeshes, type ModelMesh } from "../../scene/models";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { cameraView, makeView } from "../visibility/views";
import type { VisibilityView } from "../visibility/types";
import type { FeatureView } from "./feature";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes, POOL_FRAMES } from "./meshes";
import { writeHlodProxyEntry } from "../../models/hlod/proxyFile";
import type { PartitionHlodSetup } from "../../scene/partition/ports";
import { HlodProxyView } from "../hlod/proxies";
import { BATCH_RETAIN_SECONDS, FREE_FRAMES } from "./meshBatches";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { SCENE_VISIBILITY_OFF, type SceneVisibilityTools } from "../renderPolicy";
import { loadOcclusionCore } from "../visibility/occlusion/core";
import { meshesInto, meshesOfIds, viewFor } from "./featureIds.testSupport";
import { drawableOf } from "./drawableIds";
import type { DrawableId } from "../feature/ids";

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs). */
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

const ROCK = "asset:models/rock.obj";
const THIN = "asset:materials/thin.material.json";
const OFF = "asset:materials/off.material.json";

describe("levels per view in the mesh feature (ADR 0542 §3)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let rock: ModelMesh;
  /**
   * Editor picking: auto batches keep a Babylon instance per renderer (ADR 0108). Off (a game), they draw through
   * per-pass thin buffers from the first frame levels apply (ADR 0544).
   */
  let picking = false;
  /** The render policy's scene-view visibility tools the feature reads (ADR 0543 §6). */
  let tools: SceneVisibilityTools = SCENE_VISIBILITY_OFF;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "materials/thin.material.json": { format: "myco.material@1", color: "#00ff00", instancing: "thin" },
        "materials/off.material.json": { format: "myco.material@1", color: "#ff0000", instancing: "off" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    [rock] = await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    picking = false;
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => picking });
    tools = SCENE_VISIBILITY_OFF;
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null }, sceneVisibility: () => tools });
  });
  afterEach(() => {
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  /** A camera at the origin looking along +Z with a 90° field of view (h = size / (2·d)). */
  const eye = (): Camera => {
    const c = GameObject.create("eye").addComponent(Camera);
    c.projection = "perspective";
    c.fieldOfView = 90;
    return c;
  };
  /** A group of size 1 with heights 0.5 / 0.2 / 0.05 at z (level 1 at z = 2, level 2 at z = 4, culled past 10). */
  const group = (name: string, z: number, material?: string): { group: LODGroup; renderer: MeshRenderer } => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.5, 0.2, 0.05];
    g.size = 1;
    const renderer = GameObject.create(`${name}-mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh: ROCK, ...(material ? { material } : {}) });
    return { group: g, renderer };
  };
  const service = async () => (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
  /** A view at z looking along +Z (as `eye`), 1080 pixels high. */
  const viewAt = (key: string, z: number): VisibilityView =>
    makeView({ key, kind: "camera", position: [0, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
  const featureView = (s: VisibilityService, view: VisibilityView): FeatureView => ({ view: null, camera: null, visibility: view, result: s.select(view) });
  const frame = (dt = 1 / 60) => {
    engine.step(dt);
    feature.sync(engine.world);
  };
  /** What view i drew: each Babylon mesh's triangle count (an instance's is its source's). */
  const drawnTriangles = (list: readonly AbstractMesh[]) => list.map((m) => ((m instanceof InstancedMesh ? m.sourceMesh : (m as Mesh)).getTotalIndices() / 3));
  const listOf = (drawing: ReturnType<BabylonMeshes["prepareViews"]>, i: number) => {
    const out: AbstractMesh[] = [];
    drawing!.meshes(i, meshesInto(out));
    return out;
  };
  const tris = (level: number) => rock.lods!.levels[level].triangles;

  it("draws as always (LOD0, no per-view lists) without a visibility stage", () => {
    eye();
    const r = GameObject.create("plain").addBehavior(MeshRenderer, { mesh: ROCK });
    r.node.transform!.position.set(0, 0, 4);
    frame();
    const view = viewAt("x/camera", 0);
    expect(feature.prepareViews([{ view: null, visibility: view, result: null }], null)).toBeNull();
    const shape = [...feature.drawn()][0].shape;
    expect(shape?.kind === "meshes" && drawnTriangles(meshesOfIds(shape.drawables))).toEqual([tris(0)]);
    expect(feature.diagnostics()).toBeUndefined();
  });

  it("follows each change the sync it's made in, while a quiet sync looks only at what reported one (Unreal's MarkRenderStateDirty)", () => {
    eye();
    const plain = Array.from({ length: 40 }, (_, i) => GameObject.create(`p${i}`).addBehavior(MeshRenderer, { mesh: ROCK }));
    const off = Array.from({ length: 10 }, (_, i) => GameObject.create(`o${i}`).addBehavior(MeshRenderer, { mesh: ROCK, material: OFF }));
    plain.forEach((r, i) => r.node.transform!.position.set(i, 0, 4));
    off.forEach((r, i) => r.node.transform!.position.set(i, 2, 4));
    frame();
    frame();
    const meshOf = (r: MeshRenderer): AbstractMesh => {
      const shape = [...feature.drawn()].find((d) => d.component === r)!.shape;
      if (shape?.kind !== "meshes") throw new Error("drawn as meshes");
      return meshesOfIds(shape.drawables)[0]!;
    };
    const source = (m: AbstractMesh): Mesh => (m instanceof InstancedMesh ? m.sourceMesh : (m as Mesh));
    const [r, other] = [plain[29]!, plain[3]!];
    const base = meshOf(other).material;
    frame();

    // A steady sync looks at none of the renderers (each one it checks asks whether it's on).
    engine.step(1 / 60);
    const asked = vi.spyOn(Component.prototype, "isActiveAndEnabled", "get");
    feature.sync(engine.world);
    expect(asked.mock.calls.length).toBe(0);
    asked.mockRestore();

    r.material = OFF;
    frame();
    expect(meshOf(r).material).toBe(lib.material(OFF));
    expect(meshOf(other).material).toBe(base);
    r.material = "";
    r.receiveShadows = false;
    frame();
    expect(meshOf(r).material).toBe(base);
    expect(source(meshOf(r)).receiveShadows).toBe(false);
    expect(source(meshOf(other)).receiveShadows).toBe(true);
    r.receiveShadows = true;
    r.node.layer = 5;
    frame();
    expect(meshOf(r).layerMask).toBe(1 << 5);
    expect(meshOf(other).layerMask).toBe(1);
    r.node.layer = 0;
    r.node.transform!.position.x = 100;
    frame();
    expect(meshOf(r).getWorldMatrix().m[12]).toBeCloseTo(100);

    // Property overrides and a slot's own Material (on a material asset's renderer).
    const o = off[2]!;
    o.setMaterialProperty("color", new Color(1, 0, 0));
    frame();
    const own = meshOf(o).material as PBRMaterial;
    expect(own).not.toBe(lib.material(OFF));
    expect([own.albedoColor.r, own.albedoColor.g]).toEqual([1, 0]);
    expect(meshOf(off[3]!).material).toBe(lib.material(OFF));
    o.clearMaterialProperties();
    frame();
    expect(meshOf(o).material).toBe(lib.material(OFF));
    o.getMaterialInstance(0).setColor("color", new Color(0, 0, 1));
    frame();
    expect((meshOf(o).material as PBRMaterial).albedoColor.b).toBeCloseTo(1);
    expect((meshOf(o).material as PBRMaterial).albedoColor.r).toBeCloseTo(0);
    o.setSharedMaterial(0, null);
    o.material = OFF;
    frame();
    expect(meshOf(o).material).toBe(lib.material(OFF));

    // A shared Material's values reach every renderer drawing its asset the same sync, though none of them reported.
    const steady = off[7]!;
    Material.shared(OFF).setColor("color", new Color(0, 1, 0));
    frame();
    expect(meshOf(steady).material).toBe(lib.material(OFF));
    expect((meshOf(steady).material as PBRMaterial).albedoColor.g).toBeCloseTo(1);
    expect((meshOf(steady).material as PBRMaterial).albedoColor.r).toBeCloseTo(0);
  });

  it("draws the World's decoded HLOD proxies (ADR 0786 T22) and lists the drawn ones as shadow casters", () => {
    const streams = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: null, uvs: null, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
    const entry = writeHlodProxyEntry({ cell: "0,0,0", layer: "near", origin: [0, 0, 64], meshes: [{ material: "", streams, indices: new Uint32Array([0, 1, 2]) }], sourceTriangles: 1, triangles: 1, bounds: [0, 0, 0, 1, 1, 0] }, null);
    const setup: PartitionHlodSetup = { settings: { cellSize: 128 } as PartitionHlodSetup["settings"], cells: [], hlodCells: [{ layer: 0, key: "0,0,0", bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 }], layers: [{ cells: 1 }] };
    new HlodProxyView(engine.world, setup).select({ cellShown: () => false, proxyReady: () => true, proxyBytes: () => entry }, 0);
    frame();
    const proxy = scene.meshes.find((m) => m.name.startsWith("hlod:"));
    expect(proxy?.isEnabled()).toBe(true);
    expect(proxy!.position.z).toBe(64);
    const casters: AbstractMesh[] = [];
    feature.casters(meshesInto(casters));
    expect(casters).toContain(proxy);
  });

  it("draws a streamed cell's static rows (ADR 0786 T14) in every view's pass, after the World's first sync takes its static blocks", async () => {
    const camera = eye();
    group("rock", 4); // a visibility stage, so the views list per pass
    const s = await service();
    const route = staticBlockRoute(engine.world);
    route.bind(["builtin:cube"]);
    const words = new Uint32Array(2 * STATIC_ROW.WORDS);
    const floats = new Float32Array(words.buffer);
    for (let r = 0; r < 2; r++) {
      words[r * STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = 0xffffffff;
      floats.set([1, 0, 0, r - 0.5, 0, 1, 0, 0, 0, 0, 1, 6], r * STATIC_ROW.WORDS + STATIC_ROW.MATRIX);
    }
    route.blocks.show({ key: 9, header: { origin: [0, 0, 0], assets: [0] }, json: { statics: null }, draws: { words, floats, rows: 2 } }, 1);
    expect(route.blocks.waitingBlocks).toBe(1); // no renderer yet
    frame();
    expect(route.attached).not.toBeNull();
    expect(route.blocks.stats).toMatchObject({ blocks: 1, shown: 1 });
    const drawing = feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
    const thin = listOf(drawing, 0).filter((m) => (m as Mesh).thinInstanceCount === 2);
    expect(thin).toHaveLength(1);
    expect(drawing.owns(drawableOf(thin[0]!))).toBe(true);
    route.blocks.hide(9);
    frame();
    const after = feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
    expect(listOf(after, 0).filter((m) => (m as Mesh).thinInstanceCount === 2)).toHaveLength(0);
  });

  it("gives each view the drawable of the level its result chose, and nothing hidden or LOD-culled", async () => {
    picking = true; // an instance per renderer, which the editor's tools see (a game's thin batches: the ADR 0544 tests below)
    const camera = eye();
    const { renderer } = group("rock", 4);
    const s = await service();
    frame();
    const main = featureView(s, cameraView(camera, 1080, 1080));
    const close = featureView(s, viewAt("close/camera", 3.5)); // d = 0.5: level 0
    const behind = featureView(s, viewAt("back/camera", 8)); // the rock is behind it
    const far = featureView(s, viewAt("far/camera", -20)); // d = 24: LOD-culled
    expect(main.result).toBe(s.main);
    const drawing = feature.prepareViews([main, close, behind, far], s.main)!;
    expect(drawing).not.toBeNull();
    expect(drawnTriangles(listOf(drawing, 0))).toEqual([tris(2)]);
    expect(drawnTriangles(listOf(drawing, 1))).toEqual([tris(0)]);
    expect(listOf(drawing, 2)).toEqual([]);
    expect(listOf(drawing, 3)).toEqual([]);
    // Every mesh it listed is its own (left out of the scene's list), enabled; the editor tools see the first view's.
    for (const m of [...listOf(drawing, 0), ...listOf(drawing, 1)]) {
      expect(drawing.owns(drawableOf(m))).toBe(true);
      expect(m.isEnabled()).toBe(true);
    }
    const shown = [...feature.drawn()].find((d) => d.component === renderer)!.shape;
    expect(shown?.kind === "meshes" && meshesOfIds(shown.drawables)).toEqual(listOf(drawing, 0));
    // Casters follow the main view's level; the casters hook reports them.
    const casters: AbstractMesh[] = [];
    feature.casters(meshesInto(casters));
    expect(drawnTriangles(casters)).toEqual([tris(2)]);
    expect(feature.diagnostics()).toEqual({ lod: { groups: 1, perLevel: [0, 0, 1], culled: 0, fading: 0 } });
  });

  it("keeps each view's lists while nothing changes, and follows every change (ADR 0738)", async () => {
    const camera = eye();
    const [a, b] = [group("a", 3), group("b", 3)];
    const s = await service();
    const given = vi.spyOn(Mesh.prototype, "thinInstanceSetBuffer");
    /** What the main view draws after a frame: each batch's material and its instances' z; and how many cast. */
    const drawn = () => {
      frame();
      const drawing = feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
      const casters: AbstractMesh[] = [];
      feature.casters(meshesInto(casters));
      const z = (m: AbstractMesh) => (m instanceof InstancedMesh ? [] : Array.from({ length: (m as Mesh).thinInstanceCount }, (_, i) => (given.mock.calls.filter(([kind], c) => kind === "matrix" && given.mock.contexts[c] === m).at(-1)![1] as Float32Array)[i * 16 + 14]!));
      return { view: Object.fromEntries(listOf(drawing, 0).map((m) => [m.material!.name, z(m)])), casters: casters.flatMap(z).length };
    };
    drawn(); // levels apply from the next frame
    const plain = Object.keys(drawn().view)[0]!;
    for (let i = 0; i < 8; i++) expect(drawn()).toEqual({ view: { [plain]: [3, 3] }, casters: 2 });
    a.group.node.transform!.position.z = 3.2;
    expect(drawn()).toEqual({ view: { [plain]: [expect.closeTo(3.2), 3] }, casters: 2 });
    b.renderer.castShadows = false;
    expect(drawn().casters).toBe(1);
    b.renderer.castShadows = true;
    b.renderer.material = "materials/thin.material.json";
    const two = drawn();
    expect(Object.values(two.view).map((list) => list.length)).toEqual([1, 1]);
    expect(two.casters).toBe(2);
    a.renderer.enabled = false;
    expect(Object.values(drawn().view)).toEqual([[3]]);
    a.renderer.enabled = true;
    b.renderer.material = "";
    for (let i = 0; i < 8; i++) expect(drawn()).toEqual({ view: { [plain]: [expect.closeTo(3.2), 3] }, casters: 2 });
    a.group.node.transform!.position.z = -5; // behind the camera: its shadow still falls
    expect(drawn()).toEqual({ view: { [plain]: [3] }, casters: 2 });
    GameObject.destroy(b.group.node);
    expect(drawn()).toEqual({ view: {}, casters: 1 });
    given.mockRestore();
  });

  it("casts a LOD-culled group's shadow at its coarsest level within the shadow distance, and none without castShadows", async () => {
    const camera = eye();
    const { renderer } = group("rock", 14); // h ≈ 0.036: culled, 14 m away
    const s = await service();
    frame();
    const main = featureView(s, cameraView(camera, 1080, 1080));
    const drawing = feature.prepareViews([main], s.main)!;
    expect(listOf(drawing, 0)).toEqual([]);
    const casters: AbstractMesh[] = [];
    feature.casters(meshesInto(casters));
    expect(drawnTriangles(casters)).toEqual([tris(2)]); // the group's last level (three heights)
    renderer.castShadows = false;
    frame();
    feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main);
    casters.length = 0;
    feature.casters(meshesInto(casters));
    expect(casters).toEqual([]);
  });

  it("keeps a level's drawable POOL_FRAMES frames after the views stop drawing it, its instance FREE_FRAMES more, and its empty batch a few seconds more", async () => {
    picking = true; // the editor's per-instance path
    const camera = eye();
    const { group: g } = group("rock", 4);
    g.fade = "none"; // hard switches: the pooling of the levels themselves (crossfades: below)
    const s = await service();
    const prepare = () => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
    frame();
    const [level2] = listOf(prepare(), 0) as InstancedMesh[];
    const source2 = level2.sourceMesh;
    g.node.transform!.position.set(0, 0, 2); // level 1 now
    frame();
    const [level1] = listOf(prepare(), 0) as InstancedMesh[];
    expect(drawnTriangles([level1])).toEqual([tris(1)]);
    expect(level2.isDisposed()).toBe(false); // pooled, disabled
    expect(level2.isEnabled()).toBe(false);
    // Back within the pool's frames: the same Babylon instance draws again.
    g.node.transform!.position.set(0, 0, 4);
    frame(0.5);
    expect(listOf(prepare(), 0)).toEqual([level2]);
    // Away for longer: the drawable goes back to its batch (by the next sweep, a few frames on), which keeps the instance
    // FREE_FRAMES for another renderer to take, then disposes it; the empty batch stays a few seconds, then goes too.
    g.node.transform!.position.set(0, 0, 2);
    for (let i = 0; i < POOL_FRAMES + 10; i++) {
      frame();
      prepare();
    }
    expect(level2.isDisposed()).toBe(false);
    expect(level2.isEnabled()).toBe(false);
    for (let i = 0; i < FREE_FRAMES + 1; i++) {
      frame();
      prepare();
    }
    expect(level2.isDisposed()).toBe(true);
    expect(source2.isDisposed()).toBe(false);
    frame(BATCH_RETAIN_SECONDS + 0.1);
    prepare();
    expect(source2.isDisposed()).toBe(true);
  });

  it("hands a level's instance given back by one renderer to the next renderer switching to that level", async () => {
    picking = true; // the editor's per-instance path
    const camera = eye();
    const a = group("a", 4); // level 2
    const b = group("b", 2); // level 1
    a.group.fade = b.group.fade = "none";
    const s = await service();
    const prepare = () => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
    frame();
    prepare();
    const meshesOf = (r: MeshRenderer) => meshesOfIds(([...feature.drawn()].find((d) => d.component === r)!.shape as { drawables: readonly DrawableId[] }).drawables) as InstancedMesh[];
    const [aLevel2] = meshesOf(a.renderer);
    expect(drawnTriangles([aLevel2])).toEqual([tris(2)]);
    a.group.node.transform!.position.set(0, 0, 2); // a: level 1; its level 2 instance goes back to the batch
    for (let i = 0; i < POOL_FRAMES + 10; i++) {
      frame();
      prepare();
    }
    b.group.node.transform!.position.set(0, 0, 4); // b: level 2, taking a's old instance
    frame();
    prepare();
    expect(meshesOf(b.renderer)).toEqual([aLevel2]);
    expect(aLevel2.isEnabled()).toBe(true);
    expect(aLevel2.isDisposed()).toBe(false);
  });

  it("keeps an off-screen renderer's drawable enabled and out of the view's list, so turning the camera doesn't remake it", async () => {
    picking = true; // the editor's per-instance path
    const camera = eye();
    const { group: g, renderer } = group("rock", 4);
    g.fade = "none";
    renderer.castShadows = false; // not kept as a caster: only as off-screen
    const s = await service();
    const prepare = () => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
    frame();
    const [drawn] = listOf(prepare(), 0) as InstancedMesh[];
    g.node.transform!.position.set(0, 0, -4); // behind the camera, as far: the same level
    for (let i = 0; i < POOL_FRAMES + 10; i++) {
      frame(0.1);
      expect(listOf(prepare(), 0)).toEqual([]);
    }
    expect(drawn.isDisposed()).toBe(false);
    expect(drawn.isEnabled()).toBe(true);
  });

  it("splits batches per level, every level's source on the model mesh's shared vertex buffers", async () => {
    picking = true; // instances, whose sources are compared
    const camera = eye();
    group("a", 4);
    group("b", 2);
    const s = await service();
    frame();
    const list = listOf(feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!, 0) as InstancedMesh[];
    expect(drawnTriangles(list).sort((x, y) => x - y)).toEqual([tris(2), tris(1)].sort((x, y) => x - y));
    const [a, b] = list.map((m) => m.sourceMesh);
    expect(a).not.toBe(b);
    expect(a.getVertexBuffer(VertexBuffer.PositionKind)).toBe(b.getVertexBuffer(VertexBuffer.PositionKind));
    expect(a.getVertexBuffer(VertexBuffer.NormalKind)).toBe(b.getVertexBuffer(VertexBuffer.NormalKind));
    expect(a.geometry).not.toBe(b.geometry);
  });

  it("draws thin batches through a source per view and one for the casters, each with only its instances", async () => {
    const camera = eye();
    group("a", 4, THIN);
    group("b", 4.5, THIN);
    group("c", 2, THIN);
    const s = await service();
    frame();
    const main = featureView(s, cameraView(camera, 1080, 1080));
    const close = featureView(s, viewAt("close/camera", 1)); // a and b at level 0 or 1, c too close to tell apart
    const drawing = feature.prepareViews([main, close], s.main)!;
    const counts = (list: readonly AbstractMesh[]) => list.map((m) => [(m as Mesh).getTotalIndices() / 3, (m as Mesh).thinInstanceCount]).sort((x, y) => x[0] - y[0]);
    expect(counts(listOf(drawing, 0))).toEqual([[tris(2), 2], [tris(1), 1]].sort((x, y) => x[0] - y[0]));
    for (const m of listOf(drawing, 0)) expect(drawing.owns(drawableOf(m))).toBe(true);
    const mainSources = new Set(listOf(drawing, 0));
    for (const m of listOf(drawing, 1)) expect(mainSources.has(m)).toBe(false); // the other view has sources of its own
    const casters: AbstractMesh[] = [];
    feature.casters(meshesInto(casters));
    expect(counts(casters)).toEqual(counts(listOf(drawing, 0)));
    for (const m of casters) expect(mainSources.has(m)).toBe(false);
  });

  describe("auto batches in a game draw through per-pass thin buffers (ADR 0544)", () => {
    /** Each listed pass source's level (by triangles) and how many instances it draws, finest first. */
    const passes = (list: readonly AbstractMesh[]) =>
      list.map((m) => {
        expect(m).not.toBeInstanceOf(InstancedMesh);
        return [drawnTriangles([m])[0], (m as Mesh).thinInstanceCount] as const;
      }).sort((a, b) => b[0] - a[0]);

    it("is thin from the World's first sync with the stage and through a frame with no view: the mode doesn't follow the views (ADR 0816)", async () => {
      const camera = eye();
      group("a", 4);
      group("b", 4);
      const s = await service();
      const instances = () => scene.meshes.filter((m) => m instanceof InstancedMesh).length;
      const prepare = () => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
      frame(); // the first sync with the stage running: no view has been prepared yet
      expect(instances()).toBe(0);
      const first = passes(listOf(prepare(), 0));
      frame();
      // A frame with no camera (a cut between two): nothing draws, and nothing changes how the renderers will.
      feature.prepareViews([], s.main);
      frame();
      expect(instances()).toBe(0);
      expect(passes(listOf(prepare(), 0))).toEqual(first);
    });

    it("has no Babylon object per renderer once levels apply, and a level switch makes none", async () => {
      const camera = eye();
      group("a", 4); // level 2
      group("b", 4);
      const c = group("c", 2); // level 1
      c.group.fade = "none";
      const s = await service();
      const prepare = () => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
      frame();
      prepare(); // the first frame draws as before; from the next, levels apply
      frame();
      const drawing = prepare();
      expect(passes(listOf(drawing, 0))).toEqual([
        [tris(1), 1],
        [tris(2), 2],
      ]);
      expect(scene.meshes.filter((m) => m instanceof InstancedMesh && !m.isDisposed())).toEqual([]);
      const before = new Set(scene.meshes);
      c.group.node.transform!.position.set(0, 0, 4); // c: level 2 too
      frame();
      expect(passes(listOf(prepare(), 0))).toEqual([[tris(2), 3]]);
      expect(scene.meshes.filter((m) => !before.has(m))).toEqual([]);
    });

    it("casts per renderer: the casters pass leaves out renderers without castShadows", async () => {
      const camera = eye();
      group("a", 4);
      const quiet = group("b", 4);
      quiet.renderer.castShadows = false;
      const s = await service();
      const prepare = () => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
      frame();
      prepare();
      frame();
      expect(passes(listOf(prepare(), 0)).reduce((n, [, k]) => n + k, 0)).toBe(2);
      const casters: AbstractMesh[] = [];
      feature.casters(meshesInto(casters));
      expect(passes(casters)).toEqual([[tris(2), 1]]);
    });
  });

  describe("crossfades (ADR 0542 §4)", () => {
    beforeEach(() => {
      Graphics.quality = "High"; // lodCrossfade on
    });
    afterEach(() => {
      Graphics.quality = Graphics.defaultQuality;
    });
    const fadeOf = (m: AbstractMesh) => (m as InstancedMesh).instancedBuffers?.[LOD_FADE_ATTRIBUTE] as number | undefined;
    /** A view's instances, finest level first: [triangles, fade value (undefined: a steady batch)]. */
    const fades = (list: readonly AbstractMesh[]) => list.map((m) => [drawnTriangles([m])[0], fadeOf(m)] as const).sort((a, b) => b[0] - a[0]);

    it("draws both levels in reserved fade batches for fadeDuration, the casters too with the same values, then one steady level", async () => {
      picking = true; // per-instance fade values (the thin path: below)
      const camera = eye();
      const { group: g } = group("rock", 4); // level 2
      const s = await service();
      const prepare = (...more: VisibilityView[]) => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080)), ...more.map((v) => featureView(s, v))], s.main)!;
      frame();
      const [steady2] = listOf(prepare(), 0) as InstancedMesh[];
      expect(fades([steady2])).toEqual([[tris(2), undefined]]);
      const made = new Set(scene.meshes); // the fade batches are reserved by now
      // Level 1 now: a 0.3 s fade starts in the camera; a probe-like view that doesn't persist snaps.
      g.node.transform!.position.set(0, 0, 2);
      frame();
      const snap = makeView({ key: "probe/0", kind: "probe", position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: false, occlusion: false });
      let drawing = prepare(snap);
      const start = listOf(drawing, 0) as InstancedMesh[];
      const [inT, inF] = fades(start)[0], [outT, outF] = fades(start)[1];
      expect([inT, outT]).toEqual([tris(1), tris(2)]);
      expect(inF).toBeLessThan(0); // incoming, drawing nothing yet
      expect(Object.is(inF, -0)).toBe(false);
      expect(outF).toBeGreaterThanOrEqual(0);
      for (const m of start) {
        expect(made.has(m.sourceMesh)).toBe(true); // reserved before the fade
        expect(m.sourceMesh).not.toBe(steady2.sourceMesh);
        expect(m.isEnabled()).toBe(true);
      }
      expect(start).not.toContain(steady2); // the view draws no steady drawable meanwhile
      expect(fades(listOf(drawing, 1))).toEqual([[tris(1), undefined]]);
      // The casters draw the view's own two fade drawables with its values, so the shadow fades too (no pop at the
      // midpoint); the steady level isn't drawn meanwhile.
      const casting = () => {
        const out: AbstractMesh[] = [];
        feature.casters(meshesInto(out));
        return out;
      };
      expect(fades(casting())).toEqual(fades(start));
      expect(casting()).toEqual(expect.arrayContaining(start));
      expect(casting()).not.toContain(steady2);
      expect(feature.diagnostics()).toEqual({ lod: { groups: 1, perLevel: [0, 1], culled: 0, fading: 1 } });
      // Past the midpoint (the engine's clock): the values follow, in the casters too.
      frame(0.2);
      drawing = prepare();
      const mid = fades(listOf(drawing, 0));
      expect(mid.map((x) => x[0])).toEqual([tris(1), tris(2)]);
      expect(mid[0][1]).toBeCloseTo(-0.2 / 0.3, 3);
      expect(mid[1][1]).toBeCloseTo(0.2 / 0.3, 3);
      expect(listOf(drawing, 0)).toEqual(expect.arrayContaining(start)); // the same fade drawables
      expect(fades(casting())).toEqual(mid);
      // Done: one steady level, the fade drawables kept a while, disabled; the casters cast it.
      frame(0.2);
      drawing = prepare();
      expect(fades(listOf(drawing, 0))).toEqual([[tris(1), undefined]]);
      expect(fades(casting())).toEqual([[tris(1), undefined]]);
      for (const m of start) expect(m.isEnabled() || m.isDisposed()).toBe(false);
      expect(feature.diagnostics()).toMatchObject({ lod: { fading: 0 } });
    });

    it("snaps with fade none, and shows the level showing more where the batch can't fade (instancing off)", async () => {
      const camera = eye();
      const { group: g } = group("rock", 4);
      g.fade = "none";
      const off = group("plain", 4, OFF);
      const s = await service();
      const prepare = () => feature.prepareViews([featureView(s, cameraView(camera, 1080, 1080))], s.main)!;
      frame();
      prepare();
      g.node.transform!.position.set(0, 0, 2);
      off.group.node.transform!.position.set(0, 0, 2);
      frame();
      const both = prepare();
      expect(fades(listOf(both, 0))).toEqual([
        [tris(1), undefined], // the rock snapped
        [tris(2), undefined], // the plain one still shows level 2 (t < 0.5)
      ]);
      frame(0.2);
      expect(drawnTriangles(listOf(prepare(), 0))).toEqual([tris(1), tris(1)]);
    });
  });
});

describe("the scene view's debug tints and occlusion diagnostics in the mesh feature (ADR 0542 §7, 0543 §6)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let tools: SceneVisibilityTools = SCENE_VISIBILITY_OFF;
  const LEVELS = [0x110000, 0x002200, 0x000033];
  const OCCLUDED = 0xff0000;
  const OCCLUDER = 0x0000ff;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => true });
    tools = SCENE_VISIBILITY_OFF;
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null }, sceneVisibility: () => tools });
    Graphics.quality = "High"; // a 256×128 occlusion buffer, one occlusion view
  });
  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality;
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  const frame = () => {
    engine.step(1 / 60);
    feature.sync(engine.world);
  };
  /** A view at the origin looking along +Z (90°, 1080 pixels), of `kind`. */
  const view = (key: string, kind: "camera" | "sceneView", occlusion = false): VisibilityView =>
    makeView({ key, kind, position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion });
  const listOf = (drawing: ReturnType<BabylonMeshes["prepareViews"]>, i: number) => {
    const out: AbstractMesh[] = [];
    drawing!.meshes(i, meshesInto(out));
    return out;
  };
  /** The tint each listed mesh draws with (0xRRGGBB of a debug material's diffuse colour), or null for its own material. */
  const tints = (list: readonly AbstractMesh[]) =>
    list.map((m) => {
      const mat = (m instanceof InstancedMesh ? m.sourceMesh : m).material;
      return mat instanceof StandardMaterial && mat.name.startsWith("myco-tint-") ? parseInt(mat.diffuseColor.toHexString().slice(1), 16) : null;
    });

  it("tints each renderer by its level in scene views only, and the validator draws what occlusion hid in its colour", async () => {
    const node = GameObject.create("rock");
    node.transform!.position.set(0, 0, 8);
    const g = node.addComponent(LODGroup);
    g.levels = [0.5, 0.2, 0.05];
    g.size = 1; // at 8 m: level 2
    GameObject.create("rock-mesh", { parent: node }).addBehavior(MeshRenderer, { mesh: ROCK });
    const s = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    const views = (occlusion: boolean): FeatureView[] =>
      [view("orbit/sceneView", "sceneView", occlusion), view("cam/camera", "camera")].map((v) => ({ view: null, camera: null, visibility: v, result: s.select(v) }));
    frame();
    // Off: both views draw the rock's own material.
    let drawing = feature.prepareViews(views(false), null);
    expect([tints(listOf(drawing, 0)), tints(listOf(drawing, 1))]).toEqual([[null], [null]]);
    // LOD levels: the scene view tints level 2 in the third colour; the game view doesn't change.
    tools = { ...SCENE_VISIBILITY_OFF, debug: "lodLevels", colors: { levels: LEVELS, occluded: OCCLUDED, occluder: OCCLUDER } };
    frame();
    drawing = feature.prepareViews(views(false), null);
    expect([tints(listOf(drawing, 0)), tints(listOf(drawing, 1))]).toEqual([[LEVELS[2]], [null]]);
    const shown = [...feature.drawn()][0].shape;
    expect(shown?.kind === "meshes" && meshesOfIds(shown.drawables)).toEqual(listOf(drawing, 0)); // picking and outlines see the tint
    // A wall between: the scene view with occlusion hides the rock; the validator draws it anyway, in red.
    const wall = GameObject.create("wall").addComponent(MeshRenderer);
    wall.node.transform!.scale.set(20, 20, 0.5);
    wall.node.transform!.position.set(0, 0, 4);
    tools = { ...SCENE_VISIBILITY_OFF, occlusion: true, colors: { levels: LEVELS, occluded: OCCLUDED, occluder: OCCLUDER } };
    frame();
    feature.prepareViews(views(true), null); // loads the occlusion core
    await loadOcclusionCore(256, 128);
    await Promise.resolve();
    frame();
    feature.prepareViews(views(true), null);
    frame();
    drawing = feature.prepareViews(views(true), null);
    const rockOf = (list: readonly AbstractMesh[]) => list.filter((m) => !m.name.includes("wall"));
    expect(rockOf(listOf(drawing, 0))).toEqual([]); // occluded
    expect(rockOf(listOf(drawing, 1)).length).toBe(1); // the game view has no occlusion here
    expect(feature.diagnostics()).toMatchObject({ occlusion: { views: 1, culled: 1 } });
    expect((feature.diagnostics() as { occlusion: { triangles: number } }).occlusion.triangles).toBeGreaterThan(0);
    tools = { ...tools, validator: true };
    frame();
    drawing = feature.prepareViews(views(true), null);
    expect(tints(rockOf(listOf(drawing, 0)))).toEqual([OCCLUDED]);
    expect(tints(rockOf(listOf(drawing, 1)))).toEqual([null]);
    // The occlusion debug view tints the occluders of the run it shows (the scene view's): the wall, in the scene view only.
    const wallOf = (list: readonly AbstractMesh[]) => list.filter((m) => m.name.includes("wall"));
    expect(tints(wallOf(listOf(drawing, 0)))).toEqual([null]);
    tools = { ...tools, validator: false, debug: "occlusion" };
    s.setSceneViewTools({ freeze: false, capture: true });
    frame();
    feature.prepareViews(views(true), null); // captures the run
    frame();
    drawing = feature.prepareViews(views(true), null);
    expect(tints(wallOf(listOf(drawing, 0)))).toEqual([OCCLUDER]);
    expect(tints(wallOf(listOf(drawing, 1)))).toEqual([null]);
  });
});
