/**
 * The cookie atlas's allocator (ADR 0785 §2.2), renderer-neutral: where each light cookie goes in the one square atlas
 * texture, which the GPU side (`babylon/cookieAtlas.ts`) draws cookies into and every cookie light samples. No Babylon
 * here: this only hands out rectangles.
 *
 * **Layout** (HDRP's power-of-two 2D atlas): a cookie's rectangle is its size rounded up to powers of two per side, each
 * side at most `COOKIE_MAX_SIZE` (a larger cookie is scaled down, keeping its aspect), with `COOKIE_BORDER` texels of
 * border reserved around it so its mips don't bleed into a neighbour. Mips stop where the rectangle's shorter side is
 * `COOKIE_MIN_MIP_SIZE` texels. A point light's cube is one square (octahedral).
 *
 * **Packing** (as built): each cookie reserves a slot of its rectangle plus its own border on every side, so two
 * rectangles are at least two borders apart and one border from the atlas's edge. Slots go bottom-left first (the lowest,
 * then leftmost, free corner among the atlas's and the placed slots' edges). A 512² cookie takes 520² texels, so a 1024²
 * atlas holds one, 2048² nine and 4096² forty-nine, with room in the strips left over for smaller cookies.
 *
 * **Full atlas:** `place` evicts the least recently visible cookies (`touch`) until the new one fits, and reports them;
 * the renderer warns once. A cookie touched on the current frame is never evicted to make room, and nothing is evicted
 * when the cookie wouldn't fit even then.
 *
 * **Format:** one `rgba8unorm-srgb` texture with mips (`COOKIE_ATLAS_FORMAT`): cookies are reflectances, not light.
 */
import { COOKIE_BORDER, COOKIE_MAX_SIZE, COOKIE_MIN_MIP_SIZE, type CookieRect } from "./cookies";

/** The atlas texture's format (ADR 0785 §2.2). */
export const COOKIE_ATLAS_FORMAT = "rgba8unorm-srgb";

/** The smallest power of two at least `n` (and at least `COOKIE_MIN_MIP_SIZE`). */
function pow2Up(n: number): number {
  let p = COOKIE_MIN_MIP_SIZE;
  while (p < n) p *= 2;
  return p;
}

/**
 * The size a cookie of `width × height` source texels takes in the atlas, without its border: each side rounded up to a
 * power of two, the larger at most `COOKIE_MAX_SIZE` with the aspect kept (both sides at least `COOKIE_MIN_MIP_SIZE`).
 * Writes `out[0..1]`.
 */
export function cookieTexels(width: number, height: number, out: number[]): void {
  let w = width > 0 ? width : 1;
  let h = height > 0 ? height : 1;
  const larger = Math.max(w, h);
  if (larger > COOKIE_MAX_SIZE) {
    w *= COOKIE_MAX_SIZE / larger;
    h *= COOKIE_MAX_SIZE / larger;
  }
  // Rounding guards against 512 × (x / x) landing a hair above 512.
  out[0] = Math.min(COOKIE_MAX_SIZE, pow2Up(Math.round(w * 1e6) / 1e6));
  out[1] = Math.min(COOKIE_MAX_SIZE, pow2Up(Math.round(h * 1e6) / 1e6));
}

/** Mip levels of a rectangle `width × height`: down to the level whose shorter side is `COOKIE_MIN_MIP_SIZE`, at least 1. */
export function cookieMipCount(width: number, height: number): number {
  const shorter = Math.min(width, height);
  if (!(shorter > COOKIE_MIN_MIP_SIZE)) return 1;
  return Math.floor(Math.log2(shorter / COOKIE_MIN_MIP_SIZE) + 1e-9) + 1;
}

/** A placed cookie: its rectangle (the object `rectOf` hands out), its slot with the border, and when it was last seen. */
interface Placed {
  readonly id: string;
  readonly rect: CookieRect;
  /** The slot, border included. */
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  touched: number;
  /** Placement order, to break ties between cookies last touched on the same frame. */
  readonly order: number;
}

const scratchTexels = [0, 0];

/** One square atlas of `size` texels (the tier's `cookieAtlas`), handing out cookie rectangles by id (the cookie's asset path). */
export class CookieAtlas {
  private readonly placed = new Map<string, Placed>();
  private changes = 0;
  private placements = 0;

  /** @param size the atlas's side in texels: 1024, 2048 or 4096. */
  constructor(readonly size: number) {}

  /** Counts every change of placement (a place, an eviction, a clear), so the GPU side can skip unchanged frames. */
  get version(): number {
    return this.changes;
  }

  /** Cookies placed. */
  get count(): number {
    return this.placed.size;
  }

  /**
   * Place cookie `id` of `width × height` source texels (sized by `cookieTexels`), touched on `frame`. An id already
   * placed at that size keeps its rectangle. When the atlas has no room, the least recently touched cookies (none touched
   * on `frame`) are evicted until it fits, and their ids are pushed onto `evicted`. Returns the rectangle, or null when it
   * can't fit even after evicting everything it may (the cookie draws without its cookie this frame).
   */
  place(id: string, width: number, height: number, frame: number, evicted: string[]): CookieRect | null {
    cookieTexels(width, height, scratchTexels);
    const w = scratchTexels[0], h = scratchTexels[1];
    const known = this.placed.get(id);
    if (known && known.rect.width === w && known.rect.height === h) {
      if (frame > known.touched) known.touched = frame;
      return known.rect;
    }
    if (known) this.evict(id);
    const sw = w + 2 * COOKIE_BORDER, sh = h + 2 * COOKIE_BORDER;
    if (sw > this.size || sh > this.size) return null;
    let at = this.findSlot(sw, sh, -1);
    if (at < 0) {
      // Would it fit with every cookie not seen this frame gone? If not, evict nothing.
      if (this.findSlot(sw, sh, frame) < 0) return null;
      const victims = [...this.placed.values()].filter((p) => p.touched < frame).sort((a, b) => a.touched - b.touched || a.order - b.order);
      for (const v of victims) {
        this.evict(v.id);
        evicted.push(v.id);
        at = this.findSlot(sw, sh, -1);
        if (at >= 0) break;
      }
      if (at < 0) return null;
    }
    const sx = at % (this.size + 1), sy = Math.floor(at / (this.size + 1));
    const rect: CookieRect = Object.freeze({ x: sx + COOKIE_BORDER, y: sy + COOKIE_BORDER, width: w, height: h, mips: cookieMipCount(w, h) });
    this.placed.set(id, { id, rect, sx, sy, sw, sh, touched: frame, order: this.placements++ });
    this.changes++;
    return rect;
  }

  /** Remove cookie `id` (its asset unloaded, or no light uses it). Returns whether it was placed. */
  evict(id: string): boolean {
    if (!this.placed.delete(id)) return false;
    this.changes++;
    return true;
  }

  /** Cookie `id`'s rectangle, or null when it isn't placed. */
  rectOf(id: string): CookieRect | null {
    return this.placed.get(id)?.rect ?? null;
  }

  /** Mark cookie `id` visible on `frame` (a light using it was drawn): eviction takes the least recently touched first. */
  touch(id: string, frame: number): void {
    const p = this.placed.get(id);
    if (p && frame > p.touched) p.touched = frame;
  }

  /** Remove every cookie. */
  clear(): void {
    this.placed.clear();
    this.changes++;
  }

  /**
   * The lowest, then leftmost, free corner for a `sw × sh` slot, as `y × (size + 1) + x`, or −1. With `keepFrame` ≥ 0,
   * only cookies touched on that frame count as taken (what would be free after evicting all the others).
   */
  private findSlot(sw: number, sh: number, keepFrame: number): number {
    const size = this.size;
    let bestX = -1, bestY = -1;
    // Candidate corners: the atlas's origin and the far edges of every slot, on each axis.
    const tryAt = (x: number, y: number): void => {
      if (x + sw > size || y + sh > size) return;
      if (bestY >= 0 && (y > bestY || (y === bestY && x >= bestX))) return;
      for (const p of this.placed.values()) {
        if (keepFrame >= 0 && p.touched < keepFrame) continue;
        if (x < p.sx + p.sw && p.sx < x + sw && y < p.sy + p.sh && p.sy < y + sh) return;
      }
      bestX = x;
      bestY = y;
    };
    tryAt(0, 0);
    for (const a of this.placed.values()) {
      if (keepFrame >= 0 && a.touched < keepFrame) continue;
      tryAt(a.sx + a.sw, 0);
      tryAt(0, a.sy + a.sh);
      for (const b of this.placed.values()) {
        if (keepFrame >= 0 && b.touched < keepFrame) continue;
        tryAt(a.sx + a.sw, b.sy + b.sh);
      }
    }
    return bestY < 0 ? -1 : bestY * (size + 1) + bestX;
  }
}
