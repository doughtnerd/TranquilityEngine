import { describe, expect, it } from "vitest";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { CULLED, GpuCulling, PYRAMID_KERNEL } from "./gpuCulling";

interface FakeBuffer extends GpuBuffer {
  label: string;
  bytes: Uint8Array;
  destroyed: boolean;
}

/** A device that keeps what's written to its buffers, and the writes since `writes` was last emptied. */
function fakeDevice() {
  const buffers: FakeBuffer[] = [];
  const writes: { label: string; offset: number; bytes: number }[] = [];
  const device = {
    createBuffer: ({ size, label }: { size: number; label: string }) => {
      const b: FakeBuffer = { label, bytes: new Uint8Array(size), destroyed: false, destroy: () => void (b.destroyed = true) };
      buffers.push(b);
      return b;
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => ({}),
    createBindGroup: ({ entries }: { entries: unknown[] }) => ({ entries }),
    queue: {
      writeBuffer: (b: FakeBuffer, offset: number, data: ArrayBuffer | ArrayBufferView, from = 0, size?: number) => {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data, from, size);
        b.bytes.set(bytes, offset);
        writes.push({ label: b.label, offset, bytes: bytes.length });
      },
    },
  } as unknown as GpuDevice;
  const live = (label: string) => buffers.filter((b) => b.label === label && !b.destroyed).at(-1)!;
  return { device, writes, live };
}

function encoder() {
  const passes: number[] = [];
  const e = { beginComputePass: () => (passes.push(0), { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups: () => void passes[passes.length - 1]!++, end() {} }) };
  return { passes, encoder: e as unknown as GpuEncoder };
}

function setup() {
  const gpu = fakeDevice();
  const later: (() => void)[] = [];
  let replaced = 0;
  const culling = new GpuCulling(gpu.device, () => replaced++, (done) => later.push(done));
  const frame = encoder();
  const u32 = (label: string) => new Uint32Array(gpu.live(label).bytes.buffer);
  const matrix = new Float32Array(16);
  const place = (instance: number, x = 0) => culling.setInstance(instance, matrix, matrix, [1, 1, 0, 0], 0, [x, 0, 0, x + 1, 1, 1], true);
  return { ...gpu, culling, frame, later, u32, place, replaced: () => replaced };
}

const PLANES = [1, 0, 0, 5];

describe("GPU culling's lists (ADR 0740)", () => {
  it("gives each range of a draw its indirect arguments, and the instances of its list", () => {
    const { culling, frame, u32, place } = setup();
    const view = culling.addView();
    culling.setView(view, PLANES, null, null);
    const draw = culling.addDraw(view, [{ start: 0, count: 36 }, { start: 36, count: 12 }]);
    const instances = [culling.addInstance(), culling.addInstance()];
    instances.forEach((i) => place(i));
    culling.setItems(draw, instances);
    culling.encode(frame.encoder);

    const second = culling.argsOf(draw, 36, 12) / 4;
    expect([...u32("culled draws").slice(second, second + 5)]).toEqual([12, 0, 36, 0, 0]);
    const items = u32("culling items"), at = draw.items.offset * 2;
    expect([...items.slice(at, at + 4)]).toEqual([instances[0], draw.index, instances[1], draw.index]);
    // Whatever isn't listed is empty, to the end of the buffer.
    for (let i = at + 4; i < items.length; i += 2) expect(items[i]).toBe(0xffffffff);
  });

  it("records nothing while nothing changed, and uploads only the instances that did", () => {
    const { culling, frame, writes, place } = setup();
    const view = culling.addView();
    culling.setView(view, PLANES, null, null);
    const draw = culling.addDraw(view, [{ start: 0, count: 3 }]);
    const instances = Array.from({ length: 60 }, () => culling.addInstance());
    instances.forEach((i) => place(i));
    culling.setItems(draw, instances);
    culling.encode(frame.encoder);
    expect(frame.passes).toHaveLength(1);

    culling.setItems(draw, instances);
    culling.encode(frame.encoder);
    expect(frame.passes).toHaveLength(1);

    writes.length = 0;
    place(instances[2]!, 4);
    place(instances[50]!, 4);
    culling.encode(frame.encoder);
    expect(frame.passes).toHaveLength(2);
    expect(writes.map((w) => w.label)).toEqual(["culling instances", "culling instances"]);
    expect(writes[0]!.bytes + writes[1]!.bytes).toBeLessThan(writes[1]!.offset / 20);
  });

  it("changes one item of a draw, the others as they are, and uploads only that item; nothing when it is already so", () => {
    const { culling, frame, writes, u32, place } = setup();
    const view = culling.addView();
    culling.setView(view, PLANES, null, null);
    const draw = culling.addDraw(view, [{ start: 0, count: 3 }]);
    const instances = Array.from({ length: 40 }, () => culling.addInstance());
    instances.forEach((i) => place(i));
    culling.setItems(draw, [...instances.slice(0, 30), 0xffffffff, 0xffffffff]);
    culling.encode(frame.encoder);

    writes.length = 0;
    culling.setItem(draw, 30, instances[35]!); // into a hole
    culling.setItem(draw, 4, 0xffffffff); // one that leaves
    culling.setItem(draw, 7, instances[7]!); // as it is
    culling.encode(frame.encoder);
    expect(frame.passes).toHaveLength(2);
    expect(writes.map((w) => [w.label, w.bytes])).toEqual([
      ["culling items", 8],
      ["culling items", 8],
    ]);
    const items = u32("culling items"), at = draw.items.offset * 2;
    const listed = Array.from({ length: 32 }, (_, i) => items[at + i * 2]);
    expect(listed).toEqual([...instances.slice(0, 4), 0xffffffff, ...instances.slice(5, 30), instances[35], 0xffffffff]);

    writes.length = 0;
    culling.setItem(draw, 30, instances[35]!);
    culling.encode(frame.encoder);
    expect([frame.passes.length, writes.length], "nothing changed: nothing recorded").toEqual([2, 0]);
    expect(() => culling.setItem(draw, draw.items.size, instances[0]!)).toThrow(RangeError);
  });

  it("moves a list that outgrew its place, and replaces the buffers draws read when they are full", () => {
    const { culling, later, place, replaced } = setup();
    const view = culling.addView();
    const draw = culling.addDraw(view, [{ start: 0, count: 3 }]);
    const other = culling.addDraw(view, [{ start: 0, count: 3 }]);
    const first = culling.addInstance();
    place(first);
    expect(culling.setItems(draw, [first])).toBe(false);

    const was = culling.culled as FakeBuffer;
    const many = Array.from({ length: was.bytes.length / CULLED.STRIDE + 1 }, () => culling.addInstance());
    expect(culling.setItems(draw, many)).toBe(true);
    expect(draw.items.size).toBeGreaterThanOrEqual(many.length);
    expect(draw.items.offset).toBeGreaterThanOrEqual(other.items.offset + other.items.size);
    expect(culling.culled).not.toBe(was);
    expect(replaced()).toBe(1);
    // Draws recorded before may still read the old one until they are submitted.
    expect(was.destroyed).toBe(false);
    for (const done of later) done();
    expect(was.destroyed).toBe(true);
  });

  it("gives a range it wasn't made with arguments from the next culling on", () => {
    const { culling } = setup();
    const draw = culling.addDraw(culling.addView(), [{ start: 0, count: 3 }]);
    expect(culling.argsOf(draw, 0, 6)).toBe(-1);
    expect(culling.argsOf(draw, 0, 6)).toBeGreaterThanOrEqual(0);
    expect(culling.argsOf(draw, 0, 3)).not.toBe(culling.argsOf(draw, 0, 6));
  });

  it("builds every depth pyramid into the one buffer it shares (ADR 0781 §4), kept until it is disposed", () => {
    const { culling, later } = setup();
    const { encoder: e, bound } = pyramidEncoder();
    const pyramid = culling.pyramid;
    culling.encodePyramid(e, "depth a", () => ({}), FULL);
    culling.encodePyramid(e, "depth b", () => ({}), FULL); // a new depth texture (a resize)
    expect(bound.length).toBe(2);
    expect(bound.every((b) => b.filter((x) => x === pyramid).length === 1)).toBe(true);
    expect(culling.pyramid).toBe(pyramid);
    const source = sourceOf(bound[0]!, pyramid);
    culling.dispose();
    expect((pyramid as FakeBuffer).destroyed).toBe(false); // frames in flight may still read it
    expect(source.destroyed).toBe(false);
    for (const done of later) done();
    expect((pyramid as FakeBuffer).destroyed).toBe(true);
    expect(source.destroyed).toBe(true);
  });

  // ADR 0780 §2.1: with dynamic resolution the view is drawn into the bottom-left `scale / maxScale` of its depth texture,
  // allocated at the max scale; the texels beyond hold older frames' depth.
  it("builds the pyramid over the sub-rectangle the view was drawn into, at every scale, with nothing remade", () => {
    const { culling, writes } = setup();
    const { encoder: e, bound, dispatches } = pyramidEncoder();
    const pyramid = culling.pyramid;
    // scale = maxScale: the whole texture, as before.
    culling.encodePyramid(e, "depth", () => ({}), FULL);
    const source = sourceOf(bound[0]!, pyramid);
    expect([...new Uint32Array(source.bytes.buffer)]).toEqual([0, 0, 1920, 1080]);
    const sizes = dispatches.splice(0);
    // The finest level's 512 × 256 texels, then each coarser one a quarter of the last: the layout the tests read.
    expect(sizes.length).toBe(9);
    expect(sizes[0]).toEqual([(512 * 256) / 64, 1]);

    // scale < maxScale: only the drawn texels, into the same pyramid, same dispatches, through the same buffers.
    writes.length = 0;
    culling.encodePyramid(e, "depth", () => ({}), { x: 0, y: 0, width: 1152, height: 648 });
    expect([...new Uint32Array(source.bytes.buffer)]).toEqual([0, 0, 1152, 648]);
    expect(writes.map((w) => w.label)).toEqual([source.label]);
    expect(dispatches.splice(0)).toEqual(sizes);
    expect(bound[1]).toEqual(bound[0]);

    // The same rectangle next frame: nothing written.
    writes.length = 0;
    culling.encodePyramid(e, "depth", () => ({}), { x: 0, y: 0, width: 1152, height: 648 });
    expect(writes).toEqual([]);
  });

  it("reads only the drawn rectangle's texels when it builds the finest level", () => {
    expect(PYRAMID_KERNEL.bindings).toContainEqual({ binding: 2, kind: "read" });
    const main = PYRAMID_KERNEL.code.slice(PYRAMID_KERNEL.code.indexOf("fn main"), PYRAMID_KERNEL.code.indexOf("fn level1"));
    // Sized by the drawn rectangle, offset to its corner: never by the whole texture's size.
    expect(main).not.toContain("textureDimensions");
    expect(main).toMatch(/drawn\.zw/);
    expect(main).toMatch(/drawn\.xy/);
  });
});

/** The whole of a 1920 × 1080 depth texture. */
const FULL = { x: 0, y: 0, width: 1920, height: 1080 };

/** An encoder that keeps the buffers bound in each pass it records, and each dispatch's workgroups. */
function pyramidEncoder() {
  const bound: FakeBuffer[][] = [];
  const dispatches: number[][] = [];
  const encoder = {
    beginComputePass: () => (
      bound.push([]),
      {
        setPipeline() {},
        setBindGroup: (_i: number, g: { entries: { resource: { buffer?: FakeBuffer } }[] }) => {
          const pass = bound.at(-1)!;
          for (const x of g.entries) if (x.resource.buffer && !pass.includes(x.resource.buffer)) pass.push(x.resource.buffer);
        },
        dispatchWorkgroups: (x: number, y: number) => void dispatches.push([x, y]),
        end() {},
      }
    ),
  } as unknown as GpuEncoder;
  return { encoder, bound, dispatches };
}

/** The other buffer a pyramid pass binds besides the pyramid: where in the depth texture it was built from. */
function sourceOf(pass: FakeBuffer[], pyramid: GpuBuffer): FakeBuffer {
  const others = pass.filter((b) => b !== pyramid);
  expect(others.length).toBe(1);
  return others[0]!;
}
