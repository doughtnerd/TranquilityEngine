/**
 * Page draws placed by the CPU (ADR 0782 §4 "Babylon-path casters", wave-5 task T26): casters no raw pipeline can draw
 * (graph materials that move their vertices or shape their shadow by their own alpha) are drawn by the renderer's own
 * shadow-depth shader, one draw per (caster, page), into a scratch atlas of 128² slots, one slot a page; the raster then
 * merges each slot into its page's composite copy (`VsmRaster.setPageDraws`). Renderer-neutral, no Babylon. Internal:
 * not public API.
 *
 * **Which pages.** The GPU decides which pages exist; the CPU can't wait for it. A caster's pages are those its light-space
 * box covers at the sun levels marking gives receivers near it: from the level at its nearest distance from the camera to
 * one past the level at its farthest (`sunLevel` of the footprint there, as marking), clipped to each level's window. A
 * slot whose page isn't on the frame's compose list merges nowhere (a wasted draw); a composed page no slot covers keeps
 * the caster's shadow out (its row is hidden from the raw raster). A slot names its page by map row and global
 * page-table entry (the level's or map's `table` plus the page's own entry), as the compose list's items do.
 *
 * **Local maps** (spot maps and point faces, `VirtualShadows.localFace`; after wave 5): a caster's pages in each face are
 * those its box covers in front of the light (`localRect`, the CPU mirror of `vsmLocalBounds`), at the mips marking gives
 * receivers near it: from the mip at its nearest distance from the camera and its farthest clip w, to one past the mip at
 * its farthest distance and its nearest w (`localMip`, the tier's `localLodBias` plus pool pressure). A slot's matrix is
 * the face's projection narrowed to the page (`localPageMatrix`): perspective, depth z/w as the raster writes it. The
 * sun's draws come first, then each light's faces, under the same cap.
 *
 * **A caster of many instances** (ADR 0821 gap 23: a mesh batch's casters source is one mesh for every instance of a
 * model in the scene) is planned by its instances' boxes (`owners`: which caster each box is of) and drawn once a page,
 * however many of its instances cover the page. Planned by one box around them all, it covered every page of every
 * level, near and far, took the whole cap each frame, and still left most of its instances' own pages without it.
 *
 * **The cap.** At most `capacity` (the tier's `babylonPageDraws`, 128) draws a frame. Casters are taken in turn from where
 * the last frame stopped; one that doesn't fit whole waits for the next frame (ADR: "past it they wait a frame"), unless
 * it is first in line, when it takes what fits.
 *
 * **Which casters** (`vsmBabylonPath`): a material with its own shadow-depth shader (Babylon's `shadowDepthWrapper`)
 * that shapes its shadow by alpha always; one that moves its vertices with time (`shadowMoves`) within
 * `shadowMovesDistance` of the camera; beyond it, a moving one counts as rigid and draws raw in its rest pose (Unreal's
 * "World Position Offset Disable Distance"); any other wrapped material (a still vertex offset) always.
 *
 * Nothing is allocated per frame: slots, draws and matrices are fixed arrays.
 */
import type { VirtualShadows, VsmLocalFace, VsmSunLevel } from "./index";
import { levelPageWidth, LOCAL_MIPS, LOCAL_NEAR, localEntry, localMip, localPageMatrix, localRect, mipPages, ndcPage, PAGE_TEXELS, pageFirst, pageLast, sunEntry, sunLevel } from "./pageMath";

/** The slot table the merge reads (`u32` words): a header, then `MAP`, `ENTRY` a slot. */
export const PAGE_DRAWS = { HEADER: 4, COUNT: 0, COLUMNS: 1, REVERSE: 2, PAD: 3, SLOT_WORDS: 2, MAP: 0, ENTRY: 1 } as const;

/**
 * Whether a caster part takes the Babylon path: `wrapped` (its material has its own shadow-depth shader), `alpha` (that
 * shader clips by the material's alpha: a cutout), `moves` (its vertices move with time), `distance` from the camera
 * (metres) and the tier's `shadowMovesDistance`.
 */
export function vsmBabylonPath(wrapped: boolean, alpha: boolean, moves: boolean, distance: number, movesDistance: number): boolean {
  if (!wrapped) return false;
  if (alpha || !moves) return true;
  return distance <= movesDistance;
}

/** What a frame's page draws are planned from: the camera, and how marking picks levels. */
export interface VsmPageDrawView {
  /** The camera's world position. */
  readonly eye: ArrayLike<number>;
  /** World metres a pixel covers per metre of view depth (perspective), or 0. */
  readonly footprint: number;
  /** World metres a pixel covers (orthographic), when `footprint` is 0. */
  readonly footprintBase: number;
  /** The level bias marking uses (the tier's `lodBias` and the pool pressure's). */
  readonly bias: number;
  /** The mip bias marking uses for local maps (the tier's `localLodBias` and the pool pressure's); 0 when absent. */
  readonly localBias?: number;
  /** The renderer's depth is reversed (1 near, 0 far): slots are drawn and cleared that way. */
  readonly reverse: boolean;
}

/** One frame's page draws (see the head of this file). */
export class VsmPageDraws {
  /** Slots a side of the atlas. */
  readonly columns: number;
  /** The atlas's side in texels. */
  readonly size: number;
  /** The slot table (`PAGE_DRAWS`), uploaded as it is. */
  readonly words: Uint32Array;
  /** Each slot's world-to-clip matrix (column-major 4 × 4, WebGPU depth 0…1): its page's rectangle fills the clip square. */
  readonly matrices: Float32Array;
  /** Slots in use. */
  slotCount = 0;
  /** The draws, in caster order: the slot and the caster (index into the planned boxes) of each. */
  readonly drawSlots: Int32Array;
  readonly drawCasters: Int32Array;
  drawCount = 0;
  /** Casters waiting for a later frame (past the cap). */
  waiting = 0;
  private cursor = 0;
  private readonly levels: VsmSunLevel[];
  private levelCount = 0;
  /** The frame's local faces (every face of every light given to `plan` that has maps), filled in place. */
  private readonly faces: VsmLocalFace[];
  private faceCount = 0;
  private readonly corners = new Float64Array(6);
  /** Whether `place` made its slot (its matrix is to be written). */
  private made = false;
  /** The frame's boxes' casters (`plan`'s `owners`; null: each box its own), and how many casters those are. */
  private owners: ArrayLike<number> | null = null;
  /** Which (slot, caster) pairs have a draw, `capacity` slots a caster: only while boxes share casters. */
  private pairs = new Uint8Array(0);

  constructor(
    readonly capacity: number,
    sunLevels: number,
    /** Local faces a frame at most (16 point lights' six faces by default, the core's `LOCAL_LIGHTS`). */
    localFaces = 96,
  ) {
    this.columns = Math.max(1, Math.ceil(Math.sqrt(capacity)));
    this.size = this.columns * PAGE_TEXELS;
    this.words = new Uint32Array(PAGE_DRAWS.HEADER + capacity * PAGE_DRAWS.SLOT_WORDS);
    this.words[PAGE_DRAWS.COLUMNS] = this.columns;
    this.matrices = new Float32Array(capacity * 16);
    this.drawSlots = new Int32Array(capacity);
    this.drawCasters = new Int32Array(capacity);
    this.levels = Array.from({ length: sunLevels }, () => ({ map: 0, table: 0, level: 0, originX: 0, originY: 0, depthNear: 0, depthFar: 1, toLight: new Float32Array(16) }));
    this.faces = Array.from({ length: localFaces }, () => ({ map: 0, table: 0, texel: 0, toClip: new Float32Array(16) }));
  }

  /** Slot `slot`'s texel origin in the atlas (x, y; rows down). */
  slotX(slot: number): number {
    return (slot % this.columns) * PAGE_TEXELS;
  }

  slotY(slot: number): number {
    return Math.floor(slot / this.columns) * PAGE_TEXELS;
  }

  /**
   * Plan the frame's draws for `count` casters whose world boxes are `boxes` (six numbers each: min x, y, z, max x, y, z)
   * against `shadows`' sun levels this frame and the maps of the first `lightCount` local lights of `lights` (by renderer
   * light id, `VirtualShadows.localFace`: the frame's `setMaps` locals), seen from `view`. With `owners`, box `i` is one
   * instance of caster `owners[i]` (of `ownerCount`, a caster's boxes together): `drawCasters` then names casters, and
   * a caster has one draw a page.
   */
  plan(shadows: Pick<VirtualShadows, "sunLevel" | "localFace">, boxes: ArrayLike<number>, count: number, view: VsmPageDrawView, lights: ArrayLike<{ readonly id: number }> = NO_LIGHTS, lightCount = 0, owners: ArrayLike<number> | null = null, ownerCount = 0): void {
    this.slotCount = 0;
    this.drawCount = 0;
    this.waiting = 0;
    this.owners = owners;
    if (owners) {
      const need = this.capacity * ownerCount;
      if (this.pairs.length < need) this.pairs = new Uint8Array(need);
      else this.pairs.fill(0, 0, need);
    }
    this.levelCount = 0;
    while (this.levelCount < this.levels.length && shadows.sunLevel(this.levelCount, this.levels[this.levelCount]!)) this.levelCount++;
    const faces = this.faces;
    let n = 0;
    for (let i = 0; i < lightCount; i++) {
      for (let f = 0; n < faces.length && shadows.localFace(lights[i]!.id, f, faces[n]!); f++) n++;
    }
    this.faceCount = n;
    const words = this.words;
    words[PAGE_DRAWS.REVERSE] = view.reverse ? 1 : 0;
    if ((this.levelCount > 0 || this.faceCount > 0) && count > 0) {
      if (this.cursor >= count) this.cursor = 0;
      for (let k = 0; k < count; k++) {
        const c = (this.cursor + k) % count;
        const slots = this.slotCount, draws = this.drawCount;
        if (!this.caster(boxes, c, view) && k > 0) {
          // It doesn't fit whole: it and those after it wait, and it goes first next frame.
          if (owners) for (let d = draws; d < this.drawCount; d++) this.pairs[this.drawCasters[d]! * this.capacity + this.drawSlots[d]!] = 0;
          this.slotCount = slots;
          this.drawCount = draws;
          this.waiting = count - k;
          this.cursor = c;
          break;
        }
      }
    }
    words[PAGE_DRAWS.COUNT] = this.slotCount;
  }

  /** Caster `c`'s draws (the sun's, then each local face's); false when the cap stopped them (those made are kept). */
  private caster(boxes: ArrayLike<number>, c: number, view: VsmPageDrawView): boolean {
    const o = c * 6;
    const e = view.eye;
    // Nearest and farthest distances of the box from the eye.
    let near = 0, far = 0;
    for (let a = 0; a < 3; a++) {
      const lo = boxes[o + a]!, hi = boxes[o + 3 + a]!, p = e[a]!;
      const d = p < lo ? lo - p : p > hi ? p - hi : 0;
      near += d * d;
      const f = Math.max(Math.abs(p - lo), Math.abs(p - hi));
      far += f * f;
    }
    const perspective = view.footprint > 0;
    const nearPixel = perspective ? Math.sqrt(near) * view.footprint : view.footprintBase;
    const farPixel = perspective ? Math.sqrt(far) * view.footprint : view.footprintBase;
    const r = this.corners;
    if (this.levelCount > 0) {
      const levels = this.levels, first = levels[0]!.level, last = levels[this.levelCount - 1]!.level;
      const lo = sunLevel(nearPixel, first, last, view.bias);
      const hi = Math.min(sunLevel(farPixel, first, last, view.bias) + 1, last);
      for (let level = lo; level <= hi; level++) {
        const l = levels[level - first]!;
        const pw = levelPageWidth(l.level);
        lightRect(l.toLight, boxes, o, r);
        const x0 = pageFirst(r[0]!, pw, l.originX), x1 = pageLast(r[2]!, pw, l.originX);
        const y0 = pageFirst(r[1]!, pw, l.originY), y1 = pageLast(r[3]!, pw, l.originY);
        for (let py = y0; py <= y1; py++) {
          for (let px = x0; px <= x1; px++) {
            const slot = this.place(l.map, l.table + sunEntry(px, py), c);
            if (slot === FULL) return false;
            if (this.made) pageMatrix(l, px * pw, py * pw, pw, view.reverse, this.matrices, slot * 16);
          }
        }
      }
    }
    const bias = view.localBias ?? 0;
    for (let i = 0; i < this.faceCount; i++) {
      const f = this.faces[i]!;
      if (!localRect(f.toClip, boxes, o, r)) continue;
      const lo = localMip(nearPixel, r[5]!, f.texel, bias);
      const hi = Math.min(localMip(farPixel, Math.max(r[4]!, LOCAL_NEAR), f.texel, bias) + 1, LOCAL_MIPS - 1);
      for (let mip = lo; mip <= hi; mip++) {
        const pages = mipPages(mip);
        const x0 = ndcPage(r[0]!, pages), x1 = ndcPage(r[2]!, pages);
        const y0 = ndcPage(r[1]!, pages), y1 = ndcPage(r[3]!, pages);
        for (let py = y0; py <= y1; py++) {
          for (let px = x0; px <= x1; px++) {
            const slot = this.place(f.map, f.table + localEntry(mip, px, py), c);
            if (slot === FULL) return false;
            if (this.made) localPageMatrix(f.toClip, mip, px, py, view.reverse, this.matrices, slot * 16);
          }
        }
      }
    }
    return true;
  }

  /**
   * Box `box`'s caster drawn into map row `map`'s page at global entry `entry`: the page's slot, made when new (`made`:
   * its matrix is to be written), and the draw unless its caster has one there already; `FULL` when the cap or the
   * atlas has no room, nothing made.
   */
  private place(map: number, entry: number, box: number): number {
    const words = this.words;
    this.made = false;
    let slot = -1;
    for (let s = 0; s < this.slotCount; s++) {
      const at = PAGE_DRAWS.HEADER + s * PAGE_DRAWS.SLOT_WORDS;
      if (words[at + PAGE_DRAWS.MAP] === map && words[at + PAGE_DRAWS.ENTRY] === entry) {
        slot = s;
        break;
      }
    }
    const owners = this.owners;
    const caster = owners ? owners[box]! : box;
    if (owners && slot >= 0 && this.pairs[caster * this.capacity + slot]) return slot;
    if (this.drawCount >= this.capacity) return FULL;
    if (slot < 0) {
      slot = this.slotCount++; // a slot a draw: never more slots than draws, so there is room
      const at = PAGE_DRAWS.HEADER + slot * PAGE_DRAWS.SLOT_WORDS;
      words[at + PAGE_DRAWS.MAP] = map;
      words[at + PAGE_DRAWS.ENTRY] = entry;
      this.made = true;
    }
    if (owners) this.pairs[caster * this.capacity + slot] = 1;
    this.drawSlots[this.drawCount] = slot;
    this.drawCasters[this.drawCount] = caster;
    this.drawCount++;
    return slot;
  }
}

/** `place`: no room for the draw. */
const FULL = -1;

const NO_LIGHTS: ArrayLike<{ readonly id: number }> = [];

/** The light-space rectangle (min x, min y, max x, max y) of the world box at `b[o…]` through `t` into `out`. */
function lightRect(t: Float32Array, b: ArrayLike<number>, o: number, out: Float64Array): void {
  out[0] = out[1] = Infinity;
  out[2] = out[3] = -Infinity;
  for (let k = 0; k < 8; k++) {
    const x = b[o + (k & 1 ? 3 : 0)]!, y = b[o + (k & 2 ? 4 : 1)]!, z = b[o + (k & 4 ? 5 : 2)]!;
    const lx = t[0]! * x + t[4]! * y + t[8]! * z + t[12]!;
    const ly = t[1]! * x + t[5]! * y + t[9]! * z + t[13]!;
    if (lx < out[0]!) out[0] = lx;
    if (ly < out[1]!) out[1] = ly;
    if (lx > out[2]!) out[2] = lx;
    if (ly > out[3]!) out[3] = ly;
  }
}

/**
 * World to clip for the page at light-space (`x0`, `y0`), `pw` metres wide, of level `l`, into `out[at…]` (column-major):
 * the page fills x and y −1…1 (y up: the slot's top texel row is the page's top, as the pools), depth the level's
 * `(z − depthNear) / (depthFar − depthNear)`, or one minus it with reversed depth.
 */
export function pageMatrix(l: VsmSunLevel, x0: number, y0: number, pw: number, reverse: boolean, out: Float32Array, at: number): void {
  const t = l.toLight, a = 2 / pw, s = 1 / Math.max(l.depthFar - l.depthNear, 1e-6), zs = reverse ? -s : s;
  for (let c = 0; c < 4; c++) {
    out[at + c * 4] = a * t[c * 4]!;
    out[at + c * 4 + 1] = a * t[c * 4 + 1]!;
    out[at + c * 4 + 2] = zs * t[c * 4 + 2]!;
    out[at + c * 4 + 3] = c === 3 ? 1 : 0;
  }
  out[at + 12] += -a * x0 - 1;
  out[at + 13] += -a * y0 - 1;
  out[at + 14] = reverse ? 1 - s * (t[14]! - l.depthNear) : s * (t[14]! - l.depthNear);
}
