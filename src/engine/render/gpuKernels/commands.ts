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
  beginComputePass(): any;
  copyBufferToBuffer(source: GpuBuffer, sourceOffset: number, target: GpuBuffer, targetOffset: number, size: number): void;
  copyBufferToTexture(source: unknown, target: unknown, size: readonly number[]): void;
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

/** Records into the renderer's frame. Writes are staged in one upload buffer and copied in order. */
export class FrameCommands implements GpuCommands {
  private upload: GpuBuffer | null = null;
  private size = 0;
  private used = 0;
  private done: (() => void)[] = [];
  private waiting = false;

  constructor(
    private readonly device: GpuDevice,
    private readonly host: FrameEncoderHost,
  ) {}

  record(work: (encoder: GpuEncoder) => void): void {
    this.wait();
    work(this.host.encoder());
  }

  write(buffer: GpuBuffer, offset: number, bytes: ArrayBufferView): void {
    this.wait();
    const n = bytes.byteLength;
    if (!this.upload || this.used + n > this.size) {
      const full = this.upload;
      if (full) this.submitted(() => full.destroy());
      this.size = Math.max(UPLOAD_BYTES, this.size * 2, n);
      this.upload = this.device.createBuffer({ size: this.size, usage: BUFFER.COPY_SRC | BUFFER.COPY_DST, label: "frame uploads" });
      this.used = 0;
    }
    this.device.queue.writeBuffer(this.upload, this.used, bytes.buffer, bytes.byteOffset, n);
    this.host.encoder().copyBufferToBuffer(this.upload, this.used, buffer, offset, n);
    this.used += n;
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
      this.used = 0;
      for (const d of done) d();
    });
  }
}
