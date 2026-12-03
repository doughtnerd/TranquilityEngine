/**
 * Binary encoding for netcode messages (ADR 0033): schema-driven, with optional quantization and
 * delta encoding against a baseline the receiver already has. The bit packing is in `bits.ts`.
 *
 * Per field type:
 * - `f32`: an IEEE float32 (32 bits). With `quantize`, rounded to the step and sent as a zigzag
 *   varint of the step count. A quantized value that isn't finite travels as 0, and step counts past ±2^51
 *   saturate there (ADR 0582): game code writing NaN never makes `write` throw.
 * - `i32`: a zigzag varint (1 byte for -64..63, 5 at most for any int32).
 * - `u8`: 8 bits.
 * - `bool` (ADR 0680): 1 bit.
 * - `f64`: an IEEE float64 (64 bits).
 * - `i8`, `i16`: zigzag varints, like `i32`; `u16`, `u32`: varints of the value as an int32 (so a
 *   delta wraps the same way).
 * Values are coerced as the receiver's typed arrays would store them (`Math.fround`, `| 0`,
 * `& 0xff`…), and `read` returns them that way: quantized fields come back rounded to the step.
 *
 * With a baseline, `write` sends a changed bit per field, then only the changed fields. Quantized
 * fields compare step counts, so noise below the step isn't a change. Changed `i32` and quantized
 * `f32` fields are delta-encoded: the varint carries the difference from the baseline (wrapping
 * at 32 bits for `i32`), which is small for the usual small per-tick changes. Full-precision `f32`
 * and `u8` fields are sent whole: their difference isn't smaller in bits.
 *
 * The codec is the one owner of how a field type travels (ADR 0457): callers that need a value as
 * the receiver will see it (`coerce`), whether two values encode the same (`sameAt`), or a schema's
 * on-wire description for the handshake (`signature`, `schemaSignature`) ask it instead of
 * repeating the rules.
 */
import type { ScalarSchema } from "../core/layout";
import { BitReaderImpl, BitWriterImpl } from "./bits";

/** Writes bits into a growing buffer. */
export interface BitWriter {
  writeBits(value: number, bits: number): void;
  writeBool(value: boolean): void;
  /** Unsigned variable-length integer. */
  writeVarUint(value: number): void;
  /** Signed variable-length integer (zigzag). */
  writeVarInt(value: number): void;
  writeFloat32(value: number): void;
  writeString(value: string): void;
  /** The bytes written so far (padded to a whole byte). */
  finish(): Uint8Array;
}

/** Reads what a BitWriter wrote, in the same order. */
export interface BitReader {
  readBits(bits: number): number;
  readBool(): boolean;
  readVarUint(): number;
  readVarInt(): number;
  readFloat32(): number;
  readString(): string;
  /** Bits not yet read. */
  readonly remaining: number;
}

/** Per-field encoding options, from `FieldOptions` or a data component's replication settings. */
export interface FieldEncoding {
  /** Round to this step and send as an integer (e.g. 0.01). Omitted: full precision. */
  quantize?: number;
}

/** How to encode a record of a schema. */
export interface RecordCodec<S extends ScalarSchema = ScalarSchema> {
  readonly schema: S;
  readonly fields: readonly string[];
  /**
   * Write `values`. With a `baseline`, write only what changed since it (a bit per field, then the
   * changed values) so the receiver needs the same baseline to read it.
   */
  write(writer: BitWriter, values: Readonly<Record<keyof S, number>>, baseline?: Readonly<Record<keyof S, number>>): void;
  /** Read what `write` wrote, given the same baseline. */
  read(reader: BitReader, baseline?: Readonly<Record<keyof S, number>>): Record<keyof S, number>;
  /**
   * The schema and its encoding as the handshake compares them (`schemaSignature`): `x:f32~0.01,jump:u8`.
   * Equal signatures, compatible codecs.
   */
  readonly signature: string;
  /** Field `i`'s quantize step, or 0 for none. */
  quantizeAt(i: number): number;
  /** `values` as the receiver reads them: each field coerced as `coerceAt` does. */
  coerce(values: Readonly<Record<keyof S, number>>): Record<keyof S, number>;
  /**
   * Field `i`'s value as it travels and the receiver reads it: `Math.fround` (and rounded to the step
   * when quantized), `| 0` or `& 0xff`. A quantized value that isn't finite reads as 0; one past the
   * step range saturates (ADR 0582).
   */
  coerceAt(i: number, value: number): number;
  /**
   * Whether two values of field `i` encode the same: a delta write sends no change for it. Quantized
   * fields compare step counts (non-finite as 0, saturated past the range, as `write` sends them).
   */
  sameAt(i: number, a: number, b: number): boolean;
}

/** How one field travels, as the handshake names it: `f32`, `f32~0.01` (quantized), `i32`, `u8`, or `str` (an RPC's string field). */
export function fieldSignature(kind: string, quantize = 0): string {
  return quantize ? `${kind}~${quantize}` : kind;
}

/**
 * A schema's fields and how each travels, in schema order: `name:kind[~step]`, comma-separated
 * (`x:f32~0.01,y:i32,name:str`). RPC and input descriptors in the handshake are built from it, so
 * its format is part of the wire: change it only with `NET_PROTOCOL_VERSION`.
 */
export function schemaSignature(schema: Readonly<Record<string, { readonly kind: string }>>, encoding: Readonly<Record<string, FieldEncoding | undefined>> = {}): string {
  return Object.keys(schema)
    .map((f) => `${f}:${fieldSignature(schema[f].kind, encoding[f]?.quantize)}`)
    .join(",");
}

/**
 * The most bits one field of `kind` can take in a record (its changed bit not counted): the bound replication's size
 * warning quotes (ADR 0680). A quantized `f32` is a varint of up to 8 bytes; `i32` and `u32` up to 5.
 */
export function worstCaseBits(kind: string, quantized = false): number {
  if (kind === "f32") return quantized ? 64 : 32;
  return ({ f64: 64, i8: 16, i16: 24, i32: 40, u8: 8, u16: 24, u32: 40, bool: 1 } as Record<string, number>)[kind] ?? 64;
}

export function createBitWriter(): BitWriter {
  return new BitWriterImpl();
}

export function createBitReader(data: Uint8Array): BitReader {
  return new BitReaderImpl(data);
}

const F32 = 0;
const F32Q = 1;
const I32 = 2;
const U8 = 3;
const BOOL = 4;
const F64 = 5;
const I8 = 6;
const I16 = 7;
const U16 = 8;
const U32 = 9;
const KIND_CODES: Readonly<Record<string, number>> = { f32: F32, i32: I32, u8: U8, bool: BOOL, f64: F64, i8: I8, i16: I16, u16: U16, u32: U32 };

/** f64 as two 32-bit words. */
const f64Scratch = new Float64Array(1);
const f64Words = new Uint32Array(f64Scratch.buffer);
const MAX_STEPS = 2 ** 51 - 1; // so a delta of two step counts still zigzags within 2^53

/** A codec for records of `schema` (a data component's, an RPC's or an input's). */
export function recordCodec<S extends ScalarSchema>(schema: S, encoding: Partial<Record<keyof S, FieldEncoding>> = {}): RecordCodec<S> {
  // The field plan, computed once.
  const fields = Object.keys(schema);
  const count = fields.length;
  const kinds = new Uint8Array(count);
  const steps = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const name = fields[i];
    const kind = schema[name].kind;
    const step = (encoding as Record<string, FieldEncoding | undefined>)[name]?.quantize;
    if (step !== undefined) {
      if (kind !== "f32") throw new Error(`recordCodec: field "${name}" is ${kind}; only f32 fields can be quantized`);
      if (!(step > 0 && Number.isFinite(step))) throw new Error(`recordCodec: field "${name}" has quantize ${step}; it must be a positive number`);
      kinds[i] = F32Q;
      steps[i] = step;
    } else {
      const code = KIND_CODES[kind];
      if (code === undefined) throw new Error(`recordCodec: field "${name}" is ${kind}; only numbers and booleans are encoded (f32, f64, i8, i16, i32, u8, u16, u32, bool)`);
      kinds[i] = code;
    }
  }
  // Which fields changed, between write's two passes (writes are synchronous, so one is enough).
  const changed = new Uint8Array(count);

  /** ADR 0582: a value that isn't finite counts as 0 steps, and one past ±MAX_STEPS saturates there; neither throws. */
  function stepCount(i: number, value: number): number {
    if (!Number.isFinite(value)) return 0;
    const n = Math.round(value / steps[i]);
    return n > MAX_STEPS ? MAX_STEPS : n < -MAX_STEPS ? -MAX_STEPS : n;
  }

  function writeField(w: BitWriter, i: number, v: number, base: number | undefined): void {
    switch (kinds[i]) {
      case F32:
        w.writeFloat32(v);
        break;
      case F32Q: {
        const n = stepCount(i, v);
        w.writeVarInt(base === undefined ? n : n - stepCount(i, base));
        break;
      }
      case I32:
      case I8:
      case I16:
      case U16:
      case U32: {
        const c = coerceAt(i, v) | 0;
        w.writeVarInt(base === undefined ? c : (c - (coerceAt(i, base) | 0)) | 0);
        break;
      }
      case BOOL:
        w.writeBits(v ? 1 : 0, 1);
        break;
      case F64:
        f64Scratch[0] = v;
        w.writeBits(f64Words[0]!, 32);
        w.writeBits(f64Words[1]!, 32);
        break;
      default:
        w.writeBits(v & 0xff, 8);
    }
  }

  function readField(r: BitReader, i: number, base: number | undefined): number {
    switch (kinds[i]) {
      case F32:
        return r.readFloat32();
      case F32Q: {
        const d = r.readVarInt();
        return Math.fround((base === undefined ? d : stepCount(i, base) + d) * steps[i]);
      }
      case I32:
      case I8:
      case I16:
      case U16:
      case U32: {
        const d = r.readVarInt();
        return coerceAt(i, base === undefined ? d : (coerceAt(i, base) | 0) + d);
      }
      case BOOL:
        return r.readBits(1);
      case F64:
        f64Words[0] = r.readBits(32);
        f64Words[1] = r.readBits(32);
        return f64Scratch[0]!;
      default:
        return r.readBits(8);
    }
  }

  function same(i: number, a: number, b: number): boolean {
    switch (kinds[i]) {
      case F32:
        return Object.is(Math.fround(a), Math.fround(b));
      case F32Q:
        return stepCount(i, a) === stepCount(i, b);
      case F64:
        return Object.is(+a, +b);
      default:
        return coerceAt(i, a) === coerceAt(i, b);
    }
  }

  /** An unchanged field reads as the baseline, coerced as if it had been sent (`coerceAt`). */
  function coerceAt(i: number, v: number): number {
    switch (kinds[i]) {
      case F32:
        return Math.fround(v);
      case F32Q:
        return Math.fround(stepCount(i, v) * steps[i]);
      case I32:
        return v | 0;
      case I8:
        return (v << 24) >> 24;
      case I16:
        return (v << 16) >> 16;
      case U16:
        return v & 0xffff;
      case U32:
        return v >>> 0;
      case BOOL:
        return v ? 1 : 0;
      case F64:
        return +v;
      default:
        return v & 0xff;
    }
  }

  return {
    schema,
    fields,
    signature: schemaSignature(schema, encoding as Record<string, FieldEncoding | undefined>),
    quantizeAt: (i) => steps[i],
    coerceAt,
    sameAt: same,
    coerce(values) {
      const v = values as Record<string, number>;
      const out: Record<string, number> = {};
      for (let i = 0; i < count; i++) out[fields[i]] = coerceAt(i, v[fields[i]]);
      return out as Record<keyof S, number>;
    },
    write(writer, values, baseline) {
      const v = values as Record<string, number>;
      if (!baseline) {
        for (let i = 0; i < count; i++) writeField(writer, i, v[fields[i]], undefined);
        return;
      }
      const b = baseline as Record<string, number>;
      for (let i = 0; i < count; i++) {
        const c = same(i, v[fields[i]], b[fields[i]]) ? 0 : 1;
        changed[i] = c;
        writer.writeBits(c, 1);
      }
      for (let i = 0; i < count; i++) {
        if (changed[i]) writeField(writer, i, v[fields[i]], b[fields[i]]);
      }
    },
    read(reader, baseline) {
      const out: Record<string, number> = {};
      if (!baseline) {
        for (let i = 0; i < count; i++) out[fields[i]] = readField(reader, i, undefined);
        return out as Record<keyof S, number>;
      }
      const b = baseline as Record<string, number>;
      for (let i = 0; i < count; i++) changed[i] = reader.readBits(1);
      for (let i = 0; i < count; i++) {
        const name = fields[i];
        out[name] = changed[i] ? readField(reader, i, b[name]) : coerceAt(i, b[name]);
      }
      return out as Record<keyof S, number>;
    },
  };
}
