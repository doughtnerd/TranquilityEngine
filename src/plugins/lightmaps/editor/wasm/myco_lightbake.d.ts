/* tslint:disable */
/* eslint-disable */

/**
 * One atlas being baked.
 */
export class AtlasJob {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Traces tile `tile` (0 ≤ tile < tile_count).
     */
    bake_tile(scene: LightbakeScene, tile: number): void;
    covered_texels(): number;
    /**
     * Denoises, stitches seams and dilates; returns the atlas result blob.
     */
    finish(scene: LightbakeScene): Uint8Array;
    constructor(scene: LightbakeScene, atlas: number, width: number, height: number, samples: number, bounces: number, directional: boolean, denoise: boolean, seed: number);
    /**
     * Keeps a tile another job of the same scene and settings traced (`trace_tile`'s bytes).
     */
    store_tile(bytes: Uint8Array | number[]): void;
    tile_count(): number;
    /**
     * Traces tile `tile` without keeping it: its bytes, for the job that keeps every tile (`store_tile`), on one
     * worker of a pool.
     */
    trace_tile(scene: LightbakeScene, tile: number): Uint8Array;
}

/**
 * A scene: geometry with its BVH, materials, lights, environment and atlas materials.
 */
export class LightbakeScene {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Builds the scene from a packed scene blob.
     */
    constructor(packed: Uint8Array | number[]);
    triangle_count(): number;
}

/**
 * Probes being baked.
 */
export class ProbeJob {
    free(): void;
    [Symbol.dispose](): void;
    bake_tile(scene: LightbakeScene, tile: number): void;
    /**
     * 13 floats per probe: 12 L1 SH coefficients (`probeVolume/sh.ts`'s layout), then validity.
     */
    finish(): Float32Array;
    /**
     * `positions`: 3 floats per probe.
     */
    constructor(positions: Float32Array | number[], samples: number, bounces: number, seed: number);
    /**
     * Keeps a tile another job of the same probes and settings traced (`trace_tile`'s bytes).
     */
    store_tile(bytes: Uint8Array | number[]): void;
    tile_count(): number;
    /**
     * Traces tile `tile` without keeping it: its bytes, for the job that keeps every tile (`store_tile`).
     */
    trace_tile(scene: LightbakeScene, tile: number): Uint8Array;
}

/**
 * The source hash the module was built from, as 32 lowercase hex digits (the staleness check).
 */
export function source_hash(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_atlasjob_free: (a: number, b: number) => void;
    readonly __wbg_lightbakescene_free: (a: number, b: number) => void;
    readonly __wbg_probejob_free: (a: number, b: number) => void;
    readonly atlasjob_bake_tile: (a: number, b: number, c: number) => [number, number];
    readonly atlasjob_covered_texels: (a: number) => number;
    readonly atlasjob_finish: (a: number, b: number) => [number, number, number, number];
    readonly atlasjob_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number];
    readonly atlasjob_store_tile: (a: number, b: number, c: number) => [number, number];
    readonly atlasjob_tile_count: (a: number) => number;
    readonly atlasjob_trace_tile: (a: number, b: number, c: number) => [number, number, number, number];
    readonly lightbakescene_new: (a: number, b: number) => [number, number, number];
    readonly lightbakescene_triangle_count: (a: number) => number;
    readonly probejob_bake_tile: (a: number, b: number, c: number) => [number, number];
    readonly probejob_finish: (a: number) => [number, number, number, number];
    readonly probejob_new: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly probejob_store_tile: (a: number, b: number, c: number) => [number, number];
    readonly probejob_tile_count: (a: number) => number;
    readonly probejob_trace_tile: (a: number, b: number, c: number) => [number, number, number, number];
    readonly source_hash: () => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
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
