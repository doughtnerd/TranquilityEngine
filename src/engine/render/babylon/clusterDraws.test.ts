// ADR 0781 §5, §7, §8: a renderer whose model mesh was built into clusters draws, in a game camera's view, through its
// bin's carrier instead of its classic meshes; the scene view keeps the classic ones, and so does a renderer whose
// material can't draw from a bin. Each carrier draw is armed with the arguments the GPU wrote for its bin in the camera's
// view, never Babylon's own, and Babylon may not release them. On Babylon's NullEngine dressed as WebGPU with a recording
// device (as `gpuParticles.test.ts`), with a model built into clusters by the real import pipeline.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Mat4 } from "../../core/mat4";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Graphics, Material, SceneManager } from "../../index";
import { buildClusterMesh } from "../../models/clusters/index";
import { memoryClusterCache, setClusterHost } from "../../models/meshClusters";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { loadMeshes } from "../../scene/models";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { LODGroup, MeshRenderer } from "../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { makeView } from "../visibility/views";
import type { ViewKind } from "../visibility/types";
import type { FeatureView, ViewDrawing } from "./feature";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs), as `meshes.test.ts`'s. */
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

/** A flat 6 × 6 grid as a glTF mesh on a node moved aside and turned about Y (`scene/modelsNodeSpaceClusters.test.ts`'s). */
function posedGridGltf(): string {
  const n = 6;
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) positions.push(x / n, 0, z / n), normals.push(0, 1, 0);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x;
      indices.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  }
  const p = new Float32Array(positions), nm = new Float32Array(normals), ix = new Uint32Array(indices);
  const bin = new Uint8Array(p.byteLength + nm.byteLength + ix.byteLength);
  bin.set(new Uint8Array(p.buffer), 0);
  bin.set(new Uint8Array(nm.buffer), p.byteLength);
  bin.set(new Uint8Array(ix.buffer), p.byteLength * 2);
  const half = Math.PI / 12;
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Grid", mesh: 0, translation: [6, 0.5, -3], rotation: [0, Math.sin(half), 0, Math.cos(half)] }],
    meshes: [{ name: "GridMesh", primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
    buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}` }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: p.byteLength },
      { buffer: 0, byteOffset: p.byteLength, byteLength: nm.byteLength },
      { buffer: 0, byteOffset: p.byteLength * 2, byteLength: ix.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: p.length / 3, type: "VEC3", min: [0, 0, 0], max: [1, 0, 1] },
      { bufferView: 1, componentType: 5126, count: nm.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: ix.length, type: "SCALAR" },
    ],
  };
  return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(gltf)).toString("base64")}`;
}

const ROCK = "asset:models/rock.obj";
const GRID = "asset:models/grid.gltf";
const GLASS = "asset:materials/glass.material.json";

interface FakeBuffer {
  label: string;
  size: number;
  usage: number;
  destroyed: boolean;
  destroy(): void;
}

/** A device that makes everything asked of it and remembers its buffers; and an encoder that counts compute passes. */
function fakeGpu() {
  const buffers: FakeBuffer[] = [];
  /** Every write through the queue, as floats. */
  const writes: Float32Array[] = [];
  const createBuffer = ({ size, usage, label }: { size: number; usage: number; label?: string }): FakeBuffer => {
    const b: FakeBuffer = { label: label ?? "", size, usage, destroyed: false, destroy: () => void (b.destroyed = true) };
    buffers.push(b);
    return b;
  };
  const made = () => ({});
  /** Each compute step recorded: its pipeline's label, and the buffers of the bind groups set with it. */
  const steps: { label: string; bound: FakeBuffer[] }[] = [];
  let pipeline = "";
  let bound: FakeBuffer[] = [];
  const device = {
    createBuffer,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: made,
    createPipelineLayout: made,
    createComputePipeline: ({ label }: { label?: string }) => ({ label: label ?? "" }),
    createBindGroup: ({ entries }: { entries: { resource: { buffer?: FakeBuffer } }[] }) => ({ buffers: entries.map((e) => e.resource.buffer).filter((b): b is FakeBuffer => !!b) }),
    createCommandEncoder: () => encoder,
    queue: {
      writeBuffer: (_b: unknown, _o: number, data: ArrayBufferLike | ArrayBufferView, from = 0, size?: number) => {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data, from, size);
        if (bytes.byteLength % 4 === 0) writes.push(new Float32Array(bytes.slice().buffer));
      },
      submit: () => {},
    },
    features: { has: (f: string) => f === "indirect-first-instance" },
    limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBufferSize: 256 * 1024 * 1024 },
  };
  let passes = 0;
  const step = () => steps.push({ label: pipeline, bound: [...bound] });
  const pass = {
    setPipeline: (p: { label: string }) => void (pipeline = p.label),
    setBindGroup: (_i: number, g: { buffers?: FakeBuffer[] }) => void (bound = g.buffers ?? []),
    dispatchWorkgroups: step,
    dispatchWorkgroupsIndirect: step,
    end: () => {},
  };
  const encoder = { beginComputePass: () => (passes++, pass), copyBufferToBuffer: () => {}, clearBuffer: () => {}, copyBufferToTexture: () => {}, finish: made };
  /** Whether some write holds `m` in a row. */
  const wrote = (m: ArrayLike<number>) =>
    writes.some((w) => {
      for (let at = 0; at + m.length <= w.length; at++) {
        let i = 0;
        while (i < m.length && Math.abs(w[at + i]! - m[i]!) < 1e-5) i++;
        if (i === m.length) return true;
      }
      return false;
    });
  /** The pipeline labels of the steps recorded since the last call. */
  const recorded = () => steps.splice(0).map((s) => s.label);
  return { device, encoder, buffers, wrote, steps, recorded, passes: () => passes, labelled: (label: string) => buffers.filter((b) => b.label === label) };
}

describe("cluster bins as draws (ADR 0781 §5)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let gpu: ReturnType<typeof fakeGpu>;
  /** What the engine's buffer manager was asked to release, and the storage buffers Babylon was asked to make. */
  let released: object[];
  let storage: string[];

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    setClusterHost({ generate: buildClusterMesh, cache: memoryClusterCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS, clusters: { maxError: 0, attributes: true, minTriangles: 1 } },
        "models/grid.gltf": posedGridGltf(),
        "models/grid.gltf.meta.json": { format: "myco.import@1", lod: null, clusters: { maxError: 0, attributes: true, minTriangles: 1 } },
        "materials/glass.material.json": { format: "myco.material@1", color: "#80c0ff", alphaMode: "blend" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    gpu = fakeGpu();
    released = [];
    storage = [];
    Object.defineProperty(nullEngine, "isWebGPU", { value: true });
    nullEngine.getCaps().supportComputeShaders = true;
    Object.assign(nullEngine, {
      _device: gpu.device,
      _uploadEncoder: gpu.encoder,
      _renderEncoder: gpu.encoder,
      _endCurrentRenderPass: () => {},
      _bufferManager: { releaseBuffer: (b: object) => (released.push(b), true) },
      createStorageBuffer: (size: number, _flags: number, label: string) => (storage.push(label), { underlyingResource: gpu.device.createBuffer({ size, usage: 0x80, label }), capacity: size, references: 1 }),
    });
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); // the culling's shaders "compile"
  });
  afterEach(() => {
    cameras.clear();
    Graphics.quality = Graphics.defaultQuality;
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setClusterHost(null);
    setLodHost(null);
    Assets.clearSources();
  });

  /** A renderer of the rock at z, in a group (the visibility stage runs: levels per view). */
  const rock = (name: string, z: number, material?: string): MeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.5, 0.2, 0.05];
    g.size = 1;
    return GameObject.create(`${name}-mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh: ROCK, ...(material ? { material } : {}) });
  };
  const service = async () => (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
  /** Each view key's camera (a view of the same key next frame is drawn by the same camera). */
  const cameras = new Map<string, FreeCamera>();
  /** A view of `kind` from the origin along +Z, drawn by a camera of its own; tested against depth with `occlusion`. */
  const view = (s: VisibilityService, key: string, kind: ViewKind, o: { occlusion?: boolean; orthographic?: boolean } = {}): FeatureView => {
    const projection = o.orthographic ? "orthographic" : "perspective";
    const visibility = makeView({ key, kind, position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection, fovY: Math.PI / 2, orthoHalfHeight: 4, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: !!o.occlusion });
    let camera = cameras.get(key);
    if (!camera) cameras.set(key, (camera = new FreeCamera(key, Vector3.Zero(), scene)));
    return { camera, visibility, result: s.select(visibility) };
  };
  const frame = () => {
    engine.step(1 / 60);
    feature.sync(engine.world);
  };
  const listOf = (drawing: ViewDrawing | null, i: number): AbstractMesh[] => {
    const out: AbstractMesh[] = [];
    drawing!.meshes(i, out);
    return out;
  };
  const isCarrier = (m: AbstractMesh) => m.name.startsWith("clusters:");
  const ticks = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  /**
   * Frames until views draw clusters: the first applies levels per view, the second makes the cluster scene (its
   * renderers qualify), whose shaders then "compile"; the third draws through clusters.
   */
  const settle = async (views: () => FeatureView[]): Promise<ViewDrawing | null> => {
    frame();
    feature.prepareViews(views(), null);
    frame();
    await ticks();
    feature.prepareViews(views(), null);
    frame();
    return feature.prepareViews(views(), null);
  };

  it("draws a qualifying renderer through its bin's carrier in a game camera's view, and classic in the scene view", async () => {
    rock("a", 3);
    const s = await service();
    let game!: FeatureView, sceneView!: FeatureView;
    const drawing = await settle(() => [(game = view(s, "game", "camera")), (sceneView = view(s, "scene", "sceneView"))]);
    void sceneView;
    const inGame = listOf(drawing, 0), inScene = listOf(drawing, 1);
    expect(inGame.length).toBe(1);
    expect(isCarrier(inGame[0]!)).toBe(true);
    expect(drawing!.owns(inGame[0]!)).toBe(true);
    expect(inScene.length).toBeGreaterThan(0);
    expect(inScene.some(isCarrier)).toBe(false);
    // The carrier's material draws the cluster variant (`clusterVertexPull.ts`), reading Babylon storage buffers.
    const carrier = inGame[0] as Mesh;
    expect(carrier.material?.pluginManager?.getPlugin("MycoClusterPull")).toBeTruthy();
    expect(storage).toEqual(expect.arrayContaining(["cluster visible"]));
    expect(carrier.isEnabled()).toBe(true);
    // The frame's culling was recorded into the upload encoder.
    expect(gpu.passes()).toBeGreaterThan(0);
    void game;
  });

  it("keeps a renderer classic when its material can't draw from a bin (blended)", async () => {
    rock("a", 3, GLASS);
    const s = await service();
    const drawing = await settle(() => [view(s, "game", "camera")]);
    const inGame = listOf(drawing, 0);
    expect(inGame.length).toBeGreaterThan(0);
    expect(inGame.some(isCarrier)).toBe(false);
  });

  it("arms each carrier draw with the GPU's arguments for the camera's view, which Babylon may not write or release", async () => {
    rock("a", 3);
    const s = await service();
    let game!: FeatureView, sceneView!: FeatureView;
    const drawing = await settle(() => [(game = view(s, "game", "camera")), (sceneView = view(s, "scene", "sceneView"))]);
    const carrier = listOf(drawing, 0)[0] as Mesh;
    const [args] = gpu.labelled("cluster args");
    const [none] = gpu.labelled("cluster no draw");
    const babylons = { label: "IndirectDrawBuffer" };
    const context = { indirectDrawBuffer: babylons as object, indirectDrawOffset: 0, _indirectDrawData: new Uint32Array(5), _enableIndirectDrawInCompatMode: false, fastBundle: {} as object | undefined };
    (nullEngine as unknown as { _currentDrawContext: typeof context })._currentDrawContext = context;

    scene.activeCamera = game.camera;
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    expect(context.indirectDrawBuffer).toBe(args);
    expect(context.indirectDrawOffset % 16).toBe(0);
    expect(context._indirectDrawData).toBeUndefined(); // `setIndirectData` writes nothing over them
    expect(context._enableIndirectDrawInCompatMode).toBe(true);
    expect(context.fastBundle).toBeUndefined(); // the kept bundle drew something else
    expect(released).toEqual([babylons]); // Babylon's own buffer goes; its arguments were the CPU's

    // A draw context letting go of the scene's arguments (a disposed draw cache) doesn't release them.
    const manager = (nullEngine as unknown as { _bufferManager: { releaseBuffer(b: object): boolean } })._bufferManager;
    expect(manager.releaseBuffer(args!)).toBe(false);
    expect(released).toEqual([babylons]);

    // The same view again: the kept bundle stays.
    context.fastBundle = {};
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    expect(context.fastBundle).toBeDefined();

    // A camera without a cluster view (the scene view's) draws none of its instances.
    scene.activeCamera = sceneView.camera;
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    expect(context.indirectDrawBuffer).toBe(none);
    expect(context.indirectDrawOffset).toBe(0);
    expect(manager.releaseBuffer(none!)).toBe(false);
  });

  it("draws a node-space part from its model-space cluster mesh, through the inverse of the node's pose", async () => {
    const part = `${GRID}#Grid`;
    const [twin] = await loadMeshes(`${part}#model`);
    const r = rock("g", 3);
    r.mesh = part;
    const s = await service();
    const drawing = await settle(() => [view(s, "game", "camera")]);
    expect(listOf(drawing, 0).map(isCarrier)).toEqual([true]);
    // Its instance's matrix: the renderer's (a move to z = 3) times the pose's inverse, as the culling got it.
    const pose = new Float32Array(16), world = new Float32Array(16), expected = new Float32Array(16);
    Mat4.compose(pose, 0, [...twin!.pose!.position], 0, [...twin!.pose!.rotation], 0, [...twin!.pose!.scale], 0);
    Mat4.invert(pose, 0, pose, 0);
    Mat4.compose(world, 0, [0, 0, 3], 0, [0, 0, 0, 1], 0, [1, 1, 1], 0);
    Mat4.multiply(expected, 0, world, 0, pose, 0);
    expect(gpu.wrote(expected)).toBe(true);
    expect(gpu.wrote(world)).toBe(false); // not the renderer's matrix alone: the pose would show twice
  });

  it("switches carriers off while no view draws clusters", async () => {
    rock("a", 3);
    const s = await service();
    const drawing = await settle(() => [view(s, "game", "camera")]);
    const carrier = listOf(drawing, 0)[0]!;
    expect(isCarrier(carrier)).toBe(true);
    expect(carrier.isEnabled()).toBe(true);
    frame();
    const scenes = feature.prepareViews([view(s, "scene", "sceneView")], null);
    expect(listOf(scenes, 0).some(isCarrier)).toBe(false);
    expect(carrier.isEnabled()).toBe(false);
  });
});
