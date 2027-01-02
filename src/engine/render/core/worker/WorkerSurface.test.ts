// The core frame in a worker, the page's surface (tasks W1, W4′, W9′, W5′): its lifecycle, its frames, its pacing, its
// resizes, a device lost in the worker and a worker that dies or hangs, with a fake `Worker` (Node has no dedicated
// worker that takes an `OffscreenCanvas`) that runs the worker's own logic (`WorkerCore`) in this process over the
// core's null-device build, answering asynchronously as a worker does. Time is the fakes': the page's clock
// (`PageClock`: its time, animation frames, visibility and pixel ratio) and, where a test paces the worker, the worker's
// (`WorkerClock`); never wall time (the device owner's retry delays run on Vitest's fake timers). The page half is the
// engine's: the registered row writers (`frame/parts.ts`) into a page core of the module's browser build, which has no
// device.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { LensFlare, Light } from "../../components";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import type { RenderSurface } from "../../RenderSurface";
import { meshesIfLoaded } from "../../../scene/models";
import { DRAW_FLAGS, NO_INDEX } from "../../../scene/partition/cellFile";
import { hlodProxiesOf } from "../../hlod/proxies";
import { STATIC_ROW, staticBlockRoute, type StaticBlockCell } from "../../staticBlocks";
import { CAPACITIES, COUNTERS, COUNTERS_KIND_CLUSTERS, FRAME_SETTINGS, LIGHT, PACKET_FLAGS, PACKET_HEADER, PACKET_SECTION } from "../abi";
import { ERROR, MESH_STREAMS, RING_HEADER, STATUS_DEVICE, STATUS_OK, WIRE_HEADER } from "../abi";
import { RING_DATA } from "../rings";
import { coreBuffers } from "../coreBuffers";
import { CoreHost as CoreHostClass, type CoreHost } from "../CoreHost";
import { reportAs, reported } from "../coreReport.testSupport";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "../frame/CoreSurface";
import { registerRowWriter } from "../frame/hooks";
import { BUFFER_USAGE, HostBuffers } from "../HostBuffers";
import "../frame/parts";
import type { Gpu, GpuDeviceDescriptor } from "../gpu/webgpu";
import { HANG_MIN_FRAMES, HANG_MS, workerClock, type WorkerClock } from "./pacing";
import { WORKER_PROTOCOL, type FromWorker, type ToWorker, type Upload } from "./protocol";
import { WorkerCore } from "./WorkerCore";
import { WorkerSurface, type PageClock, type WorkerLike } from "./WorkerSurface";

/** The frames a static cell waits for a mesh the core refuses (`staticBlockRows.ts`' `REFUSED_FRAMES`): the frames owed must outlast them. */
const REFUSED_CELL_FRAMES = 60;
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
  offsetLeft: number;
  offsetTop: number;
  removed: boolean;
  parentNode: FakeContainer | null;
  readonly nextSibling: FakeCanvas | null;
  attributes: Record<string, string>;
  offscreen: { width: number; height: number } | null;
  transferControlToOffscreen(): { width: number; height: number };
  setAttribute(name: string, value: string): void;
  remove(): void;
}

/** The surface's container: its children in order, as the DOM keeps them. */
interface FakeContainer {
  clientWidth: number;
  clientHeight: number;
  children: FakeCanvas[];
  appendChild(child: FakeCanvas): void;
  insertBefore(child: FakeCanvas, before: FakeCanvas | null): void;
}

/** The first canvas made: the surface's page canvas. */
let canvas: FakeCanvas;
/** Every canvas made, in order. */
let canvases: FakeCanvas[];
let container: FakeContainer;
let observed: (() => void) | null = null;

function fakeCanvas(): FakeCanvas {
  const made: FakeCanvas = {
    style: {},
    tabIndex: 0,
    width: 300,
    height: 150,
    clientWidth: 800,
    clientHeight: 450,
    offsetLeft: 0,
    offsetTop: 0,
    removed: false,
    parentNode: null,
    get nextSibling() {
      const siblings = this.parentNode?.children;
      return siblings ? (siblings[siblings.indexOf(this) + 1] ?? null) : null;
    },
    attributes: {},
    offscreen: null,
    transferControlToOffscreen() {
      if (this.offscreen) throw new Error("InvalidStateError: the canvas was already transferred");
      this.offscreen = { width: this.width, height: this.height };
      return this.offscreen;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    remove() {
      this.removed = true;
      const siblings = this.parentNode?.children;
      if (siblings?.includes(this)) siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
    },
  };
  canvases.push(made);
  return made;
}

/** Just enough DOM for a surface in Node: canvases that can be transferred, a container and a resize observer the test fires. */
function fakeDom(): HTMLElement {
  canvases = [];
  canvas = fakeCanvas();
  let first = true;
  vi.stubGlobal("document", {
    createElement: () => {
      if (!first) return fakeCanvas();
      first = false;
      return canvas;
    },
  });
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
  container = {
    clientWidth: 800,
    clientHeight: 450,
    children: [],
    appendChild(child) {
      this.insertBefore(child, null);
    },
    insertBefore(child, before) {
      const was = child.parentNode?.children; // an element already in a parent is moved, as the DOM does
      if (was?.includes(child)) was.splice(was.indexOf(child), 1);
      child.parentNode = this;
      const at = before ? this.children.indexOf(before) : -1;
      if (at < 0) this.children.push(child);
      else this.children.splice(at, 0, child);
    },
  };
  return container as unknown as HTMLElement;
}

/**
 * A worker in this process: what the page posts reaches `WorkerCore` (the worker's logic) as a message would, after
 * the page's task; what it answers reaches the page the same way. `hold` keeps the `framed` answers back until
 * `release()`. `answer` replaces the worker's logic with a fixed answer to `start`.
 */
/**
 * Each worker's core letting go (the worker ended, or told to `dispose`), which a test's end waits for. A browser's
 * worker has its own module, so its core is gone with it; here every fake worker's core is in this process's one
 * module, which holds one core at a time, so a worker still letting go would keep the next test's from starting.
 */
const leaving: unknown[] = [];

class FakeWorker implements WorkerLike {
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  readonly sent: ToWorker[] = [];
  terminated = false;
  hold = false;
  private held: FromWorker[] = [];
  /** Rewrites what the worker answers before it is posted (a test's fault). */
  rewrite: ((message: FromWorker) => FromWorker) | null = null;
  /** Rewrites what the page posts before the worker reads it (what a page of another writer would send). */
  outgoing: ((message: ToWorker) => ToWorker) | null = null;
  private readonly core: WorkerCore;
  /** The most frames that were ever sent and not answered at once, as the page posted them. */
  mostUnanswered = 0;
  /** The ids of the frames the page sent and of those answered to it, in order. */
  readonly sentIds: number[] = [];
  readonly answeredIds: number[] = [];
  /** Each packet's `FrameSettings.max_frames_in_flight`, as posted. */
  readonly maxInFlight: number[] = [];

  /**
   * @param clock the worker's clock (default: the worker scope's, which in Node draws each frame as it arrives and waits on no GPU)
   * @param gpu the stand-in GPU the worker's device owner requests its devices from (none: the null build follows no device)
   */
  constructor(
    private readonly answer: FromWorker | null = null,
    clock: WorkerClock = workerClock(),
    gpu?: Gpu,
  ) {
    this.core = new WorkerCore((message) => this.reply(message), clock, gpu);
  }

  postMessage(posted: ToWorker): void {
    const message = this.outgoing ? this.outgoing(posted) : posted;
    this.sent.push(message);
    // A real transfer detaches the buffer; here the page may refill it once answered, so its flags are read now.
    if (message.type === "frame") {
      const view = new DataView(message.buffer);
      this.flags.push(view.getUint32(PACKET_HEADER.fields.flags.offset, true));
      const settings = PACKET_HEADER.stride + PACKET_SECTION.stride + CAPACITIES.stride;
      const at = settings + FRAME_SETTINGS.fields.clearColor.offset;
      this.clears.push([0, 1, 2].map((i) => view.getFloat32(at + i * 4, true)));
      this.clocks.push({ time: view.getFloat64(settings + FRAME_SETTINGS.fields.time.offset, true), fade: view.getFloat64(settings + FRAME_SETTINGS.fields.fadeTime.offset, true) });
      this.numbers.push(view.getUint32(settings + FRAME_SETTINGS.fields.frame.offset, true));
      this.maxInFlight.push(view.getUint8(settings + FRAME_SETTINGS.fields.maxFramesInFlight.offset));
      this.sentIds.push(message.id);
      this.mostUnanswered = Math.max(this.mostUnanswered, this.sentIds.length - this.answeredIds.length);
    }
    const handled = new Promise<unknown>((done) =>
      setTimeout(() => {
        if (this.terminated) done(undefined);
        else if (this.answer && message.type === "start") done(this.reply(this.answer));
        else done(this.core.handle(message));
      }, 0),
    );
    if (message.type === "dispose") leaving.push(handled);
  }

  /** As a browser ends a worker: nothing more arrives from it, and what it held (its core, its device) is gone with it. */
  terminate(): void {
    this.terminated = true;
    leaving.push(this.core.handle({ type: "dispose" }));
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

  /** The two clocks in each packet's `FrameSettings`, as they were when posted: the game's (`time`) and the crossfades' (`fade_time`). */
  private readonly clocks: { time: number; fade: number }[] = [];
  packetClocks(): { time: number; fade: number }[] {
    return this.clocks.map((c) => ({ ...c }));
  }

  /** The frame number in each packet's `FrameSettings`, as it was when posted. */
  private readonly numbers: number[] = [];
  packetNumbers(): readonly number[] {
    return [...this.numbers];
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
/** The engine of the test's World: stepped where a test moves the World's clocks. */
let engine: Engine;
const surfaces: WorkerSurface[] = [];

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(async () => {
  vi.useRealTimers();
  for (const s of surfaces.splice(0)) s.dispose();
  await Promise.all(leaving.splice(0));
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

/** `n` page frames with no message let through between them (a stalled worker's: nothing arrives meanwhile), `ms` of the page's clock apart. */
function quickFrames(s: WorkerSurface, world: World, n: number, ms = 16): void {
  for (let i = 0; i < n; i++) {
    page.t += ms;
    s.sync(world);
    s.render(world);
    page.animationFrame();
  }
}

/** The surface's pacing as its diagnostics give it. */
const pacing = (s: WorkerSurface) => s.diagnostics().features.coreWorker!;

/** Two canvas cameras and three cubes (the shape of `frame/worldRows.test.ts`' scene). */
function scene(): void {
  // (no view is culled on the GPU: a draw is a direct one, logged with its instances)
  for (const [name, z] of [["wide", -10], ["map", -12]] as const) {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100, depth: z, occlusionCulling: false } as never);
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
    // (the tier draws two thirds of each side and puts the frames together at the whole size)
    expect([Graphics.frameStats.internalWidth, Graphics.frameStats.outputWidth]).toEqual([534, 800]);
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

  it("numbers its frames itself, one after another, in a World drawn and not stepped as in a stepped one: the core plans a kind once a number", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    for (const seconds of [0, 0, 1 / 60, 1 / 60, 0]) {
      if (seconds > 0) engine.step(seconds);
      await frames(s, world, 1);
    }
    const numbers = worker.packetNumbers();
    expect(numbers.map((n) => n - numbers[0]!)).toEqual([0, 1, 2, 3, 4]);
  });

  it("sends the fade clock in each packet's settings beside the game's: the World's real seconds at any time scale, a 60th of a second for a frame it did not move in (K68)", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    /** One page frame after the engine was stepped by `seconds` (0: the World is drawn again, not stepped): the clocks of the packet it sent. */
    const packet = async (seconds: number): Promise<{ time: number; fade: number }> => {
      const before = worker.packetClocks().length;
      if (seconds > 0) engine.step(seconds);
      await frames(s, world, 1);
      const sent = worker.packetClocks();
      expect(sent.length, "one packet a frame").toBe(before + 1);
      return sent.at(-1)!;
    };
    // a World drawn and not stepped (the editor's, a paused game's redraw): the fade clock moves a 60th a frame
    const first = await packet(0);
    expect(first).toEqual({ time: 0, fade: 1 / 60 });
    const second = await packet(0);
    expect(second.time).toBe(0);
    expect(second.fade - first.fade).toBeCloseTo(1 / 60, 12);
    // stepped at a time scale of 0: the game's clock stands still, and the fade clock moves by the real seconds
    world.time.timeScale = 0;
    let last = second;
    for (let i = 0; i < 4; i++) {
      const now = await packet(0.125);
      expect(now.time).toBe(0);
      expect(now.fade - last.fade).toBeCloseTo(0.125, 12);
      last = now;
    }
    // at a time scale of 2 the game's clock runs twice as far, and the fade clock by the same real seconds
    world.time.timeScale = 2;
    for (let i = 0; i < 4; i++) {
      const now = await packet(0.125);
      expect(now.time - last.time).toBe(0.25);
      expect(now.fade - last.fade).toBeCloseTo(0.125, 12);
      last = now;
    }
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
      // A worker built before CM4's seam S4 (protocol 20: table 33, a longer `Capacities`) is refused the same way.
      ["speaks protocol 19 and this page 23", () => new FakeWorker({ type: "ready", protocol: 19 })],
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
    expect([stats.outputWidth, stats.outputHeight]).toEqual([800, 450]);
    // as the worker says it drew them: two thirds of each side on this tier
    expect([stats.internalWidth, stats.internalHeight]).toEqual([534, 300]);
    expect(stats.scale).toBeCloseTo(2 / 3, 6);
    expect(Number.isNaN(stats.gpuMs)).toBe(true); // no pass is timed on the null device, as on the page's core frame
    expect(stats.passMs).toBeNull();
    expect(stats.coreSeamMs).toBe(0);
    expect(stats.backend).toBe("webgpu");
  });

  it("carries the draws every pass in the worker issued and their triangles to Graphics.frameStats (task S1)", async () => {
    const world = World.require();
    // one camera over three cubes of one mesh and material, as `frame/frameDrawStats.test.ts` draws them on the page
    // (`occlusionCulling` off, as there: no view culled on the GPU, so each draw is a direct one logged with its count)
    const camera = GameObject.create("camera");
    camera.transform!.position.set(0, 0, -8);
    camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100, occlusionCulling: false } as never);
    for (const x of [-2, 0, 2]) {
      const cube = GameObject.create(`cube ${x}`);
      cube.transform!.position.set(x, 0, 0);
      cube.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
    }
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    // the layouts, then the keys, then the draws
    const stats = Graphics.frameStats;
    for (let i = 0; i < 8 && stats.triangles < 74; i++) await frames(s, world, 1);
    // `builtin:cube`'s six submeshes (a face each, 2 triangles) as six instanced draws of three in the geometry pass and
    // six again in the colour pass, and the tone map's and present's fullscreen triangle each: 14 draws, 2 × 36 + 2
    // triangles, as on the page
    expect([stats.drawCalls, stats.triangles]).toEqual([14, 74]);
    await frames(s, world, 1);
    expect([stats.drawCalls, stats.triangles]).toEqual([14, 74]);
    expect(error).not.toHaveBeenCalled();
  });

  it("carries what the worker's clusters drew, and the core's counters, to where the page reads its own core's (K48, K-c)", async () => {
    const cores = coresMade(), world = World.require();
    scene();
    const s = surface(world, new FakeWorker());
    expect(await s.started).toBe(true);
    const core = cores.null[0]!;
    // no kernel runs on the null device: the record the core puts in its results ring once the counts are read back
    // (`render-core`'s `clusters_frame.rs` tests the core's end), and its own counters
    const record = new DataView(new ArrayBuffer(COUNTERS.stride)), f = COUNTERS.fields;
    record.setUint32(f.kind.offset, COUNTERS_KIND_CLUSTERS, true);
    [3, 35, 470].forEach((n, lane) => record.setUint32(f.values.offset + lane * 4, n, true));
    vi.spyOn(core, "readResults").mockImplementation((visit) => (visit(COUNTERS.opcode, record, 0), 0));
    const own = core.diagnostics.bind(core);
    vi.spyOn(core, "diagnostics").mockImplementation(() => ({ ...own(), gpuCulledInstances: 7, clusterShadowInstances: 9, clusterShadowLayers: 2 }));
    await frames(s, world, 3);
    const stats = Graphics.frameStats;
    expect([stats.clusterInstances, stats.clusters, stats.clusterTriangles]).toEqual([3, 35, 470]);
    expect(cores.page[0]!.diagnostics()).toMatchObject({ gpuCulledInstances: 7, clusterShadowInstances: 9, clusterShadowLayers: 2 });
  });

  it("reports the worker core's counters and its plan's times by name in its own part, and none before the worker answered a frame (R156)", async () => {
    const cores = coresMade(), world = World.require();
    scene();
    const s = surface(world, new FakeWorker());
    expect(await s.started).toBe(true);
    const own = () => s.diagnostics().features.coreWorker!;
    // absent, not 0: nothing was measured yet
    expect(own()).toMatchObject({ frames: 0 });
    for (const field of ["counters", "stagesUs", "passUs"]) expect(own()).not.toHaveProperty(field);
    reportAs(cores.null[0]!);
    await frames(s, world, 2);
    const first = own();
    expect(first).toMatchObject({ frames: 2, ...reported() });
    expect([Object.keys(first.counters!).length, Object.keys(first.stagesUs!).length]).toEqual([11, 12]);
    // the page half's part leaves them out: its module plans and draws nothing
    for (const field of ["counters", "stagesUs", "passUs"]) expect(s.diagnostics().features.coreFrame).not.toHaveProperty(field);
    reportAs(cores.null[0]!, 3);
    await frames(s, world, 1);
    expect(own()).toMatchObject(reported(3));
    expect(first).toMatchObject(reported()); // what was read is its reader's
  });
});

/**
 * A stand-in for the worker's `navigator.gpu` (as `gpu/DeviceOwner.test.ts`' own), handed to the fake worker's
 * `WorkerCore`: devices the browser can lose, replacement requests that can be made to fail (`failNext`) or to wait
 * (`hold`, which returns what lets them go on).
 */
function standInGpu() {
  const devices: { lose(message?: string): void }[] = [];
  const state = { failNext: 0, gate: null as Promise<void> | null };
  const adapter = {
    features: new Set<string>(),
    limits: {},
    requestDevice: async (_descriptor: GpuDeviceDescriptor) => {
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

/** Whether each packet a worker was sent was whole (1) or not (0), in order. */
const wholeOf = (worker: FakeWorker) => worker.packetFlags().map((f) => (f & PACKET_FLAGS.FULL_RESYNC ? 1 : 0));
/** The restarts the surface says: the console's warning, with what happened. */
const RESTART = "a new worker takes its place";

describe("the core frame in a worker: a lost device in the worker (W5′)", { timeout: 30_000 }, () => {
  it("follows the worker's loss with Graphics.deviceState, builds nothing while lost, and brings the worker whole once ready", async () => {
    const world = World.require();
    scene();
    const gpu = standInGpu();
    const worker = new FakeWorker(null, workerClock(), gpu.gpu);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 2);
    expect(Graphics.deviceState).toBe("ready");

    const release = gpu.hold();
    gpu.devices[0]!.lose("driver reset");
    await settle();
    expect(Graphics.deviceState).toBe("lost");
    await frames(s, world, 3);
    expect(worker.sentIds).toEqual([1, 2]); // nothing built while the worker's device is lost
    expect(pacing(s).waits).toBe(0);

    release();
    await settle();
    expect(Graphics.deviceState).toBe("ready");
    await frames(s, world, 3);
    // The first packet after the recovery is whole, once; ids go on.
    expect(worker.sentIds).toEqual([1, 2, 3, 4, 5]);
    expect(wholeOf(worker)).toEqual([1, 0, 1, 0, 0]);
    expect(pacing(s)).toMatchObject({ presented: 5, status: STATUS_OK, views: 2, instances: 6, restarts: 0 });
    // The loss is warned of once, as on the page, and counted in the surface's device report.
    expect(saidOnce(warn, "the graphics device was lost: driver reset")).toBe(1);
    expect(s.diagnostics().device).toEqual({ state: "ready", failures: 1, lastLoss: "driver reset" });
    expect(error).not.toHaveBeenCalled();
    expect(worker.terminated).toBe(false); // a lost device is not a dead worker
  });

  it("two losses: each recovery brings the worker whole once, and both are counted", async () => {
    const world = World.require();
    scene();
    const gpu = standInGpu();
    const worker = new FakeWorker(null, workerClock(), gpu.gpu);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    gpu.devices[0]!.lose("first");
    await settle();
    await frames(s, world, 2);
    gpu.devices[1]!.lose("second");
    await settle();
    await frames(s, world, 2);
    expect(wholeOf(worker)).toEqual([1, 1, 0, 1, 0]);
    expect(worker.sentIds).toEqual([1, 2, 3, 4, 5]);
    expect(Graphics.deviceState).toBe("ready");
    expect(s.diagnostics().device).toEqual({ state: "ready", failures: 2, lastLoss: "second" });
    expect(saidOnce(warn, "the graphics device was lost")).toBe(2);
  });

  it("a loss with frames in flight drops them: room at once, their late answers change nothing, and no id is sent twice", async () => {
    const world = World.require();
    scene();
    const gpu = standInGpu();
    const clock = new FakeWorkerClock();
    clock.holdGpu = true;
    const worker = new FakeWorker(null, clock, gpu.gpu);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 2);
    clock.vsync(); // frame 1 on the GPU, frame 2 waiting behind it
    await settle();
    expect(pacing(s).inFlight).toBe(2);

    const release = gpu.hold();
    gpu.devices[0]!.lose();
    await settle();
    expect(pacing(s).inFlight).toBe(0); // dropped
    clock.vsync(); // the worker draws frame 2 while lost: answered dropped, and ignored
    await settle();
    expect(worker.answeredIds).toEqual([1, 2]); // both answered by the worker...
    expect(pacing(s).presented).toBe(0); // ...and neither counted by the page
    release();
    await settle();
    clock.holdGpu = false;
    await frames(s, world, 1);
    clock.vsync();
    await settle();
    expect(worker.sentIds).toEqual([1, 2, 3]);
    expect(wholeOf(worker)).toEqual([1, 0, 1]);
    expect(pacing(s)).toMatchObject({ presented: 3, inFlight: 0, status: STATUS_OK, instances: 6 });
    expect(error).not.toHaveBeenCalled(); // STATUS_NO_DEVICE for a dropped frame is not a failure to say
  });

  it("after the worker's owner gives up (three failed requests), reads unavailable and builds nothing more, without replacing the worker", async () => {
    const world = World.require();
    const gpu = standInGpu();
    const spawned: FakeWorker[] = [];
    const s = surface(world, () => {
      const w = new FakeWorker(null, workerClock(), gpu.gpu);
      spawned.push(w);
      return w;
    });
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    gpu.state.failNext = 3;
    gpu.devices[0]!.lose();
    await vi.advanceTimersByTimeAsync(6_100); // the owner's requests: at once, after 1 s, after 5 s more
    expect(Graphics.deviceState).toBe("unavailable");
    for (let i = 0; i < 3; i++) {
      page.t += 16;
      s.sync(world);
      s.render(world);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(spawned[0]!.sentIds).toEqual([1]);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.terminated).toBe(false);
  });
});

describe("the core frame in a worker: a worker that dies or hangs (W5′)", { timeout: 60_000 }, () => {
  /** A surface whose workers come from `make` (one call a worker), and the workers made. */
  function spawning(world: World, make: (n: number) => FakeWorker, fallback = fakeFallback()): { s: WorkerSurface; workers: FakeWorker[]; fallback: ReturnType<typeof fakeFallback> } {
    const workers: FakeWorker[] = [];
    const s = surface(
      world,
      () => {
        const w = make(workers.length);
        workers.push(w);
        return w;
      },
      fallback,
    );
    return { s, workers, fallback };
  }

  it("an error event or a message it cannot read: a new worker on a canvas laid over the page's, the World sent whole, ids going on", async () => {
    const world = World.require();
    scene();
    const { s, workers } = spawning(world, () => new FakeWorker());
    expect(await s.started).toBe(true);
    await frames(s, world, 2);

    workers[0]!.onerror!({ message: "RangeError: out of memory" });
    expect(Graphics.deviceState).toBe("lost"); // until the new worker presents
    expect(workers[0]!.terminated).toBe(true);
    await settle();
    expect(workers).toHaveLength(2);
    expect(Graphics.deviceState).toBe("ready");
    expect(saidOnce(warn, `stopped: its script failed: RangeError: out of memory: ${RESTART} (restart 1 of 3 in a row)`)).toBe(1);
    // A canvas never handed over, laid over the page canvas, which stays the surface's (input listens to it).
    const laid = canvases[1]!;
    expect((workers[1]!.sent[1] as Extract<ToWorker, { type: "canvas" }>).canvas).toBe(laid.offscreen);
    expect(container.children).toEqual([canvas, laid]);
    expect(laid.style).toMatchObject({ pointerEvents: "none", position: "absolute", width: "800px", height: "450px" });
    expect(laid.tabIndex).toBe(-1);
    expect(laid.attributes["aria-hidden"]).toBe("true");
    expect(s.surface).toBe(canvas as never);
    expect(canvas.removed).toBe(false);

    await frames(s, world, 2);
    expect(workers[1]!.sentIds).toEqual([3, 4]); // never an id again
    expect(wholeOf(workers[1]!)).toEqual([1, 0]); // the new worker's core is brought whole
    expect(pacing(s)).toMatchObject({ restarts: 1, presented: 4, status: STATUS_OK, views: 2, instances: 6 });

    workers[1]!.onmessageerror!({});
    await settle();
    expect(workers).toHaveLength(3);
    expect(saidOnce(warn, `stopped: a message from it could not be read: ${RESTART} (restart 2 of 3 in a row)`)).toBe(1);
    expect(laid.removed).toBe(true); // the last laid-over canvas went with its worker
    expect(container.children).toEqual([canvas, canvases[2]]);
    await frames(s, world, 1);
    expect(workers[2]!.sentIds).toEqual([5]);
    expect(wholeOf(workers[2]!)).toEqual([1]);
    expect(error).not.toHaveBeenCalled();
  });

  it("a new worker that has answered no frame yet: the core's report is not the dead worker's (R156)", async () => {
    const world = World.require();
    scene();
    const { s, workers } = spawning(world, () => new FakeWorker());
    expect(await s.started).toBe(true);
    await frames(s, world, 2);
    expect(pacing(s)).toHaveProperty("counters");
    expect(pacing(s)).toMatchObject({ frames: 2, status: STATUS_OK, views: 2, instances: 6, presented: 2 });
    expect(s.diagnostics().draws, "the draws the first worker's core logged").not.toBeUndefined();
    await frames(s, world, 1);
    const stats = Graphics.frameStats;
    expect(stats.drawCalls).toBeGreaterThan(0);

    workers[0]!.onerror!({ message: "RangeError: out of memory" });
    await settle();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.sentIds).toEqual([]); // no frame was sent to it, so none was answered
    for (const field of ["counters", "stagesUs", "passUs"]) expect(pacing(s)).not.toHaveProperty(field);
    // nor what its last frame drew and took: as before the first answer; what counts since the surface started stays
    const none = { status: -1, views: 0, ranges: 0, instances: 0, workerMs: 0, queuedMs: 0, gpuDoneMs: 0 };
    expect(pacing(s)).toMatchObject({ ...none, frames: 3, restarts: 1, presented: 3 });
    expect(s.diagnostics().draws).toBeUndefined();

    // the first frame built for it: `Graphics.frameStats` has nothing the dead worker counted
    await frames(s, world, 1);
    expect(workers[1]!.sentIds).toEqual([4]);
    expect([stats.drawCalls, stats.triangles]).toEqual([0, 0]);
    expect(pacing(s)).toHaveProperty("counters"); // and its answer is the report
    expect(pacing(s)).toMatchObject({ status: STATUS_OK, views: 2, instances: 6, presented: 4 });
  });

  /** A surface whose first worker's GPU never says it is done, with its two frames in flight and unanswered. */
  async function stuckSurface(world: World): Promise<{ s: WorkerSurface; workers: FakeWorker[] }> {
    scene();
    const stuck = new FakeWorkerClock();
    stuck.holdGpu = true; // the first worker's GPU never says it is done
    const { s, workers } = spawning(world, (n) => (n === 0 ? new FakeWorker(null, stuck) : new FakeWorker()));
    expect(await s.started).toBe(true);
    await frames(s, world, 2);
    stuck.vsync();
    await settle();
    expect(pacing(s).inFlight).toBe(2);
    return { s, workers };
  }

  /** Page frames of `ms` each that cover `HANG_MS` of silence: the first stalled frame starts the count, so the last that is still short of it is one fewer. */
  const framesShortOfHang = (ms: number): number => Math.ceil(HANG_MS / ms);

  it("a hang: no answer for ten seconds of the page's clock, while the page is shown, replaces the worker", async () => {
    const world = World.require();
    const { s, workers } = await stuckSurface(world);

    quickFrames(s, world, framesShortOfHang(16));
    await settle();
    expect(workers).toHaveLength(1);
    // A hidden page counts nothing (the worker draws nothing while hidden), and showing it starts the count again.
    page.setHidden(true);
    quickFrames(s, world, framesShortOfHang(16) + 100);
    page.setHidden(false);
    quickFrames(s, world, framesShortOfHang(16));
    await settle();
    expect(workers).toHaveLength(1);
    quickFrames(s, world, 1);
    await settle();
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    expect(saidOnce(warn, `did not answer its frames for 10 s (${framesShortOfHang(16) + 1} page frames): ${RESTART}`)).toBe(1);
    await frames(s, world, 1);
    expect(workers[1]!.sentIds).toEqual([3]);
    expect(wholeOf(workers[1]!)).toEqual([1]);
    expect(pacing(s)).toMatchObject({ restarts: 1, presented: 3, inFlight: 0 });
  });

  it.each([30, 60, 144, 240])("a hang is a duration, not a count of page frames: at %i Hz, 600 frames of silence do not replace a worker; ten seconds do", async (hz) => {
    const world = World.require();
    const ms = 1000 / hz;
    const { s, workers } = await stuckSurface(world);
    const short = framesShortOfHang(ms) - 1;
    const first = Math.min(600, short); // 600 frames: 2.5 s at 240 Hz, 4.2 s at 144 Hz, 10 s at 60 Hz (just short of it)
    quickFrames(s, world, first, ms);
    await settle();
    expect(workers, `${first} frames`).toHaveLength(1);
    quickFrames(s, world, short - first, ms);
    await settle();
    expect(workers, "short of ten seconds").toHaveLength(1);
    quickFrames(s, world, 3, ms);
    await settle();
    expect(workers, "ten seconds").toHaveLength(2);
  });

  it("one frame after a long page stall (a main-thread block or a debugger pause) does not replace a worker; the frames the stall should have had are required too", async () => {
    const world = World.require();
    const { s, workers } = await stuckSurface(world);
    quickFrames(s, world, 3);
    page.t += 30_000; // the page's thread was held for thirty seconds; the worker's answer waits in the page's queue
    quickFrames(s, world, 1);
    await settle();
    expect(workers).toHaveLength(1);
    expect(HANG_MIN_FRAMES).toBeGreaterThan(5);
    // Silence that goes on for the minimum number of frames is a hang, however long the clock says it has been.
    quickFrames(s, world, HANG_MIN_FRAMES - 5); // four stalled frames so far, the one after the stall the last of them
    await settle();
    expect(workers).toHaveLength(1);
    quickFrames(s, world, 1);
    await settle();
    expect(workers).toHaveLength(2);
  });

  it("restarts that keep failing: after three in a row the page draws, on a canvas laid over the page canvas, which keeps input", async () => {
    const world = World.require();
    const { s, workers, fallback } = spawning(world, (n) => (n === 0 ? new FakeWorker() : new FakeWorker({ type: "failed", stage: "start", reason: "no WebGPU adapter in the worker" })));
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    workers[0]!.onerror!({ message: "lost" });
    await settle();
    await settle();
    expect(workers).toHaveLength(4); // the first, and three that could not start
    expect(saidOnce(warn, RESTART)).toBe(3);
    expect(saidOnce(warn, "could not be started again (no WebGPU adapter in the worker), after 3 restarts in a row: this World's core frame draws on the page instead")).toBe(1);
    // The page's own surface draws on a canvas never handed over, laid over the page canvas; the page canvas stays the
    // surface's, in the page, so input (which listens to it) still reaches the World.
    expect(fallback.made).toHaveLength(1);
    const drawn = fallback.made[0] as unknown as FakeCanvas;
    expect(drawn).not.toBe(canvas);
    expect(drawn.offscreen).toBeNull();
    expect(drawn.style.pointerEvents).toBe("none");
    expect(container.children).toEqual([canvas, drawn]);
    expect(s.surface).toBe(canvas as never);
    expect(canvas.removed).toBe(false);
    // The page canvas keeps its layout, and the canvas over it follows.
    container.clientWidth = 640;
    container.clientHeight = 360;
    observed!();
    expect([canvas.style.width, drawn.style.width]).toEqual(["640px", "640px"]);
    s.sync(world);
    s.render(world);
    expect(fallback.calls).toEqual(["sync", "render"]);
    s.dispose();
    expect(fallback.calls.at(-1)).toBe("dispose");
    expect([canvas.removed, drawn.removed]).toEqual([true, true]);
  });

  describe("the canvas laid over the page's follows the page canvas's box, wherever layout puts it", () => {
    /** A restarted surface, its canvas laid over the page canvas, and a count of the styles written to it. */
    async function laidOver(): Promise<{ s: WorkerSurface; world: World; laid: FakeCanvas; written: () => number }> {
      const world = World.require();
      scene();
      const { s, workers } = spawning(world, () => new FakeWorker());
      expect(await s.started).toBe(true);
      await frames(s, world, 1);
      workers[0]!.onerror!({ message: "lost" });
      await settle();
      const laid = canvases[1]!;
      let writes = 0;
      laid.style = new Proxy(laid.style, {
        set(target, name, value: string) {
          writes++;
          target[name as string] = value;
          return true;
        },
      });
      await frames(s, world, 1);
      return { s, world, laid, written: () => writes };
    }

    it("a sibling's height changed: the page canvas's offsets moved, the canvas over it follows in the next page frame", async () => {
      const { s, world, laid } = await laidOver();
      expect(laid.style).toMatchObject({ position: "absolute", left: "0px", top: "0px" });
      canvas.offsetTop = 120; // layout: content above the canvas grew
      canvas.offsetLeft = 16;
      await frames(s, world, 1);
      expect(laid.style).toMatchObject({ left: "16px", top: "120px" });
      canvas.offsetTop = 40; // and shrank
      await frames(s, world, 1);
      expect(laid.style.top).toBe("40px");
    });

    it("writes nothing in a frame in which nothing moved: scrolling in a container, a transform on an ancestor and a pixel ratio change leave the offsets (and the canvas over it) as they are", async () => {
      const { s, world, laid, written } = await laidOver();
      const before = written();
      // A scroller's scroll and an ancestor's transform move both canvases together (they share the ancestors): the
      // page canvas's offsets in its offset parent, which are what the frame reads, do not change.
      await frames(s, world, 5);
      expect(written()).toBe(before);
      page.setRatio(2); // the buffer follows the ratio; the CSS box does not
      await frames(s, world, 2);
      expect(written()).toBe(before);
      expect(laid.style).toMatchObject({ width: "800px", height: "450px", left: "0px", top: "0px" });
      canvas.offsetLeft = 5;
      await frames(s, world, 2);
      expect(written()).toBe(before + 1); // one style, once
    });

    it("hidden and shown: the page canvas's display and visibility are the canvas over it's", async () => {
      const { s, world, laid } = await laidOver();
      canvas.style.display = "none";
      await frames(s, world, 1);
      expect(laid.style.display).toBe("none");
      canvas.style.display = "";
      canvas.style.visibility = "hidden";
      await frames(s, world, 1);
      expect([laid.style.display, laid.style.visibility]).toEqual(["", "hidden"]);
      canvas.style.visibility = "";
      await frames(s, world, 1);
      expect(laid.style.visibility).toBe("");
    });

    it("the page canvas taken out of the document and put back elsewhere: the canvas over it goes with it and returns after it", async () => {
      const { s, world, laid } = await laidOver();
      canvas.remove(); // a re-render takes the page canvas out of its container
      await frames(s, world, 1);
      expect(container.children).toEqual([]); // nothing of this surface is left over, drawn in a place the page canvas is not
      container.insertBefore(canvas, null);
      canvas.offsetTop = 30;
      await frames(s, world, 1);
      expect(container.children).toEqual([canvas, laid]);
      expect(laid.style.top).toBe("30px");
    });

    it("a sibling put between the page canvas and the canvas over it: the canvas over it is after the page canvas again", async () => {
      const { s, world, laid } = await laidOver();
      const sibling = fakeCanvas();
      container.insertBefore(sibling, laid);
      expect(container.children).toEqual([canvas, sibling, laid]);
      await frames(s, world, 1);
      expect(container.children).toEqual([canvas, laid, sibling]);
      await frames(s, world, 1);
      expect(container.children).toEqual([canvas, laid, sibling]);
    });

    it("a fixed page canvas: the canvas over it is fixed at the same place", async () => {
      const { s, world, laid } = await laidOver();
      canvas.style.position = "fixed";
      canvas.style.left = "10px";
      canvas.style.top = "20px";
      await frames(s, world, 1);
      expect(laid.style).toMatchObject({ position: "fixed", left: "10px", top: "20px" });
    });
  });

  /** A worker whose messages cross in microtasks (a timer turn on Windows is milliseconds: 600 round trips would take seconds). */
  class QuickWorker implements WorkerLike {
    onmessage: ((event: { readonly data: unknown }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onmessageerror: ((event: unknown) => void) | null = null;
    terminated = false;
    private readonly core = new WorkerCore((m) => queueMicrotask(() => void (!this.terminated && this.onmessage?.({ data: m }))));
    postMessage(message: ToWorker): void {
      queueMicrotask(() => void (!this.terminated && this.core.handle(message)));
    }
    terminate(): void {
      this.terminated = true;
      leaving.push(this.core.handle({ type: "dispose" }));
    }
  }

  it("a worker that lasted no longer counts toward the three in a row", async () => {
    const world = World.require();
    const workers: QuickWorker[] = [];
    const s = surface(world, () => {
      const w = new QuickWorker();
      workers.push(w);
      return w;
    });
    expect(await s.started).toBe(true);
    for (let restart = 1; restart <= 4; restart++) {
      workers.at(-1)!.onerror!({ message: `crash ${restart}` });
      await settle();
      // 600 frames answered (`HEALTHY_FRAMES`, ten seconds at 60 Hz): the count starts again.
      if (restart === 2) {
        const before = pacing(s).presented;
        for (let i = 0; i < 600; i++) {
          page.t += 16;
          s.sync(world);
          s.render(world);
          for (let t = 0; t < 10; t++) await Promise.resolve(); // the frame to the worker, and its answer back
        }
        expect(pacing(s).presented - before).toBe(600); // each frame built and answered (ids one by one)
      }
    }
    await settle();
    expect(workers).toHaveLength(5);
    expect(saidOnce(warn, "(restart 2 of 3 in a row)")).toBe(2); // the third and fourth crashes count from 1 again
    expect(pacing(s).restarts).toBe(4);
  });
});

/** The uploads (W11) of `kind` each `frame` message carried, in order. */
function uploadsOf<K extends Upload["kind"]>(worker: FakeWorker, kind: K): Extract<Upload, { kind: K }>[][] {
  return worker.frames().map((f) => (f.uploads ?? []).filter((u): u is Extract<Upload, { kind: K }> => u.kind === kind));
}
/** The mesh handles each `frame` message carried bytes for, in order. */
const meshUploadsOf = (worker: FakeWorker): number[][] => uploadsOf(worker, "mesh").map((list) => list.map((u) => u.mesh));
/** The draws of the worker's last answered frame, as the surface's diagnostics give them. */
const drawsOf = (s: WorkerSurface): readonly CoreDraw[] => (s.diagnostics().draws ?? []) as readonly CoreDraw[];
/** The worker's geometry pass draws of its last answered frame: what draws the World's meshes. */
const geometryDraws = (s: WorkerSurface): readonly CoreDraw[] => drawsOf(s).filter((d) => d.pass === "geometry");

/**
 * Page frames until the worker's geometry pass draws (its pipelines are made over the first frames: no warm-up wait
 * runs in the worker yet), at most 40; the frames it took.
 */
async function untilDrawn(s: WorkerSurface, world: World): Promise<number> {
  for (let n = 1; n <= 40; n++) {
    await frames(s, world, 1);
    if (geometryDraws(s).length > 0) return n;
  }
  throw new Error("the worker's geometry pass drew nothing in 40 frames");
}

/** A node at `z` with an `LODGroup` (three levels, size 2) holding one renderer of the unit cube (`coreAnswers.test.ts`' shape). */
function groupAt(name: string, z: number): LODGroup {
  const node = GameObject.create(name);
  node.transform!.position.set(0, 0, z);
  const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.05], size: 2 }) as LODGroup;
  GameObject.create(`${name}-mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube" });
  return group;
}

/** Just enough of the page's image decoder for a material's texture in Node: every image is an opaque 4 × 2 of one colour. */
function stubImages(): { decoded: number } {
  const seen = { decoded: 0 };
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3, 4])));
  vi.stubGlobal("createImageBitmap", async () => {
    seen.decoded++;
    return { width: 4, height: 2, close() {} };
  });
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(readonly width: number, readonly height: number) {}
      getContext() {
        const { width, height } = this;
        return { translate() {}, scale() {}, drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : 200)) }) };
      }
    },
  );
  return seen;
}

describe("the core frame in a worker: mesh bytes, texture levels and answers (W11)", { timeout: 30_000 }, () => {
  it("the worker's core draws the World's meshes: each mesh's bytes ride the first frame whose rows name it, once", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 2);
    // The three cubes share one mesh: its bytes went with the first packet (which names its row), and never again.
    const sent = meshUploadsOf(worker);
    expect(sent[0]).toHaveLength(1);
    expect(sent.slice(1).flat()).toEqual([]);
    // The worker's geometry pass draws the cubes in both cameras' views, three instances a draw, indexed.
    const draws = geometryDraws(s);
    expect(draws.length).toBeGreaterThan(0);
    expect(draws.every((d) => d.indexed && d.instances === 3 && d.count > 0)).toBe(true);
    expect(new Set(draws.map((d) => d.passIndex)).size).toBe(2);
    // A steady frame carries no upload.
    expect(worker.frames().slice(1).every((f) => f.uploads === null)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("smoke, instances (W12a): the worker's geometry pass draws a World's instance groups as the page's core frame draws them", async () => {
    // Two cameras, 12 crates and 5 orbs: two groups of one mesh and one material each, drawn as instances.
    const world = World.require();
    for (const [name, z] of [["wide", -14], ["map", -16]] as const) {
      const node = GameObject.create(name);
      node.transform!.position.set(0, 1, z);
      node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100, depth: z, occlusionCulling: false } as never);
    }
    const renderer = (name: string, mesh: string, x: number, y: number) => {
      const node = GameObject.create(name);
      node.transform!.position.set(x, y, 0);
      node.addBehavior(MeshRenderer, { mesh } as never);
    };
    for (let i = 0; i < 12; i++) renderer(`crate${i}`, "builtin:cube", -6 + i, 0);
    for (let i = 0; i < 5; i++) renderer(`orb${i}`, "builtin:sphere", -2 + i, 2);
    // a draw by what it draws (the pass's index is the frame's: the page's frame runs passes the worker's does not yet)
    const key = (d: CoreDraw) => [d.indexed, d.instances, d.count].join(" ");
    // the page's core frame on the null build: its geometry pass's draws once they come
    const page = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
    let control: string[] = [];
    try {
      for (let n = 0; n < 40 && control.length === 0; n++) {
        page.sync(world);
        page.render(world);
        await settle();
        control = ((page.diagnostics().draws ?? []) as readonly CoreDraw[]).filter((d) => d.pass === "geometry").map(key).sort();
      }
    } finally {
      page.dispose();
    }
    expect(control.length).toBeGreaterThan(0);
    // instanced: each draw is of all 12 crates or all 5 orbs (one draw a submesh), in each camera's view
    const instances = new Set(control.map((k) => Number(k.split(" ")[1])));
    expect([...instances].sort((a, b) => a - b)).toEqual([5, 12]);
    // the worker's
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 2);
    expect(geometryDraws(s).map(key).sort()).toEqual(control);
    expect(error).not.toHaveBeenCalled();
  });

  it("a mesh of several streams (R108) crosses as the mesh arena hands it and is drawn as the same mesh of one (W12a)", async () => {
    // One World, drawn by one surface and worker, then by another whose meshes cross with streams beside them.
    const world = World.require();
    scene();
    const plain = async (outgoing: FakeWorker["outgoing"]) => {
      const worker = new FakeWorker();
      worker.outgoing = outgoing;
      const s = surface(world, worker);
      expect(await s.started).toBe(true);
      await untilDrawn(s, world);
      await frames(s, world, 2);
      const draws = geometryDraws(s).map((d) => [d.passIndex, d.indexed, d.instances, d.count]);
      const meshes = uploadsOf(worker, "mesh").flat();
      s.dispose();
      surfaces.splice(surfaces.indexOf(s), 1);
      await Promise.all(leaving.splice(0)); // the worker's core gone, the build's one host free again
      return { draws, meshes };
    };
    const one = await plain(null);
    expect(one.meshes.length).toBeGreaterThan(0);
    // The same World, each mesh handed over as the mesh arena lays out a mesh with tangents, a second UV set and
    // colours beside its interleaved vertices (`render-core`'s `passes/kinds/streams.rs`): the interleaved block, then
    // each stream's block in bit order, the indices at the next 4-byte boundary, the stream bits in `layout`'s high 16.
    const STRIDE = [12, 20, 24, 32, 28, 36, 40, 48];
    const streams = MESH_STREAMS.TANGENT | MESH_STREAMS.UV2 | MESH_STREAMS.COLOR;
    const widen = (u: Extract<Upload, { kind: "mesh" }>): Upload => {
      const vertices = u.vertexBytes / STRIDE[u.layout & 0xffff]!;
      const extra = vertices * (16 + 8 + 16);
      const vertexBytes = u.vertexBytes + extra;
      const from = new Uint8Array(u.bytes);
      const bytes = new Uint8Array(Math.ceil(vertexBytes / 4) * 4 + u.indexBytes);
      bytes.set(from.subarray(0, u.vertexBytes));
      const words = new Float32Array(bytes.buffer, u.vertexBytes, extra / 4);
      for (let v = 0; v < vertices; v++) words.set([1, 0, 0, 1], v * 4); // tangents along +x, right-handed
      words.fill(0.5, vertices * 4, vertices * 6); // the second UV set
      words.fill(1, vertices * 6); // white
      bytes.set(from.subarray(Math.ceil(u.vertexBytes / 4) * 4, Math.ceil(u.vertexBytes / 4) * 4 + u.indexBytes), Math.ceil(vertexBytes / 4) * 4);
      return { ...u, layout: (u.layout & 0xffff) | (streams << 16), vertexBytes, bytes: bytes.buffer };
    };
    const widened: Extract<Upload, { kind: "mesh" }>[] = [];
    const several = await plain((m) => {
      if (m.type !== "frame" || !m.uploads) return m;
      const uploads = m.uploads.map((u) => (u.kind === "mesh" ? widen(u) : u));
      for (const u of uploads) if (u.kind === "mesh") widened.push(u);
      return { ...m, uploads };
    });
    expect(widened.map((u) => u.layout >>> 16)).toEqual(one.meshes.map(() => streams));
    // drawn the same: the same draws, of the same indexed counts, in both cameras' views
    expect(several.draws).toEqual(one.draws);
    expect(several.draws.length).toBeGreaterThan(0);
    expect(error).not.toHaveBeenCalled();
  });

  it("a mesh added later rides the frame that names it; a mesh destroyed stops being drawn and is never sent again", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    const cubes = geometryDraws(s).length;
    const before = worker.frames().length;

    const ball = GameObject.create("ball");
    ball.transform!.position.set(0, 2, 0);
    const sphere = ball.addBehavior(MeshRenderer, { mesh: "builtin:sphere" } as never) as MeshRenderer;
    await frames(s, world, 1);
    const added = meshUploadsOf(worker).slice(before);
    expect(added[0]).toHaveLength(1); // the sphere's bytes, with the packet that writes its rows
    expect(added[0]![0]).not.toBe(meshUploadsOf(worker)[0]![0]);
    for (let i = 0; i < 40 && geometryDraws(s).length <= cubes; i++) await frames(s, world, 1);
    const withBall = geometryDraws(s);
    expect(withBall.length).toBeGreaterThan(cubes);
    expect(withBall.some((d) => d.instances === 1)).toBe(true); // the sphere's draw: one instance

    s.release(sphere); // as the engine does when a renderer goes (`worldRows.test.ts`)
    GameObject.destroy(ball);
    await frames(s, world, 3);
    expect(geometryDraws(s).length).toBe(cubes);
    expect(geometryDraws(s).every((d) => d.instances === 3)).toBe(true);
    expect(meshUploadsOf(worker).slice(before + 1).flat()).toEqual([]);
  });

  it("a material's texture: its level rides the frame after it is decoded, once, and the worker's core is handed it", async () => {
    stubImages();
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "m/brick.material.json": { format: "myco.material@1", texture: "t/albedo.png" },
        "t/albedo.png": "image",
      }),
    );
    const world = World.require();
    scene();
    const textured = GameObject.create("textured");
    textured.addBehavior(MeshRenderer, { mesh: "builtin:sphere", material: "m/brick.material.json" } as never);
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 6);
    const levels = uploadsOf(worker, "texture").flat();
    // One level, the full chain made by the core from it: a 4 × 2 sRGB colour texture's 32 bytes.
    expect(levels.map((u) => [u.width, u.height, u.format, u.mips, u.mip, u.bytes.byteLength])).toEqual([[4, 2, 1, 0, 0, 32]]);
    expect(new Uint8Array(levels[0]!.bytes)[0]).toBe(200);
    // Sent once: later frames carry nothing.
    await frames(s, world, 3);
    expect(uploadsOf(worker, "texture").flat()).toHaveLength(1);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("texture"))).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it("what the worker's device refuses names the material's file, as on the page (Q9)", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "m/brick.material.json": { format: "myco.material@1" } }));
    const cores: CoreHost[] = [];
    const create = CoreHostClass.create.bind(CoreHostClass);
    vi.spyOn(CoreHostClass, "create").mockImplementation(async (feeds, options) => {
      const host = await create(feeds, options);
      if (options?.device === "null") cores.push(host);
      return host;
    });
    const world = World.require();
    scene();
    GameObject.create("brick").addBehavior(MeshRenderer, { mesh: "builtin:sphere", material: "m/brick.material.json" } as never);
    const s = surface(world, new FakeWorker());
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 2);
    // The worker core's error ring and its words, stood in for at the module's edge (as `materialRows.test.ts` does:
    // the null device refuses nothing a true frame asks): one refusal a material row, of rows 1 to 4 and one no feed
    // wrote. The ring lies in the arguments block, past what a call of the frame writes there.
    expect(cores).toHaveLength(1);
    const memory = cores[0]!.memory, own = memory.call, rows = [1, 2, 3, 4, 9999], RING_AT = 2048;
    let told = false;
    const call = {
      ...own,
      errors_ptr: () => {
        if (told) return own.errors_ptr();
        const at = own.args_ptr() + RING_AT, data = new DataView(memory.data.buffer), h = RING_HEADER.fields, f = ERROR.fields;
        data.setUint32(at + h.head.offset, rows.length * ERROR.stride, true);
        data.setUint32(at + h.tail.offset, 0, true);
        data.setUint32(at + h.capacity.offset, 1024, true);
        rows.forEach((row, i) => {
          const record = at + RING_DATA + i * ERROR.stride;
          data.setUint16(record + WIRE_HEADER.opcode, ERROR.opcode, true);
          data.setUint16(record + f.code.offset, STATUS_DEVICE, true);
          data.setUint32(record + f.textId.offset, 0x72650000 + row, true);
          data.setUint32(record + f.arg.offset, row, true);
        });
        return at;
      },
      errors_ack: () => void (told = true),
      error_text: (id: number, at: number, room: number) =>
        new TextEncoder().encodeInto(`material row ${id - 0x72650000} is not drawn: the device refused the bind group gbuffer/material/scene: a rule`, new Uint8Array(memory.data.buffer, at, room)).written,
    };
    Object.defineProperty(memory, "call", { value: call });
    await frames(s, world, 3);
    const refusals = warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("is not drawn: the device refused"));
    expect(refusals).toHaveLength(rows.length);
    expect(refusals.filter((text) => text.includes('error: material "m/brick.material.json" is not drawn: the device refused the bind group'))).toHaveLength(1);
    expect(refusals.at(-1)).toContain("error: material row 9999 is not drawn"); // a row no feed wrote
  });

  it("bytes are sent again once after the worker's device is replaced", async () => {
    const world = World.require();
    scene();
    const gpu = standInGpu();
    const worker = new FakeWorker(null, workerClock(), gpu.gpu);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    expect(meshUploadsOf(worker).flat()).toHaveLength(1);

    gpu.devices[0]!.lose("driver reset");
    await settle();
    await frames(s, world, 1); // the replacement comes ready meanwhile
    await settle();
    expect(Graphics.deviceState).toBe("ready");
    await untilDrawn(s, world);
    await frames(s, world, 3);
    // Once before the loss and once after: the recovery's first packet (whole) carries the mesh's bytes again.
    const sent = meshUploadsOf(worker);
    expect(sent.flat()).toHaveLength(2);
    const whole = wholeOf(worker);
    const again = sent.findIndex((list, i) => i > 0 && list.length > 0);
    expect(whole[again]).toBe(1);
    expect(geometryDraws(s).length).toBeGreaterThan(0);
  });

  it("bytes are sent again once to a worker started in a dead one's place", async () => {
    const world = World.require();
    scene();
    const workers: FakeWorker[] = [];
    const s = surface(world, () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    });
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    workers[0]!.onerror!({ message: "RangeError: out of memory" });
    await settle();
    expect(workers).toHaveLength(2);
    await untilDrawn(s, world);
    await frames(s, world, 3);
    expect(meshUploadsOf(workers[0]!).flat()).toHaveLength(1);
    const sent = meshUploadsOf(workers[1]!);
    expect(sent[0]).toHaveLength(1); // the new worker's first packet, whole, with the bytes
    expect(sent.slice(1).flat()).toEqual([]);
    expect(geometryDraws(s).length).toBeGreaterThan(0);
  });

  it("answers scripts' `LODGroup.currentLevel` and `visibility` from the worker's plan, a frame or two late", async () => {
    const world = World.require();
    const node = GameObject.create("main");
    node.transform!.position.set(0, 0, -10);
    node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, depth: 0, near: 0.1, far: 5000 } as never);
    const near = groupAt("near", -7); // 3 units ahead: fills the view, level 0
    const far = groupAt("far", 3000); // ahead but under the last level's size: LOD-culled
    const behind = groupAt("behind", -30); // behind the camera: off screen
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 4);
    expect([near.currentLevel, near.visibility]).toEqual([0, "drawn"]);
    expect([far.currentLevel, far.visibility]).toEqual([-1, "lodCulled"]);
    expect(behind.visibility).toBe("offScreen");
    // Moved behind the camera: the answer follows once the worker has planned a frame with it.
    near.node.transform!.position.set(0, 0, -40);
    await frames(s, world, 3);
    expect(near.visibility).toBe("offScreen");
  });
});

/** The rows of `table`'s first section in a packet, or null where it has none. */
function sectionRows(packet: ArrayBuffer, table: number): number | null {
  const view = new DataView(packet), header = PACKET_HEADER.fields, section = PACKET_SECTION.fields;
  const end = view.getUint32(header.byteLength.offset, true);
  for (let at = PACKET_HEADER.stride; at < end; at += view.getUint32(at + section.byteLength.offset, true)) {
    if (view.getUint32(at + section.table.offset, true) === table) return view.getUint32(at + section.rows.offset, true);
  }
  return null;
}

/** The cores made from here on, by the build of the module they are of: the page half's (`"page"`) and the worker's (`"null"`). */
function coresMade(): Record<"page" | "null", CoreHost[]> {
  const made: Record<string, CoreHost[]> = { page: [], null: [] };
  const create = CoreHostClass.create.bind(CoreHostClass);
  vi.spyOn(CoreHostClass, "create").mockImplementation(async (feeds, options) => {
    const host = await create(feeds, options);
    made[options!.device!]?.push(host);
    return host;
  });
  return made as Record<"page" | "null", CoreHost[]>;
}

describe("the core frame in a worker: what the worker's core refuses of the page's calls (W12b)", { timeout: 60_000 }, () => {
  it("counts it on the page as a core there does, and names the material whose texture its device never takes (R141, Q42)", async () => {
    stubImages();
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "m/brick.material.json": { format: "myco.material@1", texture: "t/albedo.png" },
        "t/albedo.png": "image",
      }),
    );
    const cores = coresMade();
    const world = World.require();
    scene();
    GameObject.create("textured").addBehavior(MeshRenderer, { mesh: "builtin:sphere", material: "m/brick.material.json" } as never);
    const workers: FakeWorker[] = [];
    const s = surface(world, () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    });
    expect(await s.started).toBe(true);
    const calls = cores.null[0]!.memory.call as unknown as { texture_write(...args: number[]): number };
    const writes = vi.spyOn(calls, "texture_write").mockReturnValue(2);
    await frames(s, world, 8);
    expect(writes, "refused for good: not tried again").toHaveBeenCalledTimes(1);
    expect(cores.page[0]!.diagnostics().hostRefusals).toBe(1);
    const said = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("never takes"));
    expect(said).toEqual([`[myco] the core frame's worker reported an error: material "m/brick.material.json" names a texture of 4 × 2 that this GPU device never takes: it draws as the fallback. Said once a texture.`]);
    // a worker in its place, which has answered no frame yet, has refused nothing
    workers[0]!.onerror!({ message: "RangeError: out of memory" });
    await settle();
    expect(workers).toHaveLength(2);
    expect(cores.page[0]!.diagnostics().hostRefusals).toBe(0);
  });
});

describe("the core frame in a worker: the page half's module dies (task FX17, D11)", { timeout: 60_000 }, () => {
  /**
   * A row writer of the test's, registered as any part's is, whose `write` makes the page module trap (`plan_views`
   * reads its requests at an address past the memory's end) in each of the coming `trapping` frames.
   */
  let trapping = 0;
  let unregister: (() => void) | null = null;
  beforeEach(() => {
    trapping = 0;
    unregister = registerRowWriter(() => (context) => ({
      sync: () => {},
      write: () => {
        if (trapping === 0) return;
        trapping--;
        context.host.memory.call.plan_views(0xffff_ff00, 1);
      },
    }));
  });
  afterEach(() => unregister?.());

  const deaths = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("page half threw or trapped"));

  it("starts it again on a new instance: the worker lives on, frees what it held under the dead one's handles, and draws the World again", async () => {
    stubImages();
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "m/brick.material.json": { format: "myco.material@1", texture: "t/albedo.png" },
        "t/albedo.png": "image",
      }),
    );
    const world = World.require();
    scene();
    GameObject.create("textured").addBehavior(MeshRenderer, { mesh: "builtin:sphere", material: "m/brick.material.json" } as never);
    GameObject.create("flare").addBehavior(LensFlare, {} as never);
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 6);
    const shape = () => geometryDraws(s).map((d) => [d.indexed, d.count, d.instances]);
    const before = shape();
    const sentBefore = worker.frames().length;
    const meshes = meshUploadsOf(worker).flat(), textures = uploadsOf(worker, "texture").flat().map((u) => u.texture);
    expect([meshes.length, textures.length]).toEqual([2, 1]);

    trapping = 1;
    expect(() => quickFrames(s, world, 1)).not.toThrow(); // before the fix: CoreDeadError, this frame and every later one
    quickFrames(s, world, 2); // while it is started again: nothing is built, nothing said
    expect(worker.frames()).toHaveLength(sentBefore);
    await settle();
    await frames(s, world, 8);

    expect(deaths()).toHaveLength(1);
    expect(deaths()[0]).toMatch(/\(a call into the module threw RuntimeError: .*\).*\(restart 1 of 3 in a row\)/);
    expect(shape()).toEqual(before);
    // The first packet after is whole, and its uploads free what the dead module's handles named before naming anything.
    const after = worker.frames().slice(sentBefore);
    expect(after.length).toBeGreaterThan(0);
    expect(wholeOf(worker).slice(sentBefore).filter(Boolean)).toHaveLength(1);
    const kinds = (after[0]!.uploads ?? []).map((u) => u.kind);
    expect((after[0]!.uploads ?? []).flatMap((u) => (u.kind === "meshFree" ? [u.mesh] : [])).sort()).toEqual([...meshes].sort());
    expect((after[0]!.uploads ?? []).flatMap((u) => (u.kind === "textureFree" ? [u.texture] : []))).toEqual(textures);
    expect(kinds.indexOf("mesh")).toBeGreaterThan(Math.max(kinds.lastIndexOf("meshFree"), kinds.lastIndexOf("textureFree")));
    expect(uploadsOf(worker, "mesh").slice(sentBefore).flat()).toHaveLength(2);
    expect(uploadsOf(worker, "texture").slice(sentBefore).flat()).toHaveLength(1);
    expect(worker.terminated).toBe(false);
    expect(pacing(s).restarts).toBe(0);
    expect(Graphics.deviceState).toBe("ready");
    expect(error).not.toHaveBeenCalled();
    // What this surface said once is not said again by the half that took its place.
    expect(saidOnce(warn, "does not draw lens flares yet")).toBe(1);
  });

  it("answers of the frames before the death change nothing, and there is room at once", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    worker.hold = true;
    await frames(s, world, 1);
    expect(pacing(s).inFlight).toBe(1);
    const answered = pacing(s).frames;
    trapping = 1;
    await frames(s, world, 1);
    await settle();
    page.animationFrame();
    await settle();
    expect(pacing(s).inFlight).toBe(1); // the first frame of the half that took its place, asked for by the surface itself
    worker.release();
    await settle();
    expect(pacing(s).frames).toBe(answered + 1);
    expect(error).not.toHaveBeenCalled();
  });

  it("the World's last light, destroyed in the frame of the death, goes in the worker too: the whole packet has the lights' section, empty (D21)", async () => {
    const world = World.require();
    scene();
    const node = GameObject.create("lamp");
    const light = node.addBehavior(Light, { type: "point", range: 5 } as never) as Light;
    const worker = new FakeWorker();
    // The light rows each packet carries, read as it is posted: null, no section of theirs (the worker keeps its rows).
    const lights: (number | null)[] = [];
    worker.outgoing = (message) => {
      if (message.type === "frame") lights.push(sectionRows(message.buffer, LIGHT.id));
      return message;
    };
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 2);
    expect(lights[0]).toBeGreaterThan(0);
    const sent = lights.length;

    s.release(light); // as the engine does when a light goes (`Light._onDetach`)
    GameObject.destroy(node);
    world.applyDestroys();
    trapping = 1;
    quickFrames(s, world, 1); // the page module dies before it could say so
    await settle();
    await frames(s, world, 3);
    expect(deaths()).toHaveLength(1);
    expect(lights.slice(sent)[0]).toBe(0); // before the fix: null, and the worker lit the World with it for good
    // What a worker does with such a section is `render-core/tests/packet_revision11.rs`'s.
    expect(pacing(s)).toMatchObject({ resyncs: 0, instances: 6, status: STATUS_OK });
    expect(error).not.toHaveBeenCalled();
  });

  it("the new module's whole packets say that their rows are new to the worker, until the worker has applied one (D24)", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 2);
    const flags = () => worker.packetFlags().map((f) => f & (PACKET_FLAGS.FULL_RESYNC | PACKET_FLAGS.NEW_PAGE));
    const both = PACKET_FLAGS.FULL_RESYNC | PACKET_FLAGS.NEW_PAGE;
    const sent = flags().length;

    // The worker answers the first packet after the restart as one it dropped: it still has the dead module's rows.
    let drop = 0;
    worker.rewrite = (m) => (m.type === "framed" && drop > 0 && drop-- > 0 ? { ...m, dropped: true } : m);
    drop = 1;
    trapping = 1;
    quickFrames(s, world, 1);
    await settle();
    await frames(s, world, 4);
    expect(flags().slice(sent)).toEqual([both, both, 0, 0]);
    // A resync of the page the worker knows: the same objects, whose motion is kept.
    drop = 1;
    await frames(s, world, 3);
    expect(flags().slice(sent + 4)).toEqual([0, PACKET_FLAGS.FULL_RESYNC, 0]);
  });

  it("a line of the worker's about the dead module's rows keeps the row, and one about the next module's names the material (FX25, Q21)", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "m/brick.material.json": { format: "myco.material@1" } }));
    const world = World.require();
    scene();
    GameObject.create("brick").addBehavior(MeshRenderer, { mesh: "builtin:sphere", material: "m/brick.material.json" } as never);
    // The line the worker's core has for a refused material row, said as the worker says it: with the frame it drew last.
    let post: ((text: string) => void) | null = null;
    const create = CoreHostClass.create.bind(CoreHostClass);
    vi.spyOn(CoreHostClass, "create").mockImplementation(async (feeds, options) => {
      if (options?.device === "null") post = options.warn!;
      return create(feeds, options);
    });
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 2);
    const lines = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("is not drawn"));
    const refuse = (): void => [1, 2, 3, 4].forEach((row) => post!(`error: material row ${row} is not drawn: a rule`));
    refuse();
    await settle();
    expect(lines().filter((text) => text.includes('material "m/brick.material.json"'))).toHaveLength(1);

    trapping = 1;
    quickFrames(s, world, 1); // the page module dies
    await settle();
    warn.mockClear();
    const sent = worker.sentIds.length;
    quickFrames(s, world, 1); // the next module's rows are written, and their packet is on its way
    expect(worker.sentIds).toHaveLength(sent + 1);
    refuse(); // so these rows are the dead one's
    await settle();
    expect(lines()).toEqual([1, 2, 3, 4].map((row) => `error: material row ${row} is not drawn: a rule`));
    await frames(s, world, 3);
    warn.mockClear();
    refuse();
    await settle();
    expect(lines().filter((text) => text.includes('material "m/brick.material.json"'))).toHaveLength(1);
  });

  it("is given up after three restarts in a row, and the page draws", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const fallback = fakeFallback();
    const s = surface(world, worker, fallback);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    trapping = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < 40 && fallback.made.length === 0; i++) await frames(s, world, 1);
    expect(fallback.made).toHaveLength(1);
    expect(deaths().map((text) => /restart \d of 3/.exec(text)?.[0]).filter(Boolean)).toEqual(["restart 1 of 3", "restart 2 of 3", "restart 3 of 3"]);
    expect(warn.mock.calls.filter((c) => /page half threw or trapped again \(.*\), after 3 restarts in a row: this World's core frame draws on the page instead\./.test(String(c[0])))).toHaveLength(1);
    expect(worker.terminated).toBe(true);
    await frames(s, world, 1);
    expect(fallback.calls.slice(-2)).toEqual(["sync", "render"]);
    expect(error).not.toHaveBeenCalled();
  });

  it("disposed while its page half is started again, leaves the page module to the next surface", async () => {
    const world = World.require();
    scene();
    const s = surface(world, new FakeWorker());
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    trapping = 1;
    quickFrames(s, world, 1);
    s.dispose();
    await settle();
    await Promise.all(leaving.splice(0));
    const next = surface(world, new FakeWorker());
    expect(await next.started).toBe(true);
    await untilDrawn(next, world);
    expect(saidOnce(warn, "has the page's render core module")).toBe(0);
    expect(error).not.toHaveBeenCalled();
  });

  /**
   * A worker that says it is ready, presents and answers no frame: for a second surface beside the first, since the
   * null build's one core, which a {@link FakeWorker} runs in this process, is the first's (each browser worker has its own).
   */
  function cannedWorker(): WorkerLike {
    const answer = (message: FromWorker) => void setTimeout(() => worker.onmessage?.({ data: message }), 0);
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage: (message: ToWorker) => {
        if (message.type === "start") answer({ type: "ready", protocol: WORKER_PROTOCOL });
        if (message.type === "canvas") answer({ type: "presenting" });
        if (message.type === "dispose") answer({ type: "disposed" });
      },
      terminate: () => {},
    };
    return worker;
  }

  it("keeps the page module from a second surface that waits for it: the first draws again, and the second starts when the first is disposed (D13, D23, D27)", async () => {
    const world = World.require();
    scene();
    const gpu = standInGpu();
    const worker = new FakeWorker(null, workerClock(), gpu.gpu);
    const s = surface(world, worker);
    const clock = page;
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    const waiting = surface(world, cannedWorker);
    page = clock; // the frames below are the first's
    let started: boolean | null = null;
    void waiting.started.then((ok) => (started = ok));
    await settle();
    await settle();
    const waits = () => saidOnce(warn, "has the page's render core module");
    expect([started, waits()]).toEqual([null, 1]);

    const drawn = pacing(s).frames;
    trapping = 1;
    quickFrames(s, world, 1);
    await settle();
    await frames(s, world, 10);
    expect(deaths()).toHaveLength(1);
    expect(pacing(s).frames).toBeGreaterThan(drawn + 5); // the first half took its own place again
    expect(pacing(s)).toMatchObject({ views: 2, instances: 6, status: STATUS_OK });
    expect([started, waits()]).toEqual([null, 1]);

    // The one that waits is not the main surface: the loss of the one that draws is read.
    const release = gpu.hold();
    gpu.devices.at(-1)!.lose("driver reset");
    await settle();
    expect(Graphics.deviceState).toBe("lost");
    release();
    await settle();
    expect(Graphics.deviceState).toBe("ready");
    await frames(s, world, 3);
    expect(started).toBeNull();

    s.dispose();
    await settle();
    await settle();
    expect(started).toBe(true);
    expect(waits()).toBe(1);
    expect(error).not.toHaveBeenCalled();
  });

  it("a page half that cannot be made at the start reads unavailable (D17)", async () => {
    const world = World.require();
    const instantiate = WebAssembly.instantiate.bind(WebAssembly) as (m: unknown, i: unknown) => Promise<unknown>;
    // The page-side module is the one instantiated with no import: a dead one first, so that a new instance is asked for.
    const held = await CoreHostClass.create([], { device: "page", wholeFrame: true, packets: true });
    expect(() => held.memory.call.plan_views(0xffff_ff00, 1)).toThrow(WebAssembly.RuntimeError);
    held.dispose();
    vi.spyOn(WebAssembly, "instantiate").mockImplementation(((m: unknown, i: object) => (Object.keys(i).length === 0 ? Promise.reject(new RangeError("Out of memory")) : instantiate(m, i))) as never);
    const s = surface(world, new FakeWorker());
    expect(await s.started).toBe(false);
    expect(Graphics.deviceState).toBe("unavailable");
    expect(error).toHaveBeenCalledTimes(1);
    s.dispose();
    expect(Graphics.deviceState).toBe("ready");
  });
});

describe("the core frame in a worker: what is said once is said once a World (V7)", { timeout: 60_000 }, () => {
  /** A list the worker's core cut short, by the page's own miscount of its instances: `room` is what the packet says. */
  let room = 1;
  let unregister: (() => void) | null = null;
  beforeEach(() => {
    room = 1;
    unregister = registerRowWriter(() => () => ({ sync: () => {}, prepare: (capacities) => void (capacities.instances = room) }));
  });
  afterEach(() => unregister?.());

  const cut = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("the passes' instance streams were cut short"));

  /** The surface with its first World drawn, a list of it cut short and said, once. */
  async function drawnShort(worker: FakeWorker): Promise<WorkerSurface> {
    const world = World.require();
    scene();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 6);
    expect(cut()).toHaveLength(1);
    return s;
  }

  /** The next World, after the last one ended, in the same engine. */
  async function nextWorld(): Promise<World> {
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    scene();
    return World.require();
  }

  it("says a list the worker's core cut again for the next World on the surface, however little it is short by then", async () => {
    const worker = new FakeWorker();
    const s = await drawnShort(worker);
    const first = World.require();
    s.releaseWorld();
    const second = await nextWorld();
    expect(second).not.toBe(first);
    room = 2; // one fewer left out than of the World before, which the core says only once it forgot that one
    await frames(s, second, 8);
    expect(cut()).toHaveLength(2);
    // Told once, with the first frame of the World after: a steady frame carries nothing.
    expect(uploadsOf(worker, "worldGone").flat()).toHaveLength(1);
    expect(worker.frames().at(-1)!.uploads).toBeNull();
  });

  it("tells a worker whose device is away as the next World's first frame arrives", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { gpu, devices } = standInGpu();
    const worker = new FakeWorker(null, workerClock(), gpu);
    const s = await drawnShort(worker);
    s.releaseWorld();
    const second = await nextWorld();
    room = 2;
    devices.at(-1)!.lose("the driver was reset");
    quickFrames(s, second, 1); // sent before the page hears of the loss: its rows are dropped, and it is the one that tells
    await settle();
    await frames(s, second, 10);
    expect(cut()).toHaveLength(2);
    expect(uploadsOf(worker, "worldGone").flat()).toHaveLength(1);
    expect(s.diagnostics().device).toMatchObject({ state: "ready", failures: 1 });
  });

  it("still tells the worker when its device is lost and replaced between the release and the next frame (FX23)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { gpu, devices } = standInGpu();
    const worker = new FakeWorker(null, workerClock(), gpu);
    const s = await drawnShort(worker);
    s.releaseWorld();
    const second = await nextWorld();
    room = 2;
    const sent = worker.frames().length;
    devices.at(-1)!.lose("the driver was reset");
    for (let i = 0; i < 20 && s.diagnostics().device?.failures !== 1; i++) await settle();
    for (let i = 0; i < 20 && s.diagnostics().device?.state !== "ready"; i++) await settle();
    expect(s.diagnostics().device).toMatchObject({ state: "ready", failures: 1 });
    expect(devices).toHaveLength(2);
    expect(worker.frames()).toHaveLength(sent); // the whole loss passed with no frame to carry it
    await frames(s, second, 10);
    expect(uploadsOf(worker, "worldGone").flat()).toHaveLength(1);
    expect(cut()).toHaveLength(2);
  });
});

describe("the core frame in a worker: a static cell and its HLOD proxy wait for the worker's pipelines (Q2)", { timeout: 60_000 }, () => {
  /** The pipelines the worker's core says are still to be made (a device that takes a while over them), or null: its own count. */
  let compiling: number | null = null;
  /** The page half's own diagnostics read since the last look: the page module makes no pipeline and must not be asked. */
  let pageReads = 0;

  beforeEach(() => {
    compiling = null;
    pageReads = 0;
    const own = CoreHostClass.prototype.diagnostics;
    vi.spyOn(CoreHostClass.prototype, "diagnostics").mockImplementation(function (this: CoreHost) {
      const d = own.call(this);
      if (this.device === "page") pageReads++;
      else if (compiling !== null) d.pipelinesSettled = compiling === 0;
      return d;
    });
  });

  /** A cell of one cube in front of the cameras. */
  function cubeCell(key: number): StaticBlockCell {
    const words = new Uint32Array(STATIC_ROW.WORDS), floats = new Float32Array(words.buffer);
    words[STATIC_ROW.MATERIAL] = NO_INDEX;
    words[STATIC_ROW.FLAGS] = DRAW_FLAGS.CASTS | DRAW_FLAGS.RECEIVES;
    floats.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 3], STATIC_ROW.MATRIX);
    return { key, header: { origin: [0, 0, 0], assets: [0], layerRuns: [{ layer: 0, draws: 1 }] }, json: { statics: { entries: [], materialSets: [] } }, draws: { words, floats, rows: 1 } };
  }

  /** A World with a cell's proxy decoded, drawn by a worker for a while; its cell's blocks and its proxies. */
  async function drawnWithProxy(worker: FakeWorker) {
    const world = World.require();
    scene();
    const route = staticBlockRoute(world), proxies = hlodProxiesOf(world);
    route.bind(["builtin:cube"]);
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    await frames(s, world, 2);
    return { world, route, proxies, s };
  }

  function decode(proxies: ReturnType<typeof hlodProxiesOf>, mesh = "builtin:cube"): void {
    const header = { cell: "0,0,0", layer: "hlod", origin: [0, 0, 3], bounds: [-0.5, -0.5, 2.5, 0.5, 0.5, 3.5], triangles: 12, sourceTriangles: 48, materials: [""], casterTexel: 2 };
    proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded(mesh)! });
    proxies.opacity = new Float32Array([0]);
    proxies.version++;
  }

  it("neither is ready while the worker compiles what the frame that listed it asked for, and both are once it has", async () => {
    const { world, route, proxies, s } = await drawnWithProxy(new FakeWorker());
    compiling = 3;
    route.blocks.show(cubeCell(7), 1);
    decode(proxies);
    const states: boolean[] = [];
    for (let i = 0; i < 8; i++) {
      await frames(s, world, 1);
      states.push(route.blocks.drawn(7), proxies.drawable!(0));
    }
    expect(states, "the cell's proxy stands in for it, and the proxy waits too").toEqual(states.map(() => false));
    compiling = 0;
    await frames(s, world, 3);
    expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
    // another object's pipelines are not theirs
    compiling = 2;
    await frames(s, world, 3);
    expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
    expect(error).not.toHaveBeenCalled();
  });

  it("an answer to a frame before the one that listed it says nothing of its pipelines", async () => {
    const worker = new FakeWorker();
    const { world, route, proxies, s } = await drawnWithProxy(worker);
    compiling = 0;
    worker.hold = true;
    await frames(s, world, 1); // a frame without them, its answer (none pending) on its way
    compiling = 3;
    route.blocks.show(cubeCell(7), 1);
    decode(proxies);
    await frames(s, world, 1); // the frame that lists the cell: its pipelines are asked for here
    const quiet = [route.blocks.drawn(7), proxies.drawable!(0)];
    worker.release(); // both answers, the one with none pending first
    await settle();
    for (let i = 0; i < 4; i++) {
      await frames(s, world, 1);
      quiet.push(route.blocks.drawn(7), proxies.drawable!(0));
    }
    expect(quiet).toEqual(quiet.map(() => false));
    compiling = 0;
    await frames(s, world, 3);
    expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
  });

  it("waits again for a worker started in a dead one's place, and reads the page module's own count for neither", async () => {
    const workers: FakeWorker[] = [];
    const world = World.require();
    scene();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube"]);
    const s = surface(world, () => {
      const made = new FakeWorker();
      workers.push(made);
      return made;
    });
    expect(await s.started).toBe(true);
    await untilDrawn(s, world);
    compiling = 3;
    route.blocks.show(cubeCell(7), 1);
    await frames(s, world, 4);
    pageReads = 0;
    await frames(s, world, 2);
    expect(pageReads).toBe(0);
    workers[0]!.onerror!({ message: "crash" });
    await settle();
    await frames(s, world, 4);
    expect(workers).toHaveLength(2);
    expect(route.blocks.drawn(7)).toBe(false);
    compiling = 0;
    await frames(s, world, 3);
    expect(route.blocks.drawn(7)).toBe(true);
  });

  describe("nor before the worker's core took their mesh (task FX25, Q13 and Q20)", () => {
    /** The call of the worker's core that refuses a mesh's bytes meanwhile: the device's (`commit`) or the core's own room for them (`alloc`). */
    let refusing: "commit" | "alloc" | null = null;
    /** The meshes the worker's core took, in order (`mesh_commit` answered well). */
    let took: number[] = [];

    beforeEach(() => {
      refusing = null;
      took = [];
      const alloc = CoreHostClass.prototype.meshAlloc, commit = CoreHostClass.prototype.meshCommit;
      vi.spyOn(CoreHostClass.prototype, "meshAlloc").mockImplementation(function (this: CoreHost, ...args) {
        return this.device === "null" && refusing === "alloc" ? 0 : alloc.apply(this, args);
      });
      vi.spyOn(CoreHostClass.prototype, "meshCommit").mockImplementation(function (this: CoreHost, mesh) {
        if (this.device !== "null") return commit.call(this, mesh);
        if (refusing === "commit") return false; // as the core answers a device's refusal: the bytes stay with it
        const taken = commit.call(this, mesh);
        if (taken) took.push(mesh);
        return taken;
      });
    });

    /** A World drawn by a worker for a while, whose cells' mesh (a sphere) nothing drew yet. */
    async function drawn(spawn: FakeWorker | (() => WorkerLike)) {
      const world = World.require();
      scene();
      const route = staticBlockRoute(world), proxies = hlodProxiesOf(world);
      route.bind(["builtin:sphere"]);
      const s = surface(world, spawn);
      expect(await s.started).toBe(true);
      await untilDrawn(s, world);
      // until the High tier's own kernels are made, two a frame: a proxy waits for every pipeline that is asked for
      await frames(s, world, 40);
      took = [];
      return { world, route, proxies, s };
    }

    function decodeSphere(proxies: ReturnType<typeof hlodProxiesOf>): void {
      decode(proxies, "builtin:sphere");
    }

    for (const what of ["commit", "alloc"] as const) {
      it(`its mesh_${what} refused: the proxy stays for as long, and steps back once a later frame's was taken`, async () => {
        const worker = new FakeWorker();
        const { world, route, proxies, s } = await drawn(worker);
        refusing = what;
        const sent = worker.frames().length;
        route.blocks.show(cubeCell(7), 1);
        decodeSphere(proxies);
        const states: boolean[] = [];
        for (let i = 0; i < 8; i++) {
          await frames(s, world, 1);
          states.push(route.blocks.drawn(7), proxies.drawable!(0));
        }
        expect(states, "neither is ready: the worker has no vertex of them").toEqual(states.map(() => false));
        refusing = null;
        await frames(s, world, 6);
        expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
        // the worker kept the bytes: they crossed once, and its core took them once
        expect(meshUploadsOf(worker).slice(sent).flat()).toHaveLength(1);
        expect(took).toHaveLength(1);
        expect(error).not.toHaveBeenCalled();
      });
    }

    /** Frames built only where the surface asks for one (a paused game drawn again after an edit), until it asks for none: how many were sent. */
    async function untilQuiet(worker: FakeWorker, most = 120): Promise<number> {
      const from = worker.sentIds.length;
      for (let i = 0; i < most; i++) {
        const before = worker.sentIds.length;
        page.animationFrame();
        await settle();
        if (worker.sentIds.length === before) return before - from;
      }
      throw new Error(`the surface still asks for frames after ${most}`);
    }

    it("on a World that builds no frame of its own (paused): the frames they wait for are asked for, and no more (FX28, Q28)", async () => {
      const worker = new FakeWorker();
      const { world, route, proxies, s } = await drawn(worker);
      await untilQuiet(worker);
      route.blocks.show(cubeCell(7), 1);
      decodeSphere(proxies);
      compiling = 3;
      await frames(s, world, 1);
      for (let i = 0; i < 6; i++) {
        page.animationFrame();
        await settle();
      }
      expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([false, false]);
      compiling = 0;
      await untilQuiet(worker);
      expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
      expect(error).not.toHaveBeenCalled();
    });

    it("nor for good on such a World where the core refuses their mesh (FX28, Q28)", async () => {
      const worker = new FakeWorker();
      const { world, route, s } = await drawn(worker);
      refusing = "commit";
      route.blocks.show(cubeCell(7), 1);
      await frames(s, world, 1);
      await untilQuiet(worker);
      expect(route.blocks.drawn(7), "drawn without it, as said").toBe(true);
    });

    describe("on such a World the frames owed end, whatever the worker goes on answering (FX29, Q35 and Q39)", () => {
      /** The most frames the surface asks for of its own in a row (`owedFrames.ts`). */
      const MOST = 120;
      const STOPPED = "stops asking for frames";

      for (const [what, fault] of [
        ["execute_frame failing", { status: STATUS_DEVICE }],
        ["frames not run", { status: -1 }],
        ["packets dropped", { dropped: true }],
        ["frames its core will not begin", { status: -1, dropped: true }],
      ] as const) {
        it(`${what} for good: a bounded count, said once; the next frame of the World's own finishes the cell`, async () => {
          const worker = new FakeWorker();
          const { world, route, proxies, s } = await drawn(worker);
          await untilQuiet(worker);
          let failing = true;
          worker.rewrite = (m) => (m.type === "framed" && failing ? { ...m, ...fault } : m);
          route.blocks.show(cubeCell(7), 1);
          decodeSphere(proxies);
          await frames(s, world, 1);
          const asked = await untilQuiet(worker, 400);
          expect(asked).toBeGreaterThan(REFUSED_CELL_FRAMES);
          expect(asked).toBeLessThanOrEqual(MOST);
          expect(saidOnce(warn, STOPPED)).toBe(1);
          expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([false, false]);
          // an edit is a new try, as long as the first, and says nothing again
          await frames(s, world, 1);
          expect(await untilQuiet(worker, 400)).toBeGreaterThan(REFUSED_CELL_FRAMES);
          expect(saidOnce(warn, STOPPED)).toBe(1);
          failing = false;
          await frames(s, world, 1);
          await untilQuiet(worker);
          expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
        });

        it(`${what} for a while: the cell is finished with no frame of the World's own`, async () => {
          const worker = new FakeWorker();
          const { world, route, proxies, s } = await drawn(worker);
          await untilQuiet(worker);
          let failing = 20;
          worker.rewrite = (m) => (m.type === "framed" && failing-- > 0 ? { ...m, ...fault } : m);
          route.blocks.show(cubeCell(7), 1);
          decodeSphere(proxies);
          await frames(s, world, 1);
          await untilQuiet(worker);
          expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
          expect(saidOnce(warn, STOPPED)).toBe(0);
        });
      }

      it("pipelines that take longer than the bound are waited for: their end is an event", async () => {
        const worker = new FakeWorker();
        const { world, route, s } = await drawn(worker);
        await untilQuiet(worker);
        compiling = 3;
        route.blocks.show(cubeCell(7), 1);
        await frames(s, world, 1);
        for (let i = 0; i < MOST + 20; i++) {
          page.animationFrame();
          await settle();
        }
        expect(route.blocks.drawn(7)).toBe(false);
        compiling = 0;
        await untilQuiet(worker);
        expect(route.blocks.drawn(7)).toBe(true);
        expect(saidOnce(warn, STOPPED)).toBe(0);
      });

      it("a device lost by each frame drawn on it: a bounded count of devices, said once", async () => {
        const gpu = standInGpu();
        const worker = new FakeWorker(null, workerClock(), gpu.gpu);
        const { world, s } = await drawn(worker);
        await untilQuiet(worker);
        worker.outgoing = (m) => {
          if (m.type === "frame") gpu.devices.at(-1)!.lose("this frame's doing");
          return m;
        };
        await frames(s, world, 1);
        for (let i = 0; i < 40; i++) {
          page.animationFrame();
          await settle();
        }
        const lost = gpu.devices.length;
        expect(lost).toBeLessThan(10);
        for (let i = 0; i < 5; i++) {
          page.animationFrame();
          await settle();
        }
        expect(gpu.devices).toHaveLength(lost);
        expect(saidOnce(warn, STOPPED)).toBe(1);
        worker.outgoing = null;
        await frames(s, world, 1);
        expect(pacing(s)).toMatchObject({ inFlight: 0, status: STATUS_OK, instances: 6 });
      });

      describe("with nothing waiting for the worker (Q43)", () => {
        /** The container resized, as a paused game's window is: the surface owes the World a frame at the new size. */
        function resized(width: number): void {
          container.clientWidth = width;
          container.clientHeight = (width * 9) / 16;
          observed!();
        }

        /** `n` of the page's animation frames, in which only the surface draws. */
        async function animationFrames(n: number): Promise<void> {
          for (let i = 0; i < n; i++) {
            page.animationFrame();
            await settle();
          }
        }

        /** The page core's frames refused `most` times from here on, as one whose memory was not given; how many were built. */
        function refusingFrames(most: number): { built: number } {
          const count = { built: 0 };
          const frame = CoreHostClass.prototype.frame;
          vi.spyOn(CoreHostClass.prototype, "frame").mockImplementation(function (this: CoreHost, clock) {
            const summary = frame.call(this, clock);
            if (this.device === "page" && count.built++ < most) summary.refused = true;
            return summary;
          });
          return count;
        }

        it("(a) a redraw that builds no packet, for a while: the frame is asked for again until one is sent", async () => {
          const worker = new FakeWorker();
          await drawn(worker);
          await untilQuiet(worker);
          refusingFrames(5);
          resized(640);
          await animationFrames(20);
          expect(worker.frames().at(-1)).toMatchObject({ width: 640, height: 360 });
          expect(saidOnce(warn, STOPPED)).toBe(0);
        });

        it("(a) and so for the World's own frame, whose change it was", async () => {
          const worker = new FakeWorker();
          const { world, s } = await drawn(worker);
          await untilQuiet(worker);
          refusingFrames(3);
          const sent = worker.sentIds.length;
          const cube = GameObject.create("d");
          cube.transform!.position.set(4, 0, 0);
          cube.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
          await frames(s, world, 1);
          expect(worker.sentIds).toHaveLength(sent);
          await animationFrames(20);
          expect(worker.sentIds.length).toBeGreaterThan(sent);
          expect(pacing(s)).toMatchObject({ status: STATUS_OK, instances: 8 });
        });

        it("(a) for good: a bounded count of frames built, said once", async () => {
          const worker = new FakeWorker();
          await drawn(worker);
          await untilQuiet(worker);
          const count = refusingFrames(Infinity);
          resized(640);
          await animationFrames(MOST + 80);
          expect(count.built).toBeGreaterThan(REFUSED_CELL_FRAMES);
          expect(count.built).toBeLessThanOrEqual(MOST);
          expect(saidOnce(warn, STOPPED)).toBe(1);
        });

        it("(a) a World that draws every frame builds each once, though none is sent", async () => {
          const worker = new FakeWorker();
          const { world, s } = await drawn(worker);
          await untilQuiet(worker);
          const count = refusingFrames(Infinity);
          await frames(s, world, 30);
          expect(count.built).toBe(30);
        });

        it("(b) a frame the core fails to draw, for a while: asked for again until it is drawn", async () => {
          const worker = new FakeWorker();
          await drawn(worker);
          await untilQuiet(worker);
          let failing = 5;
          worker.rewrite = (m) => (m.type === "framed" && failing-- > 0 ? { ...m, status: STATUS_DEVICE } : m);
          resized(640);
          expect(await untilQuiet(worker)).toBe(6);
          expect(saidOnce(warn, STOPPED)).toBe(0);
        });

        it("(b) for good: a bounded count of frames, said once", async () => {
          const worker = new FakeWorker();
          await drawn(worker);
          await untilQuiet(worker);
          worker.rewrite = (m) => (m.type === "framed" ? { ...m, status: STATUS_DEVICE } : m);
          resized(640);
          const asked = await untilQuiet(worker, 400);
          expect(asked).toBeGreaterThan(REFUSED_CELL_FRAMES);
          expect(asked).toBeLessThanOrEqual(MOST);
          expect(saidOnce(warn, STOPPED)).toBe(1);
        });

        it("(c) a present surface refused for a while: frames are asked for until one is shown on it", async () => {
          const worker = new FakeWorker();
          await drawn(worker);
          await untilQuiet(worker);
          const configure = vi.spyOn(CoreHostClass.prototype, "presentConfigure");
          for (let i = 0; i < 3; i++) configure.mockReturnValueOnce(STATUS_DEVICE);
          resized(640);
          await untilQuiet(worker);
          expect(configure.mock.calls.map(([, width]) => width)).toEqual([640, 640, 640, 640]);
          expect(configure.mock.results.at(-1)!.value).toBe(STATUS_OK);
          expect(saidOnce(warn, STOPPED)).toBe(0);
          expect(saidOnce(error, "cannot present to its canvas yet")).toBe(1);
          expect(saidOnce(error, "execute_frame returned status"), "the core drew: its present surface is what failed").toBe(0);
        });

        it("(c) for good: a bounded count of frames, said once", async () => {
          const worker = new FakeWorker();
          await drawn(worker);
          await untilQuiet(worker);
          vi.spyOn(CoreHostClass.prototype, "presentConfigure").mockReturnValue(STATUS_DEVICE);
          resized(640);
          const asked = await untilQuiet(worker, 400);
          expect(asked).toBeGreaterThan(REFUSED_CELL_FRAMES);
          expect(asked).toBeLessThanOrEqual(MOST);
          expect(saidOnce(warn, STOPPED)).toBe(1);
        });
      });

      it("a World that draws every frame is sent every frame, and nothing is said of the frames owed", async () => {
        const worker = new FakeWorker();
        const { world, route, s } = await drawn(worker);
        worker.rewrite = (m) => (m.type === "framed" ? { ...m, status: STATUS_DEVICE } : m);
        route.blocks.show(cubeCell(7), 1);
        const sent = worker.sentIds.length;
        await frames(s, world, MOST + 20);
        expect(worker.sentIds.length - sent).toBe(MOST + 20);
        expect(saidOnce(warn, STOPPED)).toBe(0);
        worker.rewrite = null;
        await frames(s, world, 4);
        expect(route.blocks.drawn(7)).toBe(true);
      });

      describe("a buffer the worker's core refuses", () => {
        let host: CoreHost | null = null;
        let stop: () => void;
        let full = true;
        beforeEach(() => {
          full = true;
          stop = registerRowWriter(() => (context) => ((host = context.host), { sync: () => {} }));
          const alloc = HostBuffers.prototype.alloc;
          vi.spyOn(HostBuffers.prototype, "alloc").mockImplementation(function (this: HostBuffers, bytes, usage) {
            return full ? 0 : alloc.call(this, bytes, usage);
          });
        });
        afterEach(() => stop());

        it("is tried again on frames the surface asks for, until there is room", async () => {
          const worker = new FakeWorker();
          const { world, s } = await drawn(worker);
          await untilQuiet(worker);
          coreBuffers(host!).alloc(64, BUFFER_USAGE.COPY_DST | BUFFER_USAGE.STORAGE);
          await frames(s, world, 1);
          for (let i = 0; i < 10; i++) {
            page.animationFrame();
            await settle();
          }
          full = false;
          const tries = vi.mocked(HostBuffers.prototype.alloc);
          tries.mockClear();
          expect(await untilQuiet(worker)).toBeLessThan(3);
          expect(tries).toHaveBeenCalledTimes(1);
          expect(tries.mock.results[0]!.value).not.toBe(0);
          expect(saidOnce(warn, STOPPED)).toBe(0);
        });

        it("for good so far: a bounded count of frames, said once", async () => {
          const worker = new FakeWorker();
          const { world, s } = await drawn(worker);
          // (the frames are counted from the last pipeline made on: let the worker make them first)
          let left = 1;
          worker.rewrite = (m) => (m.type === "framed" && (left = m.pipelinesPending), m);
          for (let i = 0; i < 100 && left !== 0; i++) await frames(s, world, 1);
          expect(left).toBe(0);
          await untilQuiet(worker);
          coreBuffers(host!).alloc(64, BUFFER_USAGE.COPY_DST | BUFFER_USAGE.STORAGE);
          await frames(s, world, 1);
          const asked = await untilQuiet(worker, 400);
          expect(asked).toBeGreaterThan(REFUSED_CELL_FRAMES);
          expect(asked).toBeLessThanOrEqual(MOST);
          expect(saidOnce(warn, STOPPED)).toBe(1);
        });

        it("that no device can make asks for no frame (Q38)", async () => {
          const worker = new FakeWorker();
          const { world, s } = await drawn(worker);
          await untilQuiet(worker);
          full = false;
          worker.outgoing = (m) => {
            if (m.type !== "frame" || !m.uploads) return m;
            return { ...m, uploads: m.uploads.map((u) => (u.kind === "buffer" ? { ...u, usage: 1 } : u)) }; // (a map bit: no buffer of a host's)
          };
          coreBuffers(host!).alloc(64, BUFFER_USAGE.COPY_DST | BUFFER_USAGE.STORAGE);
          await frames(s, world, 1);
          expect(await untilQuiet(worker)).toBeLessThan(3);
          expect(saidOnce(warn, "can never make")).toBe(1);
          expect(saidOnce(warn, STOPPED)).toBe(0);
        });
      });
    });

    it("a worker started in place of one that refused it: the bytes are sent to it once, and the cell is drawn", async () => {
      const workers: FakeWorker[] = [];
      const { world, route, s } = await drawn(() => {
        const made = new FakeWorker();
        workers.push(made);
        return made;
      });
      refusing = "commit";
      route.blocks.show(cubeCell(7), 1);
      await frames(s, world, 4);
      expect(route.blocks.drawn(7)).toBe(false);
      refusing = null;
      workers[0]!.onerror!({ message: "crash" });
      await settle();
      await frames(s, world, 8);
      expect(workers).toHaveLength(2);
      const again = meshUploadsOf(workers[1]!);
      expect(again[0]).toHaveLength(2); // the cubes' and the cell's, with its first packet
      expect(again.slice(1).flat()).toEqual([]);
      expect(new Set(took).size).toBe(2);
      for (let i = 0; i < 100 && !route.blocks.drawn(7); i++) await frames(s, world, 1); // (the new core makes its pipelines)
      expect(route.blocks.drawn(7)).toBe(true);
      expect(error).not.toHaveBeenCalled();
    });

    it("the worker's device replaced with the mesh's answer on its way: the bytes are sent again, once", async () => {
      const gpu = standInGpu();
      const worker = new FakeWorker(null, workerClock(), gpu.gpu);
      const { world, route, s } = await drawn(worker);
      const sent = worker.frames().length;
      worker.hold = true;
      route.blocks.show(cubeCell(7), 1);
      await frames(s, world, 1);
      expect(meshUploadsOf(worker).slice(sent).flat()).toHaveLength(1);
      gpu.devices[0]!.lose("driver reset");
      await settle();
      expect(Graphics.deviceState).toBe("ready");
      worker.release(); // the answer of the frame on the lost device: it says nothing of the replacement's core
      await settle();
      expect(route.blocks.drawn(7)).toBe(false);
      took = [];
      await frames(s, world, 8);
      expect(meshUploadsOf(worker).slice(sent + 1).flat()).toHaveLength(2); // the cubes' and the cell's
      expect(took).toHaveLength(2);
      for (let i = 0; i < 100 && !route.blocks.drawn(7); i++) await frames(s, world, 1); // (the new device makes its pipelines)
      expect(route.blocks.drawn(7)).toBe(true);
    });

    // FX28, D36: what the core before had taken, or was taking, says nothing of what the next one takes.
    for (const [when, before] of [
      ["on its way", 1],
      ["taken, and its pipelines being made", 6],
    ] as const) {
      it(`the worker's device replaced with the mesh ${when}, and refused by the next: neither is ready until that one took it`, async () => {
        const gpu = standInGpu();
        const worker = new FakeWorker(null, workerClock(), gpu.gpu);
        const { world, route, proxies, s } = await drawn(worker);
        compiling = 3;
        worker.hold = before === 1;
        route.blocks.show(cubeCell(7), 1);
        decodeSphere(proxies);
        await frames(s, world, before);
        expect(took).toHaveLength(1);
        gpu.devices[0]!.lose("driver reset");
        await settle();
        expect(Graphics.deviceState).toBe("ready");
        refusing = "commit";
        compiling = 0;
        worker.hold = false;
        worker.release();
        await settle();
        const states: boolean[] = [];
        for (let i = 0; i < 12; i++) {
          await frames(s, world, 1);
          states.push(route.blocks.drawn(7), proxies.drawable!(0));
        }
        expect(states).toEqual(states.map(() => false));
        refusing = null;
        await frames(s, world, 8);
        expect([route.blocks.drawn(7), proxies.drawable!(0)]).toEqual([true, true]);
      });
    }
  });
});

describe("the core frame in a worker: readbacks with a frame's answer (S0b, W12a)", { timeout: 30_000 }, () => {
  it("hands the page's buffers port each readback a frame's answer carries, once, for its reader's drain", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    let host: CoreHost | null = null;
    const stop = registerRowWriter(() => (context) => ((host = context.host), { sync: () => {} }));
    try {
      const s = surface(world, worker);
      expect(await s.started).toBe(true);
      // The worker's answers to the second and the fourth frame carry a readback each (what its core answered then).
      let answer = 0;
      worker.rewrite = (m) => {
        if (m.type !== "framed") return m;
        answer++;
        if (answer !== 2 && answer !== 4) return m;
        return { ...m, readbacks: [{ channel: answer, frame: m.frame - 1, bytes: Uint8Array.of(answer, 2, 3, 4).buffer }] };
      };
      const seen: number[][] = [];
      const read = (channel: number, frame: number, heap: Uint8Array, at: number, length: number) => void seen.push([channel, frame, ...heap.subarray(at, at + length)]);
      await frames(s, world, 3);
      await frames(s, world, 3);
      expect(host).not.toBeNull();
      // both waited in the port's inbox, oldest first; a drain hands them once
      expect(coreBuffers(host!).drain(read)).toBe(2);
      expect(seen.map((r) => [r[0], ...r.slice(2)])).toEqual([
        [2, 2, 2, 3, 4],
        [4, 4, 2, 3, 4],
      ]);
      expect(coreBuffers(host!).drain(read)).toBe(0);
      // the buffers went back to the worker with the next frame sent, to be answered into again
      await frames(s, world, 1);
      const spares = worker.frames().at(-1)!.spares!;
      expect(spares.map((b) => b.byteLength)).toEqual([4, 4]);
      expect(error).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});
