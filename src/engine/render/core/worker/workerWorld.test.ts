// Task W12b: a World whose core is in a worker draws its cluster meshes and hides what its occluders cover, as one drawn
// on the page does: the page half as it is (`PageFrame`, the engine's row writers over the page-side module) and the
// worker's own logic (`WorkerCore` over the core's null-device build), each frame's packet and uploads handed from one
// to the other with nothing between. A replaced device and a worker started in another's place are sent the records,
// the pages and the declarations again, once; a page module that died has the worker let go of what it declared.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { World } from "../../../core/World";
import { World as WorldClass } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { ClusterMesh } from "../../../models/clusters/types";
import type { LodSource } from "../../../models/lod/generate";
import type { ModelMesh } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { PASS_NAME_GEOMETRY, STATUS_OK } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { CoreHost } from "../CoreHost";
import type { ClusterCalls, PassCalls } from "../CoreMemory";
import type { PassSpec } from "../../feature/passes";
import { registerRowWriter } from "../frame/hooks";
import { HostPasses } from "../frame/hostPasses";
import { shaderRegistry } from "../frame/shaderRegistry";
import type { HostBuffers } from "../HostBuffers";
import "../frame/parts";
import type { PacketSink } from "./packetFeed";
import { workerClock } from "./pacing";
import { PageFrame } from "./pageFrame";
import { WORKER_PROTOCOL, type FromWorker, type Upload } from "./protocol";
import { WorkerCore } from "./WorkerCore";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

type Framed = Extract<FromWorker, { type: "framed" }>;
const GRID = { width: 800, height: 450, pixelRatio: 1 };
const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

const sink: PacketSink = { sending: () => true, mostInFlight: 2, buffer: (length) => new ArrayBuffer(Math.max(length, 1 << 16)) };

/** An n × n quad grid over [-1, 1]² with a height that waves, so its levels simplify with an error. */
function bumpy(n: number): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  for (let v = 0; v < side * side; v++) {
    const x = v % side, z = Math.floor(v / side);
    positions.set([(x / n) * 2 - 1, 0.05 * Math.sin(x * 0.7) * Math.cos(z * 0.9), (z / n) * 2 - 1], v * 3);
    normals.set([0, 1, 0], v * 3);
    uvs.set([x / n, z / n], v * 2);
  }
  const indices: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, b = a + 1, c = a + side;
      indices.push(a, c, b, b, c, c + 1);
    }
  }
  return { streams: { positions, normals, uvs, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: Uint32Array.from(indices), groups: [] };
}

let built: { source: LodSource; mesh: ClusterMesh } | null = null;

/** `grid.glb`: the grid as one model mesh, with the cluster mesh the builder makes of it. */
async function injectGrid(): Promise<ClusterMesh> {
  if (built === null) {
    const source = bumpy(48);
    built = { source, mesh: (await buildClusterMesh(source, { maxError: 0, attributes: true, minTriangles: 0 }))! };
  }
  const { source, mesh } = built;
  const { meshesIfLoaded } = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
  const sphere = meshesIfLoaded("builtin:sphere")![0]!;
  const { positions, normals, uvs } = source.streams;
  const grid = { ...sphere, name: "grid", data: { ...sphere.data, positions, normals, uvs, indices: source.indices, groups: [] } } as ModelMesh & { lods?: unknown };
  grid.lods = {
    levels: [{ mesh: grid, error: 0, drawError: 0, triangles: source.indices.length / 3 }],
    occluder: null,
    bounds: [-1, -0.05, -1, 1, 0.05, 1],
    pixelError: 1,
    clusters: { key: "test", mesh },
  };
  injected.set("grid.glb", [grid]);
  return mesh;
}

let warn: ReturnType<typeof vi.spyOn>;
let tier = "";
const ends: (() => unknown)[] = [];

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  // (`fade.material.json`: white at alpha 0.5 on an `auto` surface, which blends)
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "fade.material.json": { format: "myco.material@1", color: "#ffffff80" } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  injected.clear();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.restoreAllMocks();
});

/**
 * The camera. `occlusionCulling` is its own: off (the default here), no view is culled on the GPU (task F25), whose
 * draws of a plain mesh are indirect ones the null device logs with no count; on, the view occludes, and what its
 * occluders leave of its opaque meshes is the GPU's to cull.
 */
function camera(occlusionCulling = false): void {
  const node = GameObject.create("camera");
  node.transform!.position.set(0, 1, -4);
  node.transform!.eulerAngles = [0.2, 0, 0];
  node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200, occlusionCulling } as never);
}

function cube(name: string, z: number, scale: number, material?: string): GameObject {
  const node = GameObject.create(name);
  node.transform!.position.set(0, 0, z);
  node.transform!.scale.set(scale, scale, scale);
  node.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false, ...(material ? { material } : {}) } as never);
  return node;
}

/** A worker's logic, presenting on the null device, and what it said; its core, whose calls a test watches. */
async function startWorker() {
  const create = CoreHost.create.bind(CoreHost), made: CoreHost[] = [];
  const spy = vi.spyOn(CoreHost, "create").mockImplementation(async (feeds, options) => {
    const host = await create(feeds, options);
    made.push(host);
    return host;
  });
  const said: FromWorker[] = [];
  const core = new WorkerCore((m) => void said.push({ ...m }), workerClock());
  await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
  await core.handle({ type: "canvas", canvas: null, width: GRID.width, height: GRID.height });
  spy.mockRestore();
  ends.push(() => core.handle({ type: "dispose" }));
  return { core, said, host: made[0]! };
}

/** The World drawn by a worker: `frames(n)` answers what the last of `n` frames said, and `sent` holds every frame's uploads. */
async function drive(world: World) {
  const page = (await PageFrame.start({ settings: world.settings, pixelGrid: () => GRID, world: () => world, sink, disposal: new Promise(() => {}), restarted: () => {}, gaveUp: () => {} }))!;
  ends.push(() => page.dispose());
  let n = 0;
  const sent: Upload[][] = [];
  const driven = {
    page,
    sent,
    worker: await startWorker(),
    /** One frame of the page's: null while it builds none. */
    async frame(): Promise<Framed | null> {
      n++;
      page.sync(world);
      const { packet, uploads } = page.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] });
      if (!packet) return null;
      const list = [...(uploads?.uploads ?? [])];
      sent.push(list);
      await driven.worker.core.handle({ type: "frame", id: n, buffer: packet.buffer.slice(0), length: packet.length, width: GRID.width, height: GRID.height, uploads: list.length ? list : null, answers: null, spares: null });
      page.sent(n);
      for (let k = 0; k < 4; k++) await tick();
      page.meshesAnswered(n, null);
      page.drew(n, 0);
      return driven.worker.said.filter((m): m is Framed => m.type === "framed").at(-1)!;
    },
    async frames(count: number): Promise<Framed> {
      let last: Framed | null = null;
      for (let i = 0; i < count; i++) last = (await driven.frame()) ?? last;
      expect([last!.status, last!.dropped, last!.hostRefusals]).toEqual([STATUS_OK, false, 0]);
      return last!;
    },
  };
  return driven;
}

const kinds = (sent: readonly Upload[][], kind: Upload["kind"]): Upload[] => sent.flat().filter((u) => u.kind === kind);

/** The geometry pass's draws: the grid's plain ones, and the bins' indirect ones (logged without a count). */
function drawn(framed: Framed): { plain: number; bins: number } {
  const draws = (framed.draws ?? []).filter((d) => d.passName === PASS_NAME_GEOMETRY);
  return { plain: draws.filter((d) => d.indexed && d.count === built!.source.indices.length).length, bins: draws.filter((d) => !d.indexed && d.count === 0).length };
}

/** The models and pages the worker core's cluster store holds. */
function store(host: CoreHost): { models: number; pages: number } {
  const memory = host.memory, words = new Uint8Array(48), at = (coreBuffers(host) as HostBuffers).staged(words);
  (memory.call as ClusterCalls).cluster_state(at, words.byteLength);
  memory.sync();
  return { pages: memory.data.getUint32(at + 4, true), models: memory.data.getUint32(at + 8, true) };
}

/**
 * Frames until the bins draw in both phases (`most` at most); the last frame. Not a count of frames: the core starts
 * two pipelines a frame, and one a frame for the thirty after a frame that came over 100 ms late by the clock
 * (`performance.now()`; `render-core`'s `pipeline/pacing.rs`). The bins' kernels are made by the fifth frame at two a
 * frame and by the seventh at one, so a case that asked after six frames failed whenever one of its first frames was
 * late, which a machine running every test file at once makes them (task F25c found it).
 */
async function untilBins(d: Awaited<ReturnType<typeof drive>>, most = 40): Promise<Framed> {
  let last = await d.frames(1);
  for (let i = 1; i < most && drawn(last).bins < 2; i++) last = await d.frames(1);
  return last;
}

describe("a World's cluster meshes, its core in a worker (W12b)", { timeout: 60_000 }, () => {
  it("are drawn by their bins after a frame that came late too: the kernels are started one a frame then", async () => {
    await injectGrid();
    const world = WorldClass.require();
    camera();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const d = await drive(world);
    await d.frames(1);
    // the second frame begins more than 100 ms after the first: the core's budget is one pipeline a frame from it
    for (const t = performance.now(); performance.now() - t < 120; );
    const late = await d.frames(5);
    expect(drawn(late)).toEqual({ plain: 0, bins: 0 }); // (six frames in: drawn by now at two a frame)
    expect(drawn(await untilBins(d))).toEqual({ plain: 0, bins: 2 });
  });

  it("are drawn by their bins, with every page in, and go from the worker's core with their last renderer", async () => {
    const mesh = await injectGrid();
    const world = WorldClass.require();
    camera();
    const grid = GameObject.create("grid");
    grid.addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const d = await drive(world);
    expect(drawn(await untilBins(d))).toEqual({ plain: 0, bins: 2 }); // (the bin, once a phase, as on the page)
    expect(store(d.worker.host)).toEqual({ models: 1, pages: mesh.pages.count });
    expect([kinds(d.sent, "clusterRecords").length, kinds(d.sent, "clusterPage").length]).toEqual([1, mesh.pages.count]);

    GameObject.destroy(grid);
    world.applyDestroys();
    await d.frames(4);
    expect(kinds(d.sent, "clusterRecordsFree")).toHaveLength(1);
    expect(store(d.worker.host)).toEqual({ models: 0, pages: 0 });
  });

  it("are sent again, records and pages, once, to a worker started in another's place, and drawn there", async () => {
    const mesh = await injectGrid();
    const world = WorldClass.require();
    camera();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const d = await drive(world);
    await d.frames(6);
    d.sent.length = 0;
    await d.worker.core.handle({ type: "dispose" });
    d.worker = await startWorker();
    d.page.deviceReplaced();
    await d.frames(8);
    expect(drawn(await untilBins(d))).toEqual({ plain: 0, bins: 2 });
    expect([kinds(d.sent, "clusterRecords").length, kinds(d.sent, "clusterPage").length]).toEqual([1, mesh.pages.count]);
    expect(store(d.worker.host)).toEqual({ models: 1, pages: mesh.pages.count });
    // the same worker, whose core kept the records: replaced by what is sent, not doubled
    d.sent.length = 0;
    expect(d.worker.host.attachNullDevice()).toBe(STATUS_OK);
    d.page.deviceReplaced();
    await d.frames(8);
    expect(drawn(await untilBins(d))).toEqual({ plain: 0, bins: 2 });
    expect([kinds(d.sent, "clusterRecords").length, kinds(d.sent, "clusterPage").length]).toEqual([1, mesh.pages.count]);
    expect(store(d.worker.host)).toEqual({ models: 1, pages: mesh.pages.count });
  });
});

describe("the page's steady frame of a World with cluster meshes and occluders (W12b)", () => {
  it("allocates nothing where their bytes cross, and sends nothing", { timeout: 120_000 }, async () => {
    await injectGrid();
    const world = WorldClass.require();
    camera();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const moving = cube("cube", 2, 1);
    const d = await drive(world);
    await d.frames(6);
    let n = 100, uploads = 0;
    const frame = (): void => {
      n++;
      moving.transform!.position.y = (n & 1) * 0.5;
      d.page.sync(world);
      if (d.page.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }).uploads) uploads++;
      d.page.sent(n);
      d.page.meshesAnswered(n, null);
      d.page.drew(n, 0);
    };
    for (let i = 0; i < 400; i++) frame();
    expect(await steadyAllocations(/render\/core\/(worker\/pageCalls|frame\/clusterRows|Occluders)\.ts/, frame, { tries: 40 })).toEqual([]);
    expect(uploads).toBe(0);
  });
});

describe("what a row writer registers and declares, its core in a worker (W12b)", { timeout: 60_000 }, () => {
  const KERNEL = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(16) fn fill(@builtin(global_invocation_id) id: vec3u) { data[id.x] = id.x; }
`;
  const fill: PassSpec = {
    name: "fill",
    kind: "compute",
    phase: "geometry",
    reads: [],
    writes: [{ kind: "buffer", name: "fill.data", bytes: 256, lifetime: "persistent" }],
    module: KERNEL,
    entry: "fill",
    size: "view",
    dispatch: { kind: "fixed", x: 4, y: 1, z: 1 },
  };

  it("is in the worker's core with the next frame, and again, once, in that of a worker started in another's place", async () => {
    let host: CoreHost | null = null;
    ends.push(registerRowWriter(() => (context) => ((host = context.host), { sync: () => {} })));
    const world = WorldClass.require();
    camera();
    cube("cube", 2, 1);
    const d = await drive(world);
    await d.frames(1);
    const passes = new HostPasses(() => host!, () => {});
    passes.declare(fill);
    shaderRegistry(host!).featureBit("SNOW"); // (so that the plugin's feature has not the bit a core gives first)
    expect(shaderRegistry(host!).registerPlugin({ owner: "wind", slots: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= 0.25;" }] }, "WIND")).toBe(true);
    const bit = shaderRegistry(host!).featureBit("WIND");
    const inWorker = (): { ran: number; bit: number } => {
      const ran = (d.worker.host.memory.call as PassCalls).pass_ran(1) >>> 0;
      return { ran, bit: shaderRegistry(d.worker.host).featureBit("WIND") };
    };
    await d.frames(4);
    expect(inWorker()).toEqual({ ran: 1, bit });

    d.sent.length = 0;
    await d.worker.core.handle({ type: "dispose" });
    d.worker = await startWorker();
    d.page.deviceReplaced();
    await d.frames(5);
    expect(inWorker()).toEqual({ ran: 1, bit });
    expect([kinds(d.sent, "hostPass").length, kinds(d.sent, "plugin").length]).toEqual([1, 1]);
    passes.dispose();
  });
});

describe("a World's occluders, its core in a worker (W12b)", { timeout: 60_000 }, () => {
  /**
   * A wall before a camera that occludes and a small cube behind it: the instances drawn, all views together. The
   * small cube is opaque or blends (`fade.material.json`): what the occluders hide is listed in no view, whether its
   * batch is the GPU's to cull (an opaque one, task F25) or not (a blended one): the GPU tests what the occluders
   * left (task F25c, ruling R147).
   */
  async function wall(material?: string) {
    const world = WorldClass.require();
    camera(true);
    const front = cube("wall", 4, 6), hidden = cube("hidden", 12, 0.5, material);
    return { world, front, hidden, d: await drive(world) };
  }

  it.each([
    ["an opaque cube, the GPU's to cull", undefined],
    ["a blended cube", "fade.material.json"],
  ])("hide what they cover (%s) from the frame that names them on, and nothing once the wall is gone", async (_, material) => {
    const { world, front, d } = await wall(material);
    expect((await d.frames(1)).instances).toBe(1);
    expect((await d.frames(3)).instances).toBe(1);
    // one geometry the two share, an occluder each, once
    expect(kinds(d.sent, "occluder").map((u) => u.kind === "occluder" && u.what)).toEqual(["geometry", "occluder", "occluder"]);
    GameObject.destroy(front);
    world.applyDestroys();
    expect((await d.frames(3)).instances).toBe(1);
    expect(kinds(d.sent, "occluderFree")).toHaveLength(1);
  });

  it("are declared again, once, to a worker started in another's place, and hide there", async () => {
    const { d } = await wall();
    await d.frames(3);
    d.sent.length = 0;
    await d.worker.core.handle({ type: "dispose" });
    d.worker = await startWorker();
    d.page.deviceReplaced();
    expect((await d.frames(4)).instances).toBe(1);
    expect(kinds(d.sent, "occluder")).toHaveLength(3);
  });

  it("are freed in the worker when the page's module dies, and declared by the next one", async () => {
    let trap = false;
    const stop = registerRowWriter(() => (context) => ({
      sync: () => {},
      write: () => {
        if (!trap) return;
        trap = false;
        context.host.memory.call.plan_views(0xffff_ff00, 1);
      },
    }));
    ends.push(stop);
    const { world, hidden, d } = await wall();
    await d.frames(3);
    d.sent.length = 0;
    trap = true;
    expect(await d.frame()).toBeNull();
    GameObject.destroy(hidden); // meanwhile: the next module has one renderer to declare, under the first id again
    world.applyDestroys();
    for (let i = 0; i < 8; i++) await tick();
    expect((await d.frames(4)).instances).toBe(1);
    expect(kinds(d.sent, "occluder")).toMatchObject([{ what: "geometry", id: 1 }, { what: "occluder", id: 1 }]);
    expect(kinds(d.sent, "occluderFree")).toEqual([{ kind: "occluderFree", what: "occluder", id: 2 }]);
    expect(warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("reported an error"))).toEqual([]);
  });
});
