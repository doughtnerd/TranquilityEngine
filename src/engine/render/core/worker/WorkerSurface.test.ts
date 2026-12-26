// The core frame in a worker, the page's surface (tasks W1, W4′, W9′): its lifecycle, its frames, its pacing and its
// resizes, with a fake `Worker` (Node has no dedicated worker that takes an `OffscreenCanvas`) that runs the worker's own
// logic (`WorkerCore`) in this process over the core's null-device build, answering asynchronously as a worker does. Time
// is the fakes': the page's clock (`PageClock`: its time, animation frames, visibility and pixel ratio) and, where a test
// paces the worker, the worker's (`WorkerClock`); never wall time. The page half is the engine's: the registered row
// writers (`frame/parts.ts`) into a page core of the module's browser build, which has no device.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import type { RenderSurface } from "../../RenderSurface";
import { CAPACITIES, FRAME_SETTINGS, PACKET_FLAGS, PACKET_HEADER, PACKET_SECTION } from "../abi";
import { STATUS_OK } from "../abi";
import "../frame/parts";
import { workerClock, type WorkerClock } from "./pacing";
import type { FromWorker, ToWorker } from "./protocol";
import { WorkerCore } from "./WorkerCore";
import { WorkerSurface, type PageClock, type WorkerLike } from "./WorkerSurface";

/** The frames the surface lets its worker hold unanswered (`pacing.ts`' `MAX_FRAMES_IN_FLIGHT`). */
const MOST_IN_FLIGHT = 2;

/** The page's clock in a test: time, animation frames, visibility and pixel ratio move only when the test says. */
class FakePageClock implements PageClock {
  t = 0;
  isHidden = false;
  ratio = 1;
  private readonly frames: (() => void)[] = [];
  private readonly visibilityListeners = new Set<() => void>();
  private readonly ratioListeners = new Set<() => void>();

  now(): number {
    return this.t;
  }
  nextFrame(run: () => void): void {
    this.frames.push(run);
  }
  hidden(): boolean {
    return this.isHidden;
  }
  onVisibility(listener: () => void): () => void {
    this.visibilityListeners.add(listener);
    return () => this.visibilityListeners.delete(listener);
  }
  pixelRatio(): number {
    return this.ratio;
  }
  onPixelRatio(listener: () => void): () => void {
    this.ratioListeners.add(listener);
    return () => this.ratioListeners.delete(listener);
  }
  setHidden(hidden: boolean): void {
    this.isHidden = hidden;
    for (const l of this.visibilityListeners) l();
  }
  setRatio(ratio: number): void {
    this.ratio = ratio;
    for (const l of this.ratioListeners) l();
  }
  /** The callbacks asked for the page's next animation frame, run (after the engine's own frame, as the browser orders them). */
  animationFrame(): void {
    for (const run of this.frames.splice(0)) run();
  }
}

/** The worker's clock in a test: animation frames when the test calls `vsync`, and the GPU done when it calls `gpuDone` (while `holdGpu`). */
class FakeWorkerClock implements WorkerClock {
  t = 0;
  holdGpu = false;
  readonly onGpu: (() => void)[] = [];
  private readonly frames: (() => void)[] = [];
  now(): number {
    return this.t;
  }
  nextFrame(run: () => void): void {
    this.frames.push(run);
  }
  workDone(): Promise<void> | null {
    return this.holdGpu ? new Promise((done) => this.onGpu.push(done)) : null;
  }
  vsync(): void {
    this.t += 16;
    for (const run of this.frames.splice(0)) run();
  }
  gpuDone(): void {
    this.onGpu.shift()?.();
  }
}

/** A page canvas that can be transferred, and what it was transferred as. */
interface FakeCanvas {
  style: Record<string, string>;
  tabIndex: number;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  removed: boolean;
  offscreen: { width: number; height: number } | null;
  transferControlToOffscreen(): { width: number; height: number };
  remove(): void;
}

let canvas: FakeCanvas;
let container: { clientWidth: number; clientHeight: number; appendChild(): void };
let observed: (() => void) | null = null;

/** Just enough DOM for a surface in Node: a canvas that can be transferred, a container and a resize observer the test fires. */
function fakeDom(): HTMLElement {
  canvas = {
    style: {},
    tabIndex: 0,
    width: 300,
    height: 150,
    clientWidth: 800,
    clientHeight: 450,
    removed: false,
    offscreen: null,
    transferControlToOffscreen() {
      if (this.offscreen) throw new Error("InvalidStateError: the canvas was already transferred");
      this.offscreen = { width: this.width, height: this.height };
      return this.offscreen;
    },
    remove() {
      this.removed = true;
    },
  };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        observed = callback;
      }
      observe(): void {}
      disconnect(): void {
        observed = null;
      }
    },
  );
  container = { clientWidth: 800, clientHeight: 450, appendChild() {} };
  return container as unknown as HTMLElement;
}

/**
 * A worker in this process: what the page posts reaches `WorkerCore` (the worker's logic) as a message would, after
 * the page's task; what it answers reaches the page the same way. `hold` keeps the `framed` answers back until
 * `release()`. `answer` replaces the worker's logic with a fixed answer to `start`.
 */
class FakeWorker implements WorkerLike {
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: ToWorker[] = [];
  terminated = false;
  hold = false;
  private held: FromWorker[] = [];
  /** Rewrites what the worker answers before it is posted (a test's fault). */
  rewrite: ((message: FromWorker) => FromWorker) | null = null;
  private readonly core: WorkerCore;
  /** The most frames that were ever sent and not answered at once, as the page posted them. */
  mostUnanswered = 0;
  /** The ids of the frames the page sent and of those answered to it, in order. */
  readonly sentIds: number[] = [];
  readonly answeredIds: number[] = [];
  /** Each packet's `FrameSettings.max_frames_in_flight`, as posted. */
  readonly maxInFlight: number[] = [];

  /** @param clock the worker's clock (default: the worker scope's, which in Node draws each frame as it arrives and waits on no GPU) */
  constructor(
    private readonly answer: FromWorker | null = null,
    clock: WorkerClock = workerClock(),
  ) {
    this.core = new WorkerCore((message) => this.reply(message), clock);
  }

  postMessage(message: ToWorker): void {
    this.sent.push(message);
    // A real transfer detaches the buffer; here the page may refill it once answered, so its flags are read now.
    if (message.type === "frame") {
      const view = new DataView(message.buffer);
      this.flags.push(view.getUint32(PACKET_HEADER.fields.flags.offset, true));
      const settings = PACKET_HEADER.stride + PACKET_SECTION.stride + CAPACITIES.stride;
      const at = settings + FRAME_SETTINGS.fields.clearColor.offset;
      this.clears.push([0, 1, 2].map((i) => view.getFloat32(at + i * 4, true)));
      this.maxInFlight.push(view.getUint8(settings + FRAME_SETTINGS.fields.maxFramesInFlight.offset));
      this.sentIds.push(message.id);
      this.mostUnanswered = Math.max(this.mostUnanswered, this.sentIds.length - this.answeredIds.length);
    }
    setTimeout(() => {
      if (this.terminated) return;
      if (this.answer && message.type === "start") this.reply(this.answer);
      else void this.core.handle(message);
    }, 0);
  }

  terminate(): void {
    this.terminated = true;
  }

  /** The `framed` answers held back, delivered now. */
  release(): void {
    this.hold = false;
    for (const message of this.held.splice(0)) this.deliver(message);
  }

  private reply(message: FromWorker): void {
    const m = this.rewrite ? this.rewrite(message) : message;
    if (this.hold && m.type === "framed") this.held.push(m);
    else this.deliver(m);
  }

  private deliver(message: FromWorker): void {
    setTimeout(() => {
      if (this.terminated) return;
      if (message.type === "framed") this.answeredIds.push(message.id);
      this.onmessage?.({ data: message });
    }, 0);
  }

  types(): string[] {
    return this.sent.map((m) => m.type);
  }

  /** The `frame` messages the page sent, in order. */
  frames(): Extract<ToWorker, { type: "frame" }>[] {
    return this.sent.filter((m): m is Extract<ToWorker, { type: "frame" }> => m.type === "frame");
  }

  /** The header flags of each packet the page sent, in order, as they were when it was posted. */
  private readonly flags: number[] = [];
  packetFlags(): number[] {
    return [...this.flags];
  }

  /** The clear colour in each packet's `FrameSettings`, as it was when posted: what the worker's core clears to. */
  private readonly clears: number[][] = [];
  packetClears(): number[][] {
    return this.clears.map((c) => [...c]);
  }
}

/** A fallback that records what it was made on and what it was asked. */
function fakeFallback(): { make: (c: HTMLCanvasElement) => RenderSurface; made: HTMLCanvasElement[]; calls: string[] } {
  const made: HTMLCanvasElement[] = [];
  const calls: string[] = [];
  const make = (c: HTMLCanvasElement): RenderSurface => {
    made.push(c);
    return {
      surface: c as never,
      started: Promise.resolve(true),
      pixelGrid: () => ({ width: 1, height: 1, pixelRatio: 1 }),
      sync: () => void calls.push("sync"),
      render: () => void calls.push("render"),
      release: () => {},
      releaseWorld: () => {},
      dispose: () => void calls.push("dispose"),
      preloadTextures: async () => {},
      warmUp: async () => {},
      diagnostics: () => ({}) as never,
      editorViewport: () => ({}) as never,
    };
  };
  return { make, made, calls };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
/** Lets every message in flight between the page and the fake worker arrive. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await tick();
};

let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;
let tier = "";
const surfaces: WorkerSurface[] = [];

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The page clock of the last surface made. */
let page: FakePageClock;

function surface(world: World, worker: FakeWorker | (() => WorkerLike), fallback = fakeFallback(), clock = new FakePageClock()): WorkerSurface {
  const spawn = typeof worker === "function" ? worker : () => worker;
  page = clock;
  const s = new WorkerSurface(fakeDom(), world.settings, "runtime", { spawn, fallback: fallback.make, device: "null", clock });
  surfaces.push(s);
  return s;
}

/** `n` page frames, 16 ms of the page's clock apart: the engine's sync and render, then what else asked for that animation frame. */
async function frames(s: WorkerSurface, world: World, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    page.t += 16;
    s.sync(world);
    s.render(world);
    page.animationFrame();
    await settle();
  }
}

/** `n` page frames with no message let through between them (a stalled worker's: nothing arrives meanwhile). */
function quickFrames(s: WorkerSurface, world: World, n: number): void {
  for (let i = 0; i < n; i++) {
    page.t += 16;
    s.sync(world);
    s.render(world);
    page.animationFrame();
  }
}

/** The surface's pacing as its diagnostics give it. */
const pacing = (s: WorkerSurface) => s.diagnostics().features.coreWorker!;

/** Two canvas cameras and three cubes (the shape of `frame/worldRows.test.ts`' scene). */
function scene(): void {
  for (const [name, z] of [["wide", -10], ["map", -12]] as const) {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100, depth: z } as never);
  }
  for (const [name, x] of [["a", -2], ["b", 2], ["c", 0]] as const) {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, 0);
    node.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
  }
}

const saidOnce = (spy: MockInstance<(...args: unknown[]) => void>, text: string): number => spy.mock.calls.filter((c) => String(c[0]).includes(text)).length;

describe("the core frame in a worker: the page's surface (W1)", () => {
  it("starts the worker, sends the canvas once the worker is ready, and has the worker plan and present the page's rows", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    // The canvas went to the worker only after "ready", once, at its drawing-buffer size; it is still the page's element.
    expect(worker.types()).toEqual(["start", "canvas"]);
    const sentCanvas = worker.sent[1] as Extract<ToWorker, { type: "canvas" }>;
    expect(sentCanvas.canvas).toBe(canvas.offscreen);
    expect([sentCanvas.width, sentCanvas.height]).toEqual([800, 450]);
    expect(s.surface).toBe(canvas as never);

    await frames(s, world, 3);
    expect(worker.types().filter((t) => t === "frame")).toHaveLength(3);
    // The first packet brings the worker whole; the next ones carry what was written.
    expect(worker.packetFlags().map((f) => f & PACKET_FLAGS.FULL_RESYNC)).toEqual([PACKET_FLAGS.FULL_RESYNC, 0, 0]);
    // The worker planned the page's rows from the packets alone: both cameras' views, and in each view's geometry pass
    // the cubes' one batch (a range) with its three instances; and drew the frame.
    expect(s.diagnostics().features.coreWorker).toMatchObject({ frames: 3, resyncs: 0, views: 2, ranges: 2, instances: 6, status: STATUS_OK });
    expect(Graphics.frameStats.internalWidth).toBe(800);
    expect(Graphics.frameStats.backend).toBe("webgpu");
    expect(error).not.toHaveBeenCalled();
    expect(s.diagnostics().started).toBe(true);
  });

  it("carries the project's background to the worker's frame as its clear colour, following a change", async () => {
    const world = World.require();
    world.settings.display.backgroundColor = "#ff8000";
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 2);
    world.settings.display.backgroundColor = "#0000ff";
    await frames(s, world, 2);
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-6);
    const [one, two, three, four] = worker.packetClears();
    expect(one![0]).toBeCloseTo(1, 5);
    expect(one![1]).toBeGreaterThan(0.2); // #80 is a middle green, in whatever space the core is told
    expect(one![2]).toBe(0);
    expect(near(two!, one!)).toBe(true); // unchanged: the same colour again
    expect([three![0], three![2]]).toEqual([0, 1]);
    expect(near(four!, three!)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("sends the drawing buffer's new size with the next frame, which the worker gives its canvas as it draws that frame (W9′)", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    container.clientWidth = 640;
    container.clientHeight = 360;
    observed!();
    observed!(); // the same size again changes nothing more
    await settle();
    // No size outside a frame: the canvas keeps the size of the frame on screen until the frame built for the new one.
    expect(worker.types().filter((t) => t === "resize")).toEqual([]);
    expect([canvas.offscreen!.width, canvas.offscreen!.height]).toEqual([800, 450]);
    expect(canvas.style.width).toBe("640px");
    await frames(s, world, 1);
    expect(worker.frames().map((f) => [f.width, f.height])).toEqual([
      [800, 450],
      [640, 360],
    ]);
    expect([canvas.offscreen!.width, canvas.offscreen!.height]).toEqual([640, 360]);
    expect(Graphics.frameStats.internalWidth).toBe(640);
    expect(canvas.style.objectFit).toBe("cover"); // the last frame is scaled into a resized box uniformly, never stretched
    expect(error).not.toHaveBeenCalled();
  });

  it("a resize asks for a frame at the new size when nothing else draws the World (W9′)", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    container.clientWidth = 640;
    container.clientHeight = 360;
    observed!();
    // No engine frame follows (a paused game): the page's next animation frame redraws the World.
    page.animationFrame();
    await settle();
    expect(worker.frames().map((f) => [f.id, f.width, f.height])).toEqual([
      [1, 800, 450],
      [2, 640, 360],
    ]);
    // An engine frame that builds first leaves nothing owed: the animation frame asked for redraws nothing more.
    container.clientWidth = 320;
    container.clientHeight = 180;
    observed!();
    s.sync(world);
    s.render(world);
    page.animationFrame();
    await settle();
    expect(worker.frames().map((f) => [f.id, f.width])).toEqual([
      [1, 800],
      [2, 640],
      [3, 320],
    ]);
  });

  it("follows the device pixel ratio: a change sizes the next frame's buffer (W9′)", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    page.setRatio(2);
    await frames(s, world, 1);
    expect(worker.frames().map((f) => [f.width, f.height])).toEqual([
      [800, 450],
      [1600, 900],
    ]);
    expect(s.pixelGrid()).toEqual({ width: 800, height: 450, pixelRatio: 2 });
  });

  it("builds nothing for a canvas without a size, and counts no wait for it (W9′)", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    canvas.clientWidth = 0; // `display: none`
    observed!(); // the canvas's own observer would read it; the surface's resize reads it again
    await frames(s, world, 3);
    expect(worker.frames()).toEqual([]);
    expect(pacing(s).waits).toBe(0);
    canvas.clientWidth = 800;
    observed!();
    await frames(s, world, 1);
    expect(worker.frames()).toHaveLength(1);
  });

  it("tells the worker to let go when disposed, terminates it once it has, and takes the canvas off the page", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    s.dispose();
    expect(worker.types().at(-1)).toBe("dispose");
    expect(canvas.removed).toBe(true);
    expect(worker.terminated).toBe(false); // it lets go of its device first
    await settle();
    expect(worker.terminated).toBe(true);
  });

  it("a surface disposed while its worker starts never sends the canvas, and resolves false", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    s.dispose();
    expect(await s.started).toBe(false);
    await settle();
    expect(worker.types()).toEqual(["start", "dispose"]);
    expect(canvas.offscreen).toBeNull();
    expect(worker.terminated).toBe(true);
  });

  it("falls back to the page, on the same canvas and with one warning, when the worker answers that it failed", async () => {
    const world = World.require();
    const worker = new FakeWorker({ type: "failed", stage: "start", reason: "no WebGPU adapter in the worker" });
    const fallback = fakeFallback();
    const s = surface(world, worker, fallback);
    expect(await s.started).toBe(true); // the fallback's
    expect(fallback.made).toEqual([canvas]);
    expect(canvas.offscreen).toBeNull(); // never transferred: the page draws on it
    expect(saidOnce(warn, "the core frame's worker could not start (no WebGPU adapter in the worker)")).toBe(1);
    expect(worker.types()).toEqual(["start", "dispose"]);
    s.sync(world);
    s.render(world);
    s.dispose();
    expect(fallback.calls).toEqual(["sync", "render", "dispose"]);
  });

  it("falls back when the worker cannot be made, its script fails before it is ready, or it speaks another protocol", async () => {
    const world = World.require();
    const cases: [string, () => WorkerLike][] = [
      [
        "could not be made",
        () => {
          throw new Error("SecurityError");
        },
      ],
      [
        "its script failed",
        () => {
          const w = new FakeWorker();
          w.postMessage = () => void setTimeout(() => w.onerror?.({ message: "the module did not load" }), 0);
          return w;
        },
      ],
      ["speaks protocol 99", () => new FakeWorker({ type: "ready", protocol: 99 })],
    ];
    for (const [reason, spawn] of cases) {
      const fallback = fakeFallback();
      const s = surface(world, spawn, fallback);
      expect(await s.started).toBe(true);
      expect(fallback.made).toHaveLength(1);
      expect(saidOnce(warn, reason)).toBe(1);
      s.dispose();
    }
  });

  it("sends the next packet whole after the worker dropped one, and says a failed frame once a status", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    // Frame 1 (whole, the first) is answered dropped; frames 3 and 4 with STATUS_DEVICE (7).
    const faults: (string | null)[] = ["dropped", null, "status", "status", null];
    worker.rewrite = (m) => {
      if (m.type !== "framed") return m;
      const fault = faults.shift();
      return fault === "dropped" ? { ...m, dropped: true } : fault === "status" ? { ...m, status: 7 } : m;
    };
    await frames(s, world, 5);
    expect(worker.packetFlags().map((f) => f & PACKET_FLAGS.FULL_RESYNC)).toEqual([1, 1, 0, 0, 0].map((b) => b * PACKET_FLAGS.FULL_RESYNC));
    expect(saidOnce(error, "execute_frame returned status 7")).toBe(1);
  });
});

// Each page frame here lets the fake worker's messages through (timer turns, a few ms each on Windows): more time.
describe("the core frame in a worker: pacing (W4′)", { timeout: 30_000 }, () => {
  /** A fourth cube, made while the page waits. */
  const fourthCube = () => {
    const node = GameObject.create("d");
    node.transform!.position.set(4, 0, 0);
    node.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
  };
  const whole = (worker: FakeWorker) => worker.packetFlags().map((f) => (f & PACKET_FLAGS.FULL_RESYNC ? 1 : 0));

  it("a page faster than the display waits: never more than two frames unanswered, none dropped, ids one by one", async () => {
    const world = World.require();
    scene();
    const clock = new FakeWorkerClock();
    const worker = new FakeWorker(null, clock);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    // Three page frames to each of the worker's animation frames, for 30 page frames.
    for (let i = 0; i < 30; i++) {
      await frames(s, world, 1);
      if (i % 3 === 2) {
        clock.vsync();
        await settle();
      }
    }
    expect(worker.mostUnanswered).toBe(MOST_IN_FLIGHT);
    const sent = worker.sentIds;
    expect(sent).toEqual(sent.map((_, i) => i + 1)); // from 1, one by one: none repeated, none going back
    expect(sent.length).toBeGreaterThanOrEqual(10); // one a worker frame, and the two the page ran ahead
    expect(sent.length).toBeLessThanOrEqual(10 + MOST_IN_FLIGHT);
    expect(pacing(s).waits).toBe(30 - sent.length); // every page frame either built or waited
    // Nothing dropped: no packet after the first is whole (a dropped or unsent packet makes the next one whole).
    expect(whole(worker)).toEqual(sent.map((_, i) => (i === 0 ? 1 : 0)));
    expect(worker.maxInFlight.every((m) => m === MOST_IN_FLIGHT)).toBe(true); // FrameSettings.max_frames_in_flight
    expect(worker.answeredIds).toEqual(sent.slice(0, worker.answeredIds.length));
    expect(error).not.toHaveBeenCalled();
  });

  it("a worker slower than the page (its GPU at 1.5 frames): the page builds on the first frame after each answer", async () => {
    const world = World.require();
    scene();
    const clock = new FakeWorkerClock();
    clock.holdGpu = true;
    const worker = new FakeWorker(null, clock);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    let lateBuilds = 0;
    for (let i = 0; i < 24; i++) {
      const before = pacing(s).inFlight;
      const sentBefore = worker.sentIds.length;
      await frames(s, world, 1);
      // A page frame that had room built a frame: the page is never held back beyond the rule.
      if (before < MOST_IN_FLIGHT && worker.sentIds.length === sentBefore) lateBuilds++;
      clock.vsync();
      if (i % 3 !== 0) clock.gpuDone(); // two GPU completions every three frames
      await settle();
    }
    expect(lateBuilds).toBe(0);
    expect(worker.mostUnanswered).toBeLessThanOrEqual(MOST_IN_FLIGHT);
    const answered = worker.answeredIds.length;
    expect(answered).toBeGreaterThan(10);
    expect(worker.sentIds.length).toBeLessThanOrEqual(answered + MOST_IN_FLIGHT);
    expect(whole(worker).slice(1).every((w) => w === 0)).toBe(true);
  });

  it("a stalled worker: the page waits without sending or growing anything, then the first packet after carries every change", async () => {
    const world = World.require();
    scene();
    const clock = new FakeWorkerClock();
    const worker = new FakeWorker(null, clock);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    clock.vsync();
    await settle();
    expect(pacing(s)).toMatchObject({ instances: 6, inFlight: 0 });
    clock.holdGpu = true; // the worker's GPU stops answering
    clock.vsync();
    await frames(s, world, 2);
    clock.vsync(); // the first is on the GPU, the second waits behind it
    await settle();
    quickFrames(s, world, 50);
    fourthCube();
    quickFrames(s, world, 10);
    await settle();
    expect(worker.sentIds).toEqual([1, 2, 3]);
    expect(pacing(s)).toMatchObject({ inFlight: MOST_IN_FLIGHT, waits: 60 });
    // Recovery: the GPU answers; the page builds at once, and that packet (not whole) brings the fourth cube.
    clock.holdGpu = false;
    clock.gpuDone();
    await settle();
    clock.vsync(); // frame 3, waiting behind frame 2
    await settle();
    await frames(s, world, 1);
    clock.vsync();
    await settle();
    expect(worker.sentIds).toEqual([1, 2, 3, 4]);
    expect(whole(worker)).toEqual([1, 0, 0, 0]);
    expect(pacing(s)).toMatchObject({ presented: 4, inFlight: 0, views: 2, instances: 8, status: STATUS_OK });
    expect(worker.mostUnanswered).toBe(MOST_IN_FLIGHT);
  });

  it("a frame that waited is drawn at the page's next animation frame when the World does not step (a paused game)", async () => {
    const world = World.require();
    scene();
    const clock = new FakeWorkerClock();
    clock.holdGpu = true;
    const worker = new FakeWorker(null, clock);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 2);
    clock.vsync();
    await settle();
    fourthCube(); // the last change before the game pauses: its frame finds no room
    await frames(s, world, 1);
    expect(worker.sentIds).toEqual([1, 2]);
    // No more engine frames. The worker's answer asks for an animation frame, which redraws the World.
    clock.holdGpu = false;
    clock.gpuDone();
    await settle();
    page.animationFrame();
    await settle();
    expect(worker.sentIds).toEqual([1, 2, 3]);
    clock.vsync();
    await settle();
    clock.vsync();
    await settle();
    expect(pacing(s)).toMatchObject({ presented: 3, instances: 8 });
  });

  it("a hidden page sends nothing and tells the worker; shown again, both resume without a burst", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    page.setHidden(true);
    await frames(s, world, 5); // (a browser runs no animation frames for a hidden page; any that comes builds nothing)
    expect(worker.frames()).toHaveLength(1);
    expect(pacing(s).waits).toBe(0);
    page.setHidden(false);
    await frames(s, world, 1);
    expect(worker.sent.filter((m) => m.type === "visibility")).toEqual([
      { type: "visibility", visible: false },
      { type: "visibility", visible: true },
    ]);
    expect(worker.frames()).toHaveLength(2); // one frame for one page frame
  });

  it("fills Graphics.frameStats from the page's clock and the worker's answers, and says the presented frame's age", async () => {
    const world = World.require();
    scene();
    const clock = new FakeWorkerClock();
    const worker = new FakeWorker(null, clock);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1); // sent at the page's 16 ms
    page.t = 40;
    clock.vsync();
    await settle(); // answered at the page's 40 ms
    await frames(s, world, 1);
    expect(pacing(s)).toMatchObject({ presented: 1, presentedAgeMs: 24, maxInFlight: MOST_IN_FLIGHT, inFlight: 1 });
    const stats = Graphics.frameStats;
    expect(stats.frameMs).toBe(40);
    expect([stats.internalWidth, stats.internalHeight]).toEqual([800, 450]);
    expect(Number.isNaN(stats.gpuMs)).toBe(true); // no pass is timed on the null device, as on the page's core frame
    expect(stats.passMs).toBeNull();
    expect(stats.coreSeamMs).toBe(0);
    expect(stats.backend).toBe("webgpu");
  });
});
