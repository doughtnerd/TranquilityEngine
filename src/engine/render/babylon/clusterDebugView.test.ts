// ADR 0781 §5, "The id pass": the scene view's cluster debug views on the Babylon backend. After the frame, the id pass
// draws the bins of the camera's cluster view into an id target the size of its rectangle, and the resolve composites
// the chosen view over the canvas there; a camera that draws no clusters gets nothing, a frame without a view holds no
// target, and WebGL2 has none. On Babylon's NullEngine dressed as WebGPU with a recording device (as
// `clusterDraws.test.ts`), with a model built into clusters by the real import pipeline.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import type { FeatureView } from "./feature";
import { ClusterDebugView, clusterDebugCamera, clusterIdView } from "./clusterDebugView";
import { clustersUnsupported } from "./clusterDraws";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import { viewFor } from "./featureIds.testSupport";

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs), as `clusterDraws.test.ts`'s. */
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
const ROCK_RED = "asset:materials/red.material.json";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface FakeBuffer {
  label: string;
  size: number;
  destroyed: boolean;
  destroy(): void;
}
interface FakeTexture {
  label: string;
  size: { width: number; height: number };
  destroyed: boolean;
}

/** A device that makes everything asked of it; an encoder that records render passes. */
function fakeGpu() {
  const buffers: FakeBuffer[] = [];
  const textures: FakeTexture[] = [];
  const createBuffer = ({ size, label }: { size: number; label?: string }): FakeBuffer => {
    const b: FakeBuffer = { label: label ?? "", size, destroyed: false, destroy: () => void (b.destroyed = true) };
    buffers.push(b);
    return b;
  };
  const made = () => ({});
  /** Each render pass begun: its label and the calls made in it. */
  const passes: { label: string; color: unknown; calls: unknown[][] }[] = [];
  const device = {
    createBuffer,
    createTexture: (d: any) => {
      const t = { label: d.label, size: d.size, destroyed: false, createView: () => ({ of: d.label }), destroy: () => void (t.destroyed = true) };
      textures.push(t);
      return t;
    },
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: made,
    createPipelineLayout: made,
    createComputePipeline: ({ label }: { label?: string }) => ({ label: label ?? "" }),
    createRenderPipelineAsync: async ({ label }: { label: string }) => ({ label }),
    createBindGroup: (d: any) => ({ entries: d.entries }),
    createCommandEncoder: () => encoder,
    queue: { writeBuffer: () => {}, submit: () => {} },
    features: { has: (f: string) => f === "indirect-first-instance" },
    limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBufferSize: 256 * 1024 * 1024 },
  };
  const computePass = { setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, dispatchWorkgroupsIndirect: () => {}, end: () => {} };
  const encoder = {
    beginComputePass: () => computePass,
    beginRenderPass: (d: any) => {
      const calls: unknown[][] = [];
      passes.push({ label: d.label, color: d.colorAttachments[0].view, calls });
      const record =
        (name: string) =>
        (...a: unknown[]) =>
          void calls.push([name, ...a]);
      return { setPipeline: record("pipeline"), setBindGroup: record("group"), setViewport: record("viewport"), drawIndirect: record("drawIndirect"), draw: record("draw"), end: record("end") };
    },
    copyBufferToBuffer: () => {},
    clearBuffer: () => {},
    copyBufferToTexture: () => {},
    finish: made,
  };
  return { device, encoder, buffers, textures, passes };
}

describe("the scene view's cluster debug views (ADR 0781 §5)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let gpu: ReturnType<typeof fakeGpu>;
  /** Render passes ended on Babylon's side before the id pass began its own. */
  let ended: number;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    setClusterHost({ generate: buildClusterMesh, cache: memoryClusterCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS, clusters: { maxError: 0, attributes: true, minTriangles: 1 } },
        "materials/red.material.json": { format: "myco.material@1", color: "#ff2020" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    gpu = fakeGpu();
    ended = 0;
    Object.defineProperty(nullEngine, "isWebGPU", { value: true });
    nullEngine.getCaps().supportComputeShaders = true;
    Object.assign(nullEngine, {
      _device: gpu.device,
      _uploadEncoder: gpu.encoder,
      _renderEncoder: gpu.encoder,
      _endCurrentRenderPass: () => void ended++,
      _context: { getCurrentTexture: () => ({ format: "bgra8unorm", createView: () => "canvas view" }) },
      flushFramebuffer: () => {},
      _bufferManager: { releaseBuffer: () => true },
      createStorageBuffer: (size: number, _flags: number, label: string) => ({ underlyingResource: gpu.device.createBuffer({ size, label }), capacity: size, references: 1 }),
    });
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    await ticks(); // the culling's shaders "compile"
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

  const ticks = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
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
  const cameras = new Map<string, FreeCamera>();
  const view = (s: VisibilityService, key: string, kind: ViewKind): FeatureView => {
    const visibility = makeView({ key, kind, position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 4, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
    let camera = cameras.get(key);
    if (!camera) cameras.set(key, (camera = new FreeCamera(key, Vector3.Zero(), scene)));
    return { view: viewFor(camera), camera, visibility, result: s.select(visibility) };
  };
  const frame = () => {
    engine.step(1 / 60);
    feature.sync(engine.world);
  };
  /** Frames until views draw clusters (as `clusterDraws.test.ts`'s `settle`). */
  const settle = async (views: () => FeatureView[]) => {
    frame();
    feature.prepareViews(views(), null);
    frame();
    await ticks();
    feature.prepareViews(views(), null);
    frame();
    feature.prepareViews(views(), null);
  };
  /** The view's rectangle on the 512 × 256 canvas: its right half's lower half (fractions from the bottom left). */
  const RECT = { x: 0.5, y: 0, width: 0.5, height: 0.5 };
  const argsBuffer = () => gpu.buffers.find((b) => b.label === "cluster args");
  const drawn = async (debug: ClusterDebugView, camera: FreeCamera, mode: "clusters" | "triangles" | "levels") => {
    debug.want(camera);
    if (debug.draw(camera, RECT, mode)) return true;
    await ticks(); // the pipelines are made
    gpu.passes.length = 0;
    return debug.draw(camera, RECT, mode);
  };

  it("maps the scene view's draw modes to the id pass's views", () => {
    expect([clusterIdView("clusters"), clusterIdView("clusterTriangles"), clusterIdView("clusterLevels")]).toEqual(["clusters", "triangles", "levels"]);
    for (const v of ["none", "overdraw", "lightmapDensity", "lightmapCharts", "lightmapBaked"] as const) expect(clusterIdView(v)).toBeNull();
  });

  it("draws the bins of the camera's cluster view into an id target its rectangle's size, then the resolve over the canvas there", async () => {
    rock("a", 3);
    rock("b", 5, ROCK_RED);
    const s = await service();
    let game!: FeatureView;
    await settle(() => [view(s, "other", "camera"), (game = view(s, "game", "camera"))]);
    const debug = ClusterDebugView.of(scene)!;
    expect(ClusterDebugView.of(scene)).toBe(debug);
    expect(await drawn(debug, game.camera as FreeCamera, "levels")).toBe(true);
    expect(ended).toBeGreaterThan(0); // Babylon's pass ended before the id pass began

    const [ids, resolve] = gpu.passes;
    expect(gpu.passes.map((p) => p.label)).toEqual(["cluster ids", "cluster id resolve"]);
    // One indirect draw per bin (two materials: two bins), from the game camera's view (the second: view 1, 1024 bins a view).
    const draws = ids!.calls.filter((c) => c[0] === "drawIndirect");
    expect(draws).toHaveLength(2);
    for (const d of draws) {
      expect(d[1]).toBe(argsBuffer());
      expect(d[2] as number).toBeGreaterThanOrEqual(1024 * 16);
      expect(d[2] as number).toBeLessThan(2 * 1024 * 16);
    }
    expect(new Set(draws.map((d) => d[2])).size).toBe(2);
    // The id target is the rectangle's size (256 × 128 pixels of 512 × 256); the resolve covers it on the canvas.
    expect(gpu.textures.map((t) => [t.label, t.size.width, t.size.height])).toEqual([
      ["cluster ids", 256, 128],
      ["cluster id depth", 256, 128],
    ]);
    expect(resolve!.color).toBe("canvas view");
    expect(resolve!.calls.find((c) => c[0] === "viewport")).toEqual(["viewport", 256, 128, 256, 128, 0, 1]);
    expect(resolve!.calls.find((c) => c[0] === "draw")).toEqual(["draw", 3]);
  });

  it("reuses its target over frames, and frees it in a frame that shows no cluster view", async () => {
    rock("a", 3);
    const s = await service();
    let game!: FeatureView;
    await settle(() => [(game = view(s, "game", "camera"))]);
    const debug = ClusterDebugView.of(scene)!;
    const camera = game.camera as FreeCamera;
    expect(await drawn(debug, camera, "clusters")).toBe(true);
    expect(clusterDebugCamera(scene)).toBe(camera);
    for (let i = 0; i < 3; i++) expect(debug.draw(camera, RECT, i ? "triangles" : "clusters")).toBe(true);
    expect(gpu.textures).toHaveLength(2);
    debug.want(null);
    expect(clusterDebugCamera(scene)).toBeNull();
    expect(gpu.textures.every((t) => t.destroyed)).toBe(true);
  });

  it("draws nothing for a camera that draws no clusters (the scene view's, until it asks for them)", async () => {
    rock("a", 3);
    const s = await service();
    let sceneView!: FeatureView;
    await settle(() => [view(s, "game", "camera"), (sceneView = view(s, "scene", "sceneView"))]);
    const debug = ClusterDebugView.of(scene)!;
    gpu.passes.length = 0;
    debug.want(sceneView.camera!);
    expect(debug.draw(sceneView.camera as FreeCamera, RECT, "clusters")).toBe(false);
    await ticks();
    expect(debug.draw(sceneView.camera as FreeCamera, RECT, "clusters")).toBe(false);
    expect(gpu.passes).toEqual([]);
    expect(gpu.textures).toEqual([]);
  });

  it("is unavailable where clusters can't draw, with the reason the View menu shows", () => {
    const webgl = new NullEngine();
    const plain = new BabylonScene(webgl);
    expect(ClusterDebugView.of(plain)).toBeNull();
    expect(clustersUnsupported(webgl)).toBe("Clusters draw on WebGPU only; this view uses WebGL2.");
    expect(clustersUnsupported(nullEngine)).toBeNull();
    plain.dispose();
    webgl.dispose();
  });

  it("frees its targets and buffers when disposed", async () => {
    rock("a", 3);
    const s = await service();
    let game!: FeatureView;
    await settle(() => [(game = view(s, "game", "camera"))]);
    const debug = ClusterDebugView.of(scene)!;
    expect(await drawn(debug, game.camera as FreeCamera, "triangles")).toBe(true);
    debug.dispose();
    expect(gpu.textures.every((t) => t.destroyed)).toBe(true);
    expect(gpu.buffers.filter((b) => b.label.startsWith("cluster id")).every((b) => b.destroyed)).toBe(true);
    expect(clusterDebugCamera(scene)).toBeNull();
    expect(ClusterDebugView.of(scene)).not.toBe(debug); // a new one for the scene
  });
});
