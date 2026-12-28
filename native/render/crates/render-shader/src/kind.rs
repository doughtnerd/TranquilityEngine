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
//!   (its bindings, its helpers), among them
//!   `fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f`, which moves the vertex to the kind's
//!   own (writes `(*in).position`, and `(*in).normal` under `NORMAL`) and returns the previous frame's local position,
//!   which the velocity's previous clip position is made from. `project` copies its vertex to a `var in`, calls it
//!   first and reads the moved vertex from then on.
//! - [`Hook::Varyings`] (`kind/varyings`; geometry): members added at the end of `struct VertexOut`, at `@location`s
//!   from 13 on (the built-in ones use 0 to 7, 8 is the crossfade's, the template's `FADE`, 9 and 10 the second UV
//!   set's and the tangent's, 11 and 12 a shader's own: ruling R119, `crate::geometry::varying`). **Only the members**:
//!   a kind that fills it fills [`Hook::Vertex`] too,
//!   whose chunk declares `fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>)`, which
//!   `project` calls after it has written the built-in members.
//! - [`Hook::Coverage`] (`kind/coverage`; geometry's fragment side, so both scene passes): declares
//!   `fn kind_keeps(in: VertexOut) -> bool`; `evaluate_surface` begins by discarding a pixel it does not keep (a
//!   coverage of the kind's own: an impostor's hashed edge, a cluster's hole). **Not the LOD crossfade:** that is a
//!   feature of the templates every kind has (`GeometryVariant::FADE`, the casters' `FADE`), because one pipeline
//!   takes one kind's chunks and a fading draw is of any kind.
//! - [`Hook::Surface`] (`kind/surface`; geometry): declares
//!   `fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>)`, called at the end of
//!   `evaluate_surface`, just before the `fragment.beforeLights` slot (an impostor card's texels, a terrain's splat).
//! - [`Hook::CasterVertex`] (`kind/caster_vertex`; the two casters): declares
//!   `fn kind_caster_vertex(in: ptr<function, VertexIn>, world: mat4x4f)`, which moves the vertex as `kind_vertex`
//!   does; the caster's `project` copies its vertex to a `var in` and calls it first.
//!
//! A module-scope chunk is included at module scope (beside the `vertex.definitions` and `fragment.definitions` slots
//! in the geometry template, before `project` in the casters). A chunk may use the templates' conditionals
//! (`#ifdef NORMAL` ...) as their own lines do.
//!
//! **A kind that places the vertex itself** (a crowd: its matrix is its own records', not the bound instance's) gives
//! statements to place around a material's vertex code ([`Hooks::around_vertex_code`], ruling R132): the code is shown
//! the kind's matrix, and the kind's position wins in all four templates.

use crate::compose::{Define, Includes};
use crate::text::fnv1a64_extend;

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
    frame: Option<SlotFrame>,
}

/// What a kind that places the vertex itself puts around a material's vertex code: statements over
/// `vertex: ptr<function, VertexCtx>`, as a slot's own (they may call the kind's chunk). The composer places them in a
/// module that has vertex code, and in no other, and gives it the define `crate::frame::KIND_WORLD`: there the kind's
/// vertex chunks declare `fn kind_world() -> mat4x4f`, the matrix of the vertex the slots are shown, for code that
/// reads the matrix itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SlotFrame {
    /// Before every owner's code at `vertex.position`: what the template filled from the bound instance, which is
    /// not the kind's (`VertexCtx.inst_st`).
    pub position: &'static str,
    /// Before every owner's code at `vertex.world`: the world position and normal by the kind's own matrix.
    pub world: &'static str,
    /// Before every owner's code at `previousPosition` (the scene templates'): the previous world position.
    pub previous: &'static str,
    /// After every owner's code at `vertex.end`: the kind's own position and normal again.
    pub end: &'static str,
}

impl Hooks {
    /// No hook filled: every template as it is without a kind.
    pub const NONE: Hooks = Hooks {
        texts: [None; 6],
        frame: None,
    };

    /// These hooks with `hook` filled by `text` (replacing a text it had).
    pub const fn with(self, hook: Hook, text: &'static str) -> Hooks {
        let mut texts = self.texts;
        texts[hook.index()] = Some(text);
        Hooks { texts, ..self }
    }

    /// These hooks, of a kind that places the vertex itself, from records of its own (ruling R132): a material's
    /// vertex code runs between `frame`'s statements, for the varyings it writes, and a displacement moves neither
    /// the surface nor the shadow.
    pub const fn around_vertex_code(self, frame: SlotFrame) -> Hooks {
        Hooks {
            frame: Some(frame),
            ..self
        }
    }

    /// What the kind puts around a material's vertex code, if anything ([`Self::around_vertex_code`]).
    pub const fn slot_frame(&self) -> Option<&SlotFrame> {
        self.frame.as_ref()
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

    /// FNV-1a 64 over the filled hooks (each: its index byte, then its text), after the slot frame's four texts (each
    /// after the byte 0xff) for a kind that has one; 0 when none is filled and it has none.
    pub fn hash(&self) -> u64 {
        if self.is_empty() && self.frame.is_none() {
            return 0;
        }
        let mut hash = crate::fnv1a64(&[]);
        if let Some(frame) = &self.frame {
            for text in [frame.position, frame.world, frame.previous, frame.end] {
                hash = fnv1a64_extend(hash, &[0xff]);
                hash = fnv1a64_extend(hash, text.as_bytes());
            }
        }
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
        // a slot frame: the same chunks, another hash (its modules hold other text)
        let frame = SlotFrame { position: "i", world: "w", previous: "p", end: "e" };
        let framed = hooks.around_vertex_code(frame);
        assert_eq!((hooks.slot_frame(), framed.slot_frame()), (None, Some(&frame)));
        assert_eq!(framed.with(Hook::Varyings, "x").slot_frame(), Some(&frame));
        assert_eq!(framed.get(Hook::Surface), Some("s"));
        assert_eq!(framed.hash(), crate::fnv1a64(b"\xffi\xffw\xffp\xffe\x00v\x03s"));
    }
}
