// ADR 0781 §5, §7, §8: a renderer whose model mesh was built into clusters draws, in a game camera's view, through its
// bin's carrier instead of its classic meshes; the scene view keeps the classic ones, and so does a renderer whose
// material can't draw from a bin. Each carrier draw is armed with the arguments the GPU wrote for its bin in the camera's
// view, never Babylon's own, and Babylon may not release them. On Babylon's NullEngine dressed as WebGPU with a recording
// device (as `gpuParticles.test.ts`), with a model built into clusters by the real import pipeline.
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import { Observable } from "@babylonjs/core/Misc/observable.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { RenderingGroupInfo } from "@babylonjs/core/Rendering/renderingManager.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
import { VISIBILITY_SERVICE_ID, visibilityService, type VisibilityService } from "../visibility/service";
import { makeView } from "../visibility/views";
import type { ViewKind } from "../visibility/types";
import type { FeatureView, ViewDrawing } from "./feature";
import { addClusterLatePass, clusterCapture, ClusterDraws, clusterViewDepthDrawn } from "./clusterDraws";
import { viewDepthDrawn } from "./gpuDraws";
import { NO_BIN } from "../clusters/index";
import { INSTANCE, VIEW, VIEW_FLAGS } from "../clusters/layout";
import { renderSpace } from "../renderOrigin";
import { CASCADE_SETTLE_FRAMES } from "../lights/cachedCascade";
import { clusterShadowsOf } from "./clusterShadows";
import { cascadeCasterList } from "./shadowCulling";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import { meshesInto, viewFor } from "./featureIds.testSupport";
import { drawableOf, meshCascadesOf } from "./drawableIds";

/** The memory budgets the cluster scene is made with and given (ADR 0781 §6), through its own interface. */
const budgets = vi.hoisted(() => [] as (number | undefined)[]);
vi.mock("../clusters/index", async (importOriginal) => {
  const real = await importOriginal<typeof import("../clusters/index")>();
  return {
    ...real,
    createClusterScene: (...args: Parameters<typeof real.createClusterScene>) => {
      budgets.push(args[2].budgetBytes);
      const scene = real.createClusterScene(...args);
      const set = scene.setMemoryBudget.bind(scene);
      scene.setMemoryBudget = (bytes) => {
        budgets.push(bytes);
        set(bytes);
      };
      return scene;
    },
  };
});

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
  /** What each buffer was last written from its start, as words. */
  const contents = new Map<unknown, Uint32Array>();
  /** Each buffer's bytes as the queue's writes and the encoder's copies left them. */
  const mirrors = new Map<unknown, Uint8Array>();
  const mirror = (b: unknown, size: number): Uint8Array => {
    let m = mirrors.get(b);
    if (!m || m.length < size) {
      const grown = new Uint8Array(Math.max(size, 64));
      if (m) grown.set(m);
      mirrors.set(b, (m = grown));
    }
    return m;
  };
  const createBuffer = ({ size, usage, label }: { size: number; usage: number; label?: string }): FakeBuffer => {
    const b: FakeBuffer = { label: label ?? "", size, usage, destroyed: false, destroy: () => void (b.destroyed = true) };
    buffers.push(b);
    return b;
  };
  const made = () => ({});
  /** Each compute step recorded: its pipeline's label, and the buffers of the bind groups set with it. */
  const steps: { label: string; bound: FakeBuffer[] }[] = [];
  let pipeline = "";
  const bound: FakeBuffer[][] = [];
  const device = {
    createBuffer,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: made,
    createPipelineLayout: made,
    createComputePipeline: ({ label }: { label?: string }) => ({ label: label ?? "" }),
    createBindGroup: ({ entries }: { entries: { resource: { buffer?: FakeBuffer } }[] }) => ({ buffers: entries.map((e) => e.resource.buffer).filter((b): b is FakeBuffer => !!b) }),
    createCommandEncoder: () => encoder,
    queue: {
      writeBuffer: (b: unknown, offset: number, data: ArrayBufferLike | ArrayBufferView, from = 0, size?: number) => {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data, from, size);
        if (bytes.byteLength % 4 === 0) writes.push(new Float32Array(bytes.slice().buffer));
        if (offset === 0 && bytes.byteLength % 4 === 0) contents.set(b, new Uint32Array(bytes.slice().buffer));
        mirror(b, offset + bytes.byteLength).set(bytes, offset);
      },
      submit: () => {},
    },
    features: { has: (f: string) => f === "indirect-first-instance" },
    limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBufferSize: 256 * 1024 * 1024 },
  };
  let passes = 0;
  const step = () => steps.push({ label: pipeline, bound: bound.flat() });
  const pass = {
    setPipeline: (p: { label: string }) => void (pipeline = p.label),
    setBindGroup: (i: number, g: { buffers?: FakeBuffer[] }) => void (bound[i] = g.buffers ?? []),
    dispatchWorkgroups: step,
    dispatchWorkgroupsIndirect: step,
    end: () => void (bound.length = 0),
  };
  const copyBufferToBuffer = (src: unknown, from: number, dst: unknown, to: number, n: number) => void mirror(dst, to + n).set(mirror(src, from + n).subarray(from, from + n), to);
  const encoder = { beginComputePass: () => (passes++, pass), copyBufferToBuffer, clearBuffer: () => {}, copyBufferToTexture: () => {}, finish: made };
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
  /** The words last written to the start of `b`, or null. */
  const words = (b: FakeBuffer) => (contents.has(b) ? [...contents.get(b)!] : null);
  /** `b`'s first `count` words as written and copied into it so far. */
  const held = (b: FakeBuffer, count: number) => [...new Uint32Array(mirror(b, count * 4).slice(0, count * 4).buffer)];
  return { device, encoder, buffers, wrote, words, held, steps, recorded, passes: () => passes, labelled: (label: string) => buffers.filter((b) => b.label === label) };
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
      flushFramebuffer: () => {},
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
  const view = (s: VisibilityService, key: string, kind: ViewKind, o: { occlusion?: boolean; orthographic?: boolean; position?: [number, number, number] } = {}): FeatureView => {
    const projection = o.orthographic ? "orthographic" : "perspective";
    const visibility = makeView({ key, kind, position: o.position ?? [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection, fovY: Math.PI / 2, orthoHalfHeight: 4, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: !!o.occlusion });
    let camera = cameras.get(key);
    if (!camera) cameras.set(key, (camera = new FreeCamera(key, Vector3.Zero(), scene)));
    return { view: viewFor(camera), camera, visibility, result: s.select(visibility) };
  };
  const frame = () => {
    engine.step(1 / 60);
    feature.sync(engine.world);
  };
  const listOf = (drawing: ViewDrawing | null, i: number): AbstractMesh[] => {
    const out: AbstractMesh[] = [];
    drawing!.meshes(i, meshesInto(out));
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
    expect(drawing!.owns(drawableOf(inGame[0]!))).toBe(true);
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

  it("draws clusters in a render texture's view and a probe capture's (ADR 0781 wave 5); previews stay classic", async () => {
    rock("a", 3);
    const s = await service();
    const capture = (): FeatureView => ({ ...view(s, "probe:1", "probe"), view: null, camera: null });
    const drawing = await settle(() => [view(s, "game", "camera"), view(s, "mirror", "texture"), capture(), view(s, "thumb", "preview")]);
    expect([0, 1, 2, 3].map((i) => listOf(drawing, i).some(isCarrier))).toEqual([true, true, true, false]);
  });

  it("arms a probe capture's carrier draws with its own view while it draws, then the camera's again", async () => {
    rock("a", 3);
    const s = await service();
    const capture = (): FeatureView => ({ ...view(s, "probe:1", "probe"), view: null, camera: null });
    let game!: FeatureView;
    const drawing = await settle(() => [(game = view(s, "game", "camera")), capture()]);
    const carrier = listOf(drawing, 1).find(isCarrier) as Mesh;
    const context = { indirectDrawBuffer: {} as object, indirectDrawOffset: 0, _indirectDrawData: new Uint32Array(5), _enableIndirectDrawInCompatMode: false, fastBundle: {} as object | undefined };
    (nullEngine as unknown as { _currentDrawContext: typeof context })._currentDrawContext = context;
    const [args] = gpu.labelled("cluster args");
    scene.activeCamera = game.camera; // probes capture with the frame's camera active
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    const camera = context.indirectDrawOffset;
    clusterCapture(scene, "probe:1");
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    expect(context.indirectDrawBuffer).toBe(args);
    expect(context.indirectDrawOffset).not.toBe(camera); // the capture's view, not the camera's
    clusterCapture(scene, null);
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    expect(context.indirectDrawOffset).toBe(camera);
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

  it("draws classic in every view while the clusters switch is off, and clusters again once it's back on (ADR 0781 §9's A/B)", async () => {
    rock("a", 3);
    const s = await service();
    const drawing = await settle(() => [view(s, "game", "camera")]);
    const carrier = listOf(drawing, 0)[0]!;
    expect(isCarrier(carrier)).toBe(true);
    try {
      Graphics.clusters = false;
      frame();
      const off = feature.prepareViews([view(s, "game", "camera")], null);
      expect(listOf(off, 0).length).toBeGreaterThan(0);
      expect(listOf(off, 0).some(isCarrier)).toBe(false);
    } finally {
      Graphics.clusters = true;
    }
    frame();
    const on = feature.prepareViews([view(s, "game", "camera")], null);
    expect(listOf(on, 0).map(isCarrier)).toEqual([true]);
    expect(carrier.isEnabled()).toBe(true);
  });

  it("makes the cluster scene only when a renderer first qualifies", async () => {
    rock("glass", 3, GLASS); // blended: never draws from a bin
    const s = await service();
    await settle(() => [view(s, "game", "camera")]);
    expect(storage).toEqual([]);
    expect(gpu.labelled("cluster args")).toEqual([]);
    rock("a", 5);
    const drawing = await settle(() => [view(s, "game", "camera")]);
    expect(listOf(drawing, 0).some(isCarrier)).toBe(true);
    expect(storage).toEqual(expect.arrayContaining(["cluster visible"]));
    expect(gpu.labelled("cluster args").length).toBe(1);
  });

  it("lists a view's renderers again when its cluster draws become ready, in a still scene that changes nothing else", async () => {
    rock("glass", 6, GLASS); // never draws from a bin: levels per view and the instances' GPU culling start first
    const s = await service();
    const views = () => [view(s, "game", "camera")];
    frame();
    feature.prepareViews(views(), null);
    await ticks(); // the instances' culling compiled (it lists every pass again once)
    rock("a", 3); // qualifies: the cluster scene is made now, and its culling compiles later
    // Frames before the cluster culling compiled: the view draws classic, and its lists settle (kept from frame to frame).
    for (let i = 0; i < 4; i++) {
      frame();
      expect(listOf(feature.prepareViews(views(), null), 0).some(isCarrier)).toBe(false);
    }
    await ticks(); // the culling's shaders compiled; nothing else changed (a paused World)
    frame();
    const drawing = feature.prepareViews(views(), null);
    // The glass's classic mesh, and the rock's carrier instead of its classic mesh.
    const listed = listOf(drawing, 0);
    expect(listed.map(isCarrier).sort()).toEqual([false, true]);
    expect(listed.find(isCarrier)!.isEnabled()).toBe(true);
  });

  // --- No LODGroup needed: a renderer that draws through clusters starts the visibility stage itself -----------------

  /** A renderer of `mesh` at z, in no group: the scene has no `LODGroup`, and nothing starts the stage by hand. */
  const bare = (name: string, z: number, mesh = ROCK): MeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    return node.addBehavior(MeshRenderer, { mesh });
  };

  it("starts the visibility stage for a renderer whose model has clusters in a scene with no LODGroup, and draws it through its bin", async () => {
    bare("a", 3);
    expect(visibilityService(engine.world)).toBeNull();
    frame(); // draws classic, and asks for the stage
    await ticks();
    const s = visibilityService(engine.world);
    expect(s).not.toBeNull();
    const drawing = await settle(() => [view(s!, "game", "camera")]);
    expect(listOf(drawing, 0).map(isCarrier)).toEqual([true]);
  });

  it("starts the stage when a model with clusters finishes loading after the scene started", async () => {
    const LATE = "asset:models/late.obj";
    Assets.addSource(
      Assets.fromObject({
        "models/late.obj": `data:text/plain;base64,${Buffer.from(bumpyObj(12, 18)).toString("base64")}`,
        "models/late.obj.meta.json": { format: "myco.import@1", lod: null, clusters: { maxError: 0, attributes: true, minTriangles: 1 } },
      }),
    );
    bare("late", 3, LATE);
    frame(); // its model hasn't loaded: nothing draws clusters yet
    expect(visibilityService(engine.world)).toBeNull();
    await loadMeshes(LATE);
    frame();
    await ticks();
    const s = visibilityService(engine.world);
    expect(s).not.toBeNull();
    const drawing = await settle(() => [view(s!, "game", "camera")]);
    expect(listOf(drawing, 0).map(isCarrier)).toEqual([true]);
  });

  it("starts no stage for a scene with neither clusters nor LOD groups, nor while the clusters switch is off", async () => {
    const PLAIN = "asset:models/plain.obj";
    Assets.addSource(Assets.fromObject({ "models/plain.obj": `data:text/plain;base64,${Buffer.from(bumpyObj(8, 12)).toString("base64")}` }));
    await loadMeshes(PLAIN);
    bare("plain", 3, PLAIN);
    for (let i = 0; i < 3; i++) {
      frame();
      await ticks();
    }
    expect(visibilityService(engine.world)).toBeNull();
    expect(feature.prepareViews([], null)).toBeNull(); // every view lists the scene's meshes, as before
    try {
      Graphics.clusters = false;
      bare("a", 5); // has clusters, but they don't draw: classic meshes, as before
      for (let i = 0; i < 3; i++) {
        frame();
        await ticks();
      }
      expect(visibilityService(engine.world)).toBeNull();
    } finally {
      Graphics.clusters = true;
    }
    frame(); // the switch back on: now it draws clusters, so it asks
    await ticks();
    expect(visibilityService(engine.world)).not.toBeNull();
  });

  // --- Two-phase occlusion (ADR 0781 §4) ------------------------------------------------------------------------------

  /** A depth texture as the frame graph hands it over (allocated at the max scale: 1920 × 1080). */
  const depth = { width: 1920, height: 1080, _hardwareTexture: { underlyingResource: { createView: () => ({}) } } } as unknown as InternalTexture;
  /**
   * Each camera's late pass, given to `addClusterLatePass` as the geometry passes give theirs: what of a frame graph task
   * it uses (a real one needs a rendering engine).
   */
  const lates = new Map<Camera, FrameGraphObjectRendererTask>();
  const latePass = (camera: Camera): FrameGraphObjectRendererTask => {
    let task = lates.get(camera);
    if (task) return task;
    task = { disabled: false, objectList: null, onAfterTaskExecute: new Observable() } as unknown as FrameGraphObjectRendererTask;
    addClusterLatePass(scene, camera, task, () => depth);
    lates.set(camera, task);
    return task;
  };
  afterEach(() => lates.clear());
  /** The geometry pass of `camera` drew its depth: the hooks run in the geometry passes' order. */
  const geometryDrawn = (camera: Camera) => {
    viewDepthDrawn(camera, () => depth);
    clusterViewDepthDrawn(camera, () => depth);
  };
  /** The late pass of `camera` runs (the frame graph notifies its observers whether it is on or off). */
  const lateRuns = (camera: Camera) => {
    const task = latePass(camera);
    task.onAfterTaskExecute.notifyObservers(task);
  };
  /** The compute steps recorded since the last call, by kernel. */
  const steps = () => gpu.steps.splice(0);
  const labels = (list: { label: string }[]) => list.map((s) => s.label.replace(/^mycoDepthPyramid.*/, "pyramid").replace(/^mycoCluster/, ""));
  /** One frame drawn by `views`' cameras: culling recorded, each geometry pass, late pass and the flush. */
  const render = (views: FeatureView[]) => {
    frame();
    feature.prepareViews(views, null);
    for (const v of views) latePass(v.camera!);
    for (const v of views) {
      geometryDrawn(v.camera!);
      lateRuns(v.camera!);
    }
    (nullEngine as unknown as { flushFramebuffer(): void }).flushFramebuffer();
  };
  const LATE = ["Clear", "Arm", "Instances", "Arm", "Bvh"];
  const BINNING = ["BinCount", "BinPrefix", "BinScatter"];

  it("tests clusters against last frame's depth, and what it hid against this frame's in the late pass, then merges both", async () => {
    Graphics.quality = "High"; // an occlusion buffer
    rock("a", 3);
    const s = await service();
    const game = () => view(s, "game", "camera", { occlusion: true });
    await settle(() => [game()]);
    const camera = cameras.get("game")!;
    const late = latePass(camera);
    render([game()]); // the first depth: nothing tested against depth yet
    expect(late.disabled).toBe(true);

    frame();
    feature.prepareViews([game()], null);
    steps();
    // The geometry pass drew: the pyramid is rebuilt from its depth, the deferred work tested against it, the late pass on.
    geometryDrawn(camera);
    const afterGeometry = steps();
    const shared = gpu.labelled("depth pyramid"); // the instance culling's: one pyramid of the view
    expect(shared.length).toBe(1);
    expect(gpu.buffers.some((b) => b.label.startsWith("cluster pyramid "))).toBe(false);
    const order = labels(afterGeometry);
    expect(order[0]).toBe("pyramid");
    const lateAt = order.indexOf("Clear");
    expect(order.slice(lateAt, lateAt + LATE.length)).toEqual(LATE);
    expect(order.slice(-BINNING.length)).toEqual(BINNING);
    expect(order.slice(lateAt).includes("pyramid")).toBe(false);
    // The late phase tests the pyramid just rebuilt.
    expect(afterGeometry.filter((st) => st.label === "mycoClusterInstances").every((st) => st.bound.includes(shared[0]!))).toBe(true);
    expect(late.disabled).toBe(false);
    expect(late.objectList.meshes?.some(isCarrier)).toBe(true);

    // The late pass drew: the pyramid again (for next frame), then the merge's binning; the late pass is off.
    lateRuns(camera);
    const merged = labels(steps());
    expect(merged[0]).toBe("pyramid");
    expect(merged.slice(merged.indexOf("Clear"))).toEqual(["Clear", "Arm", ...BINNING]); // binning dispatched by the visible count
    expect(late.disabled).toBe(true);
    lateRuns(camera); // off: nothing
    expect(steps()).toEqual([]);
  });

  it("builds its own pyramid for a second camera's view, and keeps each view's phases apart", async () => {
    Graphics.quality = "High";
    rock("a", 3);
    const s = await service();
    const views = () => [view(s, "game", "camera", { occlusion: true }), view(s, "second", "camera", { occlusion: true })];
    await settle(views);
    render(views());
    render(views());
    const [first, second] = [cameras.get("game")!, cameras.get("second")!];
    const own = gpu.buffers.filter((b) => b.label.startsWith("cluster pyramid "));
    expect(own.length).toBe(1); // the second's; the first shares the instance culling's
    frame();
    feature.prepareViews(views(), null);
    steps();
    geometryDrawn(second);
    const secondLate = steps().filter((st) => st.label === "mycoClusterInstances");
    expect(secondLate.length).toBeGreaterThan(0);
    expect(secondLate.every((st) => st.bound.includes(own[0]!) && !st.bound.includes(gpu.labelled("depth pyramid")[0]!))).toBe(true);
    expect(latePass(second).disabled).toBe(false);
    expect(latePass(first).disabled).toBe(true); // its geometry pass hasn't drawn yet
    geometryDrawn(first);
    expect(latePass(first).disabled).toBe(false);
    lateRuns(second);
    expect(latePass(second).disabled).toBe(true);
    expect(latePass(first).disabled).toBe(false);
  });

  it("tests last frame's depth across a rebase in last frame's render space: its view and each instance's previous matrix (ADR 0786 §3.2)", async () => {
    Graphics.quality = "High";
    rock("a", 3);
    const s = await service();
    // The camera sits at the world's origin: in render space it is at minus the render origin, as the rock is.
    let eye: [number, number, number] = [0, 0, 0];
    const game = () => view(s, "game", "camera", { occlusion: true, position: eye });
    await settle(() => [game()]);
    render([game()]);
    render([game()]);
    const floats = (label: string) => {
      const b = gpu.labelled(label).at(-1)!;
      return new Float32Array(new Uint32Array(gpu.held(b, b.size >> 2)).buffer);
    };
    const views = () => floats("cluster views"), instances = () => floats("cluster instances");
    /** The row of the occlusion-tested view, and of the rock (the one instance drawn). */
    const viewAt = (v: Float32Array) => {
      const u = new Uint32Array(v.buffer);
      for (let at = 0; at + VIEW.WORDS <= u.length; at += VIEW.WORDS) if (u[at + VIEW.FLAGS]! & VIEW_FLAGS.OCCLUSION) return at;
      throw new Error("no view tests occlusion");
    };
    const rockAt = (f: Float32Array, x: number) => {
      for (let at = 0; at + INSTANCE.WORDS <= f.length; at += INSTANCE.WORDS) if (Math.abs(f[at + INSTANCE.WORLD + 12]! - x) < 1e-3 && Math.abs(f[at + INSTANCE.WORLD + 14]! - 3) < 1e-3) return at;
      throw new Error(`no instance at x ${x}`);
    };
    /** Where a model-space point lands in clip space through `clip` × `world`. */
    const project = (f: Float32Array, clip: number, g: Float32Array, world: number, p: readonly number[]) => {
      const w = [0, 1, 2, 3].map((r) => g[world + r]! * p[0]! + g[world + 4 + r]! * p[1]! + g[world + 8 + r]! * p[2]! + g[world + 12 + r]!);
      return [0, 1, 2, 3].map((r) => f[clip + r]! * w[0]! + f[clip + 4 + r]! * w[1]! + f[clip + 8 + r]! * w[2]! + f[clip + 12 + r]! * w[3]!);
    };
    const corner = [0.4, 0.3, -0.2];
    const before = views(), beforeRows = instances();
    const seen = project(before, viewAt(before) + VIEW.CLIP, beforeRows, rockAt(beforeRows, 0) + INSTANCE.WORLD, corner);

    // Rebase: the rock and the camera move by the origin's step in render space, the depth stays as it was drawn.
    renderSpace(engine.world).moveTo(1024, 0, 0);
    eye = [-1024, 0, 0];
    frame();
    feature.prepareViews([game()], null);
    const now = views(), rows = instances();
    const v = viewAt(now), r = rockAt(rows, -1024);
    // The early phase: last frame's view and the rock's previous matrix, both of last frame's space, see it where its depth was.
    const early = project(now, v + VIEW.PYRAMID_CLIP, rows, r + INSTANCE.PREVIOUS, corner);
    for (let i = 0; i < 4; i++) expect(early[i]).toBeCloseTo(seen[i]!, 3);
    // The late phase: this frame's view and matrix, both of the new space, see it at the same place too.
    const late = project(now, v + VIEW.CLIP, rows, r + INSTANCE.WORLD, corner);
    for (let i = 0; i < 4; i++) expect(late[i]).toBeCloseTo(seen[i]!, 2);
  });

  const oneDrawnPhase = async (quality: string, o: { occlusion?: boolean; orthographic?: boolean }) => {
    Graphics.quality = quality;
    rock("a", 3);
    const s = await service();
    const game = () => view(s, "game", "camera", o);
    const drawing = await settle(() => [game()]);
    expect(listOf(drawing, 0).some(isCarrier)).toBe(true);
    render([game()]);
    frame();
    feature.prepareViews([game()], null);
    expect(labels(steps())).toContain("Instances"); // the frame's culling, in one phase
    geometryDrawn(cameras.get("game")!);
    expect(labels(steps()).filter((l) => l !== "pyramid")).toEqual([]);
    expect(latePass(cameras.get("game")!).disabled).toBe(true);
    expect(gpu.buffers.some((b) => b.label.startsWith("cluster pyramid "))).toBe(false);
  };
  it("culls in one phase where the tier has no occlusion buffer", () => oneDrawnPhase("Low", { occlusion: true }));
  it("culls in one phase where the view doesn't test depth", () => oneDrawnPhase("High", { occlusion: false }));
  it("culls an orthographic view in one phase", () => oneDrawnPhase("High", { occlusion: true, orthographic: true }));

  // --- Dynamic resolution (ADR 0780 §2.1) -----------------------------------------------------------------------------

  /**
   * `camera`'s pass draws a rendering group into the bottom-left `share` of its targets, as the upscaler has it: the
   * camera's viewport is its sub-rectangle while the pass draws, and back after.
   */
  const drawsAt = (camera: Camera, share: number) => {
    const was = camera.viewport;
    camera.viewport = new Viewport(0, 0, share, share);
    scene.onBeforeRenderingGroupObservable.notifyObservers({ scene, camera, renderingManager: null, renderingGroupId: 0 } as unknown as RenderingGroupInfo);
    camera.viewport = was;
  };
  /** One frame drawn by `views`' cameras into the bottom-left `share` of their targets (`render`'s steps). */
  const renderAt = (views: FeatureView[], share: number) => {
    frame();
    feature.prepareViews(views, null);
    for (const v of views) latePass(v.camera!);
    for (const v of views) {
      drawsAt(v.camera!, share);
      geometryDrawn(v.camera!);
      drawsAt(v.camera!, share);
      lateRuns(v.camera!);
    }
    (nullEngine as unknown as { flushFramebuffer(): void }).flushFramebuffer();
  };
  const isPyramid = (b: FakeBuffer) => b.label === "depth pyramid" || b.label.startsWith("cluster pyramid ");
  /** Each pyramid built in the steps since the last call (its finest level's step), with the texels it read. */
  const builds = () =>
    steps()
      .filter((st) => st.label === "mycoDepthPyramid")
      .map((st) => {
        const pyramid = st.bound.find(isPyramid)!;
        const sources = st.bound.filter((b) => !isPyramid(b));
        return { pyramid: pyramid.label.startsWith("cluster pyramid ") ? "own" : "shared", drawn: sources.length === 1 ? gpu.words(sources[0]!) : null };
      });

  it("builds each view's pyramid over the texels its camera drew into, at the max scale and below it", async () => {
    Graphics.quality = "High";
    rock("a", 3);
    const s = await service();
    // A perspective view the instance culling tests (its pyramid shared) and a second camera's (its own).
    const views = () => [view(s, "game", "camera", { occlusion: true }), view(s, "second", "camera", { occlusion: true })];
    await settle(views);
    renderAt(views(), 1);
    steps();
    const made = gpu.buffers.length;

    // scale = maxScale: the whole depth, as before.
    renderAt(views(), 1);
    const full = builds();
    expect(new Set(full.map((b) => b.pyramid))).toEqual(new Set(["shared", "own"]));
    expect(full.every((b) => JSON.stringify(b.drawn) === JSON.stringify([0, 0, 1920, 1080]))).toBe(true);

    // scale < maxScale: only the sub-rectangle drawn this frame; the texels beyond hold older frames' depth.
    renderAt(views(), 0.6);
    const below = builds();
    expect(below.length).toBe(full.length);
    expect(below.every((b) => JSON.stringify(b.drawn) === JSON.stringify([0, 0, 1152, 648]))).toBe(true);
    renderAt(views(), 0.5);
    expect(builds().every((b) => JSON.stringify(b.drawn) === JSON.stringify([0, 0, 960, 540]))).toBe(true);

    // Back at the max scale; nothing was made on the device as the scale moved.
    renderAt(views(), 1);
    expect(builds().every((b) => JSON.stringify(b.drawn) === JSON.stringify([0, 0, 1920, 1080]))).toBe(true);
    expect(gpu.buffers.length).toBe(made);
  });

  it("builds no pyramid for an orthographic view, at any scale", async () => {
    Graphics.quality = "High";
    rock("a", 3);
    const s = await service();
    const ortho = () => [view(s, "game", "camera", { occlusion: true, orthographic: true })];
    await settle(ortho);
    for (const share of [1, 0.6, 1]) {
      renderAt(ortho(), share);
      expect(builds()).toEqual([]);
    }
    expect(gpu.buffers.some((b) => b.label.startsWith("cluster pyramid ") || b.label.startsWith("cluster depth source "))).toBe(false);
  });

  it("measures the error in pixels of the internal resolution its carriers draw at", async () => {
    Graphics.quality = "High"; // a LOD bias of 1: an error of one pixel
    rock("a", 3);
    const s = await service();
    const game = () => view(s, "game", "camera");
    const drawing = await settle(() => [game()]);
    // The output's height until a carrier drew: 1080 px over a 90° field of view.
    expect(gpu.wrote([540, 1])).toBe(true);
    const camera = cameras.get("game")!;
    const carrier = listOf(drawing, 0)[0] as Mesh;
    // The upscaler draws the view into the bottom of its target (ADR 0780): a carrier draws there.
    camera.viewport = new Viewport(0, 0, 0.5, 0.5);
    scene.activeCamera = camera;
    (nullEngine as unknown as { _currentDrawContext: object })._currentDrawContext = { _enableIndirectDrawInCompatMode: false };
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    frame();
    feature.prepareViews([game()], null);
    const internal = Math.round(0.5 * nullEngine.getRenderHeight());
    expect(internal).not.toBe(1080);
    expect(gpu.wrote([internal / 2, 1])).toBe(true);
  });

  for (const [tier, threshold] of [["Low", 2 / 0.6], ["Medium", 1.5 / 0.8], ["High", 1], ["Ultra", 1 / 1.5]] as const) {
    it(`cuts at the ${tier} tier's cluster pixel error over its LOD bias (${threshold.toFixed(3)} px)`, async () => {
      Graphics.quality = tier;
      rock("a", 3);
      const s = await service();
      await settle(() => [view(s, "game", "camera")]);
      // The view's row: pixels per unit of error (1080 px over 90°), then the threshold.
      expect(gpu.wrote([540, threshold])).toBe(true);
    });
  }

  for (const tier of ["Low", "Medium", "High", "Ultra"] as const) {
    it(`gives the cluster scene the ${tier} tier's cluster memory as its budget, and a new tier's from the next frame`, async () => {
      Graphics.quality = tier;
      budgets.length = 0;
      rock("a", 3);
      const s = await service();
      await settle(() => [view(s, "game", "camera")]);
      const mb = Graphics.tier.clusterMemory;
      expect(mb).toBe({ Low: 256, Medium: 256, High: 512, Ultra: 1024 }[tier]);
      expect(budgets[0]).toBe(mb * 1024 * 1024); // made with it
      expect(budgets.at(-1)).toBe(mb * 1024 * 1024); // and given it each frame
      Graphics.quality = tier === "Ultra" ? "Low" : "Ultra";
      await settle(() => [view(s, "game", "camera")]);
      expect(budgets.at(-1)).toBe(Graphics.tier.clusterMemory * 1024 * 1024);
    });
  }

  // --- Shadows (ADR 0781 §7) -----------------------------------------------------------------------------------------

  /** One cascade holding everything: a light above looking down, x and z in -50..50. */
  const everywhere = Matrix.LookAtLH(new Vector3(0, 60, 0), Vector3.Zero(), new Vector3(0, 0, 1)).multiply(Matrix.OrthoOffCenterLH(-50, 50, -50, 50, 1, 200));
  /** The casters every shadow map gets, and what a cascade lists of them while it draws cluster casters or not. */
  const shadowLists = (drawing: ViewDrawing | null, clustered: boolean) => {
    const casters: AbstractMesh[] = [];
    feature.casters(meshesInto(casters));
    const list = cascadeCasterList(() => everywhere, () => (drawing?.cascades ? meshCascadesOf(drawing.cascades) : null), () => null, () => null, null, () => clustered);
    return { casters, cascade: [...(list(0, casters, casters.length) ?? [])] };
  };

  it("casts an instance a view draws through clusters into the cascades that draw them, and its classic caster everywhere else", async () => {
    rock("a", 3);
    rock("quiet", 6).castShadows = false;
    const s = await service();
    const drawing = await settle(() => [view(s, "game", "camera")]);
    // The scene's cluster draws made its cluster shadows with the cluster scene.
    const shadows = clusterShadowsOf(scene)!;
    expect(shadows).not.toBeNull();
    const out: number[] = [];
    shadows.changes(out);
    expect(out).toHaveLength(6); // where the rock that casts came, not the one that doesn't
    const [x0, , z0, x1, , z1] = out;
    expect([x0! < 0 && x1! > 0, z0! > 2 && z0! < 3 && z1! > 3 && z1! < 4]).toEqual([true, true]);

    // Its classic caster stays among the casters (point, spot and plain directional maps draw it), but a cascade that
    // draws cluster casters leaves it out: it would cast twice.
    const drawn = shadowLists(drawing, true);
    expect(drawn.casters.length).toBeGreaterThan(0);
    expect(drawn.cascade).toEqual([]);
    // Elsewhere it casts (its batch's source for the cascade, holding it).
    expect(shadowLists(drawing, false).cascade).toHaveLength(drawn.casters.length);

    // In the scene view it draws classic, and casts classic: its classic caster comes back to the cascades (no view
    // draws clusters, so the cluster shadows draw nothing and the maps redraw whole, `clusterShadows.test.ts`).
    frame();
    const classic = feature.prepareViews([view(s, "scene", "sceneView")], null);
    const back = shadowLists(classic, true);
    expect(back.cascade).toHaveLength(back.casters.length);
    expect(back.casters.length).toBeGreaterThan(0);
  });

  /** The scene's cluster draws driven through their own interface, with the rock's cluster mesh. */
  const direct = async () => {
    const [model] = await loadMeshes(ROCK);
    const mesh = model!.lods!.clusters!.mesh;
    const draws = ClusterDraws.create(scene, () => {})!;
    return { draws, mesh };
  };
  const look = { receiveShadows: true, applyFog: true, layer: 0, lightmap: null };
  const cutout = (name: string, uvSet: number) => {
    const m = new PBRMaterial(name, scene);
    m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    const t = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
    t.coordinatesIndex = uvSet;
    t.hasAlpha = true;
    m.albedoTexture = t;
    return m;
  };
  const blended = (name: string) => {
    const m = new PBRMaterial(name, scene);
    m.alpha = 0.5;
    return m;
  };
  /** The bin map's first entries as uploaded: each instance surface's camera bin, then its shadow bin. */
  const binMap = () => gpu.held(gpu.labelled("cluster bin map").at(-1)!, 10);
  const placed = (x: number, z: number, mirrored = false) => new Float32Array((mirrored ? Matrix.Scaling(-1, 1, 1) : Matrix.Identity()).multiply(Matrix.Translation(x, 0, z)).m);

  it("names each surface's shadow bin: shared by opaque ones, mirrored or not, a cutout's own, none for blended; a UV2 cutout casts classic", async () => {
    Graphics.virtualShadows = false; // cascades (the virtual maps take no cutout clusters: the next test)
    onTestFinished(() => void (Graphics.virtualShadows = true));
    const { draws, mesh } = await direct();
    const make = (m: PBRMaterial, z: number, mirrored = false) => {
      const d = draws.acquire(mesh, [m], look, null)!;
      d.setMatrix(placed(0, z, mirrored), 0);
      d.setCasts(true);
      return d;
    };
    const a = make(new PBRMaterial("a", scene), 3);
    const b = make(new PBRMaterial("b", scene), 5, true);
    const glass = make(blended("glass"), 7);
    const decal = make(cutout("decal", 1), 9);
    const leaf = make(cutout("leaf", 0), 11);
    await ticks(); // compiled
    draws.encode();
    const words = binMap();
    const cam = (i: number) => words[i * 2]!, shadow = (i: number) => words[i * 2 + 1]!;
    expect([a, b, glass, leaf].map((d) => d.state.casts)).toEqual([true, true, true, true]);
    expect(cam(1)).not.toBe(cam(0)); // the mirrored winding's carrier
    expect(shadow(1)).toBe(shadow(0)); // the depth draw culls no face
    expect(shadow(0)).not.toBe(NO_BIN);
    expect(shadow(2)).toBe(NO_BIN); // blended casts no shadow
    expect(shadow(4)).not.toBe(shadow(0)); // a cutout's alpha clip
    expect(shadow(4)).not.toBe(NO_BIN);
    // Its alpha from the second UV set, which clusters haven't: it can't cast through them, and casts classic.
    expect(decal.castable).toBe(false);
    expect(decal.state.casts).toBe(false);
    expect(shadow(3)).toBe(NO_BIN);
    draws.dispose();
  });

  it("casts cutout surfaces through their classic levels under virtual shadow maps, opaque ones through clusters (ADR 0782 T25)", async () => {
    const { draws, mesh } = await direct();
    const make = (m: PBRMaterial, z: number) => {
      const d = draws.acquire(mesh, [m], look, null)!;
      d.setMatrix(placed(0, z), 0);
      d.setCasts(true);
      return d;
    };
    const a = make(new PBRMaterial("a", scene), 3);
    const leaf = make(cutout("leaf", 0), 5);
    await ticks();
    const boxes: string[] = [];
    clusterShadowsOf(scene)!.setCasterBoxes((box, o, mover) => void boxes.push(`${mover ? "mover" : "still"} z ${box[o + 2]}`));
    draws.encode();
    expect(boxes).toEqual([expect.stringMatching(/^still z 2\.\d+/)]); // where the opaque caster came: the virtual maps' dirty marking
    const words = binMap();
    expect([a.state.casts, leaf.state.casts]).toEqual([true, false]);
    expect(words[1]).not.toBe(NO_BIN);
    expect(words[3]).toBe(NO_BIN);
    expect(clusterShadowsOf(scene)!.opaqueBin(false)).not.toBeNull();
    draws.dispose();
  });

  it("casts a mover from the moving bins without redrawing kept cascades each frame, and notes it where it settles (ADR 0741)", async () => {
    const { draws, mesh } = await direct();
    const a = draws.acquire(mesh, [new PBRMaterial("a", scene)], look, null)!;
    a.setMatrix(placed(0, 3), 0);
    a.setCasts(true);
    await ticks();
    draws.encode();
    const shadows = clusterShadowsOf(scene)!;
    const out: number[] = [];
    shadows.changes(out);
    expect(out).toHaveLength(6); // it came, standing still
    const still = binMap()[1]!;

    // It moves each frame: where it stood goes once, then nothing more until it stands still.
    for (let i = 1; i <= 5; i++) {
      a.setMatrix(placed(i, 3), 0);
      draws.encode();
      out.length = 0;
      shadows.changes(out);
      expect(out).toHaveLength(i === 1 ? 6 : 0);
      if (i === 1) expect(out[0]! < 0 && out[3]! > 0).toBe(true); // at x = 0
      expect(binMap()[1]).not.toBe(still);
      expect(binMap()[1]).not.toBe(NO_BIN);
    }
    // Still for its settle frames (twice the first's: it moved after standing still): back in the still bin, noted
    // where it stands now.
    let noted: number[] = [];
    for (let i = 0; i < 2 * CASCADE_SETTLE_FRAMES; i++) {
      if (i === CASCADE_SETTLE_FRAMES) expect(binMap()[1]).not.toBe(still);
      draws.encode();
      out.length = 0;
      shadows.changes(out);
      if (out.length) noted = [...out];
    }
    expect(binMap()[1]).toBe(still);
    expect(noted).toHaveLength(6);
    expect(noted[0]! > 4 && noted[3]! < 6).toBe(true); // at x = 5

    // It stops casting through clusters: where it stood goes, and so does it when it's released.
    a.setCasts(false);
    draws.encode();
    out.length = 0;
    shadows.changes(out);
    expect(out).toHaveLength(6);
    a.setCasts(true);
    draws.encode();
    a.release();
    out.length = 0;
    shadows.changes(out);
    expect(out).toHaveLength(12);
    draws.dispose();
  });
});
