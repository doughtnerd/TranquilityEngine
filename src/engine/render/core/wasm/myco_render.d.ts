/* tslint:disable */
/* eslint-disable */

export function __wbg_reset_state(): void;

/**
 * `device_attach_web(device, queue, canvas) -> Promise<number>` (A2): gives the core the host's `GPUDevice`,
 * its queue, and a canvas to present to (`undefined`: none). The promise resolves to a status code. (Section
 * 5.1 gives it no result; attaching through wgpu is asynchronous, so the host needs to know when it is done.)
 */
export function device_attach_web(device: any, queue: any, canvas: any): Promise<any>;

/**
 * `present_surface_attach(canvas) -> u32` (A2; D23): makes a present surface on `canvas` (an `HTMLCanvasElement`
 * or an `OffscreenCanvas`; in the null build anything, `undefined` included) for the attached device
 * (`Device::surface_create`), and returns its handle; 0 when refused: no core, no device, a `canvas` that is not a
 * canvas or already has a context of another kind. The surface draws nothing until `present_surface_configure`
 * has sized it. The core keeps the canvas, to make the surface again on a replacement device.
 */
export function present_surface_attach(canvas: any): number;

/**
 * `seam_texture_import(slot, texture, desc_ptr) -> u32` (A2; architecture.md section 3.2): makes a slot hold a
 * `GPUTexture` that Babylon created on the shared device, read from the texture itself (size, format, usage; R37): `desc_ptr` is 0 on the web. The host calls
 * it only when the texture a slot should hold has changed. Returns a status.
 */
export function seam_texture_import(slot: number, texture: any, desc_ptr: number): number;

/**
 * The source hash this module was built from: 32 lowercase hex digits (api-and-models.md section 7.4).
 */
export function source_hash(): string;

/**
 * `texture_import(tex, source)` (A2): copies a canvas or an `ImageBitmap` into a texture
 * (`copyExternalImageToTexture`).
 */
export function texture_import(tex: number, source: any): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly abi_version: () => number;
    readonly arena_ptr: () => number;
    readonly args_ptr: () => number;
    readonly asset_declare: (a: number, b: number) => number;
    readonly batch_writes: () => number;
    readonly batch_written: (a: number, b: number) => number;
    readonly buffer_alloc: (a: number, b: number) => number;
    readonly buffer_free: (a: number) => number;
    readonly buffer_stage: (a: number) => number;
    readonly buffer_write: (a: number, b: number, c: number, d: number) => number;
    readonly cluster_page: (a: number, b: number, c: number, d: number) => number;
    readonly cluster_pixel_error: (a: number) => number;
    readonly cluster_pool_limit: (a: number) => number;
    readonly cluster_records: (a: number, b: number, c: number) => number;
    readonly cluster_refusals: (a: number, b: number) => number;
    readonly cluster_state: (a: number, b: number) => number;
    readonly core_dispose: () => void;
    readonly core_init: (a: number, b: number) => number;
    readonly device_attach_null: () => number;
    readonly device_attach_web: (a: any, b: any, c: any) => any;
    readonly diagnostics: (a: number, b: number) => number;
    readonly draw_log: (a: number, b: number) => number;
    readonly error_text: (a: number, b: number, c: number) => number;
    readonly errors_ack: (a: number) => void;
    readonly errors_forget: () => void;
    readonly errors_ptr: () => number;
    readonly execute: () => number;
    readonly execute_frame: (a: number) => number;
    readonly execute_group: (a: number) => number;
    readonly execute_seam: (a: number, b: number) => number;
    readonly frame_begin: (a: number, b: number) => number;
    readonly frame_open: () => void;
    readonly kernel_text: (a: number, b: number, c: number) => number;
    readonly kernel_text_stage: (a: number) => number;
    readonly kernel_texts_wanted: () => number;
    readonly lights_block: (a: number, b: number) => number;
    readonly local_casters: (a: number) => number;
    readonly log_ptr: (a: number) => number;
    readonly material_feature: (a: number, b: number) => number;
    readonly material_plugin_register: (a: number, b: number) => number;
    readonly material_refusals: (a: number, b: number) => number;
    readonly material_shader_register: (a: number, b: number) => number;
    readonly mesh_alloc: (a: number, b: number, c: number, d: number) => number;
    readonly mesh_commit: (a: number) => number;
    readonly mesh_field: (a: number, b: number) => number;
    readonly mesh_free: (a: number) => number;
    readonly occlusion_block: (a: number) => number;
    readonly occlusion_geometry: (a: number, b: number) => number;
    readonly occlusion_occluder: (a: number, b: number) => number;
    readonly packet_apply: (a: number, b: number) => void;
    readonly packet_merge: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly packet_pack: (a: number, b: number) => number;
    readonly panic_ptr: () => number;
    readonly pass_declare: (a: number, b: number) => number;
    readonly pass_free: (a: number) => number;
    readonly pass_ran: (a: number) => number;
    readonly pipeline_request: (a: number, b: number) => void;
    readonly pipeline_stats: () => number;
    readonly plan: () => number;
    readonly plan_views: (a: number, b: number) => number;
    readonly present_surface_attach: (a: any) => number;
    readonly present_surface_configure: (a: number, b: number, c: number) => number;
    readonly present_surface_release: (a: number) => number;
    readonly query_bounds: (a: number, b: number) => number;
    readonly query_probe_ray_down: (a: number, b: number) => number;
    readonly query_ray: (a: number, b: number, c: number, d: number) => number;
    readonly query_rect: (a: number, b: number, c: number, d: number) => number;
    readonly readback_request: (a: number, b: number, c: number, d: number) => number;
    readonly readback_take: (a: number, b: number) => number;
    readonly results_ack: (a: number) => void;
    readonly results_ptr: () => number;
    readonly scene_create: (a: number) => number;
    readonly scene_reserve: (a: number, b: number) => number;
    readonly seam_masks_ptr: () => number;
    readonly seam_texture_import: (a: number, b: any, c: number) => number;
    readonly seam_texture_release: (a: number) => number;
    readonly shader_layout: (a: number, b: number, c: number) => number;
    readonly shader_register: (a: number, b: number, c: number, d: number) => number;
    readonly skin_palette_ptr: () => number;
    readonly source_hash: () => [number, number];
    readonly table_alloc_batch: (a: number, b: number, c: number) => number;
    readonly table_capacity: (a: number) => number;
    readonly table_column_ptr: (a: number, b: number) => number;
    readonly table_free: (a: number, b: number) => void;
    readonly table_stale: (a: number, b: number) => void;
    readonly table_try_alloc: (a: number) => number;
    readonly texture_alloc: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly texture_answer: (a: number) => number;
    readonly texture_free: (a: number) => number;
    readonly texture_import: (a: number, b: any) => void;
    readonly texture_stage: (a: number) => number;
    readonly texture_write: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly warm_progress: (a: number) => number;
    readonly warm_request: (a: number, b: number) => number;
    readonly surface_create: (a: number) => number;
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___js_sys_96c6c414ea0add15___Function_fn_wasm_bindgen_9b49253bc862d51___JsValue_____wasm_bindgen_9b49253bc862d51___sys__Undefined___js_sys_96c6c414ea0add15___Function_fn_wasm_bindgen_9b49253bc862d51___JsValue_____wasm_bindgen_9b49253bc862d51___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wasm_bindgen_9b49253bc862d51___JsValue__core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_9b49253bc862d51___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wasm_bindgen_9b49253bc862d51___sys__JsNullable_wgpu_668a532f61c870aa___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_9b49253bc862d51___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wasm_bindgen_9b49253bc862d51___sys__JsNullable_wgpu_668a532f61c870aa___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_9b49253bc862d51___JsError___true__11: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wasm_bindgen_9b49253bc862d51___sys__JsNullable_wgpu_668a532f61c870aa___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_9b49253bc862d51___JsError___true__12: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wasm_bindgen_9b49253bc862d51___sys__JsNullable_wgpu_668a532f61c870aa___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_9b49253bc862d51___JsError___true__13: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wasm_bindgen_9b49253bc862d51___sys__JsNullable_wgpu_668a532f61c870aa___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_37ee0ce0c4cd57d5___result__Result_____wasm_bindgen_9b49253bc862d51___JsError___true__9: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wasm_bindgen_9b49253bc862d51___JsValue__wasm_bindgen_9b49253bc862d51___JsValue__true_: (a: number, b: number, c: any) => any;
    readonly wasm_bindgen_9b49253bc862d51___convert__closures_____invoke___wgpu_668a532f61c870aa___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_: (a: number, b: number, c: any) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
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
