// The worker's half of the core frame in a worker (tasks W1, W4′, W9′), driven as the page drives it: messages in,
// answers out, over the core's null-device build, on a fake worker clock (its time, its animation frames and the GPU's
// completion are the test's: never wall time). Its packets are made by a page core of the module's browser build whose
// frames end with the packet (`CoreHostOptions.packets`, `packetFeed.ts`), as the page's surface makes them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAPACITIES, FRAME_SETTINGS, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, PACKET_HEADER, PACKET_SECTION, STATUS_BAD_ARGUMENT, STATUS_NO_DEVICE, STATUS_NOT_INITIALISED, STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import type { Gpu } from "../gpu/webgpu";
import { BUFFER_USAGE } from "../HostBuffers";
import { PacketFeed, type PacketSink } from "./packetFeed";
import type { WorkerClock } from "./pacing";
import { UPLOAD_BUILT, WORKER_PROTOCOL, type FromWorker, type ToWorker, type Upload } from "./protocol";
import { WorkerCore } from "./WorkerCore";

/** The arena the packet feed first asks for (`packetFeed.ts`). */
const FIRST_ROOM = 1 << 20;

const hosts: CoreHost[] = [];
const workers: WorkerCore[] = [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  for (const w of workers.splice(0)) await w.handle({ type: "dispose" });
  for (const h of hosts.splice(0)) h.dispose();
  vi.restoreAllMocks();
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

/**
 * The worker's clock in a test: time moves only when the test says, an animation frame runs when the test calls
 * `vsync`, and the GPU says it is done when the test calls `gpuDone` (while `holdGpu`; otherwise there is nothing to
 * wait for, as on the null device).
 */
class FakeWorkerClock implements WorkerClock {
  t = 0;
  holdGpu = false;
  /** Frames whose GPU work the worker is waiting on. */
  readonly onGpu: (() => void)[] = [];
  private readonly frames: (() => void)[] = [];

  now(): number {
    return this.t;
  }

  nextFrame(run: () => void): void {
    this.frames.push(run);
  }

  workDone(): Promise<void> | null {
    if (!this.holdGpu) return null;
    return new Promise((done) => this.onGpu.push(done));
  }

  /** An animation frame of the worker at `at` ms. */
  async vsync(at: number): Promise<void> {
    this.t = at;
    for (const run of this.frames.splice(0)) run();
    await flush();
  }

  /** The GPU finishes the oldest frame on it at `at` ms. */
  async gpuDone(at: number): Promise<void> {
    this.t = at;
    this.onGpu.shift()?.();
    await flush();
  }
}

/** A worker core and what it answered, in order. */
function worker(clock = new FakeWorkerClock()): { core: WorkerCore; said: FromWorker[]; clock: FakeWorkerClock; send: (m: ToWorker) => Promise<void> } {
  const said: FromWorker[] = [];
  const core = new WorkerCore((m) => void said.push(m), clock);
  workers.push(core);
  return { core, said, clock, send: async (m) => void (await core.handle(m)) };
}

/** A worker that is ready and presents on `canvas` at 640 × 360. */
async function presenting(canvas: { width: number; height: number }, clock?: FakeWorkerClock) {
  const w = worker(clock);
  await w.send({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
  await w.send({ type: "canvas", canvas: canvas as unknown as OffscreenCanvas, width: 640, height: 360 });
  return w;
}

/** A page core whose frames end with the worker's packet, and its packet feed (the page's surface's, minus the World). */
async function pageCore(): Promise<{ host: CoreHost; feed: PacketFeed; frame: (n: number) => { buffer: ArrayBuffer; length: number } }> {
  const sink: PacketSink = { sending: () => true, mostInFlight: 2, buffer: (n) => new ArrayBuffer(n) };
  const feed = new PacketFeed(sink);
  const host = await CoreHost.create([feed], { device: "gpu", wholeFrame: true, packets: true });
  hosts.push(host);
  const frame = (n: number) => {
    const summary = host.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] });
    const packet = feed.collect(host, summary);
    expect(packet).not.toBeNull();
    return { buffer: packet!.buffer, length: packet!.length };
  };
  return { host, feed, frame };
}

/** A `frame` message of `packet` with the page's id, built for 640 × 360 unless said. */
const frameOf = (id: number, packet: { buffer: ArrayBuffer; length: number }, width = 640, height = 360): ToWorker => ({ type: "frame", id, buffer: packet.buffer, length: packet.length, width, height, uploads: null, answers: null, spares: null });

const framed = (said: FromWorker[]) => said.filter((m): m is Extract<FromWorker, { type: "framed" }> => m.type === "framed");

describe("the core frame in a worker: the worker's half (W1)", () => {
  it("starts, takes the canvas as its present surface at the page's size, and follows a resize", async () => {
    const canvas = { width: 300, height: 150 };
    const w = await presenting(canvas);
    expect(w.said.map((m) => m.type)).toEqual(["ready", "presenting"]);
    expect(w.said[0]).toEqual({ type: "ready", protocol: WORKER_PROTOCOL });
    expect([canvas.width, canvas.height]).toEqual([640, 360]);
    await w.send({ type: "resize", width: 800, height: 450 });
    expect([canvas.width, canvas.height]).toEqual([800, 450]);
  });

  it("refuses a page that speaks another protocol, before making anything", async () => {
    // 12: wave 3's uploads named, a texture's layers, `framed`'s `hostRefusals` (S0i). A page built before speaks 11.
    expect(WORKER_PROTOCOL).toBe(12);
    const w = worker();
    await w.send({ type: "start", protocol: WORKER_PROTOCOL + 1, device: "null" });
    expect(w.said).toEqual([{ type: "failed", stage: "start", reason: `the page speaks protocol ${WORKER_PROTOCOL + 1} and this worker ${WORKER_PROTOCOL}` }]);
    // An older page (protocol 11, before S0i) is refused the same way, by a worker of its own.
    const older = worker();
    await older.send({ type: "start", protocol: 11, device: "null" });
    expect(older.said).toEqual([{ type: "failed", stage: "start", reason: "the page speaks protocol 11 and this worker 12" }]);
    // No core was made: the build's one host is free for another.
    const other = await CoreHost.create([], { device: "null" });
    other.dispose();
  });

  it("draws the frame a page's packet describes, and hands the buffer back with the page's id", async () => {
    const page = await pageCore();
    const w = await presenting({ width: 0, height: 0 });
    const first = page.frame(1);
    await w.send(frameOf(1, first));
    await w.clock.vsync(16);
    const second = page.frame(2);
    await w.send(frameOf(2, second));
    await w.clock.vsync(33);
    const answers = framed(w.said);
    expect(answers.map((a) => [a.id, a.frame, a.status, a.dropped])).toEqual([
      [1, 1, STATUS_OK, false],
      [2, 2, STATUS_OK, false],
    ]);
    expect(answers[0]!.buffer).toBe(first.buffer);
  });

  it("says a packet its core refused whole was dropped, so the page sends the next one whole", async () => {
    const page = await pageCore();
    const w = await presenting({ width: 0, height: 0 });
    const packet = page.frame(1);
    // Another layout's packet: the header's ABI version is not the worker's.
    const view = new DataView(packet.buffer);
    view.setUint32(PACKET_HEADER.fields.abiVersion.offset, view.getUint32(PACKET_HEADER.fields.abiVersion.offset, true) ^ 1, true);
    await w.send(frameOf(1, packet));
    await w.clock.vsync(16);
    const ok = page.frame(2);
    await w.send(frameOf(2, ok));
    await w.clock.vsync(33);
    expect(framed(w.said).map((a) => a.dropped)).toEqual([true, false]);
  });

  it("says of a new page's row what it said of the one before's, which was another object's (FX25, D34)", async () => {
    const w = await presenting({ width: 0, height: 0 });
    // A mesh whose vertices are past the null device's largest buffer (256 MiB): refused every frame.
    const mesh: Upload = { kind: "mesh", mesh: 1, layout: MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, vertexBytes: 256 * 1024 * 1024 + 32, indexBytes: 12, bytes: new ArrayBuffer(32) };
    const lines = () => w.said.filter((m) => m.type === "warned" && m.text.includes("mesh row 1 ")).length;
    const drawn = async (page: Awaited<ReturnType<typeof pageCore>>, frame: number, uploads: Upload[] | null) => {
      await w.send({ ...(frameOf(frame, page.frame(frame)) as Extract<ToWorker, { type: "frame" }>), uploads });
      await w.clock.vsync(frame * 16);
      page.feed.applied(frame);
    };
    let page = await pageCore();
    await drawn(page, 1, null); // (the core's error ring is made by its first frame)
    await drawn(page, 2, [mesh]);
    expect(lines()).toBe(1);
    await drawn(page, 3, null);
    expect(lines(), "said once").toBe(1);

    hosts.splice(0).forEach((host) => host.dispose());
    page = await pageCore();
    await drawn(page, 4, [{ kind: "meshFree", mesh: 1 }, mesh]);
    expect(lines()).toBe(2);
    await drawn(page, 5, null);
    expect(lines(), "and once again").toBe(2);
  }, 60_000);

  it("answers a packet too short to hold its frame's records, and a frame after its disposal, without running them", async () => {
    const w = await presenting({ width: 0, height: 0 });
    await w.send(frameOf(1, { buffer: new ArrayBuffer(64), length: 64 }));
    await w.clock.vsync(16);
    await w.send({ type: "dispose" });
    await w.send(frameOf(2, { buffer: new ArrayBuffer(64), length: 64 }));
    expect(w.said.map((m) => (m.type === "framed" ? m.status : m.type))).toEqual(["ready", "presenting", STATUS_BAD_ARGUMENT, "disposed", STATUS_NOT_INITIALISED]);
  });

  it("disposed while it starts, lets go of what it made once the start ends and never says ready", async () => {
    const w = worker();
    const start = w.send({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    const dispose = w.send({ type: "dispose" });
    await Promise.all([start, dispose]);
    expect(w.said.map((m) => m.type)).toEqual(["disposed"]);
    const other = await CoreHost.create([], { device: "null" }); // the build's one host was let go
    other.dispose();
  });
});

describe("the worker's pacing (W4′)", () => {
  it("draws on its own animation frame, one frame each, oldest first: nothing as a packet arrives", async () => {
    const page = await pageCore();
    const w = await presenting({ width: 0, height: 0 });
    await w.send(frameOf(1, page.frame(1)));
    await w.send(frameOf(2, page.frame(2)));
    expect(framed(w.said)).toEqual([]); // arrived, not drawn
    await w.clock.vsync(16);
    expect(framed(w.said).map((a) => a.id)).toEqual([1]);
    await w.clock.vsync(33);
    expect(framed(w.said).map((a) => a.id)).toEqual([1, 2]);
    await w.clock.vsync(50); // nothing waiting: nothing drawn
    expect(framed(w.said).map((a) => a.id)).toEqual([1, 2]);
  });

  it("never draws while its last frame is on the GPU, answers once the GPU is done, and says how long each step took", async () => {
    const page = await pageCore();
    const clock = new FakeWorkerClock();
    const w = await presenting({ width: 0, height: 0 }, clock);
    clock.holdGpu = true;
    await w.send(frameOf(1, page.frame(1)));
    await w.send(frameOf(2, page.frame(2)));
    await clock.vsync(16); // frame 1 drawn and submitted
    expect(clock.onGpu).toHaveLength(1);
    await clock.vsync(33); // frame 1 still on the GPU: frame 2 waits
    expect(clock.onGpu).toHaveLength(1);
    expect(framed(w.said)).toEqual([]);
    await clock.gpuDone(40);
    const [one] = framed(w.said);
    expect(one).toMatchObject({ id: 1, status: STATUS_OK, queuedMs: 16, gpuDoneMs: 24, workerMs: 0 });
    expect(clock.onGpu).toHaveLength(0); // frame 2 waits for the next animation frame, not for the answer's task
    await clock.vsync(50);
    expect(clock.onGpu).toHaveLength(1);
    await clock.gpuDone(70);
    expect(framed(w.said).map((a) => [a.id, a.queuedMs, a.gpuDoneMs])).toEqual([
      [1, 16, 24],
      [2, 50, 20],
    ]);
    // The core's stats ride with each answer, as the page's core frame reads them (no pass is timed on the null device).
    expect(Number.isNaN(one!.gpuMs)).toBe(true);
    expect(one!.passMs).toBeNull();
    expect(one!.drawListsMs).toBeGreaterThanOrEqual(0);
  });

  it("draws nothing while the page is hidden, and resumes one frame an animation frame when it is shown", async () => {
    const page = await pageCore();
    const w = await presenting({ width: 0, height: 0 });
    await w.send({ type: "visibility", visible: false });
    await w.send(frameOf(1, page.frame(1)));
    await w.send(frameOf(2, page.frame(2)));
    for (let i = 1; i <= 3; i++) await w.clock.vsync(16 * i);
    expect(framed(w.said)).toEqual([]);
    await w.send({ type: "visibility", visible: true });
    await w.clock.vsync(100);
    expect(framed(w.said).map((a) => a.id)).toEqual([1]); // no burst: one, then the next at the next frame
    await w.clock.vsync(116);
    expect(framed(w.said).map((a) => a.id)).toEqual([1, 2]);
  });

  it("answers at once a frame that submitted nothing to the GPU", async () => {
    const clock = new FakeWorkerClock();
    const w = await presenting({ width: 0, height: 0 }, clock);
    clock.holdGpu = true;
    await w.send(frameOf(1, { buffer: new ArrayBuffer(64), length: 64 }));
    await clock.vsync(16);
    expect(clock.onGpu).toHaveLength(0);
    expect(framed(w.said).map((a) => [a.id, a.status])).toEqual([[1, STATUS_BAD_ARGUMENT]]);
  });
});

describe("the worker's resize in step with a frame (W9′)", () => {
  it("sizes the canvas to a frame's own size in the task that draws it, not when the frame arrives", async () => {
    const page = await pageCore();
    const canvas = { width: 300, height: 150 };
    const w = await presenting(canvas);
    expect([canvas.width, canvas.height]).toEqual([640, 360]);
    await w.send(frameOf(1, page.frame(1), 800, 450));
    expect([canvas.width, canvas.height]).toEqual([640, 360]); // arrived: the canvas keeps the frame on screen's size
    let sizeWhenDrawn: number[] = [];
    const answers = w.said.length;
    await w.clock.vsync(16);
    sizeWhenDrawn = [canvas.width, canvas.height];
    expect(w.said.length).toBe(answers + 1); // drawn in that same animation frame
    expect(sizeWhenDrawn).toEqual([800, 450]);
    // A frame of the same size leaves the canvas alone (a resize clears a canvas's buffer).
    canvas.width = 801; // as if touched: a same-size frame must not write it back
    await w.send(frameOf(2, page.frame(2), 800, 450));
    await w.clock.vsync(33);
    expect(canvas.width).toBe(801);
  });
});

/**
 * A stand-in for the worker's `navigator.gpu` (as `gpu/DeviceOwner.test.ts`' own): devices the browser can lose,
 * requests that can be made to fail (`failNext`) or wait (`hold`, which returns what lets them go on).
 */
function standInGpu() {
  const devices: { lose(message?: string): void }[] = [];
  const state = { failNext: 0, gate: null as Promise<void> | null };
  const adapter = {
    features: new Set<string>(),
    limits: {},
    requestDevice: async () => {
      if (state.gate) await state.gate;
      if (state.failNext > 0) {
        state.failNext--;
        throw new Error("device creation failed");
      }
      let settle!: (info: { reason: string; message?: string }) => void;
      const lost = new Promise<{ reason: string; message?: string }>((resolve) => (settle = resolve));
      const device = { queue: {}, lost, destroy: () => settle({ reason: "destroyed" }), lose: (message = "") => settle({ reason: "unknown", message }), addEventListener: () => {} };
      devices.push(device);
      return device;
    },
  };
  const hold = (): (() => void) => {
    let open!: () => void;
    state.gate = new Promise((resolve) => (open = resolve));
    return () => {
      state.gate = null;
      open();
    };
  };
  return { gpu: { requestAdapter: async () => adapter } as unknown as Gpu, devices, state, hold };
}

/** The owner's replacement requests run on its timers (`setTimeout`, 0 ms for the first): a few turns of the event loop. */
const turns = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 0));
};

const deviceSaid = (said: FromWorker[]) => said.filter((m): m is Extract<FromWorker, { type: "device" }> => m.type === "device").map(({ state, failures, failure }) => ({ state, failures, failure }));

describe("a lost device in the worker (W5′)", () => {
  it("tells the page the loss and the state, answers a frame dropped while lost, and says ready once the core draws again", async () => {
    const page = await pageCore();
    const gpu = standInGpu();
    const clock = new FakeWorkerClock();
    const said: FromWorker[] = [];
    const core = new WorkerCore((m) => void said.push(m), clock, gpu.gpu);
    workers.push(core);
    await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 });
    expect(said.map((m) => m.type)).toEqual(["ready", "presenting"]);

    const release = gpu.hold(); // the replacement's request waits
    gpu.devices[0]!.lose("driver reset");
    await turns();
    expect(deviceSaid(said)).toEqual([
      { state: "lost", failures: 1, failure: { kind: "lost", message: "driver reset" } },
      { state: "lost", failures: 1, failure: null },
    ]);
    // While lost: a frame is answered dropped (its packet applied nothing), without running it.
    await core.handle(frameOf(1, page.frame(1)));
    await clock.vsync(16);
    expect(framed(said).map((a) => [a.id, a.status, a.dropped])).toEqual([[1, STATUS_NO_DEVICE, true]]);

    release();
    await turns();
    expect(deviceSaid(said).at(-1)).toEqual({ state: "ready", failures: 1, failure: null });
    await core.handle(frameOf(2, page.frame(2)));
    await clock.vsync(33);
    expect(framed(said).map((a) => [a.id, a.status, a.dropped])).toEqual([
      [1, STATUS_NO_DEVICE, true],
      [2, STATUS_OK, false],
    ]);
  });

  it("after the owner's three failed requests, says unavailable and draws nothing more", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const gpu = standInGpu();
      const said: FromWorker[] = [];
      const core = new WorkerCore((m) => void said.push(m), new FakeWorkerClock(), gpu.gpu);
      workers.push(core);
      await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
      await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 }); // waits for the start
      expect(said.map((m) => m.type)).toEqual(["ready", "presenting"]);
      gpu.state.failNext = 3;
      gpu.devices[0]!.lose();
      await vi.advanceTimersByTimeAsync(0); // the first request, at once
      await vi.advanceTimersByTimeAsync(1000); // the second, a second later
      expect(deviceSaid(said).map((m) => m.state)).toEqual(["lost", "lost"]);
      await vi.advanceTimersByTimeAsync(5000); // the third, five seconds after that
      expect(deviceSaid(said).at(-1)).toEqual({ state: "unavailable", failures: 1, failure: null });
      expect(gpu.devices).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a re-attach refused after a loss in the worker (D3)", () => {
  /** A worker presenting on a stand-in GPU's first device. */
  async function onGpu() {
    const page = await pageCore();
    const gpu = standInGpu();
    const clock = new FakeWorkerClock();
    const said: FromWorker[] = [];
    const core = new WorkerCore((m) => void said.push(m), clock, gpu.gpu);
    workers.push(core);
    await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 });
    /** The page's frame `id`, drawn by the worker. */
    const frame = async (id: number) => {
      await core.handle(frameOf(id, page.frame(id)));
      await clock.vsync(id * 16);
    };
    return { gpu, said, frame };
  }

  it("asks for a refused present surface again on later frames, waiting longer each time, and says so once", async () => {
    const { gpu, said, frame } = await onGpu();
    await frame(1);
    const attach = vi.spyOn(CoreHost.prototype, "presentAttach");
    const draw = vi.spyOn(CoreHost.prototype, "executeFrame");
    for (let i = 0; i < 3; i++) attach.mockReturnValueOnce(0);
    gpu.devices[0]!.lose();
    await turns();
    expect(attach).toHaveBeenCalledTimes(1);
    expect(deviceSaid(said).at(-1)!.state).toBe("ready"); // the core draws: the page sends the frames that ask again
    const asked: number[] = [];
    for (let id = 2; id <= 9; id++) {
      await frame(id);
      asked.push(attach.mock.calls.length);
    }
    // the first try with the next frame, then after 2 and 4 frames; none once the core gave a surface
    expect(asked).toEqual([2, 2, 3, 3, 3, 3, 4, 4]);
    const surface = attach.mock.results.at(-1)!.value as number;
    expect(surface).not.toBe(0);
    // the frame that got the surface is drawn onto it
    expect(draw.mock.calls.map(([onto]) => onto)).toEqual([0, 0, 0, 0, 0, 0, surface, surface]);
    expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1);
  });

  it("sizes the present surface again on a later frame when the core refused its size", async () => {
    const { gpu, frame } = await onGpu();
    await frame(1);
    const configure = vi.spyOn(CoreHost.prototype, "presentConfigure").mockReturnValueOnce(STATUS_BAD_ARGUMENT);
    gpu.devices[0]!.lose();
    await turns();
    expect(configure).toHaveBeenCalledTimes(1);
    await frame(2);
    expect(configure).toHaveBeenCalledTimes(2);
    expect(configure.mock.calls[1]).toEqual([configure.mock.calls[0]![0], 640, 360]);
    await frame(3);
    expect(configure).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["answers a failure", (attach: ReturnType<typeof vi.spyOn>) => void attach.mockReturnValueOnce(STATUS_BAD_ARGUMENT)],
    [
      "throws",
      (attach: ReturnType<typeof vi.spyOn>) =>
        void attach.mockImplementationOnce(() => {
          throw new Error("the module trapped");
        }),
    ],
  ])("fails the worker, so the page starts another, when the core's attach to the replacement %s", async (_, refuse) => {
    const { gpu, said } = await onGpu();
    refuse(vi.spyOn(CoreHost.prototype, "attachNullDevice") as never);
    gpu.devices[0]!.lose();
    await turns();
    expect(deviceSaid(said).map((m) => m.state)).toEqual(["lost", "lost"]); // never "ready": the core draws on no device
    expect(said.filter((m) => m.type === "failed")).toEqual([{ type: "failed", stage: "present", reason: expect.stringContaining("replacement GPU device") as string }]);
  });
});

describe("an attach in the worker whose device's loss is told a task after it failed (FX28, D37)", () => {
  it.each([
    ["at the start", 0],
    ["to a replacement", 1],
  ])("%s: the worker goes on with the owner's next device", async (_, which) => {
    const gpu = standInGpu();
    const said: FromWorker[] = [];
    const attach = CoreHost.prototype.attachNullDevice;
    let attaches = 0;
    vi.spyOn(CoreHost.prototype, "attachNullDevice").mockImplementation(function (this: CoreHost) {
      if (attaches++ !== which) return attach.call(this);
      setTimeout(() => gpu.devices[which]!.lose("driver reset"), 0);
      return STATUS_NO_DEVICE;
    });
    const core = new WorkerCore((m) => void said.push(m), new FakeWorkerClock(), gpu.gpu);
    workers.push(core);
    await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 });
    if (which === 1) gpu.devices[0]!.lose("driver reset");
    await vi.waitFor(() => expect(attaches).toBe(which + 2));
    await turns();
    expect(said.filter((m) => m.type === "failed")).toEqual([]);
    expect(gpu.devices).toHaveLength(which + 2);
    if (which === 1) expect(deviceSaid(said).at(-1)!.state).toBe("ready");
  });
});

describe("buffers and readbacks through the worker (S0b)", () => {
  /** A worker presenting, whose answers are kept with what each transferred. */
  async function transferring() {
    const clock = new FakeWorkerClock();
    const said: FromWorker[] = [];
    const transfers: Transferable[][] = [];
    const core = new WorkerCore((m, transfer) => {
      said.push(m);
      transfers.push(transfer ?? []);
    }, clock);
    workers.push(core);
    await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 });
    const page = await pageCore();
    /** Frame `id` of the page with `uploads`, drawn by the worker: its `framed` answer and what the answer transferred. */
    const frame = async (id: number, uploads: Upload[] | null) => {
      const packet = page.frame(id);
      await core.handle({ type: "frame", id, buffer: packet.buffer, length: packet.length, width: 640, height: 360, uploads, answers: null, spares: null });
      await clock.vsync(id * 16);
      const at = said.findIndex((m) => m.type === "framed" && m.id === id);
      expect(at).toBeGreaterThanOrEqual(0);
      return { answer: said[at] as Extract<FromWorker, { type: "framed" }>, transfer: transfers[at]! };
    };
    return { frame };
  }

  const RW = BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST;

  it("a readback asked with a frame crosses back with a later frame's answer, its bytes in a buffer of their own", async () => {
    const { frame } = await transferring();
    const data = Uint8Array.from({ length: 32 }, (_, i) => 250 - i * 3);
    // The page's buffer 41 with its bytes, and 16 of them asked for, with frame 1.
    const one = await frame(1, [
      { kind: "buffer", buffer: 41, size: 32, usage: RW, offset: 0, bytes: data.slice().buffer },
      { kind: "readback", buffer: 41, offset: 8, size: 16, channel: 6 },
    ]);
    expect(one.answer.status).toBe(STATUS_OK);
    expect(one.answer.readbacks).toBeNull(); // never with the frame that asked
    const two = await frame(2, null);
    expect(two.answer.readbacks).toBeNull();
    const three = await frame(3, null);
    const readbacks = three.answer.readbacks!;
    expect(readbacks).toHaveLength(1);
    expect(readbacks[0]).toMatchObject({ channel: 6, frame: 1 });
    expect([...new Uint8Array(readbacks[0]!.bytes)]).toEqual([...data.subarray(8, 24)]);
    // its buffer is transferred with the answer, beside the packet's
    expect(three.transfer).toContain(readbacks[0]!.bytes);
    expect(three.transfer).toContain(three.answer.buffer);
    expect((await frame(4, null)).answer.readbacks).toBeNull(); // once
  });

  it("writes a buffer again under the page's number, answers each frame's own bytes, and asks nothing of a freed one", async () => {
    const { frame } = await transferring();
    await frame(1, [
      { kind: "buffer", buffer: 7, size: 8, usage: RW, offset: 0, bytes: Uint8Array.of(1, 1, 1, 1, 2, 2, 2, 2).buffer },
      { kind: "readback", buffer: 7, offset: 0, size: 8, channel: 1 },
    ]);
    // the same number: the worker's buffer is written, not made again
    await frame(2, [
      { kind: "buffer", buffer: 7, size: 8, usage: RW, offset: 4, bytes: Uint8Array.of(9, 9, 9, 9).buffer },
      { kind: "readback", buffer: 7, offset: 0, size: 8, channel: 2 },
    ]);
    // frame 1's readback holds what the buffer held when frame 1 asked: frame 2's write is not in it
    const three = await frame(3, null);
    expect(three.answer.readbacks?.map((r) => [r.channel, r.frame, ...new Uint8Array(r.bytes)])).toEqual([[1, 1, 1, 1, 1, 1, 2, 2, 2, 2]]);
    // freed with frame 4, before frame 2's readback was answered: it went with the buffer, and nothing more is asked of it
    const four = await frame(4, [{ kind: "bufferFree", buffer: 7 }, { kind: "readback", buffer: 7, offset: 0, size: 8, channel: 3 }]);
    expect(four.answer.readbacks).toBeNull();
    for (let id = 5; id <= 7; id++) expect((await frame(id, null)).answer.readbacks).toBeNull();
    // a readback of a number the worker has no buffer for answers nothing, and a frame goes on
    const eight = await frame(8, [{ kind: "readback", buffer: 99, offset: 0, size: 4, channel: 4 }]);
    expect(eight.answer.status).toBe(STATUS_OK);
  });
});

describe("the uploads protocol 12 names before their builders (S0i)", () => {
  const bytes = (): ArrayBuffer => new ArrayBuffer(16);
  /** One upload of each kind `UPLOAD_BUILT` lists false, as a page that built them would send it. */
  const unbuilt: Upload[] = [
    { kind: "shader", record: bytes() },
    { kind: "shaderFeature", name: "wetness", bit: 3 },
    { kind: "plugin", record: bytes() },
    { kind: "hostPass", pass: 1, record: bytes(), handles: [8] },
    { kind: "hostPassFree", pass: 1 },
    { kind: "clusterRecords", model: 2, bytes: bytes() },
    { kind: "clusterRecordsFree", model: 2 },
    { kind: "clusterPage", model: 2, page: 0, bytes: bytes() },
    { kind: "clusterPageFree", model: 2, page: 0 },
    { kind: "occluder", what: "geometry", id: 5, bytes: bytes() },
    { kind: "occluderFree", what: "occluder", id: 5 },
    { kind: "palette", joints: 1, bytes: new ArrayBuffer(48) },
  ];

  /** A worker presenting on the null device and a page core's packets: frame `id` with `uploads`, its `framed` answer. */
  async function drawing() {
    const w = await presenting({ width: 0, height: 0 });
    const page = await pageCore();
    const frame = async (id: number, uploads: Upload[] | null) => {
      const packet = page.frame(id);
      await w.send({ type: "frame", id, buffer: packet.buffer, length: packet.length, width: 640, height: 360, uploads, answers: null, spares: null });
      await w.clock.vsync(id * 16);
      return framed(w.said).find((m) => m.id === id)!;
    };
    const warned = () => w.said.filter((m): m is Extract<FromWorker, { type: "warned" }> => m.type === "warned").map((m) => m.text);
    return { frame, warned };
  }

  it("names an upload of every kind that has no builder, and of no kind that has one", () => {
    const listed = (Object.keys(UPLOAD_BUILT) as Upload["kind"][]).filter((kind) => !UPLOAD_BUILT[kind]);
    expect(unbuilt.map((u) => u.kind).sort()).toEqual(listed.sort());
  });

  it.each(unbuilt.map((u) => [u.kind, u] as const))("refuses a %s upload by its name with the task that builds it, counts it, and draws the frame", async (kind, upload) => {
    const { frame, warned } = await drawing();
    const none = await frame(1, null);
    expect([none.status, none.hostRefusals]).toEqual([STATUS_OK, 0]);
    expect(warned()).toEqual([]);
    const one = await frame(2, [upload]);
    expect([one.status, one.dropped, one.hostRefusals]).toEqual([STATUS_OK, false, 1]);
    expect(warned()).toEqual([`the core frame's worker refuses the upload "${kind}" (not built: W12b): the frame is drawn without it. Said once a kind of upload.`]);
    // Again with a later frame, beside one the worker builds: counted again, said once, and the built one is taken.
    const two = await frame(3, [upload, { kind: "buffer", buffer: 7, size: 8, usage: BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST, offset: 0, bytes: new ArrayBuffer(8) }]);
    expect([two.status, two.hostRefusals, two.refusedBuffers]).toEqual([STATUS_OK, 2, null]);
    expect(warned()).toHaveLength(1);
    // The count is the worker's, not the frame's: a frame that carries none still says it.
    expect((await frame(4, null)).hostRefusals).toBe(2);
  });
});

describe("the page's packet feed (W1, W4′)", () => {
  it("asks for a whole first packet, then for what was written, and for more room and a whole packet after one that did not fit", async () => {
    const page = await pageCore();
    const settingsOf = () => page.host.settings;
    page.frame(1);
    expect(page.host.sent.arenaBytes).toBe(FIRST_ROOM);
    const flags = (p: { buffer: ArrayBuffer }) => new DataView(p.buffer).getUint32(PACKET_HEADER.fields.flags.offset, true) & 1;
    const second = page.frame(2);
    expect(flags(second)).toBe(0);
    expect(settingsOf().fullResync).toBe(false);
    // A frame whose packet did not fit: as the host answers it (no packet, the arena as sent).
    const feed = page.feed;
    const missed = feed.collect({ packetLength: 0, sent: { arenaBytes: FIRST_ROOM } } as unknown as CoreHost, { refused: false } as never);
    expect(missed).toBeNull();
    const third = page.frame(3);
    expect(page.host.sent.arenaBytes).toBe(2 * FIRST_ROOM);
    expect(flags(third)).toBe(1);
  });

  it("writes the pacing bound into each packet's FrameSettings.max_frames_in_flight", async () => {
    const page = await pageCore();
    const packet = page.frame(1);
    const at = PACKET_HEADER.stride + PACKET_SECTION.stride + CAPACITIES.stride + FRAME_SETTINGS.fields.maxFramesInFlight.offset;
    expect(new Uint8Array(packet.buffer)[at]).toBe(2);
  });
});

describe("a core call that throws or traps in the worker (task FX13)", () => {
  /**
   * The module's clock (`performance.now`, an import of the module) throws at its next read, once: the read a core call
   * of the worker makes, as a browser call the core makes throws through the module. The worker's own time is its fake
   * clock, and the page's packet is made before this is armed.
   */
  function clockThrowsOnce(): void {
    const real = performance.now.bind(performance);
    let armed = true;
    vi.spyOn(performance, "now").mockImplementation(() => {
      if (!armed) return real();
      armed = false;
      throw new TypeError("thrown by a browser call inside the core");
    });
  }

  /** A worker presenting on a stand-in GPU's first device, and one frame drawn. */
  async function drawing() {
    const page = await pageCore();
    const gpu = standInGpu();
    const clock = new FakeWorkerClock();
    const said: FromWorker[] = [];
    const core = new WorkerCore((m) => void said.push(m), clock, gpu.gpu);
    workers.push(core);
    await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 });
    const frame = async (id: number, packet = page.frame(id)) => {
      await core.handle(frameOf(id, packet));
      await clock.vsync(id * 16);
    };
    await frame(1);
    expect(framed(said).map((m) => m.status)).toEqual([STATUS_OK]);
    /** Why the stand-in's first device was lost, once it is: `"destroyed"` when the worker destroyed it. */
    const firstDeviceLost = async (): Promise<string | undefined> => (await (gpu.devices[0] as unknown as { lost: Promise<{ reason: string }> }).lost).reason;
    return { page, said, frame, firstDeviceLost };
  }

  const failed = (said: FromWorker[]) => said.filter((m): m is Extract<FromWorker, { type: "failed" }> => m.type === "failed");

  it("says failed once with what was thrown, destroys its device, frees the core, and runs no frame after", async () => {
    const { page, said, frame, firstDeviceLost } = await drawing();
    const packet = page.frame(2);
    clockThrowsOnce();
    await frame(2, packet);
    // The page puts a new worker in this one's place on `failed` once it presents (`WorkerSurface.ts`).
    expect(failed(said)).toEqual([{ type: "failed", stage: "present", reason: "the render core threw or trapped (a call into the module threw TypeError: thrown by a browser call inside the core): its module instance is dead" }]);
    expect(framed(said)).toHaveLength(1); // the frame of the death is not answered: lost with the worker
    expect(await firstDeviceLost()).toBe("destroyed"); // what the dead instance made on it is freed with it
    // the realm's one core is free
    const next = await CoreHost.create([], { device: "null" });
    hosts.push(next);
    expect(next.attachNullDevice()).toBe(STATUS_OK);
    next.dispose();
    hosts.pop();
    // a frame that still arrives is answered as not run, and nothing is said again
    await frame(3);
    expect(framed(said).map((m) => m.status)).toEqual([STATUS_OK, STATUS_NOT_INITIALISED]);
    expect(failed(said)).toHaveLength(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("finds a panic in a callback at its next frame, and says failed with the panic's text", async () => {
    const { said, frame } = await drawing();
    // A throw through the module beside the worker's calls, then a second entry that panics on the core's held borrow
    // (the module's hook writes it on the console, as in a browser): no call of the worker saw either.
    const glue = (await import("../wasm/myco_render_null.js")) as unknown as { initSync(): { plan(): number } };
    const beside = glue.initSync();
    clockThrowsOnce();
    expect(() => beside.plan()).toThrow(TypeError);
    expect(() => beside.plan()).toThrow(WebAssembly.RuntimeError);
    expect(failed(said)).toEqual([]);
    await frame(2);
    expect(failed(said)).toEqual([{ type: "failed", stage: "present", reason: expect.stringMatching(/^the render core threw or trapped \(the module panicked: panicked at crates\/render-wasm\/src\/lib\.rs:\d+:\d+:\nRefCell already borrowed\): its module instance is dead$/) as string }]);
    expect(framed(said)).toHaveLength(1);
  });

  /** A worker started on a stand-in GPU whose core's next attaches are `attaches`, one each (then the null build's own). */
  async function startedWith(attaches: ((host: CoreHost, devices: ReturnType<typeof standInGpu>["devices"]) => unknown)[]) {
    const gpu = standInGpu();
    const said: FromWorker[] = [];
    const real = CoreHost.prototype.attachNullDevice;
    const attach = vi.spyOn(CoreHost.prototype, "attachNullDevice").mockImplementation(function (this: CoreHost) {
      const first = attaches.shift();
      return first ? (first(this, gpu.devices) as number) : real.call(this);
    });
    const core = new WorkerCore((m) => void said.push(m), new FakeWorkerClock(), gpu.gpu);
    workers.push(core);
    await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    // the canvas waits for the start, whatever came of it
    await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 });
    return { said, gpu, attach };
  }

  it("says failed when the module never answers the attach to the device, after ten seconds and no sooner; an answer after that changes nothing (task FX17, D14; FX20, D27)", async () => {
    // The browser's build, whose attach is the one that answers later: the module's own export never settles, as when an
    // exception left it in a later task. What ends the wait is the product's (`CoreHost.attachDevice`).
    let land!: (status: number) => void;
    let asked = 0;
    const create = CoreHost.create.bind(CoreHost);
    vi.spyOn(CoreHost, "create").mockImplementation(async (feeds, options) => {
      const host = await create(feeds, options);
      vi.spyOn(host.memory.call, "device_attach_web").mockImplementation((() => {
        asked++;
        return new Promise<number>((resolve) => (land = resolve));
      }) as never);
      return host;
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const gpu = standInGpu();
      const said: FromWorker[] = [];
      const core = new WorkerCore((m) => void said.push(m), new FakeWorkerClock(), gpu.gpu);
      workers.push(core);
      await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "gpu" });
      for (let i = 0; i < 50 && asked === 0; i++) await turns();
      expect(asked).toBe(1);
      await vi.advanceTimersByTimeAsync(9000);
      await turns();
      expect(said).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await turns();
      const failure = { type: "failed", stage: "start", reason: "the render core threw or trapped (its attach to the GPU device did not end within 10 s): its module instance is dead" };
      expect(said).toEqual([failure]);
      land(STATUS_OK);
      await turns();
      expect(said).toEqual([failure]);
      expect(gpu.devices).toHaveLength(1); // and no device is asked for again
    } finally {
      vi.useRealTimers();
    }
    // the realm's one core is free
    const next = await create([], { device: "gpu", wholeFrame: true });
    next.dispose();
  });

  it("goes back to the device's owner for a device lost as the core was attached to it, in a bound of three (task FX17, D15)", async () => {
    const losing = (status: number) => async (_host: CoreHost, devices: { lose(message?: string): void }[]) => {
      devices.at(-1)!.lose("driver reset");
      await turns();
      return status;
    };
    const once = await startedWith([losing(STATUS_OK), losing(STATUS_NO_DEVICE)]);
    expect(once.said).toEqual([{ type: "ready", protocol: WORKER_PROTOCOL }, { type: "presenting" }]);
    expect(once.attach).toHaveBeenCalledTimes(3);
    expect(once.gpu.devices).toHaveLength(3);
    await workers.pop()!.handle({ type: "dispose" });

    vi.restoreAllMocks();
    const always = await startedWith([losing(STATUS_OK), losing(STATUS_OK), losing(STATUS_OK), losing(STATUS_OK)]);
    expect(always.attach).toHaveBeenCalledTimes(4);
    expect(failed(always.said)).toEqual([{ type: "failed", stage: "start", reason: expect.stringContaining("the GPU device was lost as the core was attached to it, 4 times in a row") as string }]);
  });

  it("starts whatever moment of its first attach the device is lost at, also as the owner has just handed it over (D25)", async () => {
    // The loss falls `after` turns of the microtask queue behind the core's making; a start takes fewer than the last.
    const create = CoreHost.create.bind(CoreHost);
    const failures: string[] = [];
    for (let after = 0; after < 24; after++) {
      const gpu = standInGpu();
      const said: FromWorker[] = [];
      vi.spyOn(CoreHost, "create").mockImplementation(async (feeds, options) => {
        const host = await create(feeds, options);
        void (async () => {
          for (let i = 0; i < after; i++) await Promise.resolve();
          gpu.devices[0]!.lose("driver reset");
        })();
        return host;
      });
      const core = new WorkerCore((m) => void said.push(m), new FakeWorkerClock(), gpu.gpu);
      await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
      await core.handle({ type: "canvas", canvas: { width: 0, height: 0 } as unknown as OffscreenCanvas, width: 640, height: 360 });
      await turns();
      for (const m of failed(said)) failures.push(`lost ${after} turns on: ${m.reason.split("\n")[0]}`);
      if (gpu.devices.length !== 2) failures.push(`lost ${after} turns on: ${gpu.devices.length} device(s) made`);
      await core.handle({ type: "dispose" });
    }
    expect(failures).toEqual([]);
  });

  it("is disposed as any worker is, after its core died", async () => {
    const { page, said, frame } = await drawing();
    const packet = page.frame(2);
    clockThrowsOnce();
    await frame(2, packet);
    expect(failed(said)).toHaveLength(1);
    const core = workers.pop()!;
    await core.handle({ type: "dispose" });
    expect(said.at(-1)).toEqual({ type: "disposed" });
  });
});
