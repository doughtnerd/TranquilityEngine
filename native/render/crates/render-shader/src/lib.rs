//! The shader composer and the shader pack (ADR 0827; `api-and-models.md` sections 6 and 7.1, task C5, "Composer v0:
//! includes and defines on plain WGSL; shader pack loader"): what turns the engine's WGSL sources into the modules the
//! core hands the device.
//!
//! - [`compose`]: a root module's text, a variant's [`Define`]s and the modules it may [`Includes`], to one WGSL text
//!   ([`Composed`]) with its line map (an error of naga or Tint names the source file and line) and its hash (the
//!   pipeline cache's key, section 6.5). The directives and the choices where the design is silent are in
//!   [`compose`'s module](mod@compose). Deterministic: the same inputs give the same bytes.
//! - [`Pack`]: the shader pack `build:shaders` writes ([`write_pack`], and the `shader-pack` tool in `src/bin`),
//!   checked on load (version, stamp, counts, offsets, hashes), read in place; a module looked up by name and composed
//!   for a variant's defines ([`Pack::compose`]).
//! - [`check`](mod@check): the composer's own check of what it gives out, short of a WGSL validator.
//! - [`slots`]: the slot table of `src/engine/render/feature/slots.ts` (the contract), for the `//@slot` markers and
//!   the pack's stamp.
//! - [`placed`]: which of the frame's four templates holds each slot, and who brings the point of one none holds yet.
//! - [`own`]: the values and textures a registered shader or a plugin brings beside its code, and their declarations.
//! - [`geometry`]: the PBR surface template's geometry outputs (task C15, `native/render/shaders/geometry.wgsl`): its
//!   variants, entry points, bindings, records and targets, the contract the geometry pass draws it by.
//! - [`lighting`]: the frame's lighting group (group 3): its bindings, and the blocks its uniforms hold.
//! - [`kind`]: a kind's hooks, the places of the four templates a source of draws fills with chunks of its own (seam
//!   S0c), and what each chunk gives.
//!
//! `no_std` with `alloc`, and **no GPU dependency**: it composes text, the device compiles it. Composition and loading
//! are not per-frame paths (section 6.6: at start, and when a pipeline is first asked for). Its users are the core's
//! pipeline cache (task C4a adds the dependency line) and the build tool that writes the pack.

#![no_std]

extern crate alloc;

pub mod check;
pub mod chunk;
pub mod colour;
pub mod compose;
pub mod context;
pub mod decals;
mod expr;
pub mod fill;
pub mod fog;
pub mod frame;
pub mod geometry;
pub mod key;
pub mod kind;
pub mod layout;
pub mod lighting;
pub mod own;
pub mod pack;
pub mod placed;
pub mod sky;
pub mod slots;
pub mod temporal;
mod text;
pub mod variant;

pub use compose::{
    compose, is_module_name, ComposeError, ComposeErrorKind, Composed, Define, Includes, LineRun,
    NoIncludes, SourceLine,
};
pub use expr::ExprError;
pub use pack::{write_pack, Pack, PackError, PackModule, PackWriteError, Stamp, PACK_VERSION};
pub use slots::slot_table_hash;
/// The colour pass's lit fragment (`native/render/shaders/colour.wgsl`, F5): includes [`geometry`] as a library; its header documents its bindings.
pub const COLOUR_SOURCE: &str = include_str!("../../../shaders/colour.wgsl");
pub use text::{fnv1a64, normalise, text_hash};
