// H2, ADR 0162 A3 (C6), split out of the clip registry by ADR 0535: the reserved clips, the HRIR tables under ids
// 0xFFFF0000..0xFFFF00FF and the MagLS filters under `MAGLS_CLIP_ID`. No fetch or decode: each is a finished blob kept
// here for paced sending and for a rebuild's re-send, never counted in the ceiling, ready on the core's clip event 4
// (hrtfReady) or 1, and held until released. `ClipRegistry.acquireReserved`, `updateReserved` and the reserved branches
// of its other members delegate here (their contract is documented on `ClipRegistry`).
import { ClipEvent, ClipFormat, MAGLS_CLIP_ID } from "../wire.generated";
import type { ClipInfo, ClipResidentListener, ClipState, ReservedClipData } from "./clipTypes";
import type { ClipUploader } from "./clipUploader";
import type { ClipWire } from "./clipWire";
import { clipSampleBytes } from "./clipBytes";

/** The reserved HRIR clip id range (api-and-models 4.1). */
const RESERVED_CLIP_FIRST = 0xffff0000;
export const RESERVED_CLIP_LAST = 0xffff00ff;

/** Throws unless `data` is a valid reserved blob for `id` (format 2 in the HRIR range, format 4 at `MAGLS_CLIP_ID`). */
function checkReserved(id: number, data: ReservedClipData): void {
  const hrir = Number.isInteger(id) && id >= RESERVED_CLIP_FIRST && id <= RESERVED_CLIP_LAST;
  if (!hrir && id !== MAGLS_CLIP_ID) throw new Error(`audio: ${id} is not a reserved clip id`);
  const format = hrir ? ClipFormat.HRIR : ClipFormat.MagLS;
  if (data.format !== format || data.bytes.byteLength === 0 || data.bytes.byteLength % clipSampleBytes(format) !== 0) {
    throw new Error(hrir ? "audio: a reserved clip needs an even-length format 2 blob" : "audio: the MagLS clip needs a format 4 blob whose length is a multiple of 4");
  }
}

/** A reserved clip: its blob stays here for paced sending and for a rebuild's re-send. */
interface ReservedSlot {
  readonly id: number;
  state: ClipState;
  data: ReservedClipData;
  /** True while CLIP_BEGIN has gone out and no CLIP_UNLOAD has. */
  begun: boolean;
  /** Bumped by each `update`: only the newest pending blob lands. */
  updates: number;
  /** An `update` blob is pending: `data` is stale and is not sent again. */
  held: boolean;
  readonly listeners: Set<ClipResidentListener>;
}

/** Words of `data`'s blob (int16 for format 2, f32 for format 4): its CLIP_BEGIN's `frames`. */
const wordsOf = (data: ReservedClipData): number => data.bytes.byteLength / clipSampleBytes(data.format);

/** What the reserved clips need from their registry. */
export interface ReservedClipsDeps {
  readonly wire: ClipWire;
  readonly uploader: ClipUploader;
  readonly warn: (message: string) => void;
}

/** The registry's reserved clips. Every member taking an id answers only for a reserved id it holds. */
export class ReservedClips {
  private readonly slots = new Map<number, ReservedSlot>();

  constructor(private readonly deps: ReservedClipsDeps) {}

  has(id: number): boolean {
    return this.slots.has(id);
  }

  /** `ClipRegistry.acquireReserved`. */
  acquire(id: number, data: ReservedClipData): void {
    checkReserved(id, data);
    if (this.slots.has(id)) return;
    const res: ReservedSlot = { id, state: "copying", data, begun: false, updates: 0, held: false, listeners: new Set() };
    this.slots.set(id, res);
    this.begin(res);
  }

  /** `ClipRegistry.updateReserved`. */
  update(id: number, next: Promise<ReservedClipData>): void {
    const res = this.slots.get(id);
    if (!res) return;
    const token = ++res.updates;
    res.held = true;
    this.deps.uploader.cancel(id);
    const current = () => this.slots.get(id) === res && res.updates === token;
    next.then(
      (data) => {
        if (!current()) return;
        res.held = false;
        try {
          checkReserved(id, data);
        } catch {
          res.state = "failed";
          return;
        }
        res.data = data;
        // The resend came while it was pending (the core has nothing for it): send it now. Otherwise the resend will.
        if (!res.begun) {
          res.state = "copying";
          this.begin(res);
        }
      },
      () => {
        if (!current()) return;
        res.held = false;
        res.state = "failed";
      },
    );
  }

  /** Lets go of reserved clip `id` (CLIP_UNLOAD when it was begun); false when `id` isn't one held here. */
  release(id: number): boolean {
    const res = this.slots.get(id);
    if (!res) return false;
    this.slots.delete(id);
    this.deps.uploader.cancel(id);
    if (res.begun) this.deps.wire.unload(id);
    return true;
  }

  state(id: number): ClipState | null {
    return this.slots.get(id)?.state ?? null;
  }

  info(id: number): ClipInfo | null {
    const res = this.slots.get(id);
    return res ? infoOf(res) : null;
  }

  /** `ClipRegistry.onResident` for a reserved id (null: not one held here). A failed reserved clip never calls back. */
  onResident(id: number, listener: ClipResidentListener): (() => void) | null {
    const res = this.slots.get(id);
    if (!res) return null;
    if (res.state === "ready") {
      listener(infoOf(res));
      return () => {};
    }
    res.listeners.add(listener);
    return () => void res.listeners.delete(listener);
  }

  /** The core's clip event `code` for `id`; false when `id` isn't one held here. */
  applyClipEvent(id: number, code: number): boolean {
    const res = this.slots.get(id);
    if (!res) return false;
    if ((code === ClipEvent.HrtfReady || code === ClipEvent.Resident) && res.state === "copying") {
      res.state = "ready";
      const info = infoOf(res);
      const listeners = [...res.listeners];
      res.listeners.clear();
      for (const l of listeners) {
        try {
          l(info);
        } catch (err) {
          console.error("[myco] clip listener failed:", err);
        }
      }
    } else if (code === ClipEvent.RefusedCeiling || code === ClipEvent.RefusedGrow) {
      res.state = "failed";
      this.deps.warn("audio: the HRIR table was refused by the core");
    }
    return true;
  }

  /** A3.4a's rebuild: every begun reserved clip is sent again from its kept blob (or once its pending blob lands). */
  resend(): void {
    for (const res of this.slots.values()) {
      if (!res.begun || res.state === "failed") continue;
      this.deps.uploader.cancel(res.id);
      res.state = "copying";
      if (res.held) res.begun = false; // stale: the new core gets the pending blob when it lands
      else this.begin(res);
    }
  }

  /** Pushes the ids of the ready reserved clips onto `out`. */
  readyIds(out: number[]): void {
    for (const res of this.slots.values()) if (res.state === "ready") out.push(res.id);
  }

  private begin(res: ReservedSlot): void {
    res.begun = true;
    this.deps.wire.begin(res.id, { frames: wordsOf(res.data), channels: 1, sampleRate: res.data.sampleRate, format: res.data.format });
    this.deps.uploader.enqueueBlob(res.id, res.data.bytes, clipSampleBytes(res.data.format));
  }
}

const infoOf = (res: ReservedSlot): ClipInfo => ({
  id: res.id,
  path: "",
  state: res.state,
  refs: 1,
  frames: wordsOf(res.data),
  channels: 1,
  sampleRate: res.data.sampleRate,
  format: res.data.format,
  bytes: 0,
  failure: null,
});
