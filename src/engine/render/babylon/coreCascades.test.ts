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
  PASS_KIND_CASCADE,
  PASS_WHICH_ALL,
  PASS_WHICH_MOVING,
  PASS_WHICH_STILL,
  SEAM_CASCADES_AFTER,
  SEAM_CASCADES_BEFORE,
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

describe("the render core's cascade seams and depth group in an engine that shares its device (tasks P7d, C2)", () => {
  /**
   * The feed between a host and an engine of the test's own: the host lists what the test says (its pass ranges), and
   * answers every seam Ok, and the group call as the core does (`passes/cascades.rs`: the group's rows by chain, a chain
   * left by any bit of it); the engine counts its flushes. One cascade, its still casters drawn again (`still`), so the
   * frame has a still pass and a moving pass, unless a test says otherwise. A frame runs as the frame graph does: the
   * depth group task, then seam 0, Babylon's task, seam 1. Returns a frame's run: what it flushed and which seams and
   * group calls the core ran.
   */
  const rig = async (
    thin: { key: DrawKey; row: number; listed: () => number } | null = null,
    written: readonly ("all" | "still" | "nothing")[] = ["still"],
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
    // What the cache decides: as the rows are written (`layers`, which a test may change between frames), and again as
    // the seam asks (a change heard late in the frame).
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
      keptVersion: 0,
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
    /** The seams the core ran this frame, and the mask each was given (the first `ran` of each list). */
    const seams: number[] = [];
    const leaves: number[] = [];
    let ran = 0;
    /** What the core answers a seam (Ok unless a test says otherwise), and the group call (its model below: null). */
    const answers = { status: (_seam: number): number => STATUS_OK, group: (): number | null => null, laterFeedThrew: false, refused: false };
    /** The group calls this frame (the first `grouped`): the first leave word each was given, the done word answered. */
    const groupLeaves: number[] = [];
    const dones: number[] = [];
    let grouped = 0;
    const done = new Uint32Array(4);
    const result = { status: 0, done, ms: 0 };
    /** The core's answer, from the pass rows the feed wrote (rows 1 on, row 0 the casters pass) and `leave`. */
    const executeGroup = (group: number, leave: ArrayLike<number>) => {
      expect(group).toBe(GROUP_DEPTH);
      const passes = host.table(PASS as never);
      const bit = (r: number) => r - 1;
      const set = (words: ArrayLike<number>, b: number) => ((words[b >>> 5] ?? 0) >>> (b & 31)) & 1;
      let left = 0;
      for (let r = 1; passes.group![r] === GROUP_DEPTH; r++) if (set(leave, bit(r))) left |= 1 << passes.targetLayer![r]!;
      done.fill(0);
      for (let r = 1; passes.group![r] === GROUP_DEPTH; r++) {
        if ((left >>> passes.targetLayer![r]!) & 1) continue;
        done[bit(r) >>> 5]! |= 1 << (bit(r) & 31);
      }
      const forced = answers.group();
      if (forced !== null && forced !== STATUS_OK && forced !== STATUS_PARTIAL) done.fill(0);
      result.status = forced ?? STATUS_OK;
      groupLeaves[grouped] = leave[0] ?? 0;
      dones[grouped++] = done[0]!;
      if (record.on) calls.push("group");
      return result;
    };
    const streams = { columns: { instWorld: new Float32Array(16 * 64) } };
    /**
     * The host's import slots (task B20), the real table over a core that answers Ok and keeps what it was asked, in
     * order with the seams (`calls`): `import <slot>`, `release <slot>`, `seam <n>`.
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
      executeSeam: (seam: number, leave = 0) => {
        seams[ran] = seam;
        leaves[ran++] = leave;
        if (record.on) calls.push(`seam ${seam}`);
        return answers.status(seam);
      },
      executeGroup,
      batchRanges: () => ranges,
      instanceStreams: () => streams,
    };
    const capacities = { cascades: 0, passes: 0, instances: 0, ranges: 0 };
    /**
     * A frame; `late`: the cache's decision as the seam asks for it, when it changed after the rows were written.
     * `second`: a second cascaded light's task, with its own seams, after the feed's light ("after") or before it.
     */
    const run = (list: { pass: number; count: number; batch?: number }[], late: readonly ("all" | "still" | "nothing")[] | null = null, second: "after" | "before" | null = null) => {
      engine.frameId++;
      if (list !== listed) ranges = rangesOf((listed = list));
      ran = grouped = 0;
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
      // The depth group task (task C2), before every shadow task: it asks for each cascaded task's generator in turn,
      // until one is the feed's (`coreDepthGroup.ts`).
      if (second === "before") expect(feed.group(other)).toBe(false);
      const groupDrew = feed.group(generator);
      if (second === "before") {
        expect(feed.before(other)).toBe(false);
        feed.after();
      }
      const drew = feed.before(generator);
      if (groupDrew) expect(drew).toBe(true); // a frame the group drew: the seam before the task holds what it drew
      // The layers the expander gives Babylon's task a held batch's casters in (`claimCascades`' second argument).
      const claims = batches.claimCascades.mock.calls.filter(([claim]) => claim !== null);
      const left = claims.length ? (claims[claims.length - 1]![1] ?? 0) : null;
      // Whether the expander holds anything while Babylon's task draws (the last claim before the task stands).
      const calls = batches.claimCascades.mock.calls;
      const claimed = calls.length > 0 && calls[calls.length - 1]![0] !== null;
      feed.after();
      // After the feed's seams, nothing is held: a second light's task is Babylon's whole.
      const released = calls.length > 0 && calls[calls.length - 1]![0] === null;
      if (second === "after") {
        expect(feed.before(other)).toBe(false);
        feed.after();
      }
      return {
        claimed,
        released,
        drew,
        flushes: engine.flushes,
        seams: seams.slice(0, ran),
        leaves: leaves.slice(0, ran),
        groups: grouped,
        groupLeaves: groupLeaves.slice(0, grouped),
        dones: dones.slice(0, grouped),
        left,
        coreDrew: cache.coreDrew.mock.calls.map((c) => c[0] ?? 0),
        marked: marked !== 0,
        held: batches.claimCascades.mock.results.some((r) => r.value === 1),
      };
    };
    run([]); // the device is asked for
    await Promise.resolve();
    await Promise.resolve();
    const step = (ranges: { pass: number; count: number; batch?: number }[], late: readonly ("all" | "still" | "nothing")[] | null = null, second: "after" | "before" | null = null) => {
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

  it("runs the core's movers once a frame with two cascaded lights, whichever light's task comes first", async () => {
    const run = await rig();
    const mover = [{ pass: 1, count: 3 }, { pass: 2, count: 1 }];
    // The feed's light first: the second light's seam 1 must not draw the core's movers again (into the first's map).
    expect(run(mover, null, "after")).toMatchObject({ drew: true, flushes: 2, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER], released: true });
    // The feed's light second: the first light's seams leave its task Babylon's whole, and the feed's own run.
    expect(run(mover, null, "before")).toMatchObject({ drew: true, flushes: 2, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER], released: true });
    expect(run(mover)).toMatchObject({ drew: true, flushes: 2, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER], groups: 0 });
  });

  /** Pass rows 1 to `n` (row 0 is the casters pass): kind, which, group, target slot, target layer, load mask. */
  const passRows = (run: Awaited<ReturnType<typeof rig>>, n: number) => {
    const t = run.table(PASS);
    return Array.from({ length: n }, (_, i) => [t.kind![i + 1], t.which![i + 1], t.group![i + 1], t.targetSlot![i + 1], t.targetLayer![i + 1], t.loadMask![i + 1]]);
  };

  it("draws a frame whose every cascade is drawn whole in one group call, and no seam call (task C2)", async () => {
    const run = await rig(null, ["all", "all"]);
    const all = [{ pass: 1, count: 3 }];
    // One hand-over: Babylon's flush, the core's one submit; each layer a chain of one row, both done.
    expect(run(all)).toMatchObject({ drew: true, flushes: 1, groups: 1, seams: [], groupLeaves: [0], dones: [0b11], left: 0, coreDrew: [0], claimed: true, released: true });
    const map = run.mapSlot();
    expect(map).not.toBe(0);
    expect(passRows(run, 2)).toEqual([
      [PASS_KIND_CASCADE, PASS_WHICH_ALL, GROUP_DEPTH, map, 0, 0], // cleared, then every caster
      [PASS_KIND_CASCADE, PASS_WHICH_ALL, GROUP_DEPTH, map, 1, 0],
    ]);
    expect(run.table(PASS).group![0]).toBe(0); // the casters pass is in no group
    // Another cascaded light's task first: the group task asks its generator nothing, then the feed's; that light's
    // seams hold nothing, the feed's light's seam holds what the group drew.
    expect(run(all, null, "before")).toMatchObject({ drew: true, flushes: 1, groups: 1, seams: [], claimed: true, released: true });
    expect(run(all, null, "after")).toMatchObject({ drew: true, flushes: 1, groups: 1, seams: [], released: true });
  });

  it("draws a frame with a cached cascade by the proof's seams, makes no group call, and writes no cache copy (task C2, until C17)", async () => {
    const run = await rig(null, ["still", "nothing"]);
    const mover = [{ pass: 1, count: 3 }, { pass: 2, count: 1 }];
    expect(run(mover)).toMatchObject({ drew: true, flushes: 2, groups: 0, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER] });
    // The proof's rows: still and moving for the layer drawn again, moving alone for the one kept; in no group.
    expect(passRows(run, 3)).toEqual([
      [PASS_KIND_CASCADE, PASS_WHICH_STILL, 0, 0, 0, 0],
      [PASS_KIND_CASCADE, PASS_WHICH_MOVING, 0, 0, 0, 0],
      [PASS_KIND_CASCADE, PASS_WHICH_MOVING, 0, 0, 0, 0],
    ]);
    // A cached layer beside one drawn whole: still the seams' frame.
    run.written.splice(0, 2, "all", "nothing");
    expect(run([{ pass: 1, count: 3 }, { pass: 2, count: 1 }])).toMatchObject({ drew: true, groups: 0, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER] });
  });

  it("keeps the rows' group right as frames go from cached to whole and back: no stale value (task C2)", async () => {
    const run = await rig(null, ["still"]);
    const list = [{ pass: 1, count: 3 }];
    const groups = () => passRows(run, 3).map((r) => r[2]);
    run(list);
    expect(groups()).toEqual([0, 0, 0]);
    run.written[0] = "all";
    expect(run(list)).toMatchObject({ groups: 1, seams: [] });
    expect(groups()).toEqual([GROUP_DEPTH, 0, 0]);
    run.written[0] = "still";
    expect(run(list)).toMatchObject({ groups: 0, seams: [SEAM_CASCADES_BEFORE] });
    expect(groups()).toEqual([0, 0, 0]);
    // Two layers drawn whole, then one: the row past this frame's last is in no group any more.
    run.written.splice(0, 1, "all", "all");
    expect(run(list)).toMatchObject({ groups: 1, dones: [0b11] });
    expect(groups()).toEqual([GROUP_DEPTH, GROUP_DEPTH, 0]);
    run.written.length = 1;
    expect(run(list)).toMatchObject({ groups: 1, dones: [0b1] });
    expect(groups()).toEqual([GROUP_DEPTH, 0, 0]);
  });

  it("leaves a whole frame's cascade whose decision changed late to Babylon by the group's leave, and draws the others (R59)", async () => {
    const run = await rig(null, ["all", "all"]);
    const far = 1 << 1;
    expect(run([{ pass: 1, count: 3 }], ["all", "still"])).toMatchObject({ drew: true, groups: 1, seams: [], groupLeaves: [far], dones: [0b01], left: far, coreDrew: [far] });
    // Both decided again: no call, and the frame is Babylon's whole.
    expect(run([{ pass: 1, count: 3 }], ["still", "still"])).toMatchObject({ drew: false, groups: 0, seams: [], left: null, coreDrew: [] });
  });

  it("leaves a whole frame to Babylon when the group is not ready, and holds nothing", async () => {
    const run = await rig(null, ["all"]);
    run.answers.group = () => STATUS_NOT_READY;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: false, groups: 1, seams: [], claimed: false, coreDrew: [] });
    run.answers.group = () => null;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true, groups: 1 });
  });

  it("when the group fails on the device, has Babylon draw every cascade, and runs neither the group nor the seams on that device", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = await rig(null, ["all"]);
    const all = [{ pass: 1, count: 3 }];
    run.answers.group = () => STATUS_DEVICE;
    expect(run(all)).toMatchObject({ drew: false, groups: 1, claimed: false, coreDrew: [] });
    expect(run.cache.redraw).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter(([m]) => String(m).includes("cascades failed on the GPU device"))).toHaveLength(1);
    run.answers.group = () => null;
    expect(run(all)).toMatchObject({ drew: false, groups: 0, seams: [], claimed: false });
    run.written[0] = "still";
    expect(run([{ pass: 1, count: 3 }, { pass: 2, count: 1 }])).toMatchObject({ drew: false, groups: 0, seams: [], claimed: false });
    warn.mockRestore();
  });

  it("turns the group and the seams off on a device whose owner tells of a failure (an uncaptured error or a loss), and has the cache redraw", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = await rig();
    const mover = [{ pass: 1, count: 3 }, { pass: 2, count: 1 }];
    expect(run(mover)).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER] });
    run.device.fail("error"); // between frames: Babylon's or the core's, the device can't say
    expect(run.device.failures).toBe(1);
    expect(run.cache.redraw).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter(([m]) => String(m).includes("cascades failed on the GPU device"))).toHaveLength(1);
    expect(run(mover)).toMatchObject({ drew: false, groups: 0, seams: [], claimed: false, coreDrew: [] });
    run.written[0] = "all";
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: false, groups: 0, seams: [], claimed: false, coreDrew: [] });
    // A second failure on the same device is counted by the owner and said no more.
    run.device.fail("lost");
    expect(run.device.failures).toBe(2);
    expect(warn.mock.calls.filter(([m]) => String(m).includes("cascades failed on the GPU device"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("leaves the cascades to Babylon in a frame whose mesh rows are not settled: the core's passes may list a caster as it was", async () => {
    const run = await rig();
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true });
    run.meshRows.settled = false; // a full table left a renderer's change pending
    expect(run([{ pass: 1, count: 3 }, { pass: 2, count: 1 }])).toMatchObject({ drew: false, seams: [], left: null, coreDrew: [] });
    run.meshRows.settled = true;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE] });
  });

  it("leaves the cascades to Babylon in a frame a later feed made refused after this feed applied it", async () => {
    const run = await rig();
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true });
    run.answers.laterFeedThrew = true;
    expect(run([{ pass: 1, count: 3 }, { pass: 2, count: 1 }])).toMatchObject({ drew: false, seams: [], left: null, coreDrew: [] });
    run.answers.laterFeedThrew = false;
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE] });
  });

  it("after seam 1 fails, has Babylon draw every cascade whole from the next frame, and holds nothing while the core's device fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = await rig();
    const mover = [{ pass: 1, count: 3 }, { pass: 2, count: 1 }];
    expect(run(mover)).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER] });
    expect(run.cache.redraw).not.toHaveBeenCalled();
    run.answers.status = (seam) => (seam === SEAM_CASCADES_AFTER ? STATUS_DEVICE : STATUS_OK); // a device error, in seam 1 only
    // This frame's movers are missing (Babylon's task drew without them): the cache draws every cascade whole next frame.
    expect(run(mover)).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER] });
    expect(run.cache.redraw).toHaveBeenCalledTimes(1);
    const said = warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("cascade movers"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/Babylon draws the cascades/);
    // From then on the frames are Babylon's whole: no seam, no claim, while this device is the core's.
    for (let f = 0; f < 3; f++) expect(run(mover)).toMatchObject({ drew: false, seams: [], left: null, claimed: false });
    warn.mockRestore();
  });

  it("allocates nothing in a steady frame, and walks neither the meshes nor the alpha textures again", async () => {
    // A thin batch at row 3 the core holds (both list 2 casters), with a mover: every step of a frame runs.
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const key = { src: { data: {}, lods: { bounds: [-1, -1, -1, 1, 1, 1] } }, material: new StandardMaterial("m", scene), receiveShadows: true, castShadows: true, mode: "thin", applyFog: true } as unknown as DrawKey;
    const run = await rig({ key, row: 3, listed: () => 2 });
    const frame = [{ pass: 0, count: 2, batch: 3 }, { pass: 1, count: 1, batch: 3 }, { pass: 2, count: 1, batch: 3 }];
    for (let f = 0; f < 4; f++) run(frame);
    const walks = { ...run.meshRows.walks };
    for (let f = 0; f < 8; f++) expect(run(frame)).toMatchObject({ drew: true, held: true, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER] });
    expect(run.meshRows.walks).toEqual(walks);
    const allocated = await allocationsIn(/render\/babylon\/(coreCascades|casterGeometry|coreMeshRows)\.ts/, () => {
      for (let f = 0; f < 400; f++) run(frame);
    }, { tries: 20 });
    expect(allocated).toEqual([]);
    // A mesh row made or freed: the geometry is walked once more; an alpha texture named or let go: the textures.
    run.meshRows.geometryVersion++;
    run.meshRows.textureVersion++;
    run(frame);
    expect(run.meshRows.walks.geometry).toBe(walks.geometry + 1);
    expect(run.meshRows.walks.textures).toBe(walks.textures + run.meshRows.textureCount);
    // The meshes kept for picking changed (the editor's tools loaded after these went up): handed over once more, since
    // the core decides at a commit whether it keeps a copy; and not again after.
    run.meshRows.keptVersion++;
    run(frame);
    run(frame);
    expect(run.meshRows.walks.geometry).toBe(walks.geometry + 2);
    scene.dispose();
    engine.dispose();
  });

  it("allocates nothing in a steady frame drawn whole by the group (task C2)", async () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const key = { src: { data: {}, lods: { bounds: [-1, -1, -1, 1, 1, 1] } }, material: new StandardMaterial("m", scene), receiveShadows: true, castShadows: true, mode: "thin", applyFog: true } as unknown as DrawKey;
    const run = await rig({ key, row: 3, listed: () => 2 }, ["all", "all"]);
    const frame = [{ pass: 0, count: 2, batch: 3 }, { pass: 1, count: 1, batch: 3 }, { pass: 2, count: 1, batch: 3 }];
    for (let f = 0; f < 4; f++) run(frame);
    for (let f = 0; f < 4; f++) expect(run(frame)).toMatchObject({ drew: true, held: true, groups: 1, seams: [] });
    const allocated = await allocationsIn(/render\/babylon\/(coreCascades|coreDepthGroup|casterGeometry|coreMeshRows)\.ts/, () => {
      for (let f = 0; f < 400; f++) run(frame);
    }, { tries: 20 });
    expect(allocated).toEqual([]);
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
    const run = await rig(null, ["still"], { count: 3, texture: (id) => textures[id] ?? null });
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
    expect(run.calls).toEqual([`import ${slotA}`, `import ${run.mapSlot()}`, `seam ${SEAM_CASCADES_BEFORE}`]);
    // b is ready: its row is given its slot with no write of the mesh rows; a steady frame imports nothing more.
    b.ready = true;
    run.calls.length = 0;
    run(still);
    const slotB = run.rows().alphaSlot![6]!;
    expect(run.slots.texture(slotB)).toBe(b.gpu);
    expect(run.calls).toEqual([`import ${slotB}`, `seam ${SEAM_CASCADES_BEFORE}`]);
    run.calls.length = 0;
    run(still);
    expect(run.calls).toEqual([`seam ${SEAM_CASCADES_BEFORE}`]);
    expect(alpha()).toEqual([slotA, slotB, 0xffffffff, 0]);
  });

  it("gives a texture Babylon made again another slot before the frame's seams, and releases the old one only after them", async () => {
    const a = alphaTexture();
    const run = await rig(null, ["still"], { count: 1, texture: (id) => (id === 1 ? a : null) });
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
    expect(run.calls).toEqual([`import ${now}`, `seam ${SEAM_CASCADES_BEFORE}`]);
    expect(run.slots.texture(old)).toBe(destroyed);
    // The next frame's `beforeFrame`, before its seams, releases it: nothing named it in the frame before.
    run.calls.length = 0;
    run(still);
    expect(run.calls).toEqual([`release ${old}`, `seam ${SEAM_CASCADES_BEFORE}`]);
    expect(run.slots.texture(old)).toBeNull();
    // A reload that is not ready yet: the row names no slot (Babylon draws that frame), and the core never draws with
    // the destroyed texture; the old slot goes at the next frame.
    a.ready = false;
    a.gpu = { format: "rgba8unorm" };
    run.calls.length = 0;
    run(still);
    expect(run.rows().alphaSlot![5]).toBe(0xffffffff);
    run(still);
    expect(run.calls).toEqual([`seam ${SEAM_CASCADES_BEFORE}`, `release ${now}`, `seam ${SEAM_CASCADES_BEFORE}`]);
  });

  it("gives the rows their slots after a frame it did not write, and when the material log overflowed", async () => {
    const a = alphaTexture();
    const ID = 3; // the mesh rows' number for a, unlike any slot here
    const run = await rig(null, ["still"], { count: 3, texture: (id) => (id === ID ? a : null) });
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
    const run = await rig(null, ["still"], { count: 2, texture: (id) => textures[id] ?? null });
    const frame = [{ pass: 1, count: 3 }, { pass: 2, count: 1 }];
    run.material(5, 1);
    run.material(6, 2);
    for (let f = 0; f < 8; f++) run(frame);
    const allocated = await allocationsIn(/render\/(babylon\/coreCascades|core\/ImportSlots)\.ts/, () => {
      for (let f = 0; f < 400; f++) run(frame);
    }, { tries: 20 });
    expect(allocated).toEqual([]);
  });

  it("runs seam 1, and flushes Babylon's encoders for it, only in a frame whose core lists a moving caster", async () => {
    const run = await rig();
    // Still casters, no mover: seam 0 draws; seam 1 has nothing to draw and flushes nothing.
    expect(run([{ pass: 1, count: 3 }])).toMatchObject({ drew: true, flushes: 1, seams: [SEAM_CASCADES_BEFORE] });
    // A moving pass listed with no instance in it: still nothing for seam 1.
    expect(run([{ pass: 1, count: 3 }, { pass: 2, count: 0 }])).toMatchObject({ drew: true, flushes: 1, seams: [SEAM_CASCADES_BEFORE] });
    // A mover: seam 1 flushes and draws it over the layer.
    expect(run([{ pass: 1, count: 3 }, { pass: 2, count: 1 }])).toMatchObject({ drew: true, flushes: 2, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER] });
    // And the frame after, without one, none again.
    expect(run([{ pass: 1, count: 2 }])).toMatchObject({ drew: true, flushes: 1, seams: [SEAM_CASCADES_BEFORE] });
  });

  it("leaves to Babylon whole a cascade whose decision changed late, and draws the others (R59)", async () => {
    // Two cascades: the near one's still casters drawn again (pass 1 still, pass 2 movers), the far one kept (pass 3
    // movers). Then, after the rows were written, the cache hears of a change that makes the far one stale.
    const run = await rig(null, ["still", "nothing"]);
    const still = { pass: 1, count: 3 };
    // Undisturbed: the core draws both; nothing is left to Babylon.
    expect(run([still])).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE], leaves: [0], left: 0, coreDrew: [0] });
    // The far cascade decided again: the core leaves its layer (neither cleared nor drawn), the expander gives Babylon's
    // task a held batch's casters there, and the cache lets the task clear it.
    const far = 1 << 1;
    expect(run([still], ["still", "still"])).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE], leaves: [far], left: far, coreDrew: [far] });
    // A mover in the near cascade: seam 1 draws it, leaving the far layer too.
    expect(run([still, { pass: 2, count: 1 }], ["still", "all"])).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER], leaves: [far, far], flushes: 2 });
    // A mover only in the far cascade, which Babylon draws: seam 1 has nothing to draw and is not run.
    expect(run([still, { pass: 3, count: 1 }], ["still", "still"])).toMatchObject({ drew: true, seams: [SEAM_CASCADES_BEFORE], leaves: [far], flushes: 1 });
    // Both decided again: nothing is left for the core, and the frame is Babylon's whole.
    expect(run([still], ["all", "still"])).toMatchObject({ drew: false, seams: [], left: null, coreDrew: [] });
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
