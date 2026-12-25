// Task B10: the Babylon editor viewport's picking behind the render core's switch. With a core host for the scene
// (`CorePickingContext.core`, a switch of `Graphics.renderCore` on), a node whose drawable rows have kept geometry is
// measured by the core's live ray query against the rows as written this frame; without one, or for a node the core
// answers on a box only, picking is the TypeScript picker's, as before. NullEngine, real Babylon meshes, a real core.
//
// Task C8b: with `extraction` alone, the mesh feature's feed hands the core the positions of every mesh kept for
// picking (where the editor picks, `keepMeshesForPicking`), so a mesh behind another's box is answered on triangles; in a
// game nothing is kept. And a host kept idle with every switch off answers no pick (wave 4's review): a game renderer's
// editor context, its engine one that shares its device with the core.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { UtilityLayerRenderer } from "@babylonjs/core/Rendering/utilityLayerRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, Material, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { loadMeshes } from "../scene/models";
import { coreFeedsOf, keepMeshesForPicking } from "../render/babylon/coreFeeds";
import type { BabylonEditorContext, EditorDrawn } from "../render/babylon/editorContext";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { BabylonMeshes } from "../render/babylon/meshes";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import { PICK_ORDER } from "../render/babylon/feature";
import { BabylonEditorViewport, type CorePickingContext } from "../render/babylon/editorViewport";
import { DRAWABLE_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, MESH_VERTEX_LAYOUT_POSITION } from "../render/core/abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../render/core/CoreHost";
import { HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../render/core/MeshWriter";

// The idle host's case: a game renderer from the engine factory, its engine a NullEngine that shares its device with the
// render core (as one made with `Graphics.renderCore.cascades` on), so its host is kept, idle, while every switch is off.
const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  const { bindSharedDevice } = await import("../render/babylon/sharedDevice");
  return {
    createEngine: async () => {
      const made = engines[engines.push(new NullEngine()) - 1]!;
      bindSharedDevice(made, { state: "ready", grant: null, generation: 1, failures: 0, provide: async () => Promise.reject(new Error("unused")), attachCore: async () => 0, onStateChange: () => () => {}, addRestoreStep: () => () => {}, onFailure: () => () => {}, dispose() {} });
      return made;
    },
  };
});
// NullEngine can't decode the studio room's HDR: a room that never gets ready.
vi.mock("../render/babylon/studioCube", () => ({ createStudioTexture: () => ({ isReady: () => false, dispose() {} }) }));

const capacities: FrameCapacities = { drawables: 8, batches: 0, meshes: 2, submeshes: 2, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
let frameNumber = 0;
function settings(): FrameInputs {
  frameNumber++;
  return { frame: frameNumber, dt: 1 / 60, time: frameNumber / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}
const at = (x: number, y: number, z: number): Float32Array => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);

/** A cube from -1 to 1 (Babylon's box of size 2): its corners and twelve triangles. */
function cube(): { positions: Float32Array; indices: Uint32Array } {
  const p: number[] = [];
  for (let i = 0; i < 8; i++) p.push(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1);
  const idx: number[] = [];
  for (const q of [[0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1], [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5]]) idx.push(q[0]!, q[1]!, q[2]!, q[0]!, q[2]!, q[3]!);
  return { positions: Float32Array.from(p), indices: Uint32Array.from(idx) };
}

describe("editor picking through the render core (task B10)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let layer: UtilityLayerRenderer;
  let drawn: EditorDrawn[];
  let cameras: Camera[];
  let host: CoreHost | null;
  let viewport: BabylonEditorViewport;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true, project: { display: { width: 800, height: 600 } } });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    layer = new UtilityLayerRenderer(scene);
    drawn = [];
    cameras = [];
    host = null;
    const ctx = {
      scene,
      overlay: layer,
      editor: true,
      settings: World.require().settings,
      canvasSize: () => ({ width: 800, height: 600 }),
      world: () => World.require(),
      viewCameras: () => cameras,
      babylonCamera: () => null,
      drawn: () => drawn,
      core: () => host,
    } as unknown as BabylonEditorContext & CorePickingContext;
    viewport = new BabylonEditorViewport(ctx);
    const node = GameObject.create("cam"); // looking along +Z (ADR 0164)
    node.transform!.position.set(0, 0, -10);
    cameras.push(node.addBehavior(Camera, { projection: "orthographic", orthographicSize: 5 }));
  });

  afterEach(() => {
    host?.dispose();
    viewport.dispose();
    layer.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const box = (name: string, z: number) => {
    const node = GameObject.create(name);
    const mesh = MeshBuilder.CreateBox(name, { size: 2 }, scene);
    mesh.freezeWorldMatrix(Matrix.Translation(0, 0, z));
    drawn.push({ component: { node } as never, shape: { kind: "meshes", meshes: [mesh as Mesh] }, order: PICK_ORDER.depthTested });
    return node;
  };

  /** A core with a cube mesh row (`kept`: with its CPU copy) and one drawable for each of `rows` (owner, z), planned, the next frame open. */
  async function core(kept: boolean, rows: [GameObject, number][]): Promise<CoreHost> {
    const h = await CoreHost.create([]);
    host = h;
    expect(h.beginFrame(capacities, settings())).toBe(true);
    const mesh = h.alloc(MESH.id);
    const { positions, indices } = cube();
    h.meshes.writeMesh(mesh, MESH_FLAGS.LIVE | (kept ? MESH_FLAGS.HAS_CPU_COPY : 0), MESH_VERTEX_LAYOUT_POSITION, MESH_INDEX_FORMAT_U32, 8, 36, [-1, -1, -1, 1, 1, 1], 0, 0);
    const where = h.meshAlloc(mesh, positions.byteLength, indices.byteLength, MESH_VERTEX_LAYOUT_POSITION);
    expect(where).not.toBe(0);
    new Float32Array(h.buffer(), where, 24).set(positions);
    new Uint32Array(h.buffer(), where + positions.byteLength, 36).set(indices);
    h.meshCommit(mesh);
    for (const [node, z] of rows) {
      const d = h.drawables.create(node.entity);
      h.drawables.setFlags(d, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 1, NO_VIS_SLOT, 1, 0, 0);
      h.drawables.setLevels(d, new Uint32Array(8), new Uint32Array(8), mesh & HANDLE_INDEX_MASK);
      h.drawables.setTransform(d, node.entity, at(0, 0, z));
    }
    h.plan();
    expect(h.beginFrame(capacities, settings())).toBe(true);
    return h;
  }

  it("without a core, picking is the TypeScript picker's: nearest first", () => {
    const near = box("near", -2), far = box("far", 2);
    expect(viewport.pick(400, 300)).toEqual([near, far]);
  });

  it("with a core keeping the geometry, the core's rows measure the nodes, as written this frame", async () => {
    const near = box("near", -2), far = box("far", 2);
    // the core's rows have the two swapped: what the core holds is what it answers
    const h = await core(true, [[near, 6], [far, -6]]);
    expect(viewport.pick(400, 300)).toEqual([far, near]);
    h.plan();
  });

  it("a node whose meshes are hidden is not picked, though the core still holds its row", async () => {
    const near = box("near", -2), far = box("far", 2);
    const h = await core(true, [[near, -2], [far, 2]]);
    expect(viewport.pick(400, 300)).toEqual([near, far]);
    // hidden in the scene (the editor's own hiding, a layer): the core's row is as it was
    scene.getMeshByName("near")!.isVisible = false;
    expect(viewport.pick(400, 300)).toEqual([far]);
    h.plan();
  });

  it("a node the core answers on a box only (no CPU copy) is the TypeScript picker's", async () => {
    const near = box("near", -2), far = box("far", 2);
    const h = await core(false, [[near, 6], [far, -6]]);
    expect(viewport.pick(400, 300)).toEqual([near, far]);
    h.plan();
  });
});

/**
 * A sphere (radius 0.5) whose box the pick ray crosses and whose triangles it misses, and a small cube behind it on the
 * ray, as the World places them: the core's rows. The Babylon meshes the TypeScript picker measures (the editor's drawn
 * list) are elsewhere on purpose, the sphere's in front of the cube's, so the order says who measured: the core on
 * triangles gives [cube, sphere] (it misses the sphere, which the TypeScript picker then measures); the core on boxes, or
 * no core, gives [sphere, cube].
 */
describe("editor picking on the triangles of meshes kept for picking (task C8b)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let layer: UtilityLayerRenderer;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost | null;
  let viewport: BabylonEditorViewport;
  let sphere: GameObject;
  let cube: GameObject;
  let frames = 0;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true, project: { display: { width: 800, height: 600 } } });
    await SceneManager.load("s.json");
    await loadMeshes("builtin:sphere");
    await loadMeshes("builtin:cube");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    layer = new UtilityLayerRenderer(scene);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    host = null;
    frames = 0;
    const cameras: Camera[] = [];
    const drawn: EditorDrawn[] = [];
    viewport = new BabylonEditorViewport({
      scene,
      overlay: layer,
      editor: true,
      settings: World.require().settings,
      canvasSize: () => ({ width: 800, height: 600 }),
      world: () => World.require(),
      viewCameras: () => cameras,
      babylonCamera: () => null,
      drawn: () => drawn,
      core: () => host,
    } as unknown as BabylonEditorContext & CorePickingContext);
    const eye = GameObject.create("cam"); // at z = -10, looking along +Z (ADR 0164)
    eye.transform!.position.set(0, 0, -10);
    cameras.push(eye.addBehavior(Camera, { projection: "orthographic", orthographicSize: 5 }));
    sphere = GameObject.create("sphere");
    sphere.transform!.position.set(-0.45, -0.45, 0); // the ray (x = y = 0) is in its box, 0.64 from its centre
    sphere.addComponent(MeshRenderer, { mesh: "builtin:sphere" });
    cube = GameObject.create("cube");
    cube.transform!.position.set(0, 0, 2);
    cube.transform!.scale.set(0.2, 0.2, 0.2);
    cube.addComponent(MeshRenderer, { mesh: "builtin:cube" });
    const stand = (node: GameObject, z: number) => {
      const mesh = MeshBuilder.CreateBox(`${node.name}-drawn`, { size: 2 }, scene);
      mesh.freezeWorldMatrix(Matrix.Translation(0, 0, z));
      drawn.push({ component: { node } as never, shape: { kind: "meshes", meshes: [mesh as Mesh] }, order: PICK_ORDER.depthTested });
    };
    stand(sphere, 5);
    stand(cube, 8);
  });

  afterEach(() => {
    host?.dispose();
    Graphics.renderCore.extraction = false;
    Material._resetShared();
    viewport.dispose();
    feature.dispose();
    lib.dispose();
    layer.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  /** A core host for the scene's feeds, and `n` frames as the renderer runs them: the World stepped and synced, the core's frame. */
  async function run(n: number): Promise<void> {
    host ??= await CoreHost.create(coreFeedsOf(scene));
    for (let i = 0; i < n; i++) {
      engine.step(1 / 60);
      feature.sync(engine.world);
      frames++;
      host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] });
    }
  }

  it("with extraction alone where the editor picks, the core answers on triangles: the cube behind the sphere's box", async () => {
    Graphics.renderCore.extraction = true;
    keepMeshesForPicking(scene);
    await run(3);
    expect(viewport.pick(400, 300)).toEqual([cube, sphere]);
  });

  it("the editor's picking that starts after the meshes have rows has them handed over then", async () => {
    Graphics.renderCore.extraction = true;
    await run(3);
    expect(viewport.pick(400, 300)).toEqual([sphere, cube]);
    keepMeshesForPicking(scene);
    await run(1);
    expect(viewport.pick(400, 300)).toEqual([cube, sphere]);
  });

  it("in a game no mesh is kept: the core answers on boxes, and the TypeScript picker measures", async () => {
    Graphics.renderCore.extraction = true;
    await run(3);
    expect(viewport.pick(400, 300)).toEqual([sphere, cube]);
  });

  it("with extraction off nothing is handed over, the editor's picking or not", async () => {
    keepMeshesForPicking(scene);
    await run(3);
    expect(viewport.pick(400, 300)).toEqual([sphere, cube]);
  });
});

describe("an idle host answers no pick (wave 4's review, task C8b)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer | null = null;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true, project: { display: { width: 800, height: 600 } } });
    await SceneManager.load("s.json");
  });

  afterEach(() => {
    Graphics.renderCore.extraction = false;
    renderer?.dispose();
    renderer = null;
    Material._resetShared();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
  });

  const frame = (r: BabylonRenderer) => {
    engine.step(1 / 60);
    r.sync(World.require());
    r.render(World.require());
  };

  it("a host kept with every switch off, holding its last frame's rows, is not asked: a mesh changed since is picked as it is", async () => {
    Graphics.renderCore.extraction = true;
    const r = (renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings));
    r.setPixelGrid(() => ({ width: 800, height: 600, pixelRatio: 1 }));
    const viewport = (await r.loadEditorTools())!;
    keepMeshesForPicking(r.scene); // the renderer's, once its editor context is in use
    await loadMeshes("builtin:sphere");
    const eye = GameObject.create("cam"); // at z = -10, looking along +Z (ADR 0164)
    eye.transform!.position.set(0, 0, -10);
    eye.addBehavior(Camera, { projection: "orthographic", orthographicSize: 5 });
    // Two unit cubes on the ray (x = y = 0), 0.45 inside their corner.
    const cubeAt = (name: string, z: number) => {
      const node = GameObject.create(name);
      node.transform!.position.set(-0.45, -0.45, z);
      return [node, node.addComponent(MeshRenderer, { mesh: "builtin:cube" })] as const;
    };
    const [near, nearRenderer] = cubeAt("near", -2), [far] = cubeAt("far", 2);
    for (let i = 0; i < 3; i++) frame(r);
    expect(viewport.pick(400, 300)).toEqual([near, far]);

    // Every switch off: the host is kept (the engine shares its device) and runs no frame, so a renderer's change waits
    // for a frame that never comes: its row still names the cube. The near node now draws a sphere (radius 0.5), which
    // the ray misses (0.64 from its centre).
    Graphics.renderCore.extraction = false;
    nearRenderer.mesh = "builtin:sphere";
    for (let i = 0; i < 2; i++) frame(r);
    expect(viewport.pick(400, 300)).toEqual([far]);
  });
});
