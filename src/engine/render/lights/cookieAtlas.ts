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
 * **Full atlas:** `place` evicts the least recently visible cookies (`touch`) until the new one fits, and reports them;
 * the renderer warns once. A cookie touched on the current frame is never evicted to make room.
 *
 * **Format:** one `rgba8unorm-srgb` texture with mips (`COOKIE_ATLAS_FORMAT`): cookies are reflectances, not light.
 */
import type { CookieRect } from "./cookies";

/** The atlas texture's format (ADR 0785 §2.2). */
export const COOKIE_ATLAS_FORMAT = "rgba8unorm-srgb";

/**
 * The size a cookie of `width × height` source texels takes in the atlas, without its border: each side rounded up to a
 * power of two, the larger at most `COOKIE_MAX_SIZE` with the aspect kept (both sides at least `COOKIE_MIN_MIP_SIZE`).
 * Writes `out[0..1]`.
 */
export function cookieTexels(width: number, height: number, out: number[]): void {
  throw new Error("cookieTexels: not built (ADR 0785 T2)");
}

/** Mip levels of a rectangle `width × height`: down to the level whose shorter side is `COOKIE_MIN_MIP_SIZE`, at least 1. */
export function cookieMipCount(width: number, height: number): number {
  throw new Error("cookieMipCount: not built (ADR 0785 T2)");
}

/** One square atlas of `size` texels (the tier's `cookieAtlas`), handing out cookie rectangles by id (the cookie's asset path). */
export class CookieAtlas {
  /** @param size the atlas's side in texels: 1024, 2048 or 4096. */
  constructor(readonly size: number) {}

  /** Counts every change of placement (a place, an eviction, a clear), so the GPU side can skip unchanged frames. */
  get version(): number {
    throw new Error("CookieAtlas.version: not built (ADR 0785 T2)");
  }

  /** Cookies placed. */
  get count(): number {
    throw new Error("CookieAtlas.count: not built (ADR 0785 T2)");
  }

  /**
   * Place cookie `id` of `width × height` source texels (sized by `cookieTexels`), touched on `frame`. An id already
   * placed at that size keeps its rectangle. When the atlas has no room, the least recently touched cookies (none touched
   * on `frame`) are evicted until it fits, and their ids are pushed onto `evicted`. Returns the rectangle, or null when it
   * can't fit even after evicting everything it may (the cookie draws without its cookie this frame).
   */
  place(id: string, width: number, height: number, frame: number, evicted: string[]): CookieRect | null {
    throw new Error("CookieAtlas.place: not built (ADR 0785 T2)");
  }

  /** Remove cookie `id` (its asset unloaded, or no light uses it). Returns whether it was placed. */
  evict(id: string): boolean {
    throw new Error("CookieAtlas.evict: not built (ADR 0785 T2)");
  }

  /** Cookie `id`'s rectangle, or null when it isn't placed. */
  rectOf(id: string): CookieRect | null {
    throw new Error("CookieAtlas.rectOf: not built (ADR 0785 T2)");
  }

  /** Mark cookie `id` visible on `frame` (a light using it was drawn): eviction takes the least recently touched first. */
  touch(id: string, frame: number): void {
    throw new Error("CookieAtlas.touch: not built (ADR 0785 T2)");
  }

  /** Remove every cookie. */
  clear(): void {
    throw new Error("CookieAtlas.clear: not built (ADR 0785 T2)");
  }
}
