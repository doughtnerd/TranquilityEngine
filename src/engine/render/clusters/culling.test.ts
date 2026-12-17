// ADR 0781 §4: the cluster scene's CPU side, through `createClusterScene` on a fake device. The kernels only run in a
// browser; here: which buffer each kernel binds by name, the parameter rows, the argument offsets, the dispatches each
// view records, bind groups rebuilt on a version change only, and nothing made on the device in a steady frame. The
// pool and the tables (T4's) are stood in for, so the culling is tested alone.
import { describe, expect, it, vi } from "vitest";
import type { ClusterMesh } from "../../models/clusters/types";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import type { ClusterCapacities, ClusterViewState } from "./index";
import { BVH_KERNEL } from "./kernels/bvh";
import { BIN_COUNT_KERNEL, BIN_PREFIX_KERNEL, BIN_SCATTER_KERNEL } from "./kernels/binning";
import { CLUSTERS_KERNEL } from "./kernels/clusters";
import { INSTANCES_KERNEL } from "./kernels/instances";
import { ARM_KERNEL, CLEAR_KERNEL } from "./kernels/queues";
import type { ClusterKernelSpec } from "./kernels/shared";
import { BIN, CLUSTER_DRAW_VERTICES, COUNTERS, DRAW_ARGS, QUEUE, VISIBLE } from "./layout";

interface FakeBuffer extends GpuBuffer {
  label: string;
  size: number;
  usage: number;
  bytes: Uint8Array;
  destroyed: boolean;
}

const fakes = vi.hoisted(() => {
  type Buffer = { label: string; size: number; destroyed: boolean; destroy(): void };
  type Device = { createBuffer(d: { size: number; usage: number; label: string }): Buffer };
  const state = { tables: [] as FakeTablesT[], pools: [] as FakePoolT[], refuseMesh: false };
  type FakeTablesT = InstanceType<typeof FakeTables>;
  type FakePoolT = InstanceType<typeof FakePool>;
  const NAMES = ["meshes", "nodes", "groups", "clusters", "instances", "binMap", "views"] as const;

  class FakeTables {
    version = 0;
    instanceCount = 0;
    readonly buffers: Record<(typeof NAMES)[number], Buffer>;
    readonly calls: string[] = [];
    readonly views: unknown[] = [];
    private meshes = 0;
    private viewCount = 0;
    constructor(
      device: Device,
      readonly capacities: { views: number },
      factory?: (size: number, label: string) => Buffer,
    ) {
      const make = (name: string) => (factory ? factory(64, `tables ${name}`) : device.createBuffer({ size: 64, usage: 0, label: `tables ${name}` }));
      this.buffers = Object.fromEntries(NAMES.map((n) => [n, make(n)])) as Record<(typeof NAMES)[number], Buffer>;
      state.tables.push(this);
    }
    addMesh(): number | null {
      return state.refuseMesh ? null : this.meshes++;
    }
    groupBase(mesh: number): number {
      return mesh;
    }
    setPage(mesh: number, page: number, at: { word: number } | null): void {
      this.calls.push(`setPage ${mesh} ${page} ${at ? at.word : "none"}`);
    }
    removeMesh(mesh: number): void {
      this.calls.push(`removeMesh ${mesh}`);
    }
    addInstance(): number | null {
      return this.instanceCount++;
    }
    setInstance(i: number): void {
      this.calls.push(`setInstance ${i}`);
    }
    setInstanceBins(i: number): void {
      this.calls.push(`setInstanceBins ${i}`);
    }
    removeInstance(i: number): void {
      this.calls.push(`removeInstance ${i}`);
    }
    addView(kind: string): number | null {
      if (this.viewCount >= this.capacities.views) return null;
      this.calls.push(`addView ${kind}`);
      return this.viewCount++;
    }
    setView(view: number, state: unknown): void {
      this.views[view] = state;
    }
    removeView(view: number): void {
      this.calls.push(`removeView ${view}`);
    }
    upload(): boolean {
      this.calls.push("upload");
      return false;
    }
    dispose(): void {
      this.calls.push("dispose");
    }
  }

  class FakePool {
    version = 0;
    usedBytes = 0;
    buffer: Buffer;
    readonly removed: number[] = [];
    constructor(
      device: Device,
      readonly capacityBytes: number,
    ) {
      this.buffer = device.createBuffer({ size: 64, usage: 0, label: "pool" });
      state.pools.push(this);
    }
    addPage(bytes: Uint8Array): { word: number; words: number } | null {
      if (this.usedBytes + bytes.byteLength > this.capacityBytes) return null;
      const page = { word: this.usedBytes / 4, words: bytes.byteLength / 4 };
      this.usedBytes += bytes.byteLength;
      return page;
    }
    removePage(page: { word: number }): void {
      this.removed.push(page.word);
    }
    dispose(): void {}
  }
  return { state, FakeTables, FakePool };
});

vi.mock("./tables", () => ({ ClusterTables: fakes.FakeTables }));
vi.mock("./pool", () => ({ ClusterPool: fakes.FakePool }));

const { createClusterScene } = await import("./culling");

/** A device that keeps its buffers' bytes and counts what it makes. */
function fakeDevice() {
  const buffers: FakeBuffer[] = [];
  const made = { buffers: 0, modules: 0, layouts: 0, pipelineLayouts: 0, pipelines: 0, groups: 0, encoders: 0 };
  let loseDevice = () => {};
  const device = {
    createBuffer: ({ size, usage, label }: { size: number; usage: number; label: string }) => {
      made.buffers++;
      const b: FakeBuffer = { label, size, usage, bytes: new Uint8Array(size), destroyed: false, destroy: () => void (b.destroyed = true) };
      buffers.push(b);
      return b;
    },
    createShaderModule: ({ label }: { label: string }) => (made.modules++, { label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: { entries: unknown[] }) => (made.layouts++, { entries: d.entries }),
    createPipelineLayout: (d: { bindGroupLayouts: unknown[] }) => (made.pipelineLayouts++, d),
    createComputePipeline: (d: { label: string; layout: unknown }) => (made.pipelines++, { label: d.label, layout: d.layout }),
    createBindGroup: (d: { layout: unknown; entries: { binding: number; resource: { buffer: FakeBuffer; size?: number } }[] }) => (made.groups++, d),
    createCommandEncoder: () => (made.encoders++, {}),
    queue: {
      writeBuffer: (b: FakeBuffer, offset: number, data: ArrayBufferLike, from = 0, size?: number) => b.bytes.set(new Uint8Array(data, from, size), offset),
    },
    lost: new Promise((resolve) => (loseDevice = () => resolve(undefined))),
  } as unknown as GpuDevice;
  const total = () => Object.values(made).reduce((a, b) => a + b, 0);
  return { device, buffers, made, total, lose: () => loseDevice() };
}

/** Commands that write at once and run `submitted` work when asked. */
function fakeCommands(): GpuCommands & { flush(): void } {
  const later: (() => void)[] = [];
  return {
    record: () => {},
    write: (buffer, offset, bytes) => (buffer as FakeBuffer).bytes.set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), offset),
    submitted: (done) => void later.push(done),
    flush: () => later.splice(0).forEach((d) => d()),
  };
}

type Op =
  | { op: "pipeline"; label: string }
  | { op: "group"; index: number; group: { layout: unknown; entries: { binding: number; resource: { buffer: FakeBuffer; size?: number } }[] }; offsets?: readonly number[] }
  | { op: "dispatch"; x: number; y: number }
  | { op: "indirect"; buffer: FakeBuffer; offset: number }
  | { op: "end" };

/** An encoder whose compute passes log what they record. */
function fakeEncoder() {
  const ops: Op[] = [];
  let passes = 0;
  const pass = {
    setPipeline: (p: { label: string }) => ops.push({ op: "pipeline", label: p.label }),
    setBindGroup: (index: number, group: Extract<Op, { op: "group" }>["group"], offsets?: readonly number[]) => ops.push({ op: "group", index, group, offsets: offsets ? [...offsets] : undefined }),
    dispatchWorkgroups: (x: number, y = 1) => ops.push({ op: "dispatch", x, y }),
    dispatchWorkgroupsIndirect: (buffer: FakeBuffer, offset: number) => ops.push({ op: "indirect", buffer, offset }),
    end: () => ops.push({ op: "end" }),
  };
  const encoder = { beginComputePass: () => (passes++, pass) } as unknown as GpuEncoder;
  return { ops, encoder, passes: () => passes };
}

const CAPACITIES: ClusterCapacities = { instances: 100, clusters: 1000, nodes: 100, groups: 100, bins: 300, binMapEntries: 400, views: 3, visibleClusters: 2048, queueItems: 512, poolBytes: 1 << 20 };

/** A mesh whose BVH is `depth` levels deep (a chain of inner nodes, a leaf beside each) and has `pages` pages of `pageBytes` bytes. */
function mesh(depth: number, pages = 2, pageBytes = 64): ClusterMesh {
  const children = new Uint32Array(depth * 8).fill(0xffffffff);
  for (let n = 0; n < depth; n++) {
    children[n * 8] = 0x80000000 | n;
    if (n + 1 < depth) children[n * 8 + 1] = n + 1;
  }
  return {
    bvh: { count: depth, children, boxes: new Float32Array(depth * 48), spheres: new Float32Array(depth * 32), errors: new Float32Array(depth * 8) },
    // Every page a root (no dependencies), so all are placed at once.
    pages: { count: pages, byteOffset: Uint32Array.from({ length: pages }, (_, i) => i * pageBytes), byteLength: new Uint32Array(pages).fill(pageBytes), level: new Uint8Array(pages), dependencyStart: new Uint32Array(pages + 1), dependencies: new Uint32Array(0) },
    groups: { count: 1, page: new Uint32Array(1) },
    pageBytes: new Uint8Array(pages * pageBytes),
  } as unknown as ClusterMesh;
}

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function viewState(pyramid: GpuBuffer | null): ClusterViewState {
  return { planes: [1, 0, 0, 5], clip: identity, eye: [0, 0, 0], orthographic: false, pixelScale: 500, pixelError: 1, near: 0.1, minSize: 0, layers: 1, pyramid: pyramid ? { buffer: pyramid, clip: identity } : null };
}

function setup(capacities = CAPACITIES) {
  fakes.state.tables.length = fakes.state.pools.length = 0;
  fakes.state.refuseMesh = false;
  const gpu = fakeDevice();
  const commands = fakeCommands();
  const scene = createClusterScene(gpu.device, commands, { capacities });
  const tables = fakes.state.tables.at(-1)!;
  const pool = fakes.state.pools.at(-1)!;
  const pyramid = gpu.device.createBuffer({ size: 16, usage: 0, label: "pyramid" }) as FakeBuffer;
  const own = (name: string) => gpu.buffers.filter((b) => b.label === `cluster ${name}`).at(-1)!;
  return { ...gpu, commands, scene, tables, pool, pyramid, own };
}

/** One frame of `view`: set, upload, encode. */
function frame(s: ReturnType<typeof setup>, view: number, state: ClusterViewState) {
  const enc = fakeEncoder();
  s.scene.setView(view, state);
  s.scene.upload();
  s.scene.encodeEarly(enc.encoder, view);
  return enc;
}

/** The kernel each pipeline label belongs to. */
const KERNELS: readonly ClusterKernelSpec[] = [CLEAR_KERNEL, ARM_KERNEL, INSTANCES_KERNEL, BVH_KERNEL, CLUSTERS_KERNEL, BIN_COUNT_KERNEL, BIN_PREFIX_KERNEL, BIN_SCATTER_KERNEL];
const kernelOf = (label: string) => KERNELS.find((k) => k.label === label)!;

/** Each step's kernel label, its group-0 offset and its dispatch (direct `[x, y]` or indirect byte offset). */
function steps(ops: readonly Op[]) {
  const out: { kernel: string; offset: number | undefined; dispatch: string }[] = [];
  let kernel = "", offset: number | undefined;
  for (const o of ops) {
    if (o.op === "pipeline") kernel = o.label;
    else if (o.op === "group" && o.index === 0) offset = o.offsets?.[0];
    else if (o.op === "dispatch") out.push({ kernel, offset, dispatch: `${o.x}x${o.y}` });
    else if (o.op === "indirect") out.push({ kernel, offset, dispatch: `@${o.offset}` });
  }
  return out;
}

const SLOT = 256;
const VIEW_SLOTS = 11 * SLOT;
/** Queue headers a view has, and the queues whose items are in the items buffer. */
const PER_VIEW = 8, ITEM_QUEUES = 6;
/** The queues by name (`kernels/shared.ts`'s `QUEUES`). */
const Q = { NODES_A: 0, NODES_B: 1, CLUSTERS: 2, LATE_INSTANCES: 3, LATE_NODES: 4, LATE_CLUSTERS: 5, VISIBLE: 6, LATE_VISIBLE: 7 };
/** Byte offset of view `v`'s queue `q` dispatch arguments. */
const dispatchAt = (v: number, q: number) => ((v * PER_VIEW + q) * QUEUE.WORDS + QUEUE.DISPATCH_X) * 4;

describe("the cluster scene's culling (ADR 0781 §4)", () => {
  it("binds every kernel's buffers by the names its WGSL declares", () => {
    const s = setup();
    const m = s.scene.addMesh(mesh(2))!;
    s.scene.addInstance(m);
    const view = s.scene.addView("camera")!;
    const { ops } = frame(s, view, viewState(s.pyramid));

    let kernel: ClusterKernelSpec | null = null;
    const seen = new Set<string>();
    for (const o of ops) {
      if (o.op === "pipeline") kernel = kernelOf(o.label);
      if (o.op !== "group") continue;
      seen.add(kernel!.label);
      const wanted = kernel!.bindings.filter((b) => b.group === o.index);
      expect(o.group.entries.map((e) => e.binding)).toEqual(wanted.map((b) => b.binding));
      for (const b of wanted) {
        const entry = o.group.entries.find((e) => e.binding === b.binding)!;
        const label = entry.resource.buffer.label;
        if (b.name === "pyramid") expect(label).toBe("pyramid");
        else expect(label.split(" ")[1]).toBe(b.name);
        // The WGSL declares it at that number.
        expect(kernel!.code).toContain(`@group(${b.group}) @binding(${b.binding}) var<${b.kind === "uniform" ? "uniform" : `storage, ${b.kind === "read" ? "read" : "read_write"}`}> ${b.name}:`);
        if (b.kind === "uniform") expect(entry.resource.size).toBe(36); // `PARAMS.WORDS` × 4: eight words and the marks' first
      }
    }
    expect([...seen].sort()).toEqual(KERNELS.map((k) => k.label).sort());
  });

  it("binds a placeholder pyramid for a view without one, and the view's own when it has one", () => {
    const s = setup();
    s.scene.addInstance(s.scene.addMesh(mesh(1))!);
    const a = s.scene.addView("camera")!;
    const b = s.scene.addView("shadow")!;
    const pyramidOf = (ops: Op[]) => ops.flatMap((o) => (o.op === "group" && o.index === 1 ? [o.group.entries[0]!.resource.buffer.label] : []));
    expect(new Set(pyramidOf(frame(s, a, viewState(s.pyramid)).ops))).toEqual(new Set(["pyramid"]));
    expect(new Set(pyramidOf(frame(s, b, viewState(null)).ops))).toEqual(new Set(["cluster pyramid"]));
    expect(s.tables.views[a]).toMatchObject({ pyramid: { buffer: s.pyramid } });
    expect(s.tables.views[b]).toMatchObject({ pyramid: null });
  });

  it("writes each view's parameter rows and queue headers once, at their regions", () => {
    const s = setup();
    const params = new Uint32Array(s.own("params").bytes.buffer);
    const { bins, views, queueItems, visibleClusters } = CAPACITIES;
    expect(s.own("params").size).toBe(views * VIEW_SLOTS);
    for (let v = 0; v < views; v++) {
      const row = (slot: number) => [...params.slice((v * VIEW_SLOTS + slot * SLOT) / 4, (v * VIEW_SLOTS + slot * SLOT) / 4 + 8)];
      // Every slot's marks word: the marks follow every view's counters.
      for (let slot = 0; slot <= 10; slot++) expect(params[(v * VIEW_SLOTS + slot * SLOT) / 4 + 8]).toBe(views * COUNTERS.WORDS);
      const none = 0xffffffff, first = v * PER_VIEW;
      // view, first queue, read, write, lanes, bins, first bin, phase (early 0, late 1, merge 2)
      expect(row(0)).toEqual([v, first, Q.NODES_A, Q.NODES_B, 8, bins, v * bins, 0]);
      expect(row(1)).toEqual([v, first, Q.NODES_B, Q.NODES_A, 8, bins, v * bins, 0]);
      expect(row(2)).toEqual([v, first, Q.CLUSTERS, none, 1, bins, v * bins, 0]);
      expect(row(3)).toEqual([v, first, Q.VISIBLE, none, 1, bins, v * bins, 0]);
      expect(row(4)).toEqual([v, first, Q.LATE_INSTANCES, none, 1, bins, v * bins, 1]);
      expect(row(5)).toEqual([v, first, Q.LATE_NODES, Q.NODES_A, 8, bins, v * bins, 1]);
      expect(row(6)).toEqual([v, first, Q.NODES_A, Q.NODES_B, 8, bins, v * bins, 1]);
      expect(row(7)).toEqual([v, first, Q.NODES_B, Q.NODES_A, 8, bins, v * bins, 1]);
      expect(row(8)).toEqual([v, first, Q.LATE_CLUSTERS, none, 1, bins, v * bins, 1]);
      expect(row(9)).toEqual([v, first, Q.LATE_VISIBLE, none, 1, bins, v * bins, 1]);
      expect(row(10)).toEqual([v, first, Q.VISIBLE, none, 1, bins, v * bins, 2]);
    }
    const headers = new Uint32Array(s.own("queues").bytes.buffer);
    const header = (v: number, q: number) => [headers[(v * PER_VIEW + q) * QUEUE.WORDS + QUEUE.FIRST], headers[(v * PER_VIEW + q) * QUEUE.WORDS + QUEUE.CAPACITY]];
    for (let v = 0; v < views; v++) {
      for (let q = 0; q < ITEM_QUEUES; q++) expect(header(v, q)).toEqual([(v * ITEM_QUEUES + q) * queueItems, queueItems]);
      expect(header(v, Q.VISIBLE)).toEqual([v * visibleClusters, visibleClusters]);
      // The late list starts in the same region, with no room until the late phase places it after the early one.
      expect(header(v, Q.LATE_VISIBLE)).toEqual([v * visibleClusters, 0]);
    }
    expect(s.own("queues").size).toBe(views * PER_VIEW * QUEUE.WORDS * 4);
    expect(s.own("items").size).toBe(views * ITEM_QUEUES * queueItems * 8);
    expect(s.own("candidates").size).toBe(views * visibleClusters * VISIBLE.WORDS * 4);
    expect(s.own("visible").size).toBe(views * visibleClusters * VISIBLE.WORDS * 4);
    expect(s.own("bins").size).toBe(views * bins * BIN.WORDS * 4);
    // Each view's counters, then the streaming marks: two words for each 32 groups (100 groups: 4 × 2).
    expect(s.own("counters").size).toBe((views * COUNTERS.WORDS + 8) * 4);
  });

  it("puts each view's and bin's draw arguments at argsOffset, in a buffer draws can read indirectly", () => {
    const s = setup();
    const v0 = s.scene.addView("camera")!;
    const v1 = s.scene.addView("camera")!;
    const b0 = s.scene.addBin()!;
    const b1 = s.scene.addBin()!;
    expect(s.scene.argsOffset(v0, b0)).toBe(0);
    expect(s.scene.argsOffset(v0, b1)).toBe(DRAW_ARGS.WORDS * 4);
    expect(s.scene.argsOffset(v1, b1)).toBe((CAPACITIES.bins + 1) * DRAW_ARGS.WORDS * 4);
    const args = s.own("args");
    expect(s.scene.buffers.args).toBe(args);
    expect(args.usage & 0x0100).toBe(0x0100);
    expect(args.size).toBe(CAPACITIES.views * CAPACITIES.bins * DRAW_ARGS.WORDS * 4);
    expect(s.scene.buffers.visible).toBe(s.own("visible"));
    expect(s.scene.buffers.pool).toBe(s.pool.buffer);
    expect(s.scene.buffers.clusters).toBe(s.tables.buffers.clusters);
    expect(s.scene.buffers.instances).toBe(s.tables.buffers.instances);
    expect(CLUSTER_DRAW_VERTICES).toBe(384);
  });

  it("hands out bins up to the capacity and reuses released ones", () => {
    const s = setup({ ...CAPACITIES, bins: 2 });
    const a = s.scene.addBin(), b = s.scene.addBin();
    expect([a, b]).toEqual([0, 1]);
    expect(s.scene.addBin()).toBeNull();
    s.scene.removeBin(a!);
    expect(s.scene.addBin()).toBe(a);
  });

  it("records a view's passes in order: clear, instances, a BVH level per level of the deepest mesh, clusters, binning", () => {
    const s = setup();
    const m = s.scene.addMesh(mesh(3))!;
    for (let i = 0; i < 130; i++) s.scene.addInstance(m);
    s.scene.addView("camera");
    const view = s.scene.addView("camera")!;
    const enc = frame(s, view, viewState(s.pyramid));
    const base = view * VIEW_SLOTS;
    const dispatch = `@${dispatchAt(view, 0)}`, other = `@${dispatchAt(view, 1)}`;
    expect(steps(enc.ops)).toEqual([
      { kernel: "mycoClusterClear", offset: base, dispatch: `${Math.ceil(CAPACITIES.bins / 64)}x1` },
      { kernel: "mycoClusterInstances", offset: base, dispatch: "3x1" },
      { kernel: "mycoClusterArm", offset: base, dispatch: "1x1" },
      { kernel: "mycoClusterBvh", offset: base, dispatch },
      { kernel: "mycoClusterArm", offset: base + SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBvh", offset: base + SLOT, dispatch: other },
      { kernel: "mycoClusterArm", offset: base, dispatch: "1x1" },
      { kernel: "mycoClusterBvh", offset: base, dispatch },
      { kernel: "mycoClusterArm", offset: base + 2 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterClusters", offset: base + 2 * SLOT, dispatch: `@${dispatchAt(view, Q.CLUSTERS)}` },
      { kernel: "mycoClusterArm", offset: base + 3 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBinCount", offset: base + 3 * SLOT, dispatch: `@${dispatchAt(view, Q.VISIBLE)}` },
      { kernel: "mycoClusterBinPrefix", offset: base + 3 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBinScatter", offset: base + 3 * SLOT, dispatch: `@${dispatchAt(view, Q.VISIBLE)}` },
    ]);
    expect(enc.passes()).toBe(1);
    expect(enc.ops.at(-1)).toEqual({ op: "end" });
    // Every indirect dispatch reads the dispatch buffer, which no kernel binds read-write but the arm.
    for (const o of enc.ops) if (o.op === "indirect") expect(o.buffer).toBe(s.own("dispatch"));
  });

  it("records the late phase after an early one tested a pyramid: late instances, the BVH from the deferred nodes, late clusters, their binning", () => {
    const s = setup();
    const m = s.scene.addMesh(mesh(3))!;
    s.scene.addInstance(m);
    s.scene.addView("camera");
    const view = s.scene.addView("camera")!;
    frame(s, view, viewState(s.pyramid));
    const rebuilt = s.device.createBuffer({ size: 16, usage: 0, label: "rebuilt pyramid" }) as FakeBuffer;
    const late = fakeEncoder();
    s.scene.encodeLate(late.encoder, view, rebuilt);
    const base = view * VIEW_SLOTS;
    const at = (q: number) => `@${dispatchAt(view, q)}`;
    expect(steps(late.ops)).toEqual([
      { kernel: "mycoClusterClear", offset: base + 4 * SLOT, dispatch: `${Math.ceil(CAPACITIES.bins / 64)}x1` },
      { kernel: "mycoClusterArm", offset: base + 4 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterInstances", offset: base + 4 * SLOT, dispatch: at(Q.LATE_INSTANCES) },
      // Level 0 drains the deferred nodes and the late instances' roots into A; then A and B swap.
      { kernel: "mycoClusterArm", offset: base + 5 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBvh", offset: base + 5 * SLOT, dispatch: at(Q.LATE_NODES) },
      { kernel: "mycoClusterArm", offset: base + 6 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBvh", offset: base + 6 * SLOT, dispatch: at(Q.NODES_A) },
      { kernel: "mycoClusterArm", offset: base + 7 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBvh", offset: base + 7 * SLOT, dispatch: at(Q.NODES_B) },
      { kernel: "mycoClusterArm", offset: base + 8 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterClusters", offset: base + 8 * SLOT, dispatch: at(Q.LATE_CLUSTERS) },
      { kernel: "mycoClusterArm", offset: base + 9 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBinCount", offset: base + 9 * SLOT, dispatch: at(Q.LATE_VISIBLE) },
      { kernel: "mycoClusterBinPrefix", offset: base + 9 * SLOT, dispatch: "1x1" },
      { kernel: "mycoClusterBinScatter", offset: base + 9 * SLOT, dispatch: at(Q.LATE_VISIBLE) },
    ]);
    expect(late.passes()).toBe(1);
    // The culling kernels test the pyramid rebuilt from the early draws, not the one the early phase was given.
    const pyramids = new Set(late.ops.flatMap((o) => (o.op === "group" && o.index === 1 ? [o.group.entries[0]!.resource.buffer.label] : [])));
    expect(pyramids).toEqual(new Set(["rebuilt pyramid"]));
    // Once a frame: a second late phase records nothing.
    const again = fakeEncoder();
    s.scene.encodeLate(again.encoder, view, rebuilt);
    expect(again.passes()).toBe(0);
  });

  it("merges the phases after the late one: the visible list covers both and is binned again, once", () => {
    const s = setup();
    s.scene.addInstance(s.scene.addMesh(mesh(2))!);
    const view = s.scene.addView("camera")!;
    frame(s, view, viewState(s.pyramid));
    // Before the late phase there is nothing to merge: the early arguments draw everything.
    const early = fakeEncoder();
    s.scene.encodeMerge(early.encoder, view);
    expect(early.passes()).toBe(0);
    s.scene.encodeLate(fakeEncoder().encoder, view, s.pyramid);
    const merge = fakeEncoder();
    s.scene.encodeMerge(merge.encoder, view);
    const base = view * VIEW_SLOTS + 10 * SLOT;
    expect(steps(merge.ops)).toEqual([
      { kernel: "mycoClusterClear", offset: base, dispatch: `${Math.ceil(CAPACITIES.bins / 64)}x1` },
      { kernel: "mycoClusterArm", offset: base, dispatch: "1x1" },
      { kernel: "mycoClusterBinCount", offset: base, dispatch: `@${dispatchAt(view, Q.VISIBLE)}` },
      { kernel: "mycoClusterBinPrefix", offset: base, dispatch: "1x1" },
      { kernel: "mycoClusterBinScatter", offset: base, dispatch: `@${dispatchAt(view, Q.VISIBLE)}` },
    ]);
    const again = fakeEncoder();
    s.scene.encodeMerge(again.encoder, view);
    expect(again.passes()).toBe(0);
    // The next frame starts over: its late phase records again.
    frame(s, view, viewState(s.pyramid));
    const next = fakeEncoder();
    s.scene.encodeLate(next.encoder, view, s.pyramid);
    expect(next.passes()).toBe(1);
  });

  it("records no late phase nor merge for a view culled without a pyramid (occlusion off, an orthographic view, the first frame)", () => {
    const s = setup();
    s.scene.addInstance(s.scene.addMesh(mesh(2))!);
    const camera = s.scene.addView("camera")!;
    const shadow = s.scene.addView("shadow")!;
    frame(s, camera, viewState(null));
    frame(s, shadow, { ...viewState(null), orthographic: true });
    for (const view of [camera, shadow]) {
      const enc = fakeEncoder();
      s.scene.encodeLate(enc.encoder, view, s.pyramid);
      s.scene.encodeMerge(enc.encoder, view);
      expect(enc.passes()).toBe(0);
    }
    // A pyramid the next frame: the late phase follows.
    frame(s, camera, viewState(s.pyramid));
    const enc = fakeEncoder();
    s.scene.encodeLate(enc.encoder, camera, s.pyramid);
    expect(enc.passes()).toBe(1);
  });

  it("keeps each view's phases apart", () => {
    const s = setup();
    s.scene.addInstance(s.scene.addMesh(mesh(1))!);
    const a = s.scene.addView("camera")!;
    const b = s.scene.addView("camera")!;
    frame(s, a, viewState(s.pyramid));
    frame(s, b, viewState(null));
    const late = fakeEncoder();
    s.scene.encodeLate(late.encoder, b, s.pyramid);
    expect(late.passes()).toBe(0);
    s.scene.encodeLate(late.encoder, a, s.pyramid);
    expect(late.passes()).toBe(1);
    // Every step of view a's late phase uses its own parameter slots.
    for (const step of steps(late.ops)) expect(Math.floor(step.offset! / VIEW_SLOTS)).toBe(a);
    // A view removed between its phases records neither.
    frame(s, b, viewState(s.pyramid));
    s.scene.removeView(b);
    const gone = fakeEncoder();
    s.scene.encodeLate(gone.encoder, b, s.pyramid);
    s.scene.encodeMerge(gone.encoder, b);
    expect(gone.passes()).toBe(0);
  });

  it("follows the deepest mesh's BVH as meshes come and go", () => {
    const s = setup();
    const levels = () => steps(frame(s, view, viewState(null)).ops).filter((x) => x.kernel === "mycoClusterBvh").length;
    const view = s.scene.addView("shadow")!;
    expect(levels()).toBe(0);
    const shallow = s.scene.addMesh(mesh(2))!;
    expect(levels()).toBe(2);
    const deep = s.scene.addMesh(mesh(5))!;
    expect(levels()).toBe(5);
    s.scene.removeMesh(deep);
    expect(levels()).toBe(2);
    s.scene.removeMesh(shallow);
    expect(levels()).toBe(0);
  });

  it("puts a mesh's pages in the pool and their places in the tables, or refuses it whole", () => {
    const s = setup({ ...CAPACITIES, poolBytes: 200 });
    const m = s.scene.addMesh(mesh(1, 2, 64))!;
    expect(s.tables.calls.filter((c) => c.startsWith("setPage"))).toEqual(["setPage 0 0 0", "setPage 0 1 16"]);
    // Too big for what's left: its pages are given back and its records removed.
    expect(s.scene.addMesh(mesh(1, 2, 64))).toBeNull();
    expect(s.pool.removed).toEqual([32]);
    expect(s.tables.calls).toContain("removeMesh 1");
    s.scene.removeMesh(m);
    expect(s.pool.removed).toEqual([32, 0, 16]);
    fakes.state.refuseMesh = true;
    expect(s.scene.addMesh(mesh(1))).toBeNull();
  });

  it("streams pages (T18): a range-read mesh's roots land at an upload; an in-memory mesh fills only the budget", async () => {
    const s = setup();
    // A mesh read by range: its root page is fetched and placed at the first upload after it lands.
    let land: (bytes: Uint8Array) => void = () => {};
    const ranged = { ...mesh(1, 1, 64), pageBytes: null } as ClusterMesh;
    const id = s.scene.addMesh(ranged, { read: (_page, tag, landed) => (land = (bytes) => landed(tag, bytes)) })!;
    s.scene.upload();
    expect(s.tables.calls.filter((c) => c.startsWith("setPage"))).toEqual([]);
    land(new Uint8Array(64));
    s.scene.upload();
    expect(s.tables.calls.filter((c) => c.startsWith("setPage"))).toEqual([`setPage ${id} 0 0`]);
    // Given no source, a mesh opened by range streams from its own `pageSource`.
    const own = s.scene.addMesh({ ...ranged, pageSource: { read: (_page, tag, landed) => landed(tag, new Uint8Array(64)) } })!;
    s.scene.upload();
    expect(s.tables.calls.filter((c) => c.startsWith(`setPage ${own} 0 `))).toHaveLength(1);

    // An in-memory mesh whose page 1 refines page 0, under a 100-byte budget: only the root goes in.
    const t = setup();
    const scene = createClusterScene(t.device, t.commands, { capacities: CAPACITIES, budgetBytes: 100 });
    const tables = fakes.state.tables.at(-1)!;
    const two = mesh(1, 2, 64);
    const pages = { ...two.pages, level: Uint8Array.of(1, 0), dependencyStart: Uint32Array.of(0, 0, 1), dependencies: Uint32Array.of(0) };
    scene.addMesh({ ...two, pages } as ClusterMesh);
    expect(tables.calls.filter((c) => c.startsWith("setPage"))).toEqual(["setPage 0 0 0"]);
    // A larger budget lets streaming fetch it when wanted; the budget alone loads nothing.
    scene.setMemoryBudget(1 << 20);
    scene.upload();
    expect(tables.calls.filter((c) => c.startsWith("setPage"))).toEqual(["setPage 0 0 0"]);
  });

  it("rebuilds the kernels' bind groups only when the tables' buffers change", () => {
    const s = setup();
    s.scene.addInstance(s.scene.addMesh(mesh(2))!);
    const view = s.scene.addView("camera")!;
    frame(s, view, viewState(s.pyramid));
    const groups = s.made.groups;
    frame(s, view, viewState(s.pyramid));
    expect(s.made.groups).toBe(groups);
    const version = s.scene.buffers.version;
    s.tables.version++;
    const enc = frame(s, view, viewState(s.pyramid));
    expect(s.made.groups - groups).toBe(KERNELS.length);
    expect(s.scene.buffers.version).toBeGreaterThan(version);
    // The new groups are the ones bound.
    const bound = new Set(enc.ops.flatMap((o) => (o.op === "group" && o.index === 0 ? [o.group] : [])));
    expect(bound.size).toBe(KERNELS.length);
    // The pool's buffer isn't bound by a kernel: its version moves the draw buffers' only.
    s.pool.version++;
    frame(s, view, viewState(s.pyramid));
    expect(s.made.groups - groups).toBe(KERNELS.length);
    expect(s.scene.buffers.version).toBeGreaterThan(version + 1);
  });

  it("makes nothing on the device in a steady frame", () => {
    const s = setup();
    const m = s.scene.addMesh(mesh(3))!;
    const instance = s.scene.addInstance(m)!;
    const camera = s.scene.addView("camera")!;
    const shadow = s.scene.addView("shadow")!;
    const camState = viewState(s.pyramid), shadowState = viewState(null);
    const run = () => {
      frame(s, camera, camState);
      frame(s, shadow, shadowState);
      const late = fakeEncoder();
      s.scene.encodeLate(late.encoder, camera, s.pyramid);
      s.scene.encodeMerge(late.encoder, camera);
      expect(late.passes()).toBe(2);
    };
    run();
    const made = s.total();
    for (let i = 0; i < 5; i++) run();
    expect(s.total()).toBe(made);
    expect(s.tables.calls.filter((c) => c === "upload")).toHaveLength(6 * 2);
    s.scene.setInstance(instance, { world: identity, previous: identity, scaleOffset: [1, 1, 0, 0], casts: true, occludable: true, hidden: false, mirrored: false, layers: 1 });
    expect(s.tables.calls).toContain(`setInstance ${instance}`);
  });

  it("compiles each kernel once, and reports no errors when they compile", async () => {
    const s = setup();
    expect(s.made.modules).toBe(KERNELS.length);
    expect(s.made.pipelines).toBe(KERNELS.length);
    await expect(s.scene.compiled).resolves.toEqual([]);
  });

  it("declares each kernel's parameters in the words the scene writes them", () => {
    const fields = ["view", "firstQueue", "read", "write", "lanes", "bins", "firstBin", "phase", "marks"];
    for (const k of KERNELS) {
      const struct = /struct ClusterParams \{([^}]*)\}/.exec(k.code)![1]!;
      expect(struct.split(",").map((f) => f.split(":")[0]!.trim()).filter(Boolean)).toEqual(fields);
    }
  });

  it("records nothing once the device is lost", async () => {
    const s = setup();
    s.scene.addInstance(s.scene.addMesh(mesh(1))!);
    const view = s.scene.addView("camera")!;
    frame(s, view, viewState(s.pyramid));
    s.lose();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.scene.lost).toBe(true);
    const enc = frame(s, view, viewState(s.pyramid));
    s.scene.encodeLate(enc.encoder, view, s.pyramid);
    s.scene.encodeMerge(enc.encoder, view);
    expect(enc.passes()).toBe(0);
    expect(s.scene.addMesh(mesh(1))).toBeNull();
  });

  it("gives each view one counters object, zeros until read back", () => {
    const s = setup();
    const view = s.scene.addView("camera")!;
    const c = s.scene.counters(view);
    expect(c).toEqual({ visibleInstances: 0, visibleClusters: 0, triangles: 0, testedClusters: 0, droppedNodes: 0, droppedClusters: 0, droppedVisible: 0 });
    expect(s.scene.counters(view)).toBe(c);
  });

  it("destroys its own buffers once recorded work is submitted, and disposes the pool and the tables", () => {
    const s = setup();
    s.scene.dispose();
    expect(s.tables.calls).toContain("dispose");
    expect(s.own("args").destroyed).toBe(false);
    s.commands.flush();
    for (const name of ["params", "queues", "dispatch", "items", "candidates", "visible", "bins", "args", "counters", "pyramid"]) expect(s.own(name).destroyed).toBe(true);
  });

  it("refuses capacities past the visible slots the id can address", () => {
    const gpu = fakeDevice();
    expect(() => createClusterScene(gpu.device, fakeCommands(), { capacities: { ...CAPACITIES, views: 4, visibleClusters: 1 << 24 } })).toThrow(/visible/);
  });
});
