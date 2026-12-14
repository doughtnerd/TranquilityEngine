/* tslint:disable */
/* eslint-disable */

/**
 * The region's address in linear memory (0 without a core).
 */
export function boxes_ptr(): number;

/**
 * The buffer's size, for the debug image: `width` then `height` packed as `width << 16 | height`.
 */
export function buffer_size(): number;

/**
 * The boxes' address: six columns as long as the set's room (min x, y, z, max x, y, z).
 */
export function casters_boxes_ptr(set: number): number;

/**
 * A query's counts' address: one u32 an owner, how many of its casters are inside.
 */
export function casters_counts_ptr(set: number, query: number): number;

/**
 * Tests the first `n` casters against the first `planes` planes, and against a smallest size seen from an eye when
 * `threshold` is over 0, as query `query`.
 */
export function casters_cull(set: number, query: number, n: number, planes: number, threshold: number, x: number, y: number, z: number): void;

/**
 * Frees a set of casters.
 */
export function casters_free(set: number): void;

/**
 * A query's answer's address: one byte a caster, 1 inside. Only for a query that has run.
 */
export function casters_inside_ptr(set: number, query: number): number;

/**
 * A new, empty set of casters: its handle.
 */
export function casters_new(): number;

/**
 * The owners' address: one u32 a caster.
 */
export function casters_owners_ptr(set: number): number;

/**
 * Where a query's planes go: up to [`MAX_PLANES`], four floats each, pointing inwards.
 */
export function casters_planes_ptr(): number;

/**
 * Room for `casters` casters of `owners` owners; the boxes and owners are to be written again.
 */
export function casters_reserve(set: number, casters: number, owners: number): void;

/**
 * A query's versions' address: one u32 an owner, the same while the same casters of it are inside.
 */
export function casters_versions_ptr(set: number, query: number): number;

/**
 * The last view's depth buffer's address (`width * height` floats).
 */
export function depth_ptr(): number;

/**
 * The region's address in linear memory (0 without a core).
 */
export function errors_ptr(): number;

/**
 * The result's address: one byte per occludee, 1 = proven hidden.
 */
export function hidden_ptr(): number;

/**
 * Allocates the core: a `width` x `height` buffer (256x128 or 320x180 in the tiers) and room for `max_triangles`
 * occluder triangles and `max_boxes` occludees per view. Replaces any earlier core (its regions move). Returns [`OK`]
 * or [`BAD_SIZE`].
 */
export function init(width: number, height: number, max_triangles: number, max_boxes: number): number;

/**
 * The region's address in linear memory (0 without a core).
 */
export function neighbors_ptr(): number;

/**
 * Runs one view over the first `n_triangles` and `n_boxes` of the regions. Returns [`OK`] or why it did not.
 */
export function occlude(n_triangles: number, n_boxes: number): number;

/**
 * Frees the core.
 */
export function shutdown(): void;

/**
 * The source hash the module was built from, as 32 lowercase hex digits (the staleness check).
 */
export function source_hash(): string;

/**
 * u32 counters after a view.
 */
export function stats_len(): number;

/**
 * The counters' address.
 */
export function stats_ptr(): number;

/**
 * The region's address in linear memory (0 without a core).
 */
export function triangles_ptr(): number;

/**
 * Floats in the view header.
 */
export function view_len(): number;

/**
 * The view header's address.
 */
export function view_ptr(): number;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly boxes_ptr: () => number;
    readonly buffer_size: () => number;
    readonly casters_boxes_ptr: (a: number) => number;
    readonly casters_counts_ptr: (a: number, b: number) => number;
    readonly casters_cull: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly casters_free: (a: number) => void;
    readonly casters_inside_ptr: (a: number, b: number) => number;
    readonly casters_new: () => number;
    readonly casters_owners_ptr: (a: number) => number;
    readonly casters_planes_ptr: () => number;
    readonly casters_reserve: (a: number, b: number, c: number) => void;
    readonly casters_versions_ptr: (a: number, b: number) => number;
    readonly depth_ptr: () => number;
    readonly errors_ptr: () => number;
    readonly hidden_ptr: () => number;
    readonly init: (a: number, b: number, c: number, d: number) => number;
    readonly neighbors_ptr: () => number;
    readonly occlude: (a: number, b: number) => number;
    readonly shutdown: () => void;
    readonly source_hash: () => [number, number];
    readonly stats_len: () => number;
    readonly stats_ptr: () => number;
    readonly triangles_ptr: () => number;
    readonly view_len: () => number;
    readonly view_ptr: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
