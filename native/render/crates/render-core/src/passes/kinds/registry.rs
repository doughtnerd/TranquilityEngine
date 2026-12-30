//! The registry (CM3, seam S0h): the kind that holds what the frame's materials bring beyond the built-in surface.
//! It draws nothing and declares no pass; it is the first kind of [`super::BuiltIn`], so it is the one that answers
//! for the frame's registered shaders ([`Kind::shaders`]).
//!
//! - **The host's buffers, given for the frame** ([`Registry::give`], [`Kind::host_buffers`]): a material's own
//!   block (`Material.values`, layout revision 12) is in a host buffer (`buffer_alloc`), which lives beside the
//!   device, outside the core. The boundary hands the live ones in before each frame, as it resolves a host pass's
//!   (`graph::spec::host`), and the passes that bind a material look a handle up here.
//! - **A material's own bindings** ([`own`]): what group 1 holds beyond a pass's own entries, the same binding
//!   numbers in all four record-drawing passes (`render_shader::geometry::bind`): the material's block at 9, its
//!   textures 4 to 11 at 10, 12, … 24, each with its sampler after it.
//! - **Refusals** ([`Refusals`], [`Kind::refuse`]): what was refused of a material or a registration, counted, the
//!   last one's words kept for the host to read.
//!
//! Nothing here allocates in a frame: the given buffers are a fixed list and a refusal's words a fixed block.

use alloc::boxed::Box;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::{self, Write};

use render_abi::tables::Material;
use render_shader::context::{ShadingModel, SHADING_MODELS};
use render_shader::fill::Contribution;
use render_shader::frame::{
    Code, FrameError, Plugin, Request, Shader, Shaders, CASTER, COLOUR, FIRST_SHADER_ID, GEOMETRY,
    LOCAL_CASTER, WORD_FEATURES, WORD_KEYWORDS,
};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::own::{self as own_values, Field, Own, OwnTexture, VALUE_TYPES};
use render_shader::{placed, Define};
use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutEntry, BindingResource, BindingType, Device,
    SamplerBinding, TextureSampleType, TextureViewDimension,
};
use render_shader::geometry::bind;

use super::Kind;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::spec::Given;
use crate::passes::CoreFrame;
use crate::FrameContext;

/// The host buffers given for one frame, at most (the boundary's `HOST_BUFFERS`).
pub const HOST_BUFFERS_MOST: usize = 64;

/// One host buffer, as the boundary gives it for a frame: its handle and the device's buffer of it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HostBuffer {
    pub handle: u32,
    pub given: Given,
}

/// The bytes a refusal's words are kept in; longer words are cut.
const WORDS_MOST: usize = 240;

/// What was refused: how many times, and the last one in words (which name what was refused and why).
#[derive(Clone, Copy, Debug)]
pub struct Refusals {
    count: u32,
    words: [u8; WORDS_MOST],
    len: usize,
}

impl Default for Refusals {
    fn default() -> Self {
        Refusals {
            count: 0,
            words: [0; WORDS_MOST],
            len: 0,
        }
    }
}

impl Refusals {
    /// Counts `count` refusals more, the last of them `what`.
    pub fn note(&mut self, count: u32, what: fmt::Arguments<'_>) {
        self.count = self.count.saturating_add(count);
        self.len = 0;
        // a block that is full cuts the words: that is no error
        let _ = self.write_fmt(what);
    }

    /// How many refusals so far.
    pub fn count(&self) -> u32 {
        self.count
    }

    /// The last refusal's words (UTF-8; empty before the first).
    pub fn last(&self) -> &str {
        // cut at a byte, so perhaps inside a character: the valid part
        match core::str::from_utf8(&self.words[..self.len]) {
            Ok(text) => text,
            Err(error) => core::str::from_utf8(&self.words[..error.valid_up_to()]).unwrap_or(""),
        }
    }
}

impl Write for Refusals {
    fn write_str(&mut self, text: &str) -> fmt::Result {
        let room = WORDS_MOST - self.len;
        let take = text.len().min(room);
        self.words[self.len..self.len + take].copy_from_slice(&text.as_bytes()[..take]);
        self.len += take;
        Ok(())
    }
}

/// The record a shader or a plugin is registered from ([`Registry::register`]): little-endian `u32` words, then the
/// text its offsets name (bytes from the record's start, UTF-8), in the manner of the host passes' record
/// (`render_abi::tables::pass_record`). A header of [`HEADER_WORDS`](record::HEADER_WORDS), then
/// [`KEYWORD_WORDS`](record::KEYWORD_WORDS) a keyword, then [`ENTRY_WORDS`](record::ENTRY_WORDS) a code entry, then
/// [`FIELD_WORDS`](record::FIELD_WORDS) a value and [`TEXTURE_WORDS`](record::TEXTURE_WORDS) a texture of the
/// owner's own.
///
/// **It is the boundary's, not the layout's** (no layout revision): its first word is its own version, a record of
/// another version is refused by name, and the host's writer (`src/engine/render/core/frame/shaderRegistry.ts`)
/// holds the same numbers, checked by registering through the built module.
pub mod record {
    /// The record's version: its word 0. 2 (task D5a): the header is 16 words, and an owner's values and textures
    /// follow the code entries.
    pub const VERSION: u32 = 2;
    /// What the record registers ([`word::KIND`]).
    pub const KIND_SHADER: u32 = 0;
    pub const KIND_PLUGIN: u32 = 1;
    /// Words of the header.
    pub const HEADER_WORDS: u32 = 16;
    /// Words of each keyword after the header: its name's offset and length.
    pub const KEYWORD_WORDS: u32 = 2;
    /// Words of each code entry after the keywords.
    pub const ENTRY_WORDS: u32 = 12;
    /// Words of each value after the code entries: its name's offset and length, its type
    /// (`render_shader::own::VALUE_TYPES`' index), one reserved.
    pub const FIELD_WORDS: u32 = 4;
    /// Words of each texture after the values: its name's offset and length, its slot of the material's own (4 to
    /// 11), one reserved.
    pub const TEXTURE_WORDS: u32 = 4;
    /// The most keywords a shader has (the key's keyword word), code entries a record has, and bytes a record is.
    pub const KEYWORDS_MOST: u32 = 64;
    pub const ENTRIES_MOST: u32 = 64;
    pub const BYTES_MOST: u32 = 1 << 20;
    /// The most values an owner has (the block's 1,024 bytes of `f32`), and textures (a material's own slots).
    pub const FIELDS_MOST: u32 = 256;
    pub const TEXTURES_MOST: u32 = 8;

    /// The header's words.
    pub mod word {
        pub const VERSION: u32 = 0;
        pub const KIND: u32 = 1;
        /// A shader's id (`render_shader::frame::FIRST_SHADER_ID` on; the same from session to session). 0 for a
        /// plugin.
        pub const ID: u32 = 2;
        /// A shader's shading model (`render_abi`'s `shading_model`): its draws' when the material names none. 0
        /// for a plugin.
        pub const MODEL: u32 = 3;
        /// A shader's name (its asset's: the label's material part); a plugin's feature (length 0: none, its code
        /// is for every key).
        pub const NAME: u32 = 4;
        pub const NAME_LEN: u32 = 5;
        /// The owner of the record's code: a letter, then letters, digits, `_` and `-`.
        pub const OWNER: u32 = 6;
        pub const OWNER_LEN: u32 = 7;
        pub const KEYWORDS: u32 = 8;
        pub const ENTRIES: u32 = 9;
        /// Where the owner's values are in the material's block: the byte offset (a multiple of 16), and the bytes
        /// its values take, which must be what `render_shader::own::layout` gives them. 0 and 0: none.
        pub const VALUES: u32 = 10;
        pub const VALUES_BYTES: u32 = 11;
        /// How many values and textures of its own follow the code entries. 14 and 15 are reserved.
        pub const FIELDS: u32 = 12;
        pub const TEXTURES: u32 = 13;
    }

    /// A value's words.
    pub mod field_word {
        pub const NAME: u32 = 0;
        pub const NAME_LEN: u32 = 1;
        pub const TYPE: u32 = 2;
    }

    /// A texture's words.
    pub mod texture_word {
        pub const NAME: u32 = 0;
        pub const NAME_LEN: u32 = 1;
        pub const SLOT: u32 = 2;
    }

    /// A code entry's words.
    pub mod entry_word {
        /// The slot's name (the engine's slot contract).
        pub const SLOT: u32 = 0;
        pub const SLOT_LEN: u32 = 1;
        /// The shading models the code is for (bit `m`: model `m`); 0: every model.
        pub const MODELS: u32 = 2;
        /// Its place among the slot's contributions: lower first.
        pub const LAYER: u32 = 3;
        /// The WGSL.
        pub const TEXT: u32 = 4;
        pub const TEXT_LEN: u32 = 5;
        /// The context fields it reads, separated by commas (required in a lighting slot).
        pub const READS: u32 = 6;
        pub const READS_LEN: u32 = 7;
        /// Where the text comes from, for the line map: a file or asset name (length 0: the owner's), and the line
        /// its first line is on (1-based; 0: 1).
        pub const SOURCE: u32 = 8;
        pub const SOURCE_LEN: u32 = 9;
        pub const LINE: u32 = 10;
    }
}

/// The shaders, the plugins and the features the registry holds at most. A feature is a bit of the key's feature
/// word.
pub const SHADERS_MOST: usize = 256;
pub const PLUGINS_MOST: usize = 64;
pub const FEATURES_MOST: usize = 64;

/// One registration's own memory: its record's bytes and the lists its views point into. Boxed, so nothing a view
/// names moves when the registry's lists grow; a registration is never removed.
#[derive(Debug)]
struct Owned {
    bytes: Box<[u8]>,
    /// A shader's keywords.
    keywords: Box<[&'static str]>,
    /// Each entry's `reads`: held for the code's views of them, read through those.
    #[allow(dead_code)]
    reads: Box<[Box<[&'static str]>]>,
    /// The values and textures the owner brings: held for the code's views of them, as `reads` is.
    #[allow(dead_code)]
    fields: Box<[Field<'static>]>,
    #[allow(dead_code)]
    textures: Box<[OwnTexture<'static>]>,
    code: Box<[Code<'static>]>,
}

/// The registry. See the module's notes.
#[derive(Debug)]
pub struct Registry {
    given: [HostBuffer; HOST_BUFFERS_MOST],
    given_count: usize,
    refusals: Refusals,
    /// The registered shaders, plugins and features, as the composer reads them ([`Kind::shaders`]). The `'static`
    /// in their types is the registry's life: each names text of an entry of `owned` or `feature_names`, which are
    /// never removed and whose boxes never move, and nothing hands a view out for longer than a borrow of `self`
    /// ([`Kind::shaders`] shortens them to it).
    shaders: Vec<Shader<'static>>,
    plugins: Vec<Plugin<'static>>,
    features: Vec<&'static str>,
    /// What the views above name: the shaders' and then the plugins' registrations in the order they came, and the
    /// features' names.
    owned: Vec<Owned>,
    feature_names: Vec<Box<str>>,
}

impl Default for Registry {
    fn default() -> Self {
        Registry {
            given: [HostBuffer::default(); HOST_BUFFERS_MOST],
            given_count: 0,
            refusals: Refusals::default(),
            shaders: Vec::new(),
            plugins: Vec::new(),
            features: Vec::new(),
            owned: Vec::new(),
            feature_names: Vec::new(),
        }
    }
}

/// `text` for as long as the registry that owns it lives.
///
/// # Safety
/// `text` is in a box the registry keeps and never drops or moves before it is dropped itself, and the reference
/// is handed out only behind a borrow of the registry ([`Registry`]'s notes).
unsafe fn kept(text: &str) -> &'static str {
    // SAFETY: the caller's.
    unsafe { &*(text as *const str) }
}

fn word_at(record: &[u8], at: u32) -> Option<u32> {
    let at = at as usize * 4;
    let bytes = record.get(at..at + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn text_at(record: &[u8], offset: u32, len: u32) -> Option<&str> {
    let end = offset.checked_add(len)?;
    core::str::from_utf8(record.get(offset as usize..end as usize)?).ok()
}

/// The names a keyword and a feature may have: a define's (a letter or `_`, then letters, digits and `_`).
fn is_define(name: &str) -> bool {
    let mut bytes = name.bytes();
    matches!(bytes.next(), Some(first) if first.is_ascii_alphabetic() || first == b'_')
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// The scene variants and the casters' names a registration is composed into before it is kept: none of the bits
/// and what the slots' conditionals read. In each caster every name its passes define for a draw is on in one set and
/// off in another (`shadows/caster.rs`' `defines`, `local_shadows/key.rs`'): solid with no name, a cutout with no
/// attribute, a cutout with all of them, a solid caster whose vertex code reads the attributes.
const TRIAL_VARIANTS: [u16; 3] = [
    0,
    GeometryVariant::ALL_BITS,
    GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::CUTOUT | GeometryVariant::BASE_COLOUR_MAP,
];
const TRIAL_CASTERS: [&[&str]; 4] = [
    &[],
    &["NORMAL", "CUTOUT", "FADE", "FRAGMENT"],
    &["NORMAL", "CUTOUT", "CLAMP", "FADE", "TURN", "HASHED", "FRAGMENT", "ATTRIBUTES", "UV", "TANGENT", "UV2"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT", "UV2"],
];
const TRIAL_LOCAL_CASTERS: [&[&str]; 4] = [
    &[],
    &["NORMAL", "CUTOUT", "POINT", "FRAGMENT"],
    &["NORMAL", "CUTOUT", "FADE", "TURN", "HASHED", "FRAGMENT", "ATTRIBUTES", "UV", "TANGENT", "UV2", "POINT", "OVER"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT", "UV2"],
];
/// The most names of a set above.
const TRIAL_NAMES: usize = 12;

impl Registry {
    /// Registers the shader or the plugin of `record` ([`record`]), which must be of `kind`
    /// ([`record::KIND_SHADER`], [`record::KIND_PLUGIN`]). True when it is registered: kept for the registry's life,
    /// across devices. A record registered before (the same shader id, or the same plugin owner, with the same
    /// bytes) is registered already: true, and nothing changes.
    ///
    /// **Refused, with the name, counted** ([`Self::refusals`]; false): a record that is not one (its version, its
    /// kind, a word or a text outside it, a name that is none); a shader id of a built-in's; an id or an owner
    /// registered with other code (an id names one shader for the registry's life: a changed shader takes another
    /// id, since the pipelines made for a key keep the module they were made with); a full table; more features
    /// than the key's word has bits; a slot the contract does not have; a slot no template has a point for yet
    /// (a lighting slot until CM4, a layer's until its task); and code that does not compose into the frame's four
    /// templates (a context field a slot does not have, an owner twice in a slot, model code outside a lighting
    /// slot); and values or textures of its own with no place in a material (`render_shader::own::check`). Whether
    /// two owners' places meet is asked when a key selects both: such a key has no pipeline. Whether the WGSL
    /// compiles is the device's to say, when a pipeline of it is made: a key whose module the device refuses has no
    /// pipeline and is counted with the failed.
    pub fn register(&mut self, kind: u32, record: &[u8]) -> bool {
        match self.registered(kind, record) {
            Ok(()) => true,
            Err(what) => {
                self.refusals.note(1, format_args!("{what}"));
                false
            }
        }
    }

    fn registered(&mut self, kind: u32, bytes: &[u8]) -> Result<(), String> {
        use record::{entry_word, field_word, texture_word, word};
        let what = if kind == record::KIND_SHADER { "shader" } else { "plugin" };
        let short = || format!("a {what}'s record is cut short or names text outside itself");
        if bytes.len() > record::BYTES_MOST as usize {
            return Err(format!("a {what}'s record is {} bytes (at most {})", bytes.len(), record::BYTES_MOST));
        }
        let header = |at| word_at(bytes, at).ok_or_else(short);
        let version = header(word::VERSION)?;
        if version != record::VERSION {
            return Err(format!(
                "a {what}'s record is of version {version}: this core reads version {}",
                record::VERSION
            ));
        }
        if header(word::KIND)? != kind {
            return Err(format!("a record of kind {} was given as a {what}", header(word::KIND)?));
        }
        let id = header(word::ID)?;
        let name = text_at(bytes, header(word::NAME)?, header(word::NAME_LEN)?).ok_or_else(short)?;
        let owner = text_at(bytes, header(word::OWNER)?, header(word::OWNER_LEN)?).ok_or_else(short)?;
        let keyword_count = header(word::KEYWORDS)?;
        let entry_count = header(word::ENTRIES)?;
        let named = if kind == record::KIND_SHADER {
            format!("shader {id} `{name}`")
        } else {
            format!("plugin `{owner}`")
        };
        if keyword_count > record::KEYWORDS_MOST || entry_count > record::ENTRIES_MOST {
            return Err(format!(
                "{named} has {keyword_count} keywords and {entry_count} code entries (at most {} and {})",
                record::KEYWORDS_MOST,
                record::ENTRIES_MOST
            ));
        }
        let field_count = header(word::FIELDS)?;
        let texture_count = header(word::TEXTURES)?;
        if field_count > record::FIELDS_MOST || texture_count > record::TEXTURES_MOST {
            return Err(format!(
                "{named} has {field_count} values and {texture_count} textures of its own (at most {} and {})",
                record::FIELDS_MOST,
                record::TEXTURES_MOST
            ));
        }
        let model = match ShadingModel::from_id(header(word::MODEL)?) {
            Some(model) => model,
            None => return Err(format!("{named} names shading model {}, which is none", header(word::MODEL)?)),
        };

        // registered already: the same bytes are the same registration; other bytes are refused
        let before = if kind == record::KIND_SHADER {
            if id < FIRST_SHADER_ID {
                return Err(format!(
                    "{named} has a built-in shader's id (a registered shader's is {FIRST_SHADER_ID} or more)"
                ));
            }
            self.shaders.iter().any(|shader| shader.id == id)
        } else {
            if keyword_count != 0 {
                return Err(format!("{named} has keywords: a plugin has a feature, a shader keywords"));
            }
            self.plugins
                .iter()
                .any(|plugin| plugin.code.first().is_some_and(|code| code.contribution.owner == owner))
        };
        if before {
            return if self.owned.iter().any(|owned| *owned.bytes == *bytes) {
                Ok(())
            } else {
                Err(format!(
                    "{named} is registered with other code: a changed {what} is registered under another {}",
                    if kind == record::KIND_SHADER { "id" } else { "owner" }
                ))
            };
        }
        if kind == record::KIND_SHADER && self.shaders.len() >= SHADERS_MOST {
            return Err(format!("{named} is not registered: {SHADERS_MOST} shaders are, the most"));
        }
        if kind == record::KIND_PLUGIN && self.plugins.len() >= PLUGINS_MOST {
            return Err(format!("{named} is not registered: {PLUGINS_MOST} plugins are, the most"));
        }
        if kind == record::KIND_PLUGIN && entry_count == 0 {
            return Err(format!("{named} has no code"));
        }
        if kind == record::KIND_PLUGIN && !name.is_empty() {
            if !is_define(name) {
                return Err(format!("{named}'s feature `{name}` is no name a shader can test"));
            }
            if !self.features.contains(&name) && self.features.len() >= FEATURES_MOST {
                return Err(format!(
                    "{named}'s feature `{name}` is not registered: {FEATURES_MOST} features are, the most"
                ));
            }
        }

        // the registration's own memory, and the views into it
        let held: Box<[u8]> = Box::from(bytes);
        let bytes: &[u8] = &held;
        // SAFETY (each `kept` below): the text is in `held`, which the registry keeps in `owned` (or, refused, drops
        // with every view of it, at the end of this call).
        let name = unsafe { kept(text_at(bytes, header(word::NAME)?, header(word::NAME_LEN)?).ok_or_else(short)?) };
        let owner = unsafe { kept(text_at(bytes, header(word::OWNER)?, header(word::OWNER_LEN)?).ok_or_else(short)?) };
        let mut keywords = Vec::with_capacity(keyword_count as usize);
        for at in 0..keyword_count {
            let base = record::HEADER_WORDS + at * record::KEYWORD_WORDS;
            let keyword = text_at(bytes, header(base)?, header(base + 1)?).ok_or_else(short)?;
            if !is_define(keyword) {
                return Err(format!("{named}'s keyword `{keyword}` is no name a shader can test"));
            }
            keywords.push(unsafe { kept(keyword) });
        }
        let mut reads: Vec<Box<[&'static str]>> = Vec::with_capacity(entry_count as usize);
        let mut code = Vec::with_capacity(entry_count as usize);
        for at in 0..entry_count {
            let base = record::HEADER_WORDS + keyword_count * record::KEYWORD_WORDS + at * record::ENTRY_WORDS;
            let entry = |word| header(base + word);
            let of = |offset, len| -> Result<&'static str, String> {
                // SAFETY: as above.
                Ok(unsafe { kept(text_at(bytes, entry(offset)?, entry(len)?).ok_or_else(short)?) })
            };
            let slot = of(entry_word::SLOT, entry_word::SLOT_LEN)?;
            let wgsl = of(entry_word::TEXT, entry_word::TEXT_LEN)?;
            let source = of(entry_word::SOURCE, entry_word::SOURCE_LEN)?;
            let models = entry(entry_word::MODELS)?;
            if models >= 1 << SHADING_MODELS.len() {
                return Err(format!("{named} in `{slot}`: its models {models:#x} name a shading model that is none"));
            }
            // the slot: the contract's, and one the frame's templates have a point for
            match placed::placed(slot) {
                None => return Err(format!("{named} in `{slot}`: the slot contract has no such slot")),
                Some(place) if place.templates == 0 => {
                    return Err(format!(
                        "{named} in `{slot}`: the frame's templates have no point for the slot yet ({})",
                        place.until
                    ));
                }
                Some(_) => {}
            }
            let fields: Vec<&'static str> = of(entry_word::READS, entry_word::READS_LEN)?
                .split(',')
                .map(str::trim)
                .filter(|field| !field.is_empty())
                .collect();
            reads.push(fields.into_boxed_slice());
            code.push((slot, wgsl, source, models as u8, entry(entry_word::LAYER)?, entry(entry_word::LINE)?));
        }
        // the values and textures the owner brings
        let fields_at = record::HEADER_WORDS + keyword_count * record::KEYWORD_WORDS + entry_count * record::ENTRY_WORDS;
        let mut fields = Vec::with_capacity(field_count as usize);
        for at in 0..field_count {
            let base = fields_at + at * record::FIELD_WORDS;
            let field = text_at(bytes, header(base + field_word::NAME)?, header(base + field_word::NAME_LEN)?)
                .ok_or_else(short)?;
            let ty = header(base + field_word::TYPE)?;
            let Some(&ty) = VALUE_TYPES.get(ty as usize) else {
                return Err(format!("{named}'s value `{field}` is of type {ty}, which is none"));
            };
            // SAFETY: as above.
            fields.push(Field { name: unsafe { kept(field) }, ty });
        }
        let mut textures = Vec::with_capacity(texture_count as usize);
        for at in 0..texture_count {
            let base = fields_at + field_count * record::FIELD_WORDS + at * record::TEXTURE_WORDS;
            let texture = text_at(bytes, header(base + texture_word::NAME)?, header(base + texture_word::NAME_LEN)?)
                .ok_or_else(short)?;
            // SAFETY: as above.
            textures.push(OwnTexture { name: unsafe { kept(texture) }, slot: header(base + texture_word::SLOT)? });
        }
        let fields = fields.into_boxed_slice();
        let textures = textures.into_boxed_slice();
        let own = Own {
            offset: header(word::VALUES)?,
            // SAFETY: the slices are in boxes kept with the bytes.
            fields: unsafe { &*(&*fields as *const [Field<'static>]) },
            textures: unsafe { &*(&*textures as *const [OwnTexture<'static>]) },
        };
        own_values::check(owner, &own).map_err(|error| format!("{named} is not registered: {error}"))?;
        if own.bytes() != header(word::VALUES_BYTES)? {
            return Err(format!(
                "{named}'s record gives its values {} bytes: they take {}",
                header(word::VALUES_BYTES)?,
                own.bytes()
            ));
        }
        let reads = reads.into_boxed_slice();
        let code: Box<[Code<'static>]> = code
            .into_iter()
            .zip(reads.iter())
            .map(|((slot, wgsl, source, models, layer, line), reads)| {
                // SAFETY: the slice is in a box of `reads`, kept with the bytes.
                let reads: &'static [&'static str] = unsafe { &*(&**reads as *const [&'static str]) };
                Code {
                    contribution: Contribution {
                        owner,
                        slot,
                        wgsl,
                        reads,
                        layer,
                        source: if source.is_empty() { owner } else { source },
                        line: line.max(1),
                    },
                    models,
                    own,
                }
            })
            .collect();
        let owned = Owned {
            bytes: held,
            keywords: keywords.into_boxed_slice(),
            reads,
            fields,
            textures,
            code,
        };
        // SAFETY: the slices are in boxes of `owned`, kept below (or dropped with their views when refused).
        let code: &'static [Code<'static>] = unsafe { &*(&*owned.code as *const [Code<'static>]) };
        let keywords: &'static [&'static str] = unsafe { &*(&*owned.keywords as *const [&'static str]) };

        // on trial: the lists with the registration added compose into the four templates, or it is taken out again
        let feature_added = kind == record::KIND_PLUGIN && !name.is_empty() && !self.features.contains(&name);
        let mut key = ShaderKey::default();
        if kind == record::KIND_SHADER {
            self.shaders.push(Shader {
                id,
                name,
                model,
                keywords,
                code,
            });
            key.shader = id;
        } else {
            if feature_added {
                self.features.push(name);
            }
            if let Some(bit) = self.features.iter().position(|feature| *feature == name) {
                key.features[WORD_FEATURES] = 1 << bit;
            }
            self.plugins.push(Plugin {
                feature: (!name.is_empty()).then_some(name),
                code,
            });
        }
        let tried = self.try_compose(&key, keywords.len());
        if let Err(error) = tried {
            if kind == record::KIND_SHADER {
                self.shaders.pop();
            } else {
                self.plugins.pop();
                if feature_added {
                    self.features.pop();
                }
            }
            // `owned` drops here, after every view of it is gone
            return Err(format!("{named} does not compose: {error}"));
        }
        // kept: a feature this registration named first has its name in these bytes
        self.owned.push(owned);
        Ok(())
    }

    /// Composes the frame's four templates for `key` (a registered shader's with none and then all of its
    /// `keywords` keywords on, or a plugin's feature) with what is registered: the first error.
    fn try_compose(&self, key: &ShaderKey, keywords: usize) -> Result<(), FrameError> {
        let shaders = Shaders {
            shaders: &self.shaders,
            features: &self.features,
            plugins: &self.plugins,
        };
        let mut keys = [*key, *key];
        if keywords > 0 {
            keys[1].features[WORD_KEYWORDS] = u64::MAX >> (64 - keywords);
        }
        let hooks = Hooks::NONE;
        for key in &keys[..if keywords > 0 { 2 } else { 1 }] {
            for bits in TRIAL_VARIANTS {
                let defines = GeometryVariant::new(bits).defines();
                for template in [&GEOMETRY, &COLOUR] {
                    shaders.compose(&Request {
                        template,
                        defines: &defines,
                        hooks: &hooks,
                        key,
                    })?;
                }
            }
            for (template, sets) in [(&CASTER, TRIAL_CASTERS), (&LOCAL_CASTER, TRIAL_LOCAL_CASTERS)] {
                for names in sets {
                    let mut defines = [Define::on(""); TRIAL_NAMES];
                    for (define, name) in defines.iter_mut().zip(names) {
                        *define = Define::on(name);
                    }
                    shaders.compose(&Request {
                        template,
                        defines: &defines[..names.len()],
                        hooks: &hooks,
                        key,
                    })?;
                }
            }
        }
        Ok(())
    }

    /// The bit of the frame's feature `name` in a key's feature word (`Material.features`' bit), giving it the next
    /// one when it has none yet: features are append-only, by name, so a bit keeps its meaning for the registry's
    /// life. `None`, counted with the name ([`Self::refusals`]), for a name a shader cannot test or when
    /// [`FEATURES_MOST`] features have a bit.
    pub fn feature(&mut self, name: &str) -> Option<u32> {
        if let Some(bit) = self.features.iter().position(|feature| *feature == name) {
            return Some(bit as u32);
        }
        if !is_define(name) {
            self.refusals
                .note(1, format_args!("feature `{name}` is no name a shader can test"));
            return None;
        }
        if self.features.len() >= FEATURES_MOST {
            self.refusals.note(
                1,
                format_args!("feature `{name}` has no bit: {FEATURES_MOST} features have one, the most"),
            );
            return None;
        }
        let held: Box<str> = Box::from(name);
        // SAFETY: the box is kept in `feature_names` for the registry's life and never moved.
        self.features.push(unsafe { kept(&held) });
        self.feature_names.push(held);
        Some(self.features.len() as u32 - 1)
    }

    /// How many shaders, plugins and features are registered.
    pub fn counts(&self) -> [usize; 3] {
        [self.shaders.len(), self.plugins.len(), self.features.len()]
    }

    /// Takes the host's live buffers for the frame about to be drawn, in the place of the frame before's: the first
    /// [`HOST_BUFFERS_MOST`] of `buffers`. Allocates nothing.
    pub fn give(&mut self, buffers: impl Iterator<Item = HostBuffer>) {
        self.given_count = 0;
        for buffer in buffers.take(HOST_BUFFERS_MOST) {
            self.given[self.given_count] = buffer;
            self.given_count += 1;
        }
    }

    /// What was refused so far.
    pub fn refusals(&self) -> &Refusals {
        &self.refusals
    }
}

impl Kind for Registry {
    const NAME: &'static str = "registry";

    fn shaders(&self) -> Option<Shaders<'_>> {
        Some(Shaders {
            shaders: &self.shaders,
            features: &self.features,
            plugins: &self.plugins,
        })
    }

    fn host_buffers(&self) -> Option<&[HostBuffer]> {
        Some(&self.given[..self.given_count])
    }

    fn refuse(&mut self, count: u32, what: fmt::Arguments<'_>) -> bool {
        self.refusals.note(count, what);
        true
    }
}

/// A material's own bindings in group 1 (the module's notes), for the passes that bind a material row.
pub(in crate::passes) mod own {
    use super::*;

    /// The entries a material's own bindings add to group 1: its block, then eight textures each with its sampler.
    pub const ENTRIES: usize = 1 + 2 * bind::OWN_TEXTURES;

    /// **The counts a stage** (WebGPU's default limits: 16 sampled textures and 16 samplers a shader stage, counted
    /// over a pipeline's layouts): a material's own eight textures and samplers are visible to both stages (a vertex
    /// slot may read a displacement), the surface's four to the fragment stage. What a caster pass's own groups may add
    /// to the vertex stage beside a material's eight. (The scene passes state only what a key declares:
    /// [`crate::passes::material_shape`].)
    pub const STAGE_MOST: usize = 16;
    pub const VERTEX_TEXTURES_LEFT: usize = STAGE_MOST - bind::OWN_TEXTURES;

    /// The layout entries, in binding order (9 to 25).
    pub fn layout_entries() -> [BindGroupLayoutEntry; ENTRIES] {
        let both = shader_stage::VERTEX | shader_stage::FRAGMENT;
        let mut entries = [BindGroupLayoutEntry {
            binding: bind::MATERIAL_VALUES,
            visibility: both,
            ty: BindingType::UniformBuffer {
                dynamic_offset: false,
                // what a shader's block needs of it is checked against the bytes bound, when it draws
                min_size: 0,
            },
        }; ENTRIES];
        for at in 0..bind::OWN_TEXTURES {
            let slot = bind::OWN_TEXTURE_FIRST + at as u32;
            entries[1 + 2 * at] = BindGroupLayoutEntry {
                binding: bind::own_texture(slot),
                visibility: both,
                ty: BindingType::Texture {
                    sample: TextureSampleType::Float { filterable: true },
                    dimension: TextureViewDimension::D2,
                    multisampled: false,
                },
            };
            entries[2 + 2 * at] = BindGroupLayoutEntry {
                binding: bind::own_sampler(slot),
                visibility: both,
                ty: BindingType::Sampler(SamplerBinding::Filtering),
            };
        }
        entries
    }

    /// What a material row names of its own (layout revision 12): `Material.values`, `textures` and
    /// `texture_samplers`. The default: nothing, which every row before revision 12 has, and row 0.
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct Row {
        /// The host buffer's handle, the block's byte offset in it, its bytes (0: to the buffer's end), reserved.
        pub values: [u32; 4],
        /// The textures of slots 4 to 11 (handles of the core's texture table; 0: none).
        pub textures: [u32; bind::OWN_TEXTURES],
        /// Their samplers' bits, four a texture.
        pub samplers: u32,
    }

    impl Row {
        /// Material row `row`'s columns; the default for row 0 and a row outside the table.
        pub fn of(frame: &FrameContext, row: usize) -> Row {
            if row == 0 {
                return Row::default();
            }
            let table = frame.scene.materials();
            // SAFETY: the passes read the tables after `plan`, when nothing writes them (`scene.rs`'s `columns`).
            unsafe {
                match (
                    table.column(Material::values).get(row),
                    table.column(Material::textures).get(row),
                    table.column(Material::texture_samplers).get(row),
                ) {
                    (Some(values), Some(textures), Some(samplers)) => Row {
                        values: *values,
                        textures: *textures,
                        samplers: *samplers,
                    },
                    _ => Row::default(),
                }
            }
        }
    }

    /// Why a row's own bindings were not made.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Short {
        /// The row names a block no host buffer given holds: a handle that is dead (freed, or of a device since
        /// replaced), an offset that is no multiple of 256, bytes past the buffer's end or past
        /// [`bind::OWN_VALUES_BYTES_MOST`].
        Values,
        /// The row names a texture in this slot (4 to 11) that is not bound: not whole yet, or freed.
        Texture(u8),
        /// The draw names its own texture `n` (`DrawRecord::with_textures`) and it is not bound.
        DrawTexture(u8),
        /// The row names a 2D array in this slot (4 to 11): a row's textures are plain (`kinds::arrays`; seam S0i),
        /// and the layout does not state that view.
        Shape(u8),
        /// The draw names a 2D array as its own texture `n`, and its kind does not state that one as an array.
        DrawShape(u8),
        /// The row's textures and those its shader brings, `has` of them, do not fit in the `most` the device
        /// leaves a material beside the frame's own ([`crate::passes::material_shape`]).
        Room { has: u32, most: u32 },
        /// The device refused a fallback, a sampler or the group.
        Device,
    }

    impl fmt::Display for Short {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            match self {
                Short::Values => f.write_str(
                    "its values (Material.values) name no block of a live host buffer",
                ),
                Short::Texture(slot) => {
                    write!(f, "its texture slot {slot} (Material.textures) is named and not bound")
                }
                Short::DrawTexture(at) => {
                    write!(f, "a draw's own texture {at} is named and not bound")
                }
                Short::Shape(slot) => write!(
                    f,
                    "its texture slot {slot} (Material.textures) names a 2D array, and a row's textures are plain"
                ),
                Short::DrawShape(at) => write!(
                    f,
                    "a draw's own texture {at} is a 2D array and its kind states a plain texture there"
                ),
                Short::Room { has, most } => write!(
                    f,
                    "its maps and its shader's textures are {has}, and this device has room for {most} of a material's beside the frame's lighting"
                ),
                Short::Device => f.write_str("the device refused its group"),
            }
        }
    }

    /// The zeroes a row that names no block binds: `held`, or [`bind::OWN_VALUES_BYTES_MOST`] zero bytes made and
    /// written now (once a device: the caller forgets `held` with its other buffers). `None` when the device
    /// refused.
    pub fn zeroes<D: Device>(
        frame: &mut CoreFrame<'_, D>,
        held: Option<PooledBuffer>,
    ) -> Option<PooledBuffer> {
        if held.is_some() {
            return held;
        }
        const ZEROES: [u8; bind::OWN_VALUES_BYTES_MOST as usize] =
            [0; bind::OWN_VALUES_BYTES_MOST as usize];
        let made = frame
            .gpu
            .buffer(
                frame.device,
                Label::new("frame", "material", "zeroes"),
                ZEROES.len() as u64,
                buffer_usage::UNIFORM | buffer_usage::COPY_DST,
            )
            .ok()?;
        frame.device.buffer_write(made.id, 0, &ZEROES).ok()?;
        Some(made)
    }

    /// The entries of `row`'s own bindings, in [`layout_entries`]' order: its block (in the host buffer of `given`
    /// its handle names, or `zeroes`), and each of its textures with the sampler its bits name (the white fallback
    /// for a slot it leaves empty). `draw` is the draw's own textures (`DrawRecord::with_textures`; 0: none), each
    /// bound in the place of the row's at its slot (`bind::DRAW_TEXTURE_SLOTS`). `arrays` is the shape of the
    /// draw's kind (`kinds::arrays`; bit `n`: the draw's own texture `n` is a 2D array, bound through its array
    /// view, a one-layer white array where the draw names none; 0 for a row's own group and every plain kind).
    /// `samplers` is the generation the caller's samplers are of (its layouts': a sampler is made once a device).
    pub fn entries<D: Device>(
        frame: &mut CoreFrame<'_, D>,
        given: &[HostBuffer],
        zeroes: PooledBuffer,
        row: &Row,
        draw: [u32; bind::DRAW_TEXTURES],
        arrays: u8,
        samplers: u32,
    ) -> Result<[BindEntry; ENTRIES], Short> {
        let mut entries = [BindEntry::default(); ENTRIES];
        entries[0] = if row.values[0] == 0 {
            BindEntry {
                binding: bind::MATERIAL_VALUES,
                resource: BindingResource::Buffer {
                    buffer: zeroes.id,
                    offset: 0,
                    size: u64::from(bind::OWN_VALUES_BYTES_MOST),
                },
                generation: zeroes.generation,
            }
        } else {
            let [handle, offset, bytes, _] = row.values;
            let held = given
                .iter()
                .find(|held| held.handle == handle && !held.given.buffer.is_null())
                .ok_or(Short::Values)?;
            let offset = u64::from(offset);
            let bytes = if bytes == 0 {
                held.given.size.saturating_sub(offset)
            } else {
                u64::from(bytes)
            };
            if offset % 256 != 0
                || bytes == 0
                || bytes > u64::from(bind::OWN_VALUES_BYTES_MOST)
                || offset + bytes > held.given.size
            {
                return Err(Short::Values);
            }
            BindEntry {
                binding: bind::MATERIAL_VALUES,
                resource: BindingResource::Buffer {
                    buffer: held.given.buffer,
                    offset,
                    size: bytes,
                },
                generation: held.given.generation,
            }
        };
        for at in 0..bind::OWN_TEXTURES {
            let slot = bind::OWN_TEXTURE_FIRST + at as u32;
            let place = bind::DRAW_TEXTURE_SLOTS
                .iter()
                .position(|&taken| taken == slot);
            let array = place.is_some_and(|n| arrays & (1 << n) != 0);
            let of_draw = place.filter(|&n| draw[n] != 0);
            let handle = match of_draw {
                Some(n) => draw[n],
                // an array slot is the draw's alone: a row's textures are plain
                None if array => 0,
                None => row.textures[at],
            };
            let bits = (row.samplers >> (4 * at)) & 0xf;
            let bound = if array {
                frame.gpu.array_binding(frame.device, handle, bits)
            } else {
                // texture 0's place in the call: the white fallback, and the low four bits as the sampler's
                frame.gpu.material_binding(frame.device, 0, handle, bits)
            }
            .map_err(|_| Short::Device)?;
            if handle != 0 && !bound.textured {
                if !array && frame.gpu.texture_layers(handle) > 1 {
                    return Err(match of_draw {
                        Some(n) => Short::DrawShape(n as u8),
                        None => Short::Shape(slot as u8),
                    });
                }
                return Err(match of_draw {
                    Some(n) => Short::DrawTexture(n as u8),
                    None => Short::Texture(slot as u8),
                });
            }
            entries[1 + 2 * at] = BindEntry {
                binding: bind::own_texture(slot),
                resource: BindingResource::TextureView(bound.view),
                generation: bound.generation,
            };
            entries[2 + 2 * at] = BindEntry {
                binding: bind::own_sampler(slot),
                resource: BindingResource::Sampler(bound.sampler),
                generation: samplers,
            };
        }
        Ok(entries)
    }
}
