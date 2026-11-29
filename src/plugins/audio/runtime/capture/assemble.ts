// ADR 0516 (from 0171/0172's `format.ts`, §5.1, §5.3, §5.4): writing a whole record and a whole file. The saver (Rc4)
// assembles a take's ring span into a file through `assembleCaptureRecords`; writers of fixtures and tests build files
// from typed records through `assembleCapture`. Both derive the header's sizes, constants and flags in one place and
// append the INDEX record the same way.
import {
  CAPTURE_ABI_VERSION, CAPTURE_FLAG_HAS_INDEX, CAPTURE_FLAG_MAIN_SIDE_ONLY, CAPTURE_FLAG_TAKE, CAPTURE_FLAG_TRUNCATED, CAPTURE_FORMAT,
  CAPTURE_FORMAT_MINOR, CAPTURE_HEADER_BYTES, CAPTURE_KEYFRAME_INTERVAL_MS, CAPTURE_RECORD_HEAD_BYTES, DEFERRED_STAMP_BYTES, EPOCH_BYTES,
  GAP_BYTES, RECORD_FLAG_DEFERRED, RecordType, encodeCaptureMeta, encodeEpoch, encodeEvent, encodeGap, encodeIndex, encodeMarker,
  encodeMixOpRecord, encodeNames, eventBytes, indexBytes, markerBytes, mixOpBytes, namesBytes, writeCaptureHeader, writeRecordHead,
  type CaptureHeaderInit, type CaptureMetaInit, type EpochPayload, type EventPayload, type GapPayload, type IndexEntry, type IndexPayload,
  type MarkerPayload, type MixOpPayload, type NamesPayload,
} from "./format";
import { encodeKeyframe, keyframeBytes, type KeyframePayload } from "./keyframeCodec";
import { QUANTUM_FRAMES, SCHEMA_HASH, STATUS_BUFFER_BYTES, STATUS_EVERY_QUANTA, VERSION_MAJOR, VERSION_MINOR } from "../wire.generated";

/** A record of any type, for writers and tests. `stamp` is the deferred stamp (sets the `deferred` flag). */
export type CaptureRecordInit = { epoch: number; seq: number; frame: number; stamp?: number } & (
  | { type: typeof RecordType.EPOCH; payload: EpochPayload }
  | { type: typeof RecordType.GAP; payload: GapPayload }
  | { type: typeof RecordType.STATUS; payload: Uint8Array }
  | { type: typeof RecordType.KEYFRAME; payload: KeyframePayload | Uint8Array }
  | { type: typeof RecordType.EVENT; payload: EventPayload }
  | { type: typeof RecordType.MARKER; payload: MarkerPayload }
  | { type: typeof RecordType.NAMES; payload: NamesPayload }
  | { type: typeof RecordType.MIXOP; payload: MixOpPayload }
  | { type: typeof RecordType.INDEX; payload: IndexPayload }
  /** Any other type (WRAP, unknown, tests' raw bodies): the payload bytes as given. */
  | { type: number; payload: Uint8Array }
);

/** Payload bytes of `r` (the deferred stamp included). */
export function recordPayloadBytes(r: CaptureRecordInit): number {
  const stamp = r.stamp !== undefined ? DEFERRED_STAMP_BYTES : 0;
  const p = r.payload;
  if (p instanceof Uint8Array) return stamp + p.byteLength;
  switch (r.type) {
    case RecordType.EPOCH: return stamp + EPOCH_BYTES;
    case RecordType.GAP: return stamp + GAP_BYTES;
    case RecordType.KEYFRAME: return stamp + keyframeBytes(p as KeyframePayload);
    case RecordType.EVENT: return stamp + eventBytes(p as EventPayload);
    case RecordType.MARKER: return stamp + markerBytes(p as MarkerPayload);
    case RecordType.NAMES: return stamp + namesBytes(p as NamesPayload);
    case RecordType.MIXOP: return stamp + mixOpBytes(p as MixOpPayload);
    case RecordType.INDEX: return stamp + indexBytes(p as IndexPayload);
    default: throw new Error(`recordPayloadBytes: type 0x${r.type.toString(16)} needs raw payload bytes`);
  }
}

/** Writes head and payload of `r` at `off`; returns the bytes written (20 + len). */
export function encodeRecord(view: DataView, off: number, r: CaptureRecordInit): number {
  const len = recordPayloadBytes(r);
  writeRecordHead(view, off, { type: r.type, flags: r.stamp !== undefined ? RECORD_FLAG_DEFERRED : 0, epoch: r.epoch, len, seq: r.seq, frame: r.frame });
  let at = off + CAPTURE_RECORD_HEAD_BYTES;
  if (r.stamp !== undefined) { view.setFloat64(at, r.stamp, true); at += DEFERRED_STAMP_BYTES; }
  const p = r.payload;
  if (p instanceof Uint8Array) {
    new Uint8Array(view.buffer, view.byteOffset + at, p.byteLength).set(p);
  } else {
    switch (r.type) {
      case RecordType.EPOCH: encodeEpoch(view, at, p as EpochPayload); break;
      case RecordType.GAP: encodeGap(view, at, p as GapPayload); break;
      case RecordType.KEYFRAME: encodeKeyframe(view, at, p as KeyframePayload); break;
      case RecordType.EVENT: encodeEvent(view, at, p as EventPayload); break;
      case RecordType.MARKER: encodeMarker(view, at, p as MarkerPayload); break;
      case RecordType.NAMES: encodeNames(view, at, p as NamesPayload); break;
      case RecordType.MIXOP: encodeMixOpRecord(view, at, p as MixOpPayload); break;
      case RecordType.INDEX: encodeIndex(view, at, p as IndexPayload); break;
    }
  }
  return CAPTURE_RECORD_HEAD_BYTES + len;
}

/** Concatenated records (no header, no META): a records region or a live segment. */
export function encodeRecords(records: readonly CaptureRecordInit[]): Uint8Array {
  let total = 0;
  for (const r of records) total += CAPTURE_RECORD_HEAD_BYTES + recordPayloadBytes(r);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let off = 0;
  for (const r of records) off += encodeRecord(view, off, r);
  return out;
}

/** An INDEX record to append: its entries (each KEYFRAME head's offset from the records' start) and `truncatedFromSeq` (§5.4). */
export interface CaptureIndexInit {
  entries: readonly IndexEntry[];
  truncatedFromSeq: number;
}

/**
 * A whole uncompressed file: the header (sizes, constants and flags derived; `compressed` clear), META and the
 * records. With `index`, an INDEX record listing every KEYFRAME is appended (seq one past the last record's, epoch and
 * frame the last record's) and `hasIndex` set. The saver (Rc4) compresses the part after the header and sets the flag.
 */
export function assembleCapture(init: CaptureHeaderInit, meta: CaptureMetaInit | Uint8Array, records: readonly CaptureRecordInit[], opts: { index?: boolean; truncatedFromSeq?: number } = {}): Uint8Array {
  let index: CaptureIndexInit | undefined;
  if (opts.index) {
    const entries: IndexEntry[] = [];
    let off = 0;
    for (const r of records) {
      if (r.type === RecordType.KEYFRAME) entries.push({ epoch: r.epoch, frame: r.frame, byteOffset: off, seq: r.seq });
      off += CAPTURE_RECORD_HEAD_BYTES + recordPayloadBytes(r);
    }
    index = { entries, truncatedFromSeq: opts.truncatedFromSeq ?? 0 };
  }
  return assembleCaptureRecords(init, meta, { bytes: encodeRecords(records), recordCount: records.length }, index);
}

/**
 * A whole uncompressed file around records already in this framing (`bytes`, `recordCount` of them: a ring span, or
 * `encodeRecords`'s output): the header with its sizes, constants and flags derived, META, the records, then with `index`
 * an INDEX record (seq one past the last record's, epoch and frame the last record's; `hasIndex` set).
 */
export function assembleCaptureRecords(init: CaptureHeaderInit, meta: CaptureMetaInit | Uint8Array, records: { bytes: Uint8Array; recordCount: number }, index?: CaptureIndexInit): Uint8Array {
  const metaBytes = meta instanceof Uint8Array ? meta : encodeCaptureMeta(meta);
  let indexRecord: Uint8Array = EMPTY;
  if (index) {
    const last = lastRecordHead(records.bytes);
    indexRecord = encodeRecords([{ type: RecordType.INDEX, epoch: last?.epoch ?? 0, seq: (last?.seq ?? 0) + 1, frame: last?.frame ?? 0, payload: index }]);
  }
  const recordBytes = records.bytes.byteLength + indexRecord.byteLength;
  const flags = (init.truncated ? CAPTURE_FLAG_TRUNCATED : 0) | (init.mainSideOnly ? CAPTURE_FLAG_MAIN_SIDE_ONLY : 0) | (index ? CAPTURE_FLAG_HAS_INDEX : 0) | (init.take ? CAPTURE_FLAG_TAKE : 0);
  const out = new Uint8Array(CAPTURE_HEADER_BYTES + metaBytes.byteLength + recordBytes);
  writeCaptureHeader(new DataView(out.buffer), {
    format: CAPTURE_FORMAT, formatMinor: CAPTURE_FORMAT_MINOR, flags, schemaHash: SCHEMA_HASH, abiVersion: init.abiVersion ?? CAPTURE_ABI_VERSION,
    envelopeMajor: VERSION_MAJOR, envelopeMinor: VERSION_MINOR, statusBytesMax: STATUS_BUFFER_BYTES,
    sampleRate: init.sampleRate, quantumFrames: QUANTUM_FRAMES, statusEveryQuanta: STATUS_EVERY_QUANTA, preset: init.preset,
    startDateMs: init.startDateMs, keyframeIntervalMs: CAPTURE_KEYFRAME_INTERVAL_MS, metaBytes: metaBytes.byteLength,
    recordBytes, uncompressedBytes: metaBytes.byteLength + recordBytes, recordCount: records.recordCount + (index ? 1 : 0),
    indexBytes: indexRecord.byteLength, ringBytes: init.ringBytes, firstFrame: init.firstFrame,
  });
  out.set(metaBytes, CAPTURE_HEADER_BYTES);
  out.set(records.bytes, CAPTURE_HEADER_BYTES + metaBytes.byteLength);
  out.set(indexRecord, CAPTURE_HEADER_BYTES + metaBytes.byteLength + records.bytes.byteLength);
  return out;
}

const EMPTY = new Uint8Array(0);

/** The last record's epoch, seq and frame, by walking the heads of trusted records (a writer's own); null for none. */
function lastRecordHead(bytes: Uint8Array): { epoch: number; seq: number; frame: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  let last = -1;
  while (off + CAPTURE_RECORD_HEAD_BYTES <= bytes.byteLength) {
    last = off;
    off += CAPTURE_RECORD_HEAD_BYTES + view.getUint32(off + 4, true);
  }
  return last < 0 ? null : { epoch: view.getUint16(last + 2, true), seq: view.getUint32(last + 8, true), frame: view.getFloat64(last + 12, true) };
}
