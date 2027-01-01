//! The module's exports and each one's allocation class (`api-and-models.md` sections 4.4 and 5.1): the descriptor
//! the generated TypeScript's `MAY_GROW` list is written from (ruling R2), so the host's list of the calls after which
//! its views are stale is never written by hand.
//!
//! An export is listed here when `render-wasm` has it, or when a layout revision declares it ahead of the task that
//! gives it a body. `render-wasm`'s own documentation gives each
//! export's class beside its body; the smoke test of the built module (`native/render/tests/smoke.test.mjs`) checks
//! that the list and the module agree on which exports there are.
//!
//! Not part of [`crate::ABI_VERSION`]: the hash is of the layouts, and an export that is missing fails at the call.

use core::fmt::{self, Write};

/// What an export may do to the module's memory (section 5.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    /// Never allocates: it cannot grow the memory, so the host's views stay valid across it.
    A0,
    /// May allocate.
    A1,
    /// May allocate, and calls the device (which allocates while it encodes).
    A2,
}

impl Class {
    /// Whether a view over the module's memory may be detached by the call (A1 and A2).
    pub const fn may_grow(self) -> bool {
        !matches!(self, Class::A0)
    }

    /// Its name, as section 5.1 writes it.
    pub const fn name(self) -> &'static str {
        match self {
            Class::A0 => "A0",
            Class::A1 => "A1",
            Class::A2 => "A2",
        }
    }
}

/// One export.
#[derive(Clone, Copy, Debug)]
pub struct ExportDesc {
    pub name: &'static str,
    pub class: Class,
}

const fn export(name: &'static str, class: Class) -> ExportDesc {
    ExportDesc { name, class }
}

/// Every export of the module, in the order of section 5.1, then the ones the proof added.
pub const EXPORTS: &[ExportDesc] = &[
    export("abi_version", Class::A0),
    export("core_init", Class::A1),
    // resolves later (R37): the memory can grow when the promise resolves, so the host makes its views again then too
    export("device_attach_web", Class::A2),
    export("scene_create", Class::A1),
    export("surface_create", Class::A1),
    export("table_column_ptr", Class::A0),
    export("table_alloc_batch", Class::A1),
    export("table_try_alloc", Class::A0),
    export("table_free", Class::A0),
    export("scene_reserve", Class::A1),
    export("log_ptr", Class::A0),
    export("frame_begin", Class::A1),
    export("plan_views", Class::A0),
    export("plan", Class::A0),
    export("arena_ptr", Class::A0),
    export("execute", Class::A2),
    export("execute_seam", Class::A2),
    export("packet_pack", Class::A0),
    export("packet_apply", Class::A1),
    export("packet_merge", Class::A0),
    export("results_ptr", Class::A0),
    export("results_ack", Class::A0),
    export("errors_ptr", Class::A0),
    export("errors_ack", Class::A0),
    export("panic_ptr", Class::A0),
    export("asset_declare", Class::A1),
    export("mesh_alloc", Class::A1),
    export("mesh_commit", Class::A2),
    export("texture_alloc", Class::A2),
    export("texture_write", Class::A2),
    export("texture_import", Class::A2),
    // CM3, seam S0b (`render-wasm/src/exports/buffers.rs`; in no section of the design): the host's buffers on the
    // device (made, written and destroyed there: A2), the staging block their bytes cross in (may grow the memory:
    // A1), a readback of one asked for (an encoder recorded and submitted: A2), and an answered readback's bytes
    // copied out (allocates nothing). Listed here, beside the other bytes the host hands the device, and not last:
    // the tests of the core frame's exports and of layout revisions 7 to 9 pin the order of the list's later parts.
    export("buffer_stage", Class::A1),
    export("buffer_alloc", Class::A2),
    export("buffer_write", Class::A2),
    export("buffer_free", Class::A2),
    // CM3, task D24: a mesh row's geometry given back (its buffers into the core's arena for reuse: A2). Beside the
    // buffers' free, for the reason the note above gives.
    export("mesh_free", Class::A2),
    // CM3, task Q34: what the device said since of a texture's memory. Here for the same reason.
    export("texture_answer", Class::A0),
    export("readback_request", Class::A2),
    export("readback_take", Class::A0),
    // CM3, task D8a (`render-wasm/src/exports/passes.rs`): the host's passes, declared as records the core runs in
    // every core frame (a declaration makes pipelines and may grow the memory: A2; a pass ended or asked after: A1).
    export("pass_declare", Class::A2),
    export("pass_free", Class::A1),
    export("pass_ran", Class::A1),
    // CM3, seam S0h (`render-wasm/src/exports/materials.rs`): the registry of material shaders, plugins and
    // features (a registration and a feature's first bit may grow the memory and touch no device: A1; the refusals
    // read allocate nothing). Beside the passes', for the reason the note above the buffers gives.
    export("material_shader_register", Class::A1),
    export("material_plugin_register", Class::A1),
    export("material_feature", Class::A1),
    export("material_refusals", Class::A0),
    // CM3, task D8b″ (`render-wasm/src/exports/clusters.rs`): a cluster model's records and its pages' bytes (each
    // copied into the module's memory, which may grow, and written to the device by the next core frame: A1), the
    // pool's limit, its state and the refusals (allocate nothing). Beside the registry's, for the reason the note
    // above the buffers gives.
    export("cluster_records", Class::A1),
    export("cluster_page", Class::A1),
    export("cluster_pool_limit", Class::A0),
    // FX12 (K4): the cluster views' error threshold, the tier's `clusterPixelError` over its `lodBias`.
    export("cluster_pixel_error", Class::A0),
    export("cluster_state", Class::A0),
    export("cluster_refusals", Class::A0),
    // CM4, task KT (`render-wasm/src/exports/kernel_texts.rs`): which kernel modules' texts a pass waits for
    // (allocates nothing), and one of them handed in, through a block of their own (copied into the module's
    // memory: A1). No device.
    export("kernel_texts_wanted", Class::A0),
    export("kernel_text_stage", Class::A1),
    export("kernel_text", Class::A1),
    // CM4, task D8c1 (`render-wasm/src/exports/distance_field.rs`): a mesh's own distance field (copied into the
    // module's memory, which may grow; a core frame writes it to the device within its budget: A1).
    export("mesh_field", Class::A1),
    // FX18 (P11, P12, K16): the words of an error record's text id (allocates nothing). Beside the other refusals'
    // words, for the reason the note above the buffers gives.
    export("error_text", Class::A0),
    // V5: what the error ring says once is said again for the host's next World.
    export("errors_forget", Class::A0),
    export("shader_register", Class::A1),
    export("shader_layout", Class::A0),
    export("pipeline_request", Class::A1),
    export("pipeline_stats", Class::A0),
    export("query_ray", Class::A0),
    export("query_bounds", Class::A0),
    export("query_rect", Class::A0),
    export("query_probe_ray_down", Class::A0),
    export("diagnostics", Class::A0),
    export("core_dispose", Class::A1),
    // not in section 5.1
    export("args_ptr", Class::A0),
    export("table_capacity", Class::A0),
    export("table_stale", Class::A0),
    export("seam_texture_import", Class::A2),
    // layout revision 6 (`api-and-models.md` sections 4.5 and 5.1): ends the core's hold on an import slot's texture;
    // A2, since dropping a wgpu texture can push onto wgpu's deferred-destroy list, which allocates. Declared here by
    // task B1 (seam T1); `render-wasm`'s body (`seam.rs`) is seam T3's, and what is left of it task B20's
    export("seam_texture_release", Class::A2),
    // the write window (R55): never grows, so the host's views stay good across it
    export("frame_open", Class::A0),
    // returns a string, which the glue allocates in the module's memory
    export("source_hash", Class::A1),
    // Layout revision 7 (seam T10; `docs/plans/2026-12-render-core-stages-rev7.md`, section 2). Declared ahead of the
    // tasks that fill them; each has a body in `render-wasm/src/exports/` that answers what "not built" answers.
    // The group call (section 4.5; C2): runs a group's passes and submits, so it creates GPU objects
    export("execute_group", Class::A2),
    // the address of the masks block `frame_begin` sizes: never grows
    export("seam_masks_ptr", Class::A0),
    // the occlusion stage's declarations (B5's inputs): allocate in the stage's store, as an asset declaration does
    export("occlusion_geometry", Class::A1),
    export("occlusion_occluder", Class::A1),
    // the stages' outputs for the page: each writes a few words and allocates nothing
    export("occlusion_block", Class::A0),
    export("lights_block", Class::A0),
    export("local_casters", Class::A0),
    export("batch_writes", Class::A0),
    export("batch_written", Class::A0),
    // the skin palette arena's address (B8): sized by `frame_begin`
    export("skin_palette_ptr", Class::A0),
    // The core frame (ADR 0834; seam T11 of `docs/plans/2026-12-core-frame.md`). Declared ahead of the tasks that fill
    // them; each has a stub body in `render-wasm/src/exports/` (or `device.rs`) that answers what "not built" answers.
    // The frame (C6): runs the graph and the core frame's passes, encodes and submits, ends the device's frame
    export("execute_frame", Class::A2),
    // The present surfaces (D23): a canvas context of the core's own (web glue), sized on resize, released
    export("present_surface_attach", Class::A2),
    export("present_surface_configure", Class::A2),
    export("present_surface_release", Class::A2),
    // The warm-up (C4b): asks the pipeline manager for keys (its room may grow), then reads four words of progress
    export("warm_request", Class::A1),
    export("warm_progress", Class::A0),
    // The null device's draw log (F10; its record's layout is C16's): copies records out, allocates nothing
    export("draw_log", Class::A0),
    // The null build's attach (seam T15): gives the core a new null device, which allocates
    export("device_attach_null", Class::A2),
    // Layout revision 9: the material textures (task C15's texture half; `render-wasm/src/exports/textures.rs` gives
    // their bodies at its merge). The address of a staging area for one level `texture_write` then names (may grow the
    // memory: A1), and the end of a texture (destroyed on the device: A2)
    export("texture_stage", Class::A1),
    export("texture_free", Class::A2),
];

/// The TypeScript for [`EXPORTS`], appended to the generated file: every export's class, and `MAY_GROW`.
pub fn write_typescript(out: &mut impl Write) -> fmt::Result {
    out.write_str(
        "\n// ---------------------------------------------------------------------------------------------------------------------\n\
         // The module's exports by allocation class (native/render/crates/render-abi/src/exports.rs; api-and-models.md\n\
         // sections 4.4 and 5.1).\n\n\
         /**\n \
         * Every export of the module and its allocation class: A0 never allocates; A1 may allocate; A2 may allocate and calls\n \
         * the device.\n \
         */\n\
         export const EXPORT_CLASS = {\n",
    )?;
    for export in EXPORTS {
        writeln!(out, "  {}: \"{}\",", export.name, export.class.name())?;
    }
    out.write_str(
        "} as const;\n\n\
         /** The name of an export of the module. */\n\
         export type ExportName = keyof typeof EXPORT_CLASS;\n\n\
         /**\n \
         * The exports that may grow the module's memory (classes A1 and A2; ruling R2): a typed-array view made before one of\n \
         * these calls may be detached after it, so the host makes its views again after each.\n \
         */\n\
         export const MAY_GROW = [\n",
    )?;
    for export in EXPORTS.iter().filter(|export| export.class.may_grow()) {
        writeln!(out, "  \"{}\",", export.name)?;
    }
    out.write_str("] as const satisfies readonly ExportName[];\n")
}
