// ADR 0786 §1.5: the streaming buffer pool: size classes, reuse after a worker round trip, counters, and no allocation
// once warm.
import { MessageChannel } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { BufferPool, MAX_CLASS_BYTES, MIN_CLASS_BYTES, sizeClassBytes } from "./bufferPool";
import { allocationsIn } from "../../tests/allocationProfile";

describe("the streaming buffer pool (ADR 0786 §1.5)", () => {
  it("rounds requests up to power-of-two classes from 4 KB, and refuses what no class holds", () => {
    expect(sizeClassBytes(0)).toBe(MIN_CLASS_BYTES);
    expect(sizeClassBytes(4096)).toBe(4096);
    expect(sizeClassBytes(4097)).toBe(8192);
    expect(sizeClassBytes(20_000)).toBe(32768);
    expect(sizeClassBytes(MAX_CLASS_BYTES)).toBe(MAX_CLASS_BYTES);
    expect(() => sizeClassBytes(MAX_CLASS_BYTES + 1)).toThrow(RangeError);
    expect(() => sizeClassBytes(-1)).toThrow(RangeError);
  });

  it("reuses a released buffer of the same class, counting hits and misses", () => {
    const pool = new BufferPool();
    const a = pool.acquire(5000);
    expect(a.byteLength).toBe(8192);
    expect(pool.stats).toMatchObject({ hits: 0, misses: 1, outstanding: 1, pooledBytes: 0 });
    pool.release(a);
    expect(pool.stats).toMatchObject({ outstanding: 0, pooledBytes: 8192 });
    expect(pool.acquire(8000)).toBe(a);
    expect(pool.acquire(8000)).not.toBe(a); // the class is empty again
    expect(pool.acquire(100)).not.toBe(a); // another class
    expect(pool.stats).toMatchObject({ hits: 1, misses: 3, outstanding: 3 });
  });

  it("takes back a buffer that went to a worker and came back transferred, and drops a detached one", async () => {
    const pool = new BufferPool();
    const sent = pool.acquire(10_000);
    new Uint8Array(sent)[0] = 42;
    const { port1, port2 } = new MessageChannel();
    const back = new Promise<ArrayBuffer>((resolve) => port1.on("message", (b: ArrayBuffer) => resolve(b)));
    port2.on("message", (b: ArrayBuffer) => port2.postMessage(b, [b])); // the "worker": sends it straight back
    port1.postMessage(sent, [sent]);
    expect(sent.byteLength).toBe(0); // detached while away
    const returned = await back;
    port1.close();
    port2.close();
    expect(new Uint8Array(returned)[0]).toBe(42);
    pool.release(returned);
    expect(pool.freeOf(10_000)).toBe(1);
    expect(pool.acquire(10_000)).toBe(returned);

    const lost = pool.acquire(4096);
    structuredClone(lost, { transfer: [lost] }); // detach it, as a buffer still in a worker is
    pool.release(lost);
    expect(pool.stats.dropped).toBe(1);
    expect(pool.freeOf(4096)).toBe(0);
  });

  it("keeps at most maxPooledBytes free, and refuses buffers that were never its", () => {
    const pool = new BufferPool(16384);
    const bufs = [pool.acquire(8192), pool.acquire(8192), pool.acquire(8192)];
    for (const b of bufs) pool.release(b);
    expect(pool.stats.pooledBytes).toBe(16384);
    expect(pool.stats.dropped).toBe(1);
    expect(() => pool.release(new ArrayBuffer(5000))).toThrow(/isn't one of the pool's sizes/);
    expect(pool.stats.outstanding).toBe(0);
  });

  it("serves a prewarmed level's first lap without a miss", () => {
    const pool = new BufferPool();
    pool.prewarm(25_000, 16);
    const held = Array.from({ length: 16 }, () => pool.acquire(25_000));
    expect(pool.stats.misses).toBe(0);
    for (const b of held) pool.release(b);
    expect(pool.stats.outstanding).toBe(0);
  });

  it("allocates nothing in a steady state of cells loading and unloading", async () => {
    const pool = new BufferPool();
    const held: ArrayBuffer[] = [];
    const sizes = [3000, 25_000, 60_000, 25_000, 9000, 140_000];
    const lap = () => {
      for (let i = 0; i < sizes.length; i++) held.push(pool.acquire(sizes[i]!));
      while (held.length) pool.release(held.pop()!);
    };
    for (let i = 0; i < 50; i++) lap(); // warm: the first lap misses, the rest reuse
    const missesWarm = pool.stats.misses;
    // V8's tiering (a deoptimisation and re-optimisation mid-run) now and then shows a few KB in one run; code that
    // allocates on every call shows in every run. So: the best of five runs samples nothing at all.
    const runs: number[] = [];
    for (let k = 0; k < 5; k++) {
      const sampled = await allocationsIn(/bufferPool\.ts/, () => {
        for (let i = 0; i < 1000; i++) lap();
      });
      runs.push(sampled.reduce((n, [, bytes]) => n + bytes, 0));
    }
    expect(pool.stats.misses).toBe(missesWarm);
    expect(Math.min(...runs)).toBe(0);
  });
});
