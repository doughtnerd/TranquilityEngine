//! The frame's shaders by key (task D2, the link; `api-and-models.md` sections 3.4 and 6.2 to 6.7): the one way the
//! text of a pipeline's module is made. A pass names a [`Template`] and the defines of its own bits; the draw's
//! [`ShaderKey`] names the material's shader and what is on; the draw's kind fills the template's hooks
//! ([`crate::kind`]); [`Shaders::compose`] gives the module.
//!
//! # A key's words
//!
//! | word | holds | who gives the bits their names |
//! |---|---|---|
//! | `features[0]` ([`WORD_TEMPLATE`]) | the template's variant, as the pass's bits have it | the pass (its `defines`) |
//! | `features[1]` ([`WORD_KEYWORDS`]) | the material shader's keywords, bit `i` its `i`-th | [`Shader::keywords`] |
//! | `features[2]` ([`WORD_FEATURES`]) | the frame's features, bit `i` the table's `i`-th | [`Shaders::features`] |
//! | `features[3]` ([`WORD_MODELS`]) | the shading models the variant shades, bit `id`; 0: the shader's own | [`ShadingModel`] |
//!
//! `shader` is one of the nine built-ins ([`BUILTIN_SHADERS`], by index) or a [`Shader`] registered with an id past
//! them. Every table is append-only (a bit keeps its name for good), so a key recorded in one session composes the
//! same module in the next: the warm-up set (task D19) is a list of keys.
//!
//! # What composes into a module
//!
//! 1. The template's text with the defines of the pass's bits, of the kind's filled hooks, of the key's keywords
//!    (`KW_*`), of its features, and of its shading models ([`model_define`]; [`MANY_MODELS`] when it shades more
//!    than one). The template includes the kind's chunks, its own library and the composer's generated modules
//!    (`composer/contexts`, `composer/shading_models`) by name.
//! 2. The slots' code ([`Code`]) that the key selects, placed by `crate::fill`: the material shader's own (a graph's,
//!    a shader asset's), then each [`Plugin`]'s whose feature the key has, in the order given. Code for some shading
//!    models only is placed when the key shades one of them, and where the key shades several its call runs under
//!    `if (gbuffer.shading_model == …)`: only a lighting slot can ask (its contexts hold the G-buffer's).
//!    A contribution's own text is resolved with the same defines first (a line a conditional cuts stays as an empty
//!    line, so its line numbers hold).
//! 3. The declarations of the values and textures the owners of that code bring ([`Own`], `crate::own`): one block
//!    for all of them, each at its own offset, and their textures at their own slots. The module `composer/own` in the
//!    line map. An owner none of whose code the key places declares nothing.
//!
//! **A variant with code** (seam S0h) is composed with the defines [`SLOTS`] (the key selects code), and
//! [`SLOTS_VERTEX`], [`SLOTS_SURFACE`], [`SLOTS_LIGHTING`] (it selects code for a slot with that context): a template
//! holds its slots' contexts, their markers and what copies a context in and out under those conditionals, so a
//! variant with no code composes to the text it had before the slots. The template's own define
//! ([`template_define`]: `TEMPLATE_GEOMETRY`, `TEMPLATE_CASTER`, ...) is given with them, so one owner's module-scope
//! text can differ between the four templates it composes into.
//!
//! **A kind that says what its vertex is** ([`Hooks::places_vertex`]; `crate::kind`, the vertex contract) places
//! nothing in the slots: the templates fill the slots' context from its vertex and decide, in one place each, what
//! of the slots' result is drawn (ruling R132). A module of such a kind with vertex code has the define
//! [`KIND_WORLD`], under which the templates declare `kind_world()`. A module with code of a kind that hands its own
//! tangents has [`OWN_TANGENT`], so slot code can tell its vertices from those of a mesh's bound stream.
//!
//! A template that has no context of the slots (it does not include `composer/contexts`) takes module-scope code
//! (`*.definitions`) only: code for another slot is refused by name ([`FrameError::NoContexts`]), never composed into
//! text that cannot compile. Code for a slot whose point the frame's templates do not have yet ([`crate::placed`]:
//! the layers' slots) is refused by name too ([`FrameError::NotPlaced`]) wherever the
//! template's text holds no marker for it, never composed into nothing.
//!
//! **The shading models follow Unreal**: a material's base pass is compiled for the one model it has
//! (`MATERIAL_SHADINGMODEL_*`, with `MATERIAL_SINGLE_SHADINGMODEL` set), and where one shader lights several the model
//! is read from the G-buffer and switched on (`ShadingModels.ush`, `IntegrateBxDF`; these Unreal names, the
//! `MATERIAL_*` defines with them, and what they do are from memory, not re-read: no source in this repository's
//! docs confirms them). So lighting code written once
//! runs in the forward colour pass (one model a key) and in a resolve pass (several) alike.
//!
//! With the default key (shader 0, no word past the first) and nothing registered, a module is byte for byte what
//! composer v0 gives the template with the pass's and the kind's defines alone: the frame's four templates draw what
//! they drew.
//!
//! Not a per-frame path: composing allocates; a module is composed when its pipeline is first asked for.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write;

use crate::chunk::Chunks;
use crate::compose::{
    compose, ComposeError, Composed, Define, Includes, LineRun, NoIncludes, SourceLine,
};
use crate::context::{
    contexts_wgsl, shading_models_wgsl, uses_own_varyings, ShadingModel, BUILTIN_SHADERS, GBUFFER,
    OWN_VARYINGS, SHADING_MODELS, SURFACE, VERTEX,
};
use crate::fill::{check_contributions, fill_guarded, in_vertex, rule, Contribution, FillError, SlotKind};
use crate::key::ShaderKey;
use crate::geometry::bind;
use crate::kind::{Hook, Hooks, OWN_TANGENT};
use crate::own::{self, group_1_bindings, Own, OwnError};
use crate::placed::{has_marker, placed};
use crate::text::{fnv1a64, fnv1a64_extend};
use crate::{colour, geometry};

/// The key's word of the template's own bits.
pub const WORD_TEMPLATE: usize = 0;
/// The key's word of the material shader's keywords.
pub const WORD_KEYWORDS: usize = 1;
/// The key's word of the frame's features.
pub const WORD_FEATURES: usize = 2;
/// The key's word of the shading models the variant shades.
pub const WORD_MODELS: usize = 3;

/// The module of the slots' context structs, which the composer gives any template that includes it.
pub const CONTEXTS_MODULE: &str = "composer/contexts";
/// The module of the shading models' constants, likewise.
pub const SHADING_MODELS_MODULE: &str = "composer/shading_models";
/// The define of a variant that shades more than one shading model.
pub const MANY_MODELS: &str = "MODELS_MANY";
/// The define of a variant whose key selects code for a slot, whatever the slot: a template includes
/// [`CONTEXTS_MODULE`] under it.
pub const SLOTS: &str = "SLOTS";
/// The define of a variant with code for a slot of the vertex context (`crate::context::VERTEX`).
pub const SLOTS_VERTEX: &str = "SLOTS_VERTEX";
/// The define of a variant with code for a slot of the surface context (`crate::context::SURFACE`), the value slots
/// among them.
pub const SLOTS_SURFACE: &str = "SLOTS_SURFACE";
/// The define of a variant with vertex code whose kind says what its vertex is ([`Hooks::places_vertex`]): the matrix
/// of the vertex the slots are shown is `kind_world()`, which the templates declare under it, not the bound
/// instance's. (Code that reads the matrix itself asks for it by this name: a graph's `mycoWorldMatrix`.)
pub const KIND_WORLD: &str = "KIND_WORLD";
/// The define of a variant with code for a lighting slot (the G-buffer's context).
pub const SLOTS_LIGHTING: &str = "SLOTS_LIGHTING";

/// The define a variant with code has for its template: `TEMPLATE_` and the template's name in capitals, a character
/// that is no letter or digit made `_` (`TEMPLATE_GEOMETRY`, `TEMPLATE_COLOUR`, `TEMPLATE_CASTER`,
/// `TEMPLATE_LOCAL_CASTER`).
pub fn template_define(name: &str) -> String {
    let mut out = String::from("TEMPLATE_");
    out.extend(name.chars().map(|c| {
        if c.is_ascii_alphanumeric() {
            c.to_ascii_uppercase()
        } else {
            '_'
        }
    }));
    out
}

/// The define of a variant that shades `model`.
pub const fn model_define(model: ShadingModel) -> &'static str {
    match model {
        ShadingModel::Default => "MODEL_DEFAULT",
        ShadingModel::Unlit => "MODEL_UNLIT",
        ShadingModel::Hair => "MODEL_HAIR",
        ShadingModel::Skin => "MODEL_SKIN",
        ShadingModel::Eye => "MODEL_EYE",
        ShadingModel::Subsurface => "MODEL_SUBSURFACE",
        ShadingModel::Sprite => "MODEL_SPRITE",
    }
}

/// The bit of `model` in a set of shading models ([`Code::models`], the key's [`WORD_MODELS`]).
pub const fn model_bit(model: ShadingModel) -> u8 {
    1 << model.id()
}

/// The modules a template includes beside a kind's chunks and the composer's generated ones.
#[derive(Clone, Copy, Debug)]
pub enum Library<'a> {
    /// Names and texts.
    Modules(&'a [(&'a str, &'a str)]),
    /// A definition's chunks (`crate::variant::ShaderDef::template`).
    Chunks(&'a Chunks),
}

/// A template: the text a pass's pipelines are variants of.
#[derive(Clone, Copy, Debug)]
pub struct Template<'a> {
    /// Its name: the line map's root.
    pub name: &'a str,
    pub source: &'a str,
    pub library: Library<'a>,
}

/// The geometry pass's template.
pub const GEOMETRY: Template<'static> = Template {
    name: geometry::MODULE,
    source: geometry::SOURCE,
    library: Library::Modules(&[]),
};
/// The colour pass's: the geometry template and the lighting's chunks as its library.
pub const COLOUR: Template<'static> = Template {
    name: colour::MODULE,
    source: colour::SOURCE,
    library: Library::Modules(&colour::LIBRARY),
};
/// The cascade pass's caster template.
pub const CASTER: Template<'static> = Template {
    name: "caster",
    source: include_str!("../../../shaders/caster.wgsl"),
    library: Library::Modules(&[]),
};
/// The local maps' caster template.
pub const LOCAL_CASTER: Template<'static> = Template {
    name: "local_caster",
    source: include_str!("../../../shaders/local_caster.wgsl"),
    library: Library::Modules(&[]),
};

/// One owner's code for one slot, and the shading models it is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Code<'a> {
    pub contribution: Contribution<'a>,
    /// The shading models it is for ([`model_bit`]s); 0: every model.
    pub models: u8,
    /// The values and textures its owner brings (`crate::own`), which its text reads as `plugin.<owner>` and
    /// `<owner>_<name>`: the same for all of an owner's code. [`Own::NONE`] when there are none, and for a shader
    /// whose own text declares its bindings (which no plugin with values can then share).
    pub own: Own<'a>,
}

impl<'a> Code<'a> {
    /// `contribution` for every shading model.
    pub const fn new(contribution: Contribution<'a>) -> Self {
        Code {
            contribution,
            models: 0,
            own: Own::NONE,
        }
    }

    /// `contribution` for the shading models `models` alone.
    pub const fn of(contribution: Contribution<'a>, models: u8) -> Self {
        Code {
            contribution,
            models,
            own: Own::NONE,
        }
    }

    /// The same code, of an owner that brings `own`.
    pub const fn bringing(self, own: Own<'a>) -> Self {
        Code { own, ..self }
    }
}

/// A material shader past the built-in nine: a shader graph's (task D6) or a shader asset's (task D22).
#[derive(Clone, Copy, Debug)]
pub struct Shader<'a> {
    /// What a key's `shader` holds for it: from [`FIRST_SHADER_ID`] on, and the same from session to session (derived
    /// from the asset, never a count of what was loaded), or a recorded key means another shader next time.
    pub id: u32,
    /// The asset's name: the label's material part.
    pub name: &'a str,
    /// The shading model its draws have when the key names none.
    pub model: ShadingModel,
    /// Its keywords: bit `i` of the key's [`WORD_KEYWORDS`] defines `keywords[i]`. Append-only for a shader's life.
    pub keywords: &'a [&'a str],
    /// Its code, slot by slot.
    pub code: &'a [Code<'a>],
}

/// The first id a registered [`Shader`] may have: the built-ins hold those below.
pub const FIRST_SHADER_ID: u32 = BUILTIN_SHADERS.len() as u32;

/// One owner's code and the feature that turns it on: a plugin's (task D5a), or a shading model's own (task D18′:
/// code of `models` with no feature).
#[derive(Clone, Copy, Debug)]
pub struct Plugin<'a> {
    /// The feature of [`Shaders::features`] a key must have for the code to be placed; `None`: every key.
    pub feature: Option<&'a str>,
    pub code: &'a [Code<'a>],
}

/// What a frame composes from beside the templates and the kinds: the registered material shaders, the frame's
/// features and the plugins' code, in the order the code is placed (the owners' order, ADR 0130 `after`).
#[derive(Clone, Copy, Debug)]
pub struct Shaders<'a> {
    pub shaders: &'a [Shader<'a>],
    /// The frame's features: bit `i` of the key's [`WORD_FEATURES`] defines `features[i]`. Append-only (the design's
    /// `features.json`), so a recorded key keeps its meaning.
    pub features: &'a [&'a str],
    pub plugins: &'a [Plugin<'a>],
}

/// What is asked of [`Shaders::compose`].
#[derive(Clone, Copy, Debug)]
pub struct Request<'a> {
    pub template: &'a Template<'a>,
    /// The defines of the template's own bits (the key's first word, as the pass names them).
    pub defines: &'a [Define<'a>],
    /// The chunks of the draw's kind.
    pub hooks: &'a Hooks,
    pub key: &'a ShaderKey,
}

/// Why a key has no module.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FrameError {
    /// The key names a shader that is neither built in nor registered.
    UnknownShader(u32),
    /// A bit of the key's keyword word past the shader's keywords.
    UnknownKeyword { shader: u32, bit: u32 },
    /// A bit of the key's feature word past the frame's features.
    UnknownFeature(u32),
    /// A bit of the key's model word that is no shading model's.
    UnknownModel(u32),
    /// A plugin's feature is not in the frame's features.
    UnnamedFeature(String),
    /// Code for a slot with contexts, in a template that holds none yet.
    NoContexts {
        owner: String,
        slot: String,
        template: String,
    },
    /// Code for a slot whose point the frame's templates do not have yet (`crate::placed`), in a template whose text
    /// holds no marker for it: `until` says who brings the point.
    NotPlaced {
        owner: String,
        slot: String,
        template: String,
        until: &'static str,
    },
    /// Code for some shading models only, outside a lighting slot, in a variant that shades several: there is no
    /// G-buffer to read the pixel's model from.
    ModelOutsideLighting { owner: String, slot: String },
    /// The values and textures of the owners the key selects cannot be declared together.
    Own(OwnError),
    Fill(FillError),
    Compose(ComposeError),
}

impl core::fmt::Display for FrameError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            FrameError::UnknownShader(id) => write!(f, "shader {id} is not registered"),
            FrameError::UnknownKeyword { shader, bit } => {
                write!(f, "shader {shader} has no keyword at bit {bit}")
            }
            FrameError::UnknownFeature(bit) => write!(f, "the frame has no feature at bit {bit}"),
            FrameError::UnknownModel(bit) => write!(f, "no shading model has id {bit}"),
            FrameError::UnnamedFeature(name) => {
                write!(f, "`{name}` is not one of the frame's features")
            }
            FrameError::NoContexts {
                owner,
                slot,
                template,
            } => write!(
                f,
                "{owner} in `{slot}`: the template `{template}` holds no context of the slots yet (it does not include `{CONTEXTS_MODULE}`)"
            ),
            FrameError::NotPlaced {
                owner,
                slot,
                template,
                until,
            } => write!(
                f,
                "{owner} in `{slot}`: the template `{template}` has no point for the slot yet ({until})"
            ),
            FrameError::ModelOutsideLighting { owner, slot } => write!(
                f,
                "{owner} in `{slot}`: code for some shading models only, in a variant that shades several, must be in a lighting slot"
            ),
            FrameError::Own(e) => write!(f, "{e}"),
            FrameError::Fill(e) => write!(f, "{e}"),
            FrameError::Compose(e) => write!(f, "{e}"),
        }
    }
}

/// A composed module.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Module {
    text: String,
    hash: u64,
    modules: Vec<String>,
    runs: Vec<LineRun>,
}

impl Module {
    /// The WGSL: every line ending in `\n`.
    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn into_text(self) -> String {
        self.text
    }

    /// FNV-1a 64 of [`Self::text`].
    pub fn hash(&self) -> u64 {
        self.hash
    }

    /// The modules that gave lines: the template first, what it included, then the contributions' sources.
    pub fn modules(&self) -> &[String] {
        &self.modules
    }

    /// Where output line `out_line` (1-based, as naga and Tint count) came from: the file and line an error names.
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

/// What a composition includes by name: the kind's chunks, the template's library, the composer's generated modules.
struct FrameIncludes<'a> {
    hooks: &'a Hooks,
    library: Library<'a>,
    contexts: String,
    models: String,
}

impl Includes for FrameIncludes<'_> {
    fn source(&self, name: &str) -> Option<&str> {
        if let Some(text) = self.hooks.source(name) {
            return Some(text);
        }
        let found = match self.library {
            Library::Modules(modules) => modules.source(name),
            Library::Chunks(chunks) => chunks.source(name),
        };
        match (found, name) {
            (Some(text), _) => Some(text),
            (None, CONTEXTS_MODULE) => Some(&self.contexts),
            (None, SHADING_MODELS_MODULE) => Some(&self.models),
            _ => None,
        }
    }
}

/// The module the owners' declarations are of, in the line map.
const OWN_MODULE: &str = "composer/own";

impl Shaders<'static> {
    /// Nothing registered: the built-in shaders alone, no feature, no plugin.
    pub const BUILTIN: Shaders<'static> = Shaders {
        shaders: &[],
        features: &[],
        plugins: &[],
    };
}

impl<'a> Shaders<'a> {
    /// The registered shader a key's `shader` names; `None` for a built-in or an unknown one.
    pub fn shader(&self, id: u32) -> Option<&Shader<'a>> {
        self.shaders.iter().find(|shader| shader.id == id)
    }

    /// The shading models `key` shades, as a set of [`model_bit`]s: its model word, or its shader's own model.
    pub fn models(&self, key: &ShaderKey) -> Result<u8, FrameError> {
        let word = key.features[WORD_MODELS];
        if word != 0 {
            let most = (1u64 << SHADING_MODELS.len()) - 1;
            if word & !most != 0 {
                return Err(FrameError::UnknownModel((word & !most).trailing_zeros()));
            }
            return Ok(word as u8);
        }
        let model = match BUILTIN_SHADERS.get(key.shader as usize) {
            Some(&(_, model)) => model,
            None => {
                self.shader(key.shader)
                    .ok_or(FrameError::UnknownShader(key.shader))?
                    .model
            }
        };
        Ok(model_bit(model))
    }

    /// Calls `each` with the code `key` selects, in placing order (the module's notes), each with the models its call
    /// is guarded by (0: no guard). Allocates nothing.
    fn selected(
        &self,
        key: &ShaderKey,
        mut each: impl FnMut(&Code<'a>, u8) -> Result<(), FrameError>,
    ) -> Result<(), FrameError> {
        let models = self.models(key)?;
        let many = models.count_ones() > 1;
        let mut place = |code: &Code<'a>| -> Result<(), FrameError> {
            if code.models == 0 {
                return each(code, 0);
            }
            let shared = code.models & models;
            if shared == 0 {
                return Ok(());
            }
            each(code, if many { shared } else { 0 })
        };
        if let Some(shader) = self.shader(key.shader) {
            for code in shader.code {
                place(code)?;
            }
        }
        for plugin in self.plugins {
            let on = match plugin.feature {
                None => true,
                Some(name) => {
                    let bit = self
                        .features
                        .iter()
                        .position(|feature| *feature == name)
                        .ok_or_else(|| FrameError::UnnamedFeature(String::from(name)))?;
                    bit < 64 && key.features[WORD_FEATURES] & (1 << bit) != 0
                }
            };
            if on {
                for code in plugin.code {
                    place(code)?;
                }
            }
        }
        Ok(())
    }

    /// What of `key` past its first word chooses a module's text, as one number: 0 for the default key with no code
    /// selected (so a pass's module key is its template's bits alone), else FNV-1a 64 over the shader's id, the words
    /// and the selected code. Two keys of one template, one first word and one kind share a module exactly when this
    /// is the same. Allocates nothing. 0 too for a key [`Self::compose`] refuses.
    pub fn identity(&self, key: &ShaderKey) -> u64 {
        let mut hash = fnv1a64(&key.shader.to_le_bytes());
        for word in &key.features[WORD_KEYWORDS..] {
            hash = fnv1a64_extend(hash, &word.to_le_bytes());
        }
        let mut any = false;
        let selected = self.selected(key, |code, guard| {
            any = true;
            let c = &code.contribution;
            for part in [c.owner, c.slot, c.wgsl] {
                hash = fnv1a64_extend(hash, part.as_bytes());
                hash = fnv1a64_extend(hash, &[0]);
            }
            hash = fnv1a64_extend(hash, &[guard]);
            hash = fnv1a64_extend(hash, &c.layer.to_le_bytes());
            if !code.own.is_empty() {
                let own = &code.own;
                hash = fnv1a64_extend(hash, &own.offset.to_le_bytes());
                let fields = own.fields.iter().map(|field| (field.name, field.ty as u32));
                let textures = own.textures.iter().map(|texture| (texture.name, texture.slot));
                for (name, number) in fields.chain(textures) {
                    hash = fnv1a64_extend(hash, name.as_bytes());
                    hash = fnv1a64_extend(hash, &[0]);
                    hash = fnv1a64_extend(hash, &number.to_le_bytes());
                }
            }
            Ok(())
        });
        let plain = key.shader == 0 && key.features[WORD_KEYWORDS..] == [0; 3] && !any;
        if plain || selected.is_err() {
            0
        } else {
            hash.max(1)
        }
    }

    /// The bindings of group 1 that a key's code brings beside the template's own, as
    /// [`GeometryVariant::material_bindings`](crate::geometry::GeometryVariant::material_bindings) gives those: bit
    /// `b` for binding `b`. The code is what `key` selects (its owners' values and textures, and what a contribution
    /// declares itself) and the chunks of `hooks` the scene templates place. A declaration inside a conditional
    /// counts: a layout may state a binding its module does not have. 0 for a key [`Self::compose`] refuses.
    /// Allocates nothing.
    pub fn own_bindings(&self, key: &ShaderKey, hooks: &Hooks) -> u32 {
        let of_text = |text: &str| {
            group_1_bindings(text)
                .filter(|&binding| binding < u32::BITS)
                .fold(0u32, |set, binding| set | 1 << binding)
        };
        let mut set = 0;
        let selected = self.selected(key, |code, _| {
            if !code.own.fields.is_empty() {
                set |= 1 << bind::MATERIAL_VALUES;
            }
            for texture in code.own.textures {
                set |= 1 << bind::own_texture(texture.slot) | 1 << bind::own_sampler(texture.slot);
            }
            set |= of_text(code.contribution.wgsl);
            Ok(())
        });
        if selected.is_err() {
            return 0;
        }
        for hook in Hook::ALL {
            if hook != Hook::CasterVertex {
                set |= hooks.get(hook).map_or(0, of_text);
            }
        }
        set
    }

    /// The defines of `key`'s words past the first: its keywords, its features, its shading models.
    fn defines(&self, key: &ShaderKey) -> Result<Vec<Define<'a>>, FrameError> {
        let mut out = Vec::new();
        let keywords: &[&'a str] = match self.shader(key.shader) {
            Some(shader) => shader.keywords,
            None if (key.shader as usize) < BUILTIN_SHADERS.len() => &[],
            None => return Err(FrameError::UnknownShader(key.shader)),
        };
        let word = key.features[WORD_KEYWORDS];
        for bit in 0..64u32 {
            if word & (1 << bit) != 0 {
                let name = keywords
                    .get(bit as usize)
                    .ok_or(FrameError::UnknownKeyword {
                        shader: key.shader,
                        bit,
                    })?;
                out.push(Define::on(name));
            }
        }
        let word = key.features[WORD_FEATURES];
        for bit in 0..64u32 {
            if word & (1 << bit) != 0 {
                let name = self
                    .features
                    .get(bit as usize)
                    .ok_or(FrameError::UnknownFeature(bit))?;
                out.push(Define::on(name));
            }
        }
        let models = self.models(key)?;
        for model in SHADING_MODELS {
            if models & model_bit(model) != 0 {
                out.push(Define::on(model_define(model)));
            }
        }
        if models.count_ones() > 1 {
            out.push(Define::on(MANY_MODELS));
        }
        Ok(out)
    }

    /// Whether `key` has code for a lighting slot ([`SLOTS_LIGHTING`]): its surfaces have lobes of their own, which
    /// whatever lights a pixel apart from its shader does not know. False for a key [`Self::compose`] refuses. Allocates
    /// nothing.
    pub fn shapes_light(&self, key: &ShaderKey) -> bool {
        let mut any = false;
        let selected = self.selected(key, |code, _| {
            any |= rule(code.contribution.slot).is_some_and(|rule| rule.contexts.iter().any(|ctx| ctx.name == GBUFFER.name));
            Ok(())
        });
        selected.is_ok() && any
    }

    /// Composes the module of `request` (the module's notes).
    pub fn compose(&self, request: &Request<'_>) -> Result<Module, FrameError> {
        let key = request.key;
        let own = self.defines(key)?;
        let template = request.template;
        // the code the key selects
        let mut codes: Vec<(Code<'a>, u8)> = Vec::new();
        self.selected(key, |code, guard| {
            codes.push((*code, guard));
            Ok(())
        })?;
        // vertex code of a kind that says what its vertex is: the matrix it is shown is the kind's
        let kind_world = request.hooks.places_vertex()
            && codes.iter().any(|(code, _)| in_vertex(code.contribution.slot));
        // the defines of a variant with code: which contexts its slots take, and the template's own
        let has = |context: &str| {
            codes.iter().any(|(code, _)| {
                rule(code.contribution.slot)
                    .is_some_and(|r| r.contexts.iter().any(|ctx| ctx.name == context))
            })
        };
        let of_template = template_define(template.name);
        let mut slots = [Define::on(""); 8];
        let mut slot_count = 0;
        if !codes.is_empty() {
            // the own varyings (R119): declared where the code names them
            let own = codes
                .iter()
                .any(|(code, _)| uses_own_varyings(code.contribution.wgsl));
            for (name, on) in [
                (SLOTS, true),
                (SLOTS_VERTEX, has(VERTEX.name)),
                (SLOTS_SURFACE, has(SURFACE.name)),
                (SLOTS_LIGHTING, has(GBUFFER.name)),
                (OWN_VARYINGS, own),
                (KIND_WORLD, kind_world),
                // (the kind's chunk defines it for the template; a slot's text is resolved apart from it)
                (OWN_TANGENT, request.hooks.own_tangent()),
                (of_template.as_str(), true),
            ] {
                if on {
                    slots[slot_count] = Define::on(name);
                    slot_count += 1;
                }
            }
        }
        let mut kind = [Define::on(""); 6];
        let kind_count = request.hooks.defines(&mut kind);
        let mut defines: Vec<Define<'_>> =
            Vec::with_capacity(request.defines.len() + kind_count + own.len() + slot_count);
        defines.extend_from_slice(request.defines);
        defines.extend_from_slice(&kind[..kind_count]);
        defines.extend_from_slice(&own);
        defines.extend_from_slice(&slots[..slot_count]);
        // the generated modules are written only for a template that may name them
        let names = |text: &str| text.contains("composer/");
        let generated = names(template.source)
            || matches!(template.library, Library::Modules(modules) if modules.iter().any(|m| names(m.1)));
        let includes = FrameIncludes {
            hooks: request.hooks,
            library: template.library,
            contexts: if generated {
                contexts_wgsl()
            } else {
                String::new()
            },
            models: if generated {
                shading_models_wgsl()
            } else {
                String::new()
            },
        };
        let composed = compose(template.name, template.source, &defines, &includes)
            .map_err(FrameError::Compose)?;

        // each selected text resolved with the variant's defines
        if codes.is_empty() {
            return Ok(module_of(composed));
        }
        let has_contexts = composed.modules().iter().any(|m| m == CONTEXTS_MODULE);
        // whether any text of the template, in any variant, holds the slot's marker
        let marked = |slot: &str| {
            has_marker(template.source, slot)
                || has_marker(composed.text(), slot)
                || matches!(template.library, Library::Modules(modules) if modules.iter().any(|m| has_marker(m.1, slot)))
        };
        let mut texts: Vec<Option<String>> = Vec::with_capacity(codes.len());
        let mut guards: Vec<Option<String>> = Vec::with_capacity(codes.len());
        for (code, guard) in &codes {
            let c = &code.contribution;
            let slot_rule = rule(c.slot).ok_or_else(|| {
                FrameError::Fill(FillError::UnknownSlot {
                    owner: String::from(c.owner),
                    slot: String::from(c.slot),
                })
            })?;
            if let Some(until) = placed(c.slot).map(|p| p.until).filter(|u| !u.is_empty()) {
                if !marked(c.slot) {
                    return Err(FrameError::NotPlaced {
                        owner: String::from(c.owner),
                        slot: String::from(c.slot),
                        template: String::from(template.name),
                        until,
                    });
                }
            }
            if slot_rule.kind != SlotKind::Definitions && !has_contexts {
                return Err(FrameError::NoContexts {
                    owner: String::from(c.owner),
                    slot: String::from(c.slot),
                    template: String::from(template.name),
                });
            }
            texts.push(resolved(c, &defines)?);
            guards.push(if *guard == 0 {
                None
            } else if slot_rule.kind == SlotKind::Definitions {
                // module-scope text has no call to guard: it is there for whichever model calls it
                None
            } else if slot_rule.contexts.iter().any(|ctx| ctx.name == GBUFFER.name) {
                Some(guard_of(*guard))
            } else {
                return Err(FrameError::ModelOutsideLighting {
                    owner: String::from(c.owner),
                    slot: String::from(c.slot),
                });
            });
        }
        let contributions: Vec<Contribution<'_>> = codes
            .iter()
            .zip(&texts)
            .map(|((code, _), text)| Contribution {
                wgsl: text.as_deref().unwrap_or(code.contribution.wgsl),
                ..code.contribution
            })
            .collect();
        check_contributions(&contributions).map_err(FrameError::Fill)?;
        let guard_refs: Vec<Option<&str>> = guards.iter().map(|g| g.as_deref()).collect();
        let mut lines = fill_guarded(&composed, &contributions, &guard_refs);
        // what the owners bring, each once
        let mut owners: Vec<(&str, Own<'_>)> = Vec::new();
        for (code, _) in &codes {
            let owner = code.contribution.owner;
            if !code.own.is_empty() && !owners.contains(&(owner, code.own)) {
                owners.push((owner, code.own));
            }
        }
        let declared = own::declare(&owners, &contributions).map_err(FrameError::Own)?;
        if !declared.is_empty() {
            let module = lines.module(OWN_MODULE);
            for (at, line) in declared.lines().enumerate() {
                lines.emit(module, at as u32 + 1, line);
            }
        }
        Ok(Module {
            hash: fnv1a64(lines.text.as_bytes()),
            text: lines.text,
            modules: lines.modules,
            runs: lines.runs,
        })
    }
}

fn module_of(composed: Composed) -> Module {
    Module {
        hash: composed.hash(),
        modules: composed.modules().to_vec(),
        runs: composed.line_runs().to_vec(),
        text: composed.into_text(),
    }
}

/// The condition a call for the models `models` runs under, in a variant that shades several.
fn guard_of(models: u8) -> String {
    let mut out = String::new();
    for model in SHADING_MODELS {
        if models & model_bit(model) != 0 {
            if !out.is_empty() {
                out.push_str(" || ");
            }
            let _ = write!(
                out,
                "{}.shading_model == {}",
                GBUFFER.var,
                model.constant()
            );
        }
    }
    out
}

/// `contribution`'s text with its conditionals resolved for `defines`: each line a conditional cuts, and each
/// directive line, left as an empty line (the line numbers hold). `None` when it has no directive.
fn resolved(
    contribution: &Contribution<'_>,
    defines: &[Define<'_>],
) -> Result<Option<String>, FrameError> {
    let text = contribution.wgsl;
    if !text
        .lines()
        .any(|line| line.trim_start_matches([' ', '\t']).starts_with('#'))
    {
        return Ok(None);
    }
    let composed =
        compose(contribution.source, text, defines, &NoIncludes).map_err(FrameError::Compose)?;
    let mut kept = composed.text().lines();
    let mut out = String::with_capacity(text.len());
    let mut line_number = 1u32;
    for run in composed.line_runs() {
        while line_number < run.src_first {
            out.push('\n');
            line_number += 1;
        }
        for _ in 0..run.count {
            out.push_str(kept.next().unwrap_or(""));
            out.push('\n');
            line_number += 1;
        }
    }
    for _ in line_number..=text.lines().count() as u32 {
        out.push('\n');
    }
    Ok(Some(out))
}
