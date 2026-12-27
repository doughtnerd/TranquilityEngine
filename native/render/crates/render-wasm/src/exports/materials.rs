//! The registry through the boundary (CM3, seam S0h): the host registers a material shader (a shader graph's, a
//! shader asset's) or a plugin's code as a record, asks a feature's bit, and reads what was refused. The registry is
//! the first of the engine's kinds (`render_core::passes::kinds::Registry`): what it holds is what the frame's
//! composer reads beside the templates, so a material row that names a registered shader (`Material.shader`,
//! layout revision 12), or turns a registered plugin's feature on (`Material.features`), draws with that code in
//! all four passes.
//!
//! **The record** is `render_core::passes::kinds::registry::record`'s (its own version in word 0; `layouts.md`
//! section 15 has it whole): little-endian `u32` words, then the text its offsets name. The host's writer is
//! `src/engine/render/core/frame/shaderRegistry.ts`.
//!
//! **Kept across devices.** A registration needs no device and outlives every one: after a loss the host registers
//! nothing again (and may: the same record is registered already). A material row must name only what is
//! registered: a key whose shader is not has no pipeline and is counted failed, as before.
//!
//! **Refusals** are named and counted, never silent: each refused call answers 0 and [`material_refusals`] gives the
//! count and the last one's words (which also carry what a pass refused of a material row's own block and
//! textures).

use render_core::passes::kinds::registry::record;

use crate::{bytes, bytes_mut, with};

/// `material_shader_register(ptr, len) -> u32` (A1; may grow memory, needs no device): registers the material shader the record at
/// `ptr` (`len` bytes in the module's memory) describes. Returns 1 when it is registered (now, or before with the
/// same bytes), 0 when refused: no core, or what `Registry::register` refuses (the words are
/// [`material_refusals`]').
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn material_shader_register(ptr: u32, len: u32) -> u32 {
    register(record::KIND_SHADER, ptr, len)
}

/// `material_plugin_register(ptr, len) -> u32` (A1; may grow memory, needs no device): registers the plugin the record at `ptr`
/// describes: its code, and the feature that turns it on (given a bit when it has none; no feature: the code is
/// for every key). Returns as [`material_shader_register`].
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn material_plugin_register(ptr: u32, len: u32) -> u32 {
    register(record::KIND_PLUGIN, ptr, len)
}

fn register(kind: u32, ptr: u32, len: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let record = unsafe { bytes(ptr, len) };
    with(0, |i| u32::from(i.core.passes.registry().register(kind, record)))
}

/// `material_feature(ptr, len) -> u32` (A1; may grow memory, needs no device): the bit of the feature named by the `len` UTF-8 bytes
/// at `ptr`, **plus 1**: bit `b` of a material row's `features` (and of a key's feature word) is the feature of
/// answer `b + 1`. A name with no bit yet is given the next one (append-only: a bit keeps its meaning while the
/// core lives). Returns 0 when refused: no core, bytes that are no name a shader can test, or 64 features.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn material_feature(ptr: u32, len: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let name = unsafe { bytes(ptr, len) };
    let Ok(name) = core::str::from_utf8(name) else {
        return 0;
    };
    with(0, |i| {
        i.core
            .passes
            .registry()
            .feature(name)
            .map_or(0, |bit| bit + 1)
    })
}

/// `material_refusals(out_ptr, out_len) -> u32` (A0): how many refusals the registry has counted since the core was
/// made (registrations and features refused; material rows a pass left out for a block or a texture of their own
/// that was not there, each frame it was). With `out_len` of 4 or more, writes at `out_ptr` the byte length of the
/// last refusal's words (a little-endian `u32`), then as many of the words (UTF-8) as fit. 0 without a core.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn material_refusals(out_ptr: u32, out_len: u32) -> u32 {
    with(0, |i| {
        let refusals = *i.core.passes.registry().refusals();
        if out_len >= 4 {
            // SAFETY: the boundary's contract (see `bytes`).
            let out = unsafe { bytes_mut(out_ptr, out_len) };
            let words = refusals.last().as_bytes();
            let fits = words.len().min(out.len() - 4);
            out[..4].copy_from_slice(&(fits as u32).to_le_bytes());
            out[4..4 + fits].copy_from_slice(&words[..fits]);
        }
        refusals.count()
    })
}
