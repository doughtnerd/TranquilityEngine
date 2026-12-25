/**
 * The host's table of texture import slots (ADR 0827, ADR 0831; `api-and-models.md` section 4.5, layout revision 6,
 * "Who allocates slots"): **declared by seam T4, filled by task B20** (with `render-wasm/src/seam.rs`'s
 * `seam_texture_release`, `render-wgpu/src/backend.rs`, and `render/babylon/coreCascades.ts`, whose fixed slot layout,
 * cascade maps in the low slots and alpha textures from 64, it replaces).
 *
 * **What it holds.** Per slot: the `GPUTexture` the core was given for it (`seam_texture_import`), compared by
 * identity, and how many rows named it this frame; and a free list of slots. A feed asks for the slot of a texture
 * ({@link ImportSlots.acquire}): the table imports it on first use and hands back the slot it already has after. A row
 * that names a slot this frame says so ({@link ImportSlots.use}). A slot no row named for a whole frame is released
 * ({@link ImportSlots.beforeFrame}, before the next `frame_begin`: `seam_texture_release`, class A2, which may grow the
 * memory), and returns to the free list. The host sets `Capacities.import_slots` from the table's high-water mark
 * ({@link ImportSlots.highWater}), so `frame_begin` grows the backend's slot list to it.
 *
 * **Choices this seam made where the design is open** (B20 may refine them inside this file):
 *
 * - *Slot 0 is never handed out:* it means "none" in a material row's `alpha_slot` (revision 6), so every slot comes
 *   from 1, the cascade map's included.
 * - *The bound:* at most {@link IMPORT_SLOTS_LIMIT} slots (the backend's fixed cap of 4,096, `backend.rs:47`, which
 *   revision 6 makes the default). {@link ImportSlots.acquire} returns 0 when every slot is held: the caller then draws
 *   what needed it without the core, as for a texture the core refused.
 * - *A replaced device* ({@link ImportSlots.forget}) drops every slot without a call: the core forgot its imports with
 *   the device (`CoreHost.attachDevice`), so each texture is imported again on its next use.
 * - *The descriptor* `seam_texture_import` takes (`desc`) is passed through as given; 0 is what the proof passes.
 *
 * **The memory rule.** {@link ImportSlots.acquire} (on a first use), {@link ImportSlots.release} and
 * {@link ImportSlots.beforeFrame} call the core on its may-grow list: views taken before them are stale. None is
 * called inside a write window; `beforeFrame` runs before `frame_begin`, which takes every view again anyway.
 *
 * Per frame it allocates nothing: slots are numbers, the textures live in an array indexed by slot.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { CoreMemory } from "./CoreMemory";

/** The most slots the table hands out: the backend's default cap (`render-wgpu/src/backend.rs:47`). */
export const IMPORT_SLOTS_LIMIT = 4096;

/** See the file's header. */
export class ImportSlots {
  constructor(private readonly memory: CoreMemory) {}

  /**
   * One past the highest slot handed out since the core started: what the host writes in `Capacities.import_slots`.
   * 0 while no slot was handed out, which leaves the backend's default (as the proof's frames write it).
   */
  get highWater(): number {
    return 0;
  }

  /**
   * The slot that holds `texture` (a `GPUTexture` on the device the renderer shares with the core, compared by
   * identity), importing it now if no slot does (`seam_texture_import(slot, texture, desc)`, class A2). Counts as a use
   * this frame ({@link use}). 0 when the core refused the import or every slot is held.
   *
   * Not built: throws until task B20 fills it.
   */
  acquire(texture: unknown, desc = 0): number {
    void texture;
    void desc;
    void this.memory;
    return notBuilt();
  }

  /** The texture `slot` holds, or null for a free slot (or slot 0). Not built: throws until task B20 fills it. */
  texture(slot: number): unknown {
    void slot;
    return notBuilt();
  }

  /**
   * A row names `slot` this frame (a material's `alpha_slot`, a pass's target): the slot is kept past the next
   * {@link beforeFrame}. Not built: throws until task B20 fills it.
   */
  use(slot: number): void {
    void slot;
    notBuilt();
  }

  /**
   * Ends the core's hold on `slot`'s texture now (`seam_texture_release`, class A2) and frees the slot. Returns the
   * core's status (`Ok` for a free slot too). Between frames or after the frame's last seam, never inside a write
   * window. Not built: throws until task B20 fills it.
   */
  release(slot: number): number {
    void slot;
    return notBuilt();
  }

  /**
   * Before `frame_begin`: releases every slot no row named for a whole frame, and starts this frame's counts. The host
   * calls it every frame, so until task B20 fills it, it does nothing (and calls nothing).
   */
  beforeFrame(): void {}

  /**
   * The core was given another device and forgot its imports: every slot is free again, with no call. The host calls
   * it after every device attach, so until task B20 fills it, it does nothing.
   */
  forget(): void {}
}

function notBuilt(): never {
  throw new Error("The render core's import slots (seam_texture_release) are not built until B20 (api-and-models.md section 4.5).");
}
