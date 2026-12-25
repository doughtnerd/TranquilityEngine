/**
 * The four records layout revision 6 added to the results ring, decoded for a reader (`api-and-models.md` section 3.6):
 * `Readback`, `AssetReady`, `DeviceLost` and `DeviceRestored`. {@link ResultDecoder.decode} reads one record at a
 * time into one reused object a kind and hands it to the sink's method for the kind: nothing is allocated for a
 * record, so the object is the sink's to read during the call and no longer (copy what you keep).
 *
 * **A readback is late.** "The reader drops a readback older than 8 frames (`frame` against the current)": a record
 * whose frame is more than {@link READBACK_MAX_AGE} before the frame the reader is at is not handed to the sink.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { ASSET_READY, DEVICE_LOST, DEVICE_RESTORED, READBACK } from "./abi";

/** The frames after which a readback is stale and dropped by the reader (`api-and-models.md` section 3.6). */
export const READBACK_MAX_AGE = 8;

/** `Readback`: a value the GPU wrote and the core read back, a few frames late. */
export interface ReadbackRecord {
  /** The frame the value describes. */
  frame: number;
  /** One of the `READBACK_KIND_*` constants: what `values` and `ids` hold. */
  kind: number;
  /** The view's row (table 7) in that frame the value was read for. */
  view: number;
  /** The kind's numbers. */
  readonly values: Float32Array;
  /** The kind's ids (a pick's drawable handle and cluster); 0 where unused. */
  readonly ids: Uint32Array;
}

/** `AssetReady`: an asset the core finished taking (uploaded, or refused). */
export interface AssetReadyRecord {
  /** A `MeshId` or `TextureId`, the core's. */
  handle: number;
  /** One of the `ASSET_KIND_*` constants. */
  kind: number;
  /** A `STATUS_*` code: `STATUS_OK` when it is ready. */
  status: number;
  /** The frame it became ready in. */
  frame: number;
}

/** `DeviceLost`: the device was lost; the host takes the loss path. */
export interface DeviceLostRecord {
  /** The frame it was found in. */
  frame: number;
  /** One of the `DEVICE_LOST_*` constants. */
  reason: number;
  /** A text id for the device's message; 0: none. */
  textId: number;
}

/** `DeviceRestored`: a new device is attached and every GPU resource is made again. */
export interface DeviceRestoredRecord {
  /** The frame the new device first draws. */
  frame: number;
}

/** What {@link ResultDecoder.decode} hands the four kinds to. A kind with no method is skipped. */
export interface ResultSink {
  readback?(record: ReadbackRecord): void;
  assetReady?(record: AssetReadyRecord): void;
  deviceLost?(record: DeviceLostRecord): void;
  deviceRestored?(record: DeviceRestoredRecord): void;
}

/** Decodes the records of the four kinds, each into one object that is reused by the next record of its kind. */
export class ResultDecoder {
  private readonly readback: ReadbackRecord = { frame: 0, kind: 0, view: 0, values: new Float32Array(READBACK.fields.values.lanes), ids: new Uint32Array(READBACK.fields.ids.lanes) };
  private readonly asset: AssetReadyRecord = { handle: 0, kind: 0, status: 0, frame: 0 };
  private readonly lost: DeviceLostRecord = { frame: 0, reason: 0, textId: 0 };
  private readonly restored: DeviceRestoredRecord = { frame: 0 };

  /**
   * Hands the record of kind `opcode` that starts at `at` in `data` to `sink`; a kind that is none of the four is
   * ignored. `frame` is the frame the reader is at (a readback more than {@link READBACK_MAX_AGE} frames before it is
   * dropped). Allocates nothing.
   */
  decode(opcode: number, data: DataView, at: number, frame: number, sink: ResultSink): void {
    switch (opcode) {
      case READBACK.opcode: {
        if (!sink.readback) return;
        const f = READBACK.fields;
        const r = this.readback;
        r.frame = data.getUint32(at + f.frame.offset, true);
        if (frame >= r.frame && frame - r.frame > READBACK_MAX_AGE) return;
        r.kind = data.getUint32(at + f.kind.offset, true);
        r.view = data.getUint32(at + f.view.offset, true);
        for (let i = 0; i < r.values.length; i++) r.values[i] = data.getFloat32(at + f.values.offset + i * 4, true);
        for (let i = 0; i < r.ids.length; i++) r.ids[i] = data.getUint32(at + f.ids.offset + i * 4, true);
        sink.readback(r);
        return;
      }
      case ASSET_READY.opcode: {
        if (!sink.assetReady) return;
        const f = ASSET_READY.fields;
        const r = this.asset;
        r.handle = data.getUint32(at + f.handle.offset, true);
        r.kind = data.getUint32(at + f.kind.offset, true);
        r.status = data.getUint32(at + f.status.offset, true);
        r.frame = data.getUint32(at + f.frame.offset, true);
        sink.assetReady(r);
        return;
      }
      case DEVICE_LOST.opcode: {
        if (!sink.deviceLost) return;
        const f = DEVICE_LOST.fields;
        const r = this.lost;
        r.frame = data.getUint32(at + f.frame.offset, true);
        r.reason = data.getUint32(at + f.reason.offset, true);
        r.textId = data.getUint32(at + f.textId.offset, true);
        sink.deviceLost(r);
        return;
      }
      case DEVICE_RESTORED.opcode: {
        if (!sink.deviceRestored) return;
        this.restored.frame = data.getUint32(at + DEVICE_RESTORED.fields.frame.offset, true);
        sink.deviceRestored(this.restored);
        return;
      }
    }
  }
}
