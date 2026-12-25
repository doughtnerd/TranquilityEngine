// Task P7b (rulings R48, R49): the render core's cascade feed on a real host, in an engine that shares no GPU device
// with the core (Babylon's NullEngine, as any engine made while the switch was off): no cascade rows, and every seam
// leaves the frame to Babylon's task, which draws every caster.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Graphics } from "../../index";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import {
  BATCH,
  BATCH_FLAGS,
  CASCADE_VIEW,
  GROUP_DEPTH,
  MATERIAL,
  PASS,
  PASS_KIND_CACHE_RESTORE,
  PASS_KIND_CACHE_SAVE,
  PASS_KIND_CASCADE,
  PASS_WHICH_ALL,
  PASS_WHICH_MOVING,
  PASS_WHICH_STILL,
  STATUS_DEVICE,
  STATUS_NOT_READY,
  STATUS_OK,
  STATUS_PARTIAL,
} from "../core/abi";
import { allocationsIn } from "../../tests/allocationProfile";
import { CoreHost } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import type { DeviceFailure } from "../core/gpu/DeviceOwner";
import { ImportSlots } from "../core/ImportSlots";
import { CoreCascades } from "./coreCascades";
import { coreCascadeSeamsOf, coreFeedsOf, offerCascadeFeed, offerCoreFeed } from "./coreFeeds";
import { drawKey, MeshBatches, type DrawKey } from "./meshBatches";
import { bindSharedDevice } from "./sharedDevice";

describe("the render core's cascades without a shared device (task P7b)", () => {
  let engine: NullEngine, scene: Scene, batches: MeshBatches, host: CoreHost | null;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    batches = new MeshBatches(scene);
    host = null;
  });
  afterEach(() => {
    host?.dispose();
    Graphics.renderCore.cascades = false;
    batches.dispose();
    scene.dispose();
    engine.dispose();
  });

  it("writes no cascade view or pass, says why once, and leaves every seam to Babylon", async () => {
    Graphics.renderCore.cascades = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const asked = vi.fn(() => null);
    const drop = offerCascadeFeed(scene, { engine: engine as never, batches: () => batches, meshRows: () => null, viewRows: () => null, cascades: asked });
    // A feed of the test's own, after it: what the frame's settings say once every feed before it has prepared.
    const seen: number[] = [];
    offerCoreFeed(scene, { part: null, prepare: (_h, _c, s) => void seen.push(s.cascadeCount, s.passCount), write() {}, apply() {}, detach() {} } satisfies CoreFeed);
    host = await CoreHost.create(coreFeedsOf(scene));
    const clock = { frame: 0, dt: 1 / 60, time: 0, origin: [0, 0, 0] };
    const seams = coreCascadeSeamsOf(scene)!;
    expect(seams).not.toBeNull();
    for (let f = 0; f < 3; f++) {
      clock.frame = f;
      host.frame(clock);
      expect(seams.before({})).toBe(false); // Babylon clears and draws every caster
      seams.after();
      engine.endFrame();
    }
    expect(seen).toEqual([0, 0, 0, 0, 0, 0]);
    expect(asked).not.toHaveBeenCalled(); // nothing of the frame is done ahead for a core that can't draw it
    expect(warn.mock.calls.filter(([m]) => String(m).includes("does not share its GPU device"))).toHaveLength(1);
    expect(batches.claimCascades(null)).toBe(0);
    drop();
    expect(coreCascadeSeamsOf(scene)).toBeNull();
    warn.mockRestore();
  });

  it("is not loaded, and draws nothing, until a host asks for it", () => {
    const drop = offerCascadeFeed(scene, { engine: engine as never, batches: () => batches, meshRows: () => null, viewRows: () => null, cascades: () => null });
    expect(coreCascadeSeamsOf(scene)).toBeNull(); // the frame graph's seams find nothing: Babylon's task alone
    drop();
  });
});

describe("the render core's depth group in an engine that shares its device (tasks P7d, C2)", () => {
  /**
   * The feed between a host and an engine of the test's own: the host lists what the test says (its pass ranges), and
   * answers the group call as the core does (`passes/cascades.rs`): chains by target layer, a chain left by any bit of
   * it, one holding a cache copy (kinds 5 and 6, task C17's) refused whole; the engine counts its flushes. One cascade
   * drawn whole (`all`) unless a test says otherwise. Returns a frame's run: what it flushed and the group calls made.
   */
  const rig = async (
    thin: { key: DrawKey; row: number; listed: () => number } | null = null,
    written: readonly ("all" | "still" | "nothing")[] = ["all"],
    alpha: { count: number; texture: (id: number) => unknown } = { count: 2, texture: () => null },
  ) => {
    // Everything the feed calls each frame answers with objects made once: a steady frame's allocations are the feed's.
    const engine = { frameId: 0, useReverseDepthBuffer: false, flushes: 0, flushFramebuffer: () => void engine.flushes++, onDisposeObservable: { addOnce() {} } };
    // The device's owner, as far as the feed uses it; `fail` is the owner telling of a failure on the device (task C2).
    const failureListeners = new Set<(failure: DeviceFailure) => void>();
    const device = {
      state: "ready" as const,
      grant: null,
      generation: 1,
      failures: 0,
      provide: async () => Promise.reject(new Error("unused")),
      attachCore: async () => STATUS_OK,
      onStateChange: () => () => {},
      addRestoreStep: () => () => {},
      onFailure: (listener: (failure: DeviceFailure) => void) => (failureListeners.add(listener), () => void failureListeners.delete(listener)),
      dispose() {},
      fail: (kind: DeviceFailure["kind"]) => {
        device.failures++;
        for (const listener of [...failureListeners]) listener({ kind, generation: 1, message: "" });
      },
    };
    bindSharedDevice(engine, device);
    const map = { depthStencilTexture: { _hardwareTexture: { underlyingResource: { format: "depth32float" } } } };
    const identity = Matrix.Identity(), projection = { m: [1] }, light = { getDepthMinZ: () => 0, getDepthMaxZ: () => 100 };
    const generator = {
      bias: 0,
      depthClamp: false,
      filter: 0,
      _cachedDirection: { x: 0, y: -1, z: 0 },
      getShadowMap: () => map,
      getCascadeTransformMatrix: () => identity,
      getCascadeProjectionMatrix: () => projection,
      getLight: () => light,
    };
    // A second cascaded light's generator: its task has the same seams around it (`shadowPasses.ts`).
    const other = { ...generator };
    // What the cache decides: as the rows are written, and again as the seam asks (a change heard late in the frame).
    // The decisions the rows are written for, each frame (a test may change them), and what the cache decides then.
    const layers = [...written];
    let decisions = [...layers];
    const cache = { decide: () => decisions, coreDrew: vi.fn(), redraw: vi.fn(), coreMovers: [] as number[] };
    const frame = {
      generator,
      cache,
      get decisions() {
        return decisions;
      },
      size: null,
      view: null,
      clustered: false,
    };
    // The scene's thin batches: one (`thin`) that casts, as `MeshBatches.claimCascades` asks of it, or none.
    const text = thin ? drawKey(thin.key) : "";
    const batches = { claimCascades: vi.fn((claim: ((key: string, listed: number, draw: DrawKey) => boolean) | null, _leave?: number) => (claim && thin && claim(text, thin.listed(), thin.key) ? 1 : 0)) };
    /** The mesh rows: settled or not, and how often the feed walked their meshes and their alpha textures. */
    const meshRows = {
      drawables: 4,
      fading: 0,
      batchCount: 1,
      settled: true,
      textureCount: alpha.count, // ids named; unless a test says otherwise, two, neither texture there now

      textureVersion: 0,
      geometryVersion: 0,
      walks: { geometry: 0, textures: 0 },
      geometryRows(): Iterable<never> {
        this.walks.geometry++;
        return [];
      },
      alphaTexture(id: number): unknown {
        this.walks.textures++;
        return alpha.texture(id);
      },
      batchKey: (row: number) => (thin && row === thin.row ? thin.key : null),
    };
    const viewRows = { castersPass: 0 };
    const target = { frame: frame as never, request: { drawn: true, mapSize: 1024, normalBias: 0, kernel: "low" } as never, camera: {} as never };
    const feed = new CoreCascades({
      engine: engine as never,
      batches: () => batches as never,
      meshRows: () => meshRows as never,
      viewRows: () => viewRows as never,
      cascades: () => target,
    });
    const columns = () => new Proxy({} as Record<string, Float64Array>, { get: (o, k: string) => (o[k] ??= new Float64Array(4096)) });
    const tables = new Map<number, Record<string, Float64Array>>();
    /**
     * The ranges the host lists in a frame: a pass row, a count and a batch row (0 unless said) each (pass 0: the
     * casters pass, 1: the still casters, 2: the movers).
     */
    let listed: { pass: number; count: number; batch?: number }[] = [];
    const rangesOf = (list: typeof listed) => ({
      count: list.length,
      columns: { pass: list.map((r) => r.pass), batch: list.map((r) => r.batch ?? 0), first: list.map(() => 0), count: list.map((r) => r.count) },
    });
    let ranges = rangesOf(listed);
    /** The first leave word of each group call this frame (the first `ran`), and the done word the core answered. */
    const leaves: number[] = [];
    const dones: number[] = [];
    let ran = 0;
    /** What the core answers the group call: as its model below (null) unless a test says otherwise. */
    const answers = { status: (): number | null => null, laterFeedThrew: false, refused: false };
    const done = new Uint32Array(4);
    const result = { status: 0, done, ms: 0 };
    /** The core's answer, from the pass rows the feed wrote (rows 1 on, row 0 the casters pass) and `leave`. */
    const executeGroup = (group: number, leave: ArrayLike<number>) => {
      expect(group).toBe(GROUP_DEPTH);
      const passes = host.table(PASS as never);
      let left = 0, refused = 0;
      const bit = (r: number) => r - 1;
      const set = (words: ArrayLike<number>, b: number) => ((words[b >>> 5] ?? 0) >>> (b & 31)) & 1;
      for (let r = 1; passes.group![r] === GROUP_DEPTH; r++) {
        const layer = passes.targetLayer![r]!, kind = passes.kind![r];
        if (set(leave, bit(r))) left |= 1 << layer;
        if (kind === PASS_KIND_CACHE_RESTORE || kind === PASS_KIND_CACHE_SAVE) refused |= 1 << layer;
      }
      done.fill(0);
      let open = 0, encoded = 0;
      for (let r = 1; passes.group![r] === GROUP_DEPTH; r++) {
        const layer = passes.targetLayer![r]!;
        if ((left >>> layer) & 1) continue;
        open++;
        if ((refused >>> layer) & 1) continue;
        done[bit(r) >>> 5]! |= 1 << (bit(r) & 31);
        encoded++;
      }
      const forced = answers.status();
      if (forced !== null && forced !== STATUS_OK && forced !== STATUS_PARTIAL) done.fill(0);
      result.status = forced ?? (encoded === open ? STATUS_OK : encoded > 0 ? STATUS_PARTIAL : STATUS_NOT_READY);
      leaves[ran] = leave[0] ?? 0;
      dones[ran++] = done[0]!;
      if (record.on) calls.push("group");
      return result;
    };
    const streams = { columns: { instWorld: new Float32Array(16 * 64) } };
    /**
     * The host's import slots (task B20), the real table over a core that answers Ok and keeps what it was asked, in
     * order with the group calls (`calls`): `import <slot>`, `release <slot>`, `group`.
     */
    const calls: string[] = [];
    const record = { on: false };
    const slots = new ImportSlots({
      call: {
        seam_texture_import: (slot: number) => (record.on && calls.push(`import ${slot}`), STATUS_OK),
        seam_texture_release: (slot: number) => (record.on && calls.push(`release ${slot}`), STATUS_OK),
      },
    } as never);
    /** The material table's log of rows written this frame (the core empties it at `plan`), and its length. */
    const log = new Uint32Array(17);
    const memory = { log: () => log, logRows: 16 };
    const host = {
      sent: { ranges: 4096, instances: 4096 },
      memory,
      table: (id: number) => tables.get(id) ?? tables.set(id, columns()).get(id)!,
      textureSlot: (texture: unknown) => slots.acquire(texture),
      useTextureSlot: (slot: number) => slots.use(slot),
      executeGroup,
      batchRanges: () => ranges,
      instanceStreams: () => streams,
    };
    const capacities = { cascades: 0, passes: 0, instances: 0, ranges: 0 };
    /**
     * A frame; `late`: the cache's decision as the group task asks for it, when it changed after the rows were written.
     * `second`: a second cascaded light whose task comes first, so the group task asks for its generator first.
     */
    const run = (list: { pass: number; count: number; batch?: number }[], late: readonly ("all" | "still" | "nothing")[] | null = null, second: "before" | null = null) => {
      engine.frameId++;
      if (list !== listed) ranges = rangesOf((listed = list));
      ran = 0;
      decisions = [...layers];
      engine.flushes = 0;
      cache.coreDrew.mockClear();
      const settings = { cascadeCount: 0, passCount: 1 }; // pass row 0 is the casters pass
      feed.prepare(host as never, capacities as never, settings as never);
      slots.beforeFrame(); // `CoreHost.beginFrame`, between the feeds' prepare and write
      if (answers.refused) {
        // The frame is refused at `frame_begin`: no feed writes; `plan` empties the logs.
        log[0] = 0;
        return null;
      }
      feed.write(host as never);
      // `plan` read the log and the dirty bytes
      log[0] = 0;
      host.table(MATERIAL as never).dirty!.fill(0);
      const summary = { refused: false, rangeCount: list.length, instanceCount: 0 };
      feed.apply(host as never, summary as never);
      // A feed after this one threw in its `apply`: the host marks the frame's summary refused (`CoreHost.frame`).
      if (answers.laterFeedThrew) summary.refused = true;
      // What this frame's rows say of the thin batch, as the core planned with them: marked, Babylon's (R58).
      const marked = thin ? (host.table(BATCH as never).flags![thin.row] ?? 0) & BATCH_FLAGS.HOST_CASTS : 0;
      if (late) decisions = [...late];
      // The group task asks for each cascaded task's generator in turn, until one is the feed's (`coreDepthGroup.ts`).
      if (second === "before") expect(feed.before(other)).toBe(false);
      const drew = feed.before(generator);
      // The layers the expander gives Babylon's task a held batch's casters in (`claimCascades`' second argument).
      const claims = batches.claimCascades.mock.calls.filter(([claim]) => claim !== null);
      const left = claims.length ? (claims[claims.length - 1]![1] ?? 0) : null;
      // Whether the expander holds anything while Babylon's task draws (the last claim before the task stands).
      const calls = batches.claimCascades.mock.calls;
      const claimed = calls.length > 0 && calls[calls.length - 1]![0] !== null;
      return {
        claimed,
        drew,
        flushes: engine.flushes,
        groups: ran,
        leaves: leaves.slice(0, ran),
        dones: dones.slice(0, ran),
        left,
        coreDrew: cache.coreDrew.mock.calls.map((c) => c[0] ?? 0),
        marked: marked !== 0,
        held: batches.claimCascades.mock.results.some((r) => r.value === 1),
      };
    };
    run([]); // the device is asked for
    await Promise.resolve();
    await Promise.resolve();
    const step = (ranges: { pass: number; count: number; batch?: number }[], late: readonly ("all" | "still" | "nothing")[] | null = null, second: "before" | null = null) => {
      batches.claimCascades.mockClear();
      cache.redraw.mockClear();
      return run(ranges, late, second);
    };
    /** What the mesh rows write in material row `row` this frame: texture id `id`, a new version, the row logged. */
    const material = (row: number, id: number) => {
      const t = host.table(MATERIAL as never);
      t.alphaSlot![row] = id;
      t.version![row] = (t.version![row] ?? 0) + 1;
      t.dirty![row] = 1;
      if (log[0]! < memory.logRows) log[1 + log[0]!] = row;
      log[0]!++;
    };
    const rows = () => host.table(MATERIAL as never);
    const mapSlot = () => host.table(CASCADE_VIEW as never).textureSlot![0]!;
    const table = (id: { id: number }) => host.table(id as never);
    return Object.assign(step, { meshRows, answers, cache, slots, calls, record, material, rows, mapSlot, log, table, written: layers, device });
  };

  it("writes each layer's rows into the depth group as one chain on the map's layer, in the cache's order", async () => {
    const run = await rig(null, ["all", "still", "nothing"]);
    run([{ pass: 1, count: 3 }]);
    const t = run.table(PASS);
    const rows = [1, 2, 3, 4, 5, 6].map((r) => [t.kind![r], t.which![r], t.group![r], t.targetSlot![r], t.targetLayer![r], t.loadMask![r]]);
    const map = run.mapSlot();
    expect(map).not.toBe(0);
    expect(rows).toEqual([
      [PASS_KIND_CASCADE, PASS_WHICH_ALL, GROUP_DEPTH, map, 0, 0], // drawn whole: cleared, then every caster
      [PASS_KIND_CASCADE, PASS_WHICH_STILL, GROUP_DEPTH, map, 1, 0], // still casters drawn again: cleared first
      [PASS_KIND_CACHE_SAVE, 0, GROUP_DEPTH, map, 1, 1], // and saved
      [PASS_KIND_CASCADE, PASS_WHICH_MOVING, GROUP_DEPTH, map, 1, 1], // the movers over them
      [PASS_KIND_CACHE_RESTORE, 0, GROUP_DEPTH, map, 2, 1], // kept: restored
      [PASS_KIND_CASCADE, PASS_WHICH_MOVING, GROUP_DEPTH, map, 2, 1], // the movers over them
    ]);
    // Each row's key is its PassTime name in the group: distinct, and the same each frame.
    const keys = [1, 2, 3, 4, 5, 6].map((r) => t.keyHash![r]);
    expect(new Set(keys).size).toBe(6);
    expect(t.group![0]).toBe(0); // the casters pass is in no group
    // A frame with one layer fewer: the row the feed wrote last frame past its last is in no group any more.
    run.written.length = 2;
    run([{ pass: 1, count: 3 }]);
    expect([4, 5, 6].map((r) => t.group![r])).toEqual([GROUP_DEPTH, 0, 0]);
  });

  it("makes one group call a frame, flushing Babylon once, for the cascaded task whose generator is the feed's", async () => {
    const run = await rig();
    const all = [{ pass: 1, count: 3 }];
    expect(run(all)).toMatchObject({ drew: true, flushes: 1, groups: 1, leaves: [0], dones: [1], left: 0, coreDrew: [0] });
    // Another cascaded light's task first: its generator is not the feed's, so it is asked nothing; the feed's then.
    expect(run(all, null, "before")).toMatchObject({ drew: true, flushes: 1, groups: 1 });
  });

  it("leaves a cached layer to Babylon whole until the core encodes cache copies (task C17)", async () => {
    // Only cached layers: no call, no flush, and the frame is Babylon's.
    const only = await rig(null, ["still", "nothing"]);
    expect(only([{ pass: 1, count: 3 }])).toMatchObject({ drew: false, flushes: 0, groups: 0, claimed: false, coreDrew: [] });
    // A layer drawn whole beside them: the core refuses the cached chains (Partial) and draws the other; Babylon's
    // task draws the cached layers whole, a held batch's casters there included, and clears them itself.
    const run = await rig(null, ["still", "all", "nothing"]);
    // rows: layer 0 still, save, movers (bits 0 to 2); layer 1 all (bit 3); layer 2 restore, movers (bits 4, 5)
    const cached = (1 << 0) | (1 << 2);
    expect(run([{ pass: 4, count: 3 }])).toMatchObject({ drew: true, flushes: 1, groups: 1, leaves: [0], dones: [1 << 3], left: cached, coreDrew: [cached], claimed: true });
  });

  it("leaves the cascades to Babylon when the group is not ready, and holds nothing", async () => {
    const run = await rig();
    run.answers.status = () => STATUS_NOT_READY;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: false, groups: 1, claimed: false, coreDrew: [] });
    run.answers.status = () => null;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true, groups: 1 });
  });

  it("leaves the cascades to Babylon in a frame whose mesh rows are not settled: the core's passes may list a caster as it was", async () => {
    const run = await rig();
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true });
    run.meshRows.settled = false; // a full table left a renderer's change pending
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: false, groups: 0, left: null, coreDrew: [] });
    run.meshRows.settled = true;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true, groups: 1 });
  });

  it("leaves the cascades to Babylon in a frame a later feed made refused after this feed applied it", async () => {
    const run = await rig();
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true });
    run.answers.laterFeedThrew = true;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: false, groups: 0, left: null, coreDrew: [] });
    run.answers.laterFeedThrew = false;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true, groups: 1 });
  });

  it("when the group fails on the device, has Babylon draw every cascade whole, and holds nothing while the core's device fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = await rig();
    const all = [{ pass: 1, count: 3 }];
    expect(run(all)).toMatchObject({ drew: true, groups: 1 });
    expect(run.cache.redraw).not.toHaveBeenCalled();
    run.answers.status = () => STATUS_DEVICE;
    // The core may have drawn part of the frame: Babylon draws it all (nothing held, no clear skipped), and the cache
    // draws every cascade whole from the next frame.
    expect(run(all)).toMatchObject({ drew: false, groups: 1, claimed: false, coreDrew: [] });
    expect(run.cache.redraw).toHaveBeenCalledTimes(1);
    const said = warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("depth group failed"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/Babylon draws the cascades/);
    // From then on the frames are Babylon's whole: no call, no claim, while this device is the core's.
    run.answers.status = () => null;
    for (let f = 0; f < 3; f++) expect(run(all)).toMatchObject({ drew: false, groups: 0, left: null, claimed: false });
    warn.mockRestore();
  });

  it("turns the group off on a device whose owner tells of a failure (an uncaptured error or a loss), and has the cache redraw", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = await rig();
    const all = [{ pass: 1, count: 3 }];
    expect(run(all)).toMatchObject({ drew: true, groups: 1 });
    run.device.fail("error"); // between frames: Babylon's or the core's, the device can't say
    expect(run.device.failures).toBe(1);
    expect(run.cache.redraw).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter(([m]) => String(m).includes("depth group failed"))).toHaveLength(1);
    for (let f = 0; f < 2; f++) expect(run(all)).toMatchObject({ drew: false, groups: 0, claimed: false, coreDrew: [] });
    // A second failure on the same device is counted by the owner and said no more.
    run.device.fail("lost");
    expect(run.device.failures).toBe(2);
    expect(warn.mock.calls.filter(([m]) => String(m).includes("depth group failed"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("allocates nothing in a steady frame, and walks neither the meshes nor the alpha textures again", async () => {
    // A thin batch at row 3 the core holds (both list 2 casters), in a layer drawn whole and in a cached one with a
    // mover: every step of a frame runs, the group call's Partial included.
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const key = { src: { data: {}, lods: { bounds: [-1, -1, -1, 1, 1, 1] } }, material: new StandardMaterial("m", scene), receiveShadows: true, castShadows: true, mode: "thin", applyFog: true } as unknown as DrawKey;
    const run = await rig({ key, row: 3, listed: () => 2 }, ["all", "still"]);
    // rows: layer 0 all (1); layer 1 still (2), save (3), movers (4)
    const frame = [{ pass: 0, count: 2, batch: 3 }, { pass: 1, count: 2, batch: 3 }, { pass: 2, count: 1, batch: 3 }, { pass: 4, count: 1, batch: 3 }];
    for (let f = 0; f < 4; f++) run(frame);
    const walks = { ...run.meshRows.walks };
    for (let f = 0; f < 8; f++) expect(run(frame)).toMatchObject({ drew: true, held: true, groups: 1, left: 2 });
    expect(run.meshRows.walks).toEqual(walks);
    const allocated = await allocationsIn(/render\/babylon\/(coreCascades|coreDepthGroup|casterGeometry|coreMeshRows)\.ts/, () => {
      for (let f = 0; f < 400; f++) run(frame);
    }, { tries: 20 });
    expect(allocated).toEqual([]);
    // A mesh row made or freed: the geometry is walked once more; an alpha texture named or let go: the textures.
    run.meshRows.geometryVersion++;
    run.meshRows.textureVersion++;
    run(frame);
    expect(run.meshRows.walks.geometry).toBe(walks.geometry + 1);
    expect(run.meshRows.walks.textures).toBe(walks.textures + run.meshRows.textureCount);
    scene.dispose();
    engine.dispose();
  });

  /** An alpha texture as Babylon holds one: ready or not, its GPU texture (`_hardwareTexture.underlyingResource`). */
  const alphaTexture = (format = "rgba8unorm") => {
    // Babylon's internal texture is one object, its hardware texture replaced on a reload: made once here too.
    const hardware = { underlyingResource: { format } as object };
    const internal = { _hardwareTexture: hardware };
    const t = {
      ready: true,
      get gpu(): object {
        return hardware.underlyingResource;
      },
      set gpu(to: object) {
        hardware.underlyingResource = to;
      },
      isReady: () => t.ready,
      getInternalTexture: () => internal,
    };
    return t;
  };

  it("names each alpha texture and the map by the import slot the host's table gives it (task B20)", async () => {
    const a = alphaTexture(), b = alphaTexture(), packed = alphaTexture("bc7-rgba-unorm");
    b.ready = false;
    const textures: (ReturnType<typeof alphaTexture> | null)[] = [null, a, b, packed];
    const run = await rig(null, ["all"], { count: 3, texture: (id) => textures[id] ?? null });
    const still = [{ pass: 1, count: 3 }];
    run.record.on = true;
    // The mesh rows write their texture ids: row 5 names a, row 6 b (loading), row 7 a compressed one, row 8 none.
    run.material(5, 1);
    run.material(6, 2);
    run.material(7, 3);
    run.material(8, 0);
    expect(run(still)).toMatchObject({ drew: true });
    const alpha = () => [5, 6, 7, 8].map((r) => run.rows().alphaSlot![r]);
    const slotA = run.rows().alphaSlot![5]!;
    expect(run.slots.texture(slotA)).toBe(a.gpu);
    expect(alpha()).toEqual([slotA, 0xffffffff, 0xffffffff, 0]); // no slot: named by one no texture is in
    expect(run.slots.texture(run.mapSlot())).toEqual({ format: "depth32float" }); // the map's own slot
    expect(run.mapSlot()).not.toBe(0);
    expect(run.mapSlot()).not.toBe(slotA);
    expect(run.calls).toEqual([`import ${slotA}`, `import ${run.mapSlot()}`, "group"]);
    // b is ready: its row is given its slot with no write of the mesh rows; a steady frame imports nothing more.
    b.ready = true;
    run.calls.length = 0;
    run(still);
    const slotB = run.rows().alphaSlot![6]!;
    expect(run.slots.texture(slotB)).toBe(b.gpu);
    expect(run.calls).toEqual([`import ${slotB}`, "group"]);
    run.calls.length = 0;
    run(still);
    expect(run.calls).toEqual(["group"]);
    expect(alpha()).toEqual([slotA, slotB, 0xffffffff, 0]);
  });

  it("gives a texture Babylon made again another slot before the frame's seams, and releases the old one only after them", async () => {
    const a = alphaTexture();
    const run = await rig(null, ["all"], { count: 1, texture: (id) => (id === 1 ? a : null) });
    const still = [{ pass: 1, count: 3 }];
    run.material(5, 1);
    run(still);
    const old = run.rows().alphaSlot![5]!;
    const destroyed = a.gpu;
    // A reload: Babylon destroys the GPU texture and makes another. The core still holds the old one in its slot.
    a.gpu = { format: "rgba8unorm" };
    run.record.on = true;
    run(still);
    const now = run.rows().alphaSlot![5]!;
    expect(now).not.toBe(old);
    expect(run.slots.texture(now)).toBe(a.gpu);
    // The row names the new slot before the seam runs, and the old slot is not released inside the frame.
    expect(run.calls).toEqual([`import ${now}`, "group"]);
    expect(run.slots.texture(old)).toBe(destroyed);
    // The next frame's `beforeFrame`, before its seams, releases it: nothing named it in the frame before.
    run.calls.length = 0;
    run(still);
    expect(run.calls).toEqual([`release ${old}`, "group"]);
    expect(run.slots.texture(old)).toBeNull();
    // A reload that is not ready yet: the row names no slot (Babylon draws that frame), and the core never draws with
    // the destroyed texture; the old slot goes at the next frame.
    a.ready = false;
    a.gpu = { format: "rgba8unorm" };
    run.calls.length = 0;
    run(still);
    expect(run.rows().alphaSlot![5]).toBe(0xffffffff);
    run(still);
    expect(run.calls).toEqual(["group", `release ${now}`, "group"]);
  });

  it("gives the rows their slots after a frame it did not write, and when the material log overflowed", async () => {
    const a = alphaTexture();
    const ID = 3; // the mesh rows' number for a, unlike any slot here
    const run = await rig(null, ["all"], { count: 3, texture: (id) => (id === ID ? a : null) });
    const still = [{ pass: 1, count: 3 }];
    run.material(5, ID);
    run(still);
    expect(run.slots.texture(run.rows().alphaSlot![5]!)).toBe(a.gpu);
    // A refused frame: the mesh rows wrote row 9 and row 5 again (their id) and the log was emptied unread.
    run.answers.refused = true;
    run.material(9, ID);
    run.material(5, ID);
    run(still);
    run.answers.refused = false;
    expect([run.rows().alphaSlot![5], run.rows().alphaSlot![9]]).toEqual([ID, ID]);
    // The next frame gives them their slot. (No row named a's slot in the refused frame: the table released it before
    // this frame and imports a again, maybe into another slot.)
    run(still);
    const slot = run.rows().alphaSlot![5]!;
    expect(run.slots.texture(slot)).toBe(a.gpu);
    expect(run.rows().alphaSlot![9]).toBe(slot);
    // More rows written in one frame than the log holds: the dirty bytes say which.
    const table = run.rows();
    for (let r = 20; r < 40; r++) run.material(r, ID);
    run.material(41, 0);
    run(still);
    for (let r = 20; r < 40; r++) expect(table.alphaSlot![r]).toBe(slot);
    expect(table.alphaSlot![41]).toBe(0);
  });

  it("allocates nothing in a steady frame whose rows name alpha textures", async () => {
    const textures = [null, alphaTexture(), alphaTexture()];
    const run = await rig(null, ["all"], { count: 2, texture: (id) => textures[id] ?? null });
    const frame = [{ pass: 1, count: 3 }, { pass: 2, count: 1 }];
    run.material(5, 1);
    run.material(6, 2);
    for (let f = 0; f < 8; f++) run(frame);
    const allocated = await allocationsIn(/render\/(babylon\/coreCascades|babylon\/coreDepthGroup|core\/ImportSlots)\.ts/, () => {
      for (let f = 0; f < 400; f++) run(frame);
    }, { tries: 20 });
    expect(allocated).toEqual([]);
  });

  it("leaves to Babylon whole a cascade whose decision changed late, by every row of its chain, and draws the others (R59)", async () => {
    // Two cascades drawn whole (row 1: layer 0, row 2: layer 1), and a third kept (rows 3, 4: restore, movers). Then,
    // after the rows were written, the cache hears of a change that makes the far ones stale.
    const run = await rig(null, ["all", "all", "nothing"]);
    const near = { pass: 1, count: 3 };
    const kept = 1 << 2;
    // Undisturbed: the core draws both layers drawn whole; the kept one is refused (a cache copy) and Babylon's.
    expect(run([near])).toMatchObject({ drew: true, groups: 1, leaves: [0], dones: [0b0011], left: kept, coreDrew: [kept] });
    // The middle cascade decided again: its row is left (neither cleared nor drawn), the expander gives Babylon's task
    // a held batch's casters there, and the cache lets the task clear it.
    const mid = 1 << 1;
    expect(run([near], ["all", "still", "nothing"])).toMatchObject({ drew: true, groups: 1, leaves: [0b0010], dones: [0b0001], left: mid | kept, coreDrew: [mid | kept] });
    // The kept cascade decided again: both its rows are left.
    expect(run([near], ["all", "all", "all"])).toMatchObject({ drew: true, groups: 1, leaves: [0b1100], dones: [0b0011], left: kept });
    // Every layer the core could draw decided again: nothing is left for it, and the frame is Babylon's whole.
    expect(run([near], ["still", "nothing", "nothing"])).toMatchObject({ drew: false, groups: 0, left: null, coreDrew: [] });
  });

  /** A thin batch at row 3 whose casters pass lists 2 casters in the core and `babylon()` in Babylon's. */
  const markRig = async (babylon: () => number) => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const key = { src: { data: {} }, material: new StandardMaterial("m", scene), receiveShadows: true, castShadows: true, mode: "thin", applyFog: true } as unknown as DrawKey;
    const run = await rig({ key, row: 3, listed: babylon });
    const frame = () => run([{ pass: 0, count: 2, batch: 3 }, { pass: 1, count: 2, batch: 3 }]);
    return { frame, dispose: () => (scene.dispose(), engine.dispose()) };
  };

  it("never marks a batch whose count differs for a frame or two: drawn by both then, held again as soon as they agree (R59)", async () => {
    let babylon = 3; // a streamed cell's static row, say, for one frame
    const { frame, dispose } = await markRig(() => babylon);
    expect(frame()).toMatchObject({ drew: true, marked: false, held: false });
    babylon = 2;
    expect(frame()).toMatchObject({ drew: true, marked: false, held: true });
    babylon = 3;
    expect(frame()).toMatchObject({ drew: true, marked: false, held: false });
    expect(frame()).toMatchObject({ drew: true, marked: false, held: false });
    babylon = 2;
    for (let f = 0; f < 3; f++) expect(frame()).toMatchObject({ drew: true, marked: false, held: true });
    dispose();
  });

  it("marks a batch unheld for 30 frames in a row, so the core's cascades leave it out from the next frame's rows (R58, R59)", async () => {
    const { frame, dispose } = await markRig(() => 3);
    for (let f = 0; f < 30; f++) expect(frame()).toMatchObject({ drew: true, marked: false, held: false });
    for (let f = 0; f < 3; f++) expect(frame()).toMatchObject({ drew: true, marked: true, held: false });
    dispose();
  });

  it("takes the mark off as soon as the counts agree, and holds the batch from the first frame its rows carry no mark (R59)", async () => {
    let babylon = 3;
    const { frame, dispose } = await markRig(() => babylon);
    for (let f = 0; f < 31; f++) frame();
    expect(frame()).toMatchObject({ marked: true, held: false });
    babylon = 2; // the frame the core planned with the mark is still Babylon's
    expect(frame()).toMatchObject({ drew: true, marked: true, held: false });
    expect(frame()).toMatchObject({ drew: true, marked: false, held: true });
    // A difference after that starts again: one frame unheld is not marked.
    babylon = 3;
    expect(frame()).toMatchObject({ marked: false, held: false });
    babylon = 2;
    expect(frame()).toMatchObject({ marked: false, held: true });
    dispose();
  });
});
