/**
 * Internal (ADR 0731): where GPU work is recorded. Work that belongs to a frame (particle steps, sorts
 * and copies) goes into the renderer's own command encoder (`FrameCommands`), so a frame of many effects
 * costs no submits of its own; work with no frame around it (tools) submits each piece (`ImmediateCommands`).
 *
 * Recorded work runs later, at the submit, while `queue.writeBuffer` takes effect before everything in that
 * submit. So a buffer that several recorded passes read with different contents (a system stepped twice in a
 * frame) is written with `write`, which keeps its place among the recorded work, and a buffer recorded work
 * uses is destroyed, or mapped, from `submitted`: destroying one before the submit fails the whole submit.
 */
import { BUFFER, type GpuBuffer, type GpuDevice } from "./webgpu";

// The few WebGPU encoder methods used (the DOM lib in this TypeScript has none).
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface GpuEncoder {
  /** `label` names the pass in GPU captures and timings. */
  beginComputePass(descriptor?: { label?: string }): any;
  copyBufferToBuffer(source: GpuBuffer, sourceOffset: number, target: GpuBuffer, targetOffset: number, size: number): void;
  copyBufferToTexture(source: unknown, target: unknown, size: readonly number[]): void;
  copyTextureToTexture?(source: unknown, target: unknown, size: readonly number[]): void;
  clearBuffer(buffer: GpuBuffer, offset?: number, size?: number): void;
  finish(): any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface GpuCommands {
  /** Record one piece of work. Don't keep the encoder: the next piece may get another. */
  record(work: (encoder: GpuEncoder) => void): void;
  /** Write `bytes` (a multiple of 4) at `offset`, after the work recorded before this and before the work recorded next. */
  write(buffer: GpuBuffer, offset: number, bytes: ArrayBufferView): void;
  /** Run `done` once everything recorded so far is submitted (at once when it already is). */
  submitted(done: () => void): void;
}

/** Submits each piece of work as it's recorded. */
export class ImmediateCommands implements GpuCommands {
  constructor(private readonly device: GpuDevice) {}

  record(work: (encoder: GpuEncoder) => void): void {
    const encoder = this.device.createCommandEncoder() as GpuEncoder;
    work(encoder);
    this.device.queue.submit([encoder.finish()]);
  }

  write(buffer: GpuBuffer, offset: number, bytes: ArrayBufferView): void {
    this.device.queue.writeBuffer(buffer, offset, bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  submitted(done: () => void): void {
    done();
  }
}

/** The renderer whose frame the work joins. */
export interface FrameEncoderHost {
  /** The encoder that runs before the frame's draws, open now (a flush in the middle of a frame replaces it). */
  encoder(): GpuEncoder;
  /** Call `done` once, after the frame's last submit. */
  afterFrame(done: () => void): void;
}

const UPLOAD_BYTES = 64 * 1024;

/**
 * Records into the renderer's frame. Writes are staged in one upload buffer and copied in order. The staged bytes are
 * gathered on the CPU and go to the GPU in one `writeBuffer`, their copies recorded after it, before the next piece of
 * work is recorded or the encoder is finished (before its submit): a frame of many small writes (shadow casters' rows,
 * GI's records) costs one queue write, not one each, as Unreal's and Godot's upload rings batch theirs.
 */
export class FrameCommands implements GpuCommands {
  private upload: GpuBuffer | null = null;
  private size = 0;
  private used = 0;
  /** The upload buffer's bytes on the CPU, and how far they have been written to it. */
  private staging = new Uint8Array(0);
  private stagingWords = new Uint32Array(0);
  private stagingFloats = new Float32Array(0);
  private stagingInts = new Int32Array(0);
  private flushed = 0;
  /** The copies of the bytes staged since the last flush: target, offset in the upload, offset in the target, size. */
  private readonly copyTargets: GpuBuffer[] = [];
  private readonly copyNumbers: number[] = [];
  private copies = 0;
  /** The encoder whose `finish` writes the staged bytes first, and that hook (made once). */
  private hooked: GpuEncoder | null = null;
  private readonly flushBeforeFinish = (): void => this.flush();
  private done: (() => void)[] = [];
  private waiting = false;

  constructor(
    private readonly device: GpuDevice,
    private readonly host: FrameEncoderHost,
  ) {}

  record(work: (encoder: GpuEncoder) => void): void {
    this.wait();
    this.flush();
    work(this.host.encoder());
  }

  write(buffer: GpuBuffer, offset: number, bytes: ArrayBufferView): void {
    this.wait();
    const n = bytes.byteLength;
    if (!this.upload || this.used + n > this.size) {
      this.flush();
      const full = this.upload;
      if (full) this.submitted(() => full.destroy());
      this.size = Math.max(UPLOAD_BYTES, this.size * 2, n);
      this.upload = this.device.createBuffer({ size: this.size, usage: BUFFER.COPY_SRC | BUFFER.COPY_DST, label: "frame uploads" });
      if (this.staging.length < this.size) {
        const b = new ArrayBuffer(this.size);
        this.staging = new Uint8Array(b);
        this.stagingWords = new Uint32Array(b);
        this.stagingFloats = new Float32Array(b);
        this.stagingInts = new Int32Array(b);
      }
      this.used = this.flushed = 0;
    }
    this.stage(bytes, this.used);
    this.hook(this.host.encoder());
    const k = this.copies++;
    this.copyTargets[k] = buffer;
    const at = k * 3;
    this.copyNumbers[at] = this.used;
    this.copyNumbers[at + 1] = offset;
    this.copyNumbers[at + 2] = n;
    this.used += n;
  }

  /** Copy `bytes` into the staging bytes at `at` (a multiple of 4): through a view of its own kind, allocating nothing. */
  private stage(bytes: ArrayBufferView, at: number): void {
    if (bytes instanceof Float32Array) this.stagingFloats.set(bytes, at >> 2);
    else if (bytes instanceof Uint32Array) this.stagingWords.set(bytes, at >> 2);
    else if (bytes instanceof Int32Array) this.stagingInts.set(bytes, at >> 2);
    else if (bytes instanceof Uint8Array) this.staging.set(bytes, at);
    else this.staging.set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), at);
  }

  /** Write the bytes staged since the last flush into the upload buffer, then record their copies. */
  private flush(): void {
    if (!this.upload || this.copies === 0) return;
    this.device.queue.writeBuffer(this.upload, this.flushed, this.staging.buffer, this.staging.byteOffset + this.flushed, this.used - this.flushed);
    this.flushed = this.used;
    const encoder = this.host.encoder();
    const numbers = this.copyNumbers, targets = this.copyTargets;
    for (let k = 0; k < this.copies; k++) {
      encoder.copyBufferToBuffer(this.upload, numbers[k * 3]!, targets[k]!, numbers[k * 3 + 1]!, numbers[k * 3 + 2]!);
      targets[k] = null as unknown as GpuBuffer; // not kept alive past the frame
    }
    this.copies = 0;
  }

  /** Have `encoder` take the staged writes before it finishes (its copies read them at its submit). */
  private hook(encoder: GpuEncoder): void {
    if (this.hooked === encoder) return;
    this.hooked = encoder;
    const e = encoder as GpuEncoder & { finish: () => unknown };
    const finish = e.finish;
    const flush = this.flushBeforeFinish;
    e.finish = function (this: unknown, ...args: unknown[]) {
      flush();
      return (finish as (...a: unknown[]) => unknown).apply(this, args);
    };
  }

  submitted(done: () => void): void {
    if (this.waiting) this.done.push(done);
    else done();
  }

  private wait(): void {
    if (this.waiting) return;
    this.waiting = true;
    this.host.afterFrame(() => {
      const done = this.done;
      this.done = [];
      this.waiting = false;
      this.flush();
      this.used = this.flushed = 0;
      for (const d of done) d();
    });
  }
}
