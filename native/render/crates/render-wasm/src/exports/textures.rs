//! The core's texture table through the boundary (C15's texture half; `core-frame.md` §5.2): the host allocates a
//! material texture, stages each level's bytes in the module's memory, writes them, and frees the texture with its last
//! material. The bodies are `render_core::gpu`'s table (`gpu/textures.rs`), which says what a handle, a format and the
//! mips are, and what a pass binds.
//!
//! `texture_alloc` and `texture_write` are section 5.1's (their bodies moved here from `lib.rs`); `texture_stage` and
//! `texture_free` are this task's, not yet in `render-abi`'s export list (layout revision 9 adds them: A1 and A2).
//!
//! Order of a texture's calls: `texture_alloc(w, h, layers, fmt, mips)` (`layers` 1: a plain texture; more: a 2D
//! array, CM3's seam S0i), then per level of each layer the host sends `texture_stage(len)` (an address), its bytes
//! written there, `texture_write(tex, mip, address, len, layer)`; last `texture_free(tex)`. `layer` is the export's
//! last parameter, so a host that sends four (a plain texture's) writes layer 0. On a replaced device the handle
//! stays and the texture is drawn with the fallback until the host writes its levels again. `texture_write` says
//! whether it took the level (1), did not and may (0: no device yet, no memory now) or never will on this device (2:
//! a size or a layer count past its limit, a handle not live, a level or a layer the texture has not, a length that
//! is not the level's); the host keeps a level answered 0 and offers it again (`frame/materialTextures.ts`), so an
//! image decoded before the first device attaches is whole once one does, and gives up on one answered 2.

use render_core::address;

use crate::{bytes, with, Status};

/// What [`texture_write`] answers of a level the attached device never takes (its notes).
pub const TEXTURE_REFUSED_FOR_GOOD: u32 = 2;

/// `texture_alloc(w, h, d, fmt, mips) -> u32` (A2): a material texture of `w` × `h` with `d` layers (1: a plain 2D
/// texture; more: a 2D array, which a draw of a kind that states one binds, `kinds::arrays`) in format `fmt`
/// (`render_core::gpu::texture_format`: 1 `rgba8unorm-srgb` for colour, 2 `rgba8unorm` for data) with `mips` levels
/// (0: the full chain, made by the core from level 0 of each layer). Returns its handle, 0 when refused (no core, a
/// size of 0 or past the device's largest, no layer or more than the device has, an unknown format, more levels than
/// the chain). Without a device the handle is given and the texture is made on the device of its first write.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_alloc(w: u32, h: u32, d: u32, fmt: u32, mips: u32) -> u32 {
    with(0, |i| {
        i.core
            .gpu
            .context
            .texture_alloc(i.device.device_mut(), [w, h, d], fmt, mips)
    })
}

/// `texture_stage(len) -> u32` (A1; this task's, for revision 9's list): the address of `len` bytes in the module's
/// memory where the host writes one level before `texture_write` names it. Valid until the next `texture_stage`,
/// `texture_write` or `texture_free`; 0 when refused or without a core.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_stage(len: u32) -> u32 {
    with(0, |i| address(i.core.gpu.context.texture_stage(len)))
}

/// `texture_write(tex, mip, ptr, len, layer) -> u32` (A2): `len` bytes at `ptr` (a `texture_stage` block, or any of
/// the module's memory) into level `mip` of layer `layer` of texture `tex` (0: a plain texture's only layer; the
/// last parameter, so a call of four writes it): the level's texels, rows top to bottom as sampled, `width × 4`
/// bytes a row. Returns 1 when the level was taken; 0 when it was not and may be later: no core, no device yet, or a
/// device with no memory for it now or lost; [`TEXTURE_REFUSED_FOR_GOOD`] when the attached device never takes this
/// write (`GpuContext::texture_write_layer`: a layer past the texture's count among them). Without a device the
/// staging block is kept, for the host to offer the level again into the same block; a write with a device gives it
/// back.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_write(tex: u32, mip: u32, ptr: u32, len: u32, layer: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let data = unsafe { bytes(ptr, len) };
    with(0, |i| match i.device.device_mut() {
        Some(device) => match i
            .core
            .gpu
            .context
            .texture_write_layer(device, tex, mip, layer, data)
        {
            Status::Ok => 1,
            Status::BadArgument => TEXTURE_REFUSED_FOR_GOOD,
            _ => 0,
        },
        None => 0,
    })
}

/// `texture_answer(tex) -> u32` (A0; task Q34): what became of the levels taken of texture `tex`, since a browser says
/// only later that it had no memory for a texture (`GpuContext::texture_answer`): 0 it has yet to say, 1 it had (or
/// nothing waits: a handle not live, no core), 2 it had not, and what was taken is gone: the host writes every level
/// again. 2 is answered once for each time; the core names the texture on the error ring and draws its fallback,
/// whether or not the host asks. Asked once a frame, of a texture whose levels were all taken, until it is over.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_answer(tex: u32) -> u32 {
    with(render_core::gpu::texture_answer::MADE, |i| {
        i.core.gpu.context.texture_answer(tex)
    })
}

/// `texture_free(tex) -> u32` (A2; this task's, for revision 9's list): ends texture `tex` (destroyed on the device);
/// its slot goes to a later texture with a new generation. Returns a status: `NotInitialised` without a core,
/// `BadArgument` for a handle that is not live, `Ok`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_free(tex: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        i.core.gpu.context.texture_free(i.device.device_mut(), tex)
    })
    .code()
}
