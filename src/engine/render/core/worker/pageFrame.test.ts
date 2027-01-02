// Task W2: the page half of a World drawn in a worker goes through the page-side module (`myco_render_page.wasm`). The
// engine's registered row writers (`frame/parts.ts`) write a World's rows into it through `PageFrame`, and each frame's
// packet must be what the W1 path made for the same World: a page core of the module's browser build with the same row
// writers and the same packet feed (built here as `pageFrame.ts` built it before W2). Equal packets are equal tables in
// the worker, whose `packet_apply` is the same code either way; the packets are then drawn by the worker's own logic
// (`WorkerCore`, over the null-device build) to show it plans the World from them. Also: a World that grows its tables
// past their capacity, the pacing byte in every packet, and a steady frame that allocates nothing in the packet path.
import v8 from "node:v8";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { World } from "../../../core/World";
import { World as WorldClass } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { CAPACITIES, FRAME_SETTINGS, PACKET_HEADER, PACKET_SECTION, STATUS_OK } from "../abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import { CoreRenderHost } from "../frame/CoreRenderHost";
import { coreFrameHooks, type RowWriter } from "../frame/hooks";
import "../frame/parts";
import { WorldScan, WorldWarnings } from "../frame/worldScan";
import { provideWorkerCalls } from "../workerCalls";
import { PacketFeed, type PacketSink } from "./packetFeed";
import { PageCalls } from "./pageCalls";
import { PageFrame } from "./pageFrame";
import { PageMeshes } from "./pageMeshes";
import { PageTextures } from "./pageTextures";
import { PageUploads } from "./pageUploads";
import { workerClock } from "./pacing";
import { WORKER_PROTOCOL, type FrameAnswers, type FromWorker } from "./protocol";
import { WorkerCore } from "./WorkerCore";

/** Where a packet's `FrameSettings.max_frames_in_flight` is. */
const MOST_IN_FLIGHT_AT = PACKET_HEADER.stride + PACKET_SECTION.stride + CAPACITIES.stride + FRAME_SETTINGS.fields.maxFramesInFlight.offset;
const MOST_IN_FLIGHT = 2;
const GRID = { width: 800, height: 450, pixelRatio: 1 };

/** A sink that always sends, from a pool of `buffers` reused in turn (the surface's pool, with no real transfer). */
function sink(buffers = 2): PacketSink & { pool: ArrayBuffer[] } {
  const pool: ArrayBuffer[] = [];
  let next = 0;
  return {
    pool,
    sending: () => true,
    mostInFlight: MOST_IN_FLIGHT,
    buffer(length: number): ArrayBuffer {
      const at = next++ % buffers;
      if (!pool[at] || pool[at]!.byteLength < length) pool[at] = new ArrayBuffer(Math.max(length, 1 << 16));
      return pool[at]!;
    },
  };
}

/**
 * Runs `sample` with V8's tiers held still, so a heap sample holds what the frames allocate and nothing V8's compilers
 * do meanwhile. V8 optimises on threads of its own and installs what they finish on this thread at its next check; the
 * install's bytes (code, its deoptimisation data, the objects of a frame it deoptimises) are sampled under whatever
 * function runs then. A loaded machine holds those threads back, so a compile started in the warm-up landed inside a
 * sample (12,200 bytes once, read as the builtin `get length` under `collect`). Here no new optimisation is started
 * (V8's `--no-maglev` and `--no-turbofan`, which its tiering reads each time it decides), `frame` runs a few times so a
 * function already marked starts its compile, and every compile under way is finished and installed
 * (`%FinalizeOptimization`); then `sample`, then V8's flags as they were. What the frames allocate in the tier V8 had
 * reached is still sampled, in every run, whatever the load.
 */
async function withTiersStill<T>(frame: () => void, sample: () => Promise<T>): Promise<T> {
  v8.setFlagsFromString("--no-maglev");
  v8.setFlagsFromString("--no-turbofan");
  try {
    for (let i = 0; i < 8; i++) frame();
    v8.setFlagsFromString("--allow-natives-syntax");
    new Function("%FinalizeOptimization()")();
    v8.setFlagsFromString("--no-allow-natives-syntax");
    return await sample();
  } finally {
    v8.setFlagsFromString("--maglev");
    v8.setFlagsFromString("--turbofan");
  }
}

/** Two canvas cameras and `n` cubes in a row from `x0` (the shape of `frame/worldRows.test.ts`' scene). */
function cameras(): void {
  for (const [name, z] of [["wide", -10], ["map", -12]] as const) {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100, depth: z } as never);
  }
}

function cubes(n: number, x0: number): GameObject[] {
  const made: GameObject[] = [];
  for (let i = 0; i < n; i++) {
    const node = GameObject.create(`cube${x0 + i}`);
    node.transform!.position.set((x0 + i) * 0.25 - 2, 0, 0);
    node.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    made.push(node);
  }
  return made;
}

/** What both page halves are driven through: the World's sync, then a frame whose packet is copied out. */
interface Half {
  sync(world: World): void;
  frame(n: number): Uint8Array | null;
  dispose(): void;
}

const clock = (n: number) => ({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] });

/** The W2 path: `PageFrame` over the page-side module. */
async function pageModuleHalf(world: World): Promise<Half> {
  const page = (await PageFrame.start({ settings: world.settings, pixelGrid: () => GRID, world: () => world, sink: sink(), disposal: new Promise(() => {}), restarted: () => {}, gaveUp: () => {} }))!;
  return {
    sync: (w) => page.sync(w),
    frame: (n) => {
      const { packet } = page.frame(clock(n));
      return packet ? new Uint8Array(packet.buffer, 0, packet.length).slice() : null;
    },
    dispose: () => page.dispose(),
  };
}

/** The W1 path, as `pageFrame.ts` built it before W2: the same row writers into a page core of the browser build. */
async function browserBuildHalf(world: World): Promise<Half> {
  const factories = await Promise.all(coreFrameHooks().rowWriters.map((source) => source()));
  const writers: RowWriter[] = [];
  const feed: CoreFeed = {
    part: null,
    prepare: (_h: CoreHost, c: FrameCapacities, s: FrameInputs) => writers.forEach((w) => w.prepare?.(c, s)),
    write: () => writers.forEach((w) => w.write?.()),
    apply: () => {},
    detach: () => {},
  };
  const packets = new PacketFeed(sink());
  const host = await CoreHost.create([feed, packets], { device: "gpu", wholeFrame: true, packets: true });
  // what the packets' rows name beside them (the occluders' ids) goes to the worker's core from here too (W12b)
  provideWorkerCalls(host, new PageCalls(new PageUploads(new PageMeshes(), new PageTextures())));
  const cannotDraw = new WorldWarnings();
  const scan = new WorldScan(cannotDraw);
  const renderHost = new CoreRenderHost({ core: host, settings: world.settings, cannotDraw, pixelGrid: () => GRID, world: () => world });
  for (const factory of factories) writers.push(factory({ host, renderHost, cannotDraw, settings: world.settings, pixelGrid: () => GRID }));
  return {
    sync: (w) => {
      scan.sync(w);
      writers.forEach((r) => r.sync(w));
    },
    frame: (n) => {
      const summary = host.frame(clock(n));
      const packet = packets.collect(host, summary);
      return packet ? new Uint8Array(packet.buffer, 0, packet.length).slice() : null;
    },
    dispose: () => {
      writers.forEach((w) => w.dispose?.());
      renderHost.dispose();
      provideWorkerCalls(host, null);
      host.dispose();
    },
  };
}

/**
 * One scene written by both halves side by side (the two builds hold a core each): two cameras and eight cubes; at
 * frame 4 the World grows by 300 cubes (past every capacity it had), at frame 6 a cube moves and another is
 * destroyed. Returns each frame's packet from each half.
 */
async function run(): Promise<{ before: Uint8Array[]; after: Uint8Array[] }> {
  await SceneManager.load("s.json");
  const world = WorldClass.require();
  cameras();
  const first = cubes(8, 0);
  const halves = [await browserBuildHalf(world), await pageModuleHalf(world)];
  const out: Uint8Array[][] = [[], []];
  try {
    for (let n = 1; n <= 8; n++) {
      if (n === 4) cubes(300, 8);
      if (n === 6) {
        first[1]!.transform!.position.set(5, 5, 5);
        GameObject.destroy(first[2]!);
        world.applyDestroys(); // outside an engine frame, a destroy waits for this
      }
      for (const [i, half] of halves.entries()) {
        half.sync(world);
        const packet = half.frame(n);
        expect(packet, `frame ${n}: a packet`).not.toBeNull();
        out[i]!.push(packet!);
      }
    }
  } finally {
    for (const half of halves) half.dispose();
  }
  return { before: out[0]!, after: out[1]! };
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
});

afterEach(() => {
  Assets.clearSources();
  vi.restoreAllMocks();
});

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe("the page half of a World drawn in a worker, through the page-side module (W2)", () => {
  it("packs the packets the W1 page core packed for the same World, a growth past every capacity included", async () => {
    const { before, after } = await run();
    expect(after.map((p) => p.length)).toEqual(before.map((p) => p.length));
    for (let i = 0; i < before.length; i++) expect(after[i], `frame ${i + 1}'s packet`).toEqual(before[i]);
    // the growth made a large packet (the 300 cubes' rows), and every packet carries the pacing byte
    expect(after[3]!.length).toBeGreaterThan(after[2]!.length + 300 * 64);
    for (const p of after) expect(p[MOST_IN_FLIGHT_AT]).toBe(MOST_IN_FLIGHT);

    // the worker plans the World from the page module's packets alone: both cameras, the cubes' batch in each
    const said: FromWorker[] = [];
    // a copy of each answer, as `postMessage` makes one (the worker fills its answer objects again a few frames later)
    const worker = new WorkerCore((m) => void said.push({ ...m }), workerClock());
    await worker.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    await worker.handle({ type: "canvas", canvas: null, width: GRID.width, height: GRID.height });
    for (const [i, p] of after.entries()) {
      const buffer = p.slice().buffer;
      await worker.handle({ type: "frame", id: i + 1, buffer, length: p.length, width: GRID.width, height: GRID.height, uploads: null, answers: null, spares: null });
      for (let k = 0; k < 4; k++) await tick();
    }
    await worker.handle({ type: "dispose" });
    const framed = said.filter((m): m is Extract<FromWorker, { type: "framed" }> => m.type === "framed");
    expect(framed.map((f) => [f.status, f.dropped])).toEqual(after.map(() => [STATUS_OK, false]));
    // 7 cubes and 300 more after the destroy: each camera's geometry pass draws them as instances of one batch
    expect(framed.at(-1)).toMatchObject({ views: 2, ranges: 2, instances: 2 * 307 });
    expect(framed[0]).toMatchObject({ views: 2, instances: 2 * 8 });
  }, 60_000);

  it.each([
    ["", false],
    [", nor while the worker's core refuses its mesh (FX28, Q27)", true],
  ])("a steady frame allocates nothing in the packet's path, takes no upload, and copies the worker's answers in place (W11)%s", async (_, refuses) => {
    await SceneManager.load("s.json");
    const world = WorldClass.require();
    cameras();
    const moving = cubes(16, 0);
    const page = (await PageFrame.start({ settings: world.settings, pixelGrid: () => GRID, world: () => world, sink: sink(), disposal: new Promise(() => {}), restarted: () => {}, gaveUp: () => {} }))!;
    try {
      let n = 0;
      let sent = 0;
      let uploads = 0;
      let refused: number[] | null = null;
      // the worker's answers to each frame (W11), one buffer handed back each time, as the surface's pool does
      const answers: FrameAnswers = { buffer: new ArrayBuffer(4096), planned: true, drawables: 512, groups: 0, clusterPages: 0 };
      new Uint32Array(answers.buffer).fill(0xffffffff);
      const frame = (): void => {
        n++;
        // the same cubes move every frame: the same rows, the same packet length
        for (let i = 0; i < moving.length; i++) moving[i]!.transform!.position.y = (n & 1) * 0.5;
        page.sync(world);
        const made = page.frame(clock(n));
        sent += made.packet ? 1 : 0;
        if (made.uploads && n > 1) uploads++;
        if (made.uploads && refuses) refused = made.uploads.uploads!.flatMap((u) => (u.kind === "mesh" ? [u.mesh] : []));
        page.sent(n);
        page.meshesAnswered(n, refused, null, null); // null: the worker's core took the cubes' mesh
        page.drew(n, 0);
        page.answered(answers, n, 2);
      };
      for (let i = 0; i < 400; i++) frame();
      expect(uploads).toBe(0); // the cubes' mesh went with the first packet; a steady frame carries none
      // The packet's copy, in one sample: what the builtins `collect` calls allocate for it (a typed array's
      // constructor, `subarray`: builtins have no script, so their bytes are their own, under their caller's name). One
      // sample, because an optimised frame elides a view that does not escape, so a later sample would not see one
      // made each frame. Only the builtins under `collect`: the entries the sample keeps are those whose caller is
      // `packetFeed.ts:collect`.
      const builtins = await withTiersStill(frame, () =>
        steadyAllocations(/^$|render\/core\/worker\/packetFeed\.ts/, frame, {
          frames: 200,
          ignore: /^(?!:[^:]*:[0-9]+ <- packetFeed\.ts:collect:)/,
        }),
      );
      // The page half's own code, as far as V8 optimises it (as the engine's other zero-allocation tests sample). With the
      // tiers free again: held still, code that a loaded machine had not optimised by then would box its numbers in every try.
      // 1,000 frames a sample: the sampler charges these functions some 1,900 bytes a sample however many frames it runs,
      // which over 200 was at the limit itself.
      const allocated = await steadyAllocations(/render\/core\/worker\/(packetFeed|pageFrame|pageMeshes|pageUploads)\.ts/, frame, { frames: 1000, tries: 40 });
      expect(builtins).toEqual([]);
      expect(allocated).toEqual([]);
      expect(sent).toBe(n); // every frame sent its packet: the copy ran each time
    } finally {
      page.dispose();
    }
  }, 120_000);
});
