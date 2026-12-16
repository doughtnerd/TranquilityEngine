import { describe, expect, it } from "vitest";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { CULLED, GpuCulling } from "./gpuCulling";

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
    /** The buffers bound in each pass the encoder records. */
    const bound: unknown[][] = [];
    const e = {
      beginComputePass: () => (bound.push([]), { setPipeline() {}, setBindGroup: (_i: number, g: { entries: { resource: { buffer?: unknown } }[] }) => bound.at(-1)!.push(...g.entries.map((x) => x.resource.buffer).filter(Boolean)), dispatchWorkgroups() {}, end() {} }),
    } as unknown as GpuEncoder;
    const pyramid = culling.pyramid;
    culling.encodePyramid(e, "depth a", () => ({}));
    culling.encodePyramid(e, "depth b", () => ({})); // a new depth texture (a resize)
    expect(bound.length).toBe(2);
    expect(bound.every((b) => b.length > 0 && b.every((x) => x === pyramid))).toBe(true);
    expect(culling.pyramid).toBe(pyramid);
    culling.dispose();
    expect((pyramid as FakeBuffer).destroyed).toBe(false); // frames in flight may still read it
    for (const done of later) done();
    expect((pyramid as FakeBuffer).destroyed).toBe(true);
  });
});
