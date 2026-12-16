// WebGPU helpers shared by the spikes: the device, shaders that fail loudly, buffers, and the pass timer.

/** The adapter with the highest performance preference; null where the page has no WebGPU. */
export async function getAdapter(): Promise<GPUAdapter | null> {
  if (!("gpu" in navigator) || !navigator.gpu) return null;
  return navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
}

/** A device with every adapter feature and the adapter's maximum limits, as the engine asks (babylon/createEngine.ts). */
export async function createDevice(adapter: GPUAdapter): Promise<GPUDevice> {
  const requiredLimits: Record<string, number> = {};
  const limits = adapter.limits as unknown as Record<string, number>;
  for (const key in adapter.limits) {
    const v = limits[key];
    if (typeof v === "number") requiredLimits[key] = v;
  }
  const requiredFeatures = [...adapter.features] as GPUFeatureName[];
  try {
    return await adapter.requestDevice({ requiredFeatures, requiredLimits });
  } catch {
    // A browser that lists a limit it then refuses: features only.
    return adapter.requestDevice({ requiredFeatures });
  }
}

/** A shader module; throws with the compiler's messages on an error. */
export async function shader(device: GPUDevice, code: string, label: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ code, label });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === "error");
  if (errors.length > 0) throw new Error(`${label}: ${errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join("; ")}`);
  return module;
}

/** A buffer, optionally filled at creation; always COPY_DST so it can be rewritten. Sizes round up to 4 bytes. */
export function buffer(device: GPUDevice, size: number, usage: GPUBufferUsageFlags, data?: ArrayBufferView, label?: string): GPUBuffer {
  const b = device.createBuffer({ size: Math.max(4, Math.ceil(size / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: !!data, label });
  if (data) {
    new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    b.unmap();
  }
  return b;
}

export const STORAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
export const UNIFORM = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
export const INDIRECT = GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;

/** Reads a buffer back (copies it into a mappable one first). */
export async function readBack(device: GPUDevice, src: GPUBuffer, size: number = src.size): Promise<ArrayBuffer> {
  const dst = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, 0, dst, 0, size);
  device.queue.submit([enc.finish()]);
  await dst.mapAsync(GPUMapMode.READ);
  const out = dst.getMappedRange().slice(0);
  dst.destroy();
  return out;
}

/** Runs `fn` inside validation and out-of-memory error scopes and throws the first error. */
export async function checked<T>(device: GPUDevice, fn: () => T | Promise<T>): Promise<T> {
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  let value: T;
  try {
    value = await fn();
  } finally {
    const validation = await device.popErrorScope();
    const oom = await device.popErrorScope();
    const err = validation ?? oom;
    if (err) throw new Error(err.message.split("\n")[0]);
  }
  return value;
}

/** Whether `fn` runs without a validation error (for capability probes). */
export async function validates(device: GPUDevice, fn: () => void): Promise<boolean | string> {
  device.pushErrorScope("validation");
  try {
    fn();
  } catch (e) {
    await device.popErrorScope();
    return String((e as Error).message ?? e).split("\n")[0];
  }
  const err = await device.popErrorScope();
  return err ? err.message.split("\n")[0] : true;
}

/** A full-screen triangle; `uv` 0..1 with y down. */
export const FULLSCREEN_VS = /* wgsl */ `
struct FsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs_fullscreen(@builtin(vertex_index) i: u32) -> FsOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: FsOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}`;

/** WGSL hash helpers (PCG) shared by the spikes. */
export const HASH_WGSL = /* wgsl */ `
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn rand01(seed: u32) -> f32 { return f32(pcg(seed) >> 8u) / 16777216.0; }
`;

/** Timestamp writes for passes, numbered in encoding order; one query pair per pass. */
export class PassTimer {
  readonly querySet: GPUQuerySet | null;
  readonly capacity: number;
  private labels: string[] = [];

  constructor(device: GPUDevice, enabled: boolean, capacity = 1024) {
    this.capacity = capacity;
    this.querySet = enabled ? device.createQuerySet({ type: "timestamp", count: capacity * 2 }) : null;
  }

  reset(): void {
    this.labels.length = 0;
  }

  get used(): number {
    return this.labels.length;
  }

  get passLabels(): readonly string[] {
    return this.labels;
  }

  /** Timestamp writes for the next pass (compute or render), or undefined when timing is off or the set is full. */
  next(label: string): GPUComputePassTimestampWrites | undefined {
    if (!this.querySet || this.labels.length >= this.capacity) return undefined;
    const i = this.labels.length;
    this.labels.push(label);
    return { querySet: this.querySet, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 };
  }
}
