/**
 * The host's table of texture import slots (ADR 0827, ADR 0831; `api-and-models.md` section 4.5, layout revision 6,
 * "Who allocates slots"): declared by seam T4, **filled by task B20** (with `render-wasm/src/seam.rs`'s
 * `seam_texture_release`, `render-wgpu/src/slots.rs`, and `render/babylon/coreCascades.ts`, whose fixed slot layout,
 * cascade maps in the low slots and alpha textures from 64, it replaces).
 *
 * **What it holds.** Per slot: the `GPUTexture` the core was given for it (`seam_texture_import`), compared by
 * identity, and the frame a row last named it; and a free list of slots. A feed asks for the slot of a texture
 * ({@link ImportSlots.acquire}): the table imports it on first use and hands back the slot it already has after. A row
 * that names a slot this frame says so ({@link ImportSlots.use}; an acquire counts as one). A slot no row named for a
 * whole frame is released ({@link ImportSlots.beforeFrame}, before the next `frame_begin`: `seam_texture_release`,
 * class A2, which may grow the memory), and returns to the free list, so a level that streams textures in and out
 * holds as many slots as it names at once.
 *
 * **Slot numbers.** Slot 0 is never handed out: it means "none" in a material row's `alpha_slot` (revision 6), so
 * every slot comes from 1, the cascade map's included. A slot is below {@link IMPORT_SLOTS_LIMIT}, which fits the
 * 16-bit slot columns (a cascade view's `texture_slot`).
 *
 * **The capacity** ({@link ImportSlots.highWater}, what `CoreHost.beginFrame` writes into `Capacities.import_slots`)
 * is the table's reservation: 0 until a slot is first handed out (the core then holds its default,
 * {@link IMPORT_SLOTS_DEFAULT}), after that the high-water mark of the slots handed out, rounded up to a power of two
 * and at least {@link IMPORT_SLOTS_MIN}. It is settled in `beforeFrame`, never shrinks, and bounds what `acquire`
 * hands out until the next `beforeFrame`, because the core refuses a slot past the capacity it was given at the last
 * `frame_begin`. An `acquire` that would need a slot past it returns 0 (the caller draws what needed it without the
 * core this frame, as for a texture the core refused), and the next `beforeFrame` grows the reservation. Rounding up
 * keeps the capacity flat while the textures named at once stay under it.
 *
 * **A texture its maker destroys** while a slot still holds it: the core's hold is a reference, never a use, until a
 * row names the slot in a frame the core draws. Whoever names the slot asks for it again each frame (`acquire` with the
 * `GPUTexture` it reads that frame), so a texture made again (a reload) is a new identity and takes another slot in that
 * frame, and the old slot, named by no row, is released at the next `beforeFrame`: after that frame's seams, never
 * inside them. The core's release also destroys what its passes made of the texture (`render_core::passes::
 * texture_release`), so nothing of the core keeps it past the release.
 *
 * **A replaced device** ({@link ImportSlots.forget}) frees every slot without a call: the core forgot its imports with
 * the device (`CoreHost.attachDevice`), so each texture is imported again on its next use. The reservation stays.
 *
 * **The descriptor** `seam_texture_import` takes (`desc`) is passed through as given; 0 is what the web passes.
 *
 * **The memory rule.** {@link ImportSlots.acquire} (on a first use), {@link ImportSlots.release} and
 * {@link ImportSlots.beforeFrame} (when it releases) call the core on its may-grow list: views taken before them are
 * stale. None is called inside a write window; `beforeFrame` runs before `frame_begin`, which takes every view again
 * anyway.
 *
 * **Per frame it allocates nothing**: slots are numbers, the per-slot state is in typed arrays, the textures in an array
 * indexed by slot, the free list a typed stack. `use` and `beforeFrame` touch nothing else; an `acquire` of a texture
 * already held is one identity lookup. Only a first use (an import, which allocates in the core anyway) and growing
 * past the arrays' length allocate.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { STATUS_OK } from "./abi";
import type { CoreMemory } from "./CoreMemory";

/** The slots the core holds while `Capacities.import_slots` is 0 (`render_wgpu::DEFAULT_IMPORT_SLOTS`). */
export const IMPORT_SLOTS_DEFAULT = 4096;
/** One past the highest slot the table hands out: slots fit the 16-bit slot columns of the layout. */
export const IMPORT_SLOTS_LIMIT = 65536;
/** The least reservation once a slot is handed out: a scene's maps and first alpha textures fit without a growth. */
export const IMPORT_SLOTS_MIN = 64;

/** See the file's header. */
export class ImportSlots {
  /** By slot: the texture it holds, or null. */
  private textures: unknown[] = [null];
  /** By slot: 1 when it holds a texture. */
  private held = new Uint8Array(IMPORT_SLOTS_MIN);
  /** By slot: the frame (`stamp`) a row last named it. */
  private usedAt = new Uint32Array(IMPORT_SLOTS_MIN);
  /** The free slots below `peak`, as a stack: `free[0..freeCount)`. */
  private free = new Uint32Array(IMPORT_SLOTS_MIN);
  private freeCount = 0;
  /** The next slot never handed out: one past the highest handed out. Slot 0 never is. */
  private peak = 1;
  /** One past the highest slot an `acquire` wanted, handed out or not: what the next reservation must cover. */
  private demand = 0;
  /** The reservation the core was last told (`highWater`), 0 before the first slot. */
  private reserved = 0;
  /**
   * This frame's number: a slot named this frame has it in `usedAt`. Never 0 (`usedAt`'s start). On a wrap a slot
   * last named 2^30 frames ago would be kept one frame longer, which is harmless.
   */
  private stamp = 1;
  /** Which slot holds a texture, by the texture's identity. */
  private readonly identity = new Map<unknown, number>();

  constructor(private readonly memory: CoreMemory) {}

  /**
   * What the host writes in `Capacities.import_slots` (the file's header, "The capacity"): 0 while no slot was handed
   * out, which leaves the core's default; then the reservation, a power of two at least {@link IMPORT_SLOTS_MIN}
   * that covers every slot handed out. Settled by {@link beforeFrame}; never shrinks.
   */
  get highWater(): number {
    return this.reserved;
  }

  /**
   * The slot that holds `texture` (a `GPUTexture` on the device the renderer shares with the core, compared by
   * identity), importing it now if no slot does (`seam_texture_import(slot, texture, desc)`, class A2). Counts as a use
   * this frame ({@link use}). 0 when the core refused the import, or no slot is free under the reservation (the next
   * {@link beforeFrame} grows it).
   */
  acquire(texture: unknown, desc = 0): number {
    if (texture === null || texture === undefined) return 0;
    const had = this.identity.get(texture);
    if (had !== undefined) {
      this.usedAt[had] = this.stamp;
      return had;
    }
    let slot: number;
    if (this.freeCount > 0) slot = this.free[--this.freeCount]!;
    else {
      const limit = this.reserved === 0 ? IMPORT_SLOTS_DEFAULT : this.reserved;
      if (this.peak >= limit) {
        if (this.peak + 1 > this.demand) this.demand = this.peak + 1;
        return 0;
      }
      slot = this.peak++;
      this.fit(this.peak);
    }
    if (this.memory.call.seam_texture_import(slot, texture, desc) >>> 0 !== STATUS_OK) {
      // The core's slot is empty after a refused import; the slot goes back for the next texture.
      this.free[this.freeCount++] = slot;
      return 0;
    }
    this.textures[slot] = texture;
    this.held[slot] = 1;
    this.usedAt[slot] = this.stamp;
    this.identity.set(texture, slot);
    return slot;
  }

  /** The texture `slot` holds, or null for a free slot (or slot 0). */
  texture(slot: number): unknown {
    return slot > 0 && slot < this.peak && this.held[slot] === 1 ? this.textures[slot] : null;
  }

  /**
   * A row names `slot` this frame (a material's `alpha_slot`, a cascade view's map): the slot is kept past the next
   * {@link beforeFrame}. A slot that holds nothing is ignored.
   */
  use(slot: number): void {
    if (slot > 0 && slot < this.peak && this.held[slot] === 1) this.usedAt[slot] = this.stamp;
  }

  /**
   * Ends the core's hold on `slot`'s texture now (`seam_texture_release`, class A2) and frees the slot. Returns the
   * core's status (`Ok` for a free slot too). Between frames or after the frame's last seam, never inside a write
   * window.
   */
  release(slot: number): number {
    const status = this.memory.call.seam_texture_release(slot >>> 0) >>> 0;
    if (slot > 0 && slot < this.peak && this.held[slot] === 1) this.drop(slot);
    return status;
  }

  /**
   * Before `frame_begin`: releases every slot no row named in the frame that ends (a call to the core each), settles
   * the reservation {@link highWater} reports, and starts this frame's uses. The host calls it every frame.
   */
  beforeFrame(): void {
    const stamp = this.stamp, held = this.held, usedAt = this.usedAt, peak = this.peak;
    for (let slot = 1; slot < peak; slot++) {
      if (held[slot] === 1 && usedAt[slot] !== stamp) {
        this.memory.call.seam_texture_release(slot);
        this.drop(slot);
      }
    }
    const wanted = this.demand > peak ? this.demand : peak;
    if (wanted > 1) {
      let reservation = IMPORT_SLOTS_MIN;
      while (reservation < wanted && reservation < IMPORT_SLOTS_LIMIT) reservation *= 2;
      if (reservation > this.reserved) this.reserved = reservation;
    }
    // Kept a small integer (under 2^30), which V8's lower tiers never box.
    this.stamp = stamp >= 0x3fffffff ? 1 : stamp + 1;
  }

  /**
   * The core was given another device and forgot its imports: every slot is free again, with no call. The host calls
   * it after every device attach. The reservation stays, so the capacity the core holds does not change.
   */
  forget(): void {
    this.identity.clear();
    this.freeCount = 0;
    for (let slot = this.peak - 1; slot >= 1; slot--) {
      this.textures[slot] = null;
      this.held[slot] = 0;
      this.free[this.freeCount++] = slot;
    }
  }

  /** Frees `slot`, which holds a texture: the table's side of a release. */
  private drop(slot: number): void {
    this.identity.delete(this.textures[slot]);
    this.textures[slot] = null;
    this.held[slot] = 0;
    this.free[this.freeCount++] = slot;
  }

  /** The per-slot arrays hold slots below `slots` (grown by doubling: an allocation only when the table grows). */
  private fit(slots: number): void {
    if (slots <= this.held.length) return;
    let size = this.held.length;
    while (size < slots) size *= 2;
    const held = new Uint8Array(size), usedAt = new Uint32Array(size), free = new Uint32Array(size);
    held.set(this.held);
    usedAt.set(this.usedAt);
    free.set(this.free.subarray(0, this.freeCount));
    this.held = held;
    this.usedAt = usedAt;
    this.free = free;
  }
}
