import { describe, expect, it } from "vitest";
import { FrameCommands, type GpuEncoder } from "./commands";
import type { GpuBuffer, GpuDevice } from "./webgpu";

/** A device and frame host that log what reaches the GPU, in order. */
function frame() {
  const log: string[] = [];
  const ends: (() => void)[] = [];
  let made = 0;
  const label = (b: unknown) => (b as { label: string }).label;
  const encoder: GpuEncoder = {
    beginComputePass: () => ({ end: () => {} }),
    copyBufferToBuffer: (s, from, t, to, n) => void log.push(`copy ${label(s)}@${from} > ${label(t)}@${to} ${n}`),
    copyBufferToTexture: () => {},
    clearBuffer: () => {},
    finish: () => void log.push("finish"),
  };
  const device = {
    createBuffer: (d: { size: number; label?: string }) => ({ label: `${d.label ?? "buffer"}${made++}`, size: d.size, destroy: () => void log.push("destroy") }),
    queue: { writeBuffer: (b: unknown, at: number, _data: unknown, _from: number, n: number) => void log.push(`write ${label(b)}@${at} ${n}`) },
  } as unknown as GpuDevice;
  const commands = new FrameCommands(device, { encoder: () => encoder, afterFrame: (done) => void ends.push(done) });
  const target = (name: string) => ({ label: name }) as unknown as GpuBuffer;
  return { commands, encoder, log, target, endFrame: () => ends.splice(0).forEach((d) => d()) };
}

describe("FrameCommands", () => {
  it("puts a frame's writes in one queue write, their copies after it, before the encoder finishes", () => {
    const { commands, encoder, log, target } = frame();
    commands.write(target("rows"), 64, new Float32Array(4));
    commands.write(target("rows"), 256, new Uint32Array(2));
    commands.write(target("boxes"), 0, new Int32Array(8));
    expect(log).toEqual([]);
    encoder.finish();
    expect(log).toEqual(["write frame uploads0@0 56", "copy frame uploads0@0 > rows@64 16", "copy frame uploads0@16 > rows@256 8", "copy frame uploads0@24 > boxes@0 32", "finish"]);
  });

  it("keeps a write between the work recorded before it and after it", () => {
    const { commands, log, target } = frame();
    commands.record(() => void log.push("work 1"));
    commands.write(target("params"), 0, new Float32Array(4));
    commands.record(() => void log.push("work 2"));
    commands.write(target("params"), 0, new Float32Array(4));
    commands.record(() => void log.push("work 3"));
    expect(log).toEqual(["work 1", "write frame uploads0@0 16", "copy frame uploads0@0 > params@0 16", "work 2", "write frame uploads0@16 16", "copy frame uploads0@16 > params@0 16", "work 3"]);
  });

  it("starts the upload buffer again after the frame's submit", () => {
    const { commands, encoder, log, target, endFrame } = frame();
    commands.write(target("a"), 0, new Uint8Array(8));
    encoder.finish();
    endFrame();
    log.length = 0;
    commands.write(target("a"), 0, new Uint8Array(4));
    encoder.finish();
    expect(log).toEqual(["write frame uploads0@0 4", "copy frame uploads0@0 > a@0 4", "finish"]);
  });
});
