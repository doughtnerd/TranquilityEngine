// The core frame in a worker, the page's surface (task W1): its lifecycle and its frames, with a fake `Worker` (Node has
// no dedicated worker that takes an `OffscreenCanvas`) that runs the worker's own logic (`WorkerCore`) in this process
// over the core's null-device build, answering asynchronously as a worker does. The page half is the engine's: the
// registered row writers (`frame/parts.ts`) into a page core of the module's browser build, which has no device.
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
import type { FromWorker, ToWorker } from "./protocol";
import { WorkerCore } from "./WorkerCore";
import { WorkerSurface, type WorkerLike } from "./WorkerSurface";

/** The packets the surface lets its worker hold (`WorkerSurface.ts`). */
const MOST_IN_FLIGHT = 2;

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

  constructor(private readonly answer: FromWorker | null = null) {
    this.core = new WorkerCore((message) => this.reply(message));
  }

  postMessage(message: ToWorker): void {
    this.sent.push(message);
    // A real transfer detaches the buffer; here the page may refill it once answered, so its flags are read now.
    if (message.type === "frame") {
      const view = new DataView(message.buffer);
      this.flags.push(view.getUint32(PACKET_HEADER.fields.flags.offset, true));
      const at = PACKET_HEADER.stride + PACKET_SECTION.stride + CAPACITIES.stride + FRAME_SETTINGS.fields.clearColor.offset;
      this.clears.push([0, 1, 2].map((i) => view.getFloat32(at + i * 4, true)));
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
      if (!this.terminated) this.onmessage?.({ data: message });
    }, 0);
  }

  types(): string[] {
    return this.sent.map((m) => m.type);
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

function surface(world: World, worker: FakeWorker | (() => WorkerLike), fallback = fakeFallback()): WorkerSurface {
  const spawn = typeof worker === "function" ? worker : () => worker;
  const s = new WorkerSurface(fakeDom(), world.settings, "runtime", { spawn, fallback: fallback.make, device: "null" });
  surfaces.push(s);
  return s;
}

async function frames(s: WorkerSurface, world: World, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
    await settle();
  }
}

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
    expect(s.diagnostics().features.coreWorker).toEqual({ frames: 3, resyncs: 0, views: 2, ranges: 2, instances: 6, status: STATUS_OK });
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

  it("sends the drawing buffer's new size to the worker, which sizes its canvas and present surface", async () => {
    const world = World.require();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    container.clientWidth = 640;
    container.clientHeight = 360;
    observed!();
    observed!(); // the same size again sends nothing
    await settle();
    expect(worker.sent.filter((m) => m.type === "resize")).toEqual([{ type: "resize", width: 640, height: 360 }]);
    expect([canvas.offscreen!.width, canvas.offscreen!.height]).toEqual([640, 360]);
    expect(canvas.style.width).toBe("640px");
    await frames(s, world, 1);
    expect(Graphics.frameStats.internalWidth).toBe(640);
    expect(error).not.toHaveBeenCalled();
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

  it("packs nothing while the worker holds as many packets as it may, and sends the next one whole", async () => {
    const world = World.require();
    scene();
    const worker = new FakeWorker();
    const s = surface(world, worker);
    expect(await s.started).toBe(true);
    await frames(s, world, 1);
    worker.hold = true;
    await frames(s, world, MOST_IN_FLIGHT + 2);
    expect(worker.types().filter((t) => t === "frame")).toHaveLength(1 + MOST_IN_FLIGHT);
    worker.release();
    await settle();
    await frames(s, world, 2);
    const whole = worker.packetFlags().map((f) => f & PACKET_FLAGS.FULL_RESYNC);
    expect(whole).toEqual([PACKET_FLAGS.FULL_RESYNC, 0, 0, PACKET_FLAGS.FULL_RESYNC, 0]);
    // The whole packet brought the worker back to the page's rows.
    expect(s.diagnostics().features.coreWorker).toMatchObject({ frames: 5, views: 2, instances: 6, status: STATUS_OK });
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
