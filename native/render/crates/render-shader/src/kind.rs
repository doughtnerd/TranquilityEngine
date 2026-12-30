//! A kind's hooks (seam S0c of milestone CM3): the places of the four templates (`geometry.wgsl`, `colour.wgsl`,
//! `caster.wgsl`, `local_caster.wgsl`) a source of draws fills with chunk files of its own. A kind is such a source
//! (skinned meshes, terrain, crowds, clusters, impostors, static blocks with a crossfade). A kind **never edits the
//! templates**: it gives the text of each hook it fills ([`Hooks`]), and a variant with no kind composes to exactly
//! the bytes it did before the hooks were there.
//!
//! Each hook is a conditional of the templates on its define ([`Hook::define`]) around an `#include` of its module
//! ([`Hook::module`]) and, where the hook is called, the call. The directive lines leave nothing in the text: the
//! composer drops them, and the casters' resolver (`render-core`'s `passes/shader.rs`) gives no line for a `KIND_`
//! conditional at all.
//!
//! # What each hook's chunk gives
//!
//! - [`Hook::VertexInputs`] (`kind/vertex_inputs`; all four templates, the colour pass through the geometry one):
//!   members added at the end of `struct VertexIn`, the kind's own vertex streams, at `@location`s 8 to 15 (the
//!   built-in ones use 0 to 3, and 4 to 7 are the mesh's own streams': the tangents at 4, the second UV set at 5;
//!   `render-core`'s `passes/kinds/streams.rs` holds the table).
//! - [`Hook::Vertex`] (`kind/vertex`; geometry, so colour too): module-scope declarations of the kind's vertex stage
//!   (its bindings, its helpers), among them `fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex`: **the
//!   vertex contract**, below.
//! - [`Hook::Varyings`] (`kind/varyings`; geometry): members added at the end of `struct VertexOut`, at `@location`s
//!   from 13 on (the built-in ones use 0 to 7, 8 is the crossfade's, the template's `FADE`, 9 and 10 the second UV
//!   set's and the tangent's, 11 and 12 a shader's own: ruling R119, `crate::geometry::varying`). **Only the members**:
//!   a kind that fills it fills [`Hook::Vertex`] too,
//!   whose chunk declares `fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>)`, which
//!   `project` calls last, after it has written every built-in member from the slots' result: it writes the kind's
//!   own varyings (`in` and `instance` are the kind's vertex), and may still give the vertex the position of
//!   `left_out()`.
//! - [`Hook::Coverage`] (`kind/coverage`; geometry's fragment side, so both scene passes): declares
//!   `fn kind_keeps(in: VertexOut) -> bool`; `evaluate_surface` begins by discarding a pixel it does not keep (a
//!   coverage of the kind's own: an impostor's hashed edge, a cluster's hole). **Not the LOD crossfade:** that is a
//!   feature of the templates every kind has (`GeometryVariant::FADE`, the casters' `FADE`), because one pipeline
//!   takes one kind's chunks and a fading draw is of any kind.
//! - [`Hook::Surface`] (`kind/surface`; geometry): declares
//!   `fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>)`, called at the end of
//!   `evaluate_surface`, just before the `fragment.beforeLights` slot (an impostor card's texels, a terrain's splat).
//! - [`Hook::CasterVertex`] (`kind/caster_vertex`; the two casters): the same function under the same name,
//!   `fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex`, for the casters' `VertexIn`.
//!
//! A module-scope chunk is included at module scope (beside the `vertex.definitions` and `fragment.definitions` slots
//! in the geometry template, before `project` in the casters). A chunk may use the templates' conditionals
//! (`#ifdef NORMAL` ...) as their own lines do.
//!
//! # The vertex contract (the vertex seam, CM3 wave 3; `layouts.md` section 18)
//!
//! A kind says once what its vertex is, and the templates read that wherever they read the bound instance's record
//! and the mesh's position, normal and tangent for a plain mesh. The templates declare the struct (all three texts
//! the same):
//!
//! ```wgsl
//! struct KindVertex {
//!     position: vec3f,     // object space, after the pose or the pull: what `vertex.position` receives
//!     normal: vec3f,       // object space; read under NORMAL
//!     tangent: vec4f,      // xyz the tangent, w its handedness; w 0: none. Read under TANGENT, and by the slots
//!     previous: vec3f,     // object space, the frame before, before the slots
//!     rest: vec3f,         // before the pose: what a hashed cutout hashes
//!     world: mat4x4f,      // local to world, origin-relative
//!     prev_world: mat4x4f, // the frame before's `world`
//!     tags: vec4u,         // as `Instance.tags`: x the geometry flags, y the crossfade's bits, z the layers,
//!                          // w the `LIT_*` bits
//!     lightmap: vec4f,     // as `Instance.lightmap`: the lightmap rectangle
//!     left_out: bool,      // nothing is drawn of this vertex's instance: the template returns its empty triangle
//! }
//! ```
//!
//! - `kind_vertex` is called once, first in `project`, before any slot. A member it does not write is 0. The mesh's
//!   attributes the struct has no member for (`uv`, `colour`, `uv2`, the kind's own inputs) are written through
//!   `(*in)`, where the variant declares them.
//! - The templates fill the slots' context from the struct and write **every** built-in varying from the slots'
//!   result; a kind writes none of them.
//! - **Which result wins** is one place in each template, straight after `slots_vertex` returns (ruling R132, kept
//!   by R134): the kind's position, normal and motion win over a material's vertex code, which runs for its
//!   varyings; a displacement is not applied.
//! - **The handedness** of a range that is split (`vertex_plain`, `vertex_mirrored`) is tested on the struct's
//!   `world`, after `kind_vertex`: the bound instance's matrix is not the kind's.
//! - `kind_bound(in)` (the templates') gives the struct of a vertex the bound instance places, for a kind that
//!   changes a part of it. A kind whose draws bind no tangent stream writes `#define KIND_OWN_TANGENT` in its
//!   [`Hook::Vertex`] chunk: the scene templates then declare no `tangent` input under `TANGENT`, and a vertex whose
//!   tangent is 0 is shaded with the derivatives' frame, as a mesh with no tangent stream. In a module with a
//!   material's code the composer gives the define too ([`Hooks::own_tangent`], read from the chunk): a slot's text
//!   is resolved apart from the chunks, by the composer's defines.
//! - A caster reads `position`, `normal`, `world`, `rest` and `tags.y` (the crossfade's bits, under `FADE`); the
//!   slots are shown `tangent` and `lightmap` besides. The rest may stay 0 there.
//! - In a module with vertex code the composer defines `crate::frame::KIND_WORLD` for a kind that fills a vertex
//!   hook, and the templates declare `fn kind_world() -> mat4x4f`, the matrix of the vertex the slots are shown, for
//!   code that reads the matrix itself. A kind declares nothing for it.

use crate::compose::{Define, Includes};
use crate::text::fnv1a64_extend;

/// The define a kind's [`Hook::Vertex`] chunk writes when its draws bind no tangent stream (the module's notes).
pub const OWN_TANGENT: &str = "KIND_OWN_TANGENT";

/// A place of the templates a kind's chunk fills.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Hook {
    VertexInputs,
    Vertex,
    Varyings,
    Surface,
    Coverage,
    CasterVertex,
}

impl Hook {
    /// Every hook, in index order.
    pub const ALL: [Hook; 6] = [
        Hook::VertexInputs,
        Hook::Vertex,
        Hook::Varyings,
        Hook::Surface,
        Hook::Coverage,
        Hook::CasterVertex,
    ];

    /// The hook's place in [`Self::ALL`].
    pub const fn index(self) -> usize {
        match self {
            Hook::VertexInputs => 0,
            Hook::Vertex => 1,
            Hook::Varyings => 2,
            Hook::Surface => 3,
            Hook::Coverage => 4,
            Hook::CasterVertex => 5,
        }
    }

    /// The define that holds when a kind fills the hook (the templates' conditional around it).
    pub const fn define(self) -> &'static str {
        match self {
            Hook::VertexInputs => "KIND_VERTEX_INPUTS",
            Hook::Vertex => "KIND_VERTEX",
            Hook::Varyings => "KIND_VARYINGS",
            Hook::Surface => "KIND_SURFACE",
            Hook::Coverage => "KIND_COVERAGE",
            Hook::CasterVertex => "KIND_CASTER_VERTEX",
        }
    }

    /// The module name the templates include the hook's chunk by.
    pub const fn module(self) -> &'static str {
        match self {
            Hook::VertexInputs => "kind/vertex_inputs",
            Hook::Vertex => "kind/vertex",
            Hook::Varyings => "kind/varyings",
            Hook::Surface => "kind/surface",
            Hook::Coverage => "kind/coverage",
            Hook::CasterVertex => "kind/caster_vertex",
        }
    }

    /// The hook whose define is `name`.
    pub fn of_define(name: &str) -> Option<Hook> {
        Hook::ALL.into_iter().find(|hook| hook.define() == name)
    }

    /// The hook whose module is `name`.
    pub fn of_module(name: &str) -> Option<Hook> {
        Hook::ALL.into_iter().find(|hook| hook.module() == name)
    }
}

/// A kind's chunks: the text of each hook it fills.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Hooks {
    texts: [Option<&'static str>; 6],
}

impl Hooks {
    /// No hook filled: every template as it is without a kind.
    pub const NONE: Hooks = Hooks { texts: [None; 6] };

    /// These hooks with `hook` filled by `text` (replacing a text it had).
    pub const fn with(self, hook: Hook, text: &'static str) -> Hooks {
        let mut texts = self.texts;
        texts[hook.index()] = Some(text);
        Hooks { texts }
    }

    /// The text that fills `hook`, if any.
    pub const fn get(&self, hook: Hook) -> Option<&'static str> {
        self.texts[hook.index()]
    }

    /// Whether no hook is filled.
    pub const fn is_empty(&self) -> bool {
        let mut i = 0;
        while i < self.texts.len() {
            if self.texts[i].is_some() {
                return false;
            }
            i += 1;
        }
        true
    }

    /// Whether the kind says what its vertex is in some template ([`Hook::Vertex`] or [`Hook::CasterVertex`]).
    pub const fn places_vertex(&self) -> bool {
        self.get(Hook::Vertex).is_some() || self.get(Hook::CasterVertex).is_some()
    }

    /// Whether the kind hands its own tangents: its [`Hook::Vertex`] chunk has the line `#define KIND_OWN_TANGENT`
    /// ([`OWN_TANGENT`]).
    pub fn own_tangent(&self) -> bool {
        self.get(Hook::Vertex).is_some_and(|text| {
            text.lines().any(|line| {
                let mut words = line.split_ascii_whitespace();
                words.next() == Some("#define") && words.next() == Some(OWN_TANGENT)
            })
        })
    }

    /// FNV-1a 64 over the filled hooks (each: its index byte, then its text); 0 when none is filled.
    pub fn hash(&self) -> u64 {
        if self.is_empty() {
            return 0;
        }
        let mut hash = crate::fnv1a64(&[]);
        for hook in Hook::ALL {
            if let Some(text) = self.get(hook) {
                hash = fnv1a64_extend(hash, &[hook.index() as u8]);
                hash = fnv1a64_extend(hash, text.as_bytes());
            }
        }
        hash
    }

    /// The defines of the filled hooks, in `Hook::ALL` order, written into `out`; returns how many.
    pub fn defines(&self, out: &mut [Define<'static>; 6]) -> usize {
        let mut count = 0;
        for hook in Hook::ALL {
            if self.get(hook).is_some() {
                out[count] = Define::on(hook.define());
                count += 1;
            }
        }
        count
    }
}

/// A filled hook's module name answers its text; every other name, nothing.
impl Includes for Hooks {
    fn source(&self, name: &str) -> Option<&str> {
        Hook::of_module(name).and_then(|hook| self.get(hook))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hooks_index_their_table_and_name_distinct_defines_and_modules() {
        for (at, hook) in Hook::ALL.into_iter().enumerate() {
            assert_eq!(hook.index(), at);
            assert_eq!(Hook::of_define(hook.define()), Some(hook));
            assert_eq!(Hook::of_module(hook.module()), Some(hook));
            assert!(hook.define().starts_with("KIND_"));
            assert!(crate::is_module_name(hook.module()));
        }
    }

    #[test]
    fn hooks_give_their_texts_defines_and_hash() {
        assert!(Hooks::NONE.is_empty());
        assert_eq!(Hooks::NONE.hash(), 0);
        assert_eq!(Hooks::default(), Hooks::NONE);
        let hooks = Hooks::NONE
            .with(Hook::Surface, "s")
            .with(Hook::VertexInputs, "v");
        assert!(!hooks.is_empty());
        assert_eq!(hooks.get(Hook::Surface), Some("s"));
        assert_eq!(hooks.get(Hook::Vertex), None);
        assert_eq!(hooks.source("kind/vertex_inputs"), Some("v"));
        assert_eq!(hooks.source("kind/vertex"), None);
        assert_eq!(hooks.source("geometry"), None);
        let mut out = [Define::on(""); 6];
        let count = hooks.defines(&mut out);
        assert_eq!(
            &out[..count],
            &[Define::on("KIND_VERTEX_INPUTS"), Define::on("KIND_SURFACE")]
        );
        // index byte, then text, in `Hook::ALL` order
        assert_eq!(hooks.hash(), crate::fnv1a64(b"\x00v\x03s"));
        assert_ne!(
            hooks.hash(),
            Hooks::NONE
                .with(Hook::Surface, "v")
                .with(Hook::VertexInputs, "s")
                .hash()
        );
        // a kind says what its vertex is where it fills either vertex hook
        assert!(!hooks.places_vertex());
        assert!(hooks.with(Hook::Vertex, "x").places_vertex());
        assert!(hooks.with(Hook::CasterVertex, "x").places_vertex());
        // its own tangents by the define of its scene vertex chunk, not by a word of it
        let vertex = |text| hooks.with(Hook::Vertex, text).own_tangent();
        assert!(vertex("// one\n#define KIND_OWN_TANGENT\nfn f() {}\n"));
        assert!(!vertex("// no `#define KIND_OWN_TANGENT`\n#ifdef KIND_OWN_TANGENT\n#endif\n"));
        assert!(!hooks.own_tangent());
    }
}
