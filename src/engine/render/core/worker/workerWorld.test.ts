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
import { CLUSTER_PAGE, PASS_NAME_GEOMETRY, PIPELINE_DONE, STATUS_OK } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import type { ClusterCalls, PassCalls } from "../CoreMemory";
import type { PassSpec } from "../../feature/passes";
import { registerRowWriter } from "../frame/hooks";
import { HostPasses } from "../frame/hostPasses";
import { shaderRegistry } from "../frame/shaderRegistry";
import type { HostBuffers } from "../HostBuffers";
import { keyRangeLabel } from "../passNames";
import "../frame/parts";
import type { FrameAnswers } from "./protocol";
import { drive as driveIt, kinds, tick, type Driven, type Framed } from "./workerDrive.testSupport";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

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

const drive = (world: World): Promise<Driven> => driveIt(world, ends);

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
 * (`performance.now()`; `render-core`'s `pipeline/pacing.rs`). The mesh is drawn plain until every cluster kernel is made (K57), so a case that asked after a
 * few frames failed whenever one of its first frames was late, which a machine running every test file at once makes
 * them (task F25c found it).
 */
async function untilBins(d: Driven, most = 200): Promise<Framed> {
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
    await d.another();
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

/** Words of `cluster_state`: the store's last refusal plus one, and that for bytes that wait for the core's next frame. */
const STATE_REFUSAL = 10, STAGING_FULL = 8;

describe("what the worker's core says of a World's clusters (W12b, protocol 13)", { timeout: 60_000 }, () => {
  async function world(): Promise<{ d: Driven; mesh: ClusterMesh; page: CoreHost }> {
    const mesh = await injectGrid();
    camera();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    let page: CoreHost | null = null;
    ends.push(registerRowWriter(() => (context) => ((page = context.host), { sync: () => {} })));
    return { d: await drive(WorldClass.require()), mesh, page: page! };
  }
  /** What the worker's core counted in `cluster_state`, by word, in place of the null device's, which reads no marks back. */
  function says(host: CoreHost, words: Readonly<Record<number, number>>, also: () => void = () => {}): void {
    const calls = host.memory.call as ClusterCalls, state = calls.cluster_state.bind(calls);
    vi.spyOn(calls, "cluster_state").mockImplementation((at, length) => {
      const lost = state(at, length), view = new Uint32Array(host.memory.memory.buffer, at, length >>> 2);
      for (const [word, value] of Object.entries(words)) if (Number(word) < view.length) view[Number(word)] = value;
      also();
      return lost;
    });
  }

  it("the marks its frames read back reach the page's rows, whose streaming asks for what they wanted", async () => {
    const { d, mesh, page } = await world();
    await d.until(() => !d.page.waiting());
    const { host } = d.worker;
    // (words 6 and 8 of the state: the marks' frame, and the pages they wanted)
    says(host, { 6: 5, 8: 1 }, () => {
      const there = host.table(CLUSTER_PAGE);
      there.wanted[2] = there.drawn[1] = 5;
    });
    await d.until(() => page.table(CLUSTER_PAGE).wanted[2] === 5);
    const here = page.table(CLUSTER_PAGE);
    expect([here.drawn[1], here.wanted[1]]).toEqual([5, 0]);
    expect(kinds(d.sent, "clusterPage")).toHaveLength(mesh.pages.count); // (all of it is in: nothing to send)
  });

  it("a pool its core lost is filled again, the records kept", async () => {
    const { d, mesh } = await world();
    await untilBins(d);
    d.sent.length = 0;
    says(d.worker.host, { 0: 1 });
    await d.until(() => kinds(d.sent, "clusterPage").length !== 0);
    await d.frames(4);
    expect([kinds(d.sent, "clusterRecords").length, kinds(d.sent, "clusterPage").length]).toEqual([0, mesh.pages.count]);
    expect(store(d.worker.host)).toEqual({ models: 1, pages: mesh.pages.count });
  });

  it("a mesh whose records it refuses is drawn by its plain mesh, as on the page", async () => {
    const { d } = await world();
    const records = vi.spyOn(d.worker.host.memory.call as ClusterCalls, "cluster_records").mockReturnValue(0);
    let last: Framed | null = null;
    for (let i = 0; i < 40 && (last === null || drawn(last).plain === 0); i++) last = (await d.frame()) ?? last;
    expect([last!.status, drawn(last!)]).toEqual([STATUS_OK, { plain: 1, bins: 0 }]);
    expect(records.mock.calls.filter((c) => c[2] !== 0)).toHaveLength(1);
    expect(warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("records did not reach the render core"))).toHaveLength(1);
    for (let i = 0; i < 40 && d.page.waiting(); i++) await d.frame();
    expect(d.page.waiting(), "nothing is waited for").toBe(false);
  });

  /**
   * A World whose grid is drawn plain, then gets a second one, a metre to the side, whose model mesh has its clusters by
   * then: what a frame draws of the two by the plain mesh, instances told apart from none.
   */
  async function second(): Promise<{ d: Driven; add: () => void; plain: (framed: Framed) => number }> {
    await injectGrid();
    const grid = injected.get("grid.glb")![0] as { lods?: unknown }, { lods } = grid;
    grid.lods = undefined;
    camera();
    const renderer = (x: number): void => {
      const node = GameObject.create("grid");
      node.transform!.position.set(x, 0, 0);
      node.addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    };
    renderer(0);
    const d = await drive(WorldClass.require());
    const plain = (framed: Framed): number => (framed.draws ?? []).filter((draw) => draw.passName === PASS_NAME_GEOMETRY && draw.count === built!.source.indices.length).reduce((sum, draw) => sum + draw.instances, 0);
    await d.until((framed) => plain(framed) === 1);
    await d.until(() => !d.page.waiting());
    return { d, add: () => ((grid.lods = lods), renderer(1)), plain };
  }
  /** Frames (refusals among their answers) until `ready`, 200 at most; what each drew by `plain`. */
  async function drew(d: Driven, plain: (framed: Framed) => number, ready: () => boolean): Promise<number[]> {
    const counts: number[] = [];
    for (let i = 0; i < 200; i++) {
      const framed = (await d.frame())!;
      expect(framed.status).toBe(STATUS_OK);
      counts.push(plain(framed));
      if (ready()) return counts;
    }
    throw new Error("what was waited for did not come in 200 frames");
  }

  it("a mesh whose records it refuses is drawn plain from its first frame: none has neither (K57)", async () => {
    const { d, add, plain } = await second();
    const records = vi.spyOn(d.worker.host.memory.call as ClusterCalls, "cluster_records").mockReturnValue(0);
    add();
    const refused = await drew(d, plain, () => records.mock.calls.some((c) => c[2] !== 0));
    expect([...refused, ...(await drew(d, plain, () => !d.page.waiting()))].filter((n) => n !== 2)).toEqual([]);
  });

  it("a mesh whose coarsest page it has no room for, found after the page waited, is drawn plain throughout (K57)", async () => {
    const { d, add, plain } = await second();
    const page = vi.spyOn(d.worker.host.memory.call as ClusterCalls, "cluster_page").mockReturnValue(0);
    // (the bytes wait for the core's next frame, then it has no room)
    const words: Record<number, number> = { [STATE_REFUSAL]: STAGING_FULL };
    says(d.worker.host, words);
    add();
    const waited = await drew(d, plain, () => page.mock.calls.length > 4);
    words[STATE_REFUSAL] = 0;
    const refused = await drew(d, plain, () => kinds(d.sent, "clusterPageFree").length !== 0 && !d.page.waiting()); // (heard: taken out)
    expect([...waited, ...refused].filter((n) => n !== 2)).toEqual([]);
  });

  it("a mesh whose bytes it took is drawn by its clusters on the frames the page asks for: the word that they are in brings one (K57)", async () => {
    const { d, add, plain } = await second();
    add();
    const counts: number[] = [];
    do counts.push(plain((await d.frame())!));
    while (d.page.waiting() && counts.length < 200);
    expect([counts[0], counts.at(-1)]).toEqual([2, 1]);
    expect(drawn(await untilBins(d)).bins).toBeGreaterThan(0);
  });

  /** The cluster kernels of a tier with sun cascades: four for the views, four for the shadow views, five for what the late cull uncovers. */
  const KERNELS = 13;
  /** Frames until one draws bins: what each drew by the plain mesh and by bins, and how many of the kernels its worker's core had made by its end. */
  async function untilClustered(d: Driven, plain: (framed: Framed) => number): Promise<{ plain: number; bins: number; kernels: number }[]> {
    const frames: { plain: number; bins: number; kernels: number }[] = [], made = new Set<number>();
    const { host } = d.worker, read = host.readResults.bind(host);
    // (heard as the worker hears them: it lets them go in the frame)
    const heard = vi.spyOn(host, "readResults").mockImplementation((visit) =>
      read((opcode, data, at) => {
        visit(opcode, data, at);
        if (opcode !== PIPELINE_DONE.opcode || data.getUint32(at + PIPELINE_DONE.fields.status.offset, true) !== STATUS_OK) return;
        const key = data.getUint32(at + PIPELINE_DONE.fields.keyHash.offset, true);
        if (/^clusters(Early|Late)$/.test(keyRangeLabel(key >>> 24))) made.add(key);
      }),
    );
    try {
      while (frames.length < 300) {
        const framed = (await d.frame())!;
        expect(framed.status).toBe(STATUS_OK);
        const { bins } = drawn(framed);
        frames.push({ plain: plain(framed), bins, kernels: made.size });
        if (bins !== 0) return frames;
      }
    } finally {
      heard.mockRestore();
    }
    throw new Error("no bin was drawn in 300 frames");
  }

  it("a mesh is drawn plain in every frame until the worker's core has made its cluster kernels, and by its clusters alone from then on (K57)", async () => {
    const { d, add, plain } = await second();
    add();
    const frames = await untilClustered(d, plain), waiting = frames.filter((f) => f.kernels < KERNELS);
    expect(waiting.length).toBeGreaterThan(3);
    expect(waiting.filter((f) => f.plain !== 2 || f.bins !== 0)).toEqual([]);
    expect(frames.at(-1)).toMatchObject({ plain: 1, kernels: KERNELS });
    // FX35: nor is it drawn by neither once the kernels are made, while its bin's own pipelines are (the worker's
    // core is asked for them while the mesh is plain, and the page waits for its answer that none is left to make)
    expect(frames.filter((f) => !(f.plain === 2 && f.bins === 0) && !(f.plain === 1 && f.bins !== 0))).toEqual([]);
  });

  it("and so again in a worker started in its place, and on another device of the same worker (K57)", async () => {
    const { d, add, plain } = await second();
    add();
    await untilClustered(d, plain);
    const replaced = [
      () => d.another(),
      () => {
        expect(d.worker.host.attachNullDevice()).toBe(STATUS_OK);
        d.page.deviceReplaced();
      },
    ];
    for (const replace of replaced) {
      await replace();
      const frames = await untilClustered(d, plain), waiting = frames.filter((f) => f.kernels < KERNELS);
      // (the plain mesh's own pipelines are made again too: a frame before that draws neither grid, never one of the two)
      expect(waiting.filter((f) => f.plain === 2).length).toBeGreaterThan(3);
      expect(waiting.filter((f) => f.plain === 1 || f.bins !== 0)).toEqual([]);
      expect(frames.at(-1)).toMatchObject({ plain: 1, kernels: KERNELS });
      expect(frames.filter((f) => f.plain === 1 && f.bins === 0), "FX35: by neither").toEqual([]);
    }
  });

  /** What the page said of a cluster kernel refused. */
  const saidRefused = (): unknown[][] => warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("refused the pipeline of a cluster kernel"));
  /** The high byte of the keys of the kernels that cull and cut for the views. */
  function earlyRange(): number {
    let early = 0;
    while (keyRangeLabel(early) !== "clustersEarly") early++;
    return early;
  }

  it("a mesh is drawn plain for good where the worker's device refused a cluster kernel, which the page says once; by its clusters in a worker started in its place (FX36)", async () => {
    // What the worker's core hears of it is a pipeline of the early kernels' key range that failed (`clusterKernels.ts`),
    // which its core is made to say with a key of that range no kernel has, as `frame/clusterWait.test.ts` does on the page.
    const { d, add, plain } = await second(), { host } = d.worker;
    const said = saidRefused, early = earlyRange();
    add();
    expect((await d.frame())!.kernelsRefused).toBe(false);
    const at = host.memory.call.args_ptr() >>> 0;
    host.memory.u32[at >>> 2] = ((early << 24) | 0x00ff_ffff) >>> 0;
    expect(host.warmRequest(at, 1)).toBe(STATUS_OK);
    const frames: { plain: number; bins: number; refused: boolean }[] = [];
    for (let i = 0; i < 80; i++) {
      const framed = (await d.frame())!;
      frames.push({ plain: plain(framed), bins: drawn(framed).bins, refused: framed.kernelsRefused });
    }
    const first = frames.findIndex((f) => f.refused);
    expect(first >= 0 && first < 8, "the worker says so within a few frames").toBe(true);
    expect(frames.filter((f, i) => i > first && !f.refused), "and in every answer from then on").toEqual([]);
    expect(frames.filter((f) => f.plain !== 2 || f.bins !== 0)).toEqual([]);
    expect(said()).toHaveLength(1);
    expect(String(said()[0]![0])).toContain("draw as plain meshes on this device");
    // a mesh that comes later is plain too
    add();
    for (let i = 0; i < 20; i++) expect(drawn((await d.frame())!).bins).toBe(0);
    // a worker started in its place refuses none: the wait starts again, and nothing more is said
    await d.another();
    const again = await untilClustered(d, plain);
    expect(again.at(-1)).toMatchObject({ plain: 1, kernels: KERNELS });
    expect(again.filter((f) => f.plain === 1 && f.bins === 0)).toEqual([]);
    expect((await d.frame())!.kernelsRefused).toBe(false);
    expect(said()).toHaveLength(1);
  });

  it("and what one device of a worker refused says nothing of its next: a mesh drawn by its clusters goes plain, then is drawn by them again (FX36)", async () => {
    const { d, add, plain } = await second(), { host } = d.worker;
    add();
    await untilClustered(d, plain);
    // (said once, among the core's own records, as the worker hears them: a core's key that failed stays asked on its
    // next device too, and would fail there again)
    const read = host.readResults.bind(host), record = new DataView(new ArrayBuffer(64));
    record.setUint32(PIPELINE_DONE.fields.status.offset, STATUS_OK + 1, true);
    record.setUint32(PIPELINE_DONE.fields.keyHash.offset, ((earlyRange() << 24) | 1) >>> 0, true);
    const once = vi.spyOn(host, "readResults").mockImplementationOnce((visit) => (visit(PIPELINE_DONE.opcode, record, 0), read(visit)));
    const frames: { plain: number; bins: number; refused: boolean }[] = [];
    for (let i = 0; i < 12; i++) {
      const framed = (await d.frame())!;
      frames.push({ plain: plain(framed), bins: drawn(framed).bins, refused: framed.kernelsRefused });
    }
    once.mockRestore();
    expect(frames.filter((f) => !f.refused)).toEqual([]);
    expect(frames.slice(3).filter((f) => f.plain !== 2 || f.bins !== 0), "plain within the worker's lag").toEqual([]);
    expect(frames.filter((f) => f.plain === 1 && f.bins === 0), "by neither").toEqual([]);
    expect(saidRefused()).toHaveLength(1);
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    d.page.deviceReplaced();
    const again = await untilClustered(d, plain);
    expect(again.at(-1)).toMatchObject({ plain: 1, kernels: KERNELS });
    expect((await d.frame())!.kernelsRefused).toBe(false);
  });

  it("a World asks for frames while its core has yet to take a page, and is drawn by clusters once it did", async () => {
    const { d, mesh } = await world();
    const call = vi.spyOn(d.worker.host.memory.call as ClusterCalls, "cluster_page").mockReturnValue(0), full = { [STATE_REFUSAL]: STAGING_FULL };
    says(d.worker.host, full);
    await d.until(() => call.mock.calls.length > 1);
    await d.frames(20); // (whatever else was on its way has arrived)
    expect(d.page.waiting()).toBe(true);
    expect(store(d.worker.host).pages).toBe(0);
    call.mockRestore();
    await d.until(() => store(d.worker.host).pages === mesh.pages.count);
    await d.until(() => !d.page.waiting());
  });

  it("the tier's pixel error reaches it with the first mesh, and a worker started in its place", async () => {
    const { d } = await world();
    await d.frames(1);
    const sent = kinds(d.sent, "clusterPixelError");
    expect(sent).toHaveLength(1);
    d.sent.length = 0;
    await d.another();
    const handed = vi.spyOn(d.worker.host.memory.call as ClusterCalls, "cluster_pixel_error");
    await d.frames(3);
    expect(kinds(d.sent, "clusterPixelError")).toEqual(sent);
    expect(handed.mock.calls).toEqual([[sent[0]!.pixels]]);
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
    // the worker's answers, whose marks step with each frame and want nothing: read by the page's streaming
    const answers: FrameAnswers = { buffer: new ArrayBuffer(4096), planned: true, drawables: 64, groups: 0, clusterPages: 32 };
    const store = { lost: 0, marks: 0, wanted: 0, limit: 128 * 1024 * 1024, waiting: 0, refusedRecords: null, refusedPages: null, unwrittenPages: null };
    const frame = (): void => {
      n++;
      moving.transform!.position.y = (n & 1) * 0.5;
      d.page.sync(world);
      if (d.page.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }).uploads) uploads++;
      d.page.sent(n);
      d.page.meshesAnswered(n, null, null, null);
      d.page.drew(n, 0);
      store.marks = n;
      d.page.answered(answers, n, 1, store);
    };
    for (let i = 0; i < 400; i++) frame();
    expect(await steadyAllocations(/render\/core\/(worker\/(pageCalls|pageClusters|pageFrame)|frame\/clusterRows|Occluders)\.ts/, frame, { tries: 40 })).toEqual([]);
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
    const pass = passes.declare(fill);
    shaderRegistry(host!).featureBit("SNOW"); // (so that the plugin's feature has not the bit a core gives first)
    expect(shaderRegistry(host!).registerPlugin({ owner: "wind", slots: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= 0.25;" }] }, "WIND")).toBe(true);
    const bit = shaderRegistry(host!).featureBit("WIND");
    const inWorker = (): { ran: number; bit: number } => {
      const ran = (d.worker.host.memory.call as PassCalls).pass_ran(1) >>> 0;
      return { ran, bit: shaderRegistry(d.worker.host).featureBit("WIND") };
    };
    expect(passes.ran(pass)).toBe(false);
    await d.until(() => passes.ran(pass)); // (the worker's answer says which passes ran, protocol 13)
    expect(inWorker()).toEqual({ ran: 1, bit });

    d.sent.length = 0;
    await d.another();
    expect(passes.ran(pass)).toBe(false);
    await d.until(() => passes.ran(pass));
    expect(inWorker()).toEqual({ ran: 1, bit });
    expect([kinds(d.sent, "hostPass").length, kinds(d.sent, "plugin").length]).toEqual([1, 1]);
    passes.dispose();
  });
});

describe("what the worker's device says a frame later it had no memory for (Q34)", { timeout: 60_000 }, () => {
  interface Texture {
    texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
    texture_stage(length: number): number;
    texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
    texture_answer(texture: number): number;
  }

  it("a mesh's bytes are handed over again by the page's writer, once, and it is drawn", async () => {
    const world = WorldClass.require();
    camera();
    cube("cube", 2, 1);
    const d = await drive(world), calls = d.worker.host.memory.call;
    // the core's first word of the mesh once taken is that its bytes are gone (`MESH_LOST`)
    const commit = calls.mesh_commit.bind(calls);
    let asked = 0;
    const spy = vi.spyOn(calls, "mesh_commit").mockImplementation((mesh) => (++asked === 2 ? 4 : commit(mesh)));
    await d.until(() => asked >= 2);
    expect(d.page.waiting()).toBe(true); // (a paused World is asked for the frame in which its writer hears of it)
    await d.until(() => kinds(d.sent, "mesh").length === 2);
    const drew = await d.until(() => !d.page.waiting());
    expect((drew.draws ?? []).some((draw) => draw.passName === PASS_NAME_GEOMETRY)).toBe(true);
    await d.frames(5);
    const [first, second] = kinds(d.sent, "mesh");
    expect(kinds(d.sent, "mesh")).toHaveLength(2);
    expect(second).toEqual(first);
    spy.mockRestore();
  });

  it("a texture's writer hears it from `texture_answer`, as from a core on the page, and sends its level again", async () => {
    let host: CoreHost | null = null;
    ends.push(registerRowWriter(() => (context) => ((host = context.host), { sync: () => {} })));
    camera();
    cube("cube", 2, 1);
    const d = await drive(WorldClass.require());
    await d.frames(1);
    const page = host!.memory.call as unknown as Texture, core = d.worker.host.memory.call as unknown as Texture;
    const texture = page.texture_alloc(4, 4, 1, 1, 1) >>> 0;
    const write = (): number => page.texture_write(texture, 0, page.texture_stage(64) >>> 0, 64, 0) >>> 0;
    const answers = vi.spyOn(core, "texture_answer").mockReturnValue(0);
    expect([write(), page.texture_answer(texture)]).toEqual([1, 0]);
    await d.until(() => answers.mock.calls.length >= 3);
    expect([page.texture_answer(texture), d.page.waiting()]).toEqual([0, true]);
    answers.mockReturnValueOnce(2);
    await d.frames(1);
    expect(d.page.waiting()).toBe(true);
    expect([page.texture_answer(texture), page.texture_answer(texture)]).toEqual([2, 1]);
    expect([write(), page.texture_answer(texture)]).toEqual([1, 0]);
    answers.mockRestore(); // the null device has the memory, and says so at its next poll
    await d.until(() => page.texture_answer(texture) === 1);
    expect(kinds(d.sent, "texture")).toHaveLength(2);
    await d.until(() => !d.page.waiting());
  });
});

describe("a World's occluders, its core in a worker (W12b)",{ timeout: 60_000 }, () => {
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
    await d.another();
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
