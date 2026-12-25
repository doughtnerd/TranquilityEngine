// ADR 0831: `Graphics.frameStats.coreSeamMs` is the CPU time on the page thread of the render core's seams in the frame
// (with `Graphics.renderCore.cascades` on, the core draws casters into Babylon's cascaded shadow map in one group call
// before Babylon's shadow task, `coreCascades.ts` and `coreDepthGroup.ts`, task C2), summed over the frame's hand-overs;
// 0 in a frame with no hand-over and with the switch off. A game renderer made by `BabylonRenderer.create`, its engine a NullEngine from the engine factory; the cascade
// feed is the one the renderer's frame graph calls (`CoreCascades`), between a host of the test's own that answers every
// seam Ok and that engine, which the test says shares its device with the core. The clock is the product's own
// (`performance.now`), stepped 1 ms a read so the times are exact.
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, Graphics, SceneManager } from "../../myco";
import { STATUS_OK } from "../render/core/abi";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { CoreCascades } from "../render/babylon/coreCascades";
import { bindSharedDevice } from "../render/babylon/sharedDevice";

const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});

describe("Graphics.frameStats.coreSeamMs (ADR 0831)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;
  let reads = 0;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Graphics.renderCore.cascades = false;
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
  });

  /** Steps the product's clock 1 ms a read from here on. */
  const stepClock = () => {
    reads = 0;
    vi.spyOn(performance, "now").mockImplementation(() => ++reads);
  };

  /**
   * The cascade feed on the renderer's engine, one cascade drawn whole (pass row 1). `frame(mover)` runs the feed's part
   * of a frame, then its one hand-over as the frame graph's group task runs it (task C2: `execute_group` in place of
   * the proof's two seams).
   */
  const feed = async () => {
    const babylon = engines[0]!;
    bindSharedDevice(babylon, { state: "ready", grant: null, generation: 1, failures: 0, provide: async () => Promise.reject(new Error("unused")), attachCore: async () => STATUS_OK, onStateChange: () => () => {}, addRestoreStep: () => () => {}, onFailure: () => () => {}, dispose() {} });
    const map = { depthStencilTexture: { _hardwareTexture: { underlyingResource: { format: "depth32float" } } } };
    const identity = Matrix.Identity(), projection = { m: [1] }, light = { getDepthMinZ: () => 0, getDepthMaxZ: () => 100 };
    const generator = { bias: 0, depthClamp: false, filter: 0, _cachedDirection: { x: 0, y: -1, z: 0 }, getShadowMap: () => map, getCascadeTransformMatrix: () => identity, getCascadeProjectionMatrix: () => projection, getLight: () => light };
    const decisions = ["all"];
    const frame = { generator, cache: { decide: () => decisions, coreDrew() {}, redraw() {}, coreMovers: [] as number[] }, decisions, size: null, view: null, clustered: false };
    const meshRows = { drawables: 4, fading: 0, batchCount: 1, settled: true, textureCount: 0, textureVersion: 0, geometryVersion: 0, geometryRows: () => [], alphaTexture: () => null, batchKey: () => null };
    const target = { frame: frame as never, request: { drawn: true, mapSize: 1024, normalBias: 0, kernel: "low" } as never, camera: {} as never };
    const cascades = new CoreCascades({ engine: babylon as never, batches: () => ({ claimCascades: () => 0 }) as never, meshRows: () => meshRows as never, viewRows: () => ({ castersPass: 0 }) as never, cascades: () => target });
    const table = new Proxy({} as Record<string, Float64Array>, { get: (o, k: string) => (o[k] ??= new Float64Array(64)) });
    let ranges = { count: 0, columns: { pass: [0], batch: [0], first: [0], count: [0] } };
    const host = {
      sent: { ranges: 4096, instances: 4096 },
      memory: { log: () => new Uint32Array(1), logRows: 16 }, // no material row written
      textureSlot: () => 1, // the cascade map's import slot
      table: () => table,
      importSeamTexture: () => STATUS_OK,
      executeGroup: () => ({ status: STATUS_OK, done: Uint32Array.of(1), ms: 0 }), // the one row done
      batchRanges: () => ranges,
      instanceStreams: () => ({ columns: { instWorld: new Float32Array(16) } }),
    };
    const run = (mover: boolean) => {
      const list = mover ? [{ pass: 1, count: 3 }, { pass: 2, count: 1 }] : [{ pass: 1, count: 3 }];
      ranges = { count: list.length, columns: { pass: list.map((r) => r.pass), batch: list.map(() => 0), first: list.map(() => 0), count: list.map((r) => r.count) } };
      cascades.prepare(host as never, { cascades: 0, passes: 0, instances: 0, ranges: 0 } as never, { cascadeCount: 0, passCount: 1 } as never);
      cascades.write(host as never);
      cascades.apply(host as never, { refused: false, rangeCount: list.length, instanceCount: 0 } as never);
      const drew = cascades.before(generator);
      cascades.after();
      return drew;
    };
    run(false); // the device is asked for
    await Promise.resolve();
    await Promise.resolve();
    return Object.assign(run, { meshRows });
  };

  it("is 0 with the switch off", () => {
    stepClock();
    renderer.render(World.require());
    expect(Graphics.frameStats.coreSeamMs).toBe(0);
  });

  it("is 0 in a frame with no seam: the core's seams decided against, the frame Babylon's", async () => {
    Graphics.renderCore.cascades = true;
    const run = await feed();
    run.meshRows.settled = false; // a renderer's change pending: the fallback rule leaves the frame to Babylon
    stepClock();
    expect(run(true)).toBe(false);
    renderer.render(World.require());
    expect(Graphics.frameStats.coreSeamMs).toBe(0);
  });

  it("times the hand-over that ran, from its decision to the frame handed back, one a frame", async () => {
    Graphics.renderCore.cascades = true;
    const run = await feed();
    stepClock();
    expect(run(false)).toBe(true);
    renderer.render(World.require());
    expect(Graphics.frameStats.coreSeamMs).toBe(1);
    expect(run(true)).toBe(true); // a mover: still one hand-over (the group draws it)
    renderer.render(World.require());
    expect(Graphics.frameStats.coreSeamMs).toBe(1);
    renderer.render(World.require()); // one frame's time, not a running total
    expect(Graphics.frameStats.coreSeamMs).toBe(0);
  });
});
