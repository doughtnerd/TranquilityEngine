//! The rays through the distance field as a piece of WGSL (CM4 task D8c1, point 6): what a pass of its own text reads
//! the field with, a debug view first. **The text is the generated kernels'** ([`crate::kernels::gi`],
//! [`crate::kernels::lights`]), taken out of them when it is asked for: `distanceField/traceShader.ts` and
//! `traceMath.ts` are where it is written, and there is no second copy to fall behind.
//!
//! The kernels of global illumination and of many lights have the functions in their own text already, with their
//! bindings ([`crate::kernels::Kernel::bindings`]): they need nothing of this module.
//!
//! | Function | What it answers |
//! |---|---|
//! | `fieldDistance(p) -> f32` | metres to the nearest surface, from the finest clipmap that is valid there; large outside |
//! | `fieldVoxelSize(p) -> f32` | the voxel of the clipmap that answers there |
//! | `fieldNormal(p) -> vec3f` | the surface's normal, of six reads |
//! | `traceDistanceField(origin, toPoint, coneTan) -> FieldVisibility` | a shadow ray ([`Read::Filtered`] alone) |
//! | `traceFieldHit(origin, dir, maxT, expand) -> FieldHit` | a radiance ray ([`Read::Filtered`] alone) |
//! | `fieldMarchShadow`, `fieldMarchHit` | the same two with their bare answers (`traceMath.ts`), in both |
//!
//! `FIELD_SHADOW_EXPAND` and `FIELD_RAY_EXPAND` are the voxels a ray grows the surfaces by (`expand`).
//!
//! Points are in render space, as the clipmaps' boxes in `field.uniforms` are. Where the field is not whole, a ray says
//! so (`known`, `hit`): `field.uniforms` holds what is merged alone.

use crate::graph::spec::Binding;
use crate::kernels::{gi, lights, texts, Kernel};
use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

/// How a pass reads the clipmaps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Read {
    /// Through a sampler that repeats: one read a sample. Seven bindings.
    Filtered,
    /// With eight `textureLoad`s, filtered by hand, for a bind group with no room for a sampler. Six.
    Loaded,
}

/// The resources of the text, in the order of their numbers; the sampler is in [`Read::Filtered`] alone.
pub const RESOURCES: [&str; 7] = [
    "fieldClipmap0",
    "fieldClipmap1",
    "fieldClipmap2",
    "fieldClipmap3",
    "fieldSampler",
    "fieldUniforms",
    "fieldCounters",
];

const ASKED: [&str; 9] = [
    "FIELD_SHADOW_EXPAND",
    "FIELD_RAY_EXPAND",
    "fieldDistance",
    "fieldVoxelSize",
    "fieldNormal",
    "fieldMarchShadow",
    "fieldMarchHit",
    "traceDistanceField",
    "traceFieldHit",
];

impl Read {
    /// A generated kernel that reads the field so.
    fn of(self) -> &'static Kernel {
        match self {
            Read::Filtered => &gi::PROBE_TRACE,
            Read::Loaded => &lights::TRACE_FIELD,
        }
    }

    /// The names a caller may use.
    fn asked(self) -> &'static [&'static str] {
        // (the loaded text's `traceDistanceField` answers in many lights' own struct)
        &ASKED[..if self == Read::Filtered { 9 } else { 7 }]
    }

    /// The field's bindings from number `first` on, for a [`crate::graph::spec::PassSpec`], in [`RESOURCES`]' order.
    pub fn bindings(self, first: u32) -> Vec<Binding> {
        let (kernel, text) = (self.of(), self.whole());
        let items = items(&text);
        let own = |name: &str| {
            let item = items.iter().find(|item| name_of(item) == Some(name))?;
            let (number, _) = binding_of(item)?;
            kernel.bindings.iter().find(|binding| binding.binding == number)
        };
        let own = RESOURCES.iter().filter_map(|name| own(name));
        own.zip(first..).map(|(own, binding)| Binding { binding, ..*own }).collect()
    }

    /// The declarations and functions, their bindings in group 0 from number `first` on ([`Self::bindings`]). Empty while
    /// `texts::there` says no of its kernel's text: a pass asks that before it asks for a pipeline of it.
    pub fn text(self, first: u32) -> String {
        let text = self.whole();
        let items = items(&text);
        let named: Vec<Option<&str>> = items.iter().map(|item| name_of(item)).collect();
        let mut wanted = vec![false; items.len()];
        let mut names: Vec<&str> = self.asked().iter().chain(&RESOURCES).copied().collect();
        while let Some(name) = names.pop() {
            if let Some(at) = named.iter().position(|own| *own == Some(name)).filter(|&at| !wanted[at]) {
                wanted[at] = true;
                names.extend(words(items[at]));
            }
        }
        let mut number = first;
        let mut out = String::new();
        // (the resources first, by their numbers: the rest in the order it is written)
        for name in RESOURCES {
            let at = named.iter().position(|own| *own == Some(name));
            if let Some((_, rest)) = at.and_then(|at| binding_of(items[at])) {
                out.push_str(&format!("@group(0) @binding({number}){rest}\n"));
                number += 1;
            }
        }
        for (item, _) in items.iter().zip(wanted).filter(|(item, wanted)| *wanted && binding_of(item).is_none()) {
            out.push_str(item);
            out.push('\n');
        }
        out
    }

    /// The whole text of its kernel.
    fn whole(self) -> String {
        let Kernel { text, parts, .. } = self.of();
        let text = texts::read(text).unwrap_or_default();
        parts.iter().filter_map(|part| text.get(part[0] as usize..part[1] as usize)).collect()
    }
}

/// `text`'s declarations, each from its first line to its last: the generated text has nothing between them, and ends
/// each with a line that starts with its closing bracket, or with the `;` of a one-line one.
fn items(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut from, mut at, mut open) = (0, 0, false);
    for line in text.split_inclusive('\n') {
        let own = line.trim_end();
        at += line.len();
        if !own.starts_with([' ', '}']) && own.ends_with(['{', '(']) {
            open = true;
        }
        let ends = if open { own.starts_with('}') || own == ");" } else { own.ends_with([';', '}']) };
        if ends {
            out.push(text[from..at].trim());
            (from, open) = (at, false);
        }
    }
    out
}

/// The identifiers of `item`.
fn words(item: &str) -> impl Iterator<Item = &str> {
    item.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).filter(|word| !word.is_empty())
}

/// The name `item` declares.
fn name_of(item: &str) -> Option<&str> {
    render_shader::chunk::declarations(item).first().map(|(name, _)| *name)
}

/// The number and the rest of a resource's declaration.
fn binding_of(item: &str) -> Option<(u32, &str)> {
    let rest = item.strip_prefix("@group(0) @binding(")?;
    let (number, rest) = rest.split_once(')')?;
    Some((number.parse().ok()?, rest))
}
