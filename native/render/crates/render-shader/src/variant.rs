//! Variants by key (task D2; `api-and-models.md` sections 3.4 and 6.2 to 6.6): a shader's definition, one variant of
//! it composed for a [`ShaderKey`] and a set of contributions, and the cache of composed variants.
//!
//! A [`ShaderDef`] holds what never changes between variants: the template (a [`Chunk`] whose inputs name what it
//! needs), the chunks it may draw on, the [`FeatureTable`] its keys use and its [`Layout`]. Made once, it adds three
//! generated chunks ([`BINDINGS_MODULE`] from the layout, [`CONTEXTS_MODULE`] and [`SHADING_MODELS_MODULE`] from
//! `crate::context`'s tables), checks the set, and fixes the chunks the template needs and their order (the closure of
//! its inputs, then the template).
//!
//! [`ShaderDef::compose`] makes a [`Variant`]: the key's features become defines in bit order, composer v0
//! ([`crate::compose`]) resolves the chunks' conditionals, the slots are filled ([`crate::fill`]), and the variant's
//! bind group layout entries are derived from the same layout table that wrote its declarations. **One text a key**:
//! no variant's text is written twice, every branch lives once in its chunk. **Deterministic**: no hash map, clock or
//! address is read, so the same definition, key and contributions give the same bytes, and [`Variant::hash`] (FNV-1a
//! 64 of the text) can key the pipeline cache.
//!
//! **Where composition happens: at first use**, when a pass first asks for a key (in its `setup`, which may allocate:
//! section 6.6, "composer → naga validates on native and in CI"). The feature mask is 256 bits wide, so the variants
//! that will be drawn are not known at build time; what the build and the tests do is compose every *shipped* variant
//! and validate it with naga. [`VariantCache`] keeps what was composed: finding a variant already composed allocates
//! nothing (a binary search over the keys' hashes, then a full compare).

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::chunk::{Chunk, ChunkError, Chunks};
use crate::compose::{compose, ComposeError, Define, LineRun, SourceLine};
use crate::context::{contexts_wgsl, shading_models_wgsl, CONTEXTS, SHADING_MODELS};
use crate::fill::{check_contributions, fill, Contribution, FillError};
use crate::key::{FeatureTable, KeyError, ShaderKey};
use crate::layout::{Layout, LayoutEntry, LayoutError, Limits};
use crate::text::fnv1a64;

/// The generated chunk of a shader's binding declarations ([`Layout::wgsl`]).
pub const BINDINGS_MODULE: &str = "composer/bindings";
/// The generated chunk of the slots' context structs ([`crate::context::contexts_wgsl`]).
pub const CONTEXTS_MODULE: &str = "composer/contexts";
/// The generated chunk of the shading models' constants ([`crate::context::shading_models_wgsl`]).
pub const SHADING_MODELS_MODULE: &str = "composer/shading_models";

/// Why a definition is refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DefError {
    Chunk(ChunkError),
    /// A binding's feature is not in the feature table.
    UnknownFeature(&'static str),
}

impl core::fmt::Display for DefError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            DefError::Chunk(e) => write!(f, "{e}"),
            DefError::UnknownFeature(name) => {
                write!(
                    f,
                    "a binding is declared by `{name}`, which is not a feature of the shader"
                )
            }
        }
    }
}

/// Why a variant could not be composed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VariantError {
    /// The key is another shader's: its id and the definition's.
    WrongShader {
        key: u32,
        def: u32,
    },
    Key(KeyError),
    Fill(FillError),
    Compose(ComposeError),
    /// The variant's bindings are past the floor.
    Layout(LayoutError),
}

impl core::fmt::Display for VariantError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            VariantError::WrongShader { key, def } => {
                write!(
                    f,
                    "the key is shader {key}'s, the definition shader {def}'s"
                )
            }
            VariantError::Key(e) => write!(f, "{e}"),
            VariantError::Fill(e) => write!(f, "{e}"),
            VariantError::Compose(e) => write!(f, "{e}"),
            VariantError::Layout(e) => write!(f, "{e}"),
        }
    }
}

/// A shader's definition: what every variant of it is composed from.
#[derive(Clone, Debug)]
pub struct ShaderDef {
    name: String,
    shader: u32,
    chunks: Chunks,
    features: FeatureTable,
    layout: Layout,
    /// The composition's root: one `#include` a chunk, in order, the template last.
    root: String,
}

impl ShaderDef {
    /// The definition of shader `shader`, named `name` (the line map's root and the labels' variant part), from
    /// `template` and `chunks`, with `features` and `layout`. The template's inputs name what it needs; the chunks
    /// that give them, with what those need, are included before it.
    pub fn new(
        name: &str,
        shader: u32,
        template: Chunk,
        chunks: Vec<Chunk>,
        features: FeatureTable,
        layout: Layout,
    ) -> Result<Self, DefError> {
        for binding in layout.bindings() {
            if let Some(feature) = binding.feature {
                if features.bit(feature).is_none() {
                    return Err(DefError::UnknownFeature(feature));
                }
            }
        }
        let template_name = template.name.clone();
        let inputs: Vec<String> = template.inputs.iter().map(|s| String::from(&**s)).collect();
        let mut all = chunks;
        all.push(Chunk::owned(
            String::from(BINDINGS_MODULE),
            layout.wgsl(),
            layout.struct_names().map(String::from).collect(),
            layout
                .bindings()
                .iter()
                .map(|b| String::from(b.name))
                .collect(),
        ));
        all.push(Chunk::owned(
            String::from(CONTEXTS_MODULE),
            contexts_wgsl(),
            Vec::new(),
            CONTEXTS.iter().map(|c| String::from(c.name)).collect(),
        ));
        all.push(Chunk::owned(
            String::from(SHADING_MODELS_MODULE),
            shading_models_wgsl(),
            Vec::new(),
            SHADING_MODELS
                .iter()
                .map(|m| String::from(m.constant()))
                .collect(),
        ));
        all.push(template);
        let chunks = Chunks::new(all).map_err(DefError::Chunk)?;
        let template_index = chunks.chunks().len() - 1;
        let mut order = chunks.closure(&inputs).map_err(DefError::Chunk)?;
        order.retain(|&i| i != template_index);
        order.push(template_index);
        let mut root = String::new();
        for i in order {
            root.push_str(&format!("#include <{}>\n", chunks.chunks()[i].name));
        }
        debug_assert!(root.ends_with(&format!("<{template_name}>\n")));
        Ok(ShaderDef {
            name: String::from(name),
            shader,
            chunks,
            features,
            layout,
            root,
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn shader(&self) -> u32 {
        self.shader
    }

    pub fn features(&self) -> &FeatureTable {
        &self.features
    }

    pub fn layout(&self) -> &Layout {
        &self.layout
    }

    /// Every chunk, the generated ones and the template included.
    pub fn chunks(&self) -> &Chunks {
        &self.chunks
    }

    /// The chunks a variant includes, in order (the template last).
    pub fn included(&self) -> impl Iterator<Item = &str> {
        self.root
            .lines()
            .filter_map(|l| l.strip_prefix("#include <")?.strip_suffix('>'))
    }

    /// The definition as a template of the frame's composer ([`crate::frame`]): its root (one `#include` a chunk, the
    /// template last) with its chunks as the library. What a pass names once its template is on the composer's
    /// chunks, contexts and layout table (the geometry template's move, task D3′).
    pub fn template(&self) -> crate::frame::Template<'_> {
        crate::frame::Template {
            name: &self.name,
            source: &self.root,
            library: crate::frame::Library::Chunks(&self.chunks),
        }
    }

    /// The bind group layout entries of `key`'s variant: the layout's bindings whose feature `key` has, or that have
    /// none, in table order.
    pub fn entries<'s>(&'s self, key: &'s ShaderKey) -> impl Iterator<Item = LayoutEntry> + 's {
        self.layout.entries(move |f| self.features.has(key, f))
    }

    /// Composes `key`'s variant with `contributions` (the module notes).
    pub fn compose(
        &self,
        key: &ShaderKey,
        contributions: &[Contribution<'_>],
    ) -> Result<Variant, VariantError> {
        if key.shader != self.shader {
            return Err(VariantError::WrongShader {
                key: key.shader,
                def: self.shader,
            });
        }
        self.features.check(key).map_err(VariantError::Key)?;
        self.layout
            .check_limits(&Limits::FLOOR, |f| self.features.has(key, f))
            .map_err(VariantError::Layout)?;
        check_contributions(contributions).map_err(VariantError::Fill)?;
        let defines: Vec<Define<'static>> = self.features.defines(key).collect();
        let composed = compose(&self.name, &self.root, &defines, &self.chunks)
            .map_err(VariantError::Compose)?;
        let lines = fill(&composed, contributions);
        let hash = fnv1a64(lines.text.as_bytes());
        Ok(Variant {
            key: *key,
            hash,
            text: lines.text,
            modules: lines.modules,
            runs: lines.runs,
            entries: self.entries(key).collect(),
        })
    }
}

/// One composed variant.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Variant {
    key: ShaderKey,
    hash: u64,
    text: String,
    modules: Vec<String>,
    runs: Vec<LineRun>,
    entries: Vec<LayoutEntry>,
}

impl Variant {
    pub fn key(&self) -> &ShaderKey {
        &self.key
    }

    /// The WGSL: every line ending in `\n`.
    pub fn text(&self) -> &str {
        &self.text
    }

    /// FNV-1a 64 of [`Self::text`] ([`crate::text_hash`]'s value): the pipeline cache's module key.
    pub fn hash(&self) -> u64 {
        self.hash
    }

    /// Its bind group layout entries, in table order.
    pub fn entries(&self) -> &[LayoutEntry] {
        &self.entries
    }

    /// The modules that gave lines: the definition's root first, the chunks, then the contributions' sources.
    pub fn modules(&self) -> &[String] {
        &self.modules
    }

    /// The line map, in output order.
    pub fn line_runs(&self) -> &[LineRun] {
        &self.runs
    }

    /// Where output line `out_line` (1-based, as naga and Tint count) came from.
    pub fn source_line(&self, out_line: u32) -> Option<SourceLine<'_>> {
        let index = self
            .runs
            .partition_point(|run| run.out_first <= out_line)
            .checked_sub(1)?;
        let run = &self.runs[index];
        let offset = out_line - run.out_first;
        (offset < run.count).then(|| SourceLine {
            module: &self.modules[run.module as usize],
            line: run.src_first + offset,
        })
    }
}

/// The variants of one definition and one set of contributions, composed so far, by key. A change of either (a
/// plugin registered, a pack reloaded) makes a new cache, or [`Self::clear`]s this one.
#[derive(Clone, Debug, Default)]
pub struct VariantCache {
    /// Sorted by the key's hash, then the key.
    entries: Vec<(u64, Variant)>,
}

impl VariantCache {
    pub const fn new() -> Self {
        VariantCache {
            entries: Vec::new(),
        }
    }

    /// Room for `n` variants before the cache grows.
    pub fn with_capacity(n: usize) -> Self {
        VariantCache {
            entries: Vec::with_capacity(n),
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    fn find(&self, key: &ShaderKey) -> Result<usize, usize> {
        let hash = key.hash();
        self.entries
            .binary_search_by(|(h, v)| h.cmp(&hash).then_with(|| v.key.cmp(key)))
    }

    /// `key`'s variant if it was composed. Allocates nothing.
    pub fn get(&self, key: &ShaderKey) -> Option<&Variant> {
        self.find(key).ok().map(|i| &self.entries[i].1)
    }

    /// `key`'s variant: the one composed before, or composed now with `def` and `contributions` and kept. An error
    /// keeps nothing (asking again composes again).
    pub fn get_or_compose(
        &mut self,
        def: &ShaderDef,
        key: &ShaderKey,
        contributions: &[Contribution<'_>],
    ) -> Result<&Variant, VariantError> {
        let at = match self.find(key) {
            Ok(i) => i,
            Err(i) => {
                let variant = def.compose(key, contributions)?;
                self.entries.insert(i, (key.hash(), variant));
                i
            }
        };
        Ok(&self.entries[at].1)
    }

    /// Drops every variant that took lines from the module `name` (a pack reload changed its text), so the next ask
    /// composes it again. Returns how many were dropped.
    pub fn drop_module(&mut self, name: &str) -> usize {
        let before = self.entries.len();
        self.entries
            .retain(|(_, v)| !v.modules.iter().any(|m| m == name));
        before - self.entries.len()
    }
}
