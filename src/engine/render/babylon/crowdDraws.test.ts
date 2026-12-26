// ADR 0786 §4.5 (T19): crowds draw through the crowds plugin's port. The draws fill the port's render origin and view
// test, load each archetype's model and bakes, and each frame upload the rows (in this frame's render space), cull and
// bin them, make palettes and copy each bin's instance count into its carriers' draw records; a carrier's draw is armed
// with its record in the main view and with no instance elsewhere. On Babylon's NullEngine dressed as WebGPU with a
// recording device (as `clusterDraws.test.ts`), with the skinned glTF fixture and bakes made for it.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
// The WGSL shadow-map includes a shadow generator loads before its first draw (the wrapper's effect injects them).
import "@babylonjs/core/ShadersWGSL/ShadersInclude/shadowMapVertexExtraDeclaration.js";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/shadowMapVertexNormalBias.js";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/shadowMapVertexMetric.js";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/shadowMapFragmentSoftTransparentShadow.js";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/shadowMapFragment.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, SceneManager } from "../../index";
import { encodeCrowdClips } from "../../models/crowd/clipsFile";
import { encodeImpostor, type CrowdImpostor } from "../../models/crowd/impostor";
import { loadMeshes, meshesIfLoaded } from "../../scene/models";
import { skinnedGltf } from "../../tests/fixtures/gltf/skinnedGltf";
import { CrowdFrame, crowdFramesOf, type CrowdFrameArchetype } from "../crowds/frames";
import { AGENT_FLAGS, AGENT_WORDS, writeAgentRow } from "../crowds/layout";
import { renderSpace } from "../renderOrigin";
import { _startWorldService } from "../../core/worldServices";
import { GameObject } from "../../index";
import { LODGroup } from "../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { makeView } from "../visibility/views";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { FeatureSyncContext, FeatureView } from "./feature";
import { BabylonMeshes } from "./meshes";
import { CULL_FLAGS, CULL_PARAM_WORDS } from "../crowds/culling";
import { CROWD_FILL_BINDINGS } from "../crowds/fill";
import { CrowdDraws } from "./crowdDraws";
import { shadowMoves } from "./movingShadows";
import { steadyAllocations } from "../../tests/allocationProfile";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { meshesInto, viewFor } from "./featureIds.testSupport";
import { drawableOf } from "./drawableIds";

interface FakeBuffer {
  label: string;
  size: number;
  usage: number;
  destroyed: boolean;
  destroy(): void;
}

/** A device that makes everything asked of it, remembering buffers, writes, compute steps and copies. */
function fakeGpu() {
  const buffers: FakeBuffer[] = [];
  const contents = new Map<unknown, Uint8Array>();
  const write = (b: unknown, offset: number, bytes: Uint8Array) => {
    let m = contents.get(b);
    if (!m || m.length < offset + bytes.length) {
      const grown = new Uint8Array(Math.max(offset + bytes.length, 64));
      if (m) grown.set(m);
      contents.set(b, (m = grown));
    }
    m.set(bytes, offset);
  };
  const steps: string[] = [];
  const copies: [string, number, string, number, number][] = [];
  let pipeline = "";
  const made = () => ({});
  const device = {
    createBuffer: ({ size, usage, label }: { size: number; usage: number; label?: string }): FakeBuffer => {
      const b: FakeBuffer = { label: label ?? "", size, usage, destroyed: false, destroy: () => void (b.destroyed = true) };
      buffers.push(b);
      return b;
    },
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: made,
    createPipelineLayout: made,
    createComputePipeline: ({ label }: { label?: string }) => ({ label: label ?? "" }),
    createBindGroup: made,
    createCommandEncoder: () => encoder,
    queue: {
      writeBuffer: (b: unknown, offset: number, data: ArrayBufferView | ArrayBuffer, from = 0, size?: number) => {
        if (data instanceof ArrayBuffer) return void write(b, offset, new Uint8Array(data.slice(from, size !== undefined ? from + size : undefined)));
        const per = (data as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
        const start = data.byteOffset + from * per;
        const length = size !== undefined ? size * per : data.byteLength - from * per;
        write(b, offset, new Uint8Array(data.buffer.slice(start, start + length)));
      },
      submit: () => {},
    },
    features: { has: (f: string) => f === "indirect-first-instance" },
    limits: { maxStorageBufferBindingSize: 256 * 1024 * 1024, maxBufferSize: 512 * 1024 * 1024 },
  };
  const pass = {
    setPipeline: (p: { label: string }) => void (pipeline = p.label),
    setBindGroup: () => {},
    dispatchWorkgroups: () => void steps.push(pipeline),
    dispatchWorkgroupsIndirect: () => void steps.push(pipeline),
    end: () => {},
  };
  const encoder = {
    beginComputePass: () => pass,
    copyBufferToBuffer: (src: FakeBuffer, from: number, dst: FakeBuffer, to: number, n: number) => void copies.push([src.label, from, dst.label, to, n]),
    clearBuffer: () => {},
    copyBufferToTexture: () => {},
    finish: made,
  };
  /** `b`'s bytes as written, as f32 or u32 words. */
  const f32 = (b: FakeBuffer) => new Float32Array((contents.get(b) ?? new Uint8Array(4)).slice().buffer);
  const u32 = (b: FakeBuffer) => new Uint32Array((contents.get(b) ?? new Uint8Array(4)).slice().buffer);
  const labelled = (label: string) => buffers.filter((b) => b.label === label && !b.destroyed);
  return { device, encoder, buffers, steps, copies, f32, u32, labelled };
}

const MODEL = "models/rig.gltf";
const dataUrl = (bytes: Uint8Array | string) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;

/** Bakes for the fixture's six-joint skeleton: one clip "Walk" of two frames, every bone the identity. */
function clips(): Uint8Array {
  const bones = 6, frames = 2;
  const rows = new Float32Array(bones * frames * 12);
  for (let r = 0; r < bones * frames; r++) rows.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], r * 12);
  return encodeCrowdClips({ palettes: { rate: 30, bones, clips: [{ name: "Walk", frames, firstRow: 0, duration: 1 / 30, speed: 1.4 }], rows }, reduced: null });
}

function impostor(): Uint8Array {
  const imp: CrowdImpostor = { directions: 8, frames: 16, tileWidth: 2, tileHeight: 4, columns: 4, rows: 32, width: 8, height: 128, clips: [{ name: "Walk", duration: 1, speed: 1.4 }], halfWidth: 0.4, bottom: 0, top: 1.8, color: new Uint8Array(8 * 128 * 4), normal: new Uint8Array(8 * 128 * 4) };
  return encodeImpostor(imp);
}

const archetype: CrowdFrameArchetype = {
  model: MODEL,
  tints: new Float32Array([1, 0, 0, 0, 1, 0]),
  variants: 2,
  slots: 1,
  clips: ["Walk"],
  palettes: `${MODEL}.crowdclips`,
  vat: `${MODEL}.crowdvat`,
  impostor: `${MODEL}.crowdimpostor`,
  radius: 0.35,
};

describe("crowd draws (ADR 0786 §4.5, T19)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let gpu: ReturnType<typeof fakeGpu>;
  let draws: CrowdDraws;
  let camera: FreeCamera;
  let context: { indirectDrawBuffer?: object; indirectDrawOffset?: number; _enableIndirectDrawInCompatMode?: boolean };

  beforeEach(async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        [MODEL]: dataUrl(skinnedGltf()),
        [`${MODEL}.crowdclips`]: dataUrl(clips()),
        [`${MODEL}.crowdimpostor`]: dataUrl(impostor()),
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(MODEL);
    nullEngine = new NullEngine();
    gpu = fakeGpu();
    context = {};
    Object.defineProperty(nullEngine, "isWebGPU", { value: true });
    nullEngine.getCaps().supportComputeShaders = true;
    Object.assign(nullEngine, {
      _device: gpu.device,
      _uploadEncoder: gpu.encoder,
      _currentDrawContext: context,
      _bufferManager: { releaseBuffer: () => true },
      createStorageBuffer: (size: number, _flags: number, label: string) => ({ underlyingResource: gpu.device.createBuffer({ size, usage: 0x80, label }), capacity: size, references: 1 }),
      updateStorageBuffer: () => {},
    });
    scene = new BabylonScene(nullEngine);
    camera = new FreeCamera("main", new Vector3(0, 1.6, -10), scene);
    camera.setTarget(new Vector3(0, 1, 0));
    scene.activeCamera = camera;
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    draws = CrowdDraws.create(scene, lib)!;
  });
  afterEach(() => {
    draws?.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  /** A crowd of three agents in front of the camera, the third promoted (hidden). */
  const crowd = () => {
    const frame = new CrowdFrame(8, [archetype]);
    writeAgentRow(frame.f32, frame.u32, 0, 0, 0, 0, 0, 0, 0, 0.25, 0, 0, 0, 1, 1, 0, AGENT_FLAGS.CASTS);
    writeAgentRow(frame.f32, frame.u32, 1, 2, 0, 3, 1, 0, 0, 0.5, 0, 0, 1, 1, 1, 0, 0);
    writeAgentRow(frame.f32, frame.u32, 2, -2, 0, 3, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, AGENT_FLAGS.HIDDEN);
    frame.count = 3;
    crowdFramesOf(engine.world).add(frame);
    return frame;
  };

  /** Frames until the model's bakes have loaded and the kernels compiled. */
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      draws.sync(engine.world, camera);
      await new Promise((r) => setTimeout(r, 0));
    }
  };

  it("fills the port's origin and view test", () => {
    renderSpace(engine.world).moveTo(1024, 0, -2048);
    draws.sync(engine.world, camera);
    const frames = crowdFramesOf(engine.world);
    expect([...frames.origin]).toEqual([1024, 0, -2048]);
    // In front of the camera (render space (0, 1, 0) is world (1024, 1, −2048)); behind it, out of view.
    expect(frames.view!.inView(1024, 1, -2048)).toBe(true);
    expect(frames.view!.inView(1024, 1, -2048 - 30)).toBe(false);
    draws.sync(engine.world, null);
    expect(frames.view).toBeNull();
  });

  it("draws each archetype's skinned part and its impostor through carriers, culled, binned and given palettes", async () => {
    expect(meshesIfLoaded(MODEL)!.length).toBeGreaterThan(0);
    crowd();
    await settle();
    // One skinned carrier per material of the skinned part with its caster twin (T25), and the impostor card.
    expect(draws.carrierCount).toBe(3);
    const all = scene.meshes.filter((m) => draws.owns(drawableOf(m))) as Mesh[];
    expect(all.map((m) => m.name).sort()).toEqual([`crowd:${MODEL}:Body:0`, `crowd:${MODEL}:Body:0:caster`, `crowd:${MODEL}:impostor`]);
    const carriers = all.filter((m) => !m.name.endsWith(":caster"));
    expect(carriers.every((m) => m.material?.pluginManager?.getPlugin("MycoCrowdFill"))).toBe(true);

    // The rows went up: three, with the promoted one hidden.
    expect(draws.rows).toBe(3);
    const rows = gpu.u32(gpu.labelled("crowd agents")[0]!);
    expect(rows[2 * AGENT_WORDS.WORDS + AGENT_WORDS.ARCHETYPE]! >>> 16).toBe(AGENT_FLAGS.HIDDEN);
    expect(new Float32Array(rows.buffer)[AGENT_WORDS.WORDS]).toBe(2);
    // Each frame: the main view's culling, the range culling, the palettes; then each carrier's record gets its bin's
    // instance count and first instance.
    gpu.steps.length = gpu.copies.length = 0;
    draws.sync(engine.world, camera);
    const culling = ["mycoCrowdCull clear", "mycoCrowdCull", "mycoCrowdBinPrefix", "mycoCrowdCull scatter"];
    // The main view's, the range's, the casters' (T25).
    expect(gpu.steps).toEqual([...culling, ...culling, ...culling, "mycoCrowdPalette"]);
    // Records: the skinned carrier (bin 0), its twin (the casters' bin 0), the card (bin 1).
    expect(gpu.copies).toEqual([
      ["crowd bin arguments", 4, "crowd draw arguments", 4, 4],
      ["crowd bin arguments", 16, "crowd draw arguments", 16, 4],
      ["crowd caster arguments", 4, "crowd draw arguments", 20 + 4, 4],
      ["crowd caster arguments", 16, "crowd draw arguments", 20 + 16, 4],
      ["crowd bin arguments", 20 + 4, "crowd draw arguments", 40 + 4, 4],
      ["crowd bin arguments", 20 + 16, "crowd draw arguments", 40 + 16, 4],
    ]);
    // The records' own words: the index range of each carrier.
    const records = gpu.u32(gpu.labelled("crowd draw arguments").at(-1)!);
    const indexCount = carriers.find((m) => m.name.endsWith(":0"))!.subMeshes[0]!.indexCount;
    expect([records[0], records[2]]).toEqual([indexCount, 0]);
    expect([records[5], records[7]]).toEqual([indexCount, 0]);
    expect([records[10], records[12]]).toEqual([6, 0]);
    // The fill's table: the eye in render space, this frame's palette half.
    const table = gpu.f32(gpu.labelled("crowd table")[0]!);
    expect([table[0], table[1], table[2]].map((v) => Math.round(v! * 10) / 10 + 0)).toEqual([0, 1.6, -10]);
  });

  it("arms a carrier's draw with its record in the main view and with no instance in any other", async () => {
    crowd();
    await settle();
    const carrier = scene.meshes.find((m) => draws.owns(drawableOf(m)) && m.name.endsWith(":0")) as Mesh;
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    const drawArgs = gpu.labelled("crowd draw arguments").at(-1)!;
    expect(context.indirectDrawBuffer).toBe(drawArgs);
    expect(context.indirectDrawOffset).toBe(0);
    const card = scene.meshes.find((m) => draws.owns(drawableOf(m)) && m.name.endsWith(":impostor")) as Mesh;
    card.onBeforeDrawObservable.notifyObservers(card);
    expect(context.indirectDrawOffset).toBe(40);
    // Another camera (the scene view, a probe): no instance.
    scene.activeCamera = new FreeCamera("other", Vector3.Zero(), scene);
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    expect(context.indirectDrawBuffer).toBe(gpu.labelled("crowd no draw")[0]);
    expect(context.indirectDrawOffset).toBe(0);
  });

  it("moves rows the simulation wrote at the old origin into the new render space on a rebase", async () => {
    const frame = crowd();
    await settle();
    renderSpace(engine.world).moveTo(1024, 0, 0);
    draws.sync(engine.world, camera);
    const rows = new Float32Array(gpu.u32(gpu.labelled("crowd agents")[0]!).buffer);
    expect(rows[AGENT_WORDS.WORDS]).toBe(2 - 1024);
    // Last frame's rows, for motion vectors, moved alike.
    const previous = new Float32Array(gpu.u32(gpu.labelled("crowd previous agents")[0]!).buffer);
    expect(previous[AGENT_WORDS.WORDS]).toBe(2 - 1024);
    expect(frame.origin[0]).toBe(0); // the frame keeps the origin it was written at
  });

  it("is drawn by the mesh feature: synced with the main view's camera and listed in that view alone", async () => {
    crowd();
    GameObject.create("group").addComponent(LODGroup); // the visibility stage runs: the feature lists per view
    const service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    const feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    try {
      const ctx = { viewCamera: camera } as unknown as FeatureSyncContext;
      for (let i = 0; i < 20; i++) {
        engine.step(1 / 60);
        feature.sync(engine.world, ctx);
        await new Promise((r) => setTimeout(r, 0));
      }
      const owned = scene.meshes.filter((m) => m.name.startsWith("crowd:") && !m.name.endsWith(":caster")); // the fixture's own `draws` never synced: these are the feature's
      expect(owned.length).toBe(2);
      const other = new FreeCamera("other", Vector3.Zero(), scene);
      const view = (key: string, c: FreeCamera): FeatureView => {
        const visibility = makeView({ key, kind: "camera", position: [0, 1.6, -10], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 4, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
        return { view: viewFor(c), camera: c, visibility, result: service.select(visibility) };
      };
      const drawing = feature.prepareViews([view("main", camera), view("other", other)], null)!;
      expect(drawing).not.toBeNull();
      // The crowds' carriers are the feature's own: in the main view's list, in no other.
      expect(owned.every((m) => drawing.owns(drawableOf(m)))).toBe(true);
      const list = (i: number) => {
        const out: AbstractMesh[] = [];
        drawing.meshes(i, meshesInto(out));
        return out.filter((m) => m.name.startsWith("crowd:")).map((m) => m.name).sort();
      };
      expect(list(0)).toEqual(owned.map((m) => m.name).sort());
      expect(list(1)).toEqual([]);
      // The caster twin is among the frame's shadow casters (T25).
      const casters: AbstractMesh[] = [];
      feature.casters(meshesInto(casters));
      expect(casters.map((m) => m.name)).toContain(`crowd:${MODEL}:Body:0:caster`);
    } finally {
      feature.dispose();
    }
  });

  it("casts the agents marked to cast through caster twins: culled for casting, boxed over them, drawn in shadow passes alone", async () => {
    crowd();
    await settle();
    const twin = scene.meshes.find((m) => draws.owns(drawableOf(m)) && m.name.endsWith(":caster")) as Mesh;
    const carrier = scene.meshes.find((m) => draws.owns(drawableOf(m)) && m.name.endsWith(":0")) as Mesh;
    // The frame's casters are the twins; the views' lists are the carriers.
    const casters: AbstractMesh[] = [];
    draws.castersInto(casters);
    expect(casters).toEqual([twin]);
    const listed: AbstractMesh[] = [];
    draws.carriersInto(camera, listed);
    expect(listed).not.toContain(twin);
    // Its own material: the part's, with its own shadow-depth effect (the fill in it), and moving.
    expect(twin.material).not.toBe(carrier.material);
    expect(twin.material!.shadowDepthWrapper).toBeTruthy();
    expect(carrier.material!.shadowDepthWrapper).toBeFalsy();
    expect(shadowMoves(twin.material)).toBe(true);
    expect(twin.material!.pluginManager?.getPlugin("MycoCrowdFill")).toBeTruthy();
    // Its box is the one casting agent's capsule (radius 0.35, height 1.9), not the hidden one's nor the other's.
    twin.computeWorldMatrix(true);
    const box = twin.getBoundingInfo().boundingBox;
    const r = (v: Vector3) => [v.x, v.y, v.z].map((x) => Math.round(x * 100) / 100 + 0);
    expect([r(box.minimumWorld), r(box.maximumWorld)]).toEqual([[-0.35, 0, -0.35], [0.35, 1.9, 0.35]]);
    // The casters' culling bins only agents marked to cast.
    const params = gpu.u32(gpu.labelled("crowd caster params")[0]!);
    expect(params[CULL_PARAM_WORDS.FLAGS]! & CULL_FLAGS.CASTERS).toBe(CULL_FLAGS.CASTERS);
    // Out of a shadow pass the twin draws nothing; in one (a shadow generator's effect) it draws its record, and the
    // carrier nothing.
    const drawArgs = gpu.labelled("crowd draw arguments").at(-1)!;
    const none = gpu.labelled("crowd no draw")[0];
    twin.onBeforeDrawObservable.notifyObservers(twin);
    expect(context.indirectDrawBuffer).toBe(none);
    Object.assign(nullEngine, { _currentEffect: { defines: "#define SM_FLOAT 1\n#define SM_USEDISTANCE 0\n" } });
    twin.onBeforeDrawObservable.notifyObservers(twin);
    expect([context.indirectDrawBuffer, context.indirectDrawOffset]).toEqual([drawArgs, 20]);
    carrier.onBeforeDrawObservable.notifyObservers(carrier);
    expect(context.indirectDrawBuffer).toBe(none);
  });

  it("gives the caster's shadow-depth shader Babylon's normal bias on the WGSL world normal (`vertexOutputs.vNormalW`)", async () => {
    crowd();
    await settle();
    const twin = scene.meshes.find((m) => draws.owns(drawableOf(m)) && m.name.endsWith(":caster")) as Mesh;
    const material = twin.material!;
    const subMesh = twin.subMeshes[0]!;
    let vertex = "";
    const create = nullEngine.createEffect.bind(nullEngine);
    vi.spyOn(nullEngine, "createEffect").mockImplementation(((source: { vertexSource?: string }, ...rest: unknown[]) => {
      // The shadow-depth effect: the wrapper's, made from the depth material's WGSL with the shadow map's code put in.
      if (source.vertexSource?.includes("#include<shadowMapVertex")) vertex = source.vertexSource;
      return (create as (...args: unknown[]) => unknown)(source, ...rest);
    }) as never);
    // A cascade with a normal bias (the Light's default 0.02 m): `SM_NORMALBIAS 1` reads the world normal.
    const generator = { getShadowMap: () => ({}) } as never;
    for (let tries = 0; vertex === "" && !material.shadowDepthWrapper!.isReadyForSubMesh(subMesh, ["#define SM_FLOAT 1", "#define SM_NORMALBIAS 1", "#define SM_DIRECTIONINLIGHTDATA 1"], generator, true, 0); tries++) {
      if (tries >= 200) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(vertex).not.toBe("");
    // In WGSL the world normal is the varying `vertexOutputs.vNormalW`; a bare `vNormalW` is unresolved there.
    expect(vertex).toContain("#include<shadowMapVertexNormalBias>(vNormalW,vertexOutputs.vNormalW)");
    expect(vertex).not.toMatch(/#include<shadowMapVertexNormalBias>\s*\n/);
    const effect = material.shadowDepthWrapper!.getEffect(subMesh, generator, 0)!.effect!;
    for (let tries = 0; !effect.isReady() && !effect.getCompilationError(); tries++) {
      if (tries >= 200) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    // The expanded shader: every read of the world normal names the varying.
    const bias = effect.vertexSourceCode.split("\n").filter((line) => /ndlSM|normalBiasSM/.test(line)).join("\n");
    expect(bias).toContain("ndlSM");
    const reads = bias.match(/(?:vertexOutputs\.)?\bvNormalW\b/g) ?? [];
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((r) => r === "vertexOutputs.vNormalW")).toBe(true);
  });

  it("binds everything the caster's shadow-depth shader reads when a shadow generator draws it", async () => {
    // Babylon's WebGPU contexts, as far as a bind writes them: a draw context's buffers and a material context's textures,
    // made current by the draw wrapper an effect is enabled with.
    type Ctx = { buffers: Record<string, unknown>; textures: Record<string, unknown> };
    const made = () => {
      const c = { buffers: {}, textures: {}, samplers: {}, setBuffer: (n: string, b: unknown) => void ((c.buffers as Record<string, unknown>)[n] = b), setTexture: (n: string, t: unknown) => void ((c.textures as Record<string, unknown>)[n] = t), reset: () => void (c.buffers = {}), dispose: () => {} };
      return c;
    };
    const e = nullEngine as unknown as Record<string, unknown> & { _currentDrawContext: Ctx; _currentMaterialContext: Ctx };
    (e._features as { useUBOBindingCache: boolean }).useUBOBindingCache = false; // each WebGPU draw binds its own
    // Uniform blocks, as WebGPU has them (the lights' and the materials' made from here on).
    Object.defineProperty(nullEngine, "supportsUniformBuffers", { get: () => true, configurable: true });
    let blocks = 0;
    e.createUniformBuffer = () => ({ block: ++blocks, references: 1, capacity: 0 });
    e.createDynamicUniformBuffer = () => ({ block: ++blocks, references: 1, capacity: 0 });
    e.updateUniformBuffer = () => {};
    e.bindUniformBuffer = () => {};
    e._releaseBuffer = () => true;
    e.createDrawContext = made;
    e.createMaterialContext = made;
    const enable = nullEngine.enableEffect.bind(nullEngine);
    e.enableEffect = (w: { drawContext?: Ctx; materialContext?: Ctx } | null) => {
      if (w?.drawContext) e._currentDrawContext = w.drawContext;
      if (w?.materialContext) e._currentMaterialContext = w.materialContext;
      enable(w as never);
    };
    e.bindUniformBufferBase = (buffer: unknown, _at: unknown, name: string) => void ((e._currentDrawContext as unknown as { setBuffer(n: string, b: unknown): void }).setBuffer(name, buffer));
    e.setStorageBuffer = (name: string, buffer: { getBuffer(): unknown } | null) => void (e._currentDrawContext as unknown as { setBuffer(n: string, b: unknown): void }).setBuffer(name, buffer?.getBuffer());
    const setTexture = nullEngine.setTexture.bind(nullEngine);
    e.setTexture = (channel: number, uniform: unknown, texture: unknown, name: string) => {
      (e._currentMaterialContext as unknown as { setTexture(n: string, t: unknown): void }).setTexture(name, texture);
      setTexture(channel, uniform as never, texture as never, name);
    };
    const sun = new DirectionalLight("sun", new Vector3(0, -1, 0.2), scene);
    new PointLight("lamp", new Vector3(0, 3, 0), scene);
    crowd();
    await settle();
    const twin = scene.meshes.find((m) => draws.owns(drawableOf(m)) && m.name.endsWith(":caster")) as Mesh;
    const subMesh = twin.subMeshes[0]!;
    // The twin as another pass sees it (a pass that lists it draws it with no instance): its lit effect, there.
    const engineWithPasses = nullEngine as unknown as { currentRenderPassId: number; createRenderPassId(name: string): number };
    engineWithPasses.currentRenderPassId = engineWithPasses.createRenderPassId("another pass");
    for (let tries = 0; !twin.isReady(true); tries++) {
      if (tries >= 200) throw new Error("the caster's material never became ready");
      await new Promise((r) => setTimeout(r, 5));
    }
    // The shadow map's own pass (a cascade with the Light's default normal bias).
    engineWithPasses.currentRenderPassId = engineWithPasses.createRenderPassId("shadow map");
    const generator = new ShadowGenerator(256, sun);
    generator.normalBias = 0.02;
    for (let tries = 0; !generator.isReady(subMesh, true, false); tries++) {
      if (tries >= 200) throw new Error("the caster's shadow draw never became ready");
      await new Promise((r) => setTimeout(r, 5));
    }
    const depth = twin.material!.shadowDepthWrapper!.getEffect(subMesh, generator, engineWithPasses.currentRenderPassId)!.effect!;
    // A depth-only shader: none of the lights' blocks, the environment's maps or the decal buffer, which the shadow pass
    // has nothing to bind for (the lit shader's, wrapped, declared them all and a WebGPU frame threw).
    expect(depth.getUniformBuffersNames().filter((n) => /^Light\d/.test(n))).toEqual([]);
    expect(depth.defines.split("\n").filter((d) => /^#define (LIGHT\d|ENVIRONMENTBRDF|REFLECTION|MYCO_DBUFFER_READ)\b/.test(d))).toEqual([]);
    // Drawn by the shadow generator: the draw holds the crowd's buffers (the fill reads the agents and their skinning).
    let drawn: string[] | null = null;
    const snap = () => void (drawn ??= Object.keys(e._currentDrawContext.buffers));
    vi.spyOn(nullEngine, "drawElementsType").mockImplementation(snap);
    vi.spyOn(nullEngine, "drawArraysType").mockImplementation(snap);
    // NullEngine's program holds no uniforms: the effect's loose setters write nothing; its pipeline is named as WebGPU's.
    const proto = Object.getPrototypeOf(depth) as Record<string, unknown>;
    const setters = depth as unknown as Record<string, () => unknown>;
    for (const k of Object.getOwnPropertyNames(proto)) if (/^set(?!Texture)[A-Z]/.test(k) && typeof proto[k] === "function") vi.spyOn(setters, k).mockImplementation(() => depth);
    Object.assign(depth.getPipelineContext()!, { shaderProcessingContext: { textureNames: [], samplerNames: [] }, uniformBuffer: { _uniformLocations: { biasAndScaleSM: 0 } } });
    scene.incrementRenderId();
    (generator as unknown as { _renderSubMeshForShadowMap(s: unknown, t: boolean): void })._renderSubMeshForShadowMap(subMesh, false);
    expect(drawn).not.toBeNull();
    for (const b of CROWD_FILL_BINDINGS) expect(drawn).toContain(b.name);
    generator.dispose();
  });

  it("allocates nothing in a steady frame (rows, cullings, casters' box, palettes, copies)", async () => {
    const frame = crowd();
    await settle();
    // A quiet device from here: what the fake records would be counted as the draws' allocations.
    Object.assign(gpu.device.queue, { writeBuffer: () => {} });
    Object.assign(gpu.encoder, { copyBufferToBuffer: () => {} });
    gpu.steps.push = () => 0;
    let t = 0;
    const run = (): void => {
      frame.f32[0] = Math.sin(t++) * 0.01; // the casting agent walks: its box moves
      draws.sync(engine.world, camera);
    };
    for (let i = 0; i < 5000; i++) run();
    expect(await steadyAllocations(/crowdDraws\.ts|crowds\/(agents|shadows|culling|palette|view|fill)\.ts/, run, { tries: 40 })).toEqual([]);
  });
});
