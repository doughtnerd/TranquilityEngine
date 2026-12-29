// What the tests of a World drawn in a worker drive it with: the page half as it is (`PageFrame`, the engine's row
// writers and render features over the page-side module) and the worker's own logic (`WorkerCore` over the core's
// null-device build), each frame's packet and uploads handed from one to the other, and each answer back, with nothing
// between, as `WorkerSurface.ts` hands them.
import { expect, vi } from "vitest";
import type { World } from "../../../core/World";
import { STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import type { PacketSink } from "./packetFeed";
import { workerClock } from "./pacing";
import { PageFrame } from "./pageFrame";
import { WORKER_PROTOCOL, type FromWorker, type Upload } from "./protocol";
import { WorkerCore } from "./WorkerCore";

export type Framed = Extract<FromWorker, { type: "framed" }>;
export const GRID = { width: 800, height: 450, pixelRatio: 1 };
export const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

const sink: PacketSink = { sending: () => true, mostInFlight: 2, buffer: (length) => new ArrayBuffer(Math.max(length, 1 << 16)) };

/** A worker's logic, presenting on the null device, and what it said; its core, whose calls a test watches. */
export async function startWorker(ends: (() => unknown)[]) {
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

/**
 * The World drawn by a worker: `frames(n)` answers what the last of `n` frames said, and `sent` holds every frame's
 * uploads. `ends`: what the test calls when it is over.
 */
export async function drive(world: World, ends: (() => unknown)[]) {
  const page = (await PageFrame.start({ settings: world.settings, pixelGrid: () => GRID, world: () => world, sink, disposal: new Promise(() => {}), restarted: () => {}, gaveUp: () => {} }))!;
  ends.push(() => page.dispose());
  let n = 0;
  const sent: Upload[][] = [];
  const driven = {
    page,
    sent,
    worker: await startWorker(ends),
    /** One frame of the page's: null while it builds none. `clock`: the frame's clocks, where a test tells them (the game's, 60 frames a second, with no fade clock of its own otherwise). */
    async frame(clock?: { readonly time: number; readonly fade: number }): Promise<Framed | null> {
      n++;
      page.sync(world);
      const { packet, uploads } = page.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0], ...clock });
      if (!packet) return null;
      const list = [...(uploads?.uploads ?? [])];
      sent.push(list);
      const { said } = driven.worker, before = said.length;
      page.sent(n);
      await driven.worker.core.handle({ type: "frame", id: n, buffer: packet.buffer.slice(0), length: packet.length, width: GRID.width, height: GRID.height, uploads: list.length ? list : null, answers: null, spares: uploads?.spares ?? null });
      for (let k = 0; k < 4; k++) await tick();
      const framed = said.slice(before).filter((m): m is Framed => m.type === "framed").at(-1)!;
      page.answeredBuffers(framed.readbacks, framed.spares);
      page.framed(framed);
      return framed;
    },
    async frames(count: number): Promise<Framed> {
      let last: Framed | null = null;
      for (let i = 0; i < count; i++) last = (await driven.frame()) ?? last;
      expect([last!.status, last!.dropped, last!.hostRefusals]).toEqual([STATUS_OK, false, 0]);
      return last!;
    },
    /** Frames until `ready` answers true of the last one's answer, `most` at most: a wait for the thing itself. */
    async until(ready: (framed: Framed) => boolean, most = 200): Promise<Framed> {
      for (let i = 0; i < most; i++) {
        const last = await driven.frames(1);
        if (ready(last)) return last;
      }
      throw new Error(`what was waited for did not come in ${most} frames`);
    },
    /** The worker replaced by another, as after it died: the page hands everything over again. */
    async another(): Promise<void> {
      await driven.worker.core.handle({ type: "dispose" });
      driven.worker = await startWorker(ends);
      page.deviceReplaced();
    },
  };
  return driven;
}

export type Driven = Awaited<ReturnType<typeof drive>>;

/** The uploads of `kind` among those sent. */
export const kinds = <K extends Upload["kind"]>(sent: readonly Upload[][], kind: K): Extract<Upload, { kind: K }>[] => sent.flat().filter((u): u is Extract<Upload, { kind: K }> => u.kind === kind);
