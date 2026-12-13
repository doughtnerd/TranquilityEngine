// ADR 0731: GPU work recorded into the renderer's frame. A small fake device runs what it's given the way
// WebGPU does: queue writes at once, recorded copies at the submit, and a destroyed buffer fails the submit.
import { describe, expect, it } from "vitest";
import { FrameCommands, ImmediateCommands, type GpuEncoder } from "../render/gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../render/gpuKernels/webgpu";

interface FakeBuffer extends GpuBuffer {
  data: Uint8Array;
  destroyed: boolean;
}

function fakeGpu() {
  let submits = 0;
  const device = {
    createBuffer: ({ size }: { size: number }): FakeBuffer => ({
      data: new Uint8Array(size),
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    }),
    createCommandEncoder: () => {
      const work: (() => void)[] = [];
      return {
        copyBufferToBuffer: (s: FakeBuffer, so: number, t: FakeBuffer, to: number, n: number) =>
          work.push(() => {
            if (s.destroyed || t.destroyed) throw new Error("destroyed buffer in a submit");
            t.data.set(s.data.subarray(so, so + n), to);
          }),
        finish: () => work,
      };
    },
    queue: {
      writeBuffer: (b: FakeBuffer, offset: number, data: ArrayBuffer, from: number, n: number) => b.data.set(new Uint8Array(data, from, n), offset),
      submit: (lists: (() => void)[][]) => {
        submits++;
        for (const l of lists) for (const w of l) w();
      },
    },
  } as unknown as GpuDevice;
  let encoder = device.createCommandEncoder() as GpuEncoder;
  let after: (() => void)[] = [];
  const flush = () => {
    device.queue.submit([encoder.finish()]);
    encoder = device.createCommandEncoder() as GpuEncoder;
  };
  return {
    device,
    buffer: (size: number) => device.createBuffer({ size, usage: 0 }) as FakeBuffer,
    submits: () => submits,
    host: { encoder: () => encoder, afterFrame: (d: () => void) => void after.push(d) },
    /** A submit in the middle of a frame (a read-back). */
    flush,
    endFrame: () => {
      flush();
      const a = after;
      after = [];
      for (const d of a) d();
    },
  };
}

describe("GPU work recorded into the renderer's frame (ADR 0731)", () => {
  it("gives each of a frame's passes the contents written just before it, with no submit of its own", () => {
    const gpu = fakeGpu();
    const commands = new FrameCommands(gpu.device, gpu.host);
    const uniforms = gpu.buffer(4);
    const seen = gpu.buffer(16);
    for (let frame = 0; frame < 2; frame++) {
      // One system stepped three times in a frame, through one uniform buffer, with a flush between.
      for (let step = 0; step < 3; step++) {
        commands.write(uniforms, 0, new Uint32Array([10 * frame + step + 1]));
        commands.record((e) => e.copyBufferToBuffer(uniforms, 0, seen, step * 4, 4));
        if (step === 1) gpu.flush();
      }
      expect(gpu.submits()).toBe(frame * 2 + 1); // the host's own flush only
      gpu.endFrame();
      expect([...new Uint32Array(seen.data.buffer, 0, 3)]).toEqual([1, 2, 3].map((n) => 10 * frame + n));
    }
  });

  it("stages more than its upload buffer holds in one frame", () => {
    const gpu = fakeGpu();
    const commands = new FrameCommands(gpu.device, gpu.host);
    const big = gpu.buffer(200_000);
    const small = gpu.buffer(4);
    commands.write(small, 0, new Uint32Array([7]));
    commands.write(big, 0, new Uint8Array(200_000).fill(5));
    gpu.endFrame(); // throws if the first upload buffer was destroyed before the submit
    expect(new Uint32Array(small.data.buffer)[0]).toBe(7);
    expect(big.data.every((b) => b === 5)).toBe(true);
  });

  it("holds `submitted` until the frame's submit, and runs it at once with nothing recorded", () => {
    const gpu = fakeGpu();
    const commands = new FrameCommands(gpu.device, gpu.host);
    const b = gpu.buffer(4);
    commands.write(b, 0, new Uint32Array([1]));
    commands.submitted(() => b.destroy());
    expect(b.destroyed).toBe(false);
    gpu.endFrame();
    expect(b.destroyed).toBe(true);
    let ran = false;
    commands.submitted(() => (ran = true));
    expect(ran).toBe(true);
  });

  it("submits each piece by itself without a frame", () => {
    const gpu = fakeGpu();
    const commands = new ImmediateCommands(gpu.device);
    const a = gpu.buffer(4);
    const b = gpu.buffer(4);
    commands.write(a, 0, new Uint32Array([3]));
    commands.record((e) => e.copyBufferToBuffer(a, 0, b, 0, 4));
    expect(gpu.submits()).toBe(1);
    expect(new Uint32Array(b.data.buffer)[0]).toBe(3);
  });
});
