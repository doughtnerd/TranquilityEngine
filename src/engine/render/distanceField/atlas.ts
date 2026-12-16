/**
 * The mesh-field atlas on the CPU (ADR 0784 §2): which mesh fields are resident, where each sits in the atlas pages,
 * and the `FIELD_ENTRY` rows the kernels read. Renderer-neutral, no Babylon, no GPU calls: the owner of the textures
 * (wave 2) uploads what `uploads` lists and the rows `dirtyRows` lists. Internal: not public API.
 *
 * - **Pages:** `pages` cubes of `ATLAS_PAGE_SIZE`³ `r8unorm` texels (WebGPU has no 3D texture arrays). Boxes are placed
 *   by a shelf allocator: a page is cut into slabs along z, a slab into shelves along y, a shelf filled along x. A box
 *   needs no border: the sampler's coordinate is clamped half a texel inside its box.
 * - **Streaming** (Lumen p. 35): a mesh is resident while an instance of it is in the field (`retain` on the first,
 *   `release` on the last), at level 0 and its mip.
 * - **Budget:** past `budgetBytes` (or the pages' room), the farthest meshes (by `setDistance`, the nearest instance's
 *   distance to the camera) drop to their mip, and only once every mesh is at its mip do the farthest drop out: a mesh
 *   missing from the field is a hole light leaks through, worse than a coarse one. A mesh whose box finds no room even
 *   after a repack keeps its mip, or nothing. Both are counted (`meshesAtMip`, `meshesDropped`); a mesh that drops is
 *   placed again as the pressure eases.
 * - **Fragmentation:** a shelf is freed when its last box leaves, a slab when its last shelf does; when a box finds no
 *   room though the budget allows it, every page is packed again from scratch (`repacks`) and every resident box is
 *   uploaded again.
 *
 * `update()` does the work for a frame: no allocation once the mesh count has stopped growing (the tables grow by
 * doubling when meshes are registered, which happens at load).
 */
import type { MeshField } from "../../models/distanceField/format";
import { ATLAS_PAGE_SIZE, FIELD_ENTRY, FIELD_ENTRY_FLAGS, NONE } from "./layout";

/** What the atlas may hold. */
export interface AtlasOptions {
  /** Atlas pages (`ATLAS_PAGE_SIZE`³ bytes each), at most `MAX_ATLAS_PAGES`. */
  readonly pages: number;
  /** Bytes of resident fields at most (level 0s and mips); the pages' total when larger. */
  readonly budgetBytes: number;
}

/** A mesh's residency: not in the atlas, only its half-resolution mip, or level 0 and the mip. */
export const Residency = { OUT: 0, MIP: 1, FULL: 2 } as const;
export type Residency = (typeof Residency)[keyof typeof Residency];

/** An upload to do: `LEVEL0` or `MIP` of the mesh in row `slot`, to its row's texel and page. */
export const UPLOAD_LEVEL0 = 0;
export const UPLOAD_MIP = 1;

const SIZE = ATLAS_PAGE_SIZE;

/** A placed box: page, first texel. */
interface Place {
  page: number;
  x: number;
  y: number;
  z: number;
}

/** A shelf: a row of boxes along x at (y, z) in a slab, `height` texels high (y) and its slab's depth (z). */
interface Shelf {
  y: number;
  height: number;
  /** The next free x. */
  cursor: number;
  /** Boxes still on it. */
  boxes: number;
}

/** A slab: shelves along y over a z range of a page. */
interface Slab {
  z: number;
  depth: number;
  /** The next free y. */
  cursor: number;
  readonly shelves: Shelf[];
}

/** The shelf allocator over the pages. */
class ShelfPacker {
  readonly slabs: Slab[][];
  /** The next free z of each page. */
  readonly zCursor: Int32Array;

  constructor(readonly pages: number) {
    this.slabs = Array.from({ length: pages }, () => []);
    this.zCursor = new Int32Array(pages);
  }

  clear(): void {
    for (let p = 0; p < this.pages; p++) {
      this.slabs[p]!.length = 0;
      this.zCursor[p] = 0;
    }
  }

  /** A place for a box of `w × h × d` texels, written into `out`, or false when none is free. */
  place(w: number, h: number, d: number, out: Place): boolean {
    if (w > SIZE || h > SIZE || d > SIZE) return false;
    for (let p = 0; p < this.pages; p++) {
      for (const slab of this.slabs[p]!) {
        if (slab.depth < d) continue;
        // An existing shelf with room and the height, then a new shelf in the slab.
        for (const shelf of slab.shelves) {
          if (shelf.height >= h && shelf.cursor + w <= SIZE && (shelf.boxes > 0 || shelf.height <= h * 2)) return this.put(p, slab, shelf, w, out);
        }
        if (slab.cursor + h <= SIZE) {
          const shelf: Shelf = { y: slab.cursor, height: h, cursor: 0, boxes: 0 };
          slab.cursor += h;
          slab.shelves.push(shelf);
          return this.put(p, slab, shelf, w, out);
        }
      }
      if (this.zCursor[p]! + d <= SIZE) {
        const slab: Slab = { z: this.zCursor[p]!, depth: d, cursor: h, shelves: [] };
        this.zCursor[p] = this.zCursor[p]! + d;
        const shelf: Shelf = { y: 0, height: h, cursor: 0, boxes: 0 };
        slab.shelves.push(shelf);
        this.slabs[p]!.push(slab);
        return this.put(p, slab, shelf, w, out);
      }
    }
    return false;
  }

  private put(page: number, slab: Slab, shelf: Shelf, w: number, out: Place): boolean {
    out.page = page;
    out.x = shelf.cursor;
    out.y = shelf.y;
    out.z = slab.z;
    shelf.cursor += w;
    shelf.boxes++;
    return true;
  }

  /** The box at `at` leaves: its shelf is reset once empty, and its slab (and the page's end) once all its shelves are. */
  free(at: Place): void {
    const slabs = this.slabs[at.page]!;
    const s = slabs.findIndex((slab) => slab.z === at.z);
    const slab = slabs[s];
    if (!slab) return;
    const shelf = slab.shelves.find((sh) => sh.y === at.y);
    if (!shelf || --shelf.boxes > 0) return;
    shelf.cursor = 0;
    // Trailing empty shelves give their height back to the slab; an empty last slab gives its depth back to the page.
    while (slab.shelves.length && slab.shelves[slab.shelves.length - 1]!.boxes === 0) slab.cursor = slab.shelves.pop()!.y;
    while (slabs.length && slabs[slabs.length - 1]!.shelves.length === 0) this.zCursor[at.page] = slabs.pop()!.z;
  }
}

/** The CPU side of the mesh-field atlas. */
export class MeshFieldAtlas {
  /** `FIELD_ENTRY` rows, one per registered mesh (row = slot), as f32 and u32 views of one buffer. */
  entriesF32: Float32Array;
  entriesU32: Uint32Array;
  /** Rows changed since `takeChanges`, and how many. */
  dirtyRows: Uint32Array;
  dirtyCount = 0;
  /** Uploads to do since `takeChanges`: pairs of (slot, `UPLOAD_LEVEL0` | `UPLOAD_MIP`), and how many pairs. */
  uploads: Uint32Array;
  uploadCount = 0;
  /** Atlas bytes in use, meshes held at their mip and meshes dropped out by the budget (counters, this update). */
  bytes = 0;
  meshesAtMip = 0;
  meshesDropped = 0;
  /** Times every page was packed again (fragmentation). */
  repacks = 0;

  private capacity = 0;
  private fields: (MeshField | null)[] = [];
  private refs = new Uint32Array(0);
  private distance = new Float32Array(0);
  private residency = new Uint8Array(0);
  private dirtyMark = new Uint8Array(0);
  private level0 = new Int32Array(0);
  private mip = new Int32Array(0);
  /** Slots in use, and the free list. */
  private free: number[] = [];
  private used = 0;
  /** Scratch: the referenced slots, sorted by distance. */
  private order = new Uint32Array(0);
  private readonly packer: ShelfPacker;
  private readonly place: Place = { page: 0, x: 0, y: 0, z: 0 };
  private readonly budget: number;

  constructor(options: AtlasOptions) {
    this.packer = new ShelfPacker(options.pages);
    this.budget = Math.min(options.budgetBytes, options.pages * SIZE ** 3);
    this.entriesF32 = new Float32Array(0);
    this.entriesU32 = new Uint32Array(0);
    this.dirtyRows = new Uint32Array(0);
    this.uploads = new Uint32Array(0);
    this.grow(16);
  }

  /** The mesh field in `slot`, or null. */
  field(slot: number): MeshField | null {
    return this.fields[slot] ?? null;
  }

  /** `slot`'s residency. */
  residencyOf(slot: number): Residency {
    return this.residency[slot] as Residency;
  }

  /** Registers `field` (not yet resident); returns its slot, the `FIELD_ENTRY` row instances name. */
  register(field: MeshField): number {
    let slot = this.free.pop();
    if (slot === undefined) {
      if (this.used === this.capacity) this.grow(this.capacity * 2);
      slot = this.used++;
    }
    this.fields[slot] = field;
    this.refs[slot] = 0;
    this.distance[slot] = Infinity;
    this.residency[slot] = Residency.OUT;
    this.writeRow(slot);
    return slot;
  }

  /** Forgets `slot` (its instances are gone); its boxes are freed. */
  unregister(slot: number): void {
    if (!this.fields[slot]) return;
    this.setResidency(slot, Residency.OUT);
    this.fields[slot] = null;
    this.refs[slot] = 0;
    this.free.push(slot);
  }

  /** An instance of `slot`'s mesh came into the field. */
  retain(slot: number): void {
    this.refs[slot] = this.refs[slot]! + 1;
  }

  /** An instance of `slot`'s mesh left the field. */
  release(slot: number): void {
    if (this.refs[slot]! > 0) this.refs[slot] = this.refs[slot]! - 1;
  }

  /** The distance from the camera to `slot`'s nearest instance (the budget drops the farthest first). */
  setDistance(slot: number, distance: number): void {
    this.distance[slot] = distance;
  }

  /**
   * The frame's residency: every referenced mesh resident at level 0, the farthest dropped to their mip and then out
   * while over the budget or out of room; unreferenced meshes out. Writes the changed rows and the uploads.
   */
  update(): void {
    // Referenced slots, nearest first; unreferenced ones leave.
    let n = 0;
    for (let s = 0; s < this.used; s++) {
      if (!this.fields[s]) continue;
      if (this.refs[s] === 0) this.setResidency(s, Residency.OUT);
      else this.order[n++] = s;
    }
    const order = this.order.subarray(0, n);
    order.sort(this.byDistance);
    // The budget: everything at level 0, then from the farthest down to the mip, then out, until it fits.
    let total = 0;
    for (let i = 0; i < n; i++) {
      this.wanted[order[i]!] = Residency.FULL;
      total += this.bytesAt(order[i]!, Residency.FULL);
    }
    for (let i = n - 1; i >= 0 && total > this.budget; i--) {
      const s = order[i]!;
      total -= this.bytesAt(s, Residency.FULL) - this.bytesAt(s, Residency.MIP);
      this.wanted[s] = Residency.MIP;
    }
    for (let i = n - 1; i >= 0 && total > this.budget; i--) {
      const s = order[i]!;
      total -= this.bytesAt(s, Residency.MIP);
      this.wanted[s] = Residency.OUT;
    }
    // Drops first (they free room), then promotions nearest first; a box that finds no room repacks once, and a mesh
    // that still finds none keeps its mip, or nothing.
    for (let i = 0; i < n; i++) {
      const s = order[i]!;
      if (this.wanted[s]! < this.residency[s]!) this.setResidency(s, this.wanted[s] as Residency);
    }
    let repacked = false;
    for (let i = 0; i < n; i++) {
      const s = order[i]!;
      const want = this.wanted[s] as Residency;
      if (this.residency[s]! >= want || this.setResidency(s, want)) continue;
      if (!repacked) {
        repacked = true;
        this.repack(order);
        if (this.residency[s]! >= want || this.setResidency(s, want)) continue;
      }
      if (want === Residency.FULL && this.residency[s] !== Residency.MIP) this.setResidency(s, Residency.MIP);
    }
    let atMip = 0, dropped = 0;
    for (let i = 0; i < n; i++) {
      const r = this.residency[order[i]!];
      if (r === Residency.MIP) atMip++;
      else if (r === Residency.OUT) dropped++;
    }
    this.meshesAtMip = atMip;
    this.meshesDropped = dropped;
  }

  /** Nearer first (the sort's comparator, kept so sorting allocates nothing). */
  private readonly byDistance = (a: number, b: number): number => this.distance[a]! - this.distance[b]!;

  /** Hands over the dirty rows and uploads: the counts go back to zero (the arrays are reused). */
  takeChanges(): void {
    for (let i = 0; i < this.dirtyCount; i++) this.dirtyMark[this.dirtyRows[i]!] = 0;
    this.dirtyCount = 0;
    this.uploadCount = 0;
  }

  /** Desired residency this update (scratch). */
  private wanted = new Uint8Array(0);

  /** Bytes `slot` holds at residency `r`. */
  private bytesAt(slot: number, r: Residency): number {
    const f = this.fields[slot]!;
    if (r === Residency.OUT) return 0;
    const mip = f.mipDims[0] * f.mipDims[1] * f.mipDims[2];
    return r === Residency.MIP ? mip : mip + f.dims[0] * f.dims[1] * f.dims[2];
  }

  /** Moves `slot` to residency `r`, placing or freeing boxes; false (nothing changed) when a box finds no room. */
  private setResidency(slot: number, r: Residency): boolean {
    const current = this.residency[slot] as Residency;
    if (current === r) return true;
    const f = this.fields[slot]!;
    const wantMip = r !== Residency.OUT, wantLevel0 = r === Residency.FULL;
    const hasMip = this.mip[slot * 4]! >= 0, hasLevel0 = this.level0[slot * 4]! >= 0;
    // Place first (the larger box first, as shelves favour it), so a failure leaves the slot as it was.
    const placeLevel0 = wantLevel0 && !hasLevel0, placeMip = wantMip && !hasMip;
    if (placeLevel0) {
      if (!this.packer.place(f.dims[0], f.dims[1], f.dims[2], this.place)) return false;
      this.store(this.level0, slot);
    }
    if (placeMip) {
      if (!this.packer.place(f.mipDims[0], f.mipDims[1], f.mipDims[2], this.place)) {
        if (placeLevel0) this.release4(this.level0, slot);
        return false;
      }
      this.store(this.mip, slot);
    }
    if (placeLevel0) this.queueUpload(slot, UPLOAD_LEVEL0);
    if (placeMip) this.queueUpload(slot, UPLOAD_MIP);
    if (!wantLevel0 && hasLevel0) this.release4(this.level0, slot);
    if (!wantMip && hasMip) this.release4(this.mip, slot);
    this.bytes += this.bytesAt(slot, r) - this.bytesAt(slot, current);
    this.residency[slot] = r;
    this.writeRow(slot);
    return true;
  }

  /** Frees every box and places the resident ones again, nearest first, all uploaded again. */
  private repack(order: Uint32Array): void {
    this.repacks++;
    this.packer.clear();
    for (let s = 0; s < this.used; s++) {
      if (!this.fields[s] || this.residency[s] === Residency.OUT) continue;
      this.level0[s * 4] = -1;
      this.mip[s * 4] = -1;
      this.bytes -= this.bytesAt(s, this.residency[s] as Residency);
      this.residency[s] = Residency.OUT;
    }
    for (let i = 0; i < order.length; i++) {
      const s = order[i]!;
      const want = this.wanted[s] as Residency;
      if (want === Residency.OUT) continue;
      if (!this.setResidency(s, want) && want === Residency.FULL) this.setResidency(s, Residency.MIP);
    }
    for (let s = 0; s < this.used; s++) if (this.fields[s] && this.residency[s] === Residency.OUT) this.writeRow(s);
  }

  private store(boxes: Int32Array, slot: number): void {
    boxes[slot * 4] = this.place.page;
    boxes[slot * 4 + 1] = this.place.x;
    boxes[slot * 4 + 2] = this.place.y;
    boxes[slot * 4 + 3] = this.place.z;
  }

  private release4(boxes: Int32Array, slot: number): void {
    const p = this.place;
    p.page = boxes[slot * 4]!;
    p.x = boxes[slot * 4 + 1]!;
    p.y = boxes[slot * 4 + 2]!;
    p.z = boxes[slot * 4 + 3]!;
    this.packer.free(p);
    boxes[slot * 4] = -1;
  }

  private queueUpload(slot: number, level: number): void {
    if (this.uploadCount * 2 + 2 > this.uploads.length) this.uploads = grown(this.uploads, this.uploads.length * 2);
    this.uploads[this.uploadCount * 2] = slot;
    this.uploads[this.uploadCount * 2 + 1] = level;
    this.uploadCount++;
  }

  /** Writes `slot`'s `FIELD_ENTRY` row and marks it dirty. */
  private writeRow(slot: number): void {
    const f = this.fields[slot]!;
    const at = slot * FIELD_ENTRY.WORDS;
    const F = this.entriesF32, U = this.entriesU32;
    for (let a = 0; a < 3; a++) {
      F[at + FIELD_ENTRY.LOCAL_MIN + a] = f.min[a]!;
      U[at + FIELD_ENTRY.DIMS + a] = f.dims[a]!;
    }
    F[at + FIELD_ENTRY.VOXEL] = f.voxel;
    const r = this.residency[slot] as Residency;
    const level0 = this.level0[slot * 4]! >= 0, mip = this.mip[slot * 4]! >= 0;
    U[at + FIELD_ENTRY.PAGE] = level0 ? this.level0[slot * 4]! : NONE;
    U[at + FIELD_ENTRY.MIP_PAGE] = mip ? this.mip[slot * 4]! : NONE;
    for (let a = 0; a < 3; a++) {
      U[at + FIELD_ENTRY.TEXEL + a] = level0 ? this.level0[slot * 4 + 1 + a]! : 0;
      U[at + FIELD_ENTRY.MIP_TEXEL + a] = mip ? this.mip[slot * 4 + 1 + a]! : 0;
    }
    U[at + FIELD_ENTRY.FLAGS] = r === Residency.FULL ? FIELD_ENTRY_FLAGS.RESIDENT : r === Residency.MIP ? FIELD_ENTRY_FLAGS.MIP_ONLY : 0;
    if (!this.dirtyMark[slot]) {
      this.dirtyMark[slot] = 1;
      this.dirtyRows[this.dirtyCount++] = slot;
    }
  }

  private grow(capacity: number): void {
    this.capacity = capacity;
    const buffer = new ArrayBuffer(capacity * FIELD_ENTRY.WORDS * 4);
    const f32 = new Float32Array(buffer);
    f32.set(this.entriesF32);
    this.entriesF32 = f32;
    this.entriesU32 = new Uint32Array(buffer);
    this.refs = grown(this.refs, capacity);
    this.distance = grown(this.distance, capacity);
    this.residency = grown(this.residency, capacity);
    this.wanted = grown(this.wanted, capacity);
    this.dirtyMark = grown(this.dirtyMark, capacity);
    this.dirtyRows = grown(this.dirtyRows, capacity);
    this.order = grown(this.order, capacity);
    this.level0 = grown(this.level0, capacity * 4).fill(-1, this.level0.length);
    this.mip = grown(this.mip, capacity * 4).fill(-1, this.mip.length);
    if (this.uploads.length === 0) this.uploads = new Uint32Array(32);
  }
}

/** `a` copied into a new array of `n` elements. */
function grown<T extends Uint8Array | Uint32Array | Int32Array | Float32Array>(a: T, n: number): T {
  const out = new (a.constructor as new (n: number) => T)(n);
  out.set(a);
  return out;
}
