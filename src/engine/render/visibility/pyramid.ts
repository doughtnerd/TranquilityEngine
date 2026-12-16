/**
 * The depth pyramid's layout (ADR 0740, 0781 §4): the finest level is `PYRAMID_WIDTH` × `PYRAMID_HEIGHT` texels, each
 * coarser one half as wide and high, to 2 × 1, every level row by row in one f32 buffer, level after level. What
 * `visibility/gpuCulling.ts`'s `PYRAMID_KERNEL` writes and what the culling kernels (it, `render/clusters/`) read. Pure
 * arithmetic. Internal: not public API.
 */

/** The finest level's width, in texels. */
export const PYRAMID_WIDTH = 512;
/** The finest level's height, in texels. */
export const PYRAMID_HEIGHT = 256;
/** Levels, the finest (0) to 2 × 1. */
export const PYRAMID_LEVELS = 9;

/** Level `l`'s width in texels. */
export const levelWidth = (l: number): number => PYRAMID_WIDTH >> l;
/** Level `l`'s height in texels. */
export const levelHeight = (l: number): number => PYRAMID_HEIGHT >> l;
/** Level `l`'s first texel in the buffer (row by row, level after level). */
export const levelStart = (l: number): number => (l === 0 ? 0 : levelStart(l - 1) + levelWidth(l - 1) * levelHeight(l - 1));
/** Floats the whole pyramid takes. */
export const PYRAMID_FLOATS = levelStart(PYRAMID_LEVELS);
