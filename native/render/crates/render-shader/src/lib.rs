//! The shader composer (ADR 0827; `api-and-models.md` section 7.1 and section 11's task C5, "Composer v0: includes
//! and defines on plain WGSL; shader pack loader"): what turns the engine's WGSL sources into the modules the core
//! hands the device.
//!
//! **Empty (seam T3).** The crate exists so task C5 fills files of its own; nothing depends on it yet. C5 brings:
//!
//! - the composer: `#include` of a named source and `#define`/`#if` over a module's defines, on **plain WGSL** (no
//!   shading language of its own), resolved to one WGSL text a variant;
//! - the shader pack's loader: the pack `build:shaders` writes (sources and their variants' keys, section 3.4's
//!   `ShaderKey`), loaded once at start (section 6.6) and read by the pipeline cache;
//! - its test: the 23 spike files compile and the pack builds.
//!
//! `no_std` (with `alloc` when C5 needs it), with **no GPU dependency**: it composes text, and the device compiles it,
//! so it builds and is tested on the host like `render-plan`. Its users are `render-core` (the pipeline cache, task
//! C4a) and the build tool that writes the pack.

#![no_std]
