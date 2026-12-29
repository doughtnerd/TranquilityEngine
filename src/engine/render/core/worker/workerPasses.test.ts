// Task W12b: host passes across the worker boundary (`frame/hostPasses.ts` on the page over `pageBuffers.ts` and
// `pageCalls.ts`; `workerBuffers.ts` and `workerPasses.ts` in the worker), both halves as they are, over the page-side
// module and the core's null-device build: a pass declared on the page runs in the worker's frame over the worker's own
// buffers, ends there when it is freed, waits for a buffer the core refuses for now, and is declared again once after a
// device or a worker was replaced.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { PassSpec } from "../../feature/passes";
import { STATUS_OK } from "../abi";
import { provideBuffers } from "../coreBuffers";
import { CoreHost } from "../CoreHost";
import type { PassCalls } from "../CoreMemory";
import { HostPasses } from "../frame/hostPasses";
import { provideWorkerCalls } from "../workerCalls";
import { PageBuffers } from "./pageBuffers";
import { PageCalls } from "./pageCalls";
import { PageMeshes } from "./pageMeshes";
import { PageTextures } from "./pageTextures";
import { PageUploads } from "./pageUploads";
import type { Upload } from "./protocol";
import { WorkerBuffers } from "./workerBuffers";
import { WorkerPasses } from "./workerPasses";
import { WorkerRefusals } from "./workerRefusals";

const cores: CoreHost[] = [];
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const core of cores.splice(0)) {
    provideWorkerCalls(core, null);
    provideBuffers(core, null);
    core.dispose();
  }
  vi.restoreAllMocks();
});

async function pageHalf() {
  const host = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
  cores.push(host);
  const outbox = new PageUploads(new PageMeshes(), new PageTextures()), calls = new PageCalls(outbox);
  provideWorkerCalls(host, calls);
  provideBuffers(host, new PageBuffers(host, outbox));
  const said: string[] = [];
  return { host, outbox, calls, said, passes: new HostPasses(() => host, (_key, text) => said.push(text)), sent: () => [...(outbox.take()?.uploads ?? [])] };
}

async function workerHalf() {
  const host = await CoreHost.create([], { device: "null", wholeFrame: true });
  cores.push(host);
  expect(host.attachNullDevice()).toBe(STATUS_OK);
  const said: string[] = [], refusals = new WorkerRefusals((text) => said.push(text));
  const buffers = new WorkerBuffers(refusals), passes = new WorkerPasses(buffers.handles, refusals);
  const calls = host.memory.call as PassCalls;
  // (cleared: a core made after another is on the same module instance, whose calls are spied already)
  const declare = vi.spyOn(calls, "pass_declare").mockClear(), free = vi.spyOn(calls, "pass_free").mockClear();
  let n = 0;
  /** One frame of the worker's with `uploads`: how many of the passes the core was given ran in it. */
  const frame = (uploads: readonly Upload[] | null): number => {
    buffers.apply(host, uploads);
    passes.take(host, uploads);
    passes.apply(host);
    n++;
    expect(host.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }).refused).toBe(false);
    expect(host.executeFrame(0)).toBe(STATUS_OK);
    buffers.skipped();
    return declare.mock.results.filter((r) => r.value !== 0 && calls.pass_ran(r.value as number) >>> 0 === 1).length;
  };
  /** Frames with nothing sent until `count` passes run: whether they did in eight. */
  const untilRun = (count: number): boolean => Array.from({ length: 8 }, () => frame(null)).includes(count);
  return { host, said, refusals, declare, free, frame, untilRun };
}

const KERNEL = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(16) fn fill(@builtin(global_invocation_id) id: vec3u) { data[id.x] = id.x * 3u + 1u; }
`;
const kernel = (name: string, more: Partial<PassSpec> = {}): PassSpec => ({
  name,
  kind: "compute",
  phase: "geometry",
  reads: [],
  writes: [{ kind: "buffer", name: `${name}.data`, bytes: 256, lifetime: "persistent" }],
  module: KERNEL,
  entry: "fill",
  size: "view",
  dispatch: { kind: "fixed", x: 4, y: 1, z: 1 },
  ...more,
});

describe("host passes of a core in a worker (W12b)", () => {
  it("run in the worker's frame over its own buffers, a dispatch's sizes among them, and end there when freed", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    // another buffer first, freed again: the page's numbers and the core's handles are not the same
    worker.frame([{ kind: "buffer", buffer: 900, size: 16, usage: 0x8c, offset: 0, bytes: null }]);
    const fill = page.passes.declare(kernel("fill"));
    page.passes.buffer("sizes", 16);
    const sized = page.passes.declare(kernel("sized", { dispatch: { kind: "buffer", resource: "sizes", offset: 4 } }));
    expect([page.said, page.passes.ran(fill)]).toEqual([[], false]);
    worker.frame(page.sent());
    expect(worker.untilRun(2)).toBe(true);
    page.passes.free(sized);
    page.passes.setEnabled(fill, false);
    worker.frame(page.sent());
    expect(worker.free).toHaveBeenCalledTimes(2);
    expect(worker.untilRun(0)).toBe(true);
    page.passes.setEnabled(fill, true);
    worker.frame(page.sent());
    expect(worker.untilRun(1)).toBe(true);
    expect([worker.refusals.count, worker.said]).toEqual([0, []]);
  });

  it("a pass declared and freed before a frame was sent reaches no call of the core's", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    page.passes.free(page.passes.declare(kernel("fill")));
    worker.frame(page.sent());
    expect([worker.declare.mock.calls.length, worker.free.mock.calls.length]).toEqual([0, 0]);
  });

  it("one the core refuses is said once by its entry point and counted, and not tried again", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    page.passes.declare(kernel("bad", { entry: "not a name" }));
    worker.frame(page.sent());
    worker.frame(null);
    expect(worker.declare).toHaveBeenCalledTimes(1);
    expect(worker.refusals.count).toBe(1);
    expect(worker.said).toHaveLength(1);
    expect(worker.said[0]).toContain('refused the host pass whose entry point is "not a name"');
  });

  it("waits while the core refuses its buffer, and is declared in the frame that takes it", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    const calls = worker.host.memory.call as unknown as { buffer_alloc(bytes: number, usage: number): number };
    const alloc = vi.spyOn(calls, "buffer_alloc").mockReturnValue(0);
    page.passes.declare(kernel("fill"));
    worker.frame(page.sent());
    worker.frame(null);
    expect(worker.declare).not.toHaveBeenCalled();
    alloc.mockRestore();
    worker.frame(null);
    expect(worker.declare).toHaveBeenCalledTimes(1);
    expect(worker.untilRun(1)).toBe(true);
    // and one freed while it waits is never declared
    vi.spyOn(calls, "buffer_alloc").mockReturnValue(0);
    const late = page.passes.declare(kernel("late"));
    worker.frame(page.sent());
    page.passes.free(late);
    worker.frame(page.sent());
    vi.mocked(calls.buffer_alloc).mockRestore();
    worker.frame(null);
    expect(worker.declare).toHaveBeenCalledTimes(1);
  });

  it("is declared again once over new buffers after the worker's device was replaced, and to a worker started in its place", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    page.passes.declare(kernel("fill"));
    worker.frame(page.sent());
    expect(worker.untilRun(1)).toBe(true);
    expect(worker.host.attachNullDevice()).toBe(STATUS_OK);
    page.host.deviceReplacedElsewhere();
    const again = page.sent();
    expect(again.map((u) => u.kind).sort()).toEqual(["buffer", "hostPass", "hostPassFree"]);
    expect(page.sent()).toEqual([]);
    worker.frame(again);
    expect(worker.free).toHaveBeenCalledTimes(1);
    expect(worker.untilRun(1)).toBe(true);
    // a new worker is sent the same: the free of a pass it never had is nothing to it
    page.host.deviceReplacedElsewhere();
    cores.splice(cores.indexOf(worker.host), 1)[0]!.dispose();
    const next = await workerHalf();
    next.frame(page.sent());
    expect(next.untilRun(1)).toBe(true);
    expect([next.free.mock.calls.length, next.refusals.count]).toEqual([0, 0]);
  });

  it("after the page's module died the worker's passes of it are freed, once", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    const fill = page.passes.declare(kernel("fill"));
    worker.frame(page.sent());
    const next = new PageUploads(new PageMeshes(), new PageTextures());
    next.succeed(page.outbox);
    page.calls.succeed(next);
    page.passes.free(fill); // the dead module's parts let go of theirs
    const uploads = [...next.take()!.uploads!];
    expect(uploads.filter((u) => u.kind === "hostPassFree")).toHaveLength(1);
    worker.frame(uploads);
    expect(worker.free).toHaveBeenCalledTimes(1);
    expect(worker.untilRun(0)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
