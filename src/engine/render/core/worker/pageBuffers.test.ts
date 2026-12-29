// Task W12a: the host's buffers when the core runs in a worker. A kind's host code asks the port `coreBuffers` hands
// for the page half's host (`pageBuffers.ts`): the calls go with the frame's uploads, the worker's own logic
// (`WorkerCore`, over the null-device build) makes, writes and reads back its core's buffers (`workerBuffers.ts`), and
// the readbacks come back to the port's drain; the bytes of each write and each readback go back to the side that
// made them, for the next. Driven here as the surface drives it, in one thread (`WorkerSurface.ts`: a frame's packet
// and uploads posted, the `framed` answer's readbacks and spares handed to the page half), so a steady frame can be
// sampled on both sides at once.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { STATUS_BAD_ARGUMENT, STATUS_MEMORY_REFUSED, STATUS_OK } from "../abi";
import { coreBuffers, provideBuffers } from "../coreBuffers";
import { CoreHost } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import { BUFFER_USAGE, HostBuffers } from "../HostBuffers";
import type { WorkerClock } from "./pacing";
import { PacketFeed, type PacketSink } from "./packetFeed";
import { PageBuffers } from "./pageBuffers";
import { PageMeshes } from "./pageMeshes";
import { PageTextures } from "./pageTextures";
import { PageUploads } from "./pageUploads";
import { WORKER_PROTOCOL, type FromWorker } from "./protocol";
import { WorkerCore } from "./WorkerCore";

const RW = BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST;
/** A usage the core gives no buffer of a host's: one is refused for good, whatever the device has room for. */
const MAP_READ = 1;

/**
 * A worker clock whose animation frames run when the test says, with no GPU to wait for (the null device). It allocates
 * nothing in a steady frame itself: V8 counts what an inlined callee allocates as its caller's, so an array emptied
 * and pushed to again here (a new backing store a frame) read as an allocation of the pacer's.
 */
class StepClock implements WorkerClock {
  t = 0;
  private waiting: ((() => void) | null)[] = new Array<(() => void) | null>(8).fill(null);
  private running: ((() => void) | null)[] = new Array<(() => void) | null>(8).fill(null);
  private count = 0;
  now(): number {
    return this.t;
  }
  nextFrame(run: () => void): void {
    if (this.count === this.waiting.length) throw new Error("StepClock: more callbacks wait for a frame than it has room for");
    this.waiting[this.count++] = run;
  }
  workDone(): Promise<void> | null {
    return null;
  }
  /** The worker's animation frame: what waits for it runs now (what asks during it waits for the next). */
  vsync(): void {
    this.t += 16;
    const run = this.waiting, n = this.count;
    this.waiting = this.running;
    this.running = run;
    this.count = 0;
    for (let i = 0; i < n; i++) {
      const f = run[i]!;
      run[i] = null;
      f();
    }
  }
}

const hosts: CoreHost[] = [];
const workers: WorkerCore[] = [];
const afterChecks: (() => void)[] = [];
afterEach(async () => {
  for (const check of afterChecks.splice(0)) check();
  for (const w of workers.splice(0)) await w.handle({ type: "dispose" });
  for (const h of hosts.splice(0)) h.dispose();
});

/**
 * A page half (the page-side module, its packet feed, its uploads and its buffers' port, as `pageFrame.ts` makes them)
 * and a worker. `frame(use)` runs one page frame, `use` being the kind's host code with the port, then the worker's
 * frame; the answer's readbacks and spares go to the page half as the surface hands them.
 */
async function pageAndWorker() {
  const arena: CoreFeed = { part: null, prepare: (_host, c) => void (c.arenaBytes = 1 << 20), write: () => undefined, apply: () => undefined, detach: () => undefined };
  // two packet buffers in turn, and the answers' buffer handed back, as the surface pools them
  const pool = [new ArrayBuffer(1 << 16), new ArrayBuffer(1 << 16)];
  let nextPacket = 0;
  const sink: PacketSink = {
    sending: () => true,
    mostInFlight: 2,
    buffer: (length) => {
      const at = nextPacket++ & 1;
      if (pool[at]!.byteLength < length) pool[at] = new ArrayBuffer(length * 2);
      return pool[at]!;
    },
  };
  const packets = new PacketFeed(sink);
  const page = await CoreHost.create([arena, packets], { device: "page", packets: true });
  hosts.push(page);
  const uploads = new PageUploads(new PageMeshes(), new PageTextures());
  const port = new PageBuffers(page, uploads);
  provideBuffers(page, port);
  const clock = new StepClock();
  let answers: ArrayBuffer | null = null;
  let answered = 0, failed = 0;
  let refused: readonly number[] | null = null, never: readonly number[] | null = null;
  /** The usage every buffer reaches the worker with (0: its own), for one its device can make of none. */
  const wire = { usage: 0 };
  // allocates nothing itself (V8 counts what an inlined callee allocates as its caller's): no `expect` in here
  const core = new WorkerCore((m: FromWorker) => {
    if (m.type !== "framed") return;
    answered++;
    if (m.status !== STATUS_OK) failed++;
    answers = m.answers?.buffer ?? null;
    if (m.spares) port.handedBack(m.spares);
    if (m.readbacks) port.received(m.readbacks);
    port.refused(m.refusedBuffers, m.impossibleBuffers);
    refused = m.refusedBuffers;
    never = m.impossibleBuffers;
  }, clock);
  workers.push(core);
  await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
  await core.handle({ type: "canvas", canvas: null, width: 64, height: 64 });
  const clockOf = { frame: 0, dt: 1 / 60, time: 0, origin: [0, 0, 0] as [number, number, number] };
  const frame = (use: () => void): void => {
    const n = ++clockOf.frame;
    clockOf.time = n / 60;
    use();
    const summary = page.frame(clockOf);
    const packet = packets.collect(page, summary)!;
    const taken = uploads.take();
    if (wire.usage !== 0 && taken?.uploads) for (const u of taken.uploads) if (u.kind === "buffer") (u as { usage: number }).usage = wire.usage;
    void core.handle({ type: "frame", id: n, buffer: packet.buffer, length: packet.length, width: 64, height: 64, uploads: taken?.uploads ?? null, answers, spares: taken?.spares ?? null });
    answers = null;
    clock.vsync();
  };
  afterChecks.push(() => expect(failed, "frames the worker's core did not draw").toBe(0));
  return { page, frame, uploads, answeredCount: () => answered, refused: () => [...(refused ?? [])], never: () => [...(never ?? [])], wire };
}

describe("a mesh's geometry freed on the page (W12a)", () => {
  it("goes as a meshFree with the next frame, in place of its bytes when they had not gone yet", () => {
    const uploads = new PageUploads(new PageMeshes(), new PageTextures());
    uploads.meshCommitted(5, 3, 32, 12, new ArrayBuffer(44));
    uploads.meshCommitted(6, 3, 32, 12, new ArrayBuffer(44));
    uploads.meshFreed(5); // committed and freed in one frame: its bytes never cross
    expect(uploads.take()!.uploads!.map((u) => [u.kind, "mesh" in u ? u.mesh : -1])).toEqual([
      ["mesh", 6],
      ["meshFree", 5],
    ]);
    uploads.meshFreed(6);
    expect(uploads.take()!.uploads!.map((u) => [u.kind, "mesh" in u ? u.mesh : -1])).toEqual([["meshFree", 6]]);
    expect(uploads.take()).toBeNull();
  });

  it("the worker frees it where its core can (`mesh_free`, task D24's) and goes on where it cannot", async () => {
    const { frame, uploads, answeredCount } = await pageAndWorker();
    // the null build of today has no `mesh_free`: the frame with it is drawn as any other
    frame(() => uploads.meshFreed(77));
    frame(() => undefined);
    expect(answeredCount()).toBe(2);
  });
});

describe("the host's buffers through the worker (W12a)", { timeout: 120_000 }, () => {
  it("the port coreBuffers hands for a page half's host is the worker's; for any other host, the host's own", async () => {
    const { page } = await pageAndWorker();
    expect(coreBuffers(page)).toBeInstanceOf(PageBuffers);
    provideBuffers(page, null);
    expect(coreBuffers(page)).toBeInstanceOf(HostBuffers);
    expect(coreBuffers(page)).toBe(coreBuffers(page)); // one a host
  });

  it("refuses at the call what the worker's core would refuse, as the core answers it on the page", async () => {
    // the same calls against a core of the null build's own (`HostBuffers` on its host), then through the port
    const asks = (b: { alloc(bytes: number, usage: number): number; write(buffer: number, offset: number, data: Uint8Array): number; free(buffer: number): number; request(buffer: number, offset: number, bytes: number, channel: number): number }) => {
      const said: number[] = [];
      const ok = (n: number) => (n !== 0 ? 1 : 0);
      said.push(ok(b.alloc(0, RW)), ok(b.alloc(6, RW)), ok(b.alloc(16, 0)), ok(b.alloc(16, 0x1)), ok(b.alloc((64 << 20) + 4, RW)));
      const rw = b.alloc(16, RW), readOnly = b.alloc(16, BUFFER_USAGE.COPY_SRC), writeOnly = b.alloc(16, BUFFER_USAGE.COPY_DST);
      said.push(ok(rw), ok(readOnly), ok(writeOnly));
      const four = new Uint8Array(4);
      said.push(b.write(rw, 0, four), b.write(rw, 2, four), b.write(rw, 16, four), b.write(rw, 0, new Uint8Array(3)), b.write(readOnly, 0, four), b.write(0x777, 0, four));
      said.push(b.request(rw, 0, 16, 1), b.request(rw, 4, 8, 2), b.request(rw, 2, 4, 3), b.request(rw, 0, 20, 4), b.request(writeOnly, 0, 4, 5), b.request(rw, 0, 4, 0x8000_0000), b.request(0x777, 0, 4, 6));
      said.push(b.free(rw), b.free(rw), b.write(rw, 0, four), b.request(rw, 0, 4, 7));
      // 64 live at most
      const many: number[] = [readOnly, writeOnly];
      for (let i = 0; i < 70; i++) many.push(b.alloc(4, RW));
      said.push(many.filter((h) => h !== 0).length);
      return said;
    };
    const own = await CoreHost.create([], { device: "null", wholeFrame: true });
    let core: number[];
    try {
      expect(own.attachNullDevice()).toBe(STATUS_OK);
      core = asks(new HostBuffers(own));
    } finally {
      own.dispose();
    }
    const { page } = await pageAndWorker();
    expect(asks(coreBuffers(page))).toEqual(core);
    expect(core.filter((s) => s === STATUS_BAD_ARGUMENT).length).toBeGreaterThan(8); // the refusals were asked
  });

  it("writes cross with their frame and each frame's readback comes back to the drain, holding that frame's bytes", async () => {
    const { page, frame } = await pageAndWorker();
    const buffers = coreBuffers(page);
    const handle = buffers.alloc(64, RW);
    expect(handle).not.toBe(0);
    const data = new Uint8Array(64);
    const seen: number[][] = [];
    const read = (channel: number, at: number, heap: Uint8Array, from: number, length: number) => {
      const bytes = heap.subarray(from, from + length);
      seen.push([channel, at, length, bytes.every((b) => b === (channel & 0xff)) ? 1 : 0]);
    };
    for (let n = 1; n <= 12; n++) {
      frame(() => {
        data.fill(n & 0xff);
        expect(buffers.write(handle, 0, data)).toBe(STATUS_OK);
        expect(buffers.request(handle, 16, 32, n)).toBe(STATUS_OK);
        buffers.drain(read);
      });
    }
    // asked with frame n, answered by the worker's core two frames on, drained by the page the frame after: once each,
    // in order, of 32 bytes, each holding what frame n wrote
    expect(seen.length).toBeGreaterThanOrEqual(8);
    seen.forEach(([channel, at, length, same], i) => {
      expect(channel).toBe(i + 1);
      expect(at).toBe(channel);
      expect(length).toBe(32);
      expect(same, `readback ${channel}`).toBe(1);
    });
  });

  it("a freed buffer's number is dead on both sides: writes and readbacks of it refused, and the others go on", async () => {
    const { page, frame } = await pageAndWorker();
    const buffers = coreBuffers(page);
    const a = buffers.alloc(16, RW), b = buffers.alloc(16, RW);
    const seen: number[] = [];
    frame(() => {
      buffers.write(a, 0, Uint8Array.of(1, 1, 1, 1));
      buffers.write(b, 0, Uint8Array.of(2, 2, 2, 2));
      expect(buffers.free(a)).toBe(STATUS_OK);
      expect(buffers.write(a, 0, Uint8Array.of(3, 3, 3, 3))).toBe(STATUS_BAD_ARGUMENT);
      expect(buffers.request(a, 0, 4, 1)).toBe(STATUS_BAD_ARGUMENT);
      expect(buffers.request(b, 0, 4, 2)).toBe(STATUS_OK);
    });
    for (let n = 0; n < 4; n++) frame(() => void buffers.drain((channel, _f, heap, at) => void seen.push(channel, heap[at]!)));
    expect(seen).toEqual([2, 2]);
  });

  it("what was asked of a buffer and had not gone when the worker's device was replaced never goes (FX25)", async () => {
    const { page, uploads } = await pageAndWorker();
    const buffers = coreBuffers(page) as PageBuffers;
    const old = buffers.alloc(16, RW);
    buffers.write(old, 0, new Uint8Array(4));
    buffers.request(old, 0, 4, 1);
    page.deviceReplacedElsewhere();
    buffers.follow();
    expect(uploads.take()).toBeNull();
    const next = buffers.alloc(16, RW);
    expect(uploads.take()!.uploads!.map((u) => [u.kind, "buffer" in u ? u.buffer : -1])).toEqual([["buffer", next]]);
  });

  describe("a buffer the worker's core has no room for (FX28, Q23)", () => {
    /** What the worker's core refuses meanwhile: a buffer made, or the bytes of a write. */
    let refusing: "alloc" | "write" | null = null;
    let warn: MockInstance<typeof console.warn>;
    beforeEach(() => {
      refusing = null;
      warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const alloc = HostBuffers.prototype.alloc, write = HostBuffers.prototype.write;
      vi.spyOn(HostBuffers.prototype, "alloc").mockImplementation(function (this: HostBuffers, bytes, usage) {
        return refusing === "alloc" ? 0 : alloc.call(this, bytes, usage);
      });
      vi.spyOn(HostBuffers.prototype, "write").mockImplementation(function (this: HostBuffers, buffer, offset, data) {
        return refusing === "write" ? STATUS_MEMORY_REFUSED : write.call(this, buffer, offset, data);
      });
    });
    afterEach(() => void vi.restoreAllMocks());

    it.each(["alloc", "write"] as const)("its %s refused: named to the page, said once, and holding every write of it, in order, once there is room", async (what) => {
      const { page, frame, refused } = await pageAndWorker();
      const buffers = coreBuffers(page);
      refusing = what;
      const handle = buffers.alloc(8, RW);
      frame(() => void buffers.write(handle, 0, Uint8Array.of(1, 1, 1, 1, 1, 1, 1, 1)));
      expect(refused()).toEqual([handle]);
      frame(() => void buffers.write(handle, 4, Uint8Array.of(2, 2, 2, 2)));
      frame(() => void buffers.write(handle, 4, Uint8Array.of(3, 3, 3, 3)));
      expect(refused()).toEqual([handle]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(/no room in its worker for a buffer of 1 KiB/);
      refusing = null;
      frame(() => void buffers.request(handle, 0, 8, 1)); // nothing written anew: the worker kept what it was handed
      expect(refused()).toEqual([]);
      const seen: number[][] = [];
      for (let n = 0; n < 4; n++) frame(() => void buffers.drain((_c, _f, heap, at, length) => void seen.push([...heap.subarray(at, at + length)])));
      expect(seen).toEqual([[1, 1, 1, 1, 3, 3, 3, 3]]);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("freed before there was room, it is let go of and never made", async () => {
      const { page, frame, refused } = await pageAndWorker();
      const buffers = coreBuffers(page);
      refusing = "alloc";
      const handle = buffers.alloc(16, RW);
      frame(() => undefined);
      expect(refused()).toEqual([handle]);
      refusing = null;
      const alloc = vi.mocked(HostBuffers.prototype.alloc);
      alloc.mockClear();
      frame(() => void buffers.free(handle));
      frame(() => undefined);
      expect(refused()).toEqual([]);
      expect(alloc).not.toHaveBeenCalled();
    });

    it("written each frame, it allocates nothing in a steady one while it is refused", async () => {
      const { page, frame, refused } = await pageAndWorker();
      vi.restoreAllMocks(); // (a spy records its calls)
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const buffers = coreBuffers(page);
      const alloc = HostBuffers.prototype.alloc;
      HostBuffers.prototype.alloc = () => 0;
      afterChecks.push(() => void (HostBuffers.prototype.alloc = alloc));
      const handle = buffers.alloc(256, RW), data = new Uint8Array(256);
      const use = (): void => void buffers.write(handle, 0, data);
      const one = (): void => frame(use);
      for (let i = 0; i < 400; i++) one();
      expect(await steadyAllocations(/render\/core\/worker\/(pageBuffers|pageUploads|reuse|workerBuffers|WorkerCore|workerAssets)\.ts/, one, { frames: 200, tries: 40 })).toEqual([]);
      expect(refused()).toEqual([handle]);
    }, 120_000);
  });

  describe("a buffer the worker's device can never make (FX29, Q38)", () => {
    it("is not tried again, keeps no byte of its writes, is said once as it is, and is let go of when freed", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const alloc = vi.spyOn(HostBuffers.prototype, "alloc");
      try {
        const { page, frame, refused, never, wire } = await pageAndWorker();
        const buffers = coreBuffers(page), data = new Uint8Array(256);
        const spares = vi.spyOn(buffers as PageBuffers, "handedBack");
        let handle = 0;
        frame(() => {
          handle = buffers.alloc(256, RW);
          buffers.write(handle, 0, data);
          wire.usage = MAP_READ;
        });
        expect([refused(), never()]).toEqual([[], [handle]]);
        for (let n = 0; n < 5; n++) frame(() => void buffers.write(handle, 0, data));
        expect(alloc.mock.calls.length, "asked once").toBe(1);
        // each write's bytes come back with their frame: none is kept there
        expect(spares.mock.calls.map(([list]) => list.map((b) => b.byteLength))).toEqual(Array.from({ length: 6 }, () => [256]));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]![0]).toMatch(/can never make a buffer of 1 KiB/);
        frame(() => void buffers.free(handle));
        expect(never()).toEqual([]);
        wire.usage = 0;
        const next = buffers.alloc(256, RW);
        frame(() => undefined);
        expect([refused(), never(), alloc.mock.results.at(-1)!.value !== 0, next !== handle]).toEqual([[], [], true, true]);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("written each frame, it allocates nothing in a steady one", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { page, frame, never, wire } = await pageAndWorker();
        const buffers = coreBuffers(page);
        const handle = buffers.alloc(256, RW), data = new Uint8Array(256);
        wire.usage = MAP_READ;
        const use = (): void => void buffers.write(handle, 0, data);
        const one = (): void => frame(use);
        for (let i = 0; i < 400; i++) one();
        expect(await steadyAllocations(/render\/core\/worker\/(pageBuffers|pageUploads|reuse|workerBuffers|WorkerCore|workerAssets)\.ts/, one, { frames: 200, tries: 40 })).toEqual([]);
        expect(never()).toEqual([handle]);
      } finally {
        warn.mockRestore();
      }
    }, 120_000);
  });

  it("a steady frame that writes a buffer and reads it back allocates nothing on either side", async () => {
    const { page, frame, answeredCount } = await pageAndWorker();
    const buffers = coreBuffers(page);
    const handle = buffers.alloc(256, RW);
    const data = new Uint8Array(256);
    let n = 0, drained = 0;
    const read = (): void => void drained++;
    const use = (): void => {
      data[0] = ++n & 0xff;
      buffers.write(handle, 0, data);
      buffers.request(handle, 0, 256, n & 0xffff);
      buffers.drain(read);
    };
    const one = (): void => frame(use);
    for (let i = 0; i < 400; i++) one(); // warm: pools filled, code optimised
    const before = answeredCount();
    const allocated = await steadyAllocations(/render\/core\/worker\/(pageBuffers|pageUploads|reuse|pacing|workerBuffers|WorkerCore|workerAssets)\.ts/, one, { frames: 200, tries: 40 });
    expect(allocated).toEqual([]);
    expect(answeredCount() - before).toBeGreaterThanOrEqual(200);
    expect(drained).toBeGreaterThan(400); // the readbacks went on coming back the whole time
  }, 120_000);
});
