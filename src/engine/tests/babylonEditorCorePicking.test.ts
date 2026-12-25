// Task B10: the Babylon editor viewport's picking behind the render core's switch. With a core host for the scene
// (`CorePickingContext.core`, a switch of `Graphics.renderCore` on), a node whose drawable rows have kept geometry is
// measured by the core's live ray query against the rows as written this frame; without one, or for a node the core
// answers on a box only, picking is the TypeScript picker's, as before. NullEngine, real Babylon meshes, a real core.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { UtilityLayerRenderer } from "@babylonjs/core/Rendering/utilityLayerRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, SceneManager } from "../index";
import type { BabylonEditorContext, EditorDrawn } from "../render/babylon/editorContext";
import { PICK_ORDER } from "../render/babylon/feature";
import { BabylonEditorViewport, type CorePickingContext } from "../render/babylon/editorViewport";
import { DRAWABLE_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, MESH_VERTEX_LAYOUT_POSITION } from "../render/core/abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../render/core/CoreHost";
import { HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../render/core/MeshWriter";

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
