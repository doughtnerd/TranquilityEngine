/**
 * @internal The frame records (`docs/design/0827-render-core/layouts.md` sections 26 and 27): what a frame says of a
 * lighting feature as one record, which the core reads behind the frame's settings (`render_core::scene::records`). A
 * feature whose record is not there is off.
 *
 * **A writer** takes the frame's from `FrameInputs.records` in its `prepare`, asks for its record's place and writes its
 * fields there; the host puts the records behind the settings, and a frame drawn in a worker carries them in its packet:
 *
 * ```ts
 * const at = settings.records!.add(SKY_VALUES), data = settings.records!.data;
 * data.setFloat32(at + SKY_VALUES.fields.exposure.offset, sky.exposure, true);
 * ```
 *
 * The core refuses a frame with a second record of a kind there is one of, by name. A record needs a line in
 * {@link FRAME_RECORDS}, and the textures it names one in {@link RECORD_TEXTURES}.
 */
import { AMBIENT_OCCLUSION, CAPACITIES, CLOUD_VALUES, COOKIE_RECT, FRAME_SETTINGS, GLOBAL_ILLUMINATION, IES_PROFILE, SKY_VALUES, VIRTUAL_SHADOWS } from "./abi";

/** The bytes `args_ptr` gives (`ARGS_BYTES`), which the capacities, the settings and the records are written in. */
const ARGS_BYTES = 4096;
/** Each record starts on a multiple of this from the settings' end. */
const ALIGN = 8;
/** The most bytes of records a frame has (`render_core::scene::records::MOST`). */
export const FRAME_RECORDS_MOST = ARGS_BYTES - Math.ceil(CAPACITIES.stride / ALIGN) * ALIGN - FRAME_SETTINGS.stride;

/** Every kind of frame record. */
export const FRAME_RECORDS = { SKY_VALUES, CLOUD_VALUES, AMBIENT_OCCLUSION, VIRTUAL_SHADOWS, GLOBAL_ILLUMINATION, COOKIE_RECT, IES_PROFILE } as const;
export type FrameRecordLayout = (typeof FRAME_RECORDS)[keyof typeof FRAME_RECORDS];

const LAYOUTS: readonly FrameRecordLayout[] = Object.values(FRAME_RECORDS);

/** Where a record names a texture, by its kind: the page's handle, which a worker's core knows by another (`worker/workerAssets.ts`). */
const RECORD_TEXTURES: readonly { readonly opcode: number; readonly offset: number }[] = [
  { opcode: SKY_VALUES.opcode, offset: SKY_VALUES.fields.moonTexture.offset },
  { opcode: SKY_VALUES.opcode, offset: SKY_VALUES.fields.milkyWayTexture.offset },
  { opcode: COOKIE_RECT.opcode, offset: COOKIE_RECT.fields.image.offset },
];

const aligned = (at: number): number => Math.ceil(at / ALIGN) * ALIGN;

/** One frame's records, in a block kept for the host's life: a frame that writes the same ones allocates nothing. */
export class FrameRecords {
  /** The records' bytes, little-endian: a record's fields are at its place ({@link add}) plus their offsets. */
  readonly data = new DataView(new ArrayBuffer(FRAME_RECORDS_MOST));
  private used = 0;

  /** The bytes written this frame (`FrameSettings.frame_record_bytes`). */
  get length(): number {
    return this.used;
  }

  /** A record of `layout` this frame, all zero behind its header: where it starts in {@link data}. Throws when the frame's are full. */
  add(layout: FrameRecordLayout): number {
    const at = aligned(this.used), end = at + layout.stride;
    if (end > FRAME_RECORDS_MOST) throw new RangeError(`[myco] a frame's records are at most ${FRAME_RECORDS_MOST} bytes, and one more of ${layout.stride} (kind 0x${layout.opcode.toString(16)}) would make them ${end}`);
    for (let word = this.used; word < end; word += 4) this.data.setUint32(word, 0);
    this.data.setUint16(at, layout.opcode, true);
    this.data.setUint16(at + 2, layout.version, true);
    this.used = end;
    return at;
  }

  /** No record: a new frame. */
  clear(): void {
    this.used = 0;
  }

  /** Copies the frame's records to `at` in `into` (whole words: every record's stride is). */
  copyTo(into: DataView, at: number): void {
    const data = this.data;
    for (let word = 0; word < this.used; word += 4) into.setUint32(at + word, data.getUint32(word));
  }
}

/** Puts `core(handle)` in the place of every texture handle the `length` bytes of records at `at` in `data` name. */
export function mapRecordTextures(data: DataView, at: number, length: number, core: (page: number) => number): void {
  for (let place = 0; place < length; ) {
    const opcode = data.getUint16(at + place, true);
    let stride = 0;
    for (let i = 0; i < LAYOUTS.length; i++) if (LAYOUTS[i]!.opcode === opcode) stride = LAYOUTS[i]!.stride;
    if (stride === 0 || place + stride > length) return; // (the core refuses the frame, and says which)
    for (let i = 0; i < RECORD_TEXTURES.length; i++) {
      const texture = RECORD_TEXTURES[i]!;
      if (texture.opcode !== opcode) continue;
      const handle = at + place + texture.offset;
      data.setUint32(handle, core(data.getUint32(handle, true)), true);
    }
    place = aligned(place + stride);
  }
}
