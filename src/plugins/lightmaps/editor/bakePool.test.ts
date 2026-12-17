// ADR 0790: the wasm bake on a pool of workers. Over message ports (what Workers and worker threads are), the pool bakes
// the texels and probes the wasm core bakes inline on one thread, whichever worker traces which tile; it reports progress
// per tile, stops when its signal aborts (rejecting with an AbortError) and bakes again after, and fails what it was
// running when a worker fails. The thread count follows the cores and the memory.
import { afterEach, describe, expect, it } from "vitest";
import { LIGHT_FLOATS, LightType, MATERIAL_FLOATS, loadLightbakeGlue, loadWasmBakeCore, type AtlasBakeSettings, type BakeScene } from "./bakeCore";
import { bakeThreads, pooledBakeCore, serveBakeTiles, type BakePort, type PoolWorker } from "./bakePool";

/** A 2 m quad on y = 0 facing +Y, UV2 over the whole atlas, a point light above it and a uniform sky. */
function litQuad(): BakeScene {
  const material = new Float32Array(MATERIAL_FLOATS);
  material.set([0.5, 0.5, 0.5, 1]);
  const light = new Float32Array(LIGHT_FLOATS);
  light[0] = LightType.point;
  light.set([3, 3, 3], 1);
  light.set([0, 1.5, 0], 4);
  return {
    positions: Float32Array.of(-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1),
    normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0),
    uv2: Float32Array.of(0, 0, 1, 0, 1, 1, 0, 1),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    triangles: Uint32Array.of(0, 0, 0, 0),
    materials: material,
    lights: light,
    environment: { width: 1, height: 1, data: Float32Array.of(0.2, 0.3, 0.4) },
  };
}

const ATLAS: AtlasBakeSettings = { atlas: 0, width: 16, height: 16, samples: 8, bounces: 1, directional: true, denoise: true, seed: 7 };

const channels: MessageChannel[] = [];
/** A worker on the far end of a message channel, serving the tile protocol. */
function channelWorker(): PoolWorker {
  const channel = new MessageChannel();
  channels.push(channel);
  serveBakeTiles(channel.port2 as unknown as BakePort, loadLightbakeGlue);
  channel.port1.start();
  channel.port2.start();
  const port = channel.port1 as unknown as BakePort;
  return {
    postMessage: (m, t) => port.postMessage(m, t),
    addEventListener: ((type: "message", l: (e: MessageEvent) => void) => port.addEventListener(type, l)) as PoolWorker["addEventListener"],
    terminate: () => channel.port1.close(),
  };
}

describe("the bake pool", () => {
  afterEach(() => {
    for (const c of channels.splice(0)) {
      c.port1.close();
      c.port2.close();
    }
  });

  it("bakes on three workers what the wasm core bakes inline on one thread, with progress", async () => {
    const pool = pooledBakeCore(channelWorker, () => 3);
    expect(pool.kind).toBe("wasm");
    const remote = await pool.loadScene(litQuad());
    expect(channels).toHaveLength(3);
    const progress: number[] = [];
    const r = await remote.bakeAtlas({ ...ATLAS, width: 96, height: 96 }, { onProgress: (p) => progress.push(p.done / p.total) });
    const probes = await remote.bakeProbes(new Float32Array(40 * 3).map((_, i) => (i % 3 === 1 ? 1 : i * 0.01)), { samples: 64, bounces: 1, seed: 3 });
    remote.dispose();

    const inline = await (await loadWasmBakeCore()).loadScene(litQuad());
    const expected = await inline.bakeAtlas({ ...ATLAS, width: 96, height: 96 });
    const expectedProbes = await inline.bakeProbes(new Float32Array(40 * 3).map((_, i) => (i % 3 === 1 ? 1 : i * 0.01)), { samples: 64, bounces: 1, seed: 3 });
    inline.dispose();

    expect(progress).toHaveLength(9); // 96² texels: 3 × 3 tiles of 32²
    expect(progress.at(-1)).toBe(1);
    expect([r.width, r.height, r.rays]).toEqual([expected.width, expected.height, expected.rays]);
    expect(Array.from(r.irradiance)).toEqual(Array.from(expected.irradiance));
    expect(Array.from(r.direction!)).toEqual(Array.from(expected.direction!));
    expect(Array.from(r.mask)).toEqual(Array.from(expected.mask));
    expect(Array.from(probes.values)).toEqual(Array.from(expectedProbes.values));
  });

  it("stops when the signal aborts, rejecting with an AbortError, and bakes again afterwards", async () => {
    const scene = await pooledBakeCore(channelWorker, () => 2).loadScene(litQuad());
    const controller = new AbortController();
    const big = { ...ATLAS, width: 256, height: 256, samples: 64, bounces: 3 };
    let ticks = 0;
    const baking = scene.bakeAtlas(big, { signal: controller.signal, onProgress: () => ++ticks === 1 && controller.abort() });
    await expect(baking).rejects.toMatchObject({ name: "AbortError" });
    expect(ticks).toBeLessThan(64);
    await expect(scene.bakeAtlas(ATLAS, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect((await scene.bakeAtlas(ATLAS)).width).toBe(16);
    scene.dispose();
  }, 60_000);

  it("fails what it was running when a worker fails, and stops the others", async () => {
    let failWorker: (event: Event) => void = () => {};
    let stopped = 0;
    const failing: PoolWorker = {
      postMessage: () => {}, // a worker that never answers
      addEventListener: ((type: string, listener: (event: Event) => void) => {
        if (type === "error") failWorker = listener;
      }) as PoolWorker["addEventListener"],
      terminate: () => void stopped++,
    };
    let started = 0;
    const loading = pooledBakeCore(() => (started++ === 0 ? failing : channelWorker()), () => 2).loadScene(litQuad());
    failWorker(Object.assign(new Event("error"), { message: "out of memory" }));
    await expect(loading).rejects.toThrow("A lightmap bake worker failed: out of memory");
    expect(stopped).toBe(1);
  });

  it("takes a worker a core, as many as a quarter of the memory holds, and at least one", () => {
    expect(bakeThreads(32, 10e6, null)).toBe(32);
    expect(bakeThreads(32, 10e6, 1.2e9)).toBe(10); // 300 MB / 30 MB a worker
    expect(bakeThreads(8, 1e9, 1e9)).toBe(1);
    expect(bakeThreads(0, 1, null)).toBe(1);
  });
});
