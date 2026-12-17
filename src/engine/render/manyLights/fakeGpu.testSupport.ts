// A recording stand-in for a WebGPU device and encoder, for the many-lights kernels' CPU-side tests (the kernels
// themselves only run in a browser). Counts what is made on the device, so a test can show a steady frame makes nothing.
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";

export interface FakeBuffer extends GpuBuffer {
  label: string;
  size: number;
  usage: number;
  destroyed: boolean;
}

export interface FakeGpu {
  device: GpuDevice;
  commands: GpuCommands & { writes: { buffer: FakeBuffer; words: number[] }[] };
  buffers: FakeBuffer[];
  /** Calls made on the device (`createBuffer`, `createBindGroup`, …), in order. */
  made: string[];
  /** Bind groups made, with their entries. */
  groups: { entries: { binding: number; resource: unknown }[] }[];
  encoder(): GpuEncoder & { log: string[] };
}

export function fakeGpu(): FakeGpu {
  const made: string[] = [];
  const buffers: FakeBuffer[] = [];
  const groups: FakeGpu["groups"] = [];
  let pipelines = 0;
  const device: GpuDevice = {
    createBuffer(d) {
      made.push("createBuffer");
      const b: FakeBuffer = { label: d.label ?? "", size: d.size, usage: d.usage, destroyed: false, destroy: () => void (b.destroyed = true) };
      buffers.push(b);
      return b;
    },
    createShaderModule(d: { code: string }) {
      made.push("createShaderModule");
      return { code: d.code };
    },
    createComputePipeline(d: { compute: { entryPoint: string } }) {
      made.push("createComputePipeline");
      return { entry: d.compute.entryPoint, id: pipelines++ };
    },
    createBindGroup(d: { entries: { binding: number; resource: unknown }[] }) {
      made.push("createBindGroup");
      groups.push(d);
      return d;
    },
    createBindGroupLayout() {
      made.push("createBindGroupLayout");
      return {};
    },
    createPipelineLayout() {
      made.push("createPipelineLayout");
      return {};
    },
    createTexture(d: { label?: string }) {
      made.push("createTexture");
      return { label: d.label ?? "", createView: () => ({ view: d.label ?? "" }), destroy() {} };
    },
    createSampler(d: { label?: string; mipmapFilter?: string }) {
      made.push("createSampler");
      return { sampler: d.label ?? "", mipmapFilter: d.mipmapFilter };
    },
    createCommandEncoder() {
      throw new Error("the kernels record into the caller's encoder");
    },
    queue: {
      writeBuffer() {},
      submit() {},
    },
  };
  const writes: { buffer: FakeBuffer; words: number[] }[] = [];
  const commands = {
    writes,
    record(): void {},
    write(buffer: GpuBuffer, _offset: number, bytes: ArrayBufferView): void {
      writes.push({ buffer: buffer as FakeBuffer, words: Array.from(new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)) });
    },
    submitted(done: () => void): void {
      done();
    },
  };
  return {
    device,
    commands,
    buffers,
    made,
    groups,
    encoder() {
      const log: string[] = [];
      return {
        log,
        beginComputePass() {
          log.push("begin");
          return {
            setPipeline: (p: { entry: string }) => log.push(`pipeline ${p.entry}`),
            setBindGroup: () => log.push("group"),
            dispatchWorkgroups: (x: number, y: number) => log.push(`dispatch ${x} ${y}`),
            end: () => log.push("end"),
          };
        },
        copyBufferToBuffer: () => log.push("copy"),
        copyBufferToTexture: () => log.push("copyToTexture"),
        clearBuffer: (b: GpuBuffer) => log.push(`clear ${(b as FakeBuffer).label}`),
        finish: () => ({}),
      };
    },
  };
}
