// ADR 0695: the browser editor's bake runs in a worker. Over a message port (what a Worker is), the page's core bakes the
// same texels and probes as the wasm core inline, reports progress per tile, stops when its signal aborts (rejecting
// with an AbortError), and fails what it was running when the worker fails.
import { afterEach, describe, expect, it } from "vitest";
import { LIGHT_FLOATS, LightType, MATERIAL_FLOATS, loadWasmBakeCore, type AtlasBakeSettings, type BakeScene } from "./bakeCore";
import { bakeCoreOver, serveBakeCore, type BakePort } from "./bakeWorkerCore";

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
/** The page's core and the worker's end, joined by a message channel. */
function overChannel() {
  const channel = new MessageChannel();
  channels.push(channel);
  serveBakeCore(channel.port2 as unknown as BakePort, loadWasmBakeCore);
  const core = bakeCoreOver(channel.port1 as unknown as BakePort);
  channel.port1.start();
  channel.port2.start();
  return { core, channel };
}

describe("the bake worker protocol", () => {
  afterEach(() => {
    for (const c of channels.splice(0)) {
      c.port1.close();
      c.port2.close();
    }
  });

  it("bakes over a message port what the wasm core bakes inline, with progress", async () => {
    const { core } = overChannel();
    expect(core.kind).toBe("wasm");
    const remote = await core.loadScene(litQuad());
    const progress: number[] = [];
    const r = await remote.bakeAtlas(ATLAS, { onProgress: (p) => progress.push(p.done / p.total) });
    const probes = await remote.bakeProbes(Float32Array.of(0, 1, 0), { samples: 64, bounces: 1, seed: 3 });
    remote.dispose();

    const inline = await (await loadWasmBakeCore()).loadScene(litQuad());
    const expected = await inline.bakeAtlas(ATLAS);
    const expectedProbes = await inline.bakeProbes(Float32Array.of(0, 1, 0), { samples: 64, bounces: 1, seed: 3 });
    inline.dispose();

    expect(progress.length).toBeGreaterThan(0);
    expect(progress.at(-1)).toBe(1);
    expect([r.width, r.height, r.rays]).toEqual([expected.width, expected.height, expected.rays]);
    expect(Array.from(r.irradiance)).toEqual(Array.from(expected.irradiance));
    expect(Array.from(r.direction!)).toEqual(Array.from(expected.direction!));
    expect(Array.from(r.mask)).toEqual(Array.from(expected.mask));
    expect(Array.from(probes.values)).toEqual(Array.from(expectedProbes.values));
  });

  it("stops when the signal aborts, rejecting with an AbortError, and bakes again afterwards", async () => {
    const { core } = overChannel();
    const scene = await core.loadScene(litQuad());
    const controller = new AbortController();
    const big = { ...ATLAS, width: 256, height: 256, samples: 64, bounces: 3 };
    let ticks = 0;
    const baking = scene.bakeAtlas(big, { signal: controller.signal, onProgress: () => ++ticks === 1 && controller.abort() });
    await expect(baking).rejects.toMatchObject({ name: "AbortError" });
    expect(ticks).toBeLessThan(64);
    // An already aborted signal never reaches the worker.
    await expect(scene.bakeAtlas(ATLAS, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    // The scene is still loaded.
    expect((await scene.bakeAtlas(ATLAS)).width).toBe(16);
    scene.dispose();
  }, 60_000);

  it("fails what it was running when the worker fails", async () => {
    let failWorker: (event: Event) => void = () => {};
    const port: BakePort = {
      postMessage: () => {}, // a worker that never answers
      addEventListener: (type: string, listener: (event: never) => void) => {
        if (type === "error") failWorker = listener as (event: Event) => void;
      },
    };
    const loading = bakeCoreOver(port).loadScene(litQuad());
    failWorker(Object.assign(new Event("error"), { message: "out of memory" }));
    await expect(loading).rejects.toThrow("The lightmap bake's worker failed: out of memory");
  });
});
