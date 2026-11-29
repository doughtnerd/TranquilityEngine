// ADR 0516 (from 0171/0172's `format.ts`, §5.7): the capture format's one refusal. Every decode step (the header, META,
// the records, the KEYFRAME) throws a `CaptureError` naming its code and the offending byte offset, never a raw
// `RangeError` from a `DataView`; the Worker posts it as a `CaptureErrorInfo`. Imports nothing, so a view that only names
// a refusal (an open route, a message table) doesn't load the codecs.

/**
 * Every refusal's code. The first six are §5.1's header steps, in their order; the rest are Rc1's. Pf8 has a message
 * test per code.
 */
export const CAPTURE_ERROR_CODES = [
  /** Shorter than the header, or the magic differs. */
  "badMagic",
  /**
   * ADR 0386: a version above what this build reads: `format` or its minor, the core ABI's major (or its minor under another
   * wire hash), the status envelope's. The message reads "incompatible version: file is x.y, this build reads a.b–c.d".
   */
  "newerFormat",
  /** ADR 0386: a version below what this build reads: `format` (old captures are not migrated), the core ABI's major, the envelope's. Worded as `newerFormat`. */
  "olderFormat",
  /** This build's very core ABI under another wire `SCHEMA_HASH` (a schema edit nobody versioned); the message names both and says "re-record with this build". */
  "wireMismatch",
  /** `uncompressedBytes` past `CAPTURE_MAX_UNCOMPRESSED_BYTES`, or a live view past it. */
  "tooLarge",
  /** The inflated payload ran past `uncompressedBytes` (a deflate bomb or a lying header): stopped at +1 byte. */
  "inflateOverrun",
  /** Any other header field outside its domain: flags, rates, sizes that disagree, reserved non-zero. */
  "badHeader",
  /** The deflate stream is corrupt, or no inflater exists. */
  "inflateFailed",
  /** The payload (inflated or stored) is shorter or, stored, longer than the header says. */
  "sizeMismatch",
  /** META's `metaBytes` past `CAPTURE_META_MAX_BYTES`. */
  "metaTooLarge",
  /** META isn't a JSON object of the §5.2 shape. */
  "badMeta",
  /** Text (META, MARKER, NAMES) that isn't valid UTF-8. */
  "badUtf8",
  /** A NAMES record past `CAPTURE_NAME_MAX_BYTES`, or a MARKER past `CAPTURE_MARKER_MAX_BYTES`. */
  "textTooLong",
  /** More than `CAPTURE_MAX_NAMES` names. */
  "tooManyNames",
  /** A record head or payload runs past the records' end. */
  "truncatedRecord",
  /** A record's `len` past its cap (`statusBytesMax` for STATUS, `CAPTURE_RECORD_MAX_BYTES` otherwise). */
  "recordTooLarge",
  /** More records than `recordCount`, or than `uncompressedBytes / 20`. */
  "tooManyRecords",
  /** Fewer records than `recordCount`. */
  "countMismatch",
  /** A `type` at or above 0x80. */
  "unknownRequired",
  /** `len` disagrees with what the type's own fields say. */
  "badLength",
  /** An enum, count or float outside its domain (a reason, kind, table, origin, NaN, a negative time). */
  "badValue",
  /** Anything else in a record: unknown head flags, a WRAP in a file, STATUS in a main-side-only file, a STATUS block whose envelope disagrees with its head. */
  "badRecord",
  /** `seq` not strictly increasing. */
  "badSeq",
  /** `epoch` going backwards. */
  "badEpoch",
  /** `frame` not finite or negative. */
  "badFrame",
  /** A frame more than 1 s before an earlier-written record's in the same epoch. */
  "disorder",
  /** The INDEX record misplaced or its framing disagreeing with the header (its content failing bounds only warns). */
  "badIndex",
  /** The open was cancelled (Worker `cancel`). */
  "cancelled",
] as const;
export type CaptureErrorCode = (typeof CAPTURE_ERROR_CODES)[number];

/** Thrown by every decode step; never a raw `RangeError` from a `DataView` (§5.7). */
export class CaptureError extends Error {
  readonly code: CaptureErrorCode;
  /** Byte offset of the offending field: in the file for header fields, in the uncompressed payload otherwise; -1 when none. */
  readonly offset: number;
  constructor(code: CaptureErrorCode, offset: number, message: string) {
    super(`${code} at ${offset}: ${message}`);
    this.name = "CaptureError";
    this.code = code;
    this.offset = offset;
  }
}

/** The structured-clone form a Worker posts. */
export interface CaptureErrorInfo {
  code: CaptureErrorCode;
  offset: number;
  message: string;
}

/** A payload whose `len` disagrees with what its own fields say (`badLength`). `base` is added to `off` in the error. */
export function badLength(base: number, off: number, type: string, len: number, want: number): never {
  throw new CaptureError("badLength", base + off, `${type} payload is ${len} B, its fields say ${want} B`);
}

/** An enum, count or float outside its domain (`badValue`) at payload offset `at`. */
export function badValue(at: number, what: string): never {
  throw new CaptureError("badValue", at, what);
}
