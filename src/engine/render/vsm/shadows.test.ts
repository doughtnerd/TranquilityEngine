// ADR 0782 §2–§4, §8: `createVirtualShadows` on a fake device. The kernels only run in a browser (their WGSL is
// validated with naga, their rules run in `rules.test.ts`); here: which buffer each kernel binds, what the buffers hold
// before the first frame, the parameter slots, the dispatches and indirect dispatches each step records, the bins'
// draw templates and argument offsets, the counters read back, and nothing made on the device in a steady frame.
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import { createVirtualShadows, type VsmCapacities, type VsmCasterState, type VsmMapsState, type VsmViewState } from "./index";
import { BIN, COUNTERS, LIGHT, LIST, LISTS, MAP_KIND, MAX_SLOTS, NO_PAGE, NONE, PARAMS } from "./layout";
import { LOCAL_ENTRIES } from "./pageMath";
import { BIN_PREFIX_KERNEL, BIN_SCATTER_KERNEL, CULL_KERNEL, CULL_MOVERS_KERNEL } from "./cull";
import { INVALIDATE_KERNEL } from "./invalidate";
import * as manage from "./manage";
import { COARSE_KERNEL, MARK_FROXELS_KERNEL, MARK_KERNEL } from "./marking";

const KERNELS = [...Object.values(manage), MARK_KERNEL, MARK_FROXELS_KERNEL, COARSE_KERNEL, INVALIDATE_KERNEL, CULL_KERNEL, CULL_MOVERS_KERNEL, BIN_PREFIX_KERNEL, BIN_SCATTER_KERNEL];

interface FakeBuffer extends GpuBuffer {
  label: string;
  size: number;
  usage: number;
  bytes: Uint8Array;
}

/** A device that keeps its buffers' bytes, counts what it makes, and logs each compute pass. */
function fakeDevice() {
  const buffers: FakeBuffer[] = [];
  const made = { buffers: 0, modules: 0, layouts: 0, pipelines: 0, groups: 0 };
  const log: string[] = [];
  const groups: { label: string; entries: { binding: number; resource: { buffer?: FakeBuffer; size?: number } }[] }[] = [];
  let lose = () => {};
  const device = {
    createBuffer: ({ size, usage, label }: { size: number; usage: number; label: string }) => {
      made.buffers++;
      const b: FakeBuffer = {
        label,
        size,
        usage,
        bytes: new Uint8Array(size),
        destroy: () => {},
        mapAsync: async () => {},
        getMappedRange: () => (b.bytes.buffer as ArrayBuffer).slice(0),
        unmap: () => {},
      };
      buffers.push(b);
      return b;
    },
    createShaderModule: ({ label }: { label: string }) => (made.modules++, { label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: { entries: unknown[] }) => (made.layouts++, d),
    createPipelineLayout: (d: { bindGroupLayouts: unknown[] }) => d,
    createComputePipeline: (d: { label: string; layout: { bindGroupLayouts: unknown[] } }) => (made.pipelines++, d),
    createBindGroup: (d: { label: string; entries: { binding: number; resource: { buffer?: FakeBuffer; size?: number } }[] }) => (made.groups++, groups.push(d), d),
    createCommandEncoder: () => encoder(),
    queue: {
      writeBuffer: (b: FakeBuffer, offset: number, data: ArrayBufferLike, dataOffset = 0, size?: number) => b.bytes.set(new Uint8Array(data as ArrayBuffer, dataOffset, size), offset),
      submit: () => {},
    },
    lost: new Promise<unknown>((resolve) => (lose = () => resolve(null))),
  } as unknown as GpuDevice;

  function encoder(): GpuEncoder {
    return {
      beginComputePass: () => {
        let pipeline = "";
        log.push("pass");
        return {
          setPipeline: (p: { label: string }) => void (pipeline = p.label),
          setBindGroup: (i: number, g: { label: string }, offsets?: number[]) => void (i === 1 ? log.push(`  depth ${g.label}`) : offsets && log.push(`  ${pipeline} @${offsets[0]}`)),
          dispatchWorkgroups: (x: number, y = 1) => void log.push(`  ${pipeline} ${x}x${y}`),
          dispatchWorkgroupsIndirect: (b: FakeBuffer, offset: number) => void log.push(`  ${pipeline} indirect ${b.label} +${offset}`),
          end: () => {},
        };
      },
      copyBufferToBuffer: (s: FakeBuffer) => void log.push(`copy ${s.label}`),
      copyBufferToTexture: () => {},
      clearBuffer: (b: FakeBuffer) => void log.push(`clear ${b.label}`),
      finish: () => ({}),
    };
  }
  const buffer = (label: string) => buffers.find((b) => b.label === label)!;
  return { device, made, log, groups, buffers, buffer, encoder, lose: () => lose() };
}

/** Commands that write straight into the fake buffers, record into one encoder, and run `submitted` at once. */
function fakeCommands(enc: GpuEncoder): GpuCommands {
  return {
    record: (work) => work(enc),
    write: (b, offset, bytes) => void (b as FakeBuffer).bytes.set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), offset),
    submitted: (done) => done(),
  };
}

const CAPACITIES: VsmCapacities = { localLights: 2, casters: 100, dirty: 64, bins: 8, views: 2, tiles: 40 * 30 };
const tier = VIRTUAL_SHADOW_TIERS.high;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const maps: VsmMapsState = {
  sun: { direction: [0, -1, 0], bounds: [-50, -50, -50, 50, 50, 50], invalidate: false },
  locals: [{ id: 42, kind: "spot", position: [1, 2, 3], range: 15, toClip: IDENTITY, texel: 0.0001, invalidate: false }],
  localCount: 1,
  shadowDistance: 200,
  centre: [0, 0, 0],
};
const DEPTH = { label: "depth A" };
function viewState(over: Partial<VsmViewState> = {}): VsmViewState {
  return {
    depth: DEPTH,
    depthWidth: 320,
    depthHeight: 240,
    viewport: [0, 0, 320, 240],
    toWorld: IDENTITY,
    rayX: [0, 1, 0, 0],
    rayY: [0, 0.75, 0, 0],
    eye: [0, 5, 0],
    footprint: 0.002,
    footprintBase: 0,
    far: 1000,
    minSize: 0.001,
    slots: [
      { light: 42, rect: [0, 0, 64, 64], depthMin: 1, depthMax: 20, softness: 0.25, normalBias: 0.03 },
      { light: 999, rect: [0, 0, 8, 8], depthMin: 1, depthMax: 2, softness: 0, normalBias: 0 },
    ],
    slotCount: 2,
    ...over,
  };
}
const caster = (over: Partial<VsmCasterState> = {}): VsmCasterState => ({ world: IDENTITY, boxMin: [0, 0, 0], boxMax: [1, 1, 1], bin: 0, casts: true, cutout: false, mover: false, mirrored: false, hidden: false, geometry: 0, material: 0, version: 0, ...over });

function setup() {
  const fake = fakeDevice();
  const enc = fake.encoder();
  const shadows = createVirtualShadows(fake.device, fakeCommands(enc), { tier, capacities: CAPACITIES });
  return { ...fake, enc, shadows };
}

describe("createVirtualShadows (ADR 0782)", () => {
  it("makes every kernel once, binds each buffer by name, the depth only for marking (pixels and froxels), at most 8 storage buffers each", async () => {
    const { made, shadows, buffers, groups } = setup();
    expect(made.pipelines).toBe(KERNELS.length);
    expect(made.modules).toBe(KERNELS.length);
    expect(await shadows.compiled).toEqual([]);
    const label = (name: string) => `vsm ${name.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)}`;
    for (const spec of KERNELS) {
      const group = groups.find((g) => g.label === spec.label)!;
      expect(group.entries.map((e) => e.resource.buffer!.label), spec.label).toEqual(spec.bindings.map((b) => label(b.name)));
      expect(group.entries[0]!.resource.size).toBe(PARAMS.SLOT_BYTES);
      expect(spec.bindings.filter((b) => b.kind !== "uniform").length).toBeLessThanOrEqual(8);
      const marks = spec === MARK_KERNEL || spec === MARK_FROXELS_KERNEL;
      expect(spec.depth, spec.label).toBe(marks);
      expect(spec.code.includes("var depth: texture_2d<f32>"), spec.label).toBe(marks);
    }
    expect(buffers.find((b) => b.label === "vsm params")!.size).toBe((1 + CAPACITIES.views) * PARAMS.SLOT_BYTES);
    expect(shadows.buffers.items).toBe(buffers.find((b) => b.label === "vsm items"));
    // The indirect arguments are read from buffers no kernel of the same dispatch binds read-write.
    expect(KERNELS.filter((k) => k.bindings.some((b) => b.name === "dispatch" && b.kind === "storage")).map((k) => k.label)).toEqual(["vsm arm"]);
  });

  it("starts with every page free and no entry with a page", () => {
    const { buffer } = setup();
    const lists = new Uint32Array(buffer("vsm lists").bytes.buffer);
    expect(lists[LISTS.FREE * LIST.WORDS + LIST.COUNT]).toBe(tier.staticPages);
    expect(lists[LISTS.RENDER * LIST.WORDS + LIST.CAPACITY]).toBe(tier.pagesPerFrame);
    const pages = new Uint32Array(buffer("vsm pages").bytes.buffer);
    expect(pages[tier.staticPages - 1]).toBe(0);
    const table = new Uint32Array(buffer("vsm page table").bytes.buffer);
    expect([table[0], table[1], table[table.length - 1]]).toEqual([NO_PAGE, NO_PAGE, NO_PAGE]);
  });

  it("records a frame: last frame's counters copied, then cleared, then frame entries, invalidation and coarse pages", () => {
    const { shadows, enc, log, buffer } = setup();
    const a = shadows.addCaster()!;
    shadows.setCaster(a, caster());
    shadows.setMaps(maps);
    shadows.encodeFrame(enc);
    const mapsCount = 14 + 2 * 6;
    const groups = Math.ceil(LOCAL_ENTRIES / 64);
    expect(log).toEqual([
      "copy vsm counters",
      "clear vsm counters",
      "pass",
      "  vsm frame entries @0",
      `  vsm frame entries ${groups}x${mapsCount}`,
      "  vsm invalidate @0",
      `  vsm invalidate 1x${mapsCount}`,
      "  vsm coarse @0",
      `  vsm coarse ${mapsCount}x1`,
    ]);
    const u = new Uint32Array(buffer("vsm params").bytes.buffer, 0, PARAMS.WORDS);
    expect(u[PARAMS.FRAME]).toBe(1);
    expect(u[PARAMS.DIRTY]).toBe(1);
    expect(u[PARAMS.CASTERS]).toBe(1);
    expect(u[PARAMS.SUN_MAP]).toBe(0);
    expect(u[PARAMS.SUN_LEVELS]).toBe(14);
    expect(u[PARAMS.STRIDE]).toBe(2);
    // The next frame has no dirty box: no invalidation.
    log.length = 0;
    shadows.encodeFrame(enc);
    expect(log.some((l) => l.includes("invalidate"))).toBe(false);
  });

  it("marks a view: its slot's parameters, its lights' rows, one workgroup a tile, the depth bound at group 1", () => {
    const { shadows, enc, log, buffer, made } = setup();
    const view = shadows.addView()!;
    shadows.setMaps(maps);
    shadows.encodeFrame(enc);
    log.length = 0;
    shadows.markView(enc, view, viewState());
    expect(log).toEqual(["pass", `  vsm mark @${(1 + view) * PARAMS.SLOT_BYTES}`, "  depth vsm depth", "  vsm mark 40x30"]);
    const at = (1 + view) * PARAMS.WORDS;
    const u = new Uint32Array(buffer("vsm params").bytes.buffer);
    const f = new Float32Array(buffer("vsm params").bytes.buffer);
    expect([u[at + PARAMS.TILES_X], u[at + PARAMS.TILES_Y], u[at + PARAMS.LIGHTS], u[at + PARAMS.FIRST_LIGHT]]).toEqual([40, 30, 2, view * MAX_SLOTS]);
    expect([u[at + PARAMS.VIEWPORT + 2], f[at + PARAMS.FOOTPRINT], f[at + PARAMS.MIN_SIZE]]).toEqual([320, Math.fround(0.002), Math.fround(0.001)]);
    const lights = new Uint32Array(buffer("vsm lights").bytes.buffer);
    const lf = new Float32Array(buffer("vsm lights").bytes.buffer);
    const row = (view * MAX_SLOTS) * LIGHT.WORDS;
    expect(lights[row + LIGHT.FIRST_MAP]).toBe(14); // the first local row, after the sun's levels
    expect([lf[row + LIGHT.POSITION], lf[row + LIGHT.RANGE], lf[row + LIGHT.RECT + 2], lf[row + LIGHT.DEPTH_MAX]]).toEqual([1, 15, 64, 20]);
    // Wave 4: the projection's filter and bias for the light (SMRT's sphere, the Light's normal bias).
    expect([lf[row + LIGHT.SOFTNESS], lf[row + LIGHT.NORMAL_BIAS]]).toEqual([0.25, expect.closeTo(0.03, 6)]);
    expect(lights[row + LIGHT.WORDS + LIGHT.FIRST_MAP]).toBe(NONE); // light 999 isn't in setMaps
    // ADR 0783 T20: the same first row through the port, for the many-lights samples; −1 for a light without maps.
    expect([shadows.localMap(42), shadows.localMap(999)]).toEqual([14, -1]);
    // The same depth next frame: its bind group is kept; a new one is bound when the texture changes.
    const groups = made.groups;
    shadows.markView(enc, view, viewState());
    expect(made.groups).toBe(groups);
    shadows.markView(enc, view, viewState({ depth: { label: "depth B" } }));
    expect(made.groups).toBe(groups + 1);
  });

  it("marks a view's fog froxels after its pixels: the grid in its slot, one workgroup an 8 × 8 block of froxel columns (ADR 0812)", () => {
    const { shadows, enc, log, buffer } = setup();
    const view = shadows.addView()!;
    shadows.setMaps(maps);
    shadows.encodeFrame(enc);
    log.length = 0;
    shadows.markView(enc, view, viewState({ froxels: { columns: 40, rows: 23, slices: 128, start: 0.1, end: 180, distribution: 32 } }));
    const slot = (1 + view) * PARAMS.SLOT_BYTES;
    expect(log).toEqual(["pass", `  vsm mark @${slot}`, "  depth vsm depth", "  vsm mark 40x30", `  vsm mark froxels @${slot}`, "  depth vsm depth", "  vsm mark froxels 5x3", ]);
    const at = (1 + view) * PARAMS.WORDS;
    const u = new Uint32Array(buffer("vsm params").bytes.buffer);
    const f = new Float32Array(buffer("vsm params").bytes.buffer);
    expect([u[at + PARAMS.FROXEL_COLUMNS], u[at + PARAMS.FROXEL_ROWS], u[at + PARAMS.FROXEL_SLICES]]).toEqual([40, 23, 128]);
    expect([f[at + PARAMS.FROXEL_START], f[at + PARAMS.FROXEL_END], f[at + PARAMS.FROXEL_DISTRIBUTION]]).toEqual([Math.fround(0.1), 180, 32]);
    // Without a grid: the pixels alone, and the slot says no froxels.
    log.length = 0;
    shadows.markView(enc, view, viewState());
    expect(log.some((l) => l.includes("froxels"))).toBe(false);
    expect(u[at + PARAMS.FROXEL_COLUMNS]).toBe(0);
  });

  it("writes the frame's local lights for forward lookups after the views' slots, view-independent (ADR 0782 §5)", () => {
    const { shadows, enc, buffer } = setup();
    expect(shadows.firstForwardLight).toBe(CAPACITIES.views * MAX_SLOTS);
    expect(buffer("vsm lights").size).toBe((CAPACITIES.views * MAX_SLOTS + CAPACITIES.localLights) * LIGHT.WORDS * 4);
    const point = { id: 7, kind: "point" as const, position: [-4, 1, 0], range: 6, toClip: new Array(96).fill(0), texel: 0.0001, invalidate: false, normalBias: 0.05 };
    shadows.setMaps({ ...maps, locals: [{ ...maps.locals[0]!, normalBias: 0.03 }, point], localCount: 2 });
    shadows.encodeFrame(enc);
    const u = new Uint32Array(buffer("vsm lights").bytes.buffer);
    const f = new Float32Array(buffer("vsm lights").bytes.buffer);
    const row = (i: number) => (shadows.firstForwardLight + i) * LIGHT.WORDS;
    // The spot's one map is the first local row, the point light's six follow; no view has marked yet.
    expect([u[row(0) + LIGHT.FIRST_MAP], u[row(0) + LIGHT.KIND], u[row(1) + LIGHT.FIRST_MAP], u[row(1) + LIGHT.KIND]]).toEqual([14, MAP_KIND.SPOT, 15, MAP_KIND.POINT]);
    expect([f[row(0) + LIGHT.POSITION], f[row(0) + LIGHT.POSITION + 2], f[row(0) + LIGHT.RANGE], f[row(1) + LIGHT.POSITION], f[row(1) + LIGHT.RANGE]]).toEqual([1, 3, 15, -4, 6]);
    expect([f[row(0) + LIGHT.NORMAL_BIAS], f[row(1) + LIGHT.NORMAL_BIAS]]).toEqual([Math.fround(0.03), Math.fround(0.05)]);
    // A light gone: its row (and any past the frame's lights) reads no maps, so a draw lights it unshadowed.
    shadows.setMaps({ ...maps, locals: [point], localCount: 1 });
    shadows.encodeFrame(enc);
    expect([u[row(0) + LIGHT.FIRST_MAP], u[row(1) + LIGHT.FIRST_MAP]]).toEqual([15, NONE]);
    expect([f[row(0) + LIGHT.POSITION], f[row(1) + LIGHT.POSITION], f[row(1) + LIGHT.RANGE]]).toEqual([-4, 0, 0]);
    // A light the map table refuses (no rows left: two maps of seven rows' worth here) reads no maps either.
    const third = { ...point, id: 9 };
    shadows.setMaps({ ...maps, locals: [point, third], localCount: 2 });
    shadows.encodeFrame(enc);
    expect(u[row(1) + LIGHT.FIRST_MAP]).toBe(NONE);
    // Views' rows are their own: marking a view leaves the forward rows as they are.
    const view = shadows.addView()!;
    shadows.markView(enc, view, viewState());
    expect(u[row(0) + LIGHT.FIRST_MAP]).toBe(15);
  });

  it("records a view's page management and culling: seven indirect dispatches, each armed from its list (ADR 0794: movers cull apart)", () => {
    const { shadows, enc, log } = setup();
    shadows.addView();
    const view = shadows.addView()!;
    shadows.setMaps(maps);
    shadows.encodeFrame(enc);
    log.length = 0;
    shadows.encodeView(enc, view);
    const steps = log.filter((l) => !l.includes("@")).map((l) => l.trim());
    const at = (l: number) => `indirect vsm dispatch +${(l * LIST.WORDS + LIST.DISPATCH_X) * 4}`;
    const pages = Math.ceil(tier.staticPages / 64);
    expect(steps).toEqual([
      "pass",
      "vsm reset 1x1",
      `vsm view entries ${Math.ceil(LOCAL_ENTRIES / 64)}x26`,
      `vsm age count ${pages}x1`,
      "vsm age prefix 1x1",
      `vsm age scatter ${pages}x1`,
      "vsm arm 1x1",
      `vsm allocate ${at(LISTS.NEED)}`,
      "vsm arm 1x1",
      `vsm render count ${at(LISTS.DRAW)}`,
      "vsm render prefix 1x1",
      `vsm render scatter ${at(LISTS.DRAW)}`,
      "vsm arm 1x1",
      `vsm compose ${at(LISTS.MOVERS)}`,
      "vsm arm 1x1",
      `vsm cull ${at(LISTS.CULL)}`,
      "vsm arm 1x1",
      `vsm cull movers ${at(LISTS.CULL_MOVERS)}`,
      "vsm bin prefix 1x1",
      "vsm arm 1x1",
      `vsm bin scatter ${at(LISTS.PAIRS)}`,
      "vsm finish 1x1",
    ]);
    expect(log.filter((l) => l.includes("indirect"))).toHaveLength(7);
    // Every kernel reads the view's slot.
    expect(log.filter((l) => l.includes("@")).every((l) => l.endsWith(`@${(1 + view) * PARAMS.SLOT_BYTES}`))).toBe(true);
  });

  it("writes each bin's draw template, gives its argument offset, and refuses past the capacities", () => {
    const { shadows, buffer } = setup();
    const bins = Array.from({ length: CAPACITIES.bins }, (_, i) => shadows.addBin({ indexCount: 36 + i, firstIndex: 6 * i, baseVertex: -i }));
    expect(shadows.addBin({ indexCount: 3, firstIndex: 0, baseVertex: 0 })).toBeNull();
    const words = new Uint32Array(buffer("vsm bins").bytes.buffer);
    const b = bins[3]!;
    expect([words[b * BIN.WORDS + BIN.INDEX_COUNT], words[b * BIN.WORDS + BIN.FIRST_INDEX], new Int32Array(words.buffer)[b * BIN.WORDS + BIN.BASE_VERTEX]]).toEqual([39, 18, -3]);
    expect(shadows.argsOffset(b)).toBe(b * 20);
    shadows.removeBin(b);
    expect(words[b * BIN.WORDS + BIN.INDEX_COUNT]).toBe(0);
    expect(shadows.addBin({ indexCount: 3, firstIndex: 0, baseVertex: 0 })).toBe(b);
    expect([shadows.addView(), shadows.addView(), shadows.addView()]).toEqual([0, 1, null]);
  });

  it("makes nothing on the device in a steady frame", () => {
    const { shadows, enc, made } = setup();
    const view = shadows.addView()!;
    const c = shadows.addCaster()!;
    shadows.setCaster(c, caster({ mover: true }));
    const frame = () => {
      shadows.setMaps(maps);
      shadows.encodeFrame(enc);
      shadows.markView(enc, view, viewState());
      shadows.encodeView(enc, view);
    };
    frame();
    const before = { ...made };
    for (let i = 0; i < 3; i++) frame();
    expect(made).toEqual(before);
  });

  it("reads the counters back into one object a frame or two late", async () => {
    const { shadows, enc, buffers } = setup();
    shadows.encodeFrame(enc);
    const staging = buffers.filter((b) => b.label.startsWith("vsm counters "));
    const words = new Uint32Array(staging[0]!.bytes.buffer);
    words[COUNTERS.REQUESTED] = 120;
    words[COUNTERS.DRAWN] = 64;
    words[COUNTERS.PENDING] = 3;
    const counters = shadows.counters();
    await new Promise((r) => setTimeout(r, 0));
    expect([counters.requested, counters.drawn, counters.pending, counters.failures]).toEqual([120, 64, 3, 0]);
    expect(shadows.counters()).toBe(counters);
  });

  it("raises the level bias it marks with under pool pressure, as its counters arrive, and reports it (ADR 0782 §3 step 4)", async () => {
    const { shadows, enc, buffers, buffer } = setup();
    shadows.setMaps(maps);
    shadows.encodeFrame(enc);
    // Every frame read back: 1,000 requests, 50 failures (5 %).
    for (const b of buffers.filter((x) => x.label.startsWith("vsm counters "))) {
      const words = new Uint32Array(b.bytes.buffer);
      words[COUNTERS.REQUESTED] = 1000;
      words[COUNTERS.FAILURES] = 50;
    }
    const params = () => new Float32Array(buffer("vsm params").bytes.buffer, 0, PARAMS.WORDS);
    expect(params()[PARAMS.SUN_BIAS]).toBe(tier.lodBias);
    for (let f = 0; f < 12 && shadows.lodBias === 0; f++) {
      await new Promise((r) => setTimeout(r, 0));
      shadows.setMaps(maps);
      shadows.encodeFrame(enc);
    }
    expect(shadows.lodBias).toBe(0.5);
    // The frame after the raise marks with it, and FINISH stores it in the counters.
    shadows.setMaps(maps);
    shadows.encodeFrame(enc);
    expect([params()[PARAMS.SUN_BIAS], params()[PARAMS.LOCAL_BIAS], params()[PARAMS.PRESSURE_BIAS]]).toEqual([tier.lodBias + 0.5, tier.localLodBias + 0.5, 0.5]);
    expect(manage.FINISH_KERNEL.code).toContain("counters[0].lodBias = params.pressureBias;");
  });

  it("leaves no entry an index into an old compose list: cleared each frame start and when its page is reclaimed", () => {
    // The frame pass: after the entry's word is stepped, its composite page goes, for every live entry it keeps.
    const frame = manage.FRAME_ENTRIES_KERNEL.code;
    const step = frame.indexOf("vsmAfterFrame(word, invalidate)");
    expect(step).toBeGreaterThan(0);
    expect(frame.indexOf("pageTable[s.entry].composite = VSM_NO_PAGE", step)).toBeGreaterThan(step);
    // Allocation from the reclaim list: the old owner loses its page and its composite page.
    const allocate = manage.ALLOCATE_KERNEL.code;
    const evicted = allocate.indexOf("vsmEvicted(atomicLoad(&pageTable[old].staticPage))");
    expect(evicted).toBeGreaterThan(0);
    expect(allocate.indexOf("pageTable[old].composite = VSM_NO_PAGE", evicted)).toBeGreaterThan(evicted);
  });

  it("does nothing once the device is lost", async () => {
    const { shadows, enc, log, lose } = setup();
    lose();
    await new Promise((r) => setTimeout(r, 0));
    expect(shadows.lost).toBe(true);
    shadows.encodeFrame(enc);
    shadows.encodeView(enc, 0);
    expect(log).toEqual([]);
  });
});
