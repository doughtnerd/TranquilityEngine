/**
 * Static blocks (ADR 0786 §1.5, §1.6): a streamed cell's static content (draw rows, LOD groups, lights, decals, probes)
 * as one render proxy, so a cell costs one command to show or hide, never one per object. The gather half (this
 * module, renderer-neutral, on the game thread) sends commands; the apply half (`render/babylon/staticBlocks.ts`, wave
 * 2, T14) appends the rows to the batch tables (0740), the cluster instance table (0781), the light table (0783), the
 * decal list (0785) and the distance-field instance table (0784 §2). It runs on the local transport until the render
 * thread (0754) lands; the commands are shaped to be posted, their arrays transferred. Internal: not public API.
 *
 * Contract written by the M8 lead before wave 1.
 *
 * Positions: a block's rows are relative to its cell's origin (`origin`, world space, f64). The apply half places a
 * block at `origin − O` (O the render origin, `core/renderOrigin.ts`) in f32, so a row's own f32 matrix never holds
 * kilometres; on a rebase it moves the block (a `RenderOriginListener`, `render/renderOrigin.ts`).
 */
import { DRAW_FLAGS, DRAW_ROW } from "../scene/partition/cellFile";

/** A block's id on the render side: one per loaded cell (and per HLOD proxy cell, §2.3). */
export type StaticBlockId = number;

/** A static draw row's layout: `scene/partition/cellFile.ts`'s `DRAW_ROW`, as it arrives from the cell file. */
export const STATIC_ROW = DRAW_ROW;
export const STATIC_ROW_FLAGS = DRAW_FLAGS;

/** "Add a block": its rows, uploaded hidden (§1.5 step 3, "prepared hidden"). */
export interface StaticBlockAdd {
  readonly id: StaticBlockId;
  /** The cell's key (`scene/partition/types.ts`'s `CellKey`). */
  readonly cell: number;
  /** The cell's origin, world space, double precision. */
  readonly origin: readonly [number, number, number];
  /** `STATIC_ROW` rows: the u32 view and the f32 view over one buffer (the cell file's `draws` section). */
  readonly words: Uint32Array;
  readonly floats: Float32Array;
  readonly rows: number;
  /** The cell's asset table: model, material and texture paths, by the rows' indices. */
  readonly assets: readonly string[];
  /** The `statics` section (lights, decals, probes, fog volumes) parsed, or null. */
  readonly statics: unknown;
}

/** A command from the gather half to the apply half. */
export type StaticBlockCommand =
  | { readonly kind: "add"; readonly block: StaticBlockAdd }
  | { readonly kind: "show"; readonly id: StaticBlockId }
  | { readonly kind: "hide"; readonly id: StaticBlockId }
  | { readonly kind: "remove"; readonly id: StaticBlockId };

/**
 * The apply half. `add` may refuse a block whose rows don't fit the fixed-capacity tables (0781 §3's rule: a table that
 * fills refuses and raises a counter, it never grows mid-frame); the cell then stays loaded, not shown.
 */
export interface StaticBlockSink {
  add(block: StaticBlockAdd): boolean;
  show(id: StaticBlockId): void;
  hide(id: StaticBlockId): void;
  remove(id: StaticBlockId): void;
  /** Whether every row of a shown block is drawn and its pipelines warmed (the HLOD crossfade waits for it, §2.1). */
  ready(id: StaticBlockId): boolean;
}
