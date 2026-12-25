// ADR 0779 §5: the order a camera's render pass draws in. Opaque and cutout draws by priority, then Babylon's grouping
// by material; blended draws by band (2D order, decals), priority (a material's, or a particle mesh's render order),
// then back to front by distance minus the mesh's sorting offset (`MeshRenderer.sortingOffset`).
//
// A frame graph can't build on a NullEngine (no render targets), so, as `hairPrepass.test.ts`, these drive the render
// pass's object renderer as the frame graph's render context does, and record the meshes in the order they draw.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphCullObjectsTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/cullObjectsTask.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../index";
import { addViewTargets } from "../render/babylon/geometryPasses";
import { layeredQuadMaterial, placeInLayer, placeParticles } from "../render/babylon/layeredQuads";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { BabylonMeshes } from "../render/babylon/meshes";
import { stampSurface } from "../render/babylon/queues";
import { addScenePasses } from "../render/babylon/scenePasses";
import { MeshRenderer } from "../render/components";
import { planCameraPasses } from "../render/passPlan";
import { OPAQUE_SURFACE, type Surface } from "../render/renderQueue";
import { meshesOfIds } from "../render/babylon/featureIds.testSupport";

/** A NullEngine scene with a camera at the origin looking down +z, and camera 0's render pass over every mesh. */
function setup() {
  const engine = new NullEngine();
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // the object renderer's constructor uses it; NullEngine lacks it
  const scene = new Scene(engine);
  const camera = new FreeCamera("view", Vector3.Zero(), scene);
  camera.setTarget(new Vector3(0, 0, 1));
  const graph = new FrameGraph(scene, false);
  const cull = new FrameGraphCullObjectsTask("cull", graph, scene);
  const objects = cull.outputObjectList; // what the cull leaves: every mesh (its pass can't run here)
  objects.particleSystems = [];
  const plan = planCameraPasses(null);
  const { clear } = addViewTargets(graph, { index: 0, size: { width: 4, height: 4 }, plan, samples: 1, depth: true, overdraw: false });
  const passes = addScenePasses(graph, scene, { index: 0, camera, clear, depth: clear.outputDepthTexture, cull, shadowGenerators: [], reads: [], beforeDraw: () => {}, splitTransparent: null, diffuse: null, prepass: null });
  const drawn: AbstractMesh[] = [];
  const watched = new Set<AbstractMesh>();
  /** Record `mesh`'s draws. */
  const watch = (mesh: Mesh): void => {
    if (watched.has(mesh)) return;
    watched.add(mesh);
    mesh.onBeforeDrawObservable.add(() => drawn.push(mesh));
  };
  /** Runs `renderer` as the frame graph's render context does. */
  const run = (renderer: ObjectRenderer): void => {
    objects.meshes = scene.meshes;
    renderer.renderList = objects.meshes;
    renderer.activeCamera = camera; // what the task sets before its pass runs
    for (const m of scene.meshes) m.computeWorldMatrix(true); // as the scene's frame does before any pass draws
    scene.incrementRenderId();
    scene.resetCachedMaterial();
    renderer.prepareRenderList();
    renderer.initRender(4, 4);
    renderer.render();
    renderer.finishRender();
  };
  /** The meshes one frame of the render pass draws, in order, once `expected` of them draw (shaders compile asynchronously). */
  const frame = async (expected: number): Promise<AbstractMesh[]> => {
    for (let tries = 0; tries < 200; tries++) {
      drawn.length = 0;
      engine.beginFrame();
      run(passes.render.objectRenderer);
      engine.endFrame();
      if (drawn.length >= expected) return [...drawn];
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`the frame never drew ${expected} meshes: ${drawn.map((m) => m.name).join(", ")}`);
  };
  const dispose = () => {
    graph.dispose();
    scene.dispose();
    engine.dispose();
  };
  return { engine, scene, watch, frame, dispose };
}

type Setup = ReturnType<typeof setup>;

/** A 1 m plane `z` metres in front of the camera, drawn with `material`. */
function plane(s: Setup, name: string, z: number, material: BabylonMaterial): Mesh {
  const m = CreatePlane(name, { size: 1 }, s.scene);
  m.position.z = z;
  m.material = material;
  s.watch(m);
  return m;
}

/** A particle mesh (the 2D quad material, as a particle output's without a material asset) at its emitter's `renderOrder`. */
function particles(s: Setup, name: string, z: number, renderOrder: number): Mesh {
  const m = plane(s, name, z, layeredQuadMaterial(name, s.scene, null));
  placeParticles(m, renderOrder);
  return m;
}

const names = (meshes: readonly AbstractMesh[]): string[] => meshes.map((m) => m.name);
const surface = (kind: Surface["kind"], priority: number): Surface => ({ ...OPAQUE_SURFACE, kind, priority });

describe("the render queues' sort (ADR 0779 §5)", () => {
  let s: Setup;
  beforeEach(() => {
    s = setup();
  });
  afterEach(() => s.dispose());

  it("draws particle meshes by render order, positive orders included, then back to front", async () => {
    // Audit finding #2: every positive order shared one alphaIndex (+Infinity), so these sorted by distance alone.
    particles(s, "near-2", 2, 2);
    particles(s, "far-1", 20, 1);
    particles(s, "mid-1", 10, 1);
    particles(s, "far-3", 30, 3);
    expect(names(await s.frame(4))).toEqual(["far-1", "mid-1", "near-2", "far-3"]);
  });

  it("draws negative and zero render orders before positive ones, after every 2D draw", async () => {
    particles(s, "zero", 5, 0);
    particles(s, "negative", 3, -4);
    particles(s, "positive", 30, 1);
    const sprite = plane(s, "sprite", 1, layeredQuadMaterial("sprite", s.scene, null));
    placeInLayer(sprite, 7); // a 2D draw order: the 2D band stays ahead of 3D (ADR 0657)
    expect(names(await s.frame(4))).toEqual(["sprite", "negative", "zero", "positive"]);
  });

  it("rounds and clamps render orders to priorities, a non-finite one to 0", async () => {
    particles(s, "huge", 2, 1e9); // 127
    particles(s, "top", 40, 127);
    particles(s, "infinite", 50, Number.POSITIVE_INFINITY); // 0
    particles(s, "half", 60, 0.4); // 0
    expect(names(await s.frame(4))).toEqual(["half", "infinite", "top", "huge"]);
  });

  it("sorts transparent draws by their material's priority before distance", async () => {
    const high = new PBRMaterial("high", s.scene);
    high.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    stampSurface(high, surface("transparent", 5));
    const plain = new PBRMaterial("plain", s.scene);
    plain.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    plane(s, "near-high", 2, high);
    plane(s, "far-plain", 20, plain);
    plane(s, "mid-plain", 10, plain);
    expect(names(await s.frame(3))).toEqual(["far-plain", "mid-plain", "near-high"]);
  });

  it("sorts opaque draws by priority, then by material", async () => {
    // Babylon groups opaque draws by material id: `first`'s draws would go first.
    const first = new PBRMaterial("first", s.scene);
    stampSurface(first, surface("opaque", 2));
    const second = new PBRMaterial("second", s.scene);
    const third = new PBRMaterial("third", s.scene);
    stampSurface(third, surface("opaque", -1));
    plane(s, "a", 2, first);
    plane(s, "b", 3, second);
    plane(s, "c", 4, third);
    expect(names(await s.frame(3))).toEqual(["c", "b", "a"]);
  });

  it("keeps Babylon's order where nothing has a priority or an offset", async () => {
    const opaqueA = new PBRMaterial("opaqueA", s.scene);
    const opaqueB = new PBRMaterial("opaqueB", s.scene);
    const glass = new PBRMaterial("glass", s.scene);
    glass.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    plane(s, "near-glass", 2, glass);
    plane(s, "b", 3, opaqueB);
    plane(s, "far-glass", 9, glass);
    plane(s, "a", 4, opaqueA);
    // Opaque by material id, then transparent back to front.
    expect(names(await s.frame(4))).toEqual(["a", "b", "far-glass", "near-glass"]);
  });
});

describe("MeshRenderer.sortingOffset (ADR 0779 §5)", () => {
  const GLASS = "asset:materials/glass.material.json";
  let s: Setup;
  let materials: BabylonMaterialLibrary;
  let meshes: BabylonMeshes;
  let world: World;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "materials/glass.material.json": { format: "myco.material@1", color: "#ff0000", alphaMode: "blend" },
      }),
    );
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    s = setup();
    materials = new BabylonMaterialLibrary(s.scene, { editorPicking: () => false });
    meshes = new BabylonMeshes({ scene: s.scene, materials, probes: { any: false, version: 0, lookup: () => null } });
  });
  afterEach(() => {
    Material._resetShared();
    meshes.dispose();
    materials.dispose();
    s.dispose();
  });

  const pane = (name: string, z: number, sortingOffset = 0): MeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    return node.addBehavior(MeshRenderer, { mesh: "builtin:quad", material: GLASS, sortingOffset });
  };
  /** The Babylon mesh that draws a renderer's instance (its batch's source), watched; and its name. */
  const drawnBy = (r: MeshRenderer): Mesh => {
    const shape = [...meshes.drawn()].find((d) => d.component === r)?.shape;
    const own = shape?.kind === "meshes" ? meshesOfIds(shape.drawables)[0] : undefined;
    expect(own).toBeDefined();
    const source = own!.isAnInstance ? (own as InstancedMesh).sourceMesh : (own as Mesh);
    s.watch(source);
    return source;
  };

  it("defaults to 0", () => {
    expect(new MeshRenderer().sortingOffset).toBe(0);
  });

  it("draws a transparent renderer as if nearer by its offset, in a batch of its own", async () => {
    const far = pane("far", 10);
    const near = pane("near", 4);
    meshes.sync(world);
    expect(drawnBy(far)).toBe(drawnBy(near)); // one batch: one draw, as before
    far.sortingOffset = 8; // 10 m − 8 m: nearer than the 4 m pane
    meshes.sync(world);
    const farMesh = drawnBy(far);
    const nearMesh = drawnBy(near);
    expect(farMesh).not.toBe(nearMesh);
    expect(await s.frame(2)).toEqual([nearMesh, farMesh]);
    far.sortingOffset = -2; // as if farther still
    meshes.sync(world);
    const fartherMesh = drawnBy(far);
    expect(await s.frame(2)).toEqual([fartherMesh, nearMesh]);
    far.sortingOffset = 0; // back in one batch
    meshes.sync(world);
    expect(drawnBy(far)).toBe(drawnBy(near));
  });
});
